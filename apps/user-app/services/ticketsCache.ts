/**
 * Set after a payment succeeds so the next visit to My Tickets refetches at once instead of
 * showing the list it already has.
 */
let stale = false;

export function markTicketsStale() {
  stale = true;
}

export function takeTicketsStale(): boolean {
  const was = stale;
  stale = false;
  return was;
}
