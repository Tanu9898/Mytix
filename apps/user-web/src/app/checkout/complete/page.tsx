"use client";

import React, { useEffect, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle, XCircle, AlertCircle, Clock, Ticket } from 'lucide-react';
import { API_BASE } from '@/config/api';
import { fetchWithAuth } from '@/lib/fetchWithAuth';

const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 60_000;

type Phase =
  | 'checking'      // waiting for the Stripe webhook to mark the order PAID
  | 'paid'          // PAID and tickets generated
  | 'paid-pending'  // PAID but tickets still generating after the timeout
  | 'cancelled'     // sold out before payment settled: automatic full refund
  | 'refunded'
  | 'failed'        // FAILED / EXPIRED / Stripe redirect failed
  | 'slow'          // still PENDING after the timeout
  | 'error';        // order not found / not ours

/**
 * Landing page after a Stripe payment, both for in-page confirmations and for
 * redirect-based methods (3D Secure, Afterpay), where Stripe appends
 * ?payment_intent=...&redirect_status=... to the return_url.
 *
 * The frontend never marks an order paid: it polls the order until the backend
 * webhook has fulfilled it.
 */
function CheckoutCompleteContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const orderNumber = searchParams.get('order');
  const redirectStatus = searchParams.get('redirect_status');

  const [phase, setPhase] = useState<Phase>(redirectStatus === 'failed' ? 'failed' : 'checking');
  const [eventSlug, setEventSlug] = useState<string | null>(null);

  useEffect(() => {
    if (!orderNumber) {
      router.replace('/orders');
      return;
    }
    if (redirectStatus === 'failed') return;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    const poll = async () => {
      let status: string | undefined;
      let ticketCount = 0;
      try {
        const res = await fetchWithAuth(`${API_BASE}/orders/${encodeURIComponent(orderNumber)}`);
        if (res.status === 404 || res.status === 403) {
          if (!stopped) setPhase('error');
          return;
        }
        if (res.ok) {
          const data = await res.json();
          status = data.data?.status;
          ticketCount = Array.isArray(data.data?.tickets) ? data.data.tickets.length : 0;
          if (!stopped && data.data?.event?.slug) setEventSlug(data.data.event.slug);
        }
      } catch {
        // Network blip: keep polling until the deadline.
      }
      if (stopped) return;

      if (status === 'PAID' && ticketCount > 0) return setPhase('paid');
      if (status === 'CANCELLED') return setPhase('cancelled');
      if (status === 'REFUNDED') return setPhase('refunded');
      if (status === 'FAILED' || status === 'EXPIRED') return setPhase('failed');

      if (Date.now() >= deadline) {
        setPhase(status === 'PAID' ? 'paid-pending' : 'slow');
        return;
      }
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    };

    poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [orderNumber, redirectStatus, router]);

  // Tickets are ready: move on to them after a short pause.
  useEffect(() => {
    if (phase !== 'paid') return;
    const t = setTimeout(() => router.push('/tickets'), 2500);
    return () => clearTimeout(t);
  }, [phase, router]);

  const retryHref = eventSlug ? `/events/${eventSlug}` : '/';

  const content: Record<Phase, { icon: React.ReactNode; title: string; body: string; actions: React.ReactNode }> = {
    checking: {
      icon: <div className="w-12 h-12 border-4 border-amber-400 border-t-transparent rounded-full animate-spin" />,
      title: 'Confirming your payment…',
      body: 'Please keep this page open. This usually takes a few seconds.',
      actions: null
    },
    paid: {
      icon: <CheckCircle className="w-14 h-14 text-emerald-500" />,
      title: 'Payment successful!',
      body: 'Your tickets are ready. Taking you to them now…',
      actions: <PrimaryLink href="/tickets">View my tickets</PrimaryLink>
    },
    'paid-pending': {
      icon: <CheckCircle className="w-14 h-14 text-emerald-500" />,
      title: 'Payment confirmed',
      body: 'Your tickets are being generated and will appear in My Tickets shortly. We will also email them to you.',
      actions: <PrimaryLink href="/tickets">Go to my tickets</PrimaryLink>
    },
    cancelled: {
      icon: <AlertCircle className="w-14 h-14 text-amber-500" />,
      title: 'Tickets sold out',
      body: 'The tickets sold out before your payment went through. A full refund has been started automatically and will reach your account in a few business days.',
      actions: <PrimaryLink href="/orders">View my orders</PrimaryLink>
    },
    refunded: {
      icon: <AlertCircle className="w-14 h-14 text-amber-500" />,
      title: 'Order refunded',
      body: 'This order has been refunded. The money will reach your account in a few business days.',
      actions: <PrimaryLink href="/orders">View my orders</PrimaryLink>
    },
    failed: {
      icon: <XCircle className="w-14 h-14 text-red-500" />,
      title: 'Payment not completed',
      body: 'Your payment did not go through and you have not been charged. Please select your tickets again and retry.',
      actions: <PrimaryLink href={retryHref}>Try again</PrimaryLink>
    },
    slow: {
      icon: <Clock className="w-14 h-14 text-amber-500" />,
      title: 'Still processing',
      body: 'Your payment is taking longer than usual to confirm. If it succeeds, your order and tickets will appear in My Orders shortly. You will not be charged twice.',
      actions: <PrimaryLink href="/orders">View my orders</PrimaryLink>
    },
    error: {
      icon: <XCircle className="w-14 h-14 text-red-500" />,
      title: 'Order not found',
      body: 'We could not find this order on your account.',
      actions: <PrimaryLink href="/orders">View my orders</PrimaryLink>
    }
  };

  const view = content[phase];

  return (
    <div className="min-h-screen bg-gray-50/70 flex items-center justify-center px-4 py-16">
      <div className="max-w-md w-full bg-white rounded-3xl shadow-[0_2px_20px_rgba(0,0,0,0.04)] border border-gray-100 p-8 text-center">
        <div className="flex justify-center mb-5">{view.icon}</div>
        <h1 className="text-2xl font-black text-gray-900 tracking-tight">{view.title}</h1>
        <p className="text-sm text-slate-600 mt-3 leading-relaxed">{view.body}</p>
        {orderNumber && (
          <p className="mt-4 inline-flex items-center gap-1.5 text-xs font-bold text-slate-400">
            <Ticket className="w-3.5 h-3.5" /> Order {orderNumber}
          </p>
        )}
        {view.actions && <div className="mt-6">{view.actions}</div>}
      </div>
    </div>
  );
}

function PrimaryLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex w-full items-center justify-center bg-[#F6C636] hover:bg-amber-400 text-slate-950 font-black py-3.5 rounded-2xl transition-colors"
    >
      {children}
    </Link>
  );
}

export default function CheckoutCompletePage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-amber-400 border-t-transparent"></div>
      </div>
    }>
      <CheckoutCompleteContent />
    </Suspense>
  );
}
