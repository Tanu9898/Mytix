"use client";

/* eslint-disable @next/next/no-img-element */

import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, MapPin, Search } from 'lucide-react';
import { getFullImageUrl } from '@/components/SafeImage';
import { useLocationStore } from '@/store/useLocationStore';
import { Button, inputCls } from '@/components/ui/primitives';

/* eslint-disable @typescript-eslint/no-explicit-any */

type Card = { id: string; url: string; title: string; slug?: string };

// Stock photography fills the marquee until real posters load.
const STOCK: Card[] = [
  { id: 's1', url: 'https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?auto=format&fit=crop&w=600&q=70', title: 'Concert crowd' },
  { id: 's2', url: 'https://images.unsplash.com/photo-1501386761578-eac5c94b800a?auto=format&fit=crop&w=600&q=70', title: 'Live stage' },
  { id: 's3', url: 'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?auto=format&fit=crop&w=600&q=70', title: 'Guitarist' },
  { id: 's4', url: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=600&q=70', title: 'Stage lights' },
  { id: 's5', url: 'https://images.unsplash.com/photo-1459749411175-04bf5292ceea?auto=format&fit=crop&w=600&q=70', title: 'Arena show' },
  { id: 's6', url: 'https://images.unsplash.com/photo-1540039155733-5bb30b53aa14?auto=format&fit=crop&w=600&q=70', title: 'Festival' },
];

function MarqueeRow({
  cards,
  speed,
  direction,
  onOpen,
}: {
  cards: Card[];
  speed: number;
  direction: 1 | -1;
  onOpen: (c: Card) => void;
}) {
  return (
    <div className="flex w-full overflow-hidden">
      <div
        className={`flex shrink-0 hover:[animation-play-state:paused] ${direction === -1 ? 'animate-marquee-left' : 'animate-marquee-right'}`}
        style={{ '--speed': `${speed}s` } as CSSProperties}
      >
        {(['a', 'b'] as const).map((copy) => (
          <div key={copy} className="flex shrink-0" aria-hidden={copy === 'b' || undefined}>
            {cards.map((card, i) => (
              <div key={`${card.id}-${i}-${copy}`} className="shrink-0 pr-6 sm:pr-8">
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => onOpen(card)}
                  className="group relative block h-[240px] w-[170px] overflow-hidden rounded-xl bg-surface-2 shadow-2xl sm:h-[320px] sm:w-[226px] cursor-pointer"
                >
                  <img
                    src={card.url}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                  <span className="absolute inset-0 bg-black/30 transition-colors duration-300 group-hover:bg-black/0" />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Full-height hero: a tilted, slowly scrolling wall of event posters behind a glass
 * card with the headline, a search + city form and quick category links.
 */
export default function Hero({ events, categories }: { events: any[]; categories: string[] }) {
  const router = useRouter();
  const { selectedCity, availableCities } = useLocationStore();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string>();
  const city = picked ?? selectedCity;

  const cards = useMemo<Card[]>(() => {
    const real = events
      .filter((e) => e?.posterPath)
      .slice(0, 12)
      .map((e) => ({ id: String(e.id || e.slug), slug: e.slug, url: getFullImageUrl(e.posterPath), title: e.title }));
    return real.length >= 3 ? real : STOCK;
  }, [events]);

  const rowCards = [...cards, ...cards, ...cards];
  const rowReverse = [...rowCards].reverse();
  const rows: { cards: Card[]; speed: number; direction: 1 | -1 }[] = [
    { cards: rowCards, speed: 90, direction: -1 },
    { cards: rowReverse, speed: 75, direction: 1 },
    { cards: rowCards, speed: 105, direction: -1 },
    { cards: rowReverse, speed: 84, direction: 1 },
    { cards: rowCards, speed: 114, direction: -1 },
  ];

  const cityOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of availableCities || []) {
      if (typeof c !== 'string' || !c.trim()) continue;
      const key = c.trim().toLowerCase();
      if (!seen.has(key)) seen.set(key, c.trim().replace(/\b\w/g, (ch) => ch.toUpperCase()));
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }, [availableCities]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (city && city !== 'All Cities') params.set('city', city);
    const qs = params.toString();
    router.push(`/events${qs ? `?${qs}` : ''}`);
  };

  const open = (c: Card) => router.push(c.slug ? `/events/${c.slug}` : '/events');

  return (
    <section className="relative flex h-[calc(100svh-4rem)] max-h-[880px] min-h-[600px] items-center overflow-hidden border-b border-line bg-white">
      <div aria-hidden className="absolute inset-0 flex items-center justify-center overflow-hidden">
        <div className="absolute flex w-[200vw] flex-col gap-6 sm:gap-8" style={{ transform: 'rotate(-14deg)' }}>
          {rows.map((r, i) => (
            <MarqueeRow key={i} {...r} onOpen={open} />
          ))}
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1/4 bg-linear-to-b from-white to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/4 bg-linear-to-t from-white to-transparent" />
      </div>

      {/* Soft white wash behind the copy so it reads over any poster. */}
      <div className="pointer-events-none absolute inset-0 z-10 bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.9)_0%,rgba(255,255,255,0.55)_45%,transparent_75%)]" />

      <div className="container-page pointer-events-none relative z-20 w-full">
        <div className="pointer-events-auto mx-auto max-w-3xl rounded-2xl border border-white/60 bg-white/85 p-6 text-center shadow-xl backdrop-blur-xl sm:p-10">
          <span className="t-label inline-flex items-center gap-2 text-brand-700">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-400" />
            Latest shows · On sale now
          </span>
          <h1 className="t-display mt-3">Live event tickets across Australia.</h1>
          <p className="t-lede mx-auto mt-4 max-w-xl">
            Concerts, comedy, festivals and live shows. Pick your seat, pay upfront with no surprise fees, and walk in
            with a QR ticket on your phone.
          </p>

          <form onSubmit={submit} role="search" className="card mt-8 flex flex-col gap-2 p-2 text-left sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search events, artists or venues"
                aria-label="Search events"
                className={`${inputCls} h-12 border-0 pl-11 hover:border-0 focus:ring-0`}
              />
            </div>
            <span className="hidden h-8 w-px bg-line sm:block" />
            <div className="relative sm:w-48">
              <MapPin className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-600" />
              <select
                value={cityOptions.some((c) => c.toLowerCase() === city.toLowerCase()) ? cityOptions.find((c) => c.toLowerCase() === city.toLowerCase()) : 'All Cities'}
                onChange={(e) => setPicked(e.target.value)}
                aria-label="City"
                className={`${inputCls} h-12 cursor-pointer appearance-none border-0 pl-11 pr-10 font-medium hover:border-0 focus:ring-0`}
              >
                <option value="All Cities">All of Australia</option>
                {cityOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            </div>
            <Button type="submit" size="lg" className="shrink-0">
              Search
            </Button>
          </form>

          {categories.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-sm">
              <span className="text-faint">Browse:</span>
              {categories.slice(0, 6).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => router.push(`/events?category=${encodeURIComponent(c)}`)}
                  className="rounded-lg border border-line bg-white px-3 py-1 font-medium text-muted transition-colors duration-150 hover:border-brand-300 hover:bg-brand-50 hover:text-ink cursor-pointer"
                >
                  {c}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
