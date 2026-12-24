// Phase B3 interactive SVG/pointer-scrubbable Project Timeline canvas.
// Features: smooth background drag-to-pan & wheel/button zoom, draggable user-date star pill handles
// & custom markers (in-place 60fps updates without destroying SVG), dashed ghost baseline,
// live drag date tooltip, inline axis legal-cliff badges, contextual note indicators, and
// What-If Delta Banner (Cost Delta Pill, deadline shift count, Legal Cliff alerts with citations,
// Undo/Redo, Revert, Apply, 1-click relative-date Re-link).
// Role-neutral vocabulary only; zero floats in monetary output.

import {
  ANNOTATION_STATUS_LABELS,
  TIMELINE_CONSTANTS,
  TimelineLayoutEngine,
  TimelinePalette,
  TimelineScrubSession,
  buildTimelineLayout,
  dayForX,
  dateSpecLinkSummary,
  formatFeeMoney,
  fromTimelineMilestoneID,
  isoFromEpochDays,
  pannedOffsetDays,
  shortEventLabel,
  timelineMilestoneID,
  timelineRGBToCSS,
  xForDayInLayout,
  type DateSpec,
  type LegalCliffCrossing,
  type ProjectDateKey,
  type TimelineDragSnap,
  type TimelineLayoutMilestone,
  type TimelineLayoutSnapshot,
  type TimelineRGB,
  type TimelineScrubDetachment,
  type WhatIfDiff,
} from "../engine/index.ts";
import { addDays as addDaysEngine, addMonths as addMonthsEngine, daysBetween, epochDays, parseDate } from "../engine/dates.ts";
import {
  anchorForDeadlineItem,
  renderNoteBadge,
  summarizeAnnotationsForAnchor,
} from "./annotations.ts";
import { officeLabel, officeName, type Ctx } from "./ctx.ts";
import { isDate, prettyDate, relativeLabel } from "./dates.ts";
import type { Item } from "./deadlines.ts";
import { renderExtensionLadderStepper } from "./eventsPopover.ts";
import { esc, escUi, link, seg } from "./html.ts";
import { filingDate, grantDate, pctActive, priorityDate, type State } from "./state.ts";
import { renderQuickTipIfActive } from "./tips.ts";

export const TIMELINE_SPANS: [string, number][] = [
  ["6 mo", 6],
  ["1 yr", 12],
  ["2.5 yr", 30],
  ["5 yr", 60],
  ["10 yr", 120],
  ["20 yr", 240],
];

const SNAPS: [TimelineDragSnap, string][] = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
];

export interface FrozenDragLayout {
  layout: TimelineLayoutSnapshot<TimelineLayoutMilestone>;
  minEpochDay: number;
  maxEpochDay: number;
  originDay: number;
  plotWidth: number;
  scaleX: number;
  startClientX: number;
  startScrollLeft: number;
  startHandleX: number;
}

/**
 * Maps current pointer `clientX` and container `scrollLeft` strictly against the
 * `FrozenDragLayout` captured on `pointerdown`, preserving the grab offset within the pill
 * so dragging `+100px` moves the handle `+100px` and dragging `-60px` moves `-60px` (earlier).
 */
export function computeDraggedSvgX(
  frozen: Pick<FrozenDragLayout, "startHandleX" | "startClientX" | "startScrollLeft" | "scaleX">,
  clientX: number,
  currentScrollLeft: number,
): { targetSvgX: number; deltaSvgX: number } {
  const deltaClient = clientX - frozen.startClientX;
  const deltaScroll = currentScrollLeft - frozen.startScrollLeft;
  const deltaSvgX = (deltaClient + deltaScroll) * frozen.scaleX;
  return {
    targetSvgX: frozen.startHandleX + deltaSvgX,
    deltaSvgX,
  };
}

/** Pure 1:1 frozen-layout date mapping used during pointer scrub and edge auto-scroll. */
export function computeDraggedISOFromFrozenLayout(
  frozen: FrozenDragLayout,
  clientX: number,
  currentScrollLeft: number,
): string {
  const { targetSvgX } = computeDraggedSvgX(frozen, clientX, currentScrollLeft);
  const epDay = dayForX(targetSvgX, frozen.layout);
  return isoFromEpochDays(epDay);
}

export interface TimelineWhatIfState {
  session: TimelineScrubSession;
  diff?: WhatIfDiff;
  cliffs: LegalCliffCrossing[];
  anomalies: string[];
  lastDetachment?: TimelineScrubDetachment;
  draggingKey?: ProjectDateKey;
  draggingDay?: string;
  draggingMarkerId?: string;
  draggingMarkerDay?: string;
  /** Frozen horizontal axis layout captured on `pointerdown` and released on `pointerup`. */
  frozenLayout?: TimelineLayoutSnapshot<TimelineLayoutMilestone>;
  /** Explanatory fallback shown inside the Cost Delta pill when candidate dates are inverted. */
  costUnavailableReason?: string;
  markerDrafts: Record<string, string>;
  markerUndoStack: Record<string, string>[];
  markerRedoStack: Record<string, string>[];
  markerGestureStarted?: boolean;
  undoOrder: ("session" | "marker")[];
  redoOrder: ("session" | "marker")[];
}

/** Builds baseline `DateSpec` records from current browser `State` (respecting existing `state.dateSpecs` if present). */
export function buildDateSpecsFromState(s: State, asOf: string): Partial<Record<ProjectDateKey, DateSpec>> {
  const existing = (s as State & { dateSpecs?: Partial<Record<ProjectDateKey, DateSpec>> }).dateSpecs;
  const specs: Partial<Record<ProjectDateKey, DateSpec>> = {};
  const mkFixed = (day: string | undefined, enabled: boolean): DateSpec => ({
    enabled,
    mode: "Fixed",
    fixedDay: day && isDate(day) ? day : asOf,
    anchor: "filing",
    offsetValue: 0,
    offsetUnit: "mo",
  });

  specs.disclosure = existing?.disclosure
    ? { ...existing.disclosure, enabled: s.disclosure.on, fixedDay: s.disclosure.value || existing.disclosure.fixedDay }
    : mkFixed(s.disclosure.value, s.disclosure.on);
  specs.priority = existing?.priority
    ? { ...existing.priority, enabled: s.priority.on || (s.base === "direct" && s.syncPriority), fixedDay: priorityDate(s) ?? existing.priority.fixedDay }
    : mkFixed(priorityDate(s), Boolean(priorityDate(s)));
  specs.filing = existing?.filing
    ? { ...existing.filing, enabled: s.directFiling.on, fixedDay: s.directFiling.value || existing.filing.fixedDay }
    : mkFixed(filingDate(s), s.base === "direct" && s.directFiling.on);
  specs.pctFiling = existing?.pctFiling
    ? { ...existing.pctFiling, enabled: pctActive(s) && s.pctFiling.on, fixedDay: s.pctFiling.value || existing.pctFiling.fixedDay }
    : mkFixed(s.pctFiling.value, pctActive(s) && s.pctFiling.on);

  const expectedAnchor: ProjectDateKey = pctActive(s) && s.base === "pct" ? "pctFiling" : "filing";
  const baseFilingVal = expectedAnchor === "pctFiling" ? s.pctFiling.value : s.directFiling.value;
  if (existing?.grant) {
    const g = { ...existing.grant, enabled: s.grant.on, fixedDay: s.grant.value || existing.grant.fixedDay };
    if (g.mode === "Linked") {
      // Adapt anchor when switching Direct <-> PCT if linked to filing/pctFiling.
      if (expectedAnchor === "pctFiling" && g.anchor === "filing") g.anchor = "pctFiling";
      else if (expectedAnchor === "filing" && g.anchor === "pctFiling") g.anchor = "filing";
      // If a caller mutated s.grant.value away from the linked target without updating dateSpecs, treat as Fixed.
      if (
        g.anchor === expectedAnchor &&
        g.offsetUnit === "yr" &&
        baseFilingVal &&
        isDate(baseFilingVal) &&
        s.grant.value &&
        isDate(s.grant.value)
      ) {
        const expectedLinkedDay = addMonthsEngine(baseFilingVal, g.offsetValue * 12);
        if (expectedLinkedDay && expectedLinkedDay !== s.grant.value && existing.grant.fixedDay !== s.grant.value) {
          g.mode = "Fixed";
        }
      }
    }
    specs.grant = g;
  } else if (
    s.grant.on &&
    baseFilingVal &&
    isDate(baseFilingVal) &&
    s.grant.value &&
    s.grant.value === addMonthsEngine(baseFilingVal, 36)
  ) {
    specs.grant = {
      enabled: true,
      mode: "Linked",
      fixedDay: s.grant.value,
      anchor: expectedAnchor,
      offsetValue: 3,
      offsetUnit: "yr",
    };
  } else {
    specs.grant = mkFixed(grantDate(s), s.grant.on);
  }
  return specs;
}

export function createWhatIfState(s: State, asOf: string, snap: TimelineDragSnap = "day"): TimelineWhatIfState {
  const baseline = buildDateSpecsFromState(s, asOf);
  const session = new TimelineScrubSession(
    baseline,
    snap,
    s.base === "direct" && s.syncPriority,
    pctActive(s),
  );
  return {
    session,
    cliffs: [],
    anomalies: [],
    markerDrafts: {},
    markerUndoStack: [],
    markerRedoStack: [],
    undoOrder: [],
    redoOrder: [],
  };
}

function officeText(office: string): string {
  return office === "USER" ? "You" : office === "NOTE" ? "Marker" : officeLabel(office);
}

function toLayoutMilestone(i: Item): TimelineLayoutMilestone {
  let id = i.id;
  if (i.category === "userDate") {
    if (i.id === "user:filing") id = timelineMilestoneID("filing");
    else if (i.id === "user:pct") id = timelineMilestoneID("pctFiling");
    else if (i.id === "user:priority") id = timelineMilestoneID("priority");
    else if (i.id === "user:grant") id = timelineMilestoneID("grant");
    else if (i.id === "user:disclosure") id = timelineMilestoneID("disclosure");
  }
  return {
    id,
    office: i.office,
    categoryKey: i.category,
    title: i.title,
    date: i.date,
    windowStartDate: i.windowStart ?? (i.end ? i.date : undefined),
    windowEndDate: i.end,
    yearNumber: i.m?.yearNumber,
    isAmbiguous: Boolean(i.ambiguous),
  };
}

/** Formats clear human-readable Cost Delta wording (`Saves CAD …` / `+CAD …` / `No cost change`). */
export function formatCostDeltaLabel(whatIf: TimelineWhatIfState): { text: string; cls: string } | undefined {
  const diff = whatIf.diff;
  if (diff && diff.grandTotalDeltaMinor !== undefined) {
    const d = diff.grandTotalDeltaMinor;
    if (d < 0) {
      return {
        text: `Saves ${formatFeeMoney(Math.abs(d), diff.targetCurrency, diff.targetMinorUnitsPerMajor)}`,
        cls: "good",
      };
    }
    if (d > 0) {
      return {
        text: `+${formatFeeMoney(d, diff.targetCurrency, diff.targetMinorUnitsPerMajor)}`,
        cls: "warn",
      };
    }
    return { text: "No cost change", cls: "" };
  }
  if (diff) {
    const partialSum = Object.values(diff.officeDeltasMinor).reduce((acc, v) => acc + v, 0);
    if (partialSum < 0) {
      return {
        text: `Saves ${formatFeeMoney(Math.abs(partialSum), diff.targetCurrency, diff.targetMinorUnitsPerMajor)} (FX needed)`,
        cls: "good",
      };
    }
    if (partialSum > 0) {
      return {
        text: `+${formatFeeMoney(partialSum, diff.targetCurrency, diff.targetMinorUnitsPerMajor)} (FX needed)`,
        cls: "warn",
      };
    }
    return { text: "No cost change (FX needed)", cls: "" };
  }
  if (whatIf.costUnavailableReason) {
    return { text: whatIf.costUnavailableReason, cls: "warn" };
  }
  return undefined;
}

const DATE_KEY_TITLES: Record<ProjectDateKey, string> = {
  filing: "Filing date",
  pctFiling: "PCT filing date",
  priority: "Priority date",
  grant: "Grant date",
  disclosure: "Disclosure date",
};

/** Darkens a track RGB color just enough to guarantee WCAG AA (>= 5.0:1) contrast with white text on span bars. */
function accessibleBarFill(rgb: TimelineRGB): string {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const MAX_LUM = 0.155; // >= 5.1:1 contrast against #ffffff
  if (lum(rgb.r, rgb.g, rgb.b) <= MAX_LUM) return timelineRGBToCSS(rgb);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    if (lum(rgb.r * mid, rgb.g * mid, rgb.b * mid) > MAX_LUM) hi = mid;
    else lo = mid;
  }
  return timelineRGBToCSS({ r: rgb.r * lo, g: rgb.g * lo, b: rgb.b * lo });
}

export function renderWhatIfBanner(whatIf: TimelineWhatIfState | undefined): string {
  if (!whatIf) return "";
  const active =
    whatIf.session.isWhatIfActive ||
    whatIf.session.canRedo ||
    Object.keys(whatIf.markerDrafts).length > 0;
  if (!active && whatIf.cliffs.length === 0 && whatIf.anomalies.length === 0) return "";

  const diff = whatIf.diff;
  const costInfo = formatCostDeltaLabel(whatIf);
  const costPill = costInfo
    ? `<span class="pf-pill pf-whatif-cost ${costInfo.cls}" data-testid="whatif-cost-delta">Cost Delta: ${esc(costInfo.text)}</span>`
    : "";
  const shiftCount = diff?.deadlineChanges.length ?? 0;
  const shiftPill =
    shiftCount > 0
      ? `<span class="pf-pill" data-testid="whatif-shift-count">${shiftCount} deadline${shiftCount === 1 ? "" : "s"} shifted</span>`
      : "";

  const det = whatIf.lastDetachment;
  const relinkSpec = det?.suggestedRelinkSpec ?? det?.previousSpec;
  const relinkBtn =
    det && relinkSpec
      ? `<button type="button" class="pf-btn" data-act="whatif-relink" data-v="${esc(det.key)}">Re-link ${esc(DATE_KEY_TITLES[det.key] ?? det.key)} (${esc(dateSpecLinkSummary(relinkSpec))})</button>`
      : "";

  const cliffList =
    whatIf.cliffs.length > 0
      ? `<div class="pf-whatif-cliffs">
          <div class="pf-strong pf-small">Legal Cliff Alerts (${whatIf.cliffs.length})</div>
          <ul class="pf-small">${whatIf.cliffs
            .map(
              (c) =>
                `<li class="pf-cliff-${esc(c.severity)}"><strong>[${esc(c.severity.toUpperCase())}] ${esc(c.office)} (${esc(c.cliffDate)}):</strong> ${escUi(c.summary)} <span class="pf-muted">[${c.sourceURL ? link(c.sourceURL, c.citation) : esc(c.citation)}]</span></li>`,
            )
            .join("")}</ul>
        </div>`
      : "";

  const anomalyBlock =
    whatIf.anomalies.length > 0
      ? `<div class="pf-warn pf-small"><strong>Date order notice:</strong> ${whatIf.anomalies.map(escUi).join(" · ")}</div>`
      : "";

  const canUndo = whatIf.session.canUndo || whatIf.markerUndoStack.length > 0;
  const canRedo = whatIf.session.canRedo || whatIf.markerRedoStack.length > 0;
  return `<section class="pf-callout info pf-whatif-banner" data-testid="whatif-banner" data-demo="whatif-bar">
    <div class="pf-row pf-between pf-wrap pf-gap">
      <span class="pf-row pf-wrap"><strong>What-If Preview Active</strong> ${costPill} ${shiftPill}</span>
      <span class="pf-row pf-wrap">
        ${relinkBtn}
        <button type="button" class="pf-btn" data-act="whatif-undo"${canUndo ? "" : " disabled"}>Undo</button>
        <button type="button" class="pf-btn" data-act="whatif-redo"${canRedo ? "" : " disabled"}>Redo</button>
        <button type="button" class="pf-btn" data-act="whatif-revert" data-demo="timeline-revert">Revert</button>
        <button type="button" class="pf-btn on" data-act="whatif-apply">Apply What-If</button>
      </span>
    </div>
    ${anomalyBlock}
    ${cliffList}
  </section>`;
}

const MIN_EPOCH_DAY = epochDays(1900, 1, 1);
const MAX_EPOCH_DAY = epochDays(2199, 12, 31);

function sliderEpochBoundsAttr(iso: string): string {
  const p = parseDate(iso);
  const val = p ? Math.max(MIN_EPOCH_DAY, Math.min(MAX_EPOCH_DAY, epochDays(p[0], p[1], p[2]))) : MIN_EPOCH_DAY;
  return `aria-valuemin="${MIN_EPOCH_DAY}" aria-valuemax="${MAX_EPOCH_DAY}" aria-valuenow="${val}" aria-valuetext="${esc(iso)}"`;
}

export function buildTimelineA11yControlsHtml(
  ctx: Ctx,
  whatIf?: TimelineWhatIfState,
): string {
  const { s } = ctx;
  const baseSpecs = buildDateSpecsFromState(s, ctx.asOf);
  const curSpecs = whatIf?.session.currentSpecs ?? baseSpecs;
  const baseDates = whatIf?.session.resolveBaselineDates();
  const candDates = whatIf?.session.resolveCurrentDates();
  const snapMode: TimelineDragSnap = whatIf?.session.snap ?? "day";
  const stepLabel = snapMode === "month" ? "1m" : snapMode === "week" ? "7d" : "1d";
  const keysOrder: ProjectDateKey[] = ["priority", "filing", "pctFiling", "grant", "disclosure"];
  const dateRows = keysOrder
    .map((key) => {
      const spec = curSpecs[key];
      if (!spec?.enabled) return "";
      const activeDay = candDates?.[key] ?? spec.fixedDay ?? "";
      if (!activeDay || !isDate(activeDay)) return "";
      const baseDay = baseDates?.[key] ?? baseSpecs[key]?.fixedDay ?? activeDay;
      const diffD = baseDay !== activeDay ? daysBetween(baseDay, activeDay) : 0;
      const deltaBadge =
        diffD && diffD !== 0
          ? ` <span class="pf-pill warn">${diffD > 0 ? `+${diffD}d` : `${diffD}d`} What-If</span>`
          : "";
      const title = DATE_KEY_TITLES[key] ?? key;
      const itemId = timelineMilestoneID(key);
      const specInfo =
        spec.mode === "Linked" ? `Linked (${dateSpecLinkSummary(spec)})` : "Fixed date";
      return `<div class="pf-tl-a11y-row" data-testid="timeline-a11y-row-${esc(key)}">
        <div class="pf-tl-a11y-meta">
          <strong>${esc(title)}</strong>${deltaBadge}
          <span class="pf-muted pf-small">${esc(specInfo)}</span>
        </div>
        <div class="pf-row pf-wrap pf-tl-a11y-actions">
          <input type="date" class="pf-input pf-tl-a11y-date" min="1900-01-01" max="2199-12-31" data-act="tl-a11y-date" data-k="${esc(key)}" value="${esc(activeDay)}" aria-label="${esc(title)} timeline date"/>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-step" data-k="${esc(key)}" data-v="-1" aria-label="Move ${esc(title)} earlier by ${esc(stepLabel)}">-${esc(stepLabel)}</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-step" data-k="${esc(key)}" data-v="1" aria-label="Move ${esc(title)} later by ${esc(stepLabel)}">+${esc(stepLabel)}</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-pin" data-v="${esc(itemId)}" aria-label="Inspect ${esc(title)}">Inspect</button>
          ${diffD && diffD !== 0 ? `<button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-reset" data-k="${esc(key)}" aria-label="Revert ${esc(title)} to ${esc(baseDay)}">Revert</button>` : ""}
        </div>
      </div>`;
    })
    .filter(Boolean);

  const markerRows = s.notes
    .map((m) => {
      const activeDay = whatIf?.markerDrafts[m.id] ?? m.start;
      const diffD = activeDay !== m.start ? daysBetween(m.start, activeDay) : 0;
      const deltaBadge =
        diffD && diffD !== 0
          ? ` <span class="pf-pill warn">${diffD > 0 ? `+${diffD}d` : `${diffD}d`} What-If</span>`
          : "";
      return `<div class="pf-tl-a11y-row" data-testid="timeline-a11y-marker-${esc(m.id)}">
        <div class="pf-tl-a11y-meta">
          <strong>${esc(m.title)}</strong>${deltaBadge}
          <span class="pf-muted pf-small">Custom marker</span>
        </div>
        <div class="pf-row pf-wrap pf-tl-a11y-actions">
          <input type="date" class="pf-input pf-tl-a11y-date" min="1900-01-01" max="2199-12-31" data-act="tl-a11y-marker-date" data-v="${esc(m.id)}" value="${esc(activeDay)}" aria-label="${esc(m.title)} marker date"/>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-step" data-marker-id="${esc(m.id)}" data-v="-1" aria-label="Move ${esc(m.title)} earlier by ${esc(stepLabel)}">-${esc(stepLabel)}</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-step" data-marker-id="${esc(m.id)}" data-v="1" aria-label="Move ${esc(m.title)} later by ${esc(stepLabel)}">+${esc(stepLabel)}</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="tl-pin" data-v="${esc(m.id)}" aria-label="Inspect ${esc(m.title)}">Inspect</button>
          ${diffD && diffD !== 0 ? `<button type="button" class="pf-btn pf-btn-xs" data-act="tl-a11y-reset" data-marker-id="${esc(m.id)}" aria-label="Revert ${esc(m.title)} to ${esc(m.start)}">Revert</button>` : ""}
        </div>
      </div>`;
    });

  const allRows = [...dateRows, ...markerRows];
  if (allRows.length === 0) return "";
  return `<details class="pf-nested pf-tl-a11y-details" data-section="tlA11yControls"${s.open.tlA11yControls === false ? "" : " open"}>
    <summary class="pf-small pf-strong">Keyboard &amp; Screen-Reader Date Controls (${allRows.length})</summary>
    <div class="pf-tl-a11y-list" data-testid="timeline-a11y-controls" role="region" aria-label="Keyboard timeline date and marker controls">
      ${allRows.join("")}
    </div>
  </details>`;
}

export interface TimelineRenderParts {
  width: number;
  height: number;
  svgInner: string;
  bannerHtml: string;
  inspectorHtml: string;
  effectiveCount: number;
  layout: TimelineLayoutSnapshot<TimelineLayoutMilestone>;
}

/**
 * Computes the SVG inner markup, dimensions, banner HTML, inspector HTML, and layout snapshot.
 * Used both for initial render and for 60fps in-place DOM patching during pointer drags so the
 * `<svg>` node and pointer capture are never destroyed mid-gesture.
 */
export function buildTimelineRenderParts(
  ctx: Ctx,
  items: Item[],
  whatIf?: TimelineWhatIfState,
): TimelineRenderParts {
  const { s } = ctx;
  const months = Number(s.open.tlSpan ?? 0) || 60;
  const panOffsetDays = ctx.timelinePanOffsetDays ?? 0;

  const candDates = whatIf?.session.isWhatIfActive ? whatIf.session.resolveCurrentDates() : undefined;
  const baseDates = whatIf?.session.isWhatIfActive ? whatIf.session.resolveBaselineDates() : undefined;

  const shiftedByMilestone = new Map<string, string>();
  if (whatIf?.diff) {
    for (const ch of whatIf.diff.deadlineChanges) {
      if (ch.candidateDate) shiftedByMilestone.set(ch.milestoneID, ch.candidateDate);
    }
  }

  const effectiveItems = items.map((item) => {
    if (item.category === "customNote" && whatIf?.markerDrafts[item.id]) {
      const nextStart = whatIf.markerDrafts[item.id];
      let nextEnd = item.end;
      if (item.end) {
        const deltaD = daysBetween(item.date, nextStart);
        if (deltaD !== undefined) {
          nextEnd = addDaysEngine(item.end, deltaD) ?? item.end;
        }
      }
      return { ...item, date: nextStart, windowStart: nextEnd ? nextStart : undefined, end: nextEnd };
    }
    if (item.category === "userDate" && candDates) {
      const m = toLayoutMilestone(item);
      const key = fromTimelineMilestoneID(m.id);
      if (key && candDates[key]) return { ...item, date: candDates[key]! };
    }
    // Keep grace-period bars synchronized live during What-If preview (both disclosure cutoffs and lookback windows).
    if (item.category === "gracePeriod" && candDates) {
      if (item.id.startsWith("grace.disclosure.") && candDates.disclosure && baseDates?.disclosure) {
        const deltaD = daysBetween(baseDates.disclosure, candDates.disclosure);
        if (deltaD !== undefined && deltaD !== 0) {
          const nextDate = addDaysEngine(item.date, deltaD) ?? item.date;
          const nextEnd = item.end ? (addDaysEngine(item.end, deltaD) ?? item.end) : undefined;
          return {
            ...item,
            date: nextDate,
            windowStart: candDates.disclosure <= nextDate ? candDates.disclosure : undefined,
            end: nextEnd,
          };
        }
      }
      const shifted = shiftedByMilestone.get(item.id);
      if (shifted && shifted !== item.date) {
        const deltaD = daysBetween(item.date, shifted);
        const nextWs = item.windowStart && deltaD !== undefined ? (addDaysEngine(item.windowStart, deltaD) ?? item.windowStart) : item.windowStart;
        const nextEnd = item.end && deltaD !== undefined ? (addDaysEngine(item.end, deltaD) ?? item.end) : item.end;
        return { ...item, date: shifted, windowStart: nextWs, end: nextEnd };
      }
    }
    const shifted = shiftedByMilestone.get(item.id);
    if (shifted && shifted !== item.date) {
      const deltaD = daysBetween(item.date, shifted);
      const nextWs = item.windowStart && deltaD !== undefined ? (addDaysEngine(item.windowStart, deltaD) ?? item.windowStart) : item.windowStart;
      const nextEnd = item.end && deltaD !== undefined ? (addDaysEngine(item.end, deltaD) ?? item.end) : item.end;
      return { ...item, date: shifted, windowStart: nextWs, end: nextEnd };
    }
    return item;
  });

  const itemById = new Map<string, Item>();
  for (const item of effectiveItems) {
    itemById.set(item.id, item);
    itemById.set(toLayoutMilestone(item).id, item);
  }

  // Part B: Collapse paired (initial, max) extension-ladder milestones onto ONE single timeline lane
  // spanning [triggerEventDate -> initialDate -> maxDate] so the base and extension wall share one bar.
  const ladderBuckets = new Map<string, { initial?: Item; max?: Item }>();
  for (const item of effectiveItems) {
    const grp = item.m?.ladderGroup;
    const tier = item.m?.ladderTier;
    if (!grp || !tier) continue;
    const key = `${item.office}|${grp}`;
    const bucket = ladderBuckets.get(key) ?? {};
    if (tier === "initial") bucket.initial = item;
    else if (tier === "max") bucket.max = item;
    ladderBuckets.set(key, bucket);
  }
  const pairedMaxByInitialId = new Map<string, { maxItem: Item; triggerDate?: string; triggerEventKey?: string }>();
  const suppressedMaxIds = new Set<string>();
  for (const pair of ladderBuckets.values()) {
    if (pair.initial && pair.max) {
      const evKey = pair.initial.m?.triggerEventKey ?? pair.max.m?.triggerEventKey;
      const evDate = evKey ? s.eventDates?.[evKey] : undefined;
      pairedMaxByInitialId.set(pair.initial.id, {
        maxItem: pair.max,
        triggerDate: evDate && isDate(evDate) ? evDate : undefined,
        triggerEventKey: evKey,
      });
      suppressedMaxIds.add(pair.max.id);
    }
  }

  const lm = effectiveItems
    .filter((it) => !suppressedMaxIds.has(it.id))
    .map((it) => {
      const m = toLayoutMilestone(it);
      const pair = pairedMaxByInitialId.get(it.id);
      if (pair) {
        const start = pair.triggerDate && pair.triggerDate <= it.date ? pair.triggerDate : it.date;
        return {
          ...m,
          windowStartDate: start,
          windowEndDate: pair.maxItem.date,
        };
      }
      return m;
    });
  const userMilestones = lm.filter((m) => m.categoryKey === "userDate");
  const trackMilestones = lm.filter((m) => m.categoryKey !== "userDate");
  const anchor = effectiveItems[0].date;

  const computedLayout = buildTimelineLayout({
    milestones: trackMilestones,
    userDateMilestones: userMilestones,
    asOf: ctx.asOf,
    projectOriginDate: anchor,
    monthsVisible: months,
    panOffsetDays,
  });

  // During an active pointer drag, lock the horizontal axis domain to `whatIf.frozenLayout`
  // so moving a user-date handle NEVER shifts the axis/scale underneath the cursor mid-drag.
  const frozen = whatIf?.frozenLayout;
  const axisLayout = frozen ?? computedLayout;
  const projectEpoch = (iso: string): number | undefined => {
    const p = parseDate(iso);
    return p ? xForDayInLayout(epochDays(p[0], p[1], p[2]), axisLayout) : undefined;
  };

  const projectedGuides = computedLayout.userDateGuides.map((guide) => {
    const key = fromTimelineMilestoneID(guide.id);
    const isDragging = key !== undefined && whatIf?.draggingKey === key;
    const activeDay = isDragging && whatIf?.draggingDay ? whatIf.draggingDay : guide.milestone.date;
    const x = frozen ? (projectEpoch(activeDay) ?? guide.x) : guide.x;
    return { ...guide, x, activeDay, key, isDragging };
  });

  const projectedTracks = computedLayout.tracks.map((tl) => ({
    ...tl,
    items: tl.items.map((item) => {
      if (!frozen) return item;
      const startIso = item.milestone.windowStartDate ?? item.milestone.date;
      const sx = projectEpoch(startIso) ?? item.x;
      if (item.spanWidth !== undefined && item.milestone.windowEndDate) {
        const ex = projectEpoch(item.milestone.windowEndDate);
        if (ex !== undefined) {
          const spanW = Math.max(14, ex - sx);
          return { ...item, x: sx, endX: sx + spanW, spanWidth: spanW };
        }
      }
      return { ...item, x: sx };
    }),
  }));

  const dlY = axisLayout.datelineY;

  // Anti-overlap #1: Pack user-date grab pills using their FULL rendered width (title + date + grip + note dot)
  // so adjacent or crossed user dates vertically stagger cleanly without overlapping.
  const USER_PILL_ROW_H = 28;
  const userLaneRightEdges: number[] = [];
  const placedGuides = [...projectedGuides]
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((g) => {
      const pillText = `${g.shortTitle} · ${g.activeDay}`;
      const pillWidth = Math.max(118, Math.ceil(pillText.length * 6.6 + 34));
      const anchorStr = g.key ? `date:${g.key}` : "general:publication";
      const noteInfo = summarizeAnnotationsForAnchor(s.annotations, anchorStr);
      const extraNoteW = noteInfo.total > 0 ? 24 : 0;
      const pillX = g.x - 10;
      const leftEdge = pillX - 4;
      const rightEdge = pillX + pillWidth + extraNoteW + 8;
      let lane = userLaneRightEdges.length;
      for (let idx = 0; idx < userLaneRightEdges.length; idx++) {
        if (leftEdge >= userLaneRightEdges[idx] + 10) {
          lane = idx;
          break;
        }
      }
      if (lane === userLaneRightEdges.length) userLaneRightEdges.push(rightEdge);
      else userLaneRightEdges[lane] = rightEdge;
      const y = dlY + 6 + lane * USER_PILL_ROW_H + 12;
      return { ...g, pillText, pillWidth, pillX, anchorStr, noteInfo, pillLane: lane, y, rightEdge };
    });

  const userStripHeight =
    placedGuides.length === 0 ? 0 : Math.max(1, userLaneRightEdges.length) * USER_PILL_ROW_H + 12;

  // Compute full SVG width: always at least container width (fixes 20yr narrow/shrinking SVG)
  // and during drag locked to `frozen.plotWidth` so viewBox never jumps.
  const viewportMinW = Math.max(0, Math.ceil(ctx.timelineViewportWidth ?? 0));
  const maxGuideRight = frozen
    ? 0
    : placedGuides.reduce((m, g) => Math.max(m, Math.ceil(g.rightEdge + 20)), 0);
  const W = Math.max(Math.ceil(axisLayout.plotWidth), viewportMinW, maxGuideRight);

  // Anti-overlap #2: Dedicated Legal Cliff badge ribbon placed cleanly BELOW the user-date strip
  // and horizontally offset clear of the `Today` vertical line/label and adjacent cliff badges.
  const todayVisible = axisLayout.todayX >= 0 && axisLayout.todayX <= W;
  const cliffBandTopY = dlY + (userStripHeight > 0 ? userStripHeight + 1 : 0);
  const CLIFF_ROW_H = 22;
  const cliffLaneRightEdges: number[] = [];
  const placedCliffs: {
    cliff: LegalCliffCrossing;
    cx: number;
    pillX: number;
    pillW: number;
    pillY: number;
    fill: string;
  }[] = [];

  if (whatIf && whatIf.cliffs.length > 0) {
    for (const c of whatIf.cliffs) {
      const p = parseDate(c.cliffDate);
      if (!p) continue;
      const cx = xForDayInLayout(epochDays(p[0], p[1], p[2]), axisLayout);
      if (cx < 0 || cx > W) continue;
      const pillW = Math.max(52, Math.ceil((c.office.length + 2) * 7 + 16));
      let pillX = Math.max(4, Math.min(W - pillW - 4, cx - pillW / 2));
      // Offset cliff pill clear of `Today` line so `CA !` never collides with `Today`.
      if (todayVisible && pillX - 6 < axisLayout.todayX && pillX + pillW + 6 > axisLayout.todayX) {
        const rightCandidate = axisLayout.todayX + 8;
        const leftCandidate = axisLayout.todayX - pillW - 8;
        if (cx >= axisLayout.todayX && rightCandidate + pillW <= W - 4) {
          pillX = rightCandidate;
        } else if (leftCandidate >= 4) {
          pillX = leftCandidate;
        } else if (rightCandidate + pillW <= W - 4) {
          pillX = rightCandidate;
        }
      }
      let lane = cliffLaneRightEdges.length;
      for (let idx = 0; idx < cliffLaneRightEdges.length; idx++) {
        if (pillX >= cliffLaneRightEdges[idx] + 8) {
          lane = idx;
          break;
        }
      }
      if (lane === cliffLaneRightEdges.length) cliffLaneRightEdges.push(pillX + pillW);
      else cliffLaneRightEdges[lane] = pillX + pillW;
      const pillY = cliffBandTopY + 3 + lane * CLIFF_ROW_H;
      const fill =
        c.severity === "critical"
          ? "var(--intent-cliff-bg-hover)"
          : c.severity === "warning"
            ? "var(--intent-surcharge-border)"
            : "var(--intent-ext-8)";
      placedCliffs.push({ cliff: c, cx, pillX, pillW, pillY, fill });
    }
  }
  const cliffBandHeight =
    placedCliffs.length === 0 ? 0 : Math.max(1, cliffLaneRightEdges.length) * CLIFF_ROW_H + 6;

  // Anti-overlap #4: Reserve a dedicated top header band inside every track lane so track titles
  // (e.g. "Disclosure & Grace Period") NEVER overlap first-lane bars/chips at any zoom level.
  const TRACK_HEADER_H = 16;
  let currentTrackY = cliffBandTopY + (cliffBandHeight > 0 ? cliffBandHeight + 1 : 0);
  const renderedTracks = projectedTracks.map((tl) => {
    const topY = currentTrackY;
    const maxLane = tl.items.reduce((m, it) => Math.max(m, it.lane), 0);
    const height = TRACK_HEADER_H + Math.max(30, (maxLane + 1) * TIMELINE_CONSTANTS.laneHeight + 10);
    const itemsWithY = tl.items.map((it) => ({
      ...it,
      renderY: topY + TRACK_HEADER_H + 5 + it.lane * TIMELINE_CONSTANTS.laneHeight + TIMELINE_CONSTANTS.trackItemHeight * 0.5,
    }));
    currentTrackY = topY + height + 1;
    return { ...tl, topY, height, itemsWithY };
  });

  const H = Math.ceil(Math.max(currentTrackY, dlY + TIMELINE_CONSTANTS.minPlotBodyHeight) + 20);
  const svgParts: string[] = [];

  // 0. Interactive background hit rect for smooth pan dragging anywhere on canvas
  svgParts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="transparent" class="pf-tl-pan-bg"/>`);

  // 1. Ruler background & calendar/elapsed ticks
  svgParts.push(`<rect x="0" y="0" width="${W}" height="${dlY}" class="pf-tl-ruler-bg"/>`);
  svgParts.push(
    `<line x1="0" y1="${TimelineLayoutEngine.calendarRowHeight}" x2="${W}" y2="${TimelineLayoutEngine.calendarRowHeight}" class="pf-tl-grid-major"/>`,
  );
  svgParts.push(`<line x1="0" y1="${dlY}" x2="${W}" y2="${dlY}" class="pf-tl-grid-major"/>`);

  for (const t of axisLayout.calendarTicks) {
    svgParts.push(
      `<line x1="${t.x.toFixed(1)}" y1="${t.isMajor ? 4 : 14}" x2="${t.x.toFixed(1)}" y2="${H}" class="${t.isMajor ? "pf-tl-grid-major" : "pf-tl-grid-minor"}"/>`,
    );
    if (t.label) {
      svgParts.push(
        `<text x="${(t.x + 3).toFixed(1)}" y="18" class="pf-tl-tick-text${t.isMajor ? " major" : ""}">${esc(t.label)}</text>`,
      );
    }
  }

  // Anti-overlap #3: Compute `Today` label bounding range and suppress colliding elapsed ruler tick labels (`+12m`, etc.)
  const todayLabelX = todayVisible ? Math.min(W - 44, Math.max(4, axisLayout.todayX + 4)) : -999;
  const todayAvoidMin = todayLabelX - 8;
  const todayAvoidMax = todayLabelX + 44;

  for (const t of axisLayout.elapsedTicks) {
    svgParts.push(
      `<line x1="${t.x.toFixed(1)}" y1="${TimelineLayoutEngine.calendarRowHeight + 2}" x2="${t.x.toFixed(1)}" y2="${dlY}" class="pf-tl-grid-minor"/>`,
    );
    if (t.label) {
      const labelStart = t.x + 3;
      const labelEnd = labelStart + Math.max(22, t.label.length * 6.8);
      const collidesToday = todayVisible && labelEnd >= todayAvoidMin && labelStart <= todayAvoidMax;
      if (!collidesToday) {
        svgParts.push(
          `<text x="${labelStart.toFixed(1)}" y="${TimelineLayoutEngine.calendarRowHeight + 17}" class="pf-tl-tick-elapsed">${esc(t.label)}</text>`,
        );
      }
    }
  }

  // 1b. Dedicated User Dates strip tint so draggable date handles stand out immediately
  if (userStripHeight > 0) {
    svgParts.push(
      `<rect x="0" y="${dlY.toFixed(1)}" width="${W}" height="${userStripHeight.toFixed(1)}" class="pf-tl-user-strip"/>`,
    );
    svgParts.push(
      `<line x1="0" y1="${(dlY + userStripHeight).toFixed(1)}" x2="${W}" y2="${(dlY + userStripHeight).toFixed(1)}" class="pf-tl-track-sep"/>`,
    );
  }

  // 2. Today line & crisp non-overlapping Today badge
  if (todayVisible) {
    svgParts.push(
      `<line x1="${axisLayout.todayX.toFixed(1)}" y1="0" x2="${axisLayout.todayX.toFixed(1)}" y2="${H}" class="pf-tl-today-line"/>`,
    );
    svgParts.push(
      `<rect x="${(todayLabelX - 3).toFixed(1)}" y="${(dlY - 15).toFixed(1)}" width="38" height="13" rx="3" class="pf-tl-today-bg"/>`,
    );
    svgParts.push(
      `<text x="${todayLabelX.toFixed(1)}" y="${(dlY - 5).toFixed(1)}" class="pf-tl-today-label">Today</text>`,
    );
  }

  const pinnedItem = s.open.tlPinned ? itemById.get(String(s.open.tlPinned)) : undefined;
  // WCAG AA causal focus dimming: when an event-driven milestone is pinned, dim unrelated items to 0.62 (never below 0.62).
  const focusedEventKey = pinnedItem?.m?.triggerEventKey;

  // 3. Track lanes & milestones (drawn BEFORE user-date handles & tooltips so handles always stay on top)
  for (const tl of renderedTracks) {
    const color = timelineRGBToCSS(tl.track.rgb);
    const bgColor = timelineRGBToCSS(tl.track.rgb, 0.05);
    svgParts.push(
      `<rect x="0" y="${tl.topY.toFixed(1)}" width="${W}" height="${tl.height.toFixed(1)}" fill="${bgColor}" class="pf-tl-track-bg"/>`,
    );
    svgParts.push(
      `<line x1="0" y1="${tl.topY.toFixed(1)}" x2="${W}" y2="${tl.topY.toFixed(1)}" class="pf-tl-track-sep"/>`,
    );
    svgParts.push(
      `<text x="6" y="${(tl.topY + 13).toFixed(1)}" class="pf-tl-track-title" style="--track-c:${color}">${esc(tl.track.title)}</text>`,
    );

    for (const item of tl.itemsWithY) {
      const y = item.renderY;
      const isCustom = item.milestone.categoryKey === "customNote";
      const isDraggingMarker = isCustom && whatIf?.draggingMarkerId === item.id;
      const pinned = s.open.tlPinned === item.id;
      const dragAttr = isCustom ? ` data-drag-marker="${esc(item.id)}" data-current-day="${esc(item.milestone.date)}"` : "";
      const a11yAttr = isCustom
        ? ` tabindex="0" role="slider" aria-label="${escUi(item.milestone.title)} marker (${esc(item.milestone.date)}). Use Left or Right arrow keys to move, Enter to inspect." ${sliderEpochBoundsAttr(item.milestone.date)}`
        : ` tabindex="0" role="button" aria-label="${escUi(`${item.milestone.date} · ${officeText(item.milestone.office)} · ${item.milestone.title}`)}"`;
      const origItem = items.find((x) => x.id === item.id);
      const itemAnchor = anchorForDeadlineItem({
        id: item.id,
        office: item.milestone.office,
        category: item.milestone.categoryKey,
      });
      const noteInfo = summarizeAnnotationsForAnchor(s.annotations, itemAnchor);
      const itemEvKey = origItem?.m?.triggerEventKey;
      const causalDim = Boolean(focusedEventKey && itemEvKey !== focusedEventKey);
      const dimAttr = causalDim ? ` opacity="0.62"` : "";

      // Ghost baseline for dragged custom marker
      if (isCustom && origItem && whatIf?.markerDrafts[item.id] && origItem.date !== item.milestone.date) {
        const bp = parseDate(origItem.date);
        if (bp) {
          const bx = xForDayInLayout(epochDays(bp[0], bp[1], bp[2]), axisLayout);
          svgParts.push(
            `<g class="pf-tl-ghost" data-ghost-marker="${esc(item.id)}">
              <circle cx="${bx.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="none" stroke="${color}" stroke-dasharray="2 2" stroke-width="1.5"/>
              <line x1="${bx.toFixed(1)}" y1="${y.toFixed(1)}" x2="${item.x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-dasharray="3 2" opacity="0.65"/>
              <title>Baseline ${esc(item.milestone.title)}: ${esc(origItem.date)}</title>
            </g>`,
          );
        }
      }

      // Part B: Single-Lane Segmented Extension Ladder bar ([⚑ Event]━━ Base ━━|╌╌ Ext ╌╌[Hard Wall])
      const ladderPair = pairedMaxByInitialId.get(item.id);
      if (ladderPair && origItem) {
        const maxItem = ladderPair.maxItem;
        const baseX = projectEpoch(origItem.date) ?? item.x;
        const rawMaxX = projectEpoch(maxItem.date) ?? item.endX ?? baseX + 44;
        const wallX = Math.max(baseX + 16, rawMaxX);
        const evX = ladderPair.triggerDate ? (projectEpoch(ladderPair.triggerDate) ?? baseX) : baseX;
        const baseStartX = evX < baseX - 8 ? evX : baseX - 14;
        const baseW = Math.max(14, baseX - baseStartX);
        const extW = Math.max(14, wallX - baseX);
        const pinnedMax = s.open.tlPinned === maxItem.id;
        const evShort = ladderPair.triggerEventKey
          ? shortEventLabel(ladderPair.triggerEventKey, ctx.cat.eventTypes ?? [])
          : `${origItem.office} Action`;
        const barFill = accessibleBarFill(tl.track.rgb);
        const labelX = wallX + 8;
        svgParts.push(
          `<g class="pf-tl-ladder-group${causalDim ? " causal-dim" : ""}" data-testid="timeline-extension-ladder" data-ladder-group="${esc(origItem.m?.ladderGroup ?? "")}"${dimAttr}>
            ${evX < baseX - 6 ? `<circle cx="${evX.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="1.2"/><title>⚑ ${esc(evShort)}: ${esc(ladderPair.triggerDate ?? "")}</title>` : ""}
            <g class="pf-tl-item pf-tl-ladder-base${pinned ? " pinned" : ""}" data-act="tl-pin" data-v="${pinned ? "" : esc(origItem.id)}" data-item-id="${esc(origItem.id)}" tabindex="0" role="button" aria-label="${escUi(`${origItem.date} · ${origItem.title}`)}">
              <rect x="${baseStartX.toFixed(1)}" y="${(y - 7).toFixed(1)}" width="${baseW.toFixed(1)}" height="14" rx="4" fill="${barFill}"/>
              <title>Base: ${esc(origItem.date)} · ${escUi(origItem.title)}</title>
            </g>
            <g class="pf-tl-item pf-tl-ladder-ext${pinnedMax ? " pinned" : ""}" data-act="tl-pin" data-v="${pinnedMax ? "" : esc(maxItem.id)}" data-item-id="${esc(maxItem.id)}" tabindex="0" role="button" aria-label="${escUi(`${maxItem.date} · ${maxItem.title}`)}">
              <rect x="${baseX.toFixed(1)}" y="${(y - 6).toFixed(1)}" width="${extW.toFixed(1)}" height="12" rx="3" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="1.4" stroke-dasharray="4 3"/>
              <rect x="${(wallX - 2.5).toFixed(1)}" y="${(y - 9).toFixed(1)}" width="5" height="18" rx="1.5" fill="var(--intent-cliff)"/>
              <title>Hard Wall: ${esc(maxItem.date)} · ${escUi(maxItem.title)}</title>
            </g>
            <text x="${labelX.toFixed(1)}" y="${(y + 4).toFixed(1)}" class="pf-tl-chip-text">⚑ ${escUi(`${evShort} · Base ${origItem.date.slice(5)} → Wall ${maxItem.date.slice(5)}`)}</text>
          </g>`,
        );
        continue;
      }

      if (item.spanWidth !== undefined && item.endX !== undefined) {
        const labelX = item.labelInsideBar ? item.x + 6 : item.endX + 6;
        const badgeX = item.endX + (item.labelInsideBar ? 6 : 6 + (item.barLabel ?? item.shortTitle).length * 6.4 + 8);
        const barFill = item.labelInsideBar ? accessibleBarFill(tl.track.rgb) : color;
        svgParts.push(
          `<g class="pf-tl-item${isCustom ? " draggable" : ""}${isDraggingMarker ? " dragging" : ""}${pinned ? " pinned" : ""}" data-act="tl-pin" data-v="${pinned ? "" : esc(item.id)}" data-item-id="${esc(item.id)}"${dragAttr}${a11yAttr}${dimAttr}>
            ${isCustom ? `<rect x="${(item.x - 4).toFixed(1)}" y="${(y - 12).toFixed(1)}" width="${(item.spanWidth + 16).toFixed(1)}" height="24" fill="transparent"/>` : ""}
            <rect x="${item.x.toFixed(1)}" y="${(y - 7).toFixed(1)}" width="${item.spanWidth.toFixed(1)}" height="14" rx="4" fill="${barFill}" opacity="${item.labelInsideBar ? "1" : "0.88"}"/>
            <text x="${labelX.toFixed(1)}" y="${(y + 4).toFixed(1)}" class="pf-tl-chip-text${item.labelInsideBar ? " inside" : ""}">${escUi(item.barLabel ?? item.shortTitle)}</text>
            ${noteInfo.total > 0 ? `<g class="pf-tl-note-dot"><rect x="${badgeX.toFixed(1)}" y="${(y - 7).toFixed(1)}" width="18" height="14" rx="7" fill="var(--accent)"/><text x="${(badgeX + 9).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" fill="var(--bg)" font-size="9" font-weight="700">${noteInfo.total}</text></g>` : ""}
            <title>${esc(item.milestone.date)} · ${esc(officeText(item.milestone.office))} · ${escUi(item.milestone.title)}${isCustom ? ". Drag horizontally or use Left/Right arrows to move" : ""}</title>
          </g>`,
        );
      } else {
        const labelText = isCustom ? `⋮ ${item.shortTitle}` : itemEvKey ? `⚑ ${item.shortTitle}` : item.shortTitle;
        const hitW = Math.max(80, labelText.length * 6.5 + 24);
        const badgeX = item.x + 12 + labelText.length * 6.2;
        svgParts.push(
          `<g class="pf-tl-item${isCustom ? " draggable" : ""}${isDraggingMarker ? " dragging" : ""}${pinned ? " pinned" : ""}" data-act="tl-pin" data-v="${pinned ? "" : esc(item.id)}" data-item-id="${esc(item.id)}"${dragAttr}${a11yAttr}${dimAttr}>
            <rect x="${(item.x - 10).toFixed(1)}" y="${(y - 12).toFixed(1)}" width="${hitW.toFixed(1)}" height="24" fill="transparent"/>
            <circle cx="${item.x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isCustom ? 6 : 5}" fill="${color}" stroke="var(--surface)" stroke-width="1.5"/>
            <text x="${(item.x + 10).toFixed(1)}" y="${(y + 4).toFixed(1)}" class="pf-tl-chip-text">${escUi(labelText)}</text>
            ${noteInfo.total > 0 ? `<g class="pf-tl-note-dot"><rect x="${badgeX.toFixed(1)}" y="${(y - 7).toFixed(1)}" width="18" height="14" rx="7" fill="var(--accent)"/><text x="${(badgeX + 9).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" fill="var(--bg)" font-size="9" font-weight="700">${noteInfo.total}</text></g>` : ""}
            <title>${esc(item.milestone.date)} · ${esc(officeText(item.milestone.office))} · ${escUi(item.milestone.title)}${isCustom ? ". Drag horizontally or use Left/Right arrows to move" : ""}</title>
          </g>`,
        );
      }
    }
  }

  // 4. Inline axis legal cliff badges (in dedicated non-colliding ribbon, offset from Today)
  for (const pc of placedCliffs) {
    const c = pc.cliff;
    const pillCenterX = pc.pillX + pc.pillW / 2;
    const connector =
      Math.abs(pillCenterX - pc.cx) > 2
        ? `<line x1="${pc.cx.toFixed(1)}" y1="${(pc.pillY + 8).toFixed(1)}" x2="${(pc.cx < pc.pillX ? pc.pillX : pc.pillX + pc.pillW).toFixed(1)}" y2="${(pc.pillY + 8).toFixed(1)}" stroke="${pc.fill}" stroke-width="1.4"/>`
        : "";
    svgParts.push(
      `<g class="pf-tl-cliff-marker" data-cliff="${esc(c.id)}">
        <line x1="${pc.cx.toFixed(1)}" y1="${dlY}" x2="${pc.cx.toFixed(1)}" y2="${H}" stroke="${pc.fill}" stroke-dasharray="4 3" stroke-width="1.5" opacity="0.75"/>
        ${connector}
        <rect x="${pc.pillX.toFixed(1)}" y="${pc.pillY.toFixed(1)}" width="${pc.pillW.toFixed(1)}" height="16" rx="8" fill="${pc.fill}"/>
        <text x="${pillCenterX.toFixed(1)}" y="${(pc.pillY + 11.5).toFixed(1)}" text-anchor="middle" fill="#fff" font-size="10" font-weight="600">${esc(c.office)} !</text>
        <title>${escUi(`${c.office} (${c.cliffDate}): ${c.summary}`)}</title>
      </g>`,
    );
  }

  // 5. Dashed ghost baseline star guides (when What-If is active)
  if (baseDates && candDates) {
    for (const guide of placedGuides) {
      if (!guide.key) continue;
      const bDay = baseDates[guide.key];
      const cDay = candDates[guide.key];
      if (!bDay || bDay === cDay) continue;
      const bp = parseDate(bDay);
      if (!bp) continue;
      const bx = xForDayInLayout(epochDays(bp[0], bp[1], bp[2]), axisLayout);
      const y = guide.y;
      svgParts.push(
        `<g class="pf-tl-ghost" data-ghost-key="${esc(guide.key)}">
          <line x1="${bx.toFixed(1)}" y1="${dlY}" x2="${bx.toFixed(1)}" y2="${H}" stroke="var(--intent-advisory)" stroke-dasharray="3 3" opacity="0.4"/>
          <circle cx="${bx.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="none" stroke="var(--intent-advisory)" stroke-dasharray="2 2" stroke-width="1.6"/>
          <line x1="${bx.toFixed(1)}" y1="${y.toFixed(1)}" x2="${guide.x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--intent-advisory)" stroke-dasharray="3 2" stroke-width="1.5" opacity="0.75"/>
          <title>Baseline ${esc(guide.shortTitle)}: ${esc(bDay)}</title>
        </g>`,
      );
    }
  }

  // 6. Draggable User-Date star pill handles (vertically staggered + generous grab hit targets + live tooltip)
  const starColor = timelineRGBToCSS(TimelinePalette.userDateStar);
  for (const guide of placedGuides) {
    const key = guide.key;
    const y = guide.y;
    const isDragging = guide.isDragging;
    const pinned = s.open.tlPinned === guide.id;
    const activeDay = guide.activeDay;
    const pillText = guide.pillText;
    const pillWidth = guide.pillWidth;
    const pillX = guide.pillX;
    const noteInfo = guide.noteInfo;

    const deltaLabel = (() => {
      if (!isDragging || !key || !baseDates?.[key]) return "";
      const diffD = daysBetween(baseDates[key]!, activeDay);
      if (diffD === undefined || diffD === 0) return "";
      return ` (${diffD > 0 ? "+" : ""}${diffD}d)`;
    })();

    const tipX = Math.max(4, Math.min(W - 150, guide.x - 62));
    const tipY = Math.max(2, y - 34);
    const tooltipSvg = isDragging
      ? `<g class="pf-tl-drag-tooltip" data-testid="drag-tooltip">
          <rect x="${tipX.toFixed(1)}" y="${tipY.toFixed(1)}" width="146" height="20" rx="5" fill="var(--intent-ink)" opacity="0.96"/>
          <text x="${(tipX + 73).toFixed(1)}" y="${(tipY + 13.5).toFixed(1)}" text-anchor="middle" fill="var(--intent-ink-fg)" font-size="10.5" font-weight="600">${esc(`${activeDay}${deltaLabel}`)}</text>
        </g>`
      : "";

    const handleA11y = key
      ? ` tabindex="0" role="slider" aria-label="${esc(guide.milestone.title)} (${esc(activeDay)}). Use Left or Right arrow keys to adjust date in What-If mode, Shift+Arrow for larger step, Enter to inspect." ${sliderEpochBoundsAttr(activeDay)} data-current-day="${esc(activeDay)}"`
      : ` tabindex="0" role="button" aria-label="${esc(`${guide.milestone.title} (${activeDay})`)}"`;

    svgParts.push(
      `<g class="pf-tl-handle${key ? " draggable" : ""}${isDragging ? " dragging" : ""}${pinned ? " pinned" : ""}" ${key ? `data-drag-key="${esc(key)}"` : ""}${key === "pctFiling" ? ' data-demo="timeline-handle-pct"' : ""} data-item-id="${esc(guide.id)}" data-pill-lane="${guide.pillLane}" data-act="tl-pin" data-v="${pinned ? "" : esc(guide.id)}"${handleA11y}>
        <line x1="${guide.x.toFixed(1)}" y1="${dlY}" x2="${guide.x.toFixed(1)}" y2="${isDragging ? H : y}" stroke="${starColor}" stroke-width="${isDragging ? "1.8" : "1.2"}" ${isDragging ? 'stroke-dasharray="4 2"' : ""} opacity="${isDragging ? "0.75" : "0.45"}"/>
        <rect x="${(pillX - 4).toFixed(1)}" y="${(y - 13).toFixed(1)}" width="${(pillWidth + 8).toFixed(1)}" height="26" rx="12" fill="transparent" class="pf-tl-hit-target"/>
        <rect x="${pillX.toFixed(1)}" y="${(y - 10).toFixed(1)}" width="${pillWidth.toFixed(1)}" height="20" rx="10" class="pf-tl-handle-pill"/>
        <circle cx="${guide.x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isDragging ? 7.5 : 6.5}" fill="${starColor}" stroke="var(--surface)" stroke-width="1.5"/>
        <text x="${guide.x.toFixed(1)}" y="${(y + 3.2).toFixed(1)}" text-anchor="middle" fill="#fff" font-size="9" font-weight="700" aria-hidden="true">★</text>
        <text x="${(guide.x + 12).toFixed(1)}" y="${(y + 3.8).toFixed(1)}" class="pf-tl-star-label">${esc(key ? `⋮ ${pillText}` : pillText)}</text>
        ${noteInfo.total > 0 ? `<g class="pf-tl-note-dot"><rect x="${(pillX + pillWidth + 3).toFixed(1)}" y="${(y - 7).toFixed(1)}" width="18" height="14" rx="7" fill="var(--accent)"/><text x="${(pillX + pillWidth + 12).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="middle" fill="var(--bg)" font-size="9" font-weight="700">${noteInfo.total}</text></g>` : ""}
        ${tooltipSvg}
        <title>${esc(guide.milestone.title)} (${esc(activeDay)})${key ? ". Drag horizontally to run What-If, or click to inspect and annotate" : ""}</title>
      </g>`,
    );
  }

  const inspectorHtml = pinnedItem
    ? (() => {
        const pinAnchor = anchorForDeadlineItem(pinnedItem);
        const badge = renderNoteBadge(s.annotations, pinAnchor, `${officeText(pinnedItem.office)} · ${pinnedItem.title}`);
        const noteList = (s.annotations ?? []).filter((a) => a.anchor === pinAnchor);
        const previewNotes = noteList.length
          ? `<div class="pf-small pf-gap">${noteList.slice(0, 2).map((n) => `<div><span class="pf-pill${n.visibility === "private" ? " warn" : ""}">${esc(ANNOTATION_STATUS_LABELS[n.status] ?? n.status)}</span> ${esc(n.body)}</div>`).join("")}</div>`
          : "";
        const evKey = pinnedItem.m?.triggerEventKey;
        const evAction = evKey
          ? `<button type="button" class="pf-linkbtn" data-act="event-edit" data-v="${esc(evKey)}">Edit ${esc(shortEventLabel(evKey, ctx.cat.eventTypes ?? []))}</button>`
          : "";
        const ladderStepperHtml = renderExtensionLadderStepper(ctx, pinnedItem);
        return `<div class="pf-panel pf-small" data-testid="timeline-inspector"><div class="pf-row pf-between pf-wrap"><strong>${escUi(pinnedItem.title)}</strong><span class="pf-row">${evAction}${badge}<button type="button" class="pf-linkbtn" data-act="tl-pin" data-v="">Close</button></span></div>
          <div>${esc(prettyDate(pinnedItem.date))}${pinnedItem.end ? ` to ${esc(prettyDate(pinnedItem.end))}` : ""} · ${esc(relativeLabel(pinnedItem.date, ctx.asOf))} · ${esc(pinnedItem.office === "USER" || pinnedItem.office === "NOTE" ? officeText(pinnedItem.office) : officeName(ctx.cat, pinnedItem.office))}</div>
          ${pinnedItem.detail ? `<div class="pf-muted">${escUi(pinnedItem.detail)}</div>` : ""}${pinnedItem.fee ? `<div>Est. official fee: ${esc(pinnedItem.fee)}</div>` : ""}
          ${pinnedItem.citation ? `<div>Citation: ${esc(pinnedItem.citation)}</div>` : ""}${ladderStepperHtml}${previewNotes}</div>`;
      })()
    : "";

  const effectiveLayout: TimelineLayoutSnapshot<TimelineLayoutMilestone> = {
    ...axisLayout,
    plotWidth: W,
    totalHeight: H - 20,
    userDatesStripHeight: userStripHeight,
    userDateGuides: placedGuides.map((g) => ({
      id: g.id,
      milestone: g.milestone,
      shortTitle: g.shortTitle,
      x: g.x,
      lane: g.pillLane,
      centerY: g.y - dlY,
      estimatedWidth: g.pillWidth,
    })),
    tracks: renderedTracks.map((tl) => ({
      id: tl.id,
      track: tl.track,
      topY: tl.topY,
      height: tl.height,
      items: tl.itemsWithY.map(({ renderY, ...rest }) => ({ ...rest, centerY: renderY - dlY })),
    })),
  };

  return {
    width: W,
    height: H,
    svgInner: svgParts.join("\n"),
    bannerHtml: renderWhatIfBanner(whatIf),
    inspectorHtml,
    effectiveCount: effectiveItems.length,
    layout: effectiveLayout,
  };
}

export interface RenderedTimelineCanvas {
  html: string;
  layout?: TimelineLayoutSnapshot<TimelineLayoutMilestone>;
}

/** Renders the interactive SVG timeline with pan/zoom controls, draggable user-date handles, ghost baseline, and cliff badges. */
export function renderInteractiveTimeline(
  ctx: Ctx,
  items: Item[],
  whatIf?: TimelineWhatIfState,
): RenderedTimelineCanvas {
  const { s } = ctx;
  if (!items.length) return { html: `<p class="pf-empty">No items to show.</p>` };

  const months = Number(s.open.tlSpan ?? 0) || 60;
  const snapMode: TimelineDragSnap = whatIf?.session.snap ?? "day";
  const parts = buildTimelineRenderParts(ctx, items, whatIf);
  const a11yControlsHtml = buildTimelineA11yControlsHtml(ctx, whatIf);

  const timelineTip = renderQuickTipIfActive(ctx, "timeline-drag");
  // Render the SVG canvas BEFORE the What-If banner & inspector slots so activating What-If
  // mid-drag NEVER shifts `svg.getBoundingClientRect().top` vertically (0px layout jump).
  const html = `<div class="pf-row pf-wrap pf-gap pf-tl-header">
    <span class="pf-strong pf-small">Interactive What-If Timeline (${parts.effectiveCount} items) · Drag background to pan, drag ★ date handles or markers horizontally</span>
    <span class="pf-right pf-row pf-wrap">
      <button type="button" class="pf-btn" data-act="tl-zoom" data-v="in" title="Zoom in (shorter span)" aria-label="Zoom in timeline">+</button>
      <button type="button" class="pf-btn" data-act="tl-zoom" data-v="out" title="Zoom out (longer span)" aria-label="Zoom out timeline">−</button>
      <button type="button" class="pf-btn" data-act="tl-today" title="Scroll to Today">Today</button>
      <button type="button" class="pf-btn" data-act="tl-fit" title="Reset pan and fit timeline">Fit</button>
      <span class="pf-muted pf-small">Snap:</span>
      ${seg("whatif-snap", SNAPS.map(([v, l]) => [v, l] as [string, string]), snapMode)}
      ${seg("tl-span", TIMELINE_SPANS.map(([l, m]) => [String(m), l] as [string, string]), String(months))}
    </span>
  </div>
  ${timelineTip ? `<div class="pf-qt-slot-timeline" data-tl-tip-slot="1">${timelineTip}</div>` : ""}
  <div class="pf-tl-canvas-wrap" data-tl-canvas-wrap="1" role="region" aria-label="Interactive project timeline">
    <svg class="pf-tl-svg" width="${parts.width}" height="${parts.height}" viewBox="0 0 ${parts.width} ${parts.height}" role="group" aria-label="Interactive project timeline milestones">
      ${parts.svgInner}
    </svg>
  </div>
  <div class="pf-tl-whatif-slot" data-tl-whatif-slot="1">${parts.bannerHtml}</div>
  <div class="pf-tl-inspector-slot" data-tl-inspector-slot="1">${parts.inspectorHtml}</div>
  <div class="pf-tl-a11y-slot" data-tl-a11y-slot="1">${a11yControlsHtml}</div>`;

  return { html, layout: parts.layout };
}

export interface TimelineMountCallbacks {
  getLayout: () => TimelineLayoutSnapshot<TimelineLayoutMilestone> | undefined;
  getScrollLeft?: () => number | undefined;
  getSnap?: () => TimelineDragSnap;
  onScroll?: (scrollLeft: number) => void;
  onViewportWidth?: (width: number) => void;
  onFreezeLayout?: (layout: TimelineLayoutSnapshot<TimelineLayoutMilestone> | undefined) => void;
  getPanOffsetDays?: () => number;
  onPanOffsetChange?: (panOffsetDays: number) => void;
  onZoom?: (dir: "in" | "out") => void;
  onPin?: (itemId: string) => void;
  onDragStart: (key: ProjectDateKey) => void;
  onDragMove: (key: ProjectDateKey, rawISO: string) => void;
  onDragEnd: (key: ProjectDateKey) => void;
  onDragCancel?: (key: ProjectDateKey) => void;
  onMarkerDrag: (markerId: string, rawISO: string, final: boolean) => void;
  onMarkerDragCancel?: (markerId: string) => void;
}

// Keep a single active window-cleanup handle so re-mounting never leaks global listeners.
let activeCleanup: (() => void) | undefined;

const EDGE_AUTOSCROLL_PX = 36;
const EDGE_AUTOSCROLL_MIN_SPEED = 4;
const EDGE_AUTOSCROLL_MAX_SPEED = 16;

/**
 * Binds 60fps pointer pan/drag, frozen-axis 1:1 scrub mapping, edge auto-scroll, and wheel zoom
 * onto `.pf-tl-canvas-wrap` and `.pf-tl-svg`. Uses `window` move/up listeners and expects
 * `onDragMove` / `onMarkerDrag` / `onPanOffsetChange` to patch the SVG in-place without destroying
 * the `<svg>` node mid-gesture.
 */
export function mountTimelineCanvas(root: HTMLElement, cb: TimelineMountCallbacks): void {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = undefined;
  }

  const wrap = root.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
  const svg = root.querySelector<SVGSVGElement>(".pf-tl-svg");
  if (!wrap || !svg) return;

  // Report container width so 20yr / fitted views always span the full container width,
  // and keep it synchronized across viewport resizes (e.g. entering/exiting fullscreen).
  const reportViewportWidth = () => {
    const cw = Math.floor(wrap.clientWidth);
    if (cw > 0) cb.onViewportWidth?.(cw);
  };
  reportViewportWidth();
  const ro =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => reportViewportWidth())
      : undefined;
  ro?.observe(wrap);

  // Restore saved horizontal scroll position across re-renders.
  const savedScroll = cb.getScrollLeft?.();
  if (savedScroll !== undefined && savedScroll >= 0) {
    wrap.scrollLeft = savedScroll;
  }

  type ActiveGesture =
    | {
        kind: "date";
        key: ProjectDateKey;
        pointerId: number;
        startX: number;
        moved: boolean;
        startedScrub: boolean;
        frozen?: FrozenDragLayout;
      }
    | {
        kind: "marker";
        id: string;
        pointerId: number;
        startX: number;
        moved: boolean;
        frozen?: FrozenDragLayout;
      }
    | { kind: "panScroll"; pointerId: number; startX: number; startScrollLeft: number; moved: boolean }
    | { kind: "panDays"; pointerId: number; startX: number; basePanDays: number; moved: boolean };

  let gesture: ActiveGesture | undefined;
  let suppressClickUntil = 0;
  let lastClientX = 0;
  let autoScrollRaf: number | undefined;

  const stopAutoScroll = () => {
    if (autoScrollRaf !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(autoScrollRaf);
    }
    autoScrollRaf = undefined;
  };

  const captureFrozenLayout = (
    clientX: number,
    lookup: { kind: "date"; key: ProjectDateKey } | { kind: "marker"; id: string },
  ): FrozenDragLayout | undefined => {
    const layout = cb.getLayout();
    if (!layout) return undefined;
    const rect = svg.getBoundingClientRect();
    const vbW = svg.viewBox?.baseVal?.width || Number(svg.getAttribute("width")) || rect.width || 1;
    const scaleX = rect.width > 0 ? vbW / rect.width : 1;
    const fallbackX = (clientX - rect.left) * scaleX;
    let startHandleX = fallbackX;
    if (lookup.kind === "date") {
      const guide = layout.userDateGuides.find((g) => fromTimelineMilestoneID(g.id) === lookup.key);
      if (guide) startHandleX = guide.x;
    } else {
      for (const tl of layout.tracks) {
        const it = tl.items.find((x) => x.id === lookup.id);
        if (it) {
          startHandleX = it.x;
          break;
        }
      }
    }
    return {
      layout,
      minEpochDay: layout.startDay,
      maxEpochDay: layout.startDay + Math.round(layout.totalTimelineDays),
      originDay: layout.originDay,
      plotWidth: layout.plotWidth,
      scaleX,
      startClientX: clientX,
      startScrollLeft: wrap.scrollLeft,
      startHandleX,
    };
  };

  const computeEdgeVelocity = (clientX: number): number => {
    if (wrap.scrollWidth <= wrap.clientWidth + 2) return 0;
    const wRect = wrap.getBoundingClientRect();
    if (wRect.width <= 0) return 0;
    const distRight = wRect.right - clientX;
    if (distRight < EDGE_AUTOSCROLL_PX && wrap.scrollLeft < wrap.scrollWidth - wrap.clientWidth) {
      const ratio = Math.max(0, Math.min(1, (EDGE_AUTOSCROLL_PX - distRight) / EDGE_AUTOSCROLL_PX));
      return Math.round(EDGE_AUTOSCROLL_MIN_SPEED + ratio * (EDGE_AUTOSCROLL_MAX_SPEED - EDGE_AUTOSCROLL_MIN_SPEED));
    }
    const distLeft = clientX - wRect.left;
    if (distLeft < EDGE_AUTOSCROLL_PX && wrap.scrollLeft > 0) {
      const ratio = Math.max(0, Math.min(1, (EDGE_AUTOSCROLL_PX - distLeft) / EDGE_AUTOSCROLL_PX));
      return -Math.round(EDGE_AUTOSCROLL_MIN_SPEED + ratio * (EDGE_AUTOSCROLL_MAX_SPEED - EDGE_AUTOSCROLL_MIN_SPEED));
    }
    return 0;
  };

  const stepAutoScroll = () => {
    autoScrollRaf = undefined;
    if (!gesture || !gesture.moved || (gesture.kind !== "date" && gesture.kind !== "marker") || !gesture.frozen) {
      return;
    }
    const vel = computeEdgeVelocity(lastClientX);
    if (vel === 0) return;
    const maxScroll = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    const nextScroll = Math.max(0, Math.min(maxScroll, wrap.scrollLeft + vel));
    if (nextScroll === wrap.scrollLeft) return;
    wrap.scrollLeft = nextScroll;
    cb.onScroll?.(wrap.scrollLeft);
    const iso = computeDraggedISOFromFrozenLayout(gesture.frozen, lastClientX, wrap.scrollLeft);
    if (gesture.kind === "date") {
      cb.onDragMove(gesture.key, iso);
    } else {
      cb.onMarkerDrag(gesture.id, iso, false);
    }
    if (typeof requestAnimationFrame === "function" && computeEdgeVelocity(lastClientX) !== 0) {
      autoScrollRaf = requestAnimationFrame(stepAutoScroll);
    }
  };

  const ensureAutoScroll = (clientX: number) => {
    lastClientX = clientX;
    if (typeof requestAnimationFrame !== "function") return;
    const vel = computeEdgeVelocity(clientX);
    if (vel !== 0 && autoScrollRaf === undefined) {
      autoScrollRaf = requestAnimationFrame(stepAutoScroll);
    } else if (vel === 0) {
      stopAutoScroll();
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0 && ev.pointerType === "mouse") return;
    // T17: Track a single primary pointerId during drag/pan; ignore secondary touches.
    if (gesture) return;
    const el = ev.target as Element | null;
    const dragTarget = el?.closest<SVGGElement>("[data-drag-key], [data-drag-marker]");
    lastClientX = ev.clientX;

    if (dragTarget?.dataset.dragKey) {
      const key = dragTarget.dataset.dragKey as ProjectDateKey;
      gesture = {
        kind: "date",
        key,
        pointerId: ev.pointerId,
        startX: ev.clientX,
        moved: false,
        startedScrub: false,
        frozen: captureFrozenLayout(ev.clientX, { kind: "date", key }),
      };
    } else if (dragTarget?.dataset.dragMarker) {
      const id = dragTarget.dataset.dragMarker;
      gesture = {
        kind: "marker",
        id,
        pointerId: ev.pointerId,
        startX: ev.clientX,
        moved: false,
        frozen: captureFrozenLayout(ev.clientX, { kind: "marker", id }),
      };
    } else {
      // Background / canvas drag-to-pan (capture begins once movement exceeds click threshold)
      const canScroll = wrap.scrollWidth > wrap.clientWidth + 2;
      if (canScroll) {
        gesture = {
          kind: "panScroll",
          pointerId: ev.pointerId,
          startX: ev.clientX,
          startScrollLeft: wrap.scrollLeft,
          moved: false,
        };
      } else {
        gesture = {
          kind: "panDays",
          pointerId: ev.pointerId,
          startX: ev.clientX,
          basePanDays: cb.getPanOffsetDays?.() ?? 0,
          moved: false,
        };
      }
    }
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!gesture || ev.pointerId !== gesture.pointerId) return;
    if (svg.isConnected === false) {
      stopAutoScroll();
      gesture = undefined;
      return;
    }
    const dx = ev.clientX - gesture.startX;
    if (!gesture.moved && Math.abs(dx) >= 3) {
      gesture.moved = true;
      if (gesture.kind === "date" || gesture.kind === "marker") {
        wrap.classList.add("scrubbing");
      } else {
        wrap.classList.add("panning");
      }
      try {
        svg.setPointerCapture(gesture.pointerId);
      } catch {
        // Ignore synthetic events in headless/unit tests.
      }
    }

    if (gesture.kind === "panScroll") {
      if (!gesture.moved) return;
      const next = Math.max(0, Math.min(wrap.scrollWidth - wrap.clientWidth, gesture.startScrollLeft - dx));
      wrap.scrollLeft = next;
      cb.onScroll?.(wrap.scrollLeft);
      return;
    }

    if (gesture.kind === "panDays") {
      if (!gesture.moved) return;
      const layout = cb.getLayout();
      if (!layout) return;
      const nextPan = pannedOffsetDays(gesture.basePanDays, dx, layout.axisSpan, layout.totalTimelineDays);
      cb.onPanOffsetChange?.(nextPan);
      return;
    }

    if (gesture.kind === "date") {
      if (!gesture.moved) return;
      if (!gesture.startedScrub) {
        gesture.startedScrub = true;
        if (gesture.frozen) cb.onFreezeLayout?.(gesture.frozen.layout);
        cb.onDragStart(gesture.key);
      }
      if (gesture.frozen) {
        const iso = computeDraggedISOFromFrozenLayout(gesture.frozen, ev.clientX, wrap.scrollLeft);
        cb.onDragMove(gesture.key, iso);
        ensureAutoScroll(ev.clientX);
      }
      return;
    }

    if (gesture.kind === "marker") {
      if (!gesture.moved) return;
      if (gesture.frozen) {
        cb.onFreezeLayout?.(gesture.frozen.layout);
        const iso = computeDraggedISOFromFrozenLayout(gesture.frozen, ev.clientX, wrap.scrollLeft);
        cb.onMarkerDrag(gesture.id, iso, false);
        ensureAutoScroll(ev.clientX);
      }
    }
  };

  const finishGesture = (ev: PointerEvent) => {
    if (!gesture || ev.pointerId !== gesture.pointerId) return;
    stopAutoScroll();
    const g = gesture;
    gesture = undefined;
    wrap.classList.remove("panning", "scrubbing");
    try {
      svg.releasePointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic events.
    }
    const cancelled = ev.type === "pointercancel";
    if (g.moved && !cancelled) {
      suppressClickUntil = Date.now() + 250;
    }
    if (cancelled) {
      // T14 & T17: Restore pre-drag state cleanly on pointercancel (never commit cancelled marker position).
      cb.onFreezeLayout?.(undefined);
      if (g.kind === "marker" && g.moved) {
        cb.onMarkerDragCancel?.(g.id);
      } else if (g.kind === "date" && g.startedScrub) {
        cb.onDragCancel?.(g.key);
      }
      return;
    }
    if (g.kind === "date" && g.startedScrub) {
      cb.onFreezeLayout?.(undefined);
      cb.onDragEnd(g.key);
    } else if (g.kind === "marker" && g.moved) {
      const iso = g.frozen
        ? computeDraggedISOFromFrozenLayout(g.frozen, ev.clientX, wrap.scrollLeft)
        : undefined;
      cb.onFreezeLayout?.(undefined);
      if (iso) cb.onMarkerDrag(g.id, iso, true);
    } else if (g.kind === "panScroll" && g.moved) {
      cb.onScroll?.(wrap.scrollLeft);
    }
  };

  const onClickCapture = (ev: MouseEvent) => {
    if (Date.now() < suppressClickUntil) {
      ev.preventDefault();
      ev.stopPropagation();
      suppressClickUntil = 0;
    }
  };

  const onScrollNative = () => {
    cb.onScroll?.(wrap.scrollLeft);
  };

  const onWheel = (ev: WheelEvent) => {
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
      if (ev.deltaY < 0) cb.onZoom?.("in");
      else if (ev.deltaY > 0) cb.onZoom?.("out");
      return;
    }
    if (ev.shiftKey && Math.abs(ev.deltaY) > 0 && wrap.scrollWidth > wrap.clientWidth + 2) {
      ev.preventDefault();
      wrap.scrollLeft += ev.deltaY;
      cb.onScroll?.(wrap.scrollLeft);
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const el = (ev.target as Element | null)?.closest<SVGGElement>("[data-drag-key], [data-drag-marker], [data-item-id]");
    if (!el) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      const itemId = el.dataset.v ?? el.dataset.itemId ?? "";
      cb.onPin?.(itemId);
      return;
    }
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    const dir = ev.key === "ArrowRight" ? 1 : -1;
    const snap = cb.getSnap?.() ?? "day";
    const curDay = el.dataset.currentDay;
    if (!curDay) return;
    const nextDay =
      snap === "month"
        ? addMonthsEngine(curDay, dir * (ev.shiftKey ? 3 : 1))
        : snap === "week"
          ? addDaysEngine(curDay, dir * (ev.shiftKey ? 28 : 7))
          : addDaysEngine(curDay, dir * (ev.shiftKey ? 7 : 1));
    if (!nextDay) return;
    ev.preventDefault();
    if (el.dataset.dragKey) {
      const key = el.dataset.dragKey as ProjectDateKey;
      cb.onDragStart(key);
      cb.onDragMove(key, nextDay);
      cb.onDragEnd(key);
    } else if (el.dataset.dragMarker) {
      cb.onMarkerDrag(el.dataset.dragMarker, nextDay, true);
    }
  };

  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("keydown", onKeyDown);
  wrap.addEventListener("click", onClickCapture, true);
  wrap.addEventListener("scroll", onScrollNative, { passive: true });
  wrap.addEventListener("wheel", onWheel, { passive: false });

  const moveTarget: EventTarget = typeof window !== "undefined" ? window : svg;
  moveTarget.addEventListener("pointermove", onPointerMove as EventListener);
  moveTarget.addEventListener("pointerup", finishGesture as EventListener);
  moveTarget.addEventListener("pointercancel", finishGesture as EventListener);

  activeCleanup = () => {
    ro?.disconnect();
    stopAutoScroll();
    svg.removeEventListener("pointerdown", onPointerDown);
    svg.removeEventListener("keydown", onKeyDown);
    wrap.removeEventListener("click", onClickCapture, true);
    wrap.removeEventListener("scroll", onScrollNative);
    wrap.removeEventListener("wheel", onWheel);
    moveTarget.removeEventListener("pointermove", onPointerMove as EventListener);
    moveTarget.removeEventListener("pointerup", finishGesture as EventListener);
    moveTarget.removeEventListener("pointercancel", finishGesture as EventListener);
  };
}
