"use client";

import React, { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { API_BASE } from '@/config/api';
import { fetchWithAuth } from '@/lib/fetchWithAuth';
import { getStripe, STRIPE_PUBLISHABLE_KEY } from '@/lib/stripe';
import {
  CheckCircle,
  ShieldCheck,
  ChevronLeft,
  Calendar,
  Mail,
  Clock,
  Ticket,
  Lock,
  AlertCircle
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '@/store/useAuthStore';

type CheckoutSession = {
  orderNumber: string;
  clientSecret: string;
  totalCents: number;
};

/**
 * Stripe payment form. Lives inside <Elements>, so it can use the Stripe hooks.
 * Payment is only treated as done after Stripe confirms it; the order itself is marked
 * PAID by the backend webhook, which /checkout/complete waits for.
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

    // Redirect-based methods (3D Secure, Afterpay) send the user to return_url;
    // everything else resolves here without leaving the page.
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
    <form onSubmit={handleSubmit} className="space-y-5">
      <PaymentElement onReady={() => setReady(true)} options={{ layout: 'tabs' }} />

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-sm font-semibold text-red-700 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={!stripe || !elements || !ready || submitting}
        className="w-full bg-[#635BFF] hover:bg-[#5348E8] text-white font-black py-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg shadow-[#635BFF]/25 transition-all disabled:opacity-50 text-base cursor-pointer"
      >
        {submitting ? (
          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
        ) : (
          <>
            <Lock className="w-4 h-4 stroke-[2.5]" />
            Pay ${(totalCents / 100).toFixed(2)} AUD
          </>
        )}
      </button>
    </form>
  );
}

function CheckoutContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const holdId = searchParams.get('holdId');
  const { user } = useAuthStore();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [hold, setHold] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [timeLeft, setTimeLeft] = useState<number>(0);
  // One idempotency key per checkout attempt, so a double click or retry never creates two payments.
  const idempotencyKeyRef = useRef<string | null>(null);
  // While Stripe is confirming, the hold timer must not navigate the user away mid-payment.
  const confirmingRef = useRef(false);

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
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (err: any) {
        toast.error(err.message);
        router.push('/');
      } finally {
        setLoading(false);
      }
    }
    fetchHold();
  }, [holdId, router]);

  // Reservation countdown timer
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
        toast.error("Your ticket reservation has expired. Please select tickets again.");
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

  // Step 1: create the PENDING order + Stripe PaymentIntent, then show the Stripe payment form.
  const startCheckout = async () => {
    if (processing || session) return;
    if (!STRIPE_PUBLISHABLE_KEY) {
      toast.error('Payments are not available right now. Please try again later.');
      return;
    }
    setProcessing(true);
    try {
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = crypto.randomUUID();
      }
      const res = await fetchWithAuth(`${API_BASE}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current
        },
        body: JSON.stringify({ holdId })
      });
      const data = await res.json();

      if (!res.ok) {
        // Retrying after an error must be a new attempt with a new key.
        idempotencyKeyRef.current = null;
        if (data.error?.code === 'HOLD_EXPIRED') {
          toast.error(data.error.message);
          router.push(hold?.eventSlug ? `/events/${hold.eventSlug}` : '/');
          return;
        }
        throw new Error(data.error?.message || data.message || 'Could not start payment. Please try again.');
      }

      const { orderNumber, payment, pricing } = data.data || {};
      if (!orderNumber || !payment?.clientSecret) {
        throw new Error('Could not start payment. Please try again.');
      }

      setSession({
        orderNumber,
        clientSecret: payment.clientSecret,
        totalCents: pricing?.totalCents ?? payment.amountCents
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setProcessing(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-amber-400 border-t-transparent"></div>
      </div>
    );
  }

  if (!hold) return null;

  // Pricing comes from the backend (same calculation the checkout charges); never computed here.
  const totalAmount = (hold.pricing?.ticketTotalCents ?? hold.totalCents) / 100;
  const fee = (hold.pricing?.buyerFeeCents ?? 0) / 100;
  const finalAmount = (hold.pricing?.totalCents ?? hold.totalCents) / 100;

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;
  const timeFormatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  return (
    <div className="min-h-screen bg-gray-50/70 py-10">
      <div className="max-w-5xl mx-auto px-4">
        
        {/* Top Navigation & Status Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
          <div>
            <button 
              onClick={() => router.back()} 
              className="flex items-center text-sm font-bold text-gray-500 hover:text-gray-900 mb-2 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4 mr-1" /> Back
            </button>
            <div className="flex items-center gap-3">
              <h1 className="text-3xl font-black text-gray-900 tracking-tight">Checkout</h1>
              <span className="text-[11px] font-black uppercase tracking-wider bg-slate-900 text-amber-300 border border-slate-700 px-2.5 py-0.5 rounded-full flex items-center gap-1.5">
                🇦🇺 Australia (AUD)
              </span>
            </div>
          </div>

          {/* Reservation Countdown Pill */}
          {timeLeft > 0 && (
            <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-950 shadow-2xs self-start sm:self-auto">
              <Clock className="w-4 h-4 text-amber-600 animate-pulse" />
              <div className="text-xs font-semibold">
                Tickets reserved for: <span className="font-mono font-black text-amber-900 text-sm">{timeFormatted}</span>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          
          {/* Left Main Section */}
          <div className="lg:col-span-7 space-y-6">

            {/* Mobile Order Summary Header Card (Hidden on Desktop) */}
            <div className="lg:hidden bg-slate-950 text-white p-5 rounded-3xl shadow-md border border-slate-800">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5 text-amber-400 text-xs font-extrabold uppercase tracking-wider">
                  <Ticket className="w-3.5 h-3.5" /> Order Summary
                </div>
                <span className="text-base font-black text-amber-400">
                  ${finalAmount.toFixed(2)} <span className="text-[10px] text-slate-400 uppercase">AUD</span>
                </span>
              </div>
              <h3 className="text-base font-black text-white leading-snug truncate">{hold.eventTitle}</h3>
              <p className="text-xs text-slate-400 mt-1">
                {Array.isArray(hold.items) && hold.items.length > 1
                  ? hold.items.map((i: any) => `${i.quantity} × ${i.ticketTypeName}`).join(', ')
                  : `${hold.quantity} × ${hold.ticketTypeName}`}{' '}
                • Includes AUD processing fee
              </p>
            </div>

            {/* 1. Ticket Delivery / Account Card */}
            <div className="bg-white p-6 sm:p-7 rounded-3xl shadow-[0_2px_16px_rgba(0,0,0,0.03)] border border-gray-100">
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-700">
                    <Mail className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-extrabold text-gray-900 leading-tight">Digital Ticket Delivery</h2>
                    <p className="text-xs text-gray-500 mt-0.5">Your e-tickets & signed QR entry passes will be sent here</p>
                  </div>
                </div>
                <span className="text-[11px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600" /> Logged In
                </span>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-[#F6C636] text-slate-950 font-black text-base flex items-center justify-center shrink-0 shadow-2xs">
                    {(user?.name || 'A').charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-gray-900">{user?.name || 'Registered Attendee'}</p>
                    <p className="text-xs font-semibold text-gray-500 mt-0.5">{user?.email || 'Registered account email'}</p>
                  </div>
                </div>
                <span className="text-[11px] font-bold text-slate-400 hidden sm:inline-block">Instant QR Generation</span>
              </div>
            </div>

            {/* 2. Stripe Payment Method Card */}
            <div className="bg-white p-6 sm:p-7 rounded-3xl shadow-[0_2px_16px_rgba(0,0,0,0.03)] border border-gray-100">
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF]">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-extrabold text-gray-900 leading-tight">Payment via Stripe</h2>
                      <span className="text-[10px] font-black uppercase tracking-wider bg-[#635BFF] text-white px-2 py-0.5 rounded-full">
                        Stripe
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">Secure Australian payment gateway</p>
                  </div>
                </div>
                <span className="text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> SSL Encrypted
                </span>
              </div>

              {/* Stripe Payment Element: renders every method enabled on the Stripe account
                  (Card, Apple Pay, Google Pay, Afterpay, ...) */}
              {session ? (
                <Elements
                  stripe={getStripe()}
                  options={{
                    clientSecret: session.clientSecret,
                    appearance: {
                      theme: 'stripe',
                      variables: { colorPrimary: '#635BFF', borderRadius: '12px' }
                    }
                  }}
                >
                  <PaymentForm
                    orderNumber={session.orderNumber}
                    totalCents={session.totalCents}
                    onConfirmingChange={(confirming) => {
                      confirmingRef.current = confirming;
                    }}
                  />
                </Elements>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-slate-600">
                    Pay by card, Apple Pay, Google Pay or Afterpay. Your payment options appear once you continue.
                  </p>
                  <button
                    onClick={startCheckout}
                    disabled={processing}
                    className="w-full bg-[#635BFF] hover:bg-[#5348E8] text-white font-black py-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg shadow-[#635BFF]/25 transition-all disabled:opacity-50 text-base cursor-pointer"
                  >
                    {processing ? (
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    ) : (
                      <>
                        <Lock className="w-4 h-4 stroke-[2.5]" />
                        Continue to payment
                      </>
                    )}
                  </button>
                </div>
              )}

              <div className="mt-5 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/60 flex items-center gap-2.5 text-xs text-slate-500">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Processed securely in Australia via Stripe. Card details are never stored on our servers.</span>
              </div>
            </div>

          </div>

          {/* Right Summary Section */}
          <div className="lg:col-span-5">
            <div className="bg-white rounded-3xl shadow-[0_2px_20px_rgba(0,0,0,0.04)] border border-gray-100 sticky top-24 overflow-hidden">
               
               {/* Event Card Header */}
               <div className="p-6 bg-slate-950 text-white relative">
                  <div className="flex items-center gap-2 text-amber-400 text-xs font-extrabold uppercase tracking-wider mb-2">
                    <Ticket className="w-3.5 h-3.5" /> Confirmed Hold
                  </div>
                  <h3 className="text-lg font-black text-white leading-snug">{hold.eventTitle}</h3>
                  <div className="flex items-center gap-2 text-slate-300 text-xs mt-3 font-semibold">
                    <Calendar className="w-3.5 h-3.5 text-amber-400" /> 
                    {hold.eventStartsAt
                      ? new Date(hold.eventStartsAt).toLocaleString('en-AU', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
                      : 'Date TBA'}
                  </div>
               </div>
               
               {/* Pricing Breakdown in AUD */}
               <div className="p-6">
                  <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-4">Order Summary (AUD)</h4>
                  
                  <div className="space-y-3 mb-6">
                    {/* One line per ticket category (a booking can mix e.g. VIP + Standard) */}
                    {(Array.isArray(hold.items) && hold.items.length > 0
                      ? hold.items
                      : [{ ticketTypeId: hold.ticketTypeId, ticketTypeName: hold.ticketTypeName, quantity: hold.quantity, totalCents: hold.totalCents }]
                    ).map((item: any) => (
                      <div key={item.ticketTypeId} className="flex justify-between text-sm text-slate-600">
                        <span className="font-semibold">{item.quantity} × {item.ticketTypeName}</span>
                        <span className="font-bold text-slate-900">
                          ${((item.totalCents ?? (item.unitPriceCents || 0) * item.quantity) / 100).toFixed(2)} AUD
                        </span>
                      </div>
                    ))}
                    <div className="flex justify-between text-sm text-slate-600">
                      <span className="font-semibold">Processing & Booking Fee</span>
                      <span className="font-bold text-slate-900">${fee.toFixed(2)} AUD</span>
                    </div>
                  </div>

                  <div className="border-t border-dashed border-gray-200 pt-4 mb-6">
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="text-sm font-black text-slate-900 block">Total Payable</span>
                        <span className="text-[11px] text-slate-400 font-semibold">All prices in Australian Dollars (AUD)</span>
                      </div>
                      <span className="text-2xl font-black text-amber-600">
                        ${finalAmount.toFixed(2)} <span className="text-xs text-slate-500 font-bold">AUD</span>
                      </span>
                    </div>
                  </div>

                  {/* Before payment starts: continue button. After: the Pay button lives in the Stripe form. */}
                  {session ? (
                    <div className="p-3.5 rounded-2xl bg-[#635BFF]/5 border border-[#635BFF]/20 text-xs font-semibold text-slate-600 flex items-center gap-2.5">
                      <Lock className="w-4 h-4 text-[#635BFF] shrink-0" />
                      <span>Enter your payment details in the Stripe form to complete your order.</span>
                    </div>
                  ) : (
                    <button
                      onClick={startCheckout}
                      disabled={processing}
                      className="w-full bg-[#635BFF] hover:bg-[#5348E8] text-white font-black py-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg shadow-[#635BFF]/25 transition-all disabled:opacity-50 text-base cursor-pointer hover:scale-[1.01]"
                    >
                      {processing ? (
                        <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      ) : (
                        <>
                          <Lock className="w-4 h-4 stroke-[2.5]" />
                          Continue to pay ${finalAmount.toFixed(2)} AUD
                        </>
                      )}
                    </button>
                  )}

                  <div className="mt-4 flex items-center justify-center gap-2 text-xs text-slate-400 font-semibold">
                    <ShieldCheck className="w-4 h-4 text-emerald-500" />
                    <span>Stripe Australia • PCI-DSS Level 1 Certified</span>
                  </div>
               </div>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-amber-400 border-t-transparent"></div>
      </div>
    }>
      <CheckoutContent />
    </Suspense>
  );
}
