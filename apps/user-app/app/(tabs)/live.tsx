import React, { useState, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  StatusBar,
  RefreshControl,
  Platform,
  Linking,
  Share,
  Image,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTabBarSpace } from '../../components/GlassTabBar';
import QRCode from 'react-qr-code';

import { API_BASE, BACKEND_HOST } from '../../constants/api';
import { formatSeatLabel } from '../../components/SeatPicker';
import { fetchWithAuth, fetchFreshUserProfile } from '../../services/auth';
import { takeTicketsStale } from '../../services/ticketsCache';

/** Coming back to the tab within this time shows the list already loaded, with no request. */
const REFRESH_AFTER_MS = 60_000;

type EventExtras = { posterPath?: string | null; category?: string | null };

const STATUS: Record<string, { label: string; bg: string; fg: string }> = {
  VALID: { label: 'VALID', bg: '#ECFDF5', fg: '#047857' },
  USED: { label: 'USED', bg: '#F1F5F9', fg: '#475569' },
  CANCELLED: { label: 'CANCELLED', bg: '#FFF1F2', fg: '#BE123C' },
  REFUNDED: { label: 'REFUNDED', bg: '#FFFBEB', fg: '#B45309' },
};

function getFullImageUrl(path?: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return `${BACKEND_HOST}${path.startsWith('/') ? path : `/${path}`}`;
}

function eventOf(item: any) {
  const orderObj = item.order || item.orders || {};
  return orderObj.event || orderObj.events || item.event || {};
}

function openMaps(venue: any) {
  const full = [venue.name, venue.city, venue.state, 'Australia'].filter(Boolean).join(', ');
  const enc = encodeURIComponent(full);
  const url = Platform.select({
    ios: `maps:0,0?q=${enc}`,
    android: `geo:0,0?q=${enc}`,
    default: `https://www.google.com/maps/search/?api=1&query=${enc}`,
  });
  Linking.openURL(url!).catch(() => {
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${enc}`);
  });
}

async function shareEvent(item: any) {
  try {
    const ev = eventOf(item);
    const ven = ev.venue || ev.venues || {};
    const rawD = ev.startsAt || ev.starts_at;
    const when = rawD
      ? `${new Date(rawD).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} at ${new Date(rawD).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })}`
      : 'Date TBA';
    // Only event details are shared. The QR token is the ticket itself, so it never leaves
    // the device (anyone holding it could get in at the gate).
    await Share.share({
      title: ev.title || 'Mytix event',
      message: `I'm going to ${ev.title || 'an event'}!\n\nDate: ${when}\nVenue: ${ven.name || 'Venue TBA'}, ${ven.city || 'Australia'}\n\nGet your tickets on Mytix.`,
    });
  } catch (e) {
    console.warn('Share ticket pass error:', e);
  }
}

export default function MyTicketsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const tabBarSpace = useTabBarSpace();
  const topInset = Math.max(insets.top, Platform.OS === 'android' ? StatusBar.currentHeight || 28 : 0);
  const [user, setUser] = useState<any>(null);
  const [upcoming, setUpcoming] = useState<any[]>([]);
  const [past, setPast] = useState<any[]>([]);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // Who the list on screen belongs to and when it was fetched, so a tab switch can reuse it.
  const loadedFor = useRef<string | null>(null);
  const loadedAt = useRef(0);

  const loadAuthAndTickets = async () => {
    try {
      const storedUser = await AsyncStorage.getItem('user');
      if (!storedUser) {
        loadedFor.current = null;
        setUser(null);
        setUpcoming([]);
        setPast([]);
        return;
      }
      const parsedUser = JSON.parse(storedUser);
      setUser(parsedUser);

      // Silently sync fresh user profile in background so edits reflect across tabs
      fetchFreshUserProfile()
        .then((fresh) => {
          if (fresh) setUser(fresh);
        })
        .catch(() => {});

      let list: any[] | null = null;
      try {
        const res = await fetchWithAuth(`${API_BASE}/me/tickets`);
        if (res.ok) {
          const data = await res.json();
          const raw = data.data || data.tickets || [];
          if (Array.isArray(raw)) list = raw.filter((t: any) => t && t.id);
        }
      } catch (e) {
        console.warn('Backend tickets fetch failed:', e);
      }
      // A failed refresh keeps the tickets already on screen rather than emptying the list.
      if (!list) return;
      loadedFor.current = String(parsedUser.id || parsedUser.email || 'user');
      loadedAt.current = Date.now();

      // Upcoming soonest first; past most recent first.
      const now = Date.now();
      const time = (t: any) => {
        const d = eventOf(t).startsAt || eventOf(t).starts_at;
        return d ? new Date(d).getTime() : Number.POSITIVE_INFINITY;
      };
      setUpcoming(list.filter((t) => time(t) >= now).sort((a, b) => time(a) - time(b)));
      setPast(list.filter((t) => time(t) < now).sort((a, b) => time(b) - time(a)));
    } catch (err) {
      console.error('Failed to fetch tickets:', err);
      setUpcoming([]);
      setPast([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      let active = true;
      (async () => {
        const stored = await AsyncStorage.getItem('user').catch(() => null);
        if (!active) return;
        const storedId = stored ? String(JSON.parse(stored).id || JSON.parse(stored).email || 'user') : null;
        const sameUser = storedId !== null && storedId === loadedFor.current;
        const justBought = takeTicketsStale();

        if (sameUser && !justBought && Date.now() - loadedAt.current < REFRESH_AFTER_MS) return;
        // Same account: refresh behind the list on screen. New account or first visit: show the loader.
        if (!sameUser) setLoading(true);
        loadAuthAndTickets();
      })();
      return () => {
        active = false;
      };
    }, [])
  );

  const onRefresh = () => {
    setRefreshing(true);
    loadAuthAndTickets();
  };

  const renderTicketCard = ({ item }: { item: any }) => {
    const event = eventOf(item);
    const venue = event.venue || event.venues || {};
    const extra: EventExtras = event;
    const poster = getFullImageUrl(extra.posterPath);
    const rawDate = event.startsAt || event.starts_at;
    const eventDate = rawDate ? new Date(rawDate) : null;
    const when = eventDate
      ? `${eventDate.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} • ${eventDate.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })}`
      : 'Date TBA';

    // qrToken is the signed token the gate scanner accepts; the hash alone cannot be scanned.
    const qrData = item.qrToken || item.id || 'MYTIX-PASS';
    const shortId = (item.id || 'PASS').slice(0, 8).toUpperCase();
    const usable = item.status === 'VALID';
    const status = STATUS[item.status] || STATUS.USED;

    const rawRow = item.seatRow || item.seat_row;
    const rawNum = item.seatNumber || item.seat_number;
    const cleanRow = rawRow ? (rawRow.includes(':') ? rawRow.split(':')[1] : rawRow) : null;
    // "A4" for rows, "Table 3 · Seat 2" for tables
    const seatLabel = cleanRow && rawNum ? formatSeatLabel(`${cleanRow}-${rawNum}`) : null;
    const section = item.sectionName || item.section_name;
    const seatLine = [section ? `Section ${section}` : null, seatLabel ? `Seat ${seatLabel}` : null]
      .filter(Boolean)
      .join(' • ');
    const subtitle = [extra.category, venue.city].filter(Boolean).join(' • ');

    return (
      <View style={styles.ticketCard}>
        {/* Dark header */}
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <View style={styles.badgeRow}>
              <View style={[styles.statusBadge, { backgroundColor: status.bg }]}>
                <View style={[styles.statusDot, { backgroundColor: status.fg }]} />
                <Text style={[styles.statusBadgeText, { color: status.fg }]}>{status.label}</Text>
              </View>
              {seatLabel ? (
                <View style={styles.seatBadge}>
                  <Text style={styles.seatBadgeText}>SEAT {seatLabel}</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.eventTitle} numberOfLines={2}>
              {event.title || 'Event Pass'}
            </Text>
            {subtitle ? (
              <Text style={styles.eventSubtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {poster ? <Image source={{ uri: poster }} style={styles.poster} /> : null}
        </View>

        {/* Details */}
        <View style={styles.details}>
          <View style={styles.detailRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailLabel}>DATE & TIME</Text>
              <Text style={styles.detailPrimary}>{when}</Text>
            </View>
          </View>

          {venue.name ? (
            <View style={[styles.detailRow, styles.detailDivider]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.detailLabel}>VENUE</Text>
                <Text style={styles.detailPrimary} numberOfLines={1}>
                  {venue.name}
                </Text>
                <Text style={styles.detailSecondary}>{venue.city || 'Australia'}</Text>
              </View>
              <TouchableOpacity onPress={() => openMaps(venue)} hitSlop={10} accessibilityRole="link">
                <Text style={styles.linkText}>View Map</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <View style={[styles.detailRow, styles.detailDivider]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailLabel}>ATTENDEE</Text>
              <Text style={styles.detailPrimary} numberOfLines={1}>
                {item.attendeeName || item.attendee_name || user?.name || 'Attendee'}
              </Text>
              <Text style={styles.detailSecondary}>Pass ID: {shortId}</Text>
            </View>
            {seatLine ? <Text style={styles.seatLine}>{seatLine}</Text> : null}
          </View>
        </View>

        {/* Perforated tear line */}
        <View style={styles.tearLine}>
          <View style={[styles.cutout, styles.cutoutLeft]} />
          <View style={styles.dashed} />
          <View style={[styles.cutout, styles.cutoutRight]} />
        </View>

        {/* QR */}
        <View style={styles.qrSection}>
          <View style={styles.qrBox}>
            {/* Drawn on the device: the QR token is the ticket, so it is never sent to a third-party service. */}
            <View style={!usable && styles.qrDimmed}>
              <QRCode value={qrData} size={190} bgColor="#FFFFFF" fgColor="#0F172A" />
            </View>
            {!usable ? (
              <View style={styles.qrOverlay}>
                <Text style={styles.qrOverlayText}>{status.label}</Text>
              </View>
            ) : null}
          </View>

          <View style={[styles.scanPill, !usable && styles.scanPillInactive]}>
            <Text style={styles.scanPillText}>
              {usable ? 'Scan this code at the gate' : 'This ticket can no longer be used'}
            </Text>
          </View>

          <TouchableOpacity style={styles.shareButton} onPress={() => shareEvent(item)} activeOpacity={0.8}>
            <Text style={styles.shareButtonText}>Share Event with Friends</Text>
          </TouchableOpacity>

          {usable ? <Text style={styles.hint}>Keep screen brightness high at entry</Text> : null}
        </View>
      </View>
    );
  };

  const list = tab === 'upcoming' ? upcoming : past;
  const total = upcoming.length + past.length;

  return (
    <View style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />

      <View style={[styles.header, { paddingTop: topInset + (Platform.OS === 'android' ? 6 : 4) }]}>
        <View>
          <Text style={styles.headerTitle}>My Tickets</Text>
          <Text style={styles.headerSubtitle}>Digital passes and entry QR codes</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#F6C636" />
          <Text style={styles.loadingText}>Loading your passes...</Text>
        </View>
      ) : !user ? (
        <View style={styles.centerContainer}>
          <Text style={styles.emptyTitle}>Sign In to View Tickets</Text>
          <Text style={styles.emptySubtitle}>
            Please log in to your Mytix account to access your booked tickets and entry passes.
          </Text>
          <TouchableOpacity style={styles.actionButton} onPress={() => router.push('/auth')} activeOpacity={0.8}>
            <Text style={styles.actionButtonText}>Login / Register</Text>
          </TouchableOpacity>
        </View>
      ) : total === 0 ? (
        <View style={styles.centerContainer}>
          <Text style={styles.emptyTitle}>No tickets found</Text>
          <Text style={styles.emptySubtitle}>
            Signed in as {user.email || 'User'}. No tickets booked on this account yet.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
            <TouchableOpacity style={styles.actionButton} onPress={() => router.push('/(tabs)/movies')} activeOpacity={0.8}>
              <Text style={styles.actionButtonText}>Explore Events</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionButton, { backgroundColor: '#F1F5F9' }]}
              onPress={onRefresh}
              activeOpacity={0.8}
            >
              <Text style={[styles.actionButtonText, { color: '#0F172A' }]}>Refresh</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <FlatList
          data={list}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={[styles.listContent, { paddingBottom: tabBarSpace }]}
          renderItem={renderTicketCard}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            <View style={styles.segment}>
              {([
                ['upcoming', 'Upcoming', upcoming.length],
                ['past', 'Past Passes', past.length],
              ] as const).map(([key, label, count]) => {
                const active = tab === key;
                return (
                  <TouchableOpacity
                    key={key}
                    style={[styles.segmentItem, active && styles.segmentItemActive]}
                    onPress={() => setTab(key)}
                    activeOpacity={0.8}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
                    {count > 0 ? (
                      <View style={[styles.countBadge, !active && styles.countBadgeInactive]}>
                        <Text style={styles.countBadgeText}>{count}</Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          }
          ListEmptyComponent={
            <View style={styles.tabEmpty}>
              <Text style={styles.tabEmptyText}>
                {tab === 'upcoming' ? 'No upcoming tickets.' : 'Passes for events you attended will appear here.'}
              </Text>
            </View>
          }
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#F6C636" colors={['#F6C636']} />
          }
        />
      )}
    </View>
  );
}

const CARD_BG = '#FFFFFF';
const PAGE_BG = '#F8FAFC';

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: PAGE_BG },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingBottom: 16,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  headerIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 26, fontWeight: '900', color: '#0F172A', letterSpacing: -0.5 },
  headerSubtitle: { fontSize: 13, color: '#64748B', marginTop: 2 },

  listContent: { padding: 16, gap: 20 },

  segment: {
    flexDirection: 'row',
    backgroundColor: '#EEF2F6',
    borderRadius: 14,
    padding: 4,
  },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    borderRadius: 11,
  },
  segmentItemActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  segmentText: { fontSize: 15, fontWeight: '600', color: '#475569' },
  segmentTextActive: { fontWeight: '800', color: '#0F172A' },
  countBadge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: 10,
    backgroundColor: '#F59E0B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBadgeInactive: { backgroundColor: '#94A3B8' },
  countBadgeText: { fontSize: 11, fontWeight: '800', color: '#FFFFFF' },

  tabEmpty: { alignItems: 'center', paddingVertical: 48, gap: 10 },
  tabEmptyText: { fontSize: 13, color: '#64748B', textAlign: 'center', maxWidth: 260 },

  ticketCard: {
    backgroundColor: CARD_BG,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 14,
    elevation: 4,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusBadgeText: { fontSize: 11, fontWeight: '900', letterSpacing: 0.8 },
  seatBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  seatBadgeText: { fontSize: 11, fontWeight: '900', color: '#92400E', letterSpacing: 0.5 },
  eventTitle: { fontSize: 22, fontWeight: '900', color: '#0F172A', letterSpacing: -0.4 },
  eventSubtitle: { fontSize: 13, color: '#64748B', marginTop: 4 },
  poster: { width: 84, height: 84, borderRadius: 14, backgroundColor: '#F1F5F9' },

  details: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 10 },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 },
  detailDivider: { borderTopWidth: 1, borderTopColor: '#F1F5F9' },
  detailLabel: { fontSize: 11, fontWeight: '700', color: '#94A3B8', letterSpacing: 0.8, marginBottom: 3 },
  detailPrimary: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  detailSecondary: { fontSize: 13, color: '#64748B', marginTop: 2 },
  linkText: { fontSize: 14, fontWeight: '700', color: '#D97706' },
  seatLine: { fontSize: 13, fontWeight: '700', color: '#0F172A', maxWidth: 140, textAlign: 'right' },

  tearLine: { flexDirection: 'row', alignItems: 'center', height: 28 },
  cutout: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: PAGE_BG,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cutoutLeft: { marginLeft: -15 },
  cutoutRight: { marginRight: -15 },
  dashed: {
    flex: 1,
    height: 1,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderStyle: 'dashed',
    marginHorizontal: 6,
  },

  qrSection: { alignItems: 'center', paddingHorizontal: 18, paddingTop: 10, paddingBottom: 20, gap: 14 },
  qrBox: {
    padding: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  qrDimmed: { opacity: 0.12 },
  qrOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  qrOverlayText: {
    backgroundColor: '#0F172A',
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 1,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 14,
    overflow: 'hidden',
  },
  scanPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F6C636',
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 24,
  },
  scanPillInactive: { backgroundColor: '#E2E8F0' },
  scanPillText: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  shareButton: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  shareButtonText: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  hint: { fontSize: 12, color: '#94A3B8' },

  centerContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: PAGE_BG },
  loadingText: { marginTop: 14, fontSize: 13, color: '#64748B', fontWeight: '600' },
  emptyIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  emptyTitle: { fontSize: 22, fontWeight: '900', color: '#0F172A', marginBottom: 8 },
  emptySubtitle: { fontSize: 13, color: '#64748B', textAlign: 'center', maxWidth: 290, lineHeight: 19, marginBottom: 24 },
  actionButton: {
    backgroundColor: '#F6C636',
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 24,
    shadowColor: '#F6C636',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  actionButtonText: { fontSize: 14, fontWeight: '900', color: '#0F172A' },
});
