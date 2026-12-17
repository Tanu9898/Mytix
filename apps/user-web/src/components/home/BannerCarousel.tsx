'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import SectionHeader from '@/components/ui/SectionHeader';

export type Banner = {
  id: string | number;
  title?: string | null;
  imageUrl?: string | null;
  targetUrl?: string | null;
};

const AUTOPLAY_MS = 5000;
const GAP_PX = 16;
const SWIPE_PX = 40;

// One width for the slides, the loading skeleton and the arrow frame, so the
// arrows always sit exactly on the edges of the centre banner.
const SLIDE_W = 'w-[84%] max-w-260 sm:w-[78%] md:w-[74%] lg:w-[70%]';
const TRACK_H = 'h-36 sm:h-48 md:h-60 lg:h-68 xl:h-76';

// Respect "reduce motion": no autoplay for those users.
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const subscribeReducedMotion = (cb: () => void) => {
  const mq = window.matchMedia(reducedMotionQuery);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const getReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;

/**
 * Centre-mode promo carousel: the active banner sits in the middle with a soft
 * shadow; its neighbours peek in at the sides, slightly smaller and dimmed.
 * Autoplays every 5s with a progress bar in the active dot, and pauses while
 * the pointer or keyboard focus is on it, or the tab is hidden. Swipe on touch.
 */
export default function BannerCarousel({ banners, loading }: { banners: Banner[]; loading: boolean }) {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tabHidden, setTabHidden] = useState(false);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, getReducedMotion, () => false);

  const count = banners.length;
  const multi = count > 1;
  // Two banners are doubled so there is always a slide to peek on each side.
  const slides = count === 2 ? [...banners, ...banners] : banners;
  const total = slides.length;
  const active = count ? ((index % count) + count) % count : 0;
  const paused = hovered || focused || tabHidden;

  useEffect(() => {
    const onVis = () => setTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Autoplay that resumes where it left off after a pause (matches the bar).
  const remaining = useRef(AUTOPLAY_MS);
  const shownIndex = useRef(index);
  useEffect(() => {
    if (shownIndex.current !== index) {
      shownIndex.current = index;
      remaining.current = AUTOPLAY_MS;
    }
    if (!multi || paused || reducedMotion) return;
    const startedAt = Date.now();
    const t = setTimeout(() => setIndex((i) => i + 1), remaining.current);
    return () => {
      clearTimeout(t);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt));
    };
  }, [index, paused, multi, reducedMotion]);

  const next = () => setIndex((i) => i + 1);
  const prev = () => setIndex((i) => i - 1);

  const touchX = useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => { touchX.current = e.touches[0].clientX; };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchX.current === null || !multi) return;
    const dx = e.changedTouches[0].clientX - touchX.current;
    touchX.current = null;
    if (dx > SWIPE_PX) prev();
    else if (dx < -SWIPE_PX) next();
  };

  if (!loading && count === 0) return null;

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Top shows"
      className="relative mt-16 lg:mt-20"
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
      onKeyDown={(e) => {
        if (!multi) return;
        if (e.key === 'ArrowRight') next();
        if (e.key === 'ArrowLeft') prev();
      }}
    >
      <div className="container-page">
        <SectionHeader
          eyebrow="Don't miss out"
          title="Top shows"
          description="Hand-picked headline events, before they sell out."
          action={{ href: '/events', label: 'Explore all shows' }}
        />
      </div>

      <div
        className={`group/banner relative w-full overflow-hidden ${TRACK_H}`}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {loading ? (
          <div className={`absolute left-1/2 top-0 h-full -translate-x-1/2 skeleton rounded-2xl md:rounded-3xl ${SLIDE_W}`} />
        ) : (
          slides.map((slide, i) => {
            // Position of this slide relative to the centre: -1 left, 0 centre, 1 right
            let offset = 0;
            if (multi) {
              offset = (i - (((index % total) + total) % total)) % total;
              if (offset < -Math.floor(total / 2)) offset += total;
              if (offset > Math.floor(total / 2)) offset -= total;
            }
            const isCentre = offset === 0;
            const isPeek = Math.abs(offset) === 1;

            const translate = isCentre
              ? 'translateX(-50%)'
              : offset === 1
                ? `translateX(calc(50% + ${GAP_PX}px)) scale(0.92)`
                : offset === -1
                  ? `translateX(calc(-150% - ${GAP_PX}px)) scale(0.92)`
                  : `translateX(calc(-50% + ${offset * 100}%)) scale(0.92)`;

            const image = (
              <Image
                src={slide.imageUrl || '/banner/placeholder.avif'}
                alt={slide.title || 'Featured event'}
                fill
                sizes="(min-width: 1024px) 70vw, (min-width: 640px) 78vw, 84vw"
                priority={isCentre}
                className={`object-cover transition-transform duration-700 ease-out ${isCentre ? 'group-hover/banner:scale-[1.03]' : ''}`}
              />
            );

            return (
              <div
                key={`${slide.id}-${i}`}
                aria-hidden={!isCentre}
                onClick={() => { if (offset === -1) prev(); if (offset === 1) next(); }}
                className={`group/slide absolute left-1/2 top-0 h-full transition-[transform,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${SLIDE_W} ${isPeek ? 'cursor-pointer' : ''}`}
                style={{
                  transform: translate,
                  // Peeking slides shrink toward the centre banner, keeping the gap even
                  transformOrigin: offset === 1 ? 'left center' : offset === -1 ? 'right center' : 'center',
                  zIndex: isCentre ? 20 : 10,
                  opacity: isCentre || isPeek ? 1 : 0,
                  pointerEvents: isCentre || isPeek ? 'auto' : 'none',
                }}
              >
                <div
                  className={`relative h-full w-full overflow-hidden rounded-2xl bg-surface-2 ring-1 ring-black/5 transition-shadow duration-700 md:rounded-3xl ${isCentre ? 'shadow-[0_28px_50px_-28px_rgba(14,21,37,0.55)]' : ''}`}
                >
                  {isCentre && slide.targetUrl ? (
                    <Link href={slide.targetUrl} className="relative block h-full w-full" aria-label={slide.title || 'View event'}>
                      {image}
                    </Link>
                  ) : (
                    image
                  )}
                  {/* Dim the neighbours so the centre banner leads */}
                  <div
                    aria-hidden
                    className={`pointer-events-none absolute inset-0 bg-white transition-opacity duration-700 ${isCentre ? 'opacity-0' : 'opacity-45 group-hover/slide:opacity-20'}`}
                  />
                </div>
              </div>
            );
          })
        )}

        {/* Arrows, pinned to the edges of the centre banner */}
        {!loading && multi && (
          <div className={`pointer-events-none absolute left-1/2 top-0 z-30 hidden h-full -translate-x-1/2 sm:block ${SLIDE_W}`}>
            {[
              { side: 'left', label: 'Previous banner', onClick: prev, Icon: ChevronLeft },
              { side: 'right', label: 'Next banner', onClick: next, Icon: ChevronRight },
            ].map(({ side, label, onClick, Icon }) => (
              <button
                key={side}
                type="button"
                onClick={onClick}
                aria-label={label}
                className={`pointer-events-auto absolute top-1/2 grid h-11 w-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-white/90 text-ink shadow-[0_8px_24px_-8px_rgba(14,21,37,0.45)] ring-1 ring-black/5 backdrop-blur-md transition-all duration-300 hover:scale-105 hover:bg-white focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-brand-400 md:opacity-0 md:group-hover/banner:opacity-100 ${side === 'left' ? '-left-5.5' : '-right-5.5'}`}
              >
                <Icon className="h-5 w-5" strokeWidth={2.25} />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Pagination: the active dot fills up as the next slide approaches */}
      {!loading && multi && (
        <div className="mt-5 flex items-center justify-center gap-2" role="tablist" aria-label="Choose banner">
          {banners.map((b, i) => {
            const isActive = i === active;
            return (
              <button
                key={`${b.id}-${i}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={`Banner ${i + 1} of ${count}`}
                onClick={() => setIndex(index + (i - active))}
                className={`relative h-1.5 cursor-pointer overflow-hidden rounded-full transition-all duration-500 ${isActive ? 'w-9 bg-ink/10' : 'w-1.5 bg-ink/20 hover:bg-ink/40'}`}
              >
                {isActive && (
                  <span
                    key={index}
                    aria-hidden
                    className="absolute inset-y-0 left-0 rounded-full bg-brand-400"
                    style={{
                      width: reducedMotion ? '100%' : undefined,
                      animation: reducedMotion ? undefined : `banner-progress ${AUTOPLAY_MS}ms linear forwards`,
                      animationPlayState: paused ? 'paused' : 'running',
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
