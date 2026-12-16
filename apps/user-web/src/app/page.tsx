"use client";

import React, { useState, useEffect } from 'react';
import {
  ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Drama, Flame, Laugh, LifeBuoy, MapPin, MessageCircle,
  Mic, Palette, Plus, Receipt, ShieldCheck, Tag, Ticket, Trophy,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { BannerSkeleton, EventCardSkeleton } from '@/components/ui/Skeleton';
import { useLocationStore } from '@/store/useLocationStore';
import EventCard, { EventRow } from '@/components/ui/EventCard';
import SectionHeader from '@/components/ui/SectionHeader';
import Hero from '@/components/home/Hero';
import { Button, GroupHead, Reveal, cx } from '@/components/ui/primitives';
import { groupByMonth, plural } from '@/lib/event';

import { API_BASE } from '@/config/api';

/* eslint-disable @typescript-eslint/no-explicit-any */

const FAQS = [
  {
    question: "How do I receive and access my tickets after booking?",
    answer: "All tickets on Mytix are 100% digital and paperless. Once your payment is confirmed, your verified QR e-tickets are instantly generated and available in your 'My Tickets' dashboard. You will also receive an email with your booking confirmation and PDF e-ticket with a live scannable QR code."
  },
  {
    question: "How does entry verification work at the venue gates?",
    answer: "Simply open your e-ticket on your mobile phone via Mytix or your confirmation email at the turnstile gate. The event turnstile scanners verify the cryptographic digital signature of your QR code in under a second for fast, fraud-proof admission. No printouts needed!"
  },
  {
    question: "Can I transfer or cancel my tickets if my plans change?",
    answer: "Yes! Depending on the organizer's refund and transfer policy for the show, you can transfer your tickets to a friend's email or request a cancellation directly from your profile dashboard up to 24 hours before the event starts."
  },
  {
    question: "What happens if an event is postponed or cancelled?",
    answer: "If an event is rescheduled, your original tickets remain 100% valid for the new date automatically. If a show is cancelled or you cannot make the rescheduled date, a full refund is automatically issued to your original payment method within 5–7 business days."
  },
  {
    question: "What payment methods are supported on Mytix?",
    answer: "You can pay with Visa, Mastercard or American Express, with a digital wallet such as Apple Pay or Google Pay, or with Afterpay. All payments are processed securely by Stripe in Australian dollars."
  },
  {
    question: "Are there any hidden charges or unexpected fees at checkout?",
    answer: "Never! Mytix guarantees zero surprise fees. The ticket price shown on the event page clearly itemizes any applicable taxes or booking charges upfront before you proceed to payment."
  }
];


const CATEGORY_ICONS: [RegExp, LucideIcon][] = [
  [/concert|music|gig/i, Mic],
  [/comedy|stand ?up/i, Laugh],
  [/festival/i, Flame],
  [/sport/i, Trophy],
  [/theat/i, Drama],
  [/workshop|art/i, Palette],
];

/** Line icon for an event category; new categories fall back to a tag. */
const categoryIcon = (name: string): LucideIcon => CATEGORY_ICONS.find(([re]) => re.test(name))?.[1] ?? Tag;

const categoryName = (c: any): string => (typeof c === 'string' ? c : c?.name || '');

const matchesCategory = (event: any, cat: string) => {
  const a = String(event?.category || '').toLowerCase();
  const b = cat.toLowerCase();
  return !!a && (a.includes(b) || b.includes(a));
};

const GUARANTEES = [
  { icon: Receipt, title: 'No hidden fees', body: 'Fees and GST are shown before you pay. What you see is what you pay.' },
  { icon: ShieldCheck, title: 'Secure checkout', body: 'Payments are processed by Stripe and never stored on our servers.' },
  { icon: Ticket, title: 'Instant QR tickets', body: 'Your tickets land in My Tickets and your inbox the moment you book.' },
  { icon: LifeBuoy, title: 'Real support', body: 'A local team ready to help with bookings, changes and refunds.' },
];

interface HomeData {
  featuredEvents?: any[];
  trendingEvents: any[];
  upcomingArtists: any[];
  cities: string[];
  cityImages?: Record<string, string>;
}

export default function Home() {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [homeData, setHomeData] = useState<HomeData | null>(null);
  const [banners, setBanners] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<any[]>(['Concert', 'Comedy', 'Festival', 'Sports', 'Theatre', 'Workshop']);
  const [comingUpFilter, setComingUpFilter] = useState<'All' | 'Weekend' | 'Month'>('All');
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [faqData, setFaqData] = useState<{ heading: string; subheading: string; items: { question: string; answer: string }[] }>({
    heading: "Frequently Asked Questions",
    subheading: "Everything you need to know about booking, instant digital QR tickets, venue gate entry, and refunds.",
    items: FAQS
  });
  
  const { selectedCity, setSelectedCity, setAvailableCities } = useLocationStore();

  useEffect(() => {
    async function loadFaq() {
      try {
        const res = await fetch(`${API_BASE}/faq`, { cache: "no-store" });
        if (res.ok) {
          const json = await res.json();
          if (json && Array.isArray(json.items) && json.items.length > 0) {
            setFaqData({
              heading: json.heading || "Frequently Asked Questions",
              subheading: json.subheading || "Everything you need to know about booking, instant digital QR tickets, venue gate entry, and refunds.",
              items: json.items
            });
          }
        }
      } catch (err) {
        console.warn("Could not load dynamic faq, using fallback:", err);
      }
    }
    loadFaq();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSlide((prev) => prev + 1);
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const fetchBanners = async () => {
    try {
      const bannerRes = await fetch(`${API_BASE}/banners`);
      if (bannerRes.ok) {
        const bannerData = await bannerRes.json();
        setBanners(bannerData.data || []);
      }
    } catch (error) {
      console.warn('Failed to fetch banners:', error);
    }
  };

  useEffect(() => {
    async function fetchHomeData() {
      try {
        const res = await fetch(`${API_BASE}/home`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setHomeData(data);
          if (data.cities && Array.isArray(data.cities)) {
            setAvailableCities(data.cities);
          }
        }
      } catch (error) {
        console.warn('Failed to fetch home data:', error);
      } finally {
        setLoading(false);
      }
    }
    
    const fetchCategories = async () => {
      try {
        const res = await fetch(`${API_BASE}/categories`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            setCategories(data);
          } else if (data && Array.isArray(data.data)) {
            setCategories(data.data);
          }
        }
      } catch (err) {
        console.warn('Failed to fetch categories:', err);
      }
    };

    // Initial fetch
    fetchHomeData();
    fetchBanners();
    fetchCategories();

    // Supabase Realtime Subscription for Live Banners Updates
    const bannerChannel = supabase
      .channel('banners-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'banners' }, () => {
        fetchBanners(); // Refetch the updated list automatically
      })
      .subscribe();

    // Supabase Realtime Subscription for Live Categories Updates
    const categoryChannel = supabase
      .channel('categories-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, () => {
        fetchCategories(); // Refetch the updated categories automatically
      })
      .subscribe();

    return () => {
      supabase.removeChannel(bannerChannel);
      supabase.removeChannel(categoryChannel);
    };
  }, []);



  const nextSlide = () => setCurrentSlide((prev) => prev + 1);
  const prevSlide = () => setCurrentSlide((prev) => prev - 1);

  const displayBanners = React.useMemo(() => {
    if (!banners || banners.length === 0) return [];
    if (banners.length === 1) return [banners[0], banners[0], banners[0]];
    if (banners.length === 2) return [...banners, ...banners];
    return [...banners, ...banners];
  }, [banners]);

  const allTrending = React.useMemo(() => {
    const rawList = [
      ...(homeData?.trendingEvents || []),
      ...(homeData?.featuredEvents || [])
    ];
    const seen = new Set<string>();
    const unique: any[] = [];
    const now = Date.now();

    for (const item of rawList) {
      if (!item) continue;
      const key = String(item.id || item.slug || '');
      if (!key || seen.has(key)) continue;

      const startsAt = item.startsAt || item.startDate;
      if (!startsAt || new Date(startsAt).getTime() <= now) continue;

      seen.add(key);
      unique.push(item);
    }
    return unique;
  }, [homeData]);

  const cityFiltered = selectedCity && selectedCity !== 'All Cities'
    ? allTrending.filter((item: any) => item.venue?.city?.toLowerCase() === selectedCity.toLowerCase())
    : allTrending;
  const trending = cityFiltered;

  // Dedicated Trending events list (from homeData.trendingEvents, fallback to allTrending)
  const trendingList = React.useMemo(() => {
    const rawList = (homeData?.trendingEvents && homeData.trendingEvents.length > 0)
      ? homeData.trendingEvents
      : allTrending;
    const seen = new Set<string>();
    const unique: any[] = [];
    const now = Date.now();

    for (const item of rawList) {
      if (!item) continue;
      const key = String(item.id || item.slug || '');
      if (!key || seen.has(key)) continue;

      const startsAt = item.startsAt || item.startDate;
      if (!startsAt || new Date(startsAt).getTime() <= now) continue;

      seen.add(key);
      unique.push(item);
    }

    if (selectedCity && selectedCity !== 'All Cities') {
      return unique.filter((item: any) => item.venue?.city?.toLowerCase() === selectedCity.toLowerCase());
    }
    return unique;
  }, [homeData, allTrending, selectedCity]);

  // Dedicated Featured events list (from homeData.featuredEvents, with deduplication against top trending)
  const featuredList = React.useMemo(() => {
    const rawList = (homeData?.featuredEvents && homeData.featuredEvents.length > 0)
      ? homeData.featuredEvents
      : allTrending;
    const trendingTopKeys = new Set(trendingList.slice(0, 4).map((i: any) => String(i.id || i.slug || '')));
    const seen = new Set<string>();
    const unique: any[] = [];
    const now = Date.now();

    // 1. Prioritize upcoming events not in top 4 trending to avoid duplicates
    for (const item of rawList) {
      if (!item) continue;
      const key = String(item.id || item.slug || '');
      if (!key || seen.has(key)) continue;

      const startsAt = item.startsAt || item.startDate;
      if (!startsAt || new Date(startsAt).getTime() <= now) continue;

      if (!trendingTopKeys.has(key)) {
        seen.add(key);
        unique.push(item);
      }
    }

    // 2. If fewer than 4 events found and rawList has more, include them so section is nicely filled
    if (unique.length < 4) {
      for (const item of rawList) {
        if (!item) continue;
        const key = String(item.id || item.slug || '');
        if (!key || seen.has(key)) continue;

        const startsAt = item.startsAt || item.startDate;
        if (!startsAt || new Date(startsAt).getTime() <= now) continue;

        seen.add(key);
        unique.push(item);
      }
    }

    if (selectedCity && selectedCity !== 'All Cities') {
      return unique.filter((item: any) => item.venue?.city?.toLowerCase() === selectedCity.toLowerCase());
    }
    return unique;
  }, [homeData, allTrending, trendingList, selectedCity]);

  // Category cards: every admin category, with how many upcoming shows it has here
  const categoryCounts = React.useMemo(
    () =>
      categories
        .map(categoryName)
        .filter(Boolean)
        .map((name) => ({ name, count: cityFiltered.filter((e: any) => matchesCategory(e, name)).length })),
    [categories, cityFiltered],
  );

  const comingUpEvents = React.useMemo(() => {
    const list = trending;
    if (comingUpFilter === 'Weekend') {
      const filtered = list.filter((item: any) => {
        if (!item.startsAt) return false;
        const day = new Date(item.startsAt).getDay();
        return day === 0 || day === 5 || day === 6; // Fri – Sun
      });
      return filtered.length > 0 ? filtered : list;
    } else if (comingUpFilter === 'Month') {
      const now = new Date();
      const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      const filtered = list.filter((item: any) => {
        if (!item.startsAt) return true;
        const d = new Date(item.startsAt);
        return d >= now && d <= in30Days;
      });
      return filtered.length > 0 ? filtered : list;
    }
    return list;
  }, [trending, comingUpFilter]);

  const comingUpGroups = groupByMonth(comingUpEvents.slice(0, 8));

  const cityQuery = selectedCity && selectedCity !== 'All Cities' ? `?city=${encodeURIComponent(selectedCity)}` : '';
  const inCity = selectedCity && selectedCity !== 'All Cities' ? ` in ${selectedCity}` : '';

  const grid = 'grid grid-cols-1 gap-6 min-[480px]:grid-cols-2 lg:grid-cols-4';

  return (
    <div className="relative min-h-screen bg-white pb-24">
      <Hero events={allTrending} categories={categoryCounts.filter((c) => c.count > 0).map((c) => c.name)} />

      {/* Admin-managed promo banners (centre mode with peeking neighbours) */}
      {(loading || banners.length > 0) && (
        <section aria-label="Featured banners" className="relative mt-10 h-44 w-full overflow-hidden sm:mt-14 sm:h-60 md:h-76 lg:h-85 xl:h-95">
          {loading ? (
            <BannerSkeleton />
          ) : (
            <div className="relative h-full w-full">
              {displayBanners.map((slide, index) => {
                const total = displayBanners.length;
                const diff = index - (currentSlide % total);
                let offset = diff % total;
                if (offset < -Math.floor(total / 2)) offset += total;
                if (offset > Math.floor(total / 2)) offset -= total;

                const isVisible = Math.abs(offset) <= 1;
                const transformStyle = offset === 0
                  ? 'translateX(-50%)'
                  : offset === 1
                    ? 'translateX(calc(50% + 14px))'
                    : offset === -1
                      ? 'translateX(calc(-150% - 14px))'
                      : `translateX(calc(-50% + ${offset * 100}%))`;

                const img = (
                  <Image
                    src={slide.imageUrl || '/banner/placeholder.avif'}
                    alt={slide.title || 'Banner'}
                    fill
                    priority={index === 0 || index === 1}
                    className="object-cover"
                  />
                );

                return (
                  <div
                    key={`${slide.id}-${index}`}
                    onClick={() => {
                      if (offset === -1) prevSlide();
                      if (offset === 1) nextSlide();
                    }}
                    className="absolute left-1/2 top-0 h-full w-[84%] max-w-300 cursor-pointer transition-all duration-500 ease-out sm:w-[80%] md:w-[78%] lg:w-[76%]"
                    style={{
                      transform: transformStyle,
                      zIndex: offset === 0 ? 20 : 10,
                      opacity: isVisible ? 1 : 0,
                      pointerEvents: isVisible ? 'auto' : 'none',
                    }}
                  >
                    <div className="relative h-full w-full overflow-hidden rounded-2xl border border-line bg-surface-2 md:rounded-3xl">
                      {slide.targetUrl && offset === 0 ? (
                        <Link href={slide.targetUrl} className="relative block h-full w-full">{img}</Link>
                      ) : (
                        img
                      )}
                    </div>
                  </div>
                );
              })}

              <button
                onClick={prevSlide}
                aria-label="Previous banner"
                className="absolute left-3 top-1/2 z-30 hidden h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg border border-line bg-white/95 text-ink shadow-md transition hover:bg-white sm:flex md:left-[9%] lg:left-[10%]"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                onClick={nextSlide}
                aria-label="Next banner"
                className="absolute right-3 top-1/2 z-30 hidden h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg border border-line bg-white/95 text-ink shadow-md transition hover:bg-white sm:flex md:right-[9%] lg:right-[10%]"
              >
                <ChevronRight className="h-5 w-5" />
              </button>

              <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/25 px-2 py-1.5 backdrop-blur-sm md:bottom-4">
                {banners.map((_, index) => {
                  const activeDot = ((currentSlide % banners.length) + banners.length) % banners.length;
                  const isActive = index === activeDot;
                  return (
                    <button
                      key={index}
                      onClick={() => setCurrentSlide(index)}
                      aria-label={`Go to slide ${index + 1}`}
                      aria-current={isActive}
                      className={`h-1.5 cursor-pointer rounded-full transition-all ${isActive ? 'w-5 bg-brand-400' : 'w-1.5 bg-white/70 hover:bg-white'}`}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Trending events */}
      <section className="container-page section">
        <Reveal>
          <SectionHeader
            eyebrow="Hot right now"
            title={`Trending${inCity}`}
            description={inCity ? `The most-booked shows in ${selectedCity} right now.` : 'The most-booked shows across Australia right now.'}
            action={{ href: `/events${cityQuery}`, label: 'View all events' }}
          />

          {loading ? (
            <div className={grid}>{Array(4).fill(0).map((_, i) => <EventCardSkeleton key={i} />)}</div>
          ) : trendingList.length === 0 ? (
            <div className="card flex flex-col items-center px-6 py-16 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-lg bg-brand-50 text-brand-700">
                <MapPin className="h-6 w-6" />
              </span>
              <h3 className="t-h3 mt-4">No events in {selectedCity} right now</h3>
              <p className="mt-2 max-w-md text-sm text-muted">There&apos;s plenty happening elsewhere in Australia — take a look.</p>
              <Button onClick={() => setSelectedCity('All Cities')} className="mt-6">
                Show all of Australia
              </Button>
            </div>
          ) : (
            <div className={grid}>
              {trendingList.slice(0, 4).map((item: any, i: number) => {
                const rank = item.trendingMetrics?.rank;
                const sellingFast = item.trendingMetrics?.recentSalesCount >= 10;
                return (
                  <EventCard
                    key={`trending-${item.id || item.slug}`}
                    event={item}
                    badge={rank ? `#${rank} Trending` : sellingFast ? 'Selling fast' : 'Trending'}
                    badgeHighlight={rank === 1 || sellingFast}
                    priority={i < 2}
                  />
                );
              })}
            </div>
          )}
        </Reveal>
      </section>

      {/* Browse by category */}
      {categoryCounts.length > 0 && (
        <section className="relative mt-16 overflow-hidden border-y border-brand-200/60 bg-[linear-gradient(180deg,#fef9e7_0%,#fffdf6_100%)] lg:mt-20">
          {/* Dot grid, fading out toward the edges */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 mask-[radial-gradient(ellipse_70%_60%_at_50%_40%,#000_30%,transparent_100%)]"
            style={{ backgroundImage: 'radial-gradient(rgba(196,143,0,0.28) 1px, transparent 1.4px)', backgroundSize: '22px 22px' }}
          />
          <div aria-hidden className="pointer-events-none absolute -left-24 -top-24 h-80 w-80 rounded-full bg-brand-300/25 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-32 right-0 h-96 w-96 rounded-full bg-brand-400/15 blur-3xl" />

          <div className="container-page relative py-16 lg:py-20">
            <Reveal>
              <SectionHeader eyebrow="Find your vibe" title="Browse by category" description="Pick a genre to see what's coming up." />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {categoryCounts.map((c) => {
                  const Icon = categoryIcon(c.name);
                  return (
                    <Link
                      key={c.name}
                      href={`/events?category=${encodeURIComponent(c.name)}`}
                      className="group relative flex items-center gap-4 overflow-hidden rounded-2xl border border-brand-200/70 bg-white/85 p-4 shadow-xs backdrop-blur transition-all duration-300 hover:-translate-y-1 hover:border-brand-400 hover:shadow-[0_22px_40px_-22px_rgba(196,143,0,0.6)]"
                    >
                      {/* Light sweep on hover */}
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/2 -skew-x-12 bg-linear-to-r from-transparent via-white/80 to-transparent opacity-0 transition-all duration-700 group-hover:left-[120%] group-hover:opacity-100"
                      />
                      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200 transition-all duration-300 group-hover:-rotate-6 group-hover:bg-brand-400 group-hover:text-ink group-hover:ring-brand-400">
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-bold text-ink">{c.name}</span>
                        <span className="text-sm text-muted">
                          {c.count > 0 ? `${c.count} upcoming ${plural(c.count, 'event')}` : 'New shows soon'}
                        </span>
                      </span>
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line text-faint transition-all duration-300 group-hover:border-brand-400 group-hover:bg-brand-400 group-hover:text-ink">
                        <ArrowUpRight className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45" />
                      </span>
                    </Link>
                  );
                })}
              </div>
            </Reveal>
          </div>
        </section>
      )}

      {/* Featured events */}
      {(loading || featuredList.length > 0) && (
        <section className="container-page section">
          <Reveal>
            <SectionHeader
              eyebrow="Editor's picks"
              title={`Featured${inCity}`}
              description="Hand-picked shows with tickets on sale now."
              action={{ href: `/events${cityQuery}`, label: 'View all events' }}
            />
            <div className={grid}>
              {loading
                ? Array(4).fill(0).map((_, i) => <EventCardSkeleton key={i} />)
                : featuredList.slice(0, 4).map((item: any) => (
                    <EventCard key={`featured-${item.id || item.slug}`} event={item} badge="Featured" badgeHighlight />
                  ))}
            </div>
          </Reveal>
        </section>
      )}

      {/* Upcoming dates, grouped by month */}
      <section className="container-page section">
        <Reveal>
          <SectionHeader
            eyebrow="Calendar"
            title="Coming up"
            description="The next shows, by date."
            action={{ href: `/events${cityQuery}`, label: 'Full calendar' }}
          >
            <div role="tablist" aria-label="Date range" className="flex items-center gap-1 rounded-lg border border-line bg-white p-1">
              {[
                { id: 'All', label: 'All dates' },
                { id: 'Weekend', label: 'Fri – Sun' },
                { id: 'Month', label: 'Next 30 days' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={comingUpFilter === tab.id}
                  onClick={() => setComingUpFilter(tab.id as 'All' | 'Weekend' | 'Month')}
                  className={cx(
                    'h-8 cursor-pointer rounded-md px-3 text-xs font-semibold transition-colors',
                    comingUpFilter === tab.id ? 'bg-brand-400 text-ink' : 'text-muted hover:text-ink',
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </SectionHeader>

          {loading ? (
            <div className="card space-y-2 p-2">
              {Array(4).fill(0).map((_, i) => <div key={i} className="skeleton h-20 rounded-lg" />)}
            </div>
          ) : comingUpGroups.length === 0 ? (
            <div className="card px-6 py-12 text-center">
              <h3 className="t-h3">Nothing coming up yet</h3>
              <p className="mt-2 text-sm text-muted">New shows are added all the time — check back soon.</p>
            </div>
          ) : (
            <div className="space-y-8">
              {comingUpGroups.map(([month, items]) => (
                <div key={month}>
                  <GroupHead title={month} meta={`${items.length} ${plural(items.length, 'show')}`} />
                  <div className="card divide-y divide-line p-2">
                    {items.map((item: any) => (
                      <EventRow key={`coming-${item.id || item.slug}`} event={item} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Reveal>
      </section>

      {/* Why Mytix */}
      <section className="container-page section">
        <Reveal>
          <SectionHeader eyebrow="Why Mytix" title="Booking made simple" />
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {GUARANTEES.map((g) => (
              <div key={g.title} className="card p-6">
                <span className="grid h-10 w-10 place-items-center rounded-lg bg-brand-400 text-ink shadow-sm shadow-brand-400/30">
                  <g.icon className="h-5 w-5" />
                </span>
                <h3 className="mt-4 text-base font-bold">{g.title}</h3>
                <p className="mt-2 text-sm text-muted">{g.body}</p>
              </div>
            ))}
          </div>
        </Reveal>
      </section>

      {/* FAQ */}
      <section className="container-page section">
        <Reveal>
          <div className="grid gap-10 lg:grid-cols-[1fr_1.6fr] lg:gap-16">
            <div>
              <span className="t-label mb-3 block text-brand-700">FAQ</span>
              <h2 className="t-h2">{faqData.heading || 'Frequently asked questions'}</h2>
              <p className="mt-3 text-muted">
                {faqData.subheading || 'Everything you need to know about booking, QR tickets, entry and refunds.'}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Button href="/contact" variant="dark">
                  <MessageCircle className="h-4 w-4" />
                  Contact support
                </Button>
                <Button href="/faq" variant="outline">
                  All FAQs
                </Button>
              </div>
            </div>

            <div className="card divide-y divide-line px-2">
              {faqData.items.map((faq, index) => {
                const isOpen = openFaq === index;
                return (
                  <div key={index} className="px-3">
                    <button
                      onClick={() => setOpenFaq(isOpen ? null : index)}
                      className="flex w-full cursor-pointer items-center justify-between gap-6 py-5 text-left"
                      aria-expanded={isOpen}
                    >
                      <span className="text-base font-bold text-ink">{faq.question}</span>
                      <span
                        className={cx(
                          'grid h-8 w-8 shrink-0 place-items-center rounded-lg transition',
                          isOpen ? 'rotate-45 bg-brand-400 text-ink' : 'bg-surface-2 text-muted',
                        )}
                      >
                        <Plus className="h-4 w-4" />
                      </span>
                    </button>
                    <div className={`grid transition-all duration-300 ease-in-out ${isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
                      <div className="overflow-hidden">
                        <p className="pb-5 pr-12 text-sm leading-relaxed text-muted">{faq.answer}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Reveal>
      </section>

      {/* Organiser CTA — dark panel with a cursor-following yellow spotlight */}
      <section className="container-page section">
        <Reveal>
          <div
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              e.currentTarget.style.setProperty('--spot-x', `${e.clientX - r.left}px`);
              e.currentTarget.style.setProperty('--spot-y', `${e.clientY - r.top}px`);
            }}
            className="group relative overflow-hidden rounded-[28px] border border-white/10 bg-[linear-gradient(135deg,#0e1525,#1c2436)] px-8 py-12 text-center shadow-[0_32px_90px_-56px_rgba(14,21,37,0.8)] sm:px-12 sm:py-16"
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 opacity-60 transition-opacity duration-300 group-hover:opacity-100"
              style={{ background: 'radial-gradient(440px circle at var(--spot-x, 50%) var(--spot-y, 0%), rgba(245,194,43,0.22), transparent 60%)' }}
            />
            <div className="relative mx-auto max-w-2xl">
              <span className="t-label text-brand-400">For organisers</span>
              <h2 className="t-h2 mt-3 text-white">Putting on a show? Sell tickets on Mytix.</h2>
              <p className="mt-4 text-white/70">
                List your event, set up ticket tiers or reserved seating, and reach fans looking for their next night out.
              </p>
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                <Button href="/become-an-organiser">
                  Become an organiser
                  <ArrowRight className="h-4 w-4" />
                </Button>
                <Button href="/contact" variant="outline-light">
                  Talk to our team
                </Button>
              </div>
            </div>
          </div>
        </Reveal>
      </section>
    </div>
  );
}
