/**
 * When a ticket may be checked in. Scanning marks a ticket USED for good, so a scan outside
 * the event's own window (an organiser testing the scanner weeks early, say) must not burn
 * a customer's ticket.
 *
 * Window: from 2 hours before doors open (or 3 hours before the start when no door time is
 * set) until 12 hours after the start, which covers late-night shows.
 */
const OPENS_BEFORE_DOORS_MS = 2 * 60 * 60 * 1000;
const OPENS_BEFORE_START_MS = 3 * 60 * 60 * 1000;
const CLOSES_AFTER_START_MS = 12 * 60 * 60 * 1000;

export function getScanWindow(event) {
  const startsAt = new Date(event.startsAt);
  const opensAt = event.doorsOpenAt
    ? new Date(new Date(event.doorsOpenAt).getTime() - OPENS_BEFORE_DOORS_MS)
    : new Date(startsAt.getTime() - OPENS_BEFORE_START_MS);
  const closesAt = new Date(startsAt.getTime() + CLOSES_AFTER_START_MS);
  return { opensAt, closesAt };
}

function formatLocal(date, timeZone) {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "long",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: timeZone || "Australia/Sydney"
  }).format(date);
}

/**
 * @param {{ startsAt: Date, doorsOpenAt?: Date | null, venue?: { timezone?: string } | null }} event
 * @param {Date} at the scan time
 * @returns {{ allowed: true } | { allowed: false, reason: "TOO_EARLY" | "EVENT_ENDED", message: string }}
 */
export function checkScanWindow(event, at = new Date()) {
  if (!event?.startsAt) return { allowed: true };
  const { opensAt, closesAt } = getScanWindow(event);
  const tz = event.venue?.timezone;

  if (at < opensAt) {
    return {
      allowed: false,
      reason: "TOO_EARLY",
      message: `Entry opens on ${formatLocal(opensAt, tz)}. Ask the guest to come back then. The ticket has not been used.`
    };
  }
  if (at > closesAt) {
    return {
      allowed: false,
      reason: "EVENT_ENDED",
      message: "This event has ended. The ticket can no longer be used."
    };
  }
  return { allowed: true };
}
