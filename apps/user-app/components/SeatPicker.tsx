import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Pressable,
  ScrollView,
  Modal,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import Svg, { Defs, LinearGradient as SvgGradient, Path, Stop } from 'react-native-svg';

/** "Club:T3-2" -> "Table 3 · Seat 2", "Stalls:A-4" -> "A4". */
export function formatSeatLabel(key: string): string {
  const plain = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
  const dash = plain.lastIndexOf('-');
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
  kind?: 'ROWS' | 'TABLES' | 'STANDING';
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
    if ((s.kind || 'ROWS') === 'STANDING') continue;
    const overrides = s.seatTiers || {};
    const sellable = (s.rows?.length || 0) * (s.seatsPerRow || 0) - (s.blocked?.length || 0);
    if (sellable > Object.keys(overrides).length) names.add((s.tierName || '').trim().toLowerCase());
    for (const t of Object.values(overrides)) names.add(String(t).trim().toLowerCase());
  }
  names.delete('');
  return names;
}

export interface SeatingConfig {
  version?: number;
  stageLabel?: string;
  sections: SeatingSection[];
}

type TicketType = { id: string; name: string; priceCents: number; available: number };

interface SeatPickerProps {
  config: SeatingConfig;
  ticketTypes: TicketType[];
  selectedSeats: string[]; // e.g. ["Front Section:A-1", "A-2"]
  onToggleSeat: (seatKey: string, tierId: string) => void;
  bookedSeats?: string[];
  heldSeats?: string[];
  maxSeats?: number;
  disabled?: boolean;
  /** Shown in the seat map's header. */
  eventTitle?: string;
  /** "Continue" in the seat map: closes it and runs this (e.g. reserve and open checkout). */
  onContinue?: () => void;
}

/**
 * Builds a lookup that answers "is seat <section, row, number> taken?" from the backend seat list.
 *
 * The backend lists a sectioned seat under several keys ("Front:A-1", "Front-A-1" and plain "A-1"),
 * and an unsectioned seat only as "A-1". So a plain "A-1" only blocks every section when no
 * sectioned entry for A-1 exists; otherwise "Front:A-1" being booked would wrongly block "Back:A-1".
 */
function buildSeatLookup(keys: string[]) {
  const set = new Set(keys);
  const sectionedPlainKeys = new Set<string>();
  for (const k of keys) {
    const colon = k.indexOf(':');
    if (colon !== -1) sectionedPlainKeys.add(k.slice(colon + 1));
  }
  return (section: string, row: string, num: number) => {
    const plain = `${row}-${num}`;
    if (set.has(`${section}:${plain}`) || set.has(`${section}-${plain}`)) return true;
    return set.has(plain) && !sectionedPlainKeys.has(plain);
  };
}

// ---- look ----
const INK = '#0F172A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const SELECTED = '#10B981';
const TAKEN_BG = '#E2E8F0';
const TAKEN_FG = '#94A3B8';
const BRAND = '#F6C636';

/** Colour set per ticket category, in ticket order: purple, cyan, amber, pink. */
type Palette = { main: string; text: string; tint: string };
const PALETTES: Palette[] = [
  { main: '#A855F7', text: '#7E22CE', tint: '#F3E8FF' },
  { main: '#06B6D4', text: '#0E7490', tint: '#CFFAFE' },
  { main: '#F59E0B', text: '#B45309', tint: '#FEF3C7' },
  { main: '#EC4899', text: '#BE185D', tint: '#FCE7F3' },
];
const ACCESSIBLE: Palette = { main: '#3B82F6', text: '#1D4ED8', tint: '#DBEAFE' };

// Seat size: fitted to the phone's width, then zoomed with the +/- buttons
const MIN_SEAT = 26;
const MAX_SEAT = 40;
const SEAT_GAP = 6;
const ROW_LABEL_W = 22;
const ZOOM_STEPS = [1, 1.25, 1.5];

const money = (cents: number, decimals = false) =>
  `$${(cents / 100).toFixed(decimals || cents % 100 !== 0 ? 2 : 0)} AUD`;

const tapHaptic = () => {
  if (Platform.OS === 'ios' || Platform.OS === 'android') {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }
};

type TierInfo = { tier: TicketType; palette: Palette };

/** Ticket category (and its colours) for a seat's category name, plus the categories shown on the map. */
function useTiers(config: SeatingConfig, ticketTypes: TicketType[]) {
  return useMemo(() => {
    const paletteOf = (index: number) => PALETTES[index % PALETTES.length];
    const getTier = (tierName?: string): TierInfo | null => {
      let index = 0;
      if (tierName) {
        const match = ticketTypes.findIndex((t) => t.name.trim().toLowerCase() === tierName.trim().toLowerCase());
        if (match !== -1) index = match;
      }
      const tier = ticketTypes[index] || ticketTypes[0];
      return tier ? { tier, palette: paletteOf(index) } : null;
    };
    // Only categories that are actually on the seat map
    const seated = seatedTierNamesOf(config);
    const legend = ticketTypes
      .map((tier, i) => ({ tier, palette: paletteOf(i) }))
      .filter(({ tier }) => config?.version !== 2 || seated.has(tier.name.trim().toLowerCase()));
    return { getTier, legend };
  }, [config, ticketTypes]);
}

function selectedTotalCents(selected: string[], sections: SeatingSection[], getTier: (name?: string) => TierInfo | null) {
  let sum = 0;
  for (const key of selected) {
    const colon = key.indexOf(':');
    const sectionName = colon === -1 ? '' : key.slice(0, colon);
    const plain = colon === -1 ? key : key.slice(colon + 1);
    const section = sections.find((s) => s.name === sectionName) || sections[0];
    sum += getTier(section?.seatTiers?.[plain] || section?.tierName)?.tier.priceCents || 0;
  }
  return sum;
}

function TierChip({ info, active, onPress }: { info: TierInfo; active?: boolean; onPress?: () => void }) {
  const { tier, palette } = info;
  return (
    <TouchableOpacity
      activeOpacity={0.8}
      disabled={!onPress}
      onPress={onPress}
      style={[
        styles.tierChip,
        { backgroundColor: palette.tint, borderColor: active ? palette.main : `${palette.main}88` },
        active && { borderWidth: 2 },
      ]}
    >
      <View style={[styles.tierDot, { backgroundColor: palette.main }]} />
      <Text style={styles.tierChipText}>
        {tier.name} {money(tier.priceCents)}
      </Text>
    </TouchableOpacity>
  );
}

/**
 * Mobile seat selection, in the style of ticketing apps: a compact card on the
 * event page, and a full-screen seat map with a stage, category filters, zoom,
 * two-way scrolling and a floating bar with the seats, total and "Continue".
 */
export default function SeatPicker(props: SeatPickerProps) {
  const { config, ticketTypes, selectedSeats, disabled = false } = props;
  const [open, setOpen] = useState(false);

  const seatSections = (config?.sections || []).filter((s) => (s.kind || 'ROWS') !== 'STANDING');
  const tiers = useTiers(config, ticketTypes);
  if (seatSections.length === 0) return null;

  const total = selectedTotalCents(selectedSeats, seatSections, tiers.getTier);
  const fromCents = tiers.legend.length ? Math.min(...tiers.legend.map((t) => t.tier.priceCents)) : 0;

  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <View style={styles.cardIcon}>
          <Ionicons name="grid-outline" size={20} color="#B45309" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>Interactive seat map</Text>
          <Text style={styles.cardSub}>
            {seatSections.length} section{seatSections.length > 1 ? 's' : ''}
            {fromCents > 0 ? ` · from ${money(fromCents)}` : ''}
          </Text>
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {tiers.legend.map((info) => <TierChip key={info.tier.id} info={info} />)}
      </ScrollView>

      {selectedSeats.length > 0 && (
        <View style={styles.cardSelected}>
          <View style={styles.seatChips}>
            {selectedSeats.map((key) => (
              <View key={key} style={styles.seatChip}>
                <Ionicons name="checkmark" size={12} color="#047857" />
                <Text style={styles.seatChipText}>{formatSeatLabel(key)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.cardTotal}>
            {selectedSeats.length} seat{selectedSeats.length > 1 ? 's' : ''} · {money(total, true)}
          </Text>
        </View>
      )}

      <TouchableOpacity
        activeOpacity={0.85}
        disabled={disabled}
        onPress={() => { tapHaptic(); setOpen(true); }}
        style={[styles.openButton, disabled && { opacity: 0.5 }]}
      >
        <Ionicons name={selectedSeats.length ? 'create-outline' : 'expand-outline'} size={18} color={INK} />
        <Text style={styles.openButtonText}>{selectedSeats.length ? 'Change seats' : 'Choose seats'}</Text>
      </TouchableOpacity>

      <SeatMapModal {...props} visible={open} onClose={() => setOpen(false)} tiers={tiers} total={total} />
    </View>
  );
}

/** Dark, raised stage with a curved front edge. */
function Stage({ width, label }: { width: number; label: string }) {
  const h = width * 0.17;
  return (
    <View style={{ width, height: h + 10, alignItems: 'center', justifyContent: 'center', marginBottom: 26 }}>
      <Svg width={width} height={h + 10} viewBox="0 0 300 61" style={StyleSheet.absoluteFill}>
        <Defs>
          <SvgGradient id="stageTop" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#64748B" />
            <Stop offset="1" stopColor="#334155" />
          </SvgGradient>
          <SvgGradient id="stageEdge" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#334155" />
            <Stop offset="1" stopColor="#1E293B" />
          </SvgGradient>
        </Defs>
        {/* Front edge (gives the stage depth) */}
        <Path d="M2 34 L2 42 Q150 66 298 42 L298 34 Z" fill="url(#stageEdge)" />
        {/* Stage top */}
        <Path d="M30 4 Q32 1 38 1 L262 1 Q268 1 270 4 L298 34 Q150 58 2 34 Z" fill="url(#stageTop)" />
        <Path d="M8 35 Q150 57 292 35" stroke="#94A3B8" strokeOpacity={0.5} strokeWidth={1.5} fill="none" />
      </Svg>
      <Text style={styles.stageText}>{label.toUpperCase()}</Text>
    </View>
  );
}

function SeatMapModal({
  visible,
  onClose,
  tiers,
  total,
  config,
  selectedSeats,
  onToggleSeat,
  bookedSeats = [],
  heldSeats = [],
  maxSeats = 10,
  disabled = false,
  onContinue,
}: SeatPickerProps & {
  visible: boolean;
  onClose: () => void;
  tiers: ReturnType<typeof useTiers>;
  total: number;
}) {
  const insets = useSafeAreaInsets();
  const { width: screenW } = useWindowDimensions();
  const [zoom, setZoom] = useState(0);
  const [filter, setFilter] = useState<string | null>(null); // ticket category id, or all

  const isBooked = useMemo(() => buildSeatLookup(bookedSeats), [bookedSeats]);
  const isHeld = useMemo(() => buildSeatLookup(heldSeats), [heldSeats]);

  const sections = (config?.sections || []).filter((s) => (s.kind || 'ROWS') !== 'STANDING');
  const count = selectedSeats.length;

  // Fit the widest row inside the card, within readable limits
  const widest = Math.max(1, ...sections.filter((s) => s.kind !== 'TABLES').map((s) => s.seatsPerRow || 0));
  const usable = screenW - 32 /* screen margin */ - 32 /* card padding */ - ROW_LABEL_W - 8;
  const baseSeat = Math.max(MIN_SEAT, Math.min(MAX_SEAT, Math.floor(usable / widest) - SEAT_GAP));
  const seat = Math.round(baseSeat * ZOOM_STEPS[zoom]);
  const tableBox = seat * 4.2;
  const tableRadius = seat * 1.5;
  const tableTop = seat * 1.7;

  const subtitle =
    sections.length === 1 ? `${sections[0].name} • Numbered Seating` : `${sections.length} sections • Numbered Seating`;

  const clearAll = () => {
    tapHaptic();
    selectedSeats.forEach((key) => onToggleSeat(key, ''));
  };

  const renderSeat = (section: SeatingSection, rowName: string, seatNum: number, isTable: boolean, extra?: object) => {
    const plain = `${rowName}-${seatNum}`;
    const info = tiers.getTier(section.seatTiers?.[plain] || section.tierName);
    const seatKey = `${section.name}:${plain}`;
    const selected = selectedSeats.includes(seatKey);
    const booked = isBooked(section.name, rowName, seatNum);
    const held = !booked && isHeld(section.name, rowName, seatNum);
    const taken = booked || held;
    const accessible = (section.accessible || []).includes(plain);
    const palette = accessible ? ACCESSIBLE : info?.palette || PALETTES[0];
    // Category filter: other categories fade out and can't be picked
    const filteredOut = !!filter && !selected && info?.tier.id !== filter;
    const inactive = taken || disabled || filteredOut;
    const label = isTable ? String(seatNum) : `${rowName}${seatNum}`;
    const h = Math.round(seat * 0.92);
    const radius = Math.max(6, seat * 0.26);

    return (
      <Pressable
        key={plain}
        disabled={inactive}
        hitSlop={3}
        accessibilityRole="button"
        accessibilityState={{ selected, disabled: inactive }}
        accessibilityLabel={`${section.name} ${formatSeatLabel(plain)}${info ? `, ${info.tier.name}` : ''}${accessible ? ', wheelchair space' : ''}${taken ? ', not available' : ''}`}
        onPress={() => {
          if (inactive || !info) return;
          tapHaptic();
          onToggleSeat(seatKey, info.tier.id);
        }}
        style={({ pressed }) => [
          { width: seat, height: h, opacity: filteredOut ? 0.25 : 1, transform: [{ scale: pressed ? 0.88 : 1 }] },
          extra,
        ]}
      >
        {selected ? (
          <View style={[styles.seatFill, { borderRadius: radius, backgroundColor: SELECTED }]}>
            <Ionicons name="checkmark" size={seat * 0.55} color="#FFFFFF" />
          </View>
        ) : taken ? (
          <View style={[styles.seatFill, { borderRadius: radius, backgroundColor: TAKEN_BG }]}>
            {booked ? (
              <Ionicons name="close" size={seat * 0.5} color={TAKEN_FG} />
            ) : (
              <Text style={[styles.seatLabel, { fontSize: seat * 0.3, color: TAKEN_FG }]}>{label}</Text>
            )}
          </View>
        ) : (
          /* Armchair: back + cushion, with an armrest on each side */
          <>
            <View
              style={[
                styles.seatFill,
                {
                  marginHorizontal: 2,
                  borderRadius: radius,
                  borderWidth: 1.5,
                  borderBottomWidth: Math.max(3, seat * 0.1),
                  borderColor: palette.main,
                  backgroundColor: palette.tint,
                },
              ]}
            >
              {accessible ? (
                <Ionicons name="accessibility" size={seat * 0.48} color={palette.text} />
              ) : (
                <Text style={[styles.seatLabel, { fontSize: Math.max(9, seat * 0.3), color: palette.text }]} numberOfLines={1}>
                  {label}
                </Text>
              )}
            </View>
            <View style={[styles.arm, { left: 0, height: h * 0.5, backgroundColor: palette.main }]} />
            <View style={[styles.arm, { right: 0, height: h * 0.5, backgroundColor: palette.main }]} />
          </>
        )}
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.modal, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.circleBtn} accessibilityLabel="Back">
            <Ionicons name="arrow-back" size={22} color={INK} />
          </TouchableOpacity>
          <View style={styles.headerText}>
            <Text style={styles.headerTitle}>Select Seats</Text>
            <Text style={styles.headerSub} numberOfLines={1}>{subtitle}</Text>
          </View>
          <TouchableOpacity
            onPress={clearAll}
            disabled={!count}
            style={[styles.circleBtn, !count && { opacity: 0.35 }]}
            accessibilityLabel="Clear selected seats"
          >
            <Ionicons name="refresh" size={20} color={INK} />
          </TouchableOpacity>
        </View>

        {/* Category filter */}
        <View style={styles.filterBar}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRowModal}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => { tapHaptic(); setFilter(null); }}
              style={[styles.allChip, filter !== null && styles.allChipOff]}
            >
              <Text style={[styles.allChipText, filter !== null && { color: INK }]}>All</Text>
            </TouchableOpacity>
            {tiers.legend.map((info) => (
              <TierChip
                key={info.tier.id}
                info={info}
                active={filter === info.tier.id}
                onPress={() => { tapHaptic(); setFilter((f) => (f === info.tier.id ? null : info.tier.id)); }}
              />
            ))}
          </ScrollView>
        </View>

        {/* Seat map card: scrolls both ways */}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 20 }} showsVerticalScrollIndicator={false}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16 }}>
            <View style={[styles.mapCard, { minWidth: screenW - 32 }]}>
              <Stage width={Math.min(screenW - 96, 280)} label={config.stageLabel || 'Stage'} />

              {sections.map((section, sIdx) => {
                const isTables = section.kind === 'TABLES';
                const blocked = new Set(section.blocked || []);
                return (
                  <View key={section.id || sIdx} style={styles.section}>
                    {sections.length > 1 && <Text style={styles.sectionName}>{section.name}</Text>}

                    {isTables ? (
                      <View style={[styles.tablesWrap, { maxWidth: Math.max(tableBox * 2 + 14, screenW - 64) }]}>
                        {section.rows.map((tableName) => {
                          const chairs = Array.from({ length: section.seatsPerRow }, (_, i) => i + 1).filter(
                            (n) => !blocked.has(`${tableName}-${n}`)
                          );
                          const cx = tableBox / 2 - seat / 2;
                          const cy = tableBox / 2 - (seat * 0.92) / 2;
                          return (
                            <View key={tableName} style={{ width: tableBox, height: tableBox }}>
                              <View
                                style={[
                                  styles.tableTop,
                                  {
                                    width: tableTop,
                                    height: tableTop,
                                    borderRadius: tableTop / 2,
                                    left: tableBox / 2 - tableTop / 2,
                                    top: tableBox / 2 - tableTop / 2,
                                  },
                                ]}
                              >
                                <Text style={[styles.tableLabel, { fontSize: Math.max(10, seat * 0.32) }]}>{tableName}</Text>
                              </View>
                              {chairs.map((n, i) => {
                                const angle = (2 * Math.PI * i) / chairs.length - Math.PI / 2;
                                return renderSeat(section, tableName, n, true, {
                                  position: 'absolute',
                                  left: cx + Math.cos(angle) * tableRadius,
                                  top: cy + Math.sin(angle) * tableRadius,
                                });
                              })}
                            </View>
                          );
                        })}
                      </View>
                    ) : (
                      <View style={{ gap: SEAT_GAP + 6 }}>
                        {section.rows.map((rowName) => (
                          <View key={rowName} style={styles.row}>
                            <Text style={styles.rowLabel}>{rowName}</Text>
                            <View style={[styles.rowSeats, { gap: SEAT_GAP }]}>
                              {Array.from({ length: section.seatsPerRow }, (_, i) => i + 1).map((n) =>
                                blocked.has(`${rowName}-${n}`) ? (
                                  // Blocked seats (aisles, pillars) leave a gap
                                  <View key={n} style={{ width: seat, height: seat * 0.92 }} />
                                ) : (
                                  renderSeat(section, rowName, n, false)
                                )
                              )}
                            </View>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })}

              {/* Legend */}
              <View style={styles.legend}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendBox, { borderWidth: 1.5, borderColor: PALETTES[0].main, backgroundColor: '#FFF' }]} />
                  <Text style={styles.legendText}>Available</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendBox, { backgroundColor: SELECTED }]}>
                    <Ionicons name="checkmark" size={13} color="#FFF" />
                  </View>
                  <Text style={styles.legendText}>Selected</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendBox, { backgroundColor: TAKEN_BG }]}>
                    <Ionicons name="close" size={13} color={TAKEN_FG} />
                  </View>
                  <Text style={styles.legendText}>Booked</Text>
                </View>
              </View>

              {/* Zoom */}
              <View style={styles.zoomPill}>
                <TouchableOpacity
                  hitSlop={8}
                  disabled={zoom === 0}
                  onPress={() => { tapHaptic(); setZoom((z) => Math.max(0, z - 1)); }}
                  style={[styles.zoomBtn, zoom === 0 && { opacity: 0.3 }]}
                  accessibilityLabel="Zoom out"
                >
                  <Ionicons name="remove" size={18} color={INK} />
                </TouchableOpacity>
                <Ionicons name="expand-outline" size={16} color={MUTED} />
                <Text style={styles.zoomText}>Zoom in/out</Text>
                <TouchableOpacity
                  hitSlop={8}
                  disabled={zoom === ZOOM_STEPS.length - 1}
                  onPress={() => { tapHaptic(); setZoom((z) => Math.min(ZOOM_STEPS.length - 1, z + 1)); }}
                  style={[styles.zoomBtn, zoom === ZOOM_STEPS.length - 1 && { opacity: 0.3 }]}
                  accessibilityLabel="Zoom in"
                >
                  <Ionicons name="add" size={18} color={INK} />
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </ScrollView>

        {/* Floating summary */}
        <View style={{ paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom, 16), paddingTop: 4 }}>
          <View style={styles.summary}>
            <View style={{ flex: 1, marginRight: 12 }}>
              {count ? (
                <>
                  <Text style={styles.summarySeats} numberOfLines={1}>
                    {count} Seat{count > 1 ? 's' : ''} Selected • {selectedSeats.map(formatSeatLabel).join(', ')}
                  </Text>
                  <Text style={styles.summaryTotal}>{money(total, true)}</Text>
                </>
              ) : (
                <>
                  <Text style={styles.summarySeats}>No seats selected</Text>
                  <Text style={styles.summaryHint}>Tap a seat · up to {maxSeats}</Text>
                </>
              )}
            </View>
            <TouchableOpacity
              activeOpacity={0.85}
              disabled={!count}
              onPress={() => {
                tapHaptic();
                onClose();
                onContinue?.();
              }}
              style={[styles.continueBtn, !count && { opacity: 0.35 }]}
            >
              <Text style={styles.continueText}>Continue</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // ---- event page card ----
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 20,
    shadowColor: INK,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 2,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  cardIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: '#FEF3C7', alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 16, fontWeight: '800', color: INK },
  cardSub: { fontSize: 13, color: MUTED, marginTop: 2 },
  cardSelected: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: LINE },
  cardTotal: { marginTop: 8, fontSize: 13, fontWeight: '700', color: INK },
  openButton: {
    marginTop: 14,
    height: 48,
    borderRadius: 14,
    backgroundColor: BRAND,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  openButtonText: { fontSize: 15, fontWeight: '800', color: INK },
  seatChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  seatChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#D1FAE5',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  seatChipText: { fontSize: 12, fontWeight: '800', color: '#047857' },

  // ---- chips ----
  chipsRow: { gap: 8, paddingBottom: 2 },
  chipsRowModal: { gap: 10, paddingHorizontal: 16, paddingVertical: 12, alignItems: 'center' },
  tierChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  tierDot: { width: 9, height: 9, borderRadius: 5 },
  tierChipText: { fontSize: 14, fontWeight: '600', color: INK },
  allChip: { height: 38, paddingHorizontal: 18, borderRadius: 999, backgroundColor: '#1E293B', alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#1E293B' },
  allChipOff: { backgroundColor: '#FFFFFF', borderColor: LINE },
  allChipText: { fontSize: 14, fontWeight: '700', color: '#FFFFFF' },

  // ---- full-screen seat map ----
  modal: { flex: 1, backgroundColor: '#F8FAFC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  circleBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  headerText: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  headerTitle: { fontSize: 19, fontWeight: '800', color: INK },
  headerSub: { fontSize: 13, color: MUTED, marginTop: 3 },
  filterBar: { backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: LINE },

  mapCard: {
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 26,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingTop: 22,
    paddingBottom: 18,
    shadowColor: INK,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.07,
    shadowRadius: 20,
    elevation: 3,
  },
  stageText: { color: '#F8FAFC', fontSize: 15, fontWeight: '800', letterSpacing: 4, marginBottom: 8 },

  section: { alignItems: 'center', marginBottom: 22 },
  sectionName: { fontSize: 12, fontWeight: '800', color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center' },
  rowLabel: { width: ROW_LABEL_W, marginRight: 8, fontSize: 15, fontWeight: '800', color: INK },
  rowSeats: { flexDirection: 'row', alignItems: 'center' },

  seatFill: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  seatLabel: { fontWeight: '600', letterSpacing: -0.3 },
  arm: { position: 'absolute', bottom: '8%', width: 3.5, borderRadius: 2 },

  tablesWrap: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 14 },
  tableTop: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tableLabel: { fontWeight: '800', color: MUTED },

  legend: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 22, marginTop: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  legendBox: { width: 20, height: 20, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  legendText: { fontSize: 14, color: '#334155', fontWeight: '500' },

  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 16,
    paddingHorizontal: 6,
    height: 40,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: LINE,
    backgroundColor: '#FFFFFF',
  },
  zoomBtn: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F1F5F9' },
  zoomText: { fontSize: 13, color: MUTED, fontWeight: '500', marginRight: 2 },

  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 16,
    borderWidth: 1,
    borderColor: LINE,
    shadowColor: INK,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.12,
    shadowRadius: 24,
    elevation: 8,
  },
  summarySeats: { fontSize: 14, color: MUTED, fontWeight: '500' },
  summaryTotal: { fontSize: 22, fontWeight: '800', color: INK, marginTop: 2 },
  summaryHint: { fontSize: 13, color: '#94A3B8', marginTop: 3 },
  continueBtn: { height: 52, paddingHorizontal: 26, borderRadius: 14, backgroundColor: '#0B1220', alignItems: 'center', justifyContent: 'center' },
  continueText: { fontSize: 17, fontWeight: '700', color: '#FFFFFF' },
});
