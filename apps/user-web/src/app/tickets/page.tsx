"use client";

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Calendar, Download, Loader2, MapPin, QrCode, Share2, Ticket as TicketIcon, User } from 'lucide-react';
import QRCode from 'react-qr-code';
import { toast } from 'sonner';

import { useAuthStore } from '@/store/useAuthStore';
import { API_BASE } from '@/config/api';
import { fetchWithAuth } from '@/lib/fetchWithAuth';
import SafeImage from '@/components/SafeImage';
import { cx } from '@/components/ui/primitives';

type TicketStatus = 'VALID' | 'USED' | 'CANCELLED' | 'REFUNDED' | string;

type Ticket = {
  id: string;
  attendeeName: string;
  qrToken?: string;
  status: TicketStatus;
  sectionName?: string | null;
  seatRow?: string | null;
  seatNumber?: string | null;
  order?: {
    orderNumber?: string;
    event?: {
      id?: string;
      title?: string;
      slug?: string;
      startsAt?: string;
      venue?: { name?: string; city?: string };
    };
  };
};

type EventExtras = { posterPath?: string | null; category?: string | null };

const STATUS_STYLE: Record<string, { label: string; cls: string; dot: string }> = {
  VALID: { label: 'Valid', cls: 'bg-success-light text-success border-success/20', dot: 'bg-success' },
  USED: { label: 'Used', cls: 'bg-surface-2 text-muted border-line', dot: 'bg-faint' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-danger-light text-danger border-danger/20', dot: 'bg-danger' },
  REFUNDED: { label: 'Refunded', cls: 'bg-warning-light text-warning border-warning/20', dot: 'bg-warning' },
};

function StatusBadge({ status }: { status: TicketStatus }) {
  const s = STATUS_STYLE[status] || STATUS_STYLE.USED;
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wider', s.cls)}>
      <span className={cx('h-1.5 w-1.5 rounded-full', s.dot)} />
      {s.label}
    </span>
  );
}

function seatText(t: Ticket): string | null {
  const parts = [
    t.sectionName,
    t.seatRow ? `Row ${t.seatRow}` : null,
    t.seatNumber ? `Seat ${t.seatNumber}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' • ') : null;
}

export default function MyTicketsPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuthStore();
  const [upcoming, setUpcoming] = useState<Ticket[]>([]);
  const [past, setPast] = useState<Ticket[]>([]);
  const [extras, setExtras] = useState<Record<string, EventExtras>>({});
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth');
      return;
    }
    if (!user) return;

    (async () => {
      try {
        const res = await fetchWithAuth(`${API_BASE}/me/tickets`);
        if (!res.ok) return;
        const data = await res.json();
        const list: Ticket[] = data.data || [];
        // Split by event date once, when the tickets arrive.
        const now = Date.now();
        const up: Ticket[] = [];
        const old: Ticket[] = [];
        for (const t of list) {
          const startsAt = t.order?.event?.startsAt ? new Date(t.order.event.startsAt).getTime() : null;
          if (startsAt !== null && startsAt < now) old.push(t);
          else up.push(t);
        }
        up.sort((a, b) => new Date(a.order?.event?.startsAt || 0).getTime() - new Date(b.order?.event?.startsAt || 0).getTime());
        setUpcoming(up);
        setPast(old);

        // Poster + category are not on the tickets endpoint: read them from each event once.
        const slugs = [...new Set(list.map((t) => t.order?.event?.slug).filter(Boolean) as string[])];
        const entries = await Promise.all(
          slugs.map(async (slug) => {
            try {
              const r = await fetch(`${API_BASE}/events/${slug}`);
              if (!r.ok) return [slug, {}] as const;
              const j = await r.json();
              const e = j.data || j;
              return [slug, { posterPath: e.posterPath, category: e.category }] as const;
            } catch {
              return [slug, {}] as const;
            }
          })
        );
        setExtras(Object.fromEntries(entries));
      } catch (error) {
        console.error('Failed to fetch tickets:', error);
      } finally {
        setLoading(false);
      }
    })();
  }, [user, authLoading, router]);

  const handleShare = async (ticket: Ticket) => {
    const event = ticket.order?.event || {};
    const venue = event.venue || {};
    const eventDate = event.startsAt ? new Date(event.startsAt) : null;
    const when = eventDate
      ? `${eventDate.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} at ${eventDate.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })}`
      : 'Date TBA';
    const eventUrl = event.slug ? `${window.location.origin}/events/${event.slug}` : '';

    // Only event details are shared. The QR token is the ticket itself, so it never leaves this page.
    const text = `🎟️ I'm going to ${event.title || 'an event'}!\n\nDate: ${when}\nVenue: ${[venue.name, venue.city].filter(Boolean).join(', ') || 'Australia'}${eventUrl ? `\n\nGet tickets on Mytix: ${eventUrl}` : ''}`;

    if (navigator.share) {
      try {
        await navigator.share({ title: event.title || 'Mytix event', text });
        return;
      } catch {
        // user cancelled
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Event details copied to clipboard!');
    } catch {
      toast.error('Could not copy event details');
    }
  };

  // The printable ticket needs the auth header, so it is fetched here and opened as a page
  // the browser can print or save as PDF.
  const handleDownload = async (ticket: Ticket) => {
    const win = window.open('', '_blank');
    setDownloadingId(ticket.id);
    try {
      const res = await fetchWithAuth(`${API_BASE}/tickets/${ticket.id}/view`);
      if (!res.ok) throw new Error();
      const html = await res.text();
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      if (win) win.location.href = url;
      else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      win?.close();
      toast.error('Could not open your ticket. Please try again.');
    } finally {
      setDownloadingId(null);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-surface">
        <Loader2 className="mb-4 h-10 w-10 animate-spin text-brand-500" />
        <p className="font-medium text-muted">Loading your tickets...</p>
      </div>
    );
  }

  const list = tab === 'upcoming' ? upcoming : past;

  return (
    <div className="min-h-screen bg-linear-to-b from-brand-50/70 via-white to-surface py-10 sm:py-14">
      <div className="mx-auto max-w-5xl px-4 sm:px-6">
        {/* Header */}
        <div className="mb-8 flex items-center gap-4">
          <div className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-brand-400 text-ink shadow-md shadow-brand-400/30">
            <TicketIcon className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">My Tickets</h1>
            <p className="mt-1 text-muted">Manage and view your purchased tickets for upcoming events.</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="mb-8 flex gap-6 border-b border-line">
          {([
            ['upcoming', `Upcoming (${upcoming.length})`],
            ['past', `Past Events (${past.length})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={cx(
                '-mb-px cursor-pointer border-b-2 pb-3 text-sm font-semibold sm:text-base',
                tab === key ? 'border-brand-400 text-ink' : 'border-transparent text-faint'
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {list.length === 0 ? (
          <div className="rounded-2xl border border-line bg-white p-12 text-center shadow-card">
            <div className="mx-auto mb-6 grid h-20 w-20 place-items-center rounded-full border border-brand-100 bg-brand-50">
              <TicketIcon className="h-9 w-9 text-brand-500" />
            </div>
            <h3 className="mb-2 text-2xl font-bold text-ink">
              {tab === 'upcoming' ? 'No upcoming tickets' : 'No past events yet'}
            </h3>
            <p className="mx-auto mb-8 max-w-md text-muted">
              {tab === 'upcoming'
                ? 'Explore what’s happening and grab your tickets!'
                : 'Tickets for events you have attended will appear here.'}
            </p>
            {tab === 'upcoming' && (
              <Link
                href="/events"
                className="inline-flex h-12 items-center rounded-full bg-brand-400 px-8 font-bold text-ink shadow-sm shadow-brand-400/30"
              >
                Explore Events
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-8">
            {list.map((ticket) => {
              const event = ticket.order?.event || {};
              const venue = event.venue || {};
              const extra = (event.slug && extras[event.slug]) || {};
              const eventDate = event.startsAt ? new Date(event.startsAt) : null;
              const formattedDate = eventDate
                ? eventDate.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
                : 'Date TBA';
              const formattedTime = eventDate
                ? eventDate.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })
                : '';
              const venueLine = [venue.name, venue.city].filter(Boolean).join(', ') || 'Venue TBA';
              const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([venue.name, venue.city, 'Australia'].filter(Boolean).join(', '))}`;
              const seats = seatText(ticket);
              const shortId = ticket.id.split('-')[0].toUpperCase();
              const usable = ticket.status === 'VALID';

              return (
                <article
                  key={ticket.id}
                  className="relative flex flex-col overflow-hidden rounded-3xl border border-line bg-white shadow-card md:flex-row"
                >
                  {/* Left: event + ticket details */}
                  <div className="flex-1 p-6 sm:p-8">
                    <div className="flex items-center gap-5">
                      <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-surface-2 shadow-md sm:h-28 sm:w-28">
                        <SafeImage src={extra.posterPath} alt="" fill sizes="112px" className="object-cover" />
                      </div>
                      <div className="min-w-0">
                        <StatusBadge status={ticket.status} />
                        <h2 className="mt-2.5 text-xl font-bold leading-tight text-ink sm:text-2xl">{event.title || 'Event'}</h2>
                        <p className="mt-1 truncate text-sm text-muted">
                          {[extra.category, venue.city].filter(Boolean).join(' • ') || 'Live event'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-6 divide-y divide-line rounded-2xl bg-surface px-5">
                      <div className="flex items-start gap-3.5 py-4">
                        <Calendar className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
                        <p className="font-semibold text-ink">
                          {formattedDate}
                          {formattedTime && <span className="text-muted"> • {formattedTime}</span>}
                        </p>
                      </div>
                      <div className="flex items-start gap-3.5 py-4">
                        <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
                        <div className="min-w-0">
                          <p className="font-semibold text-ink">{venueLine}</p>
                          <a
                            href={mapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm font-medium text-brand-700 underline underline-offset-2"
                          >
                            Open Maps
                          </a>
                        </div>
                      </div>
                      <div className="flex items-start gap-3.5 py-4">
                        <User className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
                        <div className="min-w-0">
                          <p className="font-semibold text-ink">{ticket.attendeeName}</p>
                          <p className="text-sm text-muted">
                            Ticket ID: {shortId}
                            {seats && <> • {seats}</>}
                            {ticket.order?.orderNumber && <> • Order {ticket.order.orderNumber}</>}
                          </p>
                        </div>
                      </div>
                    </div>

                    {event.slug && (
                      <div className="mt-5">
                        <Link
                          href={`/events/${event.slug}`}
                          className="inline-flex h-11 items-center rounded-xl border border-line bg-white px-5 text-sm font-semibold text-ink"
                        >
                          View Event Details
                        </Link>
                      </div>
                    )}
                  </div>

                  {/* Perforation: dashed line with punched notches */}
                  <div className="relative hidden w-px md:block">
                    <div className="absolute inset-y-6 left-0 border-l-2 border-dashed border-line" />
                    <div className="absolute -top-4 -left-4 h-8 w-8 rounded-full border border-line bg-brand-50" />
                    <div className="absolute -bottom-4 -left-4 h-8 w-8 rounded-full border border-line bg-surface" />
                  </div>
                  <div className="relative h-px md:hidden">
                    <div className="absolute inset-x-6 top-0 border-t-2 border-dashed border-line" />
                    <div className="absolute -top-4 -left-4 h-8 w-8 rounded-full border border-line bg-white" />
                    <div className="absolute -top-4 -right-4 h-8 w-8 rounded-full border border-line bg-white" />
                  </div>

                  {/* Right: QR + actions */}
                  <div className="flex shrink-0 flex-col items-center justify-center gap-4 p-6 sm:p-8 md:w-80">
                    <div className="relative w-full max-w-56 rounded-2xl border border-line bg-white p-5 shadow-xs">
                      <div className={cx(!usable && 'opacity-15 blur-[2px]')}>
                        <QRCode
                          value={ticket.qrToken || ticket.id}
                          size={256}
                          style={{ height: 'auto', maxWidth: '100%', width: '100%' }}
                          viewBox="0 0 256 256"
                        />
                      </div>
                      {!usable && (
                        <div className="absolute inset-0 grid place-items-center">
                          <span className="rounded-full bg-ink px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-white">
                            {STATUS_STYLE[ticket.status]?.label || ticket.status}
                          </span>
                        </div>
                      )}
                    </div>

                    <p className="flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium text-muted">
                      <QrCode className="h-4 w-4" />
                      {usable ? 'Scan this code at the gate' : 'This ticket can no longer be used'}
                    </p>

                    <div className="w-full space-y-3">
                      <button
                        onClick={() => handleShare(ticket)}
                        className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-line bg-white text-sm font-semibold text-ink"
                      >
                        <Share2 className="h-4 w-4" /> Share Event with Friends
                      </button>
                      {usable && (
                      <button
                        onClick={() => handleDownload(ticket)}
                        disabled={downloadingId === ticket.id}
                        className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-line bg-white text-sm font-semibold text-ink disabled:opacity-50"
                      >
                        {downloadingId === ticket.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Download className="h-4 w-4" />
                        )}
                        Download Ticket (PDF)
                      </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
