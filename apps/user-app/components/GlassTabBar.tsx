// Floating liquid-glass bottom tab bar (same look and feel as the AnytimeHelp
// apps' GlassTabBar, in Mytix amber).
//
// - iOS 26+: Apple's Liquid Glass (the lens-like, magnifying glass of the iOS /
//   WhatsApp tab bar) for the bar and the sliding pill.
// - Older iOS: frosted blur with a light sheen on the top edge.
// - Android 12+: real blur of the screens behind it (through BlurTargetView in
//   the tabs layout). Older Android: a near-solid white bar.
// - A glass pill marks the open tab and springs from tab to tab. Press and slide
//   a finger along the bar: the pill follows, lifting the finger opens that tab.
// - Haptics: a firm tap on press, a light tick for each tab passed while sliding.
//
// It is rendered by the tabs layout next to <Tabs> (not inside it), so Android
// can blur the screens without also blurring the bar itself.
import React, { ComponentRef, RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, GestureResponderEvent, Keyboard, LayoutChangeEvent, PanResponder, Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import type { GlassViewProps } from 'expo-glass-effect';

type TabDef = { path: string; href: string; label: string; activeIcon: keyof typeof Ionicons.glyphMap; inactiveIcon: keyof typeof Ionicons.glyphMap };

const TABS: TabDef[] = [
  { path: '/', href: '/(tabs)', label: 'Home', activeIcon: 'home', inactiveIcon: 'home-outline' },
  { path: '/movies', href: '/(tabs)/movies', label: 'Explore', activeIcon: 'compass', inactiveIcon: 'compass-outline' },
  { path: '/live', href: '/(tabs)/live', label: 'My Tickets', activeIcon: 'ticket', inactiveIcon: 'ticket-outline' },
  { path: '/two', href: '/(tabs)/two', label: 'Profile', activeIcon: 'person', inactiveIcon: 'person-outline' },
];

const ACTIVE_COLOR = '#D97706';   // Mytix amber
const INACTIVE_COLOR = '#475569'; // Slate 600, readable on glass
const PILL_TINT = 'rgba(217,119,6,0.16)';

const BAR_HEIGHT = 64;
const BAR_PAD = 6;          // space between the bar edge and the pill
const SPRING = { damping: 18, stiffness: 220, mass: 0.7 };
const DRAG_SLOP = 6;
const CANCEL_ABOVE = 70;    // lifting the finger this far above the bar opens nothing

// Android draws real blur only from Android 12 (API 31)
const ANDROID_BLUR = Platform.OS === 'android' && Number(Platform.Version) >= 31;

// Liquid Glass (iOS 26+). Loaded defensively: if the native module is missing
// from the installed binary, the blur look is used instead of crashing.
let LiquidGlassView: React.ComponentType<GlassViewProps> | null = null;
if (Platform.OS === 'ios') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const glass = require('expo-glass-effect');
    if (glass.isLiquidGlassAvailable() && glass.isGlassEffectAPIAvailable()) LiquidGlassView = glass.GlassView;
  } catch {
    LiquidGlassView = null;
  }
}

// Errors are ignored: some devices have no haptic motor.
const HAS_HAPTICS = Platform.OS === 'ios' || Platform.OS === 'android';
const pressHaptic = () => {
  if (HAS_HAPTICS) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
};
const slideHaptic = () => {
  if (HAS_HAPTICS) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
};

// Distance from the bottom of the screen to the bar: above the home indicator
// on iOS and the navigation bar on Android.
export function useTabBarBottom() {
  const insets = useSafeAreaInsets();
  return Platform.OS === 'ios' ? Math.max(insets.bottom, 16) : Math.max(insets.bottom + 8, 20);
}

// Bottom padding for screens shown under the bar, so their last item can
// scroll clear of it (bar + its gap + some breathing room).
export function useTabBarSpace() {
  return useTabBarBottom() + BAR_HEIGHT + 26;
}

export default function GlassTabBar({ blurTarget }: { blurTarget?: RefObject<ComponentRef<typeof View> | null> }) {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const barBottom = useTabBarBottom();

  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [barWidth, setBarWidth] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const barRef = useRef<ComponentRef<typeof View>>(null);
  const barPageX = useRef(0);
  const draggingRef = useRef(false);
  const placedRef = useRef(false);
  const lastHoverRef = useRef(-1); // tab under the finger during a touch
  const touchStartX = useRef(0);
  const movedRef = useRef(false);   // the finger has slid, not just tapped

  const focusedIndex = TABS.findIndex(t => (t.path === '/' ? pathname === '/' : pathname === t.path || pathname.startsWith(`${t.path}/`)));

  // ----- hide while typing -----
  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s = Keyboard.addListener(showEvt, () => setKeyboardOpen(true));
    const h = Keyboard.addListener(hideEvt, () => setKeyboardOpen(false));
    // iOS can skip "will hide" (e.g. keyboard closed inside a modal); "did hide"
    // and a check on return to the app make sure the bar comes back.
    const h2 = Platform.OS === 'ios' ? Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false)) : null;
    const app = AppState.addEventListener('change', st => {
      if (st === 'active' && !Keyboard.isVisible()) setKeyboardOpen(false);
    });
    return () => { s.remove(); h.remove(); h2?.remove(); app.remove(); };
  }, []);

  // ----- pill geometry -----
  const tabWidth = barWidth > 0 ? (barWidth - BAR_PAD * 2) / TABS.length : 0;
  const xForIndex = (i: number) => BAR_PAD + i * tabWidth;

  const pillX = useSharedValue(0);
  const pillScale = useSharedValue(1);
  const pillOpacity = useSharedValue(0);

  // Follow the open tab (unless the finger is dragging the pill)
  useEffect(() => {
    if (!tabWidth || draggingRef.current) return;
    if (focusedIndex < 0) {
      pillOpacity.set(withTiming(0, { duration: 150 }));
      return;
    }
    if (!placedRef.current) {
      pillX.set(xForIndex(focusedIndex)); // first layout: appear in place
      placedRef.current = true;
    } else {
      pillX.set(withSpring(xForIndex(focusedIndex), SPRING));
    }
    pillOpacity.set(withTiming(1, { duration: 150 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedIndex, tabWidth]);

  const pillStyle = useAnimatedStyle(() => ({
    opacity: pillOpacity.get(),
    transform: [{ translateX: pillX.get() }, { scale: pillScale.get() }],
  }));

  // ----- touch: tap or slide along the bar -----
  const latest = useRef({ tabWidth, focusedIndex, router });
  useEffect(() => {
    latest.current = { tabWidth, focusedIndex, router };
  });

  const responder = useMemo(() => {

    const localX = (e: GestureResponderEvent) => e.nativeEvent.pageX - barPageX.current;
    const indexAt = (x: number) => {
      const w = latest.current.tabWidth;
      if (!w) return -1;
      return Math.max(0, Math.min(TABS.length - 1, Math.floor((x - BAR_PAD) / w)));
    };
    const hover = (i: number) => {
      if (i === lastHoverRef.current) return;
      if (lastHoverRef.current !== -1) slideHaptic(); // tick for each tab the finger slides onto
      lastHoverRef.current = i;
      setHoverIndex(i);
    };
    const open = (i: number) => {
      const tab = TABS[i];
      if (tab && i !== latest.current.focusedIndex) latest.current.router.navigate(tab.href as any);
    };
    const settle = (i: number) => {
      const w = latest.current.tabWidth;
      draggingRef.current = false;
      pillScale.set(withSpring(1, SPRING));
      if (i >= 0) pillX.set(withSpring(BAR_PAD + i * w, SPRING));
      else pillOpacity.set(withTiming(0, { duration: 150 }));
      lastHoverRef.current = -1;
      setHoverIndex(null);
    };

    // The handlers read refs only when a touch happens, never during render.
    // eslint-disable-next-line react-hooks/refs
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        barRef.current?.measureInWindow((x) => { barPageX.current = x; });
        touchStartX.current = e.nativeEvent.pageX;
        movedRef.current = false;
        draggingRef.current = true;
        const i = indexAt(localX(e));
        if (i < 0) return;
        pressHaptic();
        hover(i);
        pillOpacity.set(withTiming(1, { duration: 120 }));
        pillScale.set(withSpring(1.06, SPRING));
        pillX.set(withSpring(BAR_PAD + i * latest.current.tabWidth, SPRING));
      },
      onPanResponderMove: (e) => {
        const w = latest.current.tabWidth;
        if (!w) return;
        if (!movedRef.current && Math.abs(e.nativeEvent.pageX - touchStartX.current) > DRAG_SLOP) movedRef.current = true;
        if (!movedRef.current) return;
        const x = localX(e);
        // The pill sticks to the finger, kept inside the bar
        const left = Math.max(BAR_PAD, Math.min(BAR_PAD + (TABS.length - 1) * w, x - w / 2));
        pillX.set(withSpring(left, { damping: 30, stiffness: 600, mass: 0.4 }));
        hover(indexAt(x));
      },
      onPanResponderRelease: (e, g) => {
        if (g.dy < -CANCEL_ABOVE) {
          settle(latest.current.focusedIndex);
          return;
        }
        const i = indexAt(localX(e));
        settle(i);
        if (i >= 0) open(i);
      },
      onPanResponderTerminate: () => settle(latest.current.focusedIndex),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBarLayout = (e: LayoutChangeEvent) => {
    setBarWidth(e.nativeEvent.layout.width);
    barRef.current?.measureInWindow((x) => { barPageX.current = x; });
  };

  // Re-checked on every render (e.g. after moving to another screen): if no
  // keyboard is actually up, show the bar even if a hide event was missed.
  if (keyboardOpen && Keyboard.isVisible()) return null;

  const activeIndex = hoverIndex ?? focusedIndex;

  return (
    <View style={[styles.wrapper, { bottom: barBottom }]} pointerEvents="box-none">
      <View style={styles.shadow}>
        <View ref={barRef} style={[styles.bar, LiquidGlassView && styles.barLiquid]} onLayout={onBarLayout} {...responder.panHandlers}>
          {LiquidGlassView ? (
            <LiquidGlassView
              pointerEvents="none"
              glassEffectStyle="regular"
              colorScheme="light"
              style={[StyleSheet.absoluteFill, { borderRadius: BAR_HEIGHT / 2 }]}
            />
          ) : (
            <>
              {/* Frosted glass */}
              <BlurView
                style={StyleSheet.absoluteFill}
                intensity={Platform.OS === 'ios' ? 70 : 60}
                tint={Platform.OS === 'ios' ? 'systemChromeMaterialLight' : 'light'}
                blurMethod="dimezisBlurViewSdk31Plus"
                blurTarget={blurTarget}
                pointerEvents="none"
              />
              <View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, { backgroundColor: Platform.OS === 'ios' || ANDROID_BLUR ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.94)' }]}
              />
              {/* Light catching the top edge */}
              <LinearGradient pointerEvents="none" colors={['rgba(255,255,255,0.75)', 'rgba(255,255,255,0)']} style={styles.sheen} />
            </>
          )}

          {/* Sliding glass pill */}
          {tabWidth > 0 && (
            LiquidGlassView ? (
              <Animated.View pointerEvents="none" style={[styles.pillShape, { width: tabWidth }, pillStyle]}>
                <LiquidGlassView
                  pointerEvents="none"
                  glassEffectStyle="clear"
                  colorScheme="light"
                  tintColor={PILL_TINT}
                  style={[StyleSheet.absoluteFill, { borderRadius: (BAR_HEIGHT - BAR_PAD * 2) / 2 }]}
                />
              </Animated.View>
            ) : (
              <Animated.View pointerEvents="none" style={[styles.pillShape, styles.pill, { width: tabWidth }, pillStyle]} />
            )
          )}

          {TABS.map((tab, i) => {
            const active = i === activeIndex;
            return (
              <View
                key={tab.path}
                style={styles.tabSlot}
                pointerEvents="none"
                accessible
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: i === focusedIndex }}
                accessibilityActions={[{ name: 'activate' }]}
                onAccessibilityAction={() => router.navigate(tab.href as any)}
              >
                <View style={styles.tab}>
                  <Ionicons name={active ? tab.activeIcon : tab.inactiveIcon} size={22} color={active ? ACTIVE_COLOR : INACTIVE_COLOR} />
                  <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>{tab.label}</Text>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 20, zIndex: 999 },
  shadow: {
    borderRadius: BAR_HEIGHT / 2,
    // Android: no elevation, it draws a dark box through translucent views
    ...Platform.select({
      ios: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.14, shadowRadius: 18 },
      default: {},
    }),
  },
  bar: {
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: BAR_PAD,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: Platform.OS === 'ios' ? 'rgba(255,255,255,0.75)' : 'rgba(15,23,42,0.10)',
  },
  // Liquid Glass draws its own edge and depth, so no border or clipping
  barLiquid: { borderWidth: 0, overflow: 'visible' },
  sheen: { position: 'absolute', left: 0, right: 0, top: 0, height: BAR_HEIGHT / 2 },
  pillShape: { position: 'absolute', left: 0, top: BAR_PAD, bottom: BAR_PAD, borderRadius: (BAR_HEIGHT - BAR_PAD * 2) / 2 },
  pill: { backgroundColor: PILL_TINT, borderWidth: 1, borderColor: 'rgba(255,255,255,0.85)' },
  tabSlot: { flex: 1, height: '100%' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  label: { fontSize: 11, fontWeight: '600', color: INACTIVE_COLOR },
  labelActive: { color: ACTIVE_COLOR, fontWeight: '700' },
});
