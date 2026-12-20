// Platform-agnostic pure civil-date timeline layout engine, track palette, ruler tick builders,
// and concise chip/hover formatters (Phase B3).
// Port of PTService ProjectTimelinePalette.swift, ProjectTimelineLayout.swift,
// ProjectTimelineLayoutImpl.swift, and ProjectTimelineRulerFormatterImpl.swift.

import { addMonths, civilFromEpochDays, epochDays, formatDate, parseDate } from "./dates.ts";

export interface TimelineLayoutMilestone {
  id: string;
  office: string;
  categoryKey: string;
  title: string;
  date: string;
  windowStartDate?: string;
  windowEndDate?: string;
  yearNumber?: number;
  isAmbiguous: boolean;
}

export interface TimelineRGB {
  r: number;
  g: number;
  b: number;
}

export function timelineRGBToCSS(rgb: TimelineRGB, alpha = 1): string {
  const R = Math.round(rgb.r * 255);
  const G = Math.round(rgb.g * 255);
  const B = Math.round(rgb.b * 255);
  return alpha >= 1 ? `rgb(${R} ${G} ${B})` : `rgb(${R} ${G} ${B} / ${alpha})`;
}

export interface TimelineTrackSpec {
  id: string;
  title: string;
  symbolName: string;
  rgb: TimelineRGB;
  categories: readonly string[];
}

export interface TimelineRulerTick {
  id: string;
  x: number;
  label: string;
  isMajor: boolean;
}

export type TimelineDropLineEndpoint = "point" | "star" | "spanStart" | "spanEnd";

export interface TimelineDropLine {
  id: string;
  itemID: string;
  x: number;
  startY: number;
  endY: number;
  rgb: TimelineRGB;
  endpoint: TimelineDropLineEndpoint;
}

export interface TimelinePlacedItem<Item extends TimelineLayoutMilestone = TimelineLayoutMilestone> {
  id: string;
  milestone: Item;
  shortTitle: string;
  symbolName: string;
  x: number;
  endX?: number;
  spanWidth?: number;
  barLabel?: string;
  labelInsideBar: boolean;
  lane: number;
  centerY: number;
}

export interface TimelineUserDateGuidePlacement<
  Item extends TimelineLayoutMilestone = TimelineLayoutMilestone,
> {
  id: string;
  milestone: Item;
  shortTitle: string;
  x: number;
  lane: number;
  centerY: number;
  estimatedWidth: number;
}

export interface TimelineTrackLayout<Item extends TimelineLayoutMilestone = TimelineLayoutMilestone> {
  id: string;
  track: TimelineTrackSpec;
  items: TimelinePlacedItem<Item>[];
  topY: number;
  height: number;
}

export interface TimelineLayoutSnapshot<Item extends TimelineLayoutMilestone = TimelineLayoutMilestone> {
  tracks: TimelineTrackLayout<Item>[];
  userDateGuides: TimelineUserDateGuidePlacement<Item>[];
  dropLines: TimelineDropLine[];
  datelineY: number;
  userDatesStripTopY: number;
  userDatesStripHeight: number;
  calendarTicks: TimelineRulerTick[];
  elapsedTicks: TimelineRulerTick[];
  startDay: number;
  exactStartDay: number;
  panOffsetDays: number;
  totalTimelineDays: number;
  axisStartX: number;
  axisSpan: number;
  originDay: number;
  anchorX: number;
  todayX: number;
  plotWidth: number;
  totalHeight: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Palette & Constants

export const TimelinePalette = {
  legendNeutral: { r: 0.42, g: 0.46, b: 0.52 },
  userDateStar: { r: 0.28, g: 0.25, b: 0.74 },
  planningNotes: { r: 0.82, g: 0.22, b: 0.56 },
  gracePeriod: { r: 0.82, g: 0.18, b: 0.22 },
  priorityPCT: { r: 0.58, g: 0.26, b: 0.78 },
  prosecution: { r: 0.11, g: 0.47, b: 0.85 },
  grantValidation: { r: 0.05, g: 0.57, b: 0.59 },
  postGrantRemedies: { r: 0.84, g: 0.45, b: 0.08 },
  renewals: { r: 0.13, g: 0.60, b: 0.34 },
  allTracks: [
    {
      id: "customNotes",
      title: "Planning Notes",
      symbolName: "bookmark.fill",
      rgb: { r: 0.82, g: 0.22, b: 0.56 },
      categories: ["customNote"],
    },
    {
      id: "grace",
      title: "Disclosure & Grace Period",
      symbolName: "hourglass",
      rgb: { r: 0.82, g: 0.18, b: 0.22 },
      categories: ["gracePeriod"],
    },
    {
      id: "priority",
      title: "Priority & PCT",
      symbolName: "globe",
      rgb: { r: 0.58, g: 0.26, b: 0.78 },
      categories: ["priority", "pctNationalPhase"],
    },
    {
      id: "prosecution",
      title: "Exam & Follow-On",
      symbolName: "doc.text.magnifyingglass",
      rgb: { r: 0.11, g: 0.47, b: 0.85 },
      categories: ["prosecution", "divisionalCutoff"],
    },
    {
      id: "grant",
      title: "Grant & EPO Fork",
      symbolName: "checkmark.seal.fill",
      rgb: { r: 0.05, g: 0.57, b: 0.59 },
      categories: ["grantValidation", "unitaryPatent"],
    },
    {
      id: "remedies",
      title: "Post-Grant Remedies",
      symbolName: "hammer.fill",
      rgb: { r: 0.84, g: 0.45, b: 0.08 },
      categories: ["postGrantChallenge", "postGrantRemedy"],
    },
    {
      id: "renewals",
      title: "Renewals",
      symbolName: "arrow.clockwise",
      rgb: { r: 0.13, g: 0.60, b: 0.34 },
      categories: ["renewal", "termExpiry"],
    },
  ] as readonly TimelineTrackSpec[],
  rgb(categoryKey: string): TimelineRGB {
    if (categoryKey === "userDate") return TimelinePalette.userDateStar;
    if (categoryKey === "customNote") return TimelinePalette.planningNotes;
    return TimelinePalette.allTracks.find((t) => t.categories.includes(categoryKey))?.rgb ?? TimelinePalette.prosecution;
  },
} as const;

export const TIMELINE_CONSTANTS = {
  calendarRowHeight: 26,
  rulerDividerHeight: 1,
  elapsedRowHeight: 24,
  rulerHeight: 51,
  userDateLaneHeight: 24,
  userDateItemHeight: 20,
  defaultStarCenterOffset: 8,
  minPlotBodyHeight: 176,
  laneHeight: 30,
  trackItemHeight: 22,
  viewportReferenceWidth: 780,
  axisLeadingInset: 28,
  minVisibleMonths: 6,
  maxVisibleMonths: 240,
  maxPanOffsetDays: 365 * 30,
} as const;

const SHORT_MONTHS = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseEpoch(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const p = parseDate(iso);
  if (!p) return undefined;
  return epochDays(p[0], p[1], p[2]);
}

function addMonthsEpoch(day: number, months: number): number {
  const [y, m, d] = civilFromEpochDays(day);
  const iso = formatDate(y, m, d);
  const shifted = addMonths(iso, months);
  const p = shifted ? parseDate(shifted) : undefined;
  return p ? epochDays(p[0], p[1], p[2]) : day;
}

export function isoFromEpochDays(day: number): string {
  const [y, m, d] = civilFromEpochDays(day);
  return formatDate(y, m, d);
}

// ---------------------------------------------------------------------------------------------------------------
// Viewport & Coordinate Math

export function clampVisibleMonths(months: number): number {
  if (!Number.isFinite(months)) return 30;
  return Math.max(TIMELINE_CONSTANTS.minVisibleMonths, Math.min(TIMELINE_CONSTANTS.maxVisibleMonths, months));
}

export function zoomedVisibleMonths(baseMonths: number, magnification: number): number {
  if (!Number.isFinite(magnification) || magnification <= 0.01) return clampVisibleMonths(baseMonths);
  return clampVisibleMonths(baseMonths / magnification);
}

export function pannedOffsetDays(
  baseOffsetDays: number,
  dragTranslationX: number,
  axisSpan: number,
  totalTimelineDays: number,
): number {
  if (axisSpan <= 0 || totalTimelineDays <= 0) return baseOffsetDays;
  const pixelsPerDay = axisSpan / totalTimelineDays;
  if (pixelsPerDay <= 0) return baseOffsetDays;
  const raw = baseOffsetDays - dragTranslationX / pixelsPerDay;
  return Math.max(-TIMELINE_CONSTANTS.maxPanOffsetDays, Math.min(TIMELINE_CONSTANTS.maxPanOffsetDays, raw));
}

export function dayForX<Item extends TimelineLayoutMilestone>(
  x: number,
  layout: TimelineLayoutSnapshot<Item>,
): number {
  if (layout.axisSpan <= 0) return layout.startDay;
  const ratio = (x - layout.axisStartX) / layout.axisSpan;
  return Math.round(layout.exactStartDay + ratio * layout.totalTimelineDays);
}

export function xForDayInLayout<Item extends TimelineLayoutMilestone>(
  day: number,
  layout: TimelineLayoutSnapshot<Item>,
): number {
  const ratio = (day - layout.exactStartDay) / layout.totalTimelineDays;
  return layout.axisStartX + ratio * layout.axisSpan;
}

export function estimatedPinLabelWidth(title: string, isAmbiguous: boolean): number {
  return Math.max(54, Math.ceil(title.length * 6.8 + 18 + (isAmbiguous ? 14 : 0)));
}

export function estimatedStarLabelWidth(title: string): number {
  return Math.max(58, Math.ceil(title.length * 6.6 + 24));
}

// ---------------------------------------------------------------------------------------------------------------
// Ruler & Chip Formatters

function formatElapsedTick(months: number): string {
  if (months === 0) return "0m";
  const sign = months > 0 ? "+" : "-";
  const absM = Math.abs(months);
  if (absM < 36) return `${sign}${absM}m`;
  if (absM % 12 === 0) return `${sign}${absM / 12}y`;
  return `${sign}${Math.floor(absM / 12)}y${absM % 12}m`;
}

export function buildCalendarTicks(
  startDay: number,
  endDay: number,
  xForDay: (day: number) => number,
  monthsVisible: number,
  axisSpan: number,
): TimelineRulerTick[] {
  if (startDay > endDay) return [];
  const startYear = civilFromEpochDays(startDay)[0];
  const endYear = civilFromEpochDays(endDay)[0];
  const yearSpan = Math.max(1, endYear - startYear);
  const pixelsPerYear = axisSpan / yearSpan;
  const ticks: TimelineRulerTick[] = [];
  let lastLabeledX = -Number.MAX_VALUE;

  const appendTick = (id: string, x: number, rawLabel: string, isMajor: boolean, minGap = 34) => {
    const label = rawLabel.length > 0 && x - lastLabeledX >= minGap ? rawLabel : "";
    if (label.length > 0) lastLabeledX = x;
    ticks.push({ id, x, label, isMajor });
  };

  if (monthsVisible <= 18) {
    for (let y = startYear; y <= endYear; y++) {
      const shortYr = String(Math.abs(y) % 100).padStart(2, "0");
      for (let m = 1; m <= 12; m++) {
        const md = epochDays(y, m, 1);
        if (md < startDay || md > endDay) continue;
        const lbl = m === 1 ? `Jan '${shortYr}` : SHORT_MONTHS[m];
        appendTick(`m-${y}-${m}`, xForDay(md), lbl, m === 1, 36);
      }
    }
  } else if (monthsVisible <= 48) {
    for (let y = startYear; y <= endYear; y++) {
      for (let m = 1; m <= 12; m++) {
        const md = epochDays(y, m, 1);
        if (md < startDay || md > endDay) continue;
        const rawLabel = m === 1 ? String(y) : m === 4 || m === 7 || m === 10 ? SHORT_MONTHS[m] : "";
        appendTick(`q-${y}-${m}`, xForDay(md), rawLabel, m === 1, 32);
      }
    }
  } else if (monthsVisible <= 120) {
    for (let y = startYear; y <= endYear; y++) {
      const jan1 = epochDays(y, 1, 1);
      if (jan1 >= startDay && jan1 <= endDay) appendTick(`y-${y}`, xForDay(jan1), String(y), true, 34);
      const jul1 = epochDays(y, 7, 1);
      if (jul1 >= startDay && jul1 <= endDay) appendTick(`h-${y}`, xForDay(jul1), "Jul", false, 30);
    }
  } else {
    const stepYears = pixelsPerYear < 38 ? 2 : 1;
    for (let y = startYear; y <= endYear; y += stepYears) {
      const jan1 = epochDays(y, 1, 1);
      if (jan1 >= startDay && jan1 <= endDay) appendTick(`y-${y}`, xForDay(jan1), String(y), true, 34);
    }
  }
  return ticks;
}

export function buildElapsedTicks(
  anchorDay: number,
  startDay: number,
  endDay: number,
  xForDay: (day: number) => number,
  monthsVisible: number,
): TimelineRulerTick[] {
  if (startDay > endDay) return [];
  const stepMonths = monthsVisible <= 18 ? 3 : monthsVisible <= 48 ? 6 : monthsVisible <= 120 ? 12 : 24;
  const maxMonths = 600;
  const zeroX = xForDay(anchorDay);
  const negativeTicks: TimelineRulerTick[] = [];
  let lastNegX = anchorDay <= endDay ? zeroX : Number.MAX_VALUE;
  for (let negM = -stepMonths; negM >= -maxMonths; negM -= stepMonths) {
    const day = addMonthsEpoch(anchorDay, negM);
    if (day < startDay) break;
    if (day <= endDay) {
      const x = xForDay(day);
      if (lastNegX - x >= 44) {
        negativeTicks.push({
          id: `el-${negM}`,
          x,
          label: formatElapsedTick(negM),
          isMajor: Math.abs(negM) % 12 === 0,
        });
        lastNegX = x;
      }
    }
  }
  const positiveTicks: TimelineRulerTick[] = [];
  let lastPosX = anchorDay >= startDay ? zeroX : -Number.MAX_VALUE;
  for (let posM = stepMonths; posM <= maxMonths; posM += stepMonths) {
    const day = addMonthsEpoch(anchorDay, posM);
    if (day > endDay) break;
    if (day >= startDay) {
      const x = xForDay(day);
      if (x - lastPosX >= 44) {
        positiveTicks.push({
          id: `el-${posM}`,
          x,
          label: formatElapsedTick(posM),
          isMajor: posM % 12 === 0,
        });
        lastPosX = x;
      }
    }
  }
  const ticks: TimelineRulerTick[] = [...negativeTicks.reverse()];
  if (anchorDay >= startDay && anchorDay <= endDay) {
    ticks.push({ id: "el-0", x: zeroX, label: "0m", isMajor: true });
  }
  ticks.push(...positiveTicks);
  return ticks;
}

export function userDateFlagTitle(id: string, office: string, title: string): string {
  switch (id) {
    case "user.date.disclosure":
      return title.includes("Planned") ? "Launch" : "Disclosure";
    case "user.date.priority":
      return "Priority";
    case "user.date.filing":
      return title.includes("Direct") ? "Direct Filing" : "Filing";
    case "user.date.pctFiling":
      return "PCT Filing";
    case "user.date.publication":
      return "Early Pub.";
    case "user.date.grant":
      return "Grant";
    default:
      if (id.startsWith("user.date.office.")) return `${office} Filing`;
      return title.length <= 18 ? title : `${title.slice(0, 17)}\u2026`;
  }
}

function extractMonths(text: string): number | undefined {
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.endsWith("m") && tok.length > 1 && /^[0-9]+m$/.test(tok)) {
      return Number(tok.slice(0, -1));
    }
    if (/^[0-9]+$/.test(tok) && i + 1 < tokens.length && tokens[i + 1].startsWith("month")) {
      return Number(tok);
    }
  }
  return undefined;
}

export function shortChipTitle(m: TimelineLayoutMilestone): string {
  const id = m.id.toLowerCase();
  const lower = m.title.toLowerCase();
  if (m.categoryKey === "userDate") return userDateFlagTitle(m.id, m.office, m.title);
  if (m.categoryKey === "customNote") return m.title.length <= 24 ? m.title : `${m.title.slice(0, 23)}\u2026`;
  if (id === "paris.priority.12m") return "Paris 12m";
  if (id === "publication.18m" || id === "publication.earliest") return "Earliest Pub.";
  if (id === "filing.before.publication") return "Pre-Pub Cutoff";
  if (id === "ca.grace.lookback") return "CA 12m Lookback";
  if (id === "grace.planned.worldwide") return "Pre-Disclosure";
  if (id.endsWith(".term.expiry20y")) return `${m.office} 20y Expiry`;

  switch (m.categoryKey) {
    case "gracePeriod": {
      if (id.includes("postpublication")) return `${m.office} Post-Pub 12m`;
      const months = extractMonths(m.title);
      return months !== undefined ? `${m.office} Grace Period (${months}m)` : `${m.office} No Grace Period`;
    }
    case "pctNationalPhase": {
      const months = extractMonths(m.title) ?? extractMonths(m.id);
      return months !== undefined ? `${m.office} PCT ${months}m` : `${m.office} PCT NPE`;
    }
    case "prosecution":
      return id.includes("examrequest") || lower.includes("examination")
        ? `${m.office} Exam Req.`
        : `${m.office} Filing`;
    case "divisionalCutoff":
      return m.office === "US" ? "US Cont./Div." : `${m.office} Div. Cutoff`;
    case "unitaryPatent":
      return "UP 1m Req.";
    case "grantValidation":
      return `${m.office} 3m Valid.`;
    case "postGrantChallenge":
    case "postGrantRemedy": {
      if (id.includes("reissue.broadening")) return "US 24m Reissue";
      if (id.includes("reexamination.pgr")) return "US 9m PGR";
      if (id.includes("ca.reissue")) return "CA 48m Reissue";
      const months = extractMonths(m.title);
      const tag = months !== undefined ? `${months}m ` : "";
      if (lower.includes("opposition")) return `${m.office} ${tag}Opp.`;
      if (lower.includes("reissue")) return `${m.office} ${tag}Reissue`;
      if (lower.includes("pgr") || lower.includes("post-grant review")) return `${m.office} ${tag}PGR`;
      if (lower.includes("reinstatement") || lower.includes("restoration") || lower.includes("re-establishment")) {
        return `${m.office} ${tag}Reinstate`;
      }
      return `${m.office} ${tag}Remedy`;
    }
    case "renewal": {
      if (lower.includes("3.5")) return `${m.office} Y3.5 Fee`;
      if (lower.includes("7.5")) return `${m.office} Y7.5 Fee`;
      if (lower.includes("11.5")) return `${m.office} Y11.5 Fee`;
      if (m.yearNumber !== undefined) return `${m.office} Y${m.yearNumber} Renewal`;
      return `${m.office} Renewal`;
    }
    default:
      return m.title.length <= 22 ? m.title : `${m.title.slice(0, 21)}\u2026`;
  }
}

export function windowDurationDays(startDay: number, endDay: number, short = false): string {
  const deltaDays = Math.max(1, endDay - startDay);
  if (deltaDays < 21) return short ? `${deltaDays}d` : deltaDays === 1 ? "1 day" : `${deltaDays} days`;
  const months = Math.max(1, Math.round(deltaDays / 30.4375));
  if (short) return `${months}m`;
  return months === 1 ? "1 month" : `${months} months`;
}

export function spanBarTitle(m: TimelineLayoutMilestone, startDay: number, endDay: number): string {
  const dur = windowDurationDays(startDay, endDay, true);
  const id = m.id.toLowerCase();
  let base: string;
  if (m.categoryKey === "customNote") {
    base = shortChipTitle(m);
  } else if (id === "ca.grace.lookback") {
    base = "CA Grace Period";
  } else if (id === "paris.priority.12m") {
    base = "Paris Priority";
  } else if (m.categoryKey === "unitaryPatent") {
    base = "UP Request";
  } else if (m.categoryKey === "grantValidation") {
    base = `${m.office} Validation`;
  } else if (m.categoryKey === "gracePeriod") {
    base = id.includes("postpublication") ? `${m.office} Post-Pub Grace Period` : `${m.office} Grace Period`;
  } else {
    const short = shortChipTitle(m);
    if (short.includes(dur)) return short;
    base = short;
  }
  return `${base} (${dur})`;
}

// ---------------------------------------------------------------------------------------------------------------
// Main Layout Builder

export interface BuildTimelineLayoutParams<Item extends TimelineLayoutMilestone> {
  milestones: Item[];
  userDateMilestones: Item[];
  asOf: string;
  projectOriginDate?: string;
  anchorDateOverride?: string;
  monthsVisible: number;
  panOffsetDays?: number;
  starCenterOffset?: number;
}

export function buildTimelineLayout<Item extends TimelineLayoutMilestone>(
  params: BuildTimelineLayoutParams<Item>,
): TimelineLayoutSnapshot<Item> {
  const clampedMonths = clampVisibleMonths(params.monthsVisible);
  const rawPan = params.panOffsetDays ?? 0;
  const clampedPan = Math.max(
    -TIMELINE_CONSTANTS.maxPanOffsetDays,
    Math.min(TIMELINE_CONSTANTS.maxPanOffsetDays, Number.isFinite(rawPan) ? rawPan : 0),
  );
  const starCenterOffset = params.starCenterOffset ?? TIMELINE_CONSTANTS.defaultStarCenterOffset;
  const todayDay = parseEpoch(params.asOf) ?? epochDays(2026, 1, 1);

  const trackMilestones = params.milestones.filter((m) => m.categoryKey !== "userDate");
  const parsedDays = new Map<string, number>();
  const parsedWindowStart = new Map<string, number>();
  const parsedWindowEnd = new Map<string, number>();

  let minMilestoneDay = Number.MAX_SAFE_INTEGER;
  let maxDay = todayDay;
  for (const m of [...trackMilestones, ...params.userDateMilestones]) {
    const d = parseEpoch(m.date) ?? todayDay;
    parsedDays.set(m.id, d);
    if (d < minMilestoneDay) minMilestoneDay = d;
    if (d > maxDay) maxDay = d;
    const ws = parseEpoch(m.windowStartDate);
    const we = parseEpoch(m.windowEndDate);
    if (ws !== undefined && we !== undefined && ws < we) {
      parsedWindowStart.set(m.id, ws);
      parsedWindowEnd.set(m.id, we);
      if (ws < minMilestoneDay) minMilestoneDay = ws;
      if (we > maxDay) maxDay = we;
    }
  }

  const configuredOrigin = parseEpoch(params.projectOriginDate);
  const fallbackMinDay = minMilestoneDay === Number.MAX_SAFE_INTEGER ? todayDay : minMilestoneDay;
  const autoOriginDay = Math.min(configuredOrigin ?? fallbackMinDay, fallbackMinDay);
  const anchorDay = parseEpoch(params.anchorDateOverride) ?? autoOriginDay;
  const minPlotDay = Math.min(Math.min(autoOriginDay, anchorDay), Math.min(fallbackMinDay, todayDay));
  const maxPlotDay = Math.max(maxDay, anchorDay);
  const baseStartDay = minPlotDay - 30;
  const baseEndDay = Math.max(maxPlotDay + 90, baseStartDay + 365);
  const totalTimelineDays = Math.max(60, baseEndDay - baseStartDay);
  const exactStartDay = baseStartDay + clampedPan;
  const startDay = Math.round(exactStartDay);
  const endDay = startDay + Math.round(totalTimelineDays);

  const rawPlotWidth = (totalTimelineDays / (clampedMonths * 30.4375)) * TIMELINE_CONSTANTS.viewportReferenceWidth;
  const baseWidth = Math.min(18_000, Math.max(760, rawPlotWidth));
  const axisSpan = Math.max(1, baseWidth - 110);

  const xForDay = (day: number): number =>
    TIMELINE_CONSTANTS.axisLeadingInset + ((day - exactStartDay) / totalTimelineDays) * axisSpan;

  let maxRightEdge = baseWidth;
  const datelineY = TIMELINE_CONSTANTS.rulerHeight + 1;
  const userGuides: TimelineUserDateGuidePlacement<Item>[] = [];
  const userLaneRightEdge: number[] = [];
  const dropLines: TimelineDropLine[] = [];

  const sortedUserDates = [...params.userDateMilestones].sort((a, b) => {
    const dl = parsedDays.get(a.id) ?? todayDay;
    const dr = parsedDays.get(b.id) ?? todayDay;
    if (dl !== dr) return dl - dr;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const um of sortedUserDates) {
    const day = parsedDays.get(um.id) ?? todayDay;
    const x = xForDay(day);
    const shortLabel = userDateFlagTitle(um.id, um.office, um.title);
    const estWidth = estimatedStarLabelWidth(shortLabel);
    const leftEdge = x - starCenterOffset;
    let lane = userLaneRightEdge.length;
    for (let idx = 0; idx < userLaneRightEdge.length; idx++) {
      if (leftEdge >= userLaneRightEdge[idx] + 8) {
        lane = idx;
        break;
      }
    }
    const rightEdge = leftEdge + estWidth;
    if (lane === userLaneRightEdge.length) userLaneRightEdge.push(rightEdge);
    else userLaneRightEdge[lane] = rightEdge;
    if (clampedPan === 0 && rightEdge + 24 > maxRightEdge) maxRightEdge = rightEdge + 24;
    const centerY =
      4 + lane * TIMELINE_CONSTANTS.userDateLaneHeight + TIMELINE_CONSTANTS.userDateItemHeight * 0.5;
    userGuides.push({ id: um.id, milestone: um, shortTitle: shortLabel, x, lane, centerY, estimatedWidth: estWidth });
    dropLines.push({
      id: `drop.star.${um.id}`,
      itemID: um.id,
      x,
      startY: 0,
      endY: centerY,
      rgb: TimelinePalette.userDateStar,
      endpoint: "star",
    });
  }

  const userDatesStripHeight =
    userGuides.length === 0 ? 0 : Math.max(1, userLaneRightEdge.length) * TIMELINE_CONSTANTS.userDateLaneHeight + 8;
  let currentY = datelineY + (userDatesStripHeight > 0 ? userDatesStripHeight + 1 : 0);
  const trackLayouts: TimelineTrackLayout<Item>[] = [];

  for (const track of TimelinePalette.allTracks) {
    const items = trackMilestones
      .filter((m) => track.categories.includes(m.categoryKey))
      .sort((a, b) => {
        const dl = parsedWindowStart.get(a.id) ?? parsedDays.get(a.id) ?? todayDay;
        const dr = parsedWindowStart.get(b.id) ?? parsedDays.get(b.id) ?? todayDay;
        if (dl !== dr) return dl - dr;
        if (a.office !== b.office) return a.office < b.office ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    if (items.length === 0) continue;

    const laneRightEdge: number[] = [];
    const placed: TimelinePlacedItem<Item>[] = [];
    for (const m of items) {
      const shortLabel = shortChipTitle(m);
      const ws = parsedWindowStart.get(m.id);
      const we = parsedWindowEnd.get(m.id);
      let startX: number;
      let endX: number | undefined;
      let spanWidth: number | undefined;
      let barLabel: string | undefined;
      let labelInsideBar = false;
      let leftExtent: number;
      let rightExtent: number;

      if (ws !== undefined && we !== undefined && ws < we) {
        const sx = xForDay(ws);
        const ex = xForDay(we);
        const rawSpan = Math.max(14, ex - sx);
        const computedEndX = sx + rawSpan;
        const label = spanBarTitle(m, ws, we);
        const labelWidth = estimatedPinLabelWidth(label, m.isAmbiguous);
        const fitsInside = rawSpan >= labelWidth + 30;
        startX = sx;
        endX = computedEndX;
        spanWidth = rawSpan;
        barLabel = label;
        labelInsideBar = fitsInside;
        leftExtent = sx;
        rightExtent = fitsInside ? computedEndX : computedEndX + 8 + labelWidth;
      } else {
        const day = parsedDays.get(m.id) ?? todayDay;
        const x = xForDay(day);
        startX = x;
        leftExtent = x - 7;
        rightExtent = x + 10 + estimatedPinLabelWidth(shortLabel, m.isAmbiguous);
      }

      let lane = laneRightEdge.length;
      for (let idx = 0; idx < laneRightEdge.length; idx++) {
        if (leftExtent >= laneRightEdge[idx] + 10) {
          lane = idx;
          break;
        }
      }
      if (lane === laneRightEdge.length) laneRightEdge.push(rightExtent);
      else laneRightEdge[lane] = rightExtent;
      if (clampedPan === 0 && rightExtent + 28 > maxRightEdge) maxRightEdge = rightExtent + 28;

      const centerY =
        currentY - datelineY + 5 + lane * TIMELINE_CONSTANTS.laneHeight + TIMELINE_CONSTANTS.trackItemHeight * 0.5;
      placed.push({
        id: m.id,
        milestone: m,
        shortTitle: shortLabel,
        symbolName: track.symbolName,
        x: startX,
        endX,
        spanWidth,
        barLabel,
        labelInsideBar,
        lane,
        centerY,
      });

      if (endX !== undefined) {
        dropLines.push({
          id: `drop.start.${m.id}`,
          itemID: m.id,
          x: startX,
          startY: 0,
          endY: centerY,
          rgb: track.rgb,
          endpoint: "spanStart",
        });
        dropLines.push({
          id: `drop.end.${m.id}`,
          itemID: m.id,
          x: endX,
          startY: 0,
          endY: centerY,
          rgb: track.rgb,
          endpoint: "spanEnd",
        });
      } else {
        dropLines.push({
          id: `drop.point.${m.id}`,
          itemID: m.id,
          x: startX,
          startY: 0,
          endY: centerY,
          rgb: track.rgb,
          endpoint: "point",
        });
      }
    }

    const h = Math.max(40, Math.max(1, laneRightEdge.length) * TIMELINE_CONSTANTS.laneHeight + 12);
    trackLayouts.push({ id: track.id, track, items: placed, topY: currentY, height: h });
    currentY += h + 1;
  }

  const hasContent = trackLayouts.length > 0 || userGuides.length > 0;
  const totalHeight = hasContent
    ? Math.max(currentY, datelineY + TIMELINE_CONSTANTS.minPlotBodyHeight)
    : currentY;

  return {
    tracks: trackLayouts,
    userDateGuides: userGuides,
    dropLines,
    datelineY,
    userDatesStripTopY: datelineY,
    userDatesStripHeight,
    calendarTicks: buildCalendarTicks(startDay, endDay, xForDay, clampedMonths, axisSpan),
    elapsedTicks: buildElapsedTicks(anchorDay, startDay, endDay, xForDay, clampedMonths),
    startDay,
    exactStartDay,
    panOffsetDays: clampedPan,
    totalTimelineDays,
    axisStartX: TIMELINE_CONSTANTS.axisLeadingInset,
    axisSpan,
    originDay: anchorDay,
    anchorX: xForDay(anchorDay),
    todayX: xForDay(todayDay),
    plotWidth: maxRightEdge,
    totalHeight,
  };
}

export const TimelineLayoutEngine = {
  ...TIMELINE_CONSTANTS,
  allTracks: TimelinePalette.allTracks,
  clampVisibleMonths,
  zoomedVisibleMonths,
  pannedOffsetDays,
  dayForX,
  xForDay: xForDayInLayout,
  build: buildTimelineLayout,
} as const;
