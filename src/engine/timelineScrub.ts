// Pure civil-day interactive timeline scrub state machine (`TimelineScrubSession`) and
// headless `WhatIfDiff` evaluator & Markdown formatter (Phase B3).
// Port of PTService TimelineScrub.swift, TimelineScrubImpl.swift, and WhatIfEvaluatorImpl.swift.
// Pure civil-day integer math; zero floats; role-neutral vocabulary only.

import { addDays, addMonths, daysBetween, daysIn, epochDays, formatDate, isDate, parseDate } from "./dates.ts";
import {
  clampDateOffset,
  parseAnchorToken,
  PROJECT_DATE_KEYS,
  PROJECT_DATE_LABELS,
  resolveEffectiveDateSpecs,
  type DateSpec,
  type ProjectDateKey,
} from "./dateSpec.ts";
import { InvalidParamsError } from "./errors.ts";
import {
  detectLegalCliffs,
  type FeeScheduleEffectiveStep,
  type LegalCliffCrossing,
} from "./legalCliffs.ts";
import { formatFeeMoney } from "./summaries.ts";
import type {
  EngineData,
  FeeFilingRoute,
  FeePlannerReport,
  ProjectDeadlinesReport,
} from "./types.ts";

export type TimelineDragSnap = "day" | "week" | "month";

export const MIN_DRAG_DAY = "1900-01-01";
export const MAX_DRAG_DAY = "2199-12-31";
export const MAX_UNDO_DEPTH = 50;
export const RELINK_THRESHOLD_DAYS = 3;

export function parseTimelineDragSnap(raw: string): TimelineDragSnap | undefined {
  const norm = raw.trim().toLowerCase();
  return norm === "day" || norm === "week" || norm === "month" ? norm : undefined;
}

export interface TimelineScrubDetachment {
  key: ProjectDateKey;
  previousSpec: DateSpec;
  detachedFixedDay: string;
  suggestedRelinkSpec?: DateSpec;
}

export interface TimelineScrubDelta {
  key: ProjectDateKey;
  baselineDay: string;
  candidateDay: string;
  deltaDays: number;
  cascadedDays: Partial<Record<ProjectDateKey, string>>;
  detachment?: TimelineScrubDetachment;
  cliffCrossings: LegalCliffCrossing[];
  anomalies: string[];
}

export interface WhatIfDateShift {
  key: ProjectDateKey;
  offsetExpr: string;
}

export interface WhatIfDeadlineChange {
  milestoneID: string;
  office: string;
  title: string;
  baselineDate?: string;
  candidateDate?: string;
  deltaDays?: number;
}

export interface WhatIfDiff {
  baselineDates: Partial<Record<ProjectDateKey, string>>;
  candidateDates: Partial<Record<ProjectDateKey, string>>;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  baselineGrandTotalMinor?: number;
  candidateGrandTotalMinor?: number;
  grandTotalDeltaMinor?: number;
  officeDeltasMinor: Record<string, number>;
  deadlineChanges: WhatIfDeadlineChange[];
  cliffCrossings: LegalCliffCrossing[];
  anomalies: string[];
  unverifiedNotice?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Pure Clamp, Snap, Relink & Soft Anomaly Detection

/** Clamps an ISO date to `1900-01-01...2199-12-31`. */
export function clampDragDay(iso: string): string {
  if (!isDate(iso)) return MIN_DRAG_DAY;
  if (iso < MIN_DRAG_DAY) return MIN_DRAG_DAY;
  if (iso > MAX_DRAG_DAY) return MAX_DRAG_DAY;
  return iso;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) from civil date using epochDays (1970-01-01 was Thursday = 4). */
export function isoWeekdayOf(iso: string): number {
  const p = parseDate(iso);
  if (!p) return 1;
  const ep = epochDays(p[0], p[1], p[2]);
  return ((((ep + 3) % 7) + 7) % 7) + 1;
}

export function snapDragDay(rawDay: string, mode: TimelineDragSnap): string {
  const clamped = clampDragDay(rawDay);
  if (mode === "day") return clamped;
  if (mode === "week") {
    const wd = isoWeekdayOf(clamped);
    const offset = wd <= 4 ? -(wd - 1) : 8 - wd;
    return clampDragDay(addDays(clamped, offset) ?? clamped);
  }
  const p = parseDate(clamped);
  if (!p) return clamped;
  const [y, m, d] = p;
  const monthFirst = formatDate(y, m, 1);
  const dim = daysIn(y, m);
  const distToCurrentFirst = d - 1;
  const distToNextFirst = dim - d + 1;
  if (distToCurrentFirst <= distToNextFirst) return clampDragDay(monthFirst);
  const nextFirst = addMonths(monthFirst, 1);
  if (nextFirst && nextFirst <= MAX_DRAG_DAY) return nextFirst;
  return clampDragDay(monthFirst);
}

export function computeSuggestedRelinkSpec(
  key: ProjectDateKey,
  previousSpec: DateSpec,
  detachedDay: string,
  resolvedDays: Partial<Record<ProjectDateKey, string>>,
): DateSpec | undefined {
  const anchor = previousSpec.anchor;
  const anchorDay = resolvedDays[anchor];
  if (anchor === key || !anchorDay) return undefined;
  const dp = parseDate(detachedDay);
  const ap = parseDate(anchorDay);
  if (!dp || !ap) return undefined;

  const roughMonths = (dp[0] - ap[0]) * 12 + (dp[1] - ap[1]);
  let bestMonths: number | undefined;
  let bestError = Number.MAX_SAFE_INTEGER;

  for (let candM = roughMonths - 1; candM <= roughMonths + 1; candM++) {
    const target = addMonths(anchorDay, candM);
    if (!target) continue;
    const diff = daysBetween(target, detachedDay);
    if (diff === undefined) continue;
    const err = Math.abs(diff);
    if (err < bestError) {
      bestError = err;
      bestMonths = candM;
    }
  }

  if (bestMonths === undefined || bestError > RELINK_THRESHOLD_DAYS) return undefined;

  if (bestMonths !== 0 && bestMonths % 12 === 0) {
    const years = bestMonths / 12;
    if (clampDateOffset(years, "yr") !== years) return undefined;
    return {
      enabled: true,
      mode: "Linked",
      fixedDay: detachedDay,
      anchor,
      offsetValue: years,
      offsetUnit: "yr",
    };
  }
  if (clampDateOffset(bestMonths, "mo") !== bestMonths) return undefined;
  return {
    enabled: true,
    mode: "Linked",
    fixedDay: detachedDay,
    anchor,
    offsetValue: bestMonths,
    offsetUnit: "mo",
  };
}

export function detectDateAnomalies(dates: Partial<Record<ProjectDateKey, string>>): string[] {
  const warnings: string[] = [];
  if (dates.grant && dates.filing && dates.grant < dates.filing) {
    warnings.push(`Grant date (${dates.grant}) precedes filing date (${dates.filing}).`);
  }
  if (dates.grant && dates.pctFiling && dates.grant < dates.pctFiling) {
    warnings.push(`Grant date (${dates.grant}) precedes PCT filing date (${dates.pctFiling}).`);
  }
  if (dates.grant && dates.priority && dates.grant < dates.priority) {
    warnings.push(`Grant date (${dates.grant}) precedes priority date (${dates.priority}).`);
  }
  if (dates.filing && dates.priority && dates.filing < dates.priority) {
    warnings.push(`Filing date (${dates.filing}) precedes priority date (${dates.priority}).`);
  }
  if (dates.pctFiling && dates.priority && dates.pctFiling < dates.priority) {
    warnings.push(`PCT filing date (${dates.pctFiling}) precedes priority date (${dates.priority}).`);
  }
  return warnings;
}

// ---------------------------------------------------------------------------------------------------------------
// TimelineScrubSession (bounded undo/redo, 1 snapshot per gesture)

function cloneSpecs(specs: Partial<Record<ProjectDateKey, DateSpec>>): Partial<Record<ProjectDateKey, DateSpec>> {
  const out: Partial<Record<ProjectDateKey, DateSpec>> = {};
  for (const key of PROJECT_DATE_KEYS) {
    const s = specs[key];
    if (s) out[key] = { ...s };
  }
  return out;
}

function specsEqual(
  a: Partial<Record<ProjectDateKey, DateSpec>>,
  b: Partial<Record<ProjectDateKey, DateSpec>>,
): boolean {
  for (const key of PROJECT_DATE_KEYS) {
    const sa = a[key];
    const sb = b[key];
    if (sa === undefined && sb === undefined) continue;
    if (sa === undefined || sb === undefined) return false;
    if (
      sa.enabled !== sb.enabled ||
      sa.mode !== sb.mode ||
      sa.fixedDay !== sb.fixedDay ||
      sa.anchor !== sb.anchor ||
      sa.offsetValue !== sb.offsetValue ||
      sa.offsetUnit !== sb.offsetUnit
    ) {
      return false;
    }
  }
  return true;
}

function pushBounded(
  snapshot: Partial<Record<ProjectDateKey, DateSpec>>,
  stack: Partial<Record<ProjectDateKey, DateSpec>>[],
): void {
  stack.push(cloneSpecs(snapshot));
  if (stack.length > MAX_UNDO_DEPTH) {
    stack.splice(0, stack.length - MAX_UNDO_DEPTH);
  }
}

export interface PreviewDragOptions {
  filingIsEarliestPriority?: boolean;
  baseFilingIsPCT?: boolean;
  offices?: string[];
  filingRoute?: FeeFilingRoute;
  officeRoutes?: Record<string, FeeFilingRoute>;
  officeFilingDates?: Record<string, string>;
  officePriorityDates?: Record<string, string>;
  data?: EngineData;
  stepsByOffice?: Record<string, FeeScheduleEffectiveStep[]>;
}

export class TimelineScrubSession {
  static readonly minDragDay = MIN_DRAG_DAY;
  static readonly maxDragDay = MAX_DRAG_DAY;
  static readonly maxUndoDepth = MAX_UNDO_DEPTH;
  static readonly relinkThresholdDays = RELINK_THRESHOLD_DAYS;

  baselineSpecs: Partial<Record<ProjectDateKey, DateSpec>>;
  currentSpecs: Partial<Record<ProjectDateKey, DateSpec>>;
  undoStack: Partial<Record<ProjectDateKey, DateSpec>>[] = [];
  redoStack: Partial<Record<ProjectDateKey, DateSpec>>[] = [];
  snap: TimelineDragSnap;
  activeDragKey?: ProjectDateKey;
  isWhatIfActive = false;
  filingIsEarliestPriority: boolean;
  baseFilingIsPCT: boolean;

  private dragStartSpecs?: Partial<Record<ProjectDateKey, DateSpec>>;
  private dragStartOriginalSpec?: DateSpec;

  constructor(
    baselineSpecs: Partial<Record<ProjectDateKey, DateSpec>>,
    snap: TimelineDragSnap = "day",
    filingIsEarliestPriority = false,
    baseFilingIsPCT = false,
  ) {
    this.baselineSpecs = cloneSpecs(baselineSpecs);
    this.currentSpecs = cloneSpecs(baselineSpecs);
    this.snap = snap;
    this.filingIsEarliestPriority = filingIsEarliestPriority;
    this.baseFilingIsPCT = baseFilingIsPCT;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  resolveBaselineDates(): Partial<Record<ProjectDateKey, string>> {
    return resolveEffectiveDateSpecs(
      this.baselineSpecs,
      this.filingIsEarliestPriority,
      this.baseFilingIsPCT,
    );
  }

  resolveCurrentDates(): Partial<Record<ProjectDateKey, string>> {
    return resolveEffectiveDateSpecs(
      this.currentSpecs,
      this.filingIsEarliestPriority,
      this.baseFilingIsPCT,
    );
  }

  beginScrub(key: ProjectDateKey): void {
    this.activeDragKey = key;
    this.dragStartSpecs = cloneSpecs(this.currentSpecs);
    const orig = this.currentSpecs[key];
    this.dragStartOriginalSpec = orig ? { ...orig } : undefined;
  }

  previewDrag(key: ProjectDateKey, rawDay: string, opts: PreviewDragOptions = {}): TimelineScrubDelta {
    if (this.activeDragKey !== key) {
      this.beginScrub(key);
    }
    const syncPrio = opts.filingIsEarliestPriority ?? this.filingIsEarliestPriority;
    const isPCT = opts.baseFilingIsPCT ?? this.baseFilingIsPCT;
    this.filingIsEarliestPriority = syncPrio;
    this.baseFilingIsPCT = isPCT;

    const baselineResolved = resolveEffectiveDateSpecs(this.baselineSpecs, syncPrio, isPCT);
    const candidateDay = snapDragDay(rawDay, this.snap);
    const baselineDay = baselineResolved[key] ?? this.baselineSpecs[key]?.fixedDay ?? candidateDay;

    const originalSpec = this.dragStartOriginalSpec ?? this.currentSpecs[key];
    const updatedSpec: DateSpec = originalSpec
      ? { ...originalSpec, enabled: true, mode: "Fixed", fixedDay: candidateDay }
      : {
          enabled: true,
          mode: "Fixed",
          fixedDay: candidateDay,
          anchor: "filing",
          offsetValue: 0,
          offsetUnit: "mo",
        };
    this.currentSpecs[key] = updatedSpec;
    this.isWhatIfActive = !specsEqual(this.currentSpecs, this.baselineSpecs);

    const cascaded = resolveEffectiveDateSpecs(this.currentSpecs, syncPrio, isPCT);
    const effectiveCandidateDay = cascaded[key] ?? candidateDay;

    let detachment: TimelineScrubDetachment | undefined;
    if (originalSpec && originalSpec.enabled && originalSpec.mode === "Linked") {
      const suggested = computeSuggestedRelinkSpec(key, originalSpec, effectiveCandidateDay, cascaded);
      detachment = {
        key,
        previousSpec: { ...originalSpec },
        detachedFixedDay: effectiveCandidateDay,
        suggestedRelinkSpec: suggested,
      };
    }

    const offices = opts.offices ?? [];
    const cliffCrossings =
      opts.data && offices.length > 0
        ? detectLegalCliffs({
            baselineDates: baselineResolved,
            candidateDates: cascaded,
            offices,
            filingRoute: opts.filingRoute ?? "direct",
            officeRoutes: opts.officeRoutes ?? {},
            officeFilingDates: opts.officeFilingDates,
            officePriorityDates: opts.officePriorityDates,
            data: opts.data,
            stepsByOffice: opts.stepsByOffice,
          })
        : [];

    const delta: TimelineScrubDelta = {
      key,
      baselineDay,
      candidateDay: effectiveCandidateDay,
      deltaDays: daysBetween(baselineDay, effectiveCandidateDay) ?? 0,
      cascadedDays: cascaded,
      cliffCrossings,
      anomalies: detectDateAnomalies(cascaded),
    };
    if (detachment) delta.detachment = detachment;
    return delta;
  }

  updateScrub(key: ProjectDateKey, rawDay: string, opts: PreviewDragOptions = {}): TimelineScrubDelta {
    return this.previewDrag(key, rawDay, opts);
  }

  endScrub(): void {
    if (this.dragStartSpecs && !specsEqual(this.dragStartSpecs, this.currentSpecs)) {
      pushBounded(this.dragStartSpecs, this.undoStack);
      this.redoStack.length = 0;
    }
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = !specsEqual(this.currentSpecs, this.baselineSpecs);
  }

  relink(key: ProjectDateKey, spec: DateSpec): void {
    const previous = cloneSpecs(this.currentSpecs);
    this.currentSpecs[key] = { ...spec };
    if (!specsEqual(this.currentSpecs, previous)) {
      pushBounded(previous, this.undoStack);
      this.redoStack.length = 0;
    }
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = !specsEqual(this.currentSpecs, this.baselineSpecs);
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    pushBounded(this.currentSpecs, this.redoStack);
    this.currentSpecs = cloneSpecs(prev);
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = !specsEqual(this.currentSpecs, this.baselineSpecs);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    pushBounded(this.currentSpecs, this.undoStack);
    this.currentSpecs = cloneSpecs(next);
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = !specsEqual(this.currentSpecs, this.baselineSpecs);
    return true;
  }

  resetToBaseline(): void {
    if (!specsEqual(this.currentSpecs, this.baselineSpecs)) {
      pushBounded(this.currentSpecs, this.undoStack);
      this.redoStack.length = 0;
    }
    this.currentSpecs = cloneSpecs(this.baselineSpecs);
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = false;
  }

  commitAsBaseline(): void {
    this.baselineSpecs = cloneSpecs(this.currentSpecs);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.activeDragKey = undefined;
    this.dragStartSpecs = undefined;
    this.dragStartOriginalSpec = undefined;
    this.isWhatIfActive = false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// WhatIfEvaluator (WhatIfEvaluatorImpl.swift)

type ShiftUnit = "days" | "weeks" | "months" | "years";

function parseRelativeShiftOffset(expr: string, original: string): [number, number, ShiftUnit] {
  const compact = expr.replace(/\s+/g, "").toLowerCase();
  if (compact.length === 0 || (compact[0] !== "+" && compact[0] !== "-")) {
    throw new InvalidParamsError(
      `invalid --shift '${original}' (use signed offset like +45d, -2w, +2m, +1y or YYYY-MM-DD)`,
    );
  }
  const sign = compact[0] === "-" ? -1 : 1;
  const rest = compact.slice(1);
  let digits = "";
  let unitStr = "";
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    const code = rest.charCodeAt(i);
    if (unitStr.length === 0 && code >= 0x30 && code <= 0x39) {
      digits += ch;
    } else {
      unitStr += ch;
    }
  }
  if (digits.length === 0) throw new InvalidParamsError(`invalid --shift '${original}'`);
  const mag = Number(digits);
  if (!Number.isSafeInteger(mag)) throw new InvalidParamsError(`invalid --shift '${original}'`);

  let unit: ShiftUnit;
  let maxMag: number;
  switch (unitStr) {
    case "d":
    case "day":
    case "days":
      unit = "days";
      maxMag = 36_500;
      break;
    case "w":
    case "wk":
    case "wks":
    case "week":
    case "weeks":
      unit = "weeks";
      maxMag = 5_200;
      break;
    case "m":
    case "mo":
    case "mon":
    case "month":
    case "months":
      unit = "months";
      maxMag = 1_200;
      break;
    case "y":
    case "yr":
    case "yrs":
    case "year":
    case "years":
      unit = "years";
      maxMag = 100;
      break;
    default:
      throw new InvalidParamsError(`invalid unit in --shift '${original}' (use d, w, m, or y)`);
  }
  if (mag > maxMag) throw new InvalidParamsError(`shift magnitude out of range in '${original}'`);
  return [sign, mag, unit];
}

export function parseWhatIfShift(raw: string): WhatIfDateShift {
  const trimmed = raw.trim();
  const eq = trimmed.indexOf("=");
  if (eq < 0) {
    throw new InvalidParamsError(`invalid --shift '${raw}' (use KEY=±Nd|±Nw|±Nm|±Ny|YYYY-MM-DD)`);
  }
  const keyPart = trimmed.slice(0, eq).trim();
  const exprPart = trimmed.slice(eq + 1).trim();
  const key = parseAnchorToken(keyPart);
  if (!key || exprPart.length === 0) {
    throw new InvalidParamsError(
      `invalid --shift '${raw}' (supported keys: disclosure, priority, filed, pct-filed, granted)`,
    );
  }
  if (!isDate(exprPart)) {
    parseRelativeShiftOffset(exprPart, raw);
  }
  return { key, offsetExpr: exprPart };
}

export function applyWhatIfShift(
  shift: WhatIfDateShift,
  baseDay: string | undefined,
  snap: TimelineDragSnap = "day",
): string {
  if (isDate(shift.offsetExpr)) {
    return snapDragDay(shift.offsetExpr, snap);
  }
  if (!baseDay || !isDate(baseDay)) {
    throw new InvalidParamsError(
      `cannot apply relative shift '${shift.key}=${shift.offsetExpr}' without a baseline ${shift.key} date`,
    );
  }
  const [sign, mag, unit] = parseRelativeShiftOffset(
    shift.offsetExpr,
    `${shift.key}=${shift.offsetExpr}`,
  );
  let shifted: string | undefined;
  switch (unit) {
    case "days":
      shifted = addDays(baseDay, sign * mag);
      break;
    case "weeks":
      shifted = addDays(baseDay, sign * mag * 7);
      break;
    case "months":
      shifted = addMonths(baseDay, sign * mag);
      break;
    case "years":
      shifted = addMonths(baseDay, sign * mag * 12);
      break;
  }
  if (!shifted) {
    throw new InvalidParamsError(`date shift '${shift.key}=${shift.offsetExpr}' is out of range`);
  }
  return snapDragDay(shifted, snap);
}

export interface BuildWhatIfDiffParams {
  baselineDates: Partial<Record<ProjectDateKey, string>>;
  candidateDates: Partial<Record<ProjectDateKey, string>>;
  baselinePlan?: FeePlannerReport;
  candidatePlan?: FeePlannerReport;
  baselineDeadlines?: ProjectDeadlinesReport;
  candidateDeadlines?: ProjectDeadlinesReport;
  cliffCrossings: LegalCliffCrossing[];
}

export function buildWhatIfDiff(params: BuildWhatIfDiffParams): WhatIfDiff {
  const targetCurrency =
    params.candidatePlan?.targetCurrency ?? params.baselinePlan?.targetCurrency ?? "USD";
  const targetMinorUnitsPerMajor =
    params.candidatePlan?.targetMinorUnitsPerMajor ??
    params.baselinePlan?.targetMinorUnitsPerMajor ??
    100;
  const baseTotal = params.baselinePlan?.grandTotalConvertedMinor;
  const candTotal = params.candidatePlan?.grandTotalConvertedMinor;
  const totalDelta =
    baseTotal !== undefined && candTotal !== undefined ? candTotal - baseTotal : undefined;

  const officeDeltasMinor: Record<string, number> = {};
  if (params.baselinePlan && params.candidatePlan) {
    const baseByOffice = new Map(params.baselinePlan.officeTotals.map((t) => [t.office, t]));
    const candByOffice = new Map(params.candidatePlan.officeTotals.map((t) => [t.office, t]));
    const allOffices = [...new Set([...baseByOffice.keys(), ...candByOffice.keys()])].sort();
    for (const office of allOffices) {
      const bEntry = baseByOffice.get(office);
      const bVal = bEntry
        ? (bEntry.convertedTotalMinor ?? (bEntry.currency === targetCurrency ? bEntry.nativeTotalMinor : undefined))
        : 0;
      const cEntry = candByOffice.get(office);
      const cVal = cEntry
        ? (cEntry.convertedTotalMinor ?? (cEntry.currency === targetCurrency ? cEntry.nativeTotalMinor : undefined))
        : 0;
      if (bVal !== undefined && cVal !== undefined && bVal !== cVal) {
        officeDeltasMinor[office] = cVal - bVal;
      }
    }
  }

  const deadlineChanges: WhatIfDeadlineChange[] = [];
  if (params.baselineDeadlines || params.candidateDeadlines) {
    const baseByID = new Map((params.baselineDeadlines?.milestones ?? []).map((m) => [m.id, m]));
    const candByID = new Map((params.candidateDeadlines?.milestones ?? []).map((m) => [m.id, m]));
    for (const id of new Set([...baseByID.keys(), ...candByID.keys()])) {
      const b = baseByID.get(id);
      const c = candByID.get(id);
      if (b && c) {
        if (b.date !== c.date) {
          deadlineChanges.push({
            milestoneID: id,
            office: c.office,
            title: c.title,
            baselineDate: b.date,
            candidateDate: c.date,
            deltaDays: daysBetween(b.date, c.date),
          });
        }
      } else if (c) {
        deadlineChanges.push({
          milestoneID: id,
          office: c.office,
          title: c.title,
          candidateDate: c.date,
        });
      } else if (b) {
        deadlineChanges.push({
          milestoneID: id,
          office: b.office,
          title: b.title,
          baselineDate: b.date,
        });
      }
    }
    deadlineChanges.sort((a, b) => {
      const ld = a.candidateDate ?? a.baselineDate ?? "";
      const rd = b.candidateDate ?? b.baselineDate ?? "";
      if (ld !== rd) return ld < rd ? -1 : 1;
      if (a.office !== b.office) return a.office < b.office ? -1 : 1;
      return a.milestoneID < b.milestoneID ? -1 : a.milestoneID > b.milestoneID ? 1 : 0;
    });
  }

  const unverifiedSet = new Set<string>([
    ...(params.baselinePlan?.unverifiedOffices ?? []),
    ...(params.candidatePlan?.unverifiedOffices ?? []),
  ]);
  const hasDeadlineUnverified =
    (params.baselineDeadlines?.unverifiedScheduleWarnings.length ?? 0) > 0 ||
    (params.candidateDeadlines?.unverifiedScheduleWarnings.length ?? 0) > 0;
  let unverifiedNotice: string | undefined;
  if (unverifiedSet.size > 0) {
    const list = [...unverifiedSet].sort().join(", ");
    unverifiedNotice = `Estimate includes unverified schedule data (${list}); confirm official fee schedules and statutory dates before relying on this projection.`;
  } else if (hasDeadlineUnverified) {
    unverifiedNotice =
      "Estimate includes unverified schedule data; confirm official fee schedules and statutory dates before relying on this projection.";
  }

  const diff: WhatIfDiff = {
    baselineDates: { ...params.baselineDates },
    candidateDates: { ...params.candidateDates },
    targetCurrency,
    targetMinorUnitsPerMajor,
    officeDeltasMinor,
    deadlineChanges,
    cliffCrossings: params.cliffCrossings,
    anomalies: detectDateAnomalies(params.candidateDates),
  };
  if (baseTotal !== undefined) diff.baselineGrandTotalMinor = baseTotal;
  if (candTotal !== undefined) diff.candidateGrandTotalMinor = candTotal;
  if (totalDelta !== undefined) diff.grandTotalDeltaMinor = totalDelta;
  if (unverifiedNotice !== undefined) diff.unverifiedNotice = unverifiedNotice;
  return diff;
}

export function formatWhatIfDiffMarkdown(diff: WhatIfDiff): string {
  const lines: string[] = ["### What-If Schedule & Cost Diff", "- **Date Shifts:**"];
  let anyDateShift = false;
  for (const key of PROJECT_DATE_KEYS) {
    const b = diff.baselineDates[key];
    const c = diff.candidateDates[key];
    if (b === undefined && c === undefined) continue;
    if (b !== c) {
      anyDateShift = true;
      let deltaTag = "";
      if (b !== undefined && c !== undefined) {
        const d = daysBetween(b, c);
        if (d !== undefined) deltaTag = ` (${d >= 0 ? "+" : ""}${d}d)`;
      }
      lines.push(`  - ${PROJECT_DATE_LABELS[key]}: ${b ?? "none"} -> ${c ?? "none"}${deltaTag}`);
    }
  }
  if (!anyDateShift) lines.push("  - No project dates changed.");

  if (
    diff.baselineGrandTotalMinor !== undefined &&
    diff.candidateGrandTotalMinor !== undefined &&
    diff.grandTotalDeltaMinor !== undefined
  ) {
    const bFmt = formatFeeMoney(
      diff.baselineGrandTotalMinor,
      diff.targetCurrency,
      diff.targetMinorUnitsPerMajor,
    );
    const cFmt = formatFeeMoney(
      diff.candidateGrandTotalMinor,
      diff.targetCurrency,
      diff.targetMinorUnitsPerMajor,
    );
    const delta = diff.grandTotalDeltaMinor;
    const sign = delta > 0 ? "+" : delta < 0 ? "-" : "";
    const dFmt =
      sign +
      formatFeeMoney(Math.abs(delta), diff.targetCurrency, diff.targetMinorUnitsPerMajor);
    lines.push(`- **Cost Delta (${diff.targetCurrency}):** ${bFmt} -> ${cFmt} (${dFmt})`);
    for (const office of Object.keys(diff.officeDeltasMinor).sort()) {
      const od = diff.officeDeltasMinor[office];
      const osign = od > 0 ? "+" : "-";
      const oFmt =
        osign +
        formatFeeMoney(Math.abs(od), diff.targetCurrency, diff.targetMinorUnitsPerMajor);
      lines.push(`  - ${office}: ${oFmt}`);
    }
  }

  lines.push(`- **Legal Cliff Crossings (${diff.cliffCrossings.length}):**`);
  if (diff.cliffCrossings.length === 0) {
    lines.push("  - None.");
  } else {
    for (const c of diff.cliffCrossings) {
      lines.push(
        `  - [${c.severity.toUpperCase()}] ${c.office} (${c.kind}, ${c.direction} @ ${c.cliffDate}): ${c.summary} [Citation: ${c.citation}]`,
      );
    }
  }

  lines.push(`- **Deadline Changes (${diff.deadlineChanges.length}):**`);
  if (diff.deadlineChanges.length === 0) {
    lines.push("  - None.");
  } else {
    for (const ch of diff.deadlineChanges) {
      const dStr =
        ch.deltaDays !== undefined
          ? ` (${ch.deltaDays >= 0 ? "+" : ""}${ch.deltaDays}d)`
          : ch.baselineDate === undefined
            ? " (added)"
            : " (removed)";
      lines.push(
        `  - ${ch.office} · ${ch.title}: ${ch.baselineDate ?? "none"} -> ${ch.candidateDate ?? "none"}${dStr}`,
      );
    }
  }

  if (diff.anomalies.length > 0) {
    lines.push("- **Date Order Warnings:**");
    for (const a of diff.anomalies) lines.push(`  - ${a}`);
  }
  if (diff.unverifiedNotice !== undefined) {
    lines.push(`- **Notice:** ${diff.unverifiedNotice}`);
  }
  return lines.join("\n");
}

export const WhatIfEvaluator = {
  parseShift: parseWhatIfShift,
  applyShift: applyWhatIfShift,
  buildDiff: buildWhatIfDiff,
  formatDiffMarkdown: formatWhatIfDiffMarkdown,
} as const;
