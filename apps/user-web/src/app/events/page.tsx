"use client";

import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowDownWideNarrow, ArrowLeft, ArrowUpNarrowWide, CalendarClock, CalendarDays, CalendarRange, Check, ChevronDown,
  Clock, Globe, LayoutGrid, List, Loader2, MapPin, RotateCcw, Search, Shapes, SlidersHorizontal, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { EventCardSkeleton } from '@/components/ui/Skeleton';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Suspense } from 'react';
import { useLocationStore } from '@/store/useLocationStore';

import { API_BASE } from '@/config/api';
import EventCard, { EventRow } from '@/components/ui/EventCard';
import { Button, GroupHead, cx, inputCls } from '@/components/ui/primitives';
import { getEventStatus, groupByMonth, plural } from '@/lib/event';

/* eslint-disable @typescript-eslint/no-explicit-any */

function EventsExploreContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();

  const [events, setEvents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  
  const { selectedCity, setSelectedCity, availableCities, setAvailableCities } = useLocationStore();

  const [selectedState, setSelectedState] = useState<string>(searchParams.get('state') || '');
  const [selectedCategory, setSelectedCategory] = useState<string>(searchParams.get('category') || '');
  const [searchQuery, setSearchQuery] = useState(searchParams.get('q') || '');
  const [categories, setCategories] = useState<string[]>([]);
  const [isMobileFilterOpen, setIsMobileFilterOpen] = useState(false);

  // Fetch active cities from backend
  useEffect(() => {
    fetch(`${API_BASE}/home`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if (d?.cities && Array.isArray(d.cities) && d.cities.length > 0) {
          setAvailableCities(d.cities);
        }
      })
      .catch(() => {});
  }, [setAvailableCities]);

  // Sync city from URL when searchParams change
  useEffect(() => {
    const urlCity = searchParams.get('city');
    const currentCity = useLocationStore.getState().selectedCity;
    if (urlCity) {
      if (urlCity.toLowerCase() !== currentCity.toLowerCase()) {
        setSelectedCity(urlCity);
      }
    } else if (!searchParams.has('city') && currentCity !== 'All Cities') {
      setSelectedCity('All Cities');
    }
  }, [searchParams, setSelectedCity]);

  const updateUrl = (state: string, cat: string, q: string, city: string = selectedCity) => {
    const params = new URLSearchParams();
    if (state) params.append('state', state);
    if (cat) params.append('category', cat);
    if (q) params.append('q', q);
    if (city && city !== 'All Cities') params.append('city', city);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // Each fetch gets an id; only the latest one may update state, so a slow old
  // response can't overwrite results for filters the user has since changed.
  const latestRequestRef = useRef(0);

  const fetchEvents = async () => {
    const requestId = ++latestRequestRef.current;
    setLoading(true);
    try {
      let eventsArray = [];

      if (searchQuery) {
        // Use backend search API
        const res = await fetch(`${API_BASE}/search?q=${encodeURIComponent(searchQuery)}`);
        if (res.ok) {
          const data = await res.json();
          eventsArray = data.results?.events || [];

          // Search returns past events too; the explore list only shows upcoming ones.
          const now = Date.now();
          eventsArray = eventsArray.filter((e: any) => {
            const start = e.startsAt || e.startDate;
            return !start || new Date(start).getTime() >= now;
          });

          if (selectedState) {
            eventsArray = eventsArray.filter((e: any) => e.venue?.state === selectedState);
          }
          if (selectedCategory) {
            eventsArray = eventsArray.filter((e: any) => e.category === selectedCategory);
          }
          if (selectedCity && selectedCity !== 'All Cities') {
            eventsArray = eventsArray.filter((e: any) => e.venue?.city?.toLowerCase() === selectedCity.toLowerCase());
          }
        }
      } else {
        // Use regular explore API with params
        const params = new URLSearchParams();
        params.append('upcoming', 'true');
        if (selectedState) params.append('state', selectedState);
        if (selectedCategory) params.append('category', selectedCategory);
        if (selectedCity && selectedCity !== 'All Cities') params.append('city', selectedCity);
        
        const res = await fetch(`${API_BASE}/events?${params.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          eventsArray = Array.isArray(data) ? data : (data.data || []);
        }
      }
      
      if (requestId !== latestRequestRef.current) return;
      setEvents(eventsArray);
    } catch (error) {
      console.error('Failed to fetch events:', error);
    } finally {
      if (requestId === latestRequestRef.current) setLoading(false);
    }
  };

  // Fetch when filters, search or city change
  useEffect(() => {
    fetchEvents();
    updateUrl(selectedState, selectedCategory, searchQuery, selectedCity);
  }, [selectedState, selectedCategory, searchQuery, selectedCity]);

  // Fetch categories once on mount
  useEffect(() => {
    async function fetchCategories() {
      try {
        const res = await fetch(`${API_BASE}/categories`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setCategories(Array.isArray(data) ? data : (data.data || []));
        }
      } catch (err) {
        console.error('Failed to fetch categories:', err);
      }
    }
    fetchCategories();
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    fetchEvents();
    updateUrl(selectedState, selectedCategory, searchQuery, selectedCity);
  };

  const clearAll = () => {
    setSelectedState('');
    setSelectedCategory('');
    setSearchQuery('');
    setSelectedCity('All Cities');
  };

  // The backend can return the same city in different cases ("sydney" / "Sydney")
  const cityOptions = React.useMemo(() => {
    const seen = new Set<string>();
    return (availableCities || []).filter((c) => {
      const key = c.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [availableCities]);

  const hasFilters = !!(selectedCategory || searchQuery || selectedCity !== 'All Cities');
  const activeFiltersCount = (selectedCategory ? 1 : 0) + (selectedCity !== 'All Cities' ? 1 : 0);

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push('/');
    }
  };

  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [sort, setSort] = useState<Sort>('date');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Date range and sort run on the fetched list, so they never cost another request.
  const results = React.useMemo(() => {
    const now = Date.now();
    const out = events.filter((e: any) => {
      const start = getEventStatus(e).startsAt;
      if (!start) return dateFilter === 'all';
      if (dateFilter === 'weekend') {
        const day = start.getDay();
        return day === 5 || day === 6 || day === 0;
      }
      if (dateFilter === 'month') {
        const diffDays = (start.getTime() - now) / 86_400_000;
        return diffDays >= 0 && diffDays <= 31;
      }
      return true;
    });
    if (sort === 'date') {
      return [...out].sort(
        (a, b) => (getEventStatus(a).startsAt?.getTime() ?? Infinity) - (getEventStatus(b).startsAt?.getTime() ?? Infinity),
      );
    }
    const price = (e: any) => getEventStatus(e).priceFrom;
    if (sort === 'price-low') return [...out].sort((a, b) => (price(a) || 1e9) - (price(b) || 1e9));
    return [...out].sort((a, b) => price(b) - price(a));
  }, [events, dateFilter, sort]);

  const grouped = groupByMonth(results);
  const groupMonths = sort === 'date';
  const anyActive = hasFilters || dateFilter !== 'all' || sort !== 'date';

  const resetAll = () => {
    clearAll();
    setDateFilter('all');
    setSort('date');
  };

  const title = selectedCity !== 'All Cities' ? `Events in ${selectedCity}` : 'Events across Australia';
  const grid = 'grid grid-cols-1 gap-6 min-[480px]:grid-cols-2 xl:grid-cols-3';

  const filterPanel = (
    <div className="space-y-7">
      <FilterGroup title="Date">
        {DATES.map((d) => (
          <FilterOption key={d.id} icon={d.icon} label={d.label} active={dateFilter === d.id} onClick={() => setDateFilter(d.id)} />
        ))}
      </FilterGroup>
      <FilterGroup title="Sort by">
        {SORTS.map((o) => (
          <FilterOption key={o.id} icon={o.icon} label={o.label} active={sort === o.id} onClick={() => setSort(o.id)} />
        ))}
      </FilterGroup>
      <FilterGroup title="City">
        <FilterOption icon={Globe} label="All of Australia" active={selectedCity === 'All Cities'} onClick={() => setSelectedCity('All Cities')} />
        {cityOptions.map((city) => (
          <FilterOption
            key={`city-${city}`}
            icon={MapPin}
            label={city}
            active={selectedCity.toLowerCase() === city.toLowerCase()}
            onClick={() => setSelectedCity(city)}
          />
        ))}
      </FilterGroup>
    </div>
  );

  return (
    <div className="min-h-screen bg-white pb-24">
      <div className="relative overflow-hidden border-b border-line bg-surface">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(900px_circle_at_85%_0%,rgba(245,194,43,0.16),transparent_60%)]" />
        <div className="container-page relative py-10 lg:py-14">
          <button
            onClick={handleBack}
            type="button"
            className="group mb-4 inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
            Back
          </button>
          <span className="t-label block text-brand-700" aria-live="polite">
            {loading ? 'Finding shows…' : `${results.length} upcoming ${plural(results.length, 'event')}`}
          </span>
          <h1 className="t-h1 mt-3">{title}</h1>

          {/* Search with the category picker beside it */}
          <div className="mt-8 flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
            <form onSubmit={handleSearch} role="search" className="relative w-full lg:w-1/2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <input
                type="text"
                placeholder="Search by artist, venue, title or city"
                aria-label="Search events"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={`${inputCls} pl-9 pr-9`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-faint hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </form>

            <div className="flex items-center gap-2">
              <CategoryDropdown categories={categories} active={selectedCategory} onChange={setSelectedCategory} />
              <button
                onClick={() => setIsMobileFilterOpen(true)}
                className="inline-flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink lg:hidden"
              >
                <SlidersHorizontal className="h-4 w-4" />
                Filters
                {activeFiltersCount > 0 && (
                  <span className="grid h-5 w-5 place-items-center rounded-md bg-brand-400 text-[11px] font-bold text-ink">
                    {activeFiltersCount}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile filter drawer */}
      {isMobileFilterOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-ink/40 backdrop-blur-xs lg:hidden" onClick={() => setIsMobileFilterOpen(false)}>
          <div className="flex h-full w-full max-w-sm flex-col bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-line p-4">
              <h2 className="text-base font-bold">Filters</h2>
              <div className="flex items-center gap-3">
                {anyActive && (
                  <button onClick={resetAll} className="cursor-pointer text-xs font-semibold text-muted hover:text-ink">
                    Reset all
                  </button>
                )}
                <button onClick={() => setIsMobileFilterOpen(false)} aria-label="Close filters" className="cursor-pointer rounded-lg p-1.5 text-muted hover:bg-surface">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-5">{filterPanel}</div>
            <div className="border-t border-line bg-surface p-4">
              <Button size="lg" className="w-full" onClick={() => setIsMobileFilterOpen(false)}>
                Show {results.length} {plural(results.length, 'event')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="container-page mt-10 flex flex-col items-start gap-8 lg:flex-row lg:gap-10">
        {/* Desktop sidebar */}
        <aside className="hidden w-60 shrink-0 self-start lg:sticky lg:top-24 lg:block">
          <div className="card p-4">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-base font-bold">Filters</h2>
              {anyActive && (
                <button onClick={resetAll} className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-muted hover:text-ink">
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </button>
              )}
            </div>
            {filterPanel}
          </div>
        </aside>

        {/* Results */}
        <div className="min-h-125 w-full min-w-0 flex-1">
          <div className="mb-6 flex items-center justify-between gap-4">
            <p className="truncate text-sm text-muted">
              {[
                selectedCity !== 'All Cities' ? selectedCity : 'All of Australia',
                selectedCategory || null,
                DATES.find((d) => d.id === dateFilter)?.label,
                SORTS.find((o) => o.id === sort)?.label,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="hidden h-10 shrink-0 items-center gap-1 rounded-lg border border-line bg-white p-1 sm:flex" role="group" aria-label="View">
              {(
                [
                  { id: 'grid', Icon: LayoutGrid, label: 'Grid view' },
                  { id: 'list', Icon: List, label: 'List view' },
                ] as const
              ).map(({ id, Icon, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewMode(id)}
                  aria-label={label}
                  aria-pressed={viewMode === id}
                  className={cx(
                    'grid h-8 w-8 cursor-pointer place-items-center rounded-md transition-colors duration-150',
                    viewMode === id ? 'bg-brand-400 text-ink' : 'text-faint hover:text-ink',
                  )}
                >
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className={grid}>
              {Array(6).fill(0).map((_, i) => <EventCardSkeleton key={`event-skeleton-${i}`} />)}
            </div>
          ) : results.length === 0 ? (
            <div className="card flex flex-col items-center px-4 py-24 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-lg bg-brand-50 text-brand-700">
                <Search className="h-6 w-6" />
              </span>
              <h2 className="t-h3 mt-4">No events match these filters</h2>
              <p className="mt-2 max-w-sm text-sm text-muted">Try another city, category or date, or clear the search term.</p>
              {anyActive && (
                <Button onClick={resetAll} className="mt-6">
                  Clear all filters
                </Button>
              )}
            </div>
          ) : viewMode === 'list' ? (
            <div className="space-y-10">
              {grouped.map(([month, items]) => (
                <div key={month}>
                  <GroupHead title={month} meta={`${items.length} ${plural(items.length, 'event')}`} />
                  <div className="card divide-y divide-line p-2">
                    {items.map((event: any) => (
                      <EventRow key={event.id || event.slug} event={event} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : groupMonths ? (
            <div className="space-y-12">
              {grouped.map(([month, items], g) => (
                <div key={month}>
                  <GroupHead title={month} meta={`${items.length} ${plural(items.length, 'event')}`} />
                  <div className={grid}>
                    {items.map((event: any, i: number) => (
                      <EventCard key={event.id || event.slug} event={event} priority={g === 0 && i < 3} sizes="(max-width: 1280px) 50vw, 33vw" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={grid}>
              {results.map((event: any, i: number) => (
                <EventCard key={event.id || event.slug} event={event} priority={i < 3} sizes="(max-width: 1280px) 50vw, 33vw" />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type DateFilter = 'all' | 'weekend' | 'month';
type Sort = 'date' | 'price-low' | 'price-high';

const DATES: { id: DateFilter; label: string; icon: LucideIcon }[] = [
  { id: 'all', label: 'Any date', icon: CalendarDays },
  { id: 'weekend', label: 'Fri – Sun only', icon: CalendarRange },
  { id: 'month', label: 'Next 30 days', icon: CalendarClock },
];

const SORTS: { id: Sort; label: string; icon: LucideIcon }[] = [
  { id: 'date', label: 'Soonest first', icon: Clock },
  { id: 'price-low', label: 'Price: low to high', icon: ArrowUpNarrowWide },
  { id: 'price-high', label: 'Price: high to low', icon: ArrowDownWideNarrow },
];

function FilterGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="t-label mb-2 px-2.5 text-faint">{title}</h3>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function FilterOption({ icon: Icon, label, active, onClick }: { icon: LucideIcon; label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        'flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
        active ? 'bg-brand-50 font-semibold text-ink ring-1 ring-inset ring-brand-200' : 'text-muted hover:bg-surface hover:text-ink',
      )}
    >
      <Icon className={cx('h-4 w-4 shrink-0', active ? 'text-brand-700' : 'text-faint')} />
      <span className="flex-1 truncate">{label}</span>
      {active && <Check className="h-4 w-4 shrink-0 text-brand-700" />}
    </button>
  );
}

/** Category picker for the listings toolbar. */
function CategoryDropdown({
  categories,
  active,
  onChange,
}: {
  categories: string[];
  active: string;
  onChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (name: string) => {
    onChange(name);
    setOpen(false);
  };

  const names = categories.map((c: any) => (typeof c === 'string' ? c : c?.name)).filter(Boolean) as string[];

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cx(
          'inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border pl-2 pr-3 text-sm font-semibold transition-all duration-150',
          active
            ? 'border-brand-400 bg-brand-400 text-ink shadow-md shadow-brand-400/25 hover:bg-brand-300'
            : 'border-line bg-white text-ink hover:border-brand-300 hover:shadow-md',
        )}
      >
        <span className={cx('grid h-7 w-7 place-items-center rounded-md', active ? 'bg-white/40 text-ink' : 'bg-brand-50 text-brand-700')}>
          <Shapes className="h-4 w-4" />
        </span>
        <span className="max-w-40 truncate text-left">{active || 'All categories'}</span>
        <ChevronDown className={cx('h-4 w-4 transition-transform duration-150', open && 'rotate-180', active ? 'text-ink' : 'text-faint')} />
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label="Categories"
          className="absolute left-0 top-full z-40 mt-2 max-h-80 w-64 overflow-y-auto rounded-xl border border-line bg-white p-2 shadow-md"
        >
          {['', ...names].map((name) => {
            const on = active === name;
            return (
              <li key={name || 'all'}>
                <button
                  type="button"
                  role="option"
                  aria-selected={on}
                  onClick={() => choose(name)}
                  className={cx(
                    'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors duration-150',
                    on ? 'bg-brand-50 font-semibold text-ink' : 'text-ink hover:bg-surface',
                  )}
                >
                  <span className="flex-1 truncate">{name || 'All categories'}</span>
                  {on && <Check className="h-4 w-4 text-brand-700" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function EventsExplorePage() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-faint" /></div>}>
      <EventsExploreContent />
    </Suspense>
  );
}
