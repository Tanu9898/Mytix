import { loadStripe, type Stripe } from '@stripe/stripe-js';

/**
 * Stripe.js loader shared across the app. loadStripe must run only once per page load,
 * so the promise is cached. Returns null when the publishable key is not configured.
 *
 * The key must be from the same Stripe mode (live/test) as the backend's secret key.
 */
let stripePromise: Promise<Stripe | null> | null = null;

export const STRIPE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '';

export function getStripe(): Promise<Stripe | null> {
  if (!STRIPE_PUBLISHABLE_KEY) return Promise.resolve(null);
  if (!stripePromise) {
    stripePromise = loadStripe(STRIPE_PUBLISHABLE_KEY);
  }
  return stripePromise;
}
