import Link from 'next/link';
import { ArrowRight, CalendarDays, MapPin, Ticket } from 'lucide-react';
import SafeImage from '@/components/SafeImage';
import { Badge } from '@/components/ui/primitives';
import { formatDateTime, formatPrice, formatTime, formatVenue, getEventStatus, urgency } from '@/lib/event';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface EventCardProps {
  event: any;
  /** Optional highlight shown top-left on the poster, e.g. "#1 Trending". */
  badge?: string;
  /** Emphasise the badge in brand yellow instead of the neutral style. */
  badgeHighlight?: boolean;
  sizes?: string;
  priority?: boolean;
}

function PriceLabel({ status }: { status: ReturnType<typeof getEventStatus> }) {
  if (!status.isBookable) return <span className="text-sm font-semibold text-faint">Not available</span>;
  if (status.priceFrom > 0) return <span className="text-sm font-bold text-ink">{formatPrice(status.priceFrom)}</span>;
  if (status.isFree) return <span className="text-sm font-bold text-success">Free</span>;
  return <span className="text-sm font-semibold text-muted">See options</span>;
}

/**
 * The one event card used across the site: poster, badges, date, title, venue and a
 * "From $X · Tickets" footer. The whole card is a single link.
 */
export default function EventCard({
  event,
  badge,
  badgeHighlight = false,
  sizes = '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 25vw',
  priority = false,
}: EventCardProps) {
  const status = getEventStatus(event);
  const venue = formatVenue(event);
  const soon = status.isBookable ? urgency(status.startsAt) : undefined;

  return (
    <Link href={`/events/${event.slug}`} className="card card-hover group flex h-full flex-col overflow-hidden">
      <div className="relative aspect-16/11 overflow-hidden bg-surface-2">
        <SafeImage
          src={event.posterPath}
          alt={`${event.title} poster`}
          fill
          sizes={sizes}
          priority={priority}
          className="object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
        />

        {(badge || event.category) && (
          <div className="absolute left-3 top-3 max-w-[60%]">
            <Badge tone={badge && badgeHighlight ? 'brand' : 'neutral'}>{badge || event.category}</Badge>
          </div>
        )}

        <div className="absolute right-3 top-3 flex flex-col items-end gap-1">
          {status.isClosed ? (
            <Badge tone="dark">Booking closed</Badge>
          ) : status.isSoldOut ? (
            <Badge tone="danger">Sold out</Badge>
          ) : status.isLowStock ? (
            <Badge tone="warning">Only {status.available} left</Badge>
          ) : soon ? (
            <Badge tone="success">{soon}</Badge>
          ) : null}
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-4">
        <div>
          <p className="flex items-center gap-2 text-xs font-semibold text-brand-700">
            <CalendarDays className="h-4 w-4 shrink-0" />
            <span className="truncate">{formatDateTime(status.startsAt)}</span>
          </p>
          <h3 className="mt-2 line-clamp-2 text-[15px] font-bold leading-snug text-ink transition-colors group-hover:text-brand-700">
            {event.title}
          </h3>
          {venue && (
            <p className="mt-2 flex items-center gap-2 text-xs text-muted">
              <MapPin className="h-4 w-4 shrink-0 text-faint" />
              <span className="truncate">{venue}</span>
            </p>
          )}
        </div>

        <div className="mt-4 flex items-end justify-between border-t border-line pt-3">
          <div>
            <p className="text-xs text-faint">From</p>
            <PriceLabel status={status} />
          </div>
          {status.isBookable && (
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-ink">
              Tickets
              <ArrowRight className="h-4 w-4 text-brand-600 transition-transform group-hover:translate-x-0.5" />
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

/** Compact row used in date-grouped lists. */
export function EventRow({ event }: { event: any }) {
  const status = getEventStatus(event);
  const d = status.startsAt;
  const month = d ? d.toLocaleDateString('en-AU', { month: 'short' }).toUpperCase() : 'TBA';
  const day = d ? d.toLocaleDateString('en-AU', { day: '2-digit' }) : '—';

  return (
    <Link
      href={`/events/${event.slug}`}
      className="group grid grid-cols-[56px_1fr_auto] items-center gap-4 rounded-lg p-3 transition-colors duration-150 hover:bg-brand-50/60 sm:grid-cols-[56px_64px_1fr_auto]"
    >
      <div className="flex flex-col items-center rounded-lg bg-brand-50 py-2 ring-1 ring-inset ring-brand-200">
        <span className="t-label text-brand-700">{month}</span>
        <span className="text-lg font-extrabold leading-none text-ink">{day}</span>
      </div>

      <div className="relative hidden h-16 w-16 overflow-hidden rounded-lg border border-line bg-surface-2 sm:block">
        <SafeImage src={event.posterPath} alt="" fill sizes="64px" className="object-cover" />
      </div>

      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {event.category && <span className="text-xs font-semibold text-faint">{event.category}</span>}
          {status.isClosed ? (
            <span className="text-xs font-semibold text-faint">· Booking closed</span>
          ) : status.isSoldOut ? (
            <span className="text-xs font-semibold text-danger">· Sold out</span>
          ) : status.isLowStock ? (
            <span className="text-xs font-semibold text-warning">· Only {status.available} left</span>
          ) : null}
        </div>
        <h3 className="mt-0.5 truncate text-sm font-bold text-ink transition-colors group-hover:text-brand-700 sm:text-base">
          {event.title}
        </h3>
        <p className="truncate text-xs text-muted">{[formatVenue(event), formatTime(d)].filter(Boolean).join(' · ')}</p>
      </div>

      <div className="flex items-center gap-4">
        <div className="hidden text-right sm:block">
          <p className="text-xs text-faint">From</p>
          <PriceLabel status={status} />
        </div>
        {status.isBookable ? (
          <span className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-400 px-3 text-sm font-semibold text-ink transition-colors group-hover:bg-brand-300">
            <span className="hidden md:inline">Get tickets</span>
            <Ticket className="h-4 w-4" />
          </span>
        ) : (
          <span className="inline-flex h-9 items-center rounded-lg bg-surface-2 px-3 text-sm font-semibold text-faint">
            {status.isSoldOut ? 'Sold out' : 'Closed'}
          </span>
        )}
      </div>
    </Link>
  );
}
