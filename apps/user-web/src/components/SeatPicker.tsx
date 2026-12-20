"use client";

import React, { useMemo } from "react";

/**
 * Builds a lookup that answers "is seat <section, row, number> taken?" from the backend's seat list.
 *
 * The backend lists a sectioned seat under several keys ("Front:A-1", "Front-A-1" and plain "A-1"),
 * and an unsectioned seat only as "A-1". So a plain "A-1" only blocks every section when no
 * sectioned entry for A-1 exists; otherwise "Front:A-1" being booked would wrongly block "Back:A-1".
 */
function buildSeatLookup(keys: string[]) {
  const set = new Set(keys);
  const sectionedPlainKeys = new Set<string>();
  for (const k of keys) {
    const colon = k.indexOf(":");
    if (colon !== -1) sectionedPlainKeys.add(k.slice(colon + 1));
  }
  return (section: string, row: string, num: number) => {
    const plain = `${row}-${num}`;
    if (set.has(`${section}:${plain}`) || set.has(`${section}-${plain}`)) return true;
    return set.has(plain) && !sectionedPlainKeys.has(plain);
  };
}

/** "Club:T3-2" -> "Table 3 · Seat 2", "Stalls:A-4" -> "A4". */
export function formatSeatLabel(key: string): string {
  const plain = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
  const dash = plain.lastIndexOf("-");
  if (dash === -1) return plain;
  const row = plain.slice(0, dash);
  const num = plain.slice(dash + 1);
  return /^T[0-9]+$/.test(row) ? `Table ${row.slice(1)} · Seat ${num}` : `${row}${num}`;
}

export interface SeatingSection {
  id?: string;
  name: string;
  tierName?: string;
  /** "ROWS" (default), "TABLES" (rows are tables T1, T2…) or "STANDING" (no seats; sold by quantity). */
  kind?: "ROWS" | "TABLES" | "STANDING";
  rows: string[];
  seatsPerRow: number;
  /** Seats not for sale (aisles, pillars…), e.g. ["A-5"]. Rendered as gaps. */
  blocked?: string[];
  /** Wheelchair spaces, e.g. ["A-1"]. */
  accessible?: string[];
  /** Per-seat ticket category overrides, e.g. { "A-5": "VIP" }. Other seats use `tierName`. */
  seatTiers?: Record<string, string>;
}

/** Ticket category names (lower-cased) used by numbered seats in a seat map, including per-seat overrides. */
export function seatedTierNamesOf(config: SeatingConfig | null | undefined): Set<string> {
  const names = new Set<string>();
  for (const s of config?.sections || []) {
    if ((s.kind || "ROWS") === "STANDING") continue;
    const overrides = s.seatTiers || {};
    const sellable = (s.rows?.length || 0) * (s.seatsPerRow || 0) - (s.blocked?.length || 0);
    if (sellable > Object.keys(overrides).length) names.add((s.tierName || "").trim().toLowerCase());
    for (const t of Object.values(overrides)) names.add(String(t).trim().toLowerCase());
  }
  names.delete("");
  return names;
}

export interface SeatingConfig {
  version?: number;
  stageLabel?: string;
  sections: SeatingSection[];
}

interface SeatPickerProps {
  config: SeatingConfig;
  ticketTypes: Array<{
    id: string;
    name: string;
    priceCents: number;
    available: number;
  }>;
  selectedSeats: string[]; // e.g. ["A-1", "A-2"] or ["Front Section:A-1"]
  onToggleSeat: (seatKey: string, tierId: string) => void;
  bookedSeats?: string[];
  heldSeats?: string[];
  maxSeats?: number;
  disabled?: boolean;
}

export default function SeatPicker({
  config,
  ticketTypes,
  selectedSeats,
  onToggleSeat,
  bookedSeats = [],
  heldSeats = [],
  maxSeats = 10,
  disabled = false
}: SeatPickerProps) {
  const isBookedSeat = useMemo(() => buildSeatLookup(bookedSeats), [bookedSeats]);
  const isHeldSeat = useMemo(() => buildSeatLookup(heldSeats), [heldSeats]);

  const seatSections = (config?.sections || []).filter((s) => (s.kind || "ROWS") !== "STANDING");
  if (seatSections.length === 0) {
    return null;
  }
  // Legend: only categories that are actually on the seat map
  const seatedTierNames = seatedTierNamesOf(config);
  const legendTiers = config.version === 2
    ? ticketTypes.filter((t) => seatedTierNames.has(t.name.trim().toLowerCase()))
    : ticketTypes;

  // Price-level fills: soft, distinguishable, and calm on a light surface.
  const tierStyles = [
    { seat: "bg-white border-slate-300 text-slate-600 hover:border-ink hover:text-ink", swatch: "bg-white border-slate-300" },
    { seat: "bg-sky-50 border-sky-300 text-sky-900 hover:border-sky-700", swatch: "bg-sky-50 border-sky-300" },
    { seat: "bg-violet-50 border-violet-300 text-violet-900 hover:border-violet-700", swatch: "bg-violet-50 border-violet-300" },
    { seat: "bg-emerald-50 border-emerald-300 text-emerald-900 hover:border-emerald-700", swatch: "bg-emerald-50 border-emerald-300" },
  ];

  // Find a ticket category by name (falls back to the first category)
  const getTierInfo = (tierName?: string) => {
    let index = 0;
    if (tierName) {
      const matchIndex = ticketTypes.findIndex(
        (t) => t.name.trim().toLowerCase() === tierName.trim().toLowerCase()
      );
      if (matchIndex !== -1) index = matchIndex;
    }
    const tier = ticketTypes[index] || ticketTypes[0];
    const style = tierStyles[index % tierStyles.length];
    return { tier, style };
  };
  const formatPrice = (cents: number) => `$${(cents / 100).toLocaleString('en-AU')}`;


  const seatSize = "w-7 h-7 sm:w-8 sm:h-8";
  const hasAccessible = seatSections.some((s) => (s.accessible || []).length > 0);

  return (
    <div className="w-full">
      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 pb-5 mb-6 border-b border-line text-xs text-muted">
        {legendTiers.map((tier) => {
          const idx = Math.max(0, ticketTypes.findIndex((t) => t.id === tier.id));
          const swatch = tierStyles[idx % tierStyles.length].swatch;
          return (
            <div key={tier.id || idx} className="flex items-center gap-2">
              <span className={`w-4 h-4 rounded-[5px] border ${swatch}`} />
              <span className="font-medium text-ink">{tier.name}</span>
              <span className="tabular-nums">{formatPrice(tier.priceCents)}</span>
            </div>
          );
        })}
        <span className="hidden sm:block w-px h-4 bg-line" />
        <div className="flex items-center gap-2">
          <span className="w-4 h-4 rounded-[5px] bg-ink" />
          <span>Selected</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-4 h-4 rounded-[5px] bg-slate-200" />
          <span>Unavailable</span>
        </div>
        {hasAccessible && (
          <div className="flex items-center gap-2">
            <span className="w-4 h-4 rounded-[5px] border border-sky-500 bg-white text-[9px] font-bold text-sky-700 flex items-center justify-center">W</span>
            <span>Wheelchair space</span>
          </div>
        )}
      </div>

      <div className="rounded-2xl bg-surface border border-line">
        {/* Stage */}
        <div className="pt-6 px-4">
          <div className="mx-auto w-3/4 max-w-md h-9 rounded-b-[50%] bg-white border border-t-0 border-line-strong flex items-center justify-center">
            <span className="text-[11px] font-semibold uppercase tracking-[0.25em] text-faint">
              {config.stageLabel || "Stage"}
            </span>
          </div>
        </div>

        <p className="sm:hidden text-center text-xs text-faint mt-4">Scroll sideways to see every seat</p>

        {/* Sections */}
        <div className="overflow-x-auto px-4 sm:px-6 pt-8 pb-8 space-y-10 touch-pan-x">
          {seatSections.map((section, sIdx) => {
            const blocked = new Set(section.blocked || []);
            const accessible = new Set(section.accessible || []);
            const isTables = section.kind === "TABLES";
            const sectionTierNames = new Set([section.tierName || "", ...Object.values(section.seatTiers || {})]);
            const sectionPrices = Array.from(sectionTierNames)
              .map((n) => getTierInfo(n).tier?.priceCents)
              .filter((c): c is number => typeof c === "number");
            const minPrice = sectionPrices.length ? Math.min(...sectionPrices) : null;
            const maxPrice = sectionPrices.length ? Math.max(...sectionPrices) : null;
            const sectionPriceDisplay =
              minPrice === null ? "" : minPrice === maxPrice ? formatPrice(minPrice) : `${formatPrice(minPrice)} – ${formatPrice(maxPrice!)}`;

            const renderSeat = (rowName: string, seatNum: number, style?: React.CSSProperties) => {
              const plain = `${rowName}-${seatNum}`;
              const { tier, style: tierStyle } = getTierInfo(section.seatTiers?.[plain] || section.tierName);
              const priceDisplay = tier ? formatPrice(tier.priceCents) : "";
              const seatKey = `${section.name}:${plain}`;
              const isSelected = selectedSeats.includes(seatKey);
              const isBooked = isBookedSeat(section.name, rowName, seatNum);
              const isHeld = !isBooked && isHeldSeat(section.name, rowName, seatNum);
              const isUnavailable = isBooked || isHeld;
              const isAccessible = accessible.has(plain);
              const fullLabel = isTables ? `Table ${rowName.replace(/^T/, "")}, Seat ${seatNum}` : `Row ${rowName}, Seat ${seatNum}`;

              let cls: string;
              if (isSelected) cls = "bg-ink border-ink text-white cursor-pointer";
              else if (isUnavailable || disabled) cls = "bg-slate-200 border-slate-200 text-transparent cursor-not-allowed";
              else if (isAccessible) cls = "bg-white border-sky-500 text-sky-700 hover:bg-sky-50 cursor-pointer";
              else cls = `${tierStyle.seat} cursor-pointer`;

              return (
                <button
                  key={plain}
                  type="button"
                  aria-label={`${section.name}, ${fullLabel}${isAccessible ? ", wheelchair space" : ""}${isUnavailable ? ", unavailable" : ""}`}
                  aria-pressed={isSelected}
                  aria-disabled={isUnavailable || disabled}
                  onClick={() => {
                    if (isUnavailable || disabled) return;
                    onToggleSeat(seatKey, tier?.id || ticketTypes?.[0]?.id || "");
                  }}
                  style={style}
                  className={`group relative ${seatSize} shrink-0 rounded-t-lg rounded-b-[4px] border text-[10px] sm:text-[11px] font-semibold tabular-nums flex items-center justify-center select-none transition-colors ${cls}`}
                >
                  {isAccessible ? "W" : seatNum}
                  <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-20 hidden group-hover:flex flex-col items-center whitespace-nowrap rounded-md bg-ink px-2.5 py-1.5 text-[11px] font-medium text-white shadow-lg">
                    <span>{fullLabel}</span>
                    <span className="text-slate-300">
                      {isBooked ? "Booked" : isHeld ? "On hold" : `${tier?.name || section.name} · ${priceDisplay}`}
                    </span>
                  </span>
                </button>
              );
            };

            return (
              <div key={section.id || sIdx} className="min-w-fit mx-auto">
                {(seatSections.length > 1 || sectionPriceDisplay) && (
                  <div className="flex items-baseline justify-center gap-2 mb-4 text-xs">
                    <span className="font-semibold uppercase tracking-[0.12em] text-muted">{section.name}</span>
                    {sectionPriceDisplay && <span className="text-faint tabular-nums">{sectionPriceDisplay}</span>}
                  </div>
                )}

                {isTables ? (
                  <div className="flex flex-wrap justify-center gap-4 sm:gap-6 max-w-3xl mx-auto">
                    {section.rows.map((tableName) => {
                      const radius = 46;
                      const visible = Array.from({ length: section.seatsPerRow }, (_, i) => i + 1).filter(
                        (n) => !blocked.has(`${tableName}-${n}`)
                      );
                      return (
                        <div key={tableName} className="relative w-32 h-32 sm:w-36 sm:h-36 shrink-0">
                          <div className="absolute inset-8 sm:inset-9 rounded-full bg-white border border-line-strong flex items-center justify-center text-[11px] font-semibold text-muted">
                            {tableName.replace(/^T/, "Table ")}
                          </div>
                          {visible.map((seatNum, i) => {
                            const angle = (2 * Math.PI * i) / visible.length - Math.PI / 2;
                            return renderSeat(tableName, seatNum, {
                              position: "absolute",
                              left: `calc(50% + ${Math.cos(angle) * radius}px - 14px)`,
                              top: `calc(50% + ${Math.sin(angle) * radius}px - 14px)`,
                            });
                          })}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2">
                    {section.rows.map((rowName) => (
                      <div key={rowName} className="flex items-center gap-3">
                        <span className="w-5 text-center text-xs font-semibold text-faint">{rowName}</span>
                        <div className="flex items-center gap-1.5">
                          {Array.from({ length: section.seatsPerRow }, (_, i) => {
                            const seatNum = i + 1;
                            if (blocked.has(`${rowName}-${seatNum}`)) {
                              return <span key={seatNum} aria-hidden="true" className={`${seatSize} shrink-0`} />;
                            }
                            return renderSeat(rowName, seatNum);
                          })}
                        </div>
                        <span className="w-5 text-center text-xs font-semibold text-faint">{rowName}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Selection summary */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
        {selectedSeats.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1">Your seats</span>
            {selectedSeats.map((key) => (
              <span key={key} className="px-2 py-0.5 rounded-md bg-ink text-white font-semibold tabular-nums">
                {formatSeatLabel(key)}
              </span>
            ))}
          </div>
        ) : (
          <span>Tap a seat to select it.</span>
        )}
        <span>Up to {maxSeats} seats per booking</span>
      </div>
    </div>
  );
}
