"use client";

import { useEffect, useRef } from 'react';
import Script from 'next/script';

export const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

interface GoogleIdentity {
  initialize: (config: { client_id: string; callback: (response: { credential: string }) => void }) => void;
  renderButton: (parent: HTMLElement, options: Record<string, string | number>) => void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

/** Google's own button: it is the only supported way to get an ID token from a click. */
export default function GoogleSignInButton({ onCredential }: { onCredential: (idToken: string) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const callbackRef = useRef(onCredential);

  useEffect(() => {
    callbackRef.current = onCredential;
  }, [onCredential]);

  const render = () => {
    const container = containerRef.current;
    const identity = window.google?.accounts.id;
    if (!container || !identity || !GOOGLE_CLIENT_ID) return;

    identity.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (response) => callbackRef.current(response.credential),
    });
    container.replaceChildren();
    identity.renderButton(container, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'continue_with',
      shape: 'pill',
      // Google allows 200-400px
      width: Math.max(200, Math.min(400, container.offsetWidth)),
    });
  };

  return (
    <>
      <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onReady={render} />
      <div ref={containerRef} className="flex min-h-11 w-full justify-center" />
    </>
  );
}
