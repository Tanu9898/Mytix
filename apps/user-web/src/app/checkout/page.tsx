"use client";

import React, { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import type { Appearance } from '@stripe/stripe-js';
import {
  AlertCircle,
  Calendar,
  Check,
  ChevronLeft,
  Clock,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Ticket
} from 'lucide-react';
import { toast } from 'sonner';
import { API_BASE } from '@/config/api';
import { fetchWithAuth } from '@/lib/fetchWithAuth';
import { getStripe, STRIPE_PUBLISHABLE_KEY } from '@/lib/stripe';
import { useAuthStore } from '@/store/useAuthStore';
import { Button, cx, Spinner } from '@/components/ui/primitives';
import { Skeleton } from '@/components/ui/Skeleton';
import { LeaveGuard } from './LeaveGuard';

type HoldItem = {
  ticketTypeId: string;
  ticketTypeName: string;
  quantity: number;
  unitPriceCents?: number;
  totalCents?: number;
  selectedSeats?: unknown;
};

type Hold = {
  status: string;
  expiresAt: string;
  eventTitle: string;
  eventSlug?: string;
  eventStartsAt?: string;
  ticketTypeId: string;
  ticketTypeName: string;
  quantity: number;
  totalCents: number;
  selectedSeats?: unknown;
  items?: HoldItem[];
  pricing?: { ticketTotalCents: number; buyerFeeCents: number; totalCents: number };
};

type CheckoutSession = {
  orderNumber: string;
  clientSecret: string;
  totalCents: number;
};

const formatAud = (cents: number) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);

// Stripe's form drawn with the site's own tokens, so it reads as part of the page.
const stripeAppearance: Appearance = {
  theme: 'stripe',
  variables: {
    colorPrimary: '#0e1525',
    colorText: '#0e1525',
    colorTextSecondary: '#475569',
    colorDanger: '#be123c',
    colorBackground: '#ffffff',
    fontFamily: '"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    fontSizeBase: '15px',
    borderRadius: '10px',
    spacingUnit: '4px'
  },
  rules: {
    '.Input': { border: '1px solid #e2e8f0', boxShadow: 'none' },
    '.Input:hover': { border: '1px solid #cbd5e1' },
    '.Input:focus': { border: '1px solid #f5c22b', boxShadow: '0 0 0 3px rgb(245 194 43 / 0.25)' },
    '.Tab': { border: '1px solid #e2e8f0', boxShadow: 'none' },
    '.Tab--selected': { border: '1px solid #0e1525', boxShadow: '0 0 0 1px #0e1525' },
    '.Label': { fontWeight: '600' }
  }
};

/** Idempotency key kept per hold, so a reload reuses the same Stripe PaymentIntent. */
function idempotencyKeyFor(holdId: string, renew = false): string {
  const storageKey = `mytix:checkout-key:${holdId}`;
  try {
    const existing = sessionStorage.getItem(storageKey);
    if (existing && !renew) return existing;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem(storageKey, fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
}

/* ------------------------------------------------------------ Payment form */

/**
 * Lives inside <Elements>. Payment counts as done only once Stripe confirms it;
 * the backend webhook marks the order PAID, which /checkout/complete waits for.
 */
function PaymentForm({
  orderNumber,
  totalCents,
  onConfirmingChange
}: {
  orderNumber: string;
  totalCents: number;
  onConfirmingChange: (confirming: boolean) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const completeUrl = `/checkout/complete?order=${encodeURIComponent(orderNumber)}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || submitting) return;

    setSubmitting(true);
    onConfirmingChange(true);
    setError(null);

    // Redirect-based methods (3D Secure, Afterpay) go to return_url; the rest resolve here.
    const { error: stripeError, paymentIntent } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}${completeUrl}` },
      redirect: 'if_required'
    });

    if (stripeError) {
      setError(stripeError.message || 'Your payment could not be completed. Please try again.');
      setSubmitting(false);
      onConfirmingChange(false);
      return;
    }

    if (paymentIntent && (paymentIntent.status === 'succeeded' || paymentIntent.status === 'processing')) {
      router.push(completeUrl);
      return;
    }

    setError('Your payment was not completed. Please try another payment method.');
    setSubmitting(false);
    onConfirmingChange(false);
  };

  return (
    <form onSubmit={handleSubmit}>
      {!ready && (
        <div className="space-y-3" aria-hidden>
          <Skeleton className="h-11 w-full rounded-lg" />
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-11 rounded-lg" />
            <Skeleton className="h-11 rounded-lg" />
          </div>
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      )}
      <div className={cx(!ready && 'h-0 overflow-hidden')}>
        <PaymentElement
          onReady={() => setReady(true)}
          options={{ layout: { type: 'tabs' }, wallets: { link: 'never' } }}
        />
      </div>

      {error && (
        <div role="alert" className="mt-4 flex items-start gap-2.5 rounded-lg border border-danger/20 bg-danger-light p-3.5 text-sm text-danger">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={!stripe || !elements || !ready || submitting}
        className="mt-6 inline-flex h-13 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-brand-400 text-base font-bold text-ink shadow-sm shadow-brand-400/30 transition-colors duration-150 hover:bg-brand-300 disabled:pointer-events-none disabled:opacity-50"
      >
        {submitting ? (
          <>
            <Spinner /> Processing payment…
          </>
        ) : (
          <>
            <Lock className="h-4 w-4" /> Pay {formatAud(totalCents)}
          </>
        )}
      </button>

      <p className="mt-3 text-center text-xs leading-relaxed text-faint">
        By paying, you agree to our{' '}
        <Link href="/terms" target="_blank" className="font-semibold text-muted underline underline-offset-2 hover:text-ink">
          Terms &amp; Conditions
        </Link>
        .
      </p>
    </form>
  );
}

/* --------------------------------------------------------------- Pieces */

function Steps() {
  const steps = ['Tickets', 'Payment', 'Confirmation'];
  return (
    <ol className="flex items-center gap-2 text-xs font-semibold sm:gap-3 sm:text-sm">
      {steps.map((label, i) => {
        const done = i === 0;
        const current = i === 1;
        return (
          <li key={label} className="flex items-center gap-2 sm:gap-3">
            <span className="flex items-center gap-2">
              <span
                className={cx(
                  'grid h-6 w-6 place-items-center rounded-full text-[11px] font-bold',
                  done && 'bg-ink text-white',
                  current && 'bg-brand-400 text-ink',
                  !done && !current && 'border border-line-strong text-faint'
                )}
              >
                {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={cx(current ? 'text-ink' : 'text-faint')}>{label}</span>
            </span>
            {i < steps.length - 1 && <span className="h-px w-6 bg-line-strong sm:w-10" />}
          </li>
        );
      })}
    </ol>
  );
}

function SectionCard({ step, title, children }: { step: number; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white p-5 shadow-xs sm:p-7">
      <h2 className="mb-5 flex items-center gap-3 text-base font-bold text-ink">
        <span className="grid h-7 w-7 place-items-center rounded-full bg-surface-2 text-xs font-bold text-muted">{step}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function TrustList() {
  const items = [
    { icon: Lock, text: 'Payments are encrypted and processed by Stripe' },
    { icon: ShieldCheck, text: 'Mytix never sees or stores your card details' },
    { icon: Mail, text: 'Your QR tickets are emailed as soon as payment clears' }
  ];
  return (
    <ul className="space-y-3">
      {items.map(({ icon: Icon, text }) => (
        <li key={text} className="flex items-start gap-3 text-sm text-muted">
          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-success" />
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

function seatLabel(seats: unknown): string | null {
  if (!Array.isArray(seats) || seats.length === 0) return null;
  const labels = seats
    .map((s) => (typeof s === 'string' ? s : (s as { label?: string; id?: string })?.label || (s as { id?: string })?.id))
    .filter(Boolean);
  return labels.length ? labels.join(', ') : null;
}

/* ------------------------------------------------------------ Checkout */

function CheckoutContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const holdId = searchParams.get('holdId');
  const { user } = useAuthStore();

  const [hold, setHold] = useState<Hold | null>(null);
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [startingSession, setStartingSession] = useState(false);
  const [timeLeft, setTimeLeft] = useState<number>(0);
  // While Stripe is confirming, the hold timer must not navigate the user away mid-payment.
  const confirmingRef = useRef(false);
  const startedRef = useRef(false);

  const backHref = hold?.eventSlug ? `/events/${hold.eventSlug}` : '/';

  useEffect(() => {
    if (!holdId) {
      router.push('/');
      return;
    }

    async function fetchHold() {
      try {
        const res = await fetchWithAuth(`${API_BASE}/holds/${holdId}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || data.message || 'Hold expired or not found');
        if (data.data?.status && data.data.status !== 'ACTIVE') {
          throw new Error('Your ticket reservation has expired. Please select tickets again.');
        }
        setHold(data.data);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Hold expired or not found');
        router.push('/');
      } finally {
        setLoading(false);
      }
    }
    fetchHold();
  }, [holdId, router]);

  // Reservation countdown
  useEffect(() => {
    if (!hold?.expiresAt) return;
    let interval: ReturnType<typeof setInterval> | null = null;
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.floor((new Date(hold.expiresAt).getTime() - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) {
        // Stop ticking first so the toast and redirect fire exactly once.
        if (interval) clearInterval(interval);
        interval = null;
        if (confirmingRef.current) return false;
        toast.error('Your ticket reservation has expired. Please select tickets again.');
        router.push(hold.eventSlug ? `/events/${hold.eventSlug}` : '/');
        return false;
      }
      return true;
    };
    if (updateCountdown()) {
      interval = setInterval(updateCountdown, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [hold?.expiresAt, hold?.eventSlug, router]);

  // Create the PENDING order + PaymentIntent so the payment form can show straight away.
  const startCheckout = useCallback(
    async (renewKey = false) => {
      if (!holdId) return;
      if (!STRIPE_PUBLISHABLE_KEY) {
        setSessionError('Payments are not available right now. Please try again later.');
        return;
      }
      setStartingSession(true);
      setSessionError(null);
      try {
        const res = await fetchWithAuth(`${API_BASE}/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKeyFor(holdId, renewKey)
          },
          body: JSON.stringify({ holdId })
        });
        const data = await res.json();

        if (!res.ok) {
          if (data.error?.code === 'HOLD_EXPIRED') {
            toast.error(data.error.message);
            router.push(backHref);
            return;
          }
          throw new Error(data.error?.message || data.message || 'We could not start your payment.');
        }

        const { orderNumber, payment, pricing } = data.data || {};
        if (!orderNumber || !payment?.clientSecret) {
          throw new Error('We could not start your payment.');
        }
        setSession({
          orderNumber,
          clientSecret: payment.clientSecret,
          totalCents: pricing?.totalCents ?? payment.amountCents
        });
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'We could not start your payment.');
      } finally {
        setStartingSession(false);
      }
    },
    [holdId, backHref, router]
  );

  useEffect(() => {
    if (!hold || startedRef.current) return;
    startedRef.current = true;
    startCheckout();
  }, [hold, startCheckout]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface">
        <Spinner className="h-8 w-8 text-brand-500" />
      </div>
    );
  }

  if (!hold) return null;

  const items: HoldItem[] =
    Array.isArray(hold.items) && hold.items.length > 0
      ? hold.items
      : [{ ticketTypeId: hold.ticketTypeId, ticketTypeName: hold.ticketTypeName, quantity: hold.quantity, totalCents: hold.totalCents, selectedSeats: hold.selectedSeats }];

  // Pricing comes from the backend (the same calculation the checkout charges).
  const subtotalCents = hold.pricing?.ticketTotalCents ?? hold.totalCents;
  const feeCents = hold.pricing?.buyerFeeCents ?? 0;
  const totalCents = session?.totalCents ?? hold.pricing?.totalCents ?? hold.totalCents;
  const ticketCount = items.reduce((n, i) => n + i.quantity, 0);

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;
  const timeFormatted = `${minutes}:${String(seconds).padStart(2, '0')}`;
  const timeLow = timeLeft > 0 && timeLeft <= 120;

  const eventDate = hold.eventStartsAt
    ? new Date(hold.eventStartsAt).toLocaleString('en-AU', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      })
    : 'Date to be announced';

  return (
    <div className="min-h-screen bg-surface pb-16">
      {holdId && <LeaveGuard holdId={holdId} expiresAt={hold.expiresAt} confirmingRef={confirmingRef} />}
      {/* Header */}
      <div className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Link
              href={backHref}
              aria-label="Back to event"
              className="grid h-9 w-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              <ChevronLeft className="h-4 w-4" />
            </Link>
            <div>
              <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
                <Lock className="h-4 w-4 text-success" /> Secure checkout
              </h1>
              <p className="text-xs text-faint">All prices in Australian dollars (AUD)</p>
            </div>
          </div>
          <Steps />
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 pt-6">
        {/* Reservation timer */}
        {timeLeft > 0 && (
          <div
            className={cx(
              'mb-6 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm',
              timeLow ? 'border-danger/20 bg-danger-light text-danger' : 'border-warning/20 bg-warning-light text-warning'
            )}
          >
            <Clock className="h-4 w-4 shrink-0" />
            <span>
              We&apos;re holding your {ticketCount === 1 ? 'ticket' : 'tickets'} for{' '}
              <span className="font-mono font-bold tabular-nums">{timeFormatted}</span>. Complete payment before the timer runs out.
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12 lg:gap-8">
          {/* Order summary: first on mobile, right column on desktop */}
          <aside className="lg:order-last lg:col-span-5 lg:sticky lg:top-24">
            <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-card">
              <div className="border-b border-line p-5 sm:p-6">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">Order summary</p>
                <h3 className="text-lg font-bold leading-snug text-ink">{hold.eventTitle}</h3>
                <p className="mt-2 flex items-center gap-2 text-sm text-muted">
                  <Calendar className="h-4 w-4 text-faint" /> {eventDate}
                </p>
              </div>

              <div className="space-y-3 p-5 sm:p-6">
                {items.map((item) => {
                  const lineCents = item.totalCents ?? (item.unitPriceCents || 0) * item.quantity;
                  const seats = seatLabel(item.selectedSeats);
                  return (
                    <div key={item.ticketTypeId} className="flex justify-between gap-4 text-sm">
                      <div>
                        <p className="flex items-center gap-2 font-semibold text-ink">
                          <Ticket className="h-4 w-4 text-faint" />
                          {item.quantity} × {item.ticketTypeName}
                        </p>
                        {seats && <p className="mt-0.5 pl-6 text-xs text-faint">Seats: {seats}</p>}
                      </div>
                      <span className="font-semibold tabular-nums text-ink">{formatAud(lineCents)}</span>
                    </div>
                  );
                })}

                <div className="flex justify-between border-t border-line pt-3 text-sm text-muted">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatAud(subtotalCents)}</span>
                </div>
                <div className="flex justify-between text-sm text-muted">
                  <span>Booking &amp; processing fee</span>
                  <span className="tabular-nums">{formatAud(feeCents)}</span>
                </div>

                <div className="flex items-end justify-between border-t border-line pt-4">
                  <span className="text-sm font-bold text-ink">Total</span>
                  <span className="text-2xl font-bold tabular-nums text-ink">
                    {formatAud(totalCents)} <span className="text-xs font-semibold text-faint">AUD</span>
                  </span>
                </div>
              </div>

              <div className="hidden border-t border-line bg-surface p-5 sm:p-6 lg:block">
                <TrustList />
              </div>
            </div>
          </aside>

          {/* Contact + payment */}
          <div className="space-y-6 lg:col-span-7">
            <SectionCard step={1} title="Ticket delivery">
              <div className="flex items-center gap-4 rounded-xl border border-line bg-surface p-4">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-400 text-sm font-bold text-ink">
                  {(user?.name || user?.email || 'M').charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{user?.name || 'Your account'}</p>
                  <p className="truncate text-sm text-muted">{user?.email || 'Your account email'}</p>
                </div>
              </div>
              <p className="mt-3 flex items-center gap-2 text-xs text-faint">
                <Mail className="h-3.5 w-3.5" /> Your tickets will be emailed here and saved to My Tickets.
              </p>
            </SectionCard>

            <SectionCard step={2} title="Payment">
              {session ? (
                <Elements stripe={getStripe()} options={{ clientSecret: session.clientSecret, appearance: stripeAppearance }}>
                  <PaymentForm
                    orderNumber={session.orderNumber}
                    totalCents={session.totalCents}
                    onConfirmingChange={(confirming) => {
                      confirmingRef.current = confirming;
                    }}
                  />
                </Elements>
              ) : sessionError ? (
                <div className="rounded-xl border border-danger/20 bg-danger-light p-5">
                  <p className="flex items-start gap-2.5 text-sm font-semibold text-danger">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    {sessionError}
                  </p>
                  <p className="mt-1 pl-6.5 text-xs text-muted">You have not been charged.</p>
                  <Button
                    variant="outline"
                    className="mt-4 ml-6.5"
                    loading={startingSession}
                    onClick={() => startCheckout(true)}
                  >
                    <RefreshCw className="h-4 w-4" /> Try again
                  </Button>
                </div>
              ) : (
                <div className="space-y-3" aria-busy="true" aria-label="Loading secure payment form">
                  <Skeleton className="h-11 w-full rounded-lg" />
                  <div className="grid grid-cols-2 gap-3">
                    <Skeleton className="h-11 rounded-lg" />
                    <Skeleton className="h-11 rounded-lg" />
                  </div>
                  <Skeleton className="h-11 w-full rounded-lg" />
                  <Skeleton className="mt-3 h-13 w-full rounded-xl" />
                </div>
              )}

              <div className="mt-6 flex items-center justify-center gap-2 border-t border-line pt-5 text-xs text-faint">
                <Lock className="h-3.5 w-3.5" />
                Secure payment powered by <span className="font-bold text-muted">Stripe</span>
              </div>
            </SectionCard>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-surface">
          <Spinner className="h-8 w-8 text-brand-500" />
        </div>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
