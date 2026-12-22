"use client";

import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { API_BASE } from '@/config/api';
import { Button } from '@/components/ui/primitives';
import { setBackGuard } from '@/lib/backGuard';
import { fetchWithAuth } from '@/lib/fetchWithAuth';

/** Tells the navbar to re-read the user's active holds straight away. */
const HOLDS_CHANGED_EVENT = 'mytix:holds-changed';

// Don't keep the user waiting on a slow release; the hold also expires by itself.
const RELEASE_WAIT_MS = 4000;

type Destination = { type: 'back' } | { type: 'link'; href: string };

/**
 * Asks "Stay" or "Release & Leave" before the user leaves checkout with a live reservation.
 * Covers browser back/forward and in-site links. Refresh and tab close only get the browser's
 * own prompt and never release the hold, so a reload keeps the booking.
 */
export function LeaveGuard({
  holdId,
  expiresAt,
  confirmingRef
}: {
  holdId: string;
  expiresAt: string;
  confirmingRef: RefObject<boolean>;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const leavingRef = useRef(false);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [releasing, setReleasing] = useState(false);

  useEffect(() => {
    const checkoutUrl = window.location.href;
    const checkoutState = window.history.state;

    const guarding = () =>
      !leavingRef.current && (confirmingRef.current || new Date(expiresAt).getTime() > Date.now());

    const ask = (next: Destination) => {
      if (confirmingRef.current) {
        toast.error('Payment in progress. Please wait until it has finished.');
        return;
      }
      setDestination(next);
      if (!dialogRef.current?.open) dialogRef.current?.showModal();
    };

    // Runs before the Next.js router's own popstate listener (see lib/backGuard).
    const onPopState = (e: PopStateEvent) => {
      if (window.location.href === checkoutUrl || !guarding()) return;
      e.stopImmediatePropagation();
      // Put checkout back on top of the entry the user was heading to, so history.back() reaches it.
      window.history.pushState(checkoutState, '', checkoutUrl);
      ask({ type: 'back' });
    };

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname || !guarding()) return;
      e.preventDefault();
      e.stopPropagation();
      ask({ type: 'link', href: `${url.pathname}${url.search}${url.hash}` });
    };

    // Not while confirming: Stripe itself may redirect (3D Secure, Afterpay).
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (guarding() && !confirmingRef.current) e.preventDefault();
    };

    const clearBackGuard = setBackGuard(onPopState);
    window.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      clearBackGuard();
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [expiresAt, confirmingRef]);

  const releaseAndLeave = async () => {
    if (!destination || releasing) return;
    setReleasing(true);
    const release = fetchWithAuth(`${API_BASE}/holds/${holdId}`, { method: 'DELETE' }, { redirectOnFail: false })
      .then(() => window.dispatchEvent(new Event(HOLDS_CHANGED_EVENT)))
      .catch(() => {});
    await Promise.race([release, new Promise((resolve) => setTimeout(resolve, RELEASE_WAIT_MS))]);

    leavingRef.current = true;
    dialogRef.current?.close();
    if (destination.type === 'back') window.history.back();
    // Replace, so Back does not return to a checkout whose tickets are gone.
    else router.replace(destination.href);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="leave-checkout-title"
      aria-describedby="leave-checkout-text"
      onCancel={(e) => {
        if (releasing) e.preventDefault();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-line bg-white p-6 text-ink shadow-xl backdrop:bg-ink/50"
    >
      <h2 id="leave-checkout-title" className="text-lg font-bold">Leave checkout?</h2>
      <p id="leave-checkout-text" className="mt-2 text-sm leading-relaxed text-muted">
        Your reserved tickets will be released for other people to book.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
        <Button className="sm:flex-1" disabled={releasing} onClick={() => dialogRef.current?.close()}>
          Stay
        </Button>
        <Button variant="outline" className="sm:flex-1" loading={releasing} onClick={releaseAndLeave}>
          Release &amp; Leave
        </Button>
      </div>
    </dialog>
  );
}
