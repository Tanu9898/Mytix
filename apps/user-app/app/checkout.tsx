import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  StatusBar,
  ActivityIndicator,
  Platform,
  Alert,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack, usePreventRemove } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStripe, PaymentSheetError } from '@stripe/stripe-react-native';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';

import { API_BASE } from '../constants/api';
import { fetchWithAuth } from '../services/auth';
import { markTicketsStale } from '../services/ticketsCache';
import { formatSeatLabel } from '../components/SeatPicker';

/** Below this many seconds the countdown turns red to warn the user. */
const LOW_TIME_SECONDS = 120;

type Phase = 'loading' | 'active' | 'paying' | 'confirming' | 'done' | 'expired';

/** After Stripe confirms, wait this long for the backend webhook to mark the order PAID. */
const CONFIRM_POLL_MS = 1500;
const CONFIRM_TIMEOUT_MS = 60_000;

// Stripe sends the user back here after 3D Secure / bank redirects (Expo Go needs '/--/').
const STRIPE_RETURN_URL =
  Constants.appOwnership === 'expo' ? Linking.createURL('/--/stripe-redirect') : Linking.createURL('stripe-redirect');

type OrderOutcome = 'paid' | 'paid-pending' | 'cancelled' | 'refunded' | 'failed' | 'slow';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the order until the backend webhook has fulfilled it (the app never marks it paid). */
async function waitForOrder(orderNumber: string, isCancelled: () => boolean): Promise<OrderOutcome> {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  let lastStatus: string | undefined;
  while (!isCancelled()) {
    try {
      const res = await fetchWithAuth(`${API_BASE}/orders/${encodeURIComponent(orderNumber)}`);
      if (res.ok) {
        const body = await readJson(res);
        lastStatus = body.data?.status;
        const tickets = Array.isArray(body.data?.tickets) ? body.data.tickets.length : 0;
        if (lastStatus === 'PAID' && tickets > 0) return 'paid';
        if (lastStatus === 'CANCELLED') return 'cancelled';
        if (lastStatus === 'REFUNDED') return 'refunded';
        if (lastStatus === 'FAILED' || lastStatus === 'EXPIRED') return 'failed';
      }
    } catch {
      // Network blip: keep polling until the deadline.
    }
    if (Date.now() >= deadline) break;
    await sleep(CONFIRM_POLL_MS);
  }
  return lastStatus === 'PAID' ? 'paid-pending' : 'slow';
}

function formatAud(cents: number | null | undefined): string {
  return `$${((cents || 0) / 100).toFixed(2)}`;
}

function formatCountdown(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return { message: res.ok ? '' : `Server error (${res.status}). Please try again in a moment.` };
  }
}

/**
 * Checkout for a server-side seat/ticket hold.
 *
 * The countdown is derived from the hold's absolute `expiresAt` from the server, so it stays
 * correct when the app is backgrounded or the phone is locked. Leaving the screen asks before
 * releasing the hold, so seats go back on sale immediately instead of after the timeout.
 */
export default function CheckoutScreen() {
  const { holdId, existing } = useLocalSearchParams<{ holdId: string; existing?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const topInset = Math.max(insets.top, Platform.OS === 'android' ? StatusBar.currentHeight || 28 : 0);

  const [hold, setHold] = useState<any>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [secondsLeft, setSecondsLeft] = useState(0);
  // One key per checkout attempt: a double tap or network retry can never create a second payment.
  const idempotencyKeyRef = useRef(`mobile-${holdId}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  // The order + PaymentIntent for this hold, reused if the user closes the payment sheet and retries.
  const sessionRef = useRef<{ orderNumber: string; clientSecret: string } | null>(null);
  const unmountedRef = useRef(false);
  const { initPaymentSheet, presentPaymentSheet } = useStripe();

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const releaseHold = useCallback(() => {
    if (!holdId) return;
    fetchWithAuth(`${API_BASE}/holds/${holdId}`, { method: 'DELETE' }).catch(() => {});
  }, [holdId]);

  // Ask before leaving while the reservation is live (back button, swipe-back and header back).
  const disablePrevention = usePreventRemove(phase === 'active' || phase === 'paying' || phase === 'confirming', ({ repeat }) => {
    if (phase === 'paying' || phase === 'confirming') {
      Alert.alert('Payment in progress', 'Please wait until your payment has finished.');
      return;
    }
    Alert.alert('Leave checkout?', 'Your reserved tickets will be released for other people to book.', [
      { text: 'Stay', style: 'cancel' },
      {
        text: 'Release & Leave',
        style: 'destructive',
        onPress: () => {
          releaseHold();
          repeat();
        },
      },
    ]);
  });

  const leave = useCallback(
    (target?: '/(tabs)/live' | '/orders') => {
      disablePrevention();
      if (target) router.replace(target);
      else if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
    },
    [disablePrevention, router]
  );

  // Load the hold from the server (source of truth for items, price and expiry).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithAuth(`${API_BASE}/holds/${holdId}`);
        const body = await readJson(res);
        if (cancelled) return;
        if (!res.ok || !body.data) {
          throw new Error(body.error?.message || body.message || 'Reservation not found.');
        }
        if (body.data.status && body.data.status !== 'ACTIVE') {
          setPhase('expired');
          Alert.alert('Reservation Expired', 'Your reservation is no longer active. Please select your tickets again.', [
            { text: 'OK', onPress: () => leave() },
          ]);
          return;
        }
        setHold(body.data);
        setPhase('active');
      } catch (e: any) {
        if (cancelled) return;
        setPhase('expired');
        Alert.alert('Checkout Unavailable', e.message || 'Could not load your reservation.', [
          { text: 'OK', onPress: () => leave() },
        ]);
      }
    })();
    return () => {
      cancelled = true;
    };
    // leave is stable enough for a one-off load; re-running on its identity would refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdId]);

  // Countdown from the server's absolute expiry time.
  useEffect(() => {
    if (!hold?.expiresAt || phase !== 'active') return;
    const expiresAt = new Date(hold.expiresAt).getTime();
    const tick = () => {
      const remaining = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        setPhase('expired');
        Alert.alert('Time’s Up', 'Your reservation has expired and the tickets were released. Please select them again.', [
          { text: 'OK', onPress: () => leave() },
        ]);
      }
    };
    const interval = setInterval(tick, 1000);
    tick();
    return () => clearInterval(interval);
  }, [hold?.expiresAt, phase, leave]);

  const handlePay = async () => {
    if (phase !== 'active') return;
    setPhase('paying');
    try {
      // 1. Create (or reuse) the PENDING order and its Stripe PaymentIntent.
      if (!sessionRef.current) {
        const res = await fetchWithAuth(`${API_BASE}/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKeyRef.current },
          body: JSON.stringify({ holdId }),
        });
        const body = await readJson(res);
        if (!res.ok) {
          if (body.error?.code === 'HOLD_EXPIRED') {
            setPhase('expired');
            Alert.alert('Reservation Expired', body.error.message, [{ text: 'OK', onPress: () => leave() }]);
            return;
          }
          throw new Error(body.error?.message || body.message || 'Payment could not be started.');
        }
        const { orderNumber, payment } = body.data || {};
        if (!orderNumber || !payment?.clientSecret) throw new Error('Payment could not be started.');
        sessionRef.current = { orderNumber, clientSecret: payment.clientSecret };
      }
      const { orderNumber, clientSecret } = sessionRef.current;

      // 2. Stripe's own payment sheet: card details never touch our app or server.
      const init = await initPaymentSheet({
        merchantDisplayName: 'Mytix',
        paymentIntentClientSecret: clientSecret,
        returnURL: STRIPE_RETURN_URL,
        allowsDelayedPaymentMethods: false,
        appearance: {
          colors: { primary: '#0F172A' },
          primaryButton: { colors: { background: '#F5C22B', text: '#0F172A' } },
        },
      });
      if (init.error) throw new Error(init.error.message);

      const result = await presentPaymentSheet();
      if (result.error) {
        setPhase('active');
        // Closing the sheet is not an error: the tickets stay reserved.
        if (result.error.code !== PaymentSheetError.Canceled) {
          Alert.alert('Payment Failed', result.error.message || 'Your payment did not go through. Please try again.');
        }
        return;
      }

      // 3. Stripe confirmed the payment; wait for the backend to issue the tickets.
      setPhase('confirming');
      const outcome = await waitForOrder(orderNumber, () => unmountedRef.current);
      // The new tickets must show on the next visit to My Tickets, not the cached list.
      markTicketsStale();
      if (unmountedRef.current) return;
      setPhase('done');

      if (outcome === 'paid') {
        Alert.alert('Booking Confirmed', 'Your tickets are in My Tickets.', [
          { text: 'View My Tickets', onPress: () => leave('/(tabs)/live') },
        ]);
      } else if (outcome === 'paid-pending') {
        Alert.alert('Payment Confirmed', 'Your tickets are being generated and will appear in My Tickets shortly.', [
          { text: 'View My Tickets', onPress: () => leave('/(tabs)/live') },
        ]);
      } else if (outcome === 'cancelled') {
        Alert.alert(
          'Tickets Sold Out',
          'The tickets sold out before your payment went through. A full refund has been started automatically.',
          [{ text: 'View My Orders', onPress: () => leave('/orders') }]
        );
      } else if (outcome === 'refunded') {
        Alert.alert('Order Refunded', 'This order has been refunded.', [
          { text: 'View My Orders', onPress: () => leave('/orders') },
        ]);
      } else if (outcome === 'failed') {
        Alert.alert('Payment Not Completed', 'Your payment did not go through and no tickets were issued. Please try again.', [
          { text: 'OK', onPress: () => leave() },
        ]);
      } else {
        Alert.alert(
          'Still Processing',
          'Your payment is taking longer than usual to confirm. Your order will appear in My Orders shortly. You will not be charged twice.',
          [{ text: 'View My Orders', onPress: () => leave('/orders') }]
        );
      }
    } catch (e: any) {
      setPhase('active');
      Alert.alert('Payment Error', e.message || 'Something went wrong. Please try again.');
    }
  };

  const pricing = hold?.pricing || { ticketTotalCents: hold?.totalCents, buyerFeeCents: 0, totalCents: hold?.totalCents };
  const seats: string[] = Array.isArray(hold?.selectedSeats) ? hold.selectedSeats : [];
  const seatLabels = seats.map((s) => formatSeatLabel(s));
  const startsAt = hold?.eventStartsAt ? new Date(hold.eventStartsAt) : null;
  const isLowTime = secondsLeft <= LOW_TIME_SECONDS;
  const canPay = phase === 'active' && secondsLeft > 0;

  return (
    <View style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />
      <Stack.Screen options={{ headerShown: false }} />

      <View style={[styles.header, { paddingTop: topInset + (Platform.OS === 'android' ? 6 : 4) }]}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => router.back()}
          activeOpacity={0.7}
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color="#0F172A" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Checkout</Text>
          <Text style={styles.headerSubtitle}>Review your tickets and pay</Text>
        </View>
      </View>

      {phase === 'loading' || !hold ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#D97706" />
          <Text style={styles.loadingText}>Loading your reservation…</Text>
        </View>
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            {/* Live reservation countdown */}
            <View
              style={[styles.timerCard, isLowTime && styles.timerCardLow]}
              accessibilityRole="timer"
              accessibilityLabel={`Tickets reserved for ${Math.floor(secondsLeft / 60)} minutes ${secondsLeft % 60} seconds`}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.timerLabel, isLowTime && styles.timerLabelLow]}>
                  {existing === '1' ? 'Your earlier reservation is still held' : 'Tickets reserved for you'}
                </Text>
                <Text style={styles.timerHint}>Complete payment before the timer runs out.</Text>
              </View>
              <Text style={[styles.timerValue, isLowTime && styles.timerValueLow]}>{formatCountdown(secondsLeft)}</Text>
            </View>

            {/* Event + items */}
            <View style={styles.card}>
              <Text style={styles.eventTitle}>{hold.eventTitle}</Text>
              {startsAt ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaText}>
                    {startsAt.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
                    {' · '}
                    {startsAt.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })}
                  </Text>
                </View>
              ) : null}

              <View style={styles.divider} />

              {/* One line per ticket category (a booking can mix e.g. VIP + Standard) */}
              {(Array.isArray(hold.items) && hold.items.length > 1
                ? hold.items
                : [{ ticketTypeId: hold.ticketTypeId, ticketTypeName: hold.ticketTypeName, quantity: hold.quantity, totalCents: pricing.ticketTotalCents }]
              ).map((item: any) => (
                <View key={item.ticketTypeId || 'single'} style={styles.lineRow}>
                  <Text style={styles.lineLabel}>
                    {item.quantity} × {item.ticketTypeName || 'General Admission'}
                  </Text>
                  <Text style={styles.lineValue}>{formatAud(item.totalCents)}</Text>
                </View>
              ))}
              {seatLabels.length > 0 ? (
                <View style={styles.seatChips}>
                  {seatLabels.map((label) => (
                    <View key={label} style={styles.seatChip}>
                      <Text style={styles.seatChipText}>{label}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>

            {/* Price breakdown */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Price details</Text>
              <View style={styles.lineRow}>
                <Text style={styles.lineLabel}>Tickets</Text>
                <Text style={styles.lineValue}>{formatAud(pricing.ticketTotalCents)}</Text>
              </View>
              <View style={styles.lineRow}>
                <Text style={styles.lineLabel}>Booking fee</Text>
                <Text style={styles.lineValue}>{formatAud(pricing.buyerFeeCents)}</Text>
              </View>
              <View style={[styles.divider, styles.dashed]} />
              <View style={styles.lineRow}>
                <Text style={styles.totalLabel}>Total (AUD)</Text>
                <Text style={styles.totalValue}>{formatAud(pricing.totalCents)}</Text>
              </View>
            </View>
          </ScrollView>

          {/* Sticky pay bar */}
          <View style={[styles.payBar, { paddingBottom: Math.max(insets.bottom, 14) }]}>
            <TouchableOpacity
              style={[styles.payButton, !canPay && styles.payButtonDisabled]}
              onPress={handlePay}
              disabled={!canPay}
              activeOpacity={0.85}
              accessibilityRole="button"
            >
              {phase === 'confirming' ? (
                <>
                  <ActivityIndicator color="#0F172A" />
                  <Text style={styles.payButtonText}>Confirming payment…</Text>
                </>
              ) : phase === 'paying' ? (
                <ActivityIndicator color="#0F172A" />
              ) : (
                <>
                  <Text style={styles.payButtonText}>Pay {formatAud(pricing.totalCents)}</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F8FAFC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    backgroundColor: '#FFFFFF',
    gap: 12,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A', letterSpacing: -0.3 },
  headerSubtitle: { fontSize: 11, color: '#64748B', fontWeight: '500', marginTop: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 13, color: '#64748B', fontWeight: '600' },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  timerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 16,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  timerCardLow: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  timerLabel: { fontSize: 13, fontWeight: '800', color: '#92400E' },
  timerLabelLow: { color: '#991B1B' },
  timerHint: { fontSize: 11, color: '#78716C', marginTop: 2 },
  timerValue: {
    fontSize: 22,
    fontWeight: '900',
    color: '#B45309',
    fontVariant: ['tabular-nums'],
  },
  timerValueLow: { color: '#B91C1C' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  cardTitle: { fontSize: 13, fontWeight: '800', color: '#0F172A', marginBottom: 10 },
  eventTitle: { fontSize: 17, fontWeight: '800', color: '#0F172A', letterSpacing: -0.2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  metaText: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  divider: { height: 1, backgroundColor: '#F1F5F9', marginVertical: 12 },
  dashed: { backgroundColor: 'transparent', borderTopWidth: 1, borderStyle: 'dashed', borderColor: '#E2E8F0', height: 0 },
  lineRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 },
  lineLabel: { fontSize: 13, color: '#475569', fontWeight: '600', flexShrink: 1, paddingRight: 12 },
  lineValue: { fontSize: 13, color: '#0F172A', fontWeight: '700', fontVariant: ['tabular-nums'] },
  totalLabel: { fontSize: 15, color: '#0F172A', fontWeight: '800' },
  totalValue: { fontSize: 18, color: '#0F172A', fontWeight: '900', fontVariant: ['tabular-nums'] },
  seatChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  seatChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  seatChipText: { fontSize: 11, fontWeight: '800', color: '#92400E' },
  payBar: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  payButton: {
    height: 52,
    borderRadius: 26,
    backgroundColor: '#F6C636',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  payButtonDisabled: { opacity: 0.5 },
  payButtonText: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
});
