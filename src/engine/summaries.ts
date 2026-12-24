// Topic-oriented summaries, non-overlapping Spend-Gate breakdowns, and shared Markdown/plain-text/HTML
// renderers (Phase A3). Port of PTService SummaryBriefing.swift, SummaryBriefingImpl.swift,
// SummaryRenderImpl.swift, and FeesPlanningActorImpl snapshot mappers.
// Role-neutral vocabulary only; zero floats; pure civil-day math.

import { addDays, isDate } from "./dates.ts";
import { lifecycleStageDisplayNames } from "./entity.ts";
import { minorUnitsPerMajor } from "./fx.ts";
import type { FeesScenarioComparisonRow } from "./scenarios.ts";
import { sha256Hex } from "./sha256.ts";
import type {
  DeadlineTimingNotice,
  DeadlineTimingNoticeGroup,
  EPPostGrantForkSummary,
  EPRouteOptionEstimate,
  FeeFilingRoute,
  FeeKindSubtotals,
  FeePlannerReport,
  FeeStageSubtotals,
  PriorityRestorationAlertSeverity,
  ProjectDeadlinesReport,
  ProjectMilestoneCategory,
} from "./types.ts";

// ---------------------------------------------------------------------------------------------------------------
// Snapshot DTOs (matching PTService FeesPlanningActorImpl.mapPlanSnapshot / mapDeadlinesSnapshot)

export interface FeePlannerLineItem {
  id: string;
  office: string;
  label: string;
  isPreGrant: boolean;
  phaseLabel: string;
  stageKey: string;
  stageLabel: string;
  yearNumber?: number;
  dueDate?: string;
  amountMinor: number;
  currency: string;
  minorUnitsPerMajor: number;
  convertedMinor?: number;
  included: boolean;
  citation: string;
  isUnverified: boolean;
  resolvedEntity: string;
  note?: string;
  sourceURL?: string;
  sourceLabel?: string;
  nominalDate?: string;
  holidayAdjustmentNote?: string;
  holidaySourceURL?: string;
  holidaySourceLabel?: string;
  kindKey: string;
  isExcessSizeSurcharge?: boolean;
}

export interface FeeOfficeSummaryItem {
  office: string;
  resolvedEntity: string;
  currency: string;
  minorUnitsPerMajor: number;
  nativeTotalMinor: number;
  convertedTotalMinor?: number;
  includedLineCount: number;
  isUnverified: boolean;
  scheduleAsOf?: string;
  sourceURL?: string;
  sourceLabel?: string;
  unpricedItems: string[];
  missingInputs: string[];
  stageSubtotalsNative: FeeStageSubtotals;
  stageSubtotalsConverted?: FeeStageSubtotals;
  kindSubtotalsNative: FeeKindSubtotals;
  kindSubtotalsConverted?: FeeKindSubtotals;
  additionalCurrencyTotals?: Record<string, number>;
  nativeIncludedLineCount?: number;
  hasMixedCurrencies?: boolean;
}

export interface FeePlanSnapshot {
  asOf: string;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  lines: FeePlannerLineItem[];
  officeTotals: FeeOfficeSummaryItem[];
  grandTotalConvertedMinor?: number;
  missingFXCurrencies: string[];
  unverifiedOffices: string[];
  filingRouteKey: string;
  filingRouteLabel: string;
  pctISA?: string;
  routeNotes: string[];
  unpricedItems: string[];
  missingInputs: string[];
  stageSubtotals?: FeeStageSubtotals;
  kindSubtotals?: FeeKindSubtotals;
  disclaimer: string;
  holidayNotices: string[];
}

export interface MilestoneItem {
  id: string;
  office: string;
  categoryKey: string;
  categoryTitle: string;
  title: string;
  date: string;
  detail: string;
  citation: string;
  isPreGrant: boolean;
  phaseLabel: string;
  stageKey: string;
  stageLabel: string;
  yearNumber?: number;
  feeMinor?: number;
  currency?: string;
  minorUnitsPerMajor?: number;
  convertedMinor?: number;
  convertedCurrency?: string;
  forkGroup?: string;
  isHypothetical: boolean;
  isPastDue: boolean;
  daysFromAsOf: number;
  manualSource?: string;
  isAmbiguous: boolean;
  ambiguityNote?: string;
  sourceURL?: string;
  sourceLabel?: string;
  nominalDate?: string;
  holidayAdjustmentNote?: string;
  holidaySourceURL?: string;
  holidaySourceLabel?: string;
  windowStartDate?: string;
  windowEndDate?: string;
  triggerEventKey?: string;
  ladderGroup?: string;
  ladderTierKey?: string;
}

export interface GraceAlertItem {
  office: string;
  disclosureDate: string;
  deadlineDate?: string;
  severityKey: string;
  isPlannedDisclosure: boolean;
  isExpired: boolean;
  warning: string;
}

export interface PriorityRestorationAlertItem {
  office: string;
  priorityDate: string;
  filingDate: string;
  severityKey: string;
  severityLabel: string;
  restorationMonths: number;
  standardKey: string;
  standardLabel: string;
  cutoffDate: string;
  message: string;
  sourceURL: string;
  sourceLabel: string;
}

export interface DeadlinesSnapshot {
  planId?: string;
  asOf: string;
  milestones: MilestoneItem[];
  graceAlerts: GraceAlertItem[];
  priorityRestorationAlerts: PriorityRestorationAlertItem[];
  epPostGrantFork?: EPPostGrantForkSummary;
  staleScheduleWarnings: string[];
  unverifiedScheduleWarnings: string[];
  filingRouteKey: string;
  filingRouteLabel: string;
  pctISA?: string;
  routeNotes: string[];
  holidayNotices: string[];
  dateAnomalies?: string[];
  timingNotices?: DeadlineTimingNotice[];
}

export const TIMING_NOTICE_GROUP_HEADINGS: Record<DeadlineTimingNoticeGroup, string> = {
  exam_request: "Examination request timing",
  priority_document: "Priority document timing",
  priority_claim: "Priority claim timing",
  formalities: "Formalities timing",
};

const TIMING_NOTICE_GROUP_ORDER: Record<DeadlineTimingNoticeGroup, number> = {
  exam_request: 0,
  priority_document: 1,
  priority_claim: 2,
  formalities: 3,
};

export interface TimingNoticeSection {
  group: DeadlineTimingNoticeGroup;
  heading: string;
  titledHeading: string;
  items: DeadlineTimingNotice[];
}

export function groupTimingNotices(notices: readonly DeadlineTimingNotice[] | undefined): TimingNoticeSection[] {
  if (!notices || notices.length === 0) return [];
  const buckets = new Map<DeadlineTimingNoticeGroup, DeadlineTimingNotice[]>();
  for (const notice of notices) {
    const list = buckets.get(notice.group);
    if (list) list.push(notice);
    else buckets.set(notice.group, [notice]);
  }
  return [...buckets.entries()]
    .sort((a, b) => TIMING_NOTICE_GROUP_ORDER[a[0]] - TIMING_NOTICE_GROUP_ORDER[b[0]])
    .map(([group, items]) => {
      const heading = TIMING_NOTICE_GROUP_HEADINGS[group] ?? group;
      return { group, heading, titledHeading: `${heading} (${items.length})`, items };
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Summary Types (SummaryBriefing.swift)

export type SummaryTopic =
  | "cost"
  | "strategy"
  | "timeline"
  | "deadlines"
  | "scenarios"
  | "open-items"
  | "executive";

export const SUMMARY_TOPICS: readonly SummaryTopic[] = [
  "cost",
  "strategy",
  "timeline",
  "deadlines",
  "scenarios",
  "open-items",
  "executive",
];

export const SUMMARY_TOPIC_DISPLAY_NAMES: Record<SummaryTopic, string> = {
  cost: "Cost & Spend Gates",
  strategy: "Filing Strategy",
  timeline: "Project Timeline",
  deadlines: "Upcoming Deadlines",
  scenarios: "Scenario Comparison",
  "open-items": "Open Questions & Decisions",
  executive: "Executive Summary",
};

export type SummaryFormat = "md" | "html" | "text" | "json";

export interface SummaryOpenItem {
  id: string;
  anchor: string;
  status: string;
  author?: string;
  body: string;
  visibility: string;
}

export interface SpendGateBucket {
  gateKey: string;
  label: string;
  totalConvertedMinor?: number;
  missingFXCurrencies: string[];
  itemCount: number;
}

export interface SpendGateBreakdown {
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  buckets: SpendGateBucket[];
  grandTotalConvertedMinor?: number;
  unverifiedOffices: string[];
}

export interface SummaryOutput {
  topic: SummaryTopic;
  format: SummaryFormat;
  rendered: string;
  plainText: string;
  markdown: string;
  html: string;
  spendGates?: SpendGateBreakdown;
  shareSafeApplied: boolean;
  unverifiedNotice?: string;
  unverifiedNoticeIncluded: boolean;
  strippedPrivateCount: number;
}

export type SummaryBriefingResult = SummaryOutput;

export interface SummarySection {
  heading?: string;
  lines?: string[];
  bullets?: string[];
  tableHeaders?: string[];
  tableRows?: string[][];
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing & Display Helpers

export function parseSummaryTopic(raw: string): SummaryTopic | undefined {
  const norm = raw.trim().toLowerCase();
  if ((SUMMARY_TOPICS as readonly string[]).includes(norm)) return norm as SummaryTopic;
  switch (norm.replaceAll("_", "").replaceAll("-", "")) {
    case "openitems":
    case "open":
    case "items":
    case "notes":
      return "open-items";
    case "exec":
    case "overview":
      return "executive";
    default:
      return undefined;
  }
}

export function parseSummaryFormat(raw: string): SummaryFormat | undefined {
  const norm = raw.trim().toLowerCase();
  if (norm === "md" || norm === "html" || norm === "text" || norm === "json") return norm;
  if (norm === "markdown") return "md";
  if (norm === "plain" || norm === "plaintext" || norm === "txt") return "text";
  return undefined;
}

const FILING_ROUTE_DISPLAY_NAMES: Record<FeeFilingRoute, string> = {
  direct: "Direct Filing",
  pctNationalPhase: "PCT National / Regional Phase",
};

const MILESTONE_CATEGORY_DISPLAY_NAMES: Record<ProjectMilestoneCategory, string> = {
  gracePeriod: "Grace Period",
  priority: "Priority",
  pctNationalPhase: "PCT National Phase",
  prosecution: "Prosecution",
  divisionalCutoff: "Follow-On / Divisional Cutoff",
  grantValidation: "Grant Validation",
  unitaryPatent: "Unitary Patent",
  postGrantChallenge: "Post-Grant Challenge",
  postGrantRemedy: "Post-Grant Remedy",
  renewal: "Renewals",
  termExpiry: "Term Expiry",
};

export function graceCategoryLabel(raw: string): string {
  switch (raw) {
    case "broad":
      return "Broad";
    case "conditionalDeclaration":
      return "Declaration Required";
    default:
      return "Narrow Exceptions Only";
  }
}

export function milestoneTimingLabel(isPastDue: boolean, daysFromAsOf: number): string {
  if (isPastDue) return `Past due (${daysFromAsOf}d)`;
  if (daysFromAsOf < 0) return `Reference (${-daysFromAsOf}d ago)`;
  return `In ${daysFromAsOf}d`;
}

export function stripLeadingOfficePrefix(text: string, office: string): string {
  const trimmed = text.trim();
  if (office.length === 0 || office === "ALL") return trimmed;
  for (const sep of [": ", " - ", " \u2014 ", " "]) {
    const prefix = office + sep;
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
      return trimmed.slice(prefix.length);
    }
  }
  return trimmed;
}

function splitCamelCase(raw: string): string {
  let out = "";
  let prevLower = false;
  for (const ch of raw) {
    const isUpper = ch >= "A" && ch <= "Z";
    const isLower = ch >= "a" && ch <= "z";
    const isNum = ch >= "0" && ch <= "9";
    if (isUpper && prevLower) out += " ";
    out += ch.toLowerCase();
    prevLower = isLower || isNum;
  }
  return out.trim();
}

function capitalizeWords(raw: string): string {
  return raw.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function humanizeVariableName(name: string): string {
  switch (name) {
    case "sheetCount":
      return "Sheet count";
    case "pageCount":
      return "Page count";
    case "claimCount":
      return "Claim count";
    case "independentCount":
      return "Independent claim count";
    case "hasMultipleDependent":
      return "Multiple dependent claim flag";
    default:
      return capitalizeWords(splitCamelCase(name));
  }
}

function humanizeItemID(itemID: string, office: string): string {
  let core = itemID;
  const lowerOffice = `${office.toLowerCase()}.`;
  if (core.toLowerCase().startsWith(lowerOffice)) {
    core = core.slice(lowerOffice.length);
  }
  return splitCamelCase(core.replaceAll(".", " "));
}

export function formatMissingInputTag(tag: string): string {
  const idx1 = tag.indexOf(":");
  if (idx1 < 0) return tag;
  const idx2 = tag.indexOf(":", idx1 + 1);
  if (idx2 < 0) return tag;
  const office = tag.slice(0, idx1);
  const rawItem = tag.slice(idx1 + 1, idx2);
  const rawVar = tag.slice(idx2 + 1);
  const item = humanizeItemID(rawItem, office);
  const variable = humanizeVariableName(rawVar);
  return item.length === 0 ? `${office}: ${variable}` : `${office}: ${variable} (${item})`;
}

export function formatUnpricedItemTag(tag: string): string {
  const idx = tag.indexOf(":");
  if (idx < 0) return tag;
  const office = tag.slice(0, idx);
  const rawItem = tag.slice(idx + 1);
  const searchIdx = rawItem.lastIndexOf(".search");
  if (searchIdx >= 0) {
    const suffix = rawItem.slice(searchIdx + ".search".length);
    if (suffix.length === 0) return `${office}: International search fee (ISA not selected)`;
    return `${office}: International search fee (ISA/${suffix} not bundled)`;
  }
  const item = humanizeItemID(rawItem, office);
  return item.length === 0 ? tag : `${office}: ${item}`;
}

export function formattedDisclosureGraceLines(alerts: GraceAlertItem[]): string[] {
  const ordered = [...alerts].sort((lhs, rhs) => {
    const lNarrow = lhs.severityKey === "narrowExceptions" ? 0 : 1;
    const rNarrow = rhs.severityKey === "narrowExceptions" ? 0 : 1;
    if (lNarrow !== rNarrow) return lNarrow - rNarrow;
    return lhs.office < rhs.office ? -1 : lhs.office > rhs.office ? 1 : 0;
  });
  return ordered.map((alert) => {
    const body = stripLeadingOfficePrefix(alert.warning, alert.office);
    if (alert.severityKey === "narrowExceptions") {
      if (body.startsWith("No grace period:")) {
        return `${alert.office}: ${body}`;
      }
      return `${alert.office}: Strict novelty / narrow exceptions only \u2014 ${body}`;
    }
    if (alert.deadlineDate !== undefined) {
      const status = alert.isExpired ? " (EXPIRED)" : "";
      const verb = alert.isPlannedDisclosure ? "Fallback grace deadline" : "File by";
      return `${alert.office}: ${verb} ${alert.deadlineDate}${status} \u2014 ${body}`;
    }
    return `${alert.office}: ${body}`;
  });
}

const PRIORITY_SEVERITY_DISPLAY_NAMES: Record<PriorityRestorationAlertSeverity, string> = {
  restorationRequired: "Restoration Required",
  expired: "Priority Expired",
};

const PRIORITY_STANDARD_DISPLAY_NAMES: Record<string, string> = {
  unintentional: "Unintentional",
  dueCare: "Due Care",
  both: "Due Care / Unintentional",
  none: "None (Strict 12m)",
};

export function mapPlanSnapshot(report: FeePlannerReport): FeePlanSnapshot {
  return {
    asOf: report.asOf,
    targetCurrency: report.targetCurrency,
    targetMinorUnitsPerMajor: report.targetMinorUnitsPerMajor,
    lines: report.lines.map((line) => ({
      id: line.id,
      office: line.office,
      label: line.label,
      isPreGrant: line.phase === "preGrant",
      phaseLabel: line.phase === "preGrant" ? "Pre-Grant" : "Post-Grant",
      stageKey: line.stage,
      stageLabel: lifecycleStageDisplayNames[line.stage] ?? line.stage,
      yearNumber: line.yearNumber,
      dueDate: line.dueDate,
      amountMinor: line.amountMinor,
      currency: line.currency,
      minorUnitsPerMajor: line.minorUnitsPerMajor,
      convertedMinor: line.convertedMinor,
      included: line.included,
      citation: line.citation,
      isUnverified: line.isUnverified,
      resolvedEntity: line.resolvedEntity,
      note: line.note,
      sourceURL: line.sourceURL,
      sourceLabel: line.sourceLabel,
      nominalDate: line.nominalDate,
      holidayAdjustmentNote: line.holidayAdjustmentNote,
      holidaySourceURL: line.holidaySourceURL,
      holidaySourceLabel: line.holidaySourceLabel,
      kindKey: line.kind,
      ...(line.isExcessSizeSurcharge === true ? { isExcessSizeSurcharge: true } : {}),
    })),
    officeTotals: report.officeTotals.map((t) => ({
      office: t.office,
      resolvedEntity: t.resolvedEntity,
      currency: t.currency,
      minorUnitsPerMajor: t.minorUnitsPerMajor,
      nativeTotalMinor: t.nativeTotalMinor,
      convertedTotalMinor: t.convertedTotalMinor,
      includedLineCount: t.includedLineCount,
      isUnverified: t.isUnverified,
      scheduleAsOf: t.scheduleAsOf,
      sourceURL: t.sourceURL,
      sourceLabel: t.sourceLabel,
      unpricedItems: t.unpricedItems,
      missingInputs: t.missingInputs,
      stageSubtotalsNative: t.stageSubtotalsNative,
      stageSubtotalsConverted: t.stageSubtotalsConverted,
      kindSubtotalsNative: t.kindSubtotalsNative,
      kindSubtotalsConverted: t.kindSubtotalsConverted,
      ...(t.additionalCurrencyTotals !== undefined ? { additionalCurrencyTotals: t.additionalCurrencyTotals } : {}),
      ...(t.nativeIncludedLineCount !== undefined ? { nativeIncludedLineCount: t.nativeIncludedLineCount } : {}),
      ...(t.hasMixedCurrencies !== undefined ? { hasMixedCurrencies: t.hasMixedCurrencies } : {}),
    })),
    grandTotalConvertedMinor: report.grandTotalConvertedMinor,
    missingFXCurrencies: report.missingFXCurrencies,
    unverifiedOffices: report.unverifiedOffices,
    filingRouteKey: report.filingRoute,
    filingRouteLabel: FILING_ROUTE_DISPLAY_NAMES[report.filingRoute] ?? report.filingRoute,
    pctISA: report.pctISA,
    routeNotes: report.routeNotes,
    unpricedItems: report.unpricedItems,
    missingInputs: report.missingInputs,
    stageSubtotals: report.stageSubtotals,
    kindSubtotals: report.kindSubtotals,
    disclaimer: report.disclaimer,
    holidayNotices: report.holidayNotices ?? [],
  };
}

export function mapDeadlinesSnapshot(report: ProjectDeadlinesReport & { planId?: string }): DeadlinesSnapshot {
  const rawPlanId = (report as { planId?: unknown }).planId;
  const trimmedPlanId = typeof rawPlanId === "string" ? rawPlanId.trim() : "";
  return {
    ...(trimmedPlanId.length > 0 ? { planId: trimmedPlanId } : {}),
    asOf: report.asOf,
    milestones: report.milestones.map((m) => ({
      id: m.id,
      office: m.office,
      categoryKey: m.category,
      categoryTitle: MILESTONE_CATEGORY_DISPLAY_NAMES[m.category] ?? m.category,
      title: m.title,
      date: m.date,
      detail: m.detail,
      citation: m.citation,
      isPreGrant: m.phase === "preGrant",
      phaseLabel: m.phase === "preGrant" ? "Pre-Grant" : "Post-Grant",
      stageKey: m.stage,
      stageLabel: lifecycleStageDisplayNames[m.stage] ?? m.stage,
      yearNumber: m.yearNumber,
      feeMinor: m.feeMinor,
      currency: m.currency,
      minorUnitsPerMajor: m.minorUnitsPerMajor,
      convertedMinor: m.convertedMinor,
      convertedCurrency: m.convertedCurrency,
      forkGroup: m.forkGroup,
      isHypothetical: m.isHypothetical,
      isPastDue: m.isPastDue,
      daysFromAsOf: m.daysFromAsOf,
      manualSource: m.manualSource,
      isAmbiguous: m.clarity === "conditionalOrAmbiguous",
      ambiguityNote: m.ambiguityNote,
      sourceURL: m.sourceURL,
      sourceLabel: m.sourceLabel,
      nominalDate: m.nominalDate,
      holidayAdjustmentNote: m.holidayAdjustmentNote,
      holidaySourceURL: m.holidaySourceURL,
      holidaySourceLabel: m.holidaySourceLabel,
      windowStartDate: m.windowStartDate,
      windowEndDate: m.windowEndDate,
      triggerEventKey: m.triggerEventKey,
      ladderGroup: m.ladderGroup,
      ladderTierKey: m.ladderTier,
    })),
    graceAlerts: report.graceAlerts.map((g) => ({
      office: g.office,
      disclosureDate: g.disclosureDate,
      deadlineDate: g.deadlineDate,
      severityKey: g.severity,
      isPlannedDisclosure: g.isPlannedDisclosure,
      isExpired: g.isExpired,
      warning: g.warning,
    })),
    priorityRestorationAlerts: report.priorityRestorationAlerts.map((a) => ({
      office: a.office,
      priorityDate: a.priorityDate,
      filingDate: a.filingDate,
      severityKey: a.severity,
      severityLabel: PRIORITY_SEVERITY_DISPLAY_NAMES[a.severity] ?? a.severity,
      restorationMonths: a.restorationMonths,
      standardKey: a.standard,
      standardLabel: PRIORITY_STANDARD_DISPLAY_NAMES[a.standard] ?? a.standard,
      cutoffDate: a.cutoffDate,
      message: a.message.replaceAll("\u2014", ","),
      sourceURL: a.sourceURL,
      sourceLabel: a.sourceLabel,
    })),
    epPostGrantFork: report.epPostGrantFork,
    staleScheduleWarnings: report.staleScheduleWarnings,
    unverifiedScheduleWarnings: report.unverifiedScheduleWarnings,
    filingRouteKey: report.filingRoute,
    filingRouteLabel: FILING_ROUTE_DISPLAY_NAMES[report.filingRoute] ?? report.filingRoute,
    pctISA: report.pctISA,
    routeNotes: report.routeNotes,
    holidayNotices: report.holidayNotices ?? [],
    dateAnomalies: report.dateAnomalies ?? [],
    timingNotices: report.timingNotices ?? [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Formatting, Escaping, Notices & Open-Item Filtering (SummaryRenderImpl.swift + FeeBlocksImpl.money)

/** Exact port of Swift `FeeBlocksImpl.money(_:_:_:)`: `"USD 1,234.00"` or `"JPY 150,000"`. */
export function formatFeeMoney(minor: number, currency: string, minorUnitsPerMajor: number): string {
  const sign = minor < 0 ? "-" : "";
  const value = Math.abs(Math.trunc(minor));
  const per = Math.max(Math.trunc(minorUnitsPerMajor), 1);
  const major = Math.floor(value / per);
  let digits = String(major);
  let grouped = "";
  while (digits.length > 3) {
    grouped = "," + digits.slice(-3) + grouped;
    digits = digits.slice(0, -3);
  }
  grouped = digits + grouped;
  if (per <= 1) return `${currency} ${sign}${grouped}`;
  const places = String(per - 1).length;
  const fraction = String(value % per).padStart(places, "0");
  return `${currency} ${sign}${grouped}.${fraction}`;
}

export function formatOfficeNativeTotals(item: {
  currency: string;
  minorUnitsPerMajor: number;
  nativeTotalMinor: number;
  additionalCurrencyTotals?: Record<string, number>;
  nativeIncludedLineCount?: number;
}): string {
  const extraEntries = Object.entries(item.additionalCurrencyTotals ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (extraEntries.length === 0) {
    return formatFeeMoney(item.nativeTotalMinor, item.currency, item.minorUnitsPerMajor);
  }
  const extraParts = extraEntries.map(([cur, minor]) =>
    formatFeeMoney(minor, cur, minorUnitsPerMajor(cur) ?? 100),
  );
  if (item.nativeIncludedLineCount === 0 && item.nativeTotalMinor === 0) {
    return extraParts.join(" + ");
  }
  return [
    formatFeeMoney(item.nativeTotalMinor, item.currency, item.minorUnitsPerMajor),
    ...extraParts,
  ].join(" + ");
}

export function escapeSummaryHTML(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildUnverifiedNotice(
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
): string | undefined {
  const offices: string[] = [];
  const seen = new Set<string>();
  for (const off of plan?.unverifiedOffices ?? []) {
    const u = off.toUpperCase();
    if (!seen.has(u)) {
      seen.add(u);
      offices.push(u);
    }
  }
  const warnings = deadlines?.unverifiedScheduleWarnings ?? [];
  if (offices.length === 0 && warnings.length === 0) return undefined;
  if (offices.length > 0) {
    return (
      `Estimate notice: Unverified fee or deadline schedules (${offices.join(", ")}) ` +
      "are included for planning estimates only. Confirm current official amounts and statutory dates " +
      "against official office publications before acting."
    );
  }
  return (
    "Estimate notice: One or more active jurisdiction schedules are unverified and provided for " +
    "planning estimates only. Confirm current official amounts and statutory dates against official " +
    "office publications before acting."
  );
}

export function filterOpenItems(
  items: SummaryOpenItem[],
  includePrivate: boolean,
  redactNoteText: boolean,
): { visible: SummaryOpenItem[]; strippedPrivateCount: number } {
  const visible: SummaryOpenItem[] = [];
  let stripped = 0;
  for (const item of items) {
    const isPrivate = item.visibility.trim().toLowerCase() === "private";
    if (isPrivate && !includePrivate) {
      stripped += 1;
      continue;
    }
    if (redactNoteText) {
      const hash = sha256Hex(item.body).slice(0, 12);
      visible.push({
        ...item,
        body: `[redacted; pass --show-text] (sha256: ${hash})`,
      });
    } else {
      visible.push(item);
    }
  }
  return { visible, strippedPrivateCount: stripped };
}

/** Parses raw JSON text of a notes file (array or envelope with `annotations` / `openItems`), enforcing 2 MB / 2,000 cap. */
export function parseOpenItemsJSON(text: string): SummaryOpenItem[] {
  if (new TextEncoder().encode(text).length > 2_097_152) {
    throw new Error("notes file exceeds 2 MB limit");
  }
  const parsed: unknown = JSON.parse(text);
  let arr: unknown;
  if (Array.isArray(parsed)) {
    arr = parsed;
  } else if (parsed !== null && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    arr = obj.annotations ?? obj.openItems;
  }
  if (!Array.isArray(arr)) {
    throw new Error("notes file must be a JSON array or envelope with 'annotations'/'openItems'");
  }
  if (arr.length > 2_000) {
    throw new Error("notes file exceeds 2,000 item limit");
  }
  return arr.map((raw) => {
    if (raw === null || typeof raw !== "object") {
      throw new Error("notes file must be a JSON array or envelope with 'annotations'/'openItems'");
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.anchor !== "string" || typeof r.body !== "string") {
      throw new Error("notes file must be a JSON array or envelope with 'annotations'/'openItems'");
    }
    return {
      id: r.id,
      anchor: r.anchor,
      status: typeof r.status === "string" ? r.status : "open",
      author: typeof r.author === "string" ? r.author : undefined,
      body: r.body,
      visibility: typeof r.visibility === "string" ? r.visibility : "shared",
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Shared Renderers (SummaryRenderImpl.swift)

export function renderMarkdownSections(title: string, sections: SummarySection[]): string {
  const out: string[] = [`# ${title}`];
  for (const section of sections) {
    out.push("");
    if (section.heading !== undefined) out.push(`## ${section.heading}`);
    for (const line of section.lines ?? []) out.push(line);
    for (const bullet of section.bullets ?? []) out.push(`- ${bullet}`);
    const headers = section.tableHeaders ?? [];
    const rows = section.tableRows ?? [];
    if (headers.length > 0 && rows.length > 0) {
      out.push("");
      out.push(`| ${headers.join(" | ")} |`);
      out.push(`| ${headers.map(() => "---").join(" | ")} |`);
      for (const row of rows) {
        const escaped = row.map((cell) => cell.replaceAll("|", "\\|"));
        out.push(`| ${escaped.join(" | ")} |`);
      }
    }
  }
  return out.join("\n");
}

export function renderPlainTextSections(title: string | undefined, sections: SummarySection[]): string {
  const out: string[] = [];
  if (title !== undefined) {
    out.push(title);
    out.push("=".repeat(Math.min(title.length, 72)));
  }
  for (let idx = 0; idx < sections.length; idx++) {
    const section = sections[idx];
    if (title !== undefined || idx > 0) out.push("");
    if (section.heading !== undefined) {
      out.push(section.heading);
      out.push("-".repeat(Math.min(section.heading.length, 60)));
    }
    for (const line of section.lines ?? []) out.push(line);
    for (const bullet of section.bullets ?? []) out.push(`* ${bullet}`);
    const headers = section.tableHeaders ?? [];
    const rows = section.tableRows ?? [];
    if (headers.length > 0 && rows.length > 0) {
      out.push(headers.join(" | "));
      for (const row of rows) out.push(row.join(" | "));
    }
  }
  return out.join("\n");
}

export function renderHTMLSections(
  title: string,
  sections: SummarySection[],
  compactTitle = false,
): string {
  const esc = escapeSummaryHTML;
  const wrapperTag = compactTitle ? "div" : "section";
  const titleHTML = compactTitle
    ? `<p style="font-weight:600;font-size:15px;margin:0 0 10px 0;">${esc(title)}</p>`
    : `<h1 style="font-size:18px;margin:0 0 12px 0;">${esc(title)}</h1>`;
  const headingTag = compactTitle ? "h3" : "h2";
  const headingStyle = compactTitle
    ? "font-size:14px;margin:12px 0 4px 0;"
    : "font-size:15px;margin:14px 0 6px 0;";

  const out: string[] = [
    `<${wrapperTag} style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;color:#1d1d1f;">`,
    titleHTML,
  ];
  for (const section of sections) {
    if (section.heading !== undefined) {
      out.push(`<${headingTag} style="${headingStyle}">${esc(section.heading)}</${headingTag}>`);
    }
    for (const line of section.lines ?? []) {
      out.push(`<p style="margin:4px 0;">${esc(line)}</p>`);
    }
    const bullets = section.bullets ?? [];
    if (bullets.length > 0) {
      out.push('<ul style="margin:4px 0 8px 18px;padding:0;">');
      for (const bullet of bullets) out.push(`<li>${esc(bullet)}</li>`);
      out.push("</ul>");
    }
    const headers = section.tableHeaders ?? [];
    const rows = section.tableRows ?? [];
    if (headers.length > 0 && rows.length > 0) {
      out.push(
        '<table style="border-collapse:collapse;width:100%;margin:8px 0;font-size:13px;"><thead><tr>' +
          headers
            .map(
              (h) =>
                `<th style="border:1px solid #d2d2d7;padding:6px 8px;text-align:left;background:#f5f5f7;">${esc(h)}</th>`,
            )
            .join("") +
          "</tr></thead><tbody>",
      );
      for (const row of rows) {
        out.push(
          "<tr>" +
            row
              .map((cell) => `<td style="border:1px solid #d2d2d7;padding:6px 8px;">${esc(cell)}</td>`)
              .join("") +
            "</tr>",
        );
      }
      out.push("</tbody></table>");
    }
  }
  out.push(`</${wrapperTag}>`);
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Spend-Gate Breakdown (SummaryBriefingImpl.swift)

const GATE_ORDER: readonly { key: string; label: string }[] = [
  { key: "now", label: "Due Now / Filing" },
  { key: "year1", label: "Upcoming Year-1 Filing" },
  { key: "npe30m", label: "30-Month National Phase Entry" },
  { key: "prosecution", label: "Examination & Pre-Grant Maintenance" },
  { key: "grant", label: "Allowance, Grant & Validation" },
  { key: "postGrant", label: "Post-Grant Maintenance & Remedies" },
];

function gateKeyForLine(line: FeePlannerLineItem, nowCutoffISO: string | undefined): string {
  switch (line.stageKey) {
    case "firstFiling": {
      if (line.dueDate === undefined || !isDate(line.dueDate) || nowCutoffISO === undefined) {
        return "now";
      }
      return line.dueDate <= nowCutoffISO ? "now" : "year1";
    }
    case "nationalPhase":
      return "npe30m";
    case "examination":
      if (line.dueDate !== undefined && isDate(line.dueDate) && nowCutoffISO !== undefined && line.dueDate <= nowCutoffISO) {
        return "now";
      }
      return "prosecution";
    case "grant":
      return "grant";
    case "maintenance":
      return line.isPreGrant ? "prosecution" : "postGrant";
    case "postGrantRemedy":
      return "postGrant";
    default:
      return line.isPreGrant ? "prosecution" : "postGrant";
  }
}

function isFeePlannerReport(input: FeePlanSnapshot | FeePlannerReport): input is FeePlannerReport {
  return "filingRoute" in input;
}

function isProjectDeadlinesReport(
  input: DeadlinesSnapshot | ProjectDeadlinesReport,
): input is ProjectDeadlinesReport {
  return "filingRoute" in input;
}

export function spendGateBreakdown(
  planInput: FeePlanSnapshot | FeePlannerReport,
  asOf?: string,
): SpendGateBreakdown {
  const plan = isFeePlannerReport(planInput) ? mapPlanSnapshot(planInput) : planInput;
  const effectiveAsOf = asOf ?? plan.asOf;
  const nowCutoffISO = isDate(effectiveAsOf) ? addDays(effectiveAsOf, 30) : undefined;

  const bucketItems: Record<string, FeePlannerLineItem[]> = {};
  for (const spec of GATE_ORDER) bucketItems[spec.key] = [];

  for (const line of plan.lines) {
    if (!line.included) continue;
    const key = gateKeyForLine(line, nowCutoffISO);
    (bucketItems[key] ??= []).push(line);
  }

  const buckets: SpendGateBucket[] = [];
  let allConverted = true;
  let grandSum = 0;

  for (const spec of GATE_ORDER) {
    const items = bucketItems[spec.key] ?? [];
    const missingFX = new Set<string>();
    let sum = 0;
    for (const item of items) {
      if (item.convertedMinor !== undefined) {
        sum += item.convertedMinor;
      } else {
        missingFX.add(item.currency);
      }
    }
    const total = missingFX.size === 0 ? sum : undefined;
    if (total !== undefined) {
      grandSum += total;
    } else {
      allConverted = false;
    }
    const bucket: SpendGateBucket = {
      gateKey: spec.key,
      label: spec.label,
      missingFXCurrencies: [...missingFX].sort(),
      itemCount: items.length,
    };
    if (total !== undefined) bucket.totalConvertedMinor = total;
    buckets.push(bucket);
  }

  const result: SpendGateBreakdown = {
    targetCurrency: plan.targetCurrency,
    targetMinorUnitsPerMajor: plan.targetMinorUnitsPerMajor,
    buckets,
    unverifiedOffices: plan.unverifiedOffices,
  };
  if (allConverted) result.grandTotalConvertedMinor = grandSum;
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Topic Summary Builder (SummaryBriefingImpl.swift)

function compareMilestones(a: MilestoneItem, b: MilestoneItem): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.office !== b.office) return a.office < b.office ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function buildCostSections(
  plan: FeePlanSnapshot | undefined,
  gates: SpendGateBreakdown | undefined,
): SummarySection[] {
  if (!plan) return [{ heading: "Cost Overview", lines: ["No fee plan data provided."] }];
  const sections: SummarySection[] = [];
  const offices = plan.officeTotals.map((t) => t.office).join(", ");
  const overviewLines = [
    `Jurisdictions: ${offices.length === 0 ? "None" : offices} (${plan.filingRouteLabel}).`,
  ];
  if (plan.grandTotalConvertedMinor !== undefined) {
    overviewLines.push(
      `Estimated Total: ${formatFeeMoney(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}.`,
    );
  } else {
    overviewLines.push(
      `Estimated Total (${plan.targetCurrency}): FX rates needed for ${plan.missingFXCurrencies.join(", ")}.`,
    );
  }
  if (plan.kindSubtotals) {
    const off = formatFeeMoney(
      plan.kindSubtotals.official,
      plan.targetCurrency,
      plan.targetMinorUnitsPerMajor,
    );
    const prof = formatFeeMoney(
      plan.kindSubtotals.attorney,
      plan.targetCurrency,
      plan.targetMinorUnitsPerMajor,
    );
    const trans = formatFeeMoney(
      plan.kindSubtotals.translation,
      plan.targetCurrency,
      plan.targetMinorUnitsPerMajor,
    );
    overviewLines.push(
      `Cost Composition: Official ${off} | Professional Services ${prof} | Translation ${trans}.`,
    );
  }
  sections.push({ heading: "Cost Overview", lines: overviewLines });

  if (gates) {
    const rows = gates.buckets.map((b) => {
      const amt =
        b.totalConvertedMinor !== undefined
          ? formatFeeMoney(b.totalConvertedMinor, gates.targetCurrency, gates.targetMinorUnitsPerMajor)
          : `FX needed (${b.missingFXCurrencies.join(", ")})`;
      return [b.label, String(b.itemCount), amt];
    });
    sections.push({
      heading: "Spend-Gate Breakdown",
      tableHeaders: ["Gate", "Items", `Total (${gates.targetCurrency})`],
      tableRows: rows,
    });
  }

  if (plan.officeTotals.length > 0) {
    const rows = plan.officeTotals.map((item) => {
      const native = formatOfficeNativeTotals(item);
      const converted =
        item.convertedTotalMinor !== undefined
          ? formatFeeMoney(item.convertedTotalMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)
          : "FX needed";
      return [item.office, item.resolvedEntity, String(item.includedLineCount), native, converted];
    });
    sections.push({
      heading: "Per-Office Subtotals",
      tableHeaders: ["Office", "Entity", "Items", "Native Total", `Converted (${plan.targetCurrency})`],
      tableRows: rows,
    });
  }

  if (plan.unpricedItems.length > 0 || plan.missingInputs.length > 0) {
    const bullets: string[] = [];
    if (plan.unpricedItems.length > 0) {
      bullets.push(`Unpriced items: ${plan.unpricedItems.map(formatUnpricedItemTag).join(", ")}`);
    }
    if (plan.missingInputs.length > 0) {
      bullets.push(`Missing inputs: ${plan.missingInputs.map(formatMissingInputTag).join(", ")}`);
    }
    sections.push({ heading: "Caveats", bullets });
  }
  return sections;
}

function buildStrategySections(
  plan: FeePlanSnapshot | undefined,
  deadlines: DeadlinesSnapshot | undefined,
  epRoutes: EPRouteOptionEstimate[],
): SummarySection[] {
  const sections: SummarySection[] = [];
  const offices =
    plan !== undefined
      ? plan.officeTotals.map((t) => t.office)
      : [...new Set((deadlines?.milestones ?? []).map((m) => m.office))].sort();
  const routeLabel = plan?.filingRouteLabel ?? deadlines?.filingRouteLabel ?? "Direct";
  const isa = plan?.pctISA ?? deadlines?.pctISA;
  const lines = [
    `Jurisdictions (${offices.length}): ${offices.length === 0 ? "None" : offices.join(", ")}.`,
    `Filing Route: ${routeLabel}${isa !== undefined ? ` (ISA: ${isa})` : ""}.`,
  ];
  const seenNotes = new Set<string>();
  const uniqueNotes: string[] = [];
  for (const n of [...(plan?.routeNotes ?? []), ...(deadlines?.routeNotes ?? [])]) {
    if (n.length > 0 && !seenNotes.has(n)) {
      seenNotes.add(n);
      uniqueNotes.push(n);
    }
  }
  sections.push({ heading: "Filing Route & Footprint", lines, bullets: uniqueNotes });

  if (epRoutes.length > 0) {
    const rows = epRoutes.map((est) => {
      const total =
        est.grandTotalMinor !== undefined
          ? formatFeeMoney(est.grandTotalMinor, est.targetCurrency, est.targetMinorUnitsPerMajor)
          : est.missingFXCurrencies.length === 0
            ? "Grant date needed"
            : "FX needed";
      const status =
        est.statusNote ??
        (est.isRecommended ? "Covers all selected states" : est.isAllowed ? "Available" : "Unavailable");
      return [est.title, status, total, est.detail];
    });
    sections.push({
      heading: "EP Post-Grant Options",
      lines: ["Totals below reflect the whole-plan estimate across all selected jurisdictions."],
      tableHeaders: ["Option", "Status", "Whole-Plan Total", "Detail"],
      tableRows: rows,
    });
  } else if (deadlines?.epPostGrantFork) {
    const fork = deadlines.epPostGrantFork;
    const bullets = [
      `Grant date: ${fork.grantDate}; Classic validation deadline: ${fork.classicValidationDeadline}`,
    ];
    if (fork.unitaryRequestDeadline !== undefined) {
      bullets.push(`Unitary Patent request deadline: ${fork.unitaryRequestDeadline}`);
    }
    if (fork.upCumulative20YearEUR !== undefined) {
      bullets.push(`Unitary Patent 20-year renewals: ${formatFeeMoney(fork.upCumulative20YearEUR, "EUR", 100)}`);
    }
    if (fork.classicCumulative20YearEUR !== undefined) {
      bullets.push(
        `Classic Validation 20-year renewals: ${formatFeeMoney(fork.classicCumulative20YearEUR, "EUR", 100)}`,
      );
    }
    sections.push({ heading: "EP Post-Grant Fork", bullets });
  }

  if (deadlines) {
    const riskBullets = [
      ...(deadlines.dateAnomalies ?? []).map((a) => `Date warning: ${a}`),
      ...deadlines.graceAlerts.map((a) => {
        const isNarrow = a.severityKey === "narrowExceptions";
        const due = !isNarrow && a.deadlineDate !== undefined ? ` (deadline ${a.deadlineDate})` : "";
        const expiredTag = !isNarrow && a.isExpired ? " [EXPIRED]" : "";
        const cat = graceCategoryLabel(a.severityKey);
        const body = stripLeadingOfficePrefix(a.warning, a.office);
        return `Grace [${a.office}, ${cat}]${due}${expiredTag}: ${body}`;
      }),
      ...deadlines.priorityRestorationAlerts.map((a) => {
        const body = stripLeadingOfficePrefix(a.message, a.office);
        return `Priority [${a.office}, ${a.severityLabel}] cutoff ${a.cutoffDate}: ${body}`;
      }),
    ];
    if (riskBullets.length > 0) {
      sections.push({ heading: "Novelty & Priority Considerations", bullets: riskBullets });
    }
    for (const group of groupTimingNotices(deadlines.timingNotices)) {
      sections.push({ heading: group.heading, bullets: group.items.map((i) => i.message) });
    }
  }
  return sections;
}

function buildTimelineSections(deadlines: DeadlinesSnapshot | undefined): SummarySection[] {
  if (!deadlines) return [{ heading: "Project Timeline", lines: ["No deadlines snapshot provided."] }];
  const sorted = [...deadlines.milestones].sort(compareMilestones);
  const pastCount = sorted.filter((m) => m.isPastDue).length;
  const sections: SummarySection[] = [
    {
      heading: "Timeline Overview",
      lines: [
        `Total milestones: ${sorted.length} (${sorted.length - pastCount} upcoming, ${pastCount} past due).`,
      ],
    },
  ];
  if (sorted.length > 0) {
    const rows = sorted.map((m) => {
      const status = milestoneTimingLabel(m.isPastDue, m.daysFromAsOf);
      const windowText =
        m.windowStartDate !== undefined && m.windowEndDate !== undefined
          ? `Window ${m.windowStartDate}..${m.windowEndDate}`
          : undefined;
      const note = [m.holidayAdjustmentNote, windowText].filter((x): x is string => x !== undefined).join("; ");
      return [m.date, m.office, m.stageLabel, m.title, status, note];
    });
    sections.push({
      heading: "Chronological Milestones",
      tableHeaders: ["Date", "Office", "Stage", "Milestone", "Timing", "Notes"],
      tableRows: rows,
    });
  }
  return sections;
}

function buildDeadlinesSections(deadlines: DeadlinesSnapshot | undefined): SummarySection[] {
  if (!deadlines) return [{ heading: "Deadlines", lines: ["No deadlines snapshot provided."] }];
  const sections: SummarySection[] = [];
  const sorted = [...deadlines.milestones].sort(compareMilestones);
  const overdue = sorted.filter((m) => m.isPastDue).length;
  const upcoming90 = sorted.filter((m) => !m.isPastDue && m.daysFromAsOf >= 0 && m.daysFromAsOf <= 90).length;
  sections.push({
    heading: "Deadlines Status",
    lines: [`Overdue: ${overdue} | Due within 90 days: ${upcoming90} | Total tracked: ${sorted.length}.`],
  });
  if (sorted.length > 0) {
    const rows = sorted.map((m) => {
      const feeText =
        m.feeMinor !== undefined && m.currency !== undefined
          ? formatFeeMoney(m.feeMinor, m.currency, m.minorUnitsPerMajor ?? 100)
          : "-";
      return [m.date, m.office, m.categoryTitle, m.title, feeText, m.citation];
    });
    sections.push({
      heading: "Deadline Schedule",
      tableHeaders: ["Date", "Office", "Category", "Milestone", "Fee", "Citation"],
      tableRows: rows,
    });
  }
  const alertBullets = [
    ...(deadlines.dateAnomalies ?? []).map((a) => `Date warning: ${a}`),
    ...deadlines.graceAlerts.map((a) => `Grace [${a.office}]: ${stripLeadingOfficePrefix(a.warning, a.office)}`),
    ...deadlines.priorityRestorationAlerts.map(
      (a) => `Priority [${a.office}]: ${stripLeadingOfficePrefix(a.message, a.office)}`,
    ),
    ...deadlines.staleScheduleWarnings.map((w) => `Schedule notice: ${w}`),
    ...deadlines.holidayNotices.map((n) => `Holiday notice: ${n}`),
  ];
  if (alertBullets.length > 0) {
    sections.push({ heading: "Alerts & Notices", bullets: alertBullets });
  }
  const seenEvents = new Set<string>();
  const eventBullets: string[] = [];
  for (const m of sorted) {
    if (!m.triggerEventKey || seenEvents.has(m.triggerEventKey)) continue;
    seenEvents.add(m.triggerEventKey);
    const evDate = m.windowStartDate ?? m.date;
    eventBullets.push(`${m.office} ${m.triggerEventKey}: ${evDate}`);
  }
  if (eventBullets.length > 0) {
    sections.push({ heading: "Active Prosecution Events", bullets: eventBullets });
  }
  for (const group of groupTimingNotices(deadlines.timingNotices)) {
    sections.push({ heading: group.heading, bullets: group.items.map((i) => i.message) });
  }
  return sections;
}

function buildScenarioSections(scenarios: FeesScenarioComparisonRow[]): SummarySection[] {
  if (scenarios.length === 0) {
    return [
      {
        heading: "Scenario Comparison",
        lines: ["No scenarios evaluated. Select scenario presets or add custom scenarios to compare."],
      },
    ];
  }
  const targetCurr = scenarios[0].targetCurrency;
  const minorUnits = scenarios[0].targetMinorUnitsPerMajor;
  const summaryLines = [`Compared ${scenarios.length} jurisdiction scenarios in ${targetCurr}.`];
  const priced: [string, number][] = [];
  for (const row of scenarios) {
    if (row.grandTotalMinor !== undefined) priced.push([row.name, row.grandTotalMinor]);
  }
  if (priced.length > 0) {
    let lo = priced[0];
    let hi = priced[0];
    for (let i = 1; i < priced.length; i++) {
      if (priced[i][1] < lo[1]) lo = priced[i];
      if (priced[i][1] > hi[1]) hi = priced[i];
    }
    if (lo[0] !== hi[0]) {
      summaryLines.push(
        `Range: ${lo[0]} (${formatFeeMoney(lo[1], targetCurr, minorUnits)}) to ${hi[0]} (${formatFeeMoney(hi[1], targetCurr, minorUnits)}), ` +
          `spread ${formatFeeMoney(hi[1] - lo[1], targetCurr, minorUnits)}.`,
      );
    }
  }
  const rows = scenarios.map((row) => {
    const total =
      row.grandTotalMinor !== undefined
        ? formatFeeMoney(row.grandTotalMinor, row.targetCurrency, row.targetMinorUnitsPerMajor)
        : `FX needed (${row.missingFXCurrencies.join(", ")})`;
    return [row.name, row.offices.join(", "), String(row.translationRequiredCount), total];
  });
  return [
    {
      heading: "Scenario Comparison",
      lines: summaryLines,
      tableHeaders: ["Scenario", "Offices", "Translations", `Total (${targetCurr})`],
      tableRows: rows,
    },
  ];
}

function buildOpenItemSections(
  items: SummaryOpenItem[],
  strippedPrivateCount: number,
): SummarySection[] {
  const lines: string[] = [];
  if (items.length === 0) {
    lines.push("No open items recorded.");
  } else {
    const counts: Record<string, number> = {};
    for (const item of items) {
      const k = item.status.toLowerCase();
      counts[k] = (counts[k] ?? 0) + 1;
    }
    const breakdown = Object.keys(counts)
      .sort()
      .map((k) => `${k}: ${counts[k]}`)
      .join(", ");
    lines.push(`Items: ${items.length} (${breakdown}).`);
  }
  // Privacy (Round 2 §1): never disclose stripped private note count in Share-Safe rendered text.
  void strippedPrivateCount;
  const bullets = items.map((item) => {
    const authorPart = item.author !== undefined ? ` (${item.author})` : "";
    return `[${item.status}] ${item.anchor}${authorPart}: ${item.body}`;
  });
  return [{ heading: "Open Questions & Decisions", lines, bullets }];
}

function buildExecutiveSections(
  plan: FeePlanSnapshot | undefined,
  deadlines: DeadlinesSnapshot | undefined,
  gates: SpendGateBreakdown | undefined,
  scenarios: FeesScenarioComparisonRow[],
  openItems: SummaryOpenItem[],
  strippedPrivateCount: number,
): SummarySection[] {
  const sections: SummarySection[] = [];
  const overview: string[] = [];
  if (plan) {
    const offices = plan.officeTotals.map((t) => t.office).join(", ");
    overview.push(`Jurisdictions: ${offices} | Route: ${plan.filingRouteLabel}.`);
    if (plan.grandTotalConvertedMinor !== undefined) {
      overview.push(
        `Estimated Total: ${formatFeeMoney(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}.`,
      );
    } else {
      overview.push(
        `Estimated Total (${plan.targetCurrency}): FX needed for ${plan.missingFXCurrencies.join(", ")}.`,
      );
    }
  }
  if (deadlines) {
    const overdue = deadlines.milestones.filter((m) => m.isPastDue).length;
    overview.push(`Milestones tracked: ${deadlines.milestones.length} (overdue: ${overdue}).`);
  }
  if (scenarios.length > 0) overview.push(`Scenarios compared: ${scenarios.length}.`);
  if (openItems.length > 0) {
    overview.push(`Open items: ${openItems.length}.`);
  }
  void strippedPrivateCount;
  if (plan && plan.unpricedItems.length > 0) {
    const formatted = plan.unpricedItems.map(formatUnpricedItemTag).join("; ");
    overview.push(`Unpriced fee items (${plan.unpricedItems.length}, omitted from totals): ${formatted}.`);
  }
  sections.push({ heading: "Overview", lines: overview.length === 0 ? ["No plan data."] : overview });

  if (gates) {
    const active = gates.buckets.filter((b) => b.itemCount > 0);
    if (active.length > 0) {
      const rows = active.map((b) => {
        const amt =
          b.totalConvertedMinor !== undefined
            ? formatFeeMoney(b.totalConvertedMinor, gates.targetCurrency, gates.targetMinorUnitsPerMajor)
            : "FX needed";
        return [b.label, String(b.itemCount), amt];
      });
      sections.push({
        heading: "Spend Gates",
        tableHeaders: ["Gate", "Items", `Total (${gates.targetCurrency})`],
        tableRows: rows,
      });
    }
  }

  if (deadlines) {
    if ((deadlines.dateAnomalies?.length ?? 0) > 0) {
      sections.push({
        heading: "Date-Order Warnings",
        bullets: deadlines.dateAnomalies!,
      });
    }
    for (const group of groupTimingNotices(deadlines.timingNotices)) {
      sections.push({ heading: group.heading, bullets: group.items.map((i) => i.message) });
    }
    if (deadlines.graceAlerts.length > 0) {
      sections.push({
        heading: "Disclosure & Grace Period Deadlines",
        bullets: formattedDisclosureGraceLines(deadlines.graceAlerts),
      });
    }
    const upcoming = deadlines.milestones
      .filter((m) => !m.isPastDue && m.daysFromAsOf >= 0)
      .sort(compareMilestones)
      .slice(0, 6);
    if (upcoming.length > 0) {
      sections.push({
        heading: "Next Key Deadlines",
        bullets: upcoming.map((m) => `${m.date} [${m.office}] ${stripLeadingOfficePrefix(m.title, m.office)}`),
      });
    }
  }
  return sections;
}

export interface BuildSummaryOptions {
  topic: SummaryTopic;
  format?: SummaryFormat;
  plan?: FeePlanSnapshot | FeePlannerReport;
  deadlines?: DeadlinesSnapshot | ProjectDeadlinesReport;
  scenarios?: FeesScenarioComparisonRow[];
  openItems?: SummaryOpenItem[];
  epRoutes?: EPRouteOptionEstimate[];
  includePrivate?: boolean;
  redactNoteText?: boolean;
}

export function buildSummary(opts: BuildSummaryOptions): SummaryOutput {
  const format = opts.format ?? "md";
  const plan = opts.plan === undefined ? undefined : isFeePlannerReport(opts.plan) ? mapPlanSnapshot(opts.plan) : opts.plan;
  const deadlines =
    opts.deadlines === undefined
      ? undefined
      : isProjectDeadlinesReport(opts.deadlines)
        ? mapDeadlinesSnapshot(opts.deadlines)
        : opts.deadlines;
  const scenarios = opts.scenarios ?? [];
  const openItems = opts.openItems ?? [];
  const epRoutes = opts.epRoutes ?? [];
  const includePrivate = opts.includePrivate ?? false;
  const redactNoteText = opts.redactNoteText ?? false;

  const gates = plan !== undefined ? spendGateBreakdown(plan, plan.asOf) : undefined;
  const notice = buildUnverifiedNotice(plan, deadlines);
  const filteredItems = filterOpenItems(openItems, includePrivate, redactNoteText);
  const asOf = plan?.asOf ?? deadlines?.asOf ?? "n/a";
  const title = `${SUMMARY_TOPIC_DISPLAY_NAMES[opts.topic]} (as of ${asOf})`;

  let sections: SummarySection[];
  switch (opts.topic) {
    case "cost":
      sections = buildCostSections(plan, gates);
      break;
    case "strategy":
      sections = buildStrategySections(plan, deadlines, epRoutes);
      break;
    case "timeline":
      sections = buildTimelineSections(deadlines);
      break;
    case "deadlines":
      sections = buildDeadlinesSections(deadlines);
      break;
    case "scenarios":
      sections = buildScenarioSections(scenarios);
      break;
    case "open-items":
      sections = buildOpenItemSections(filteredItems.visible, filteredItems.strippedPrivateCount);
      break;
    case "executive":
      sections = buildExecutiveSections(
        plan,
        deadlines,
        gates,
        scenarios,
        filteredItems.visible,
        filteredItems.strippedPrivateCount,
      );
      break;
  }

  if (notice !== undefined) {
    sections.push({ heading: "Verification & Estimate Notice", lines: [notice] });
  }

  const markdown = renderMarkdownSections(title, sections);
  const plainText = renderPlainTextSections(title, sections);
  const html = renderHTMLSections(title, sections, false);
  let rendered: string;
  switch (format) {
    case "md":
    case "json":
      rendered = markdown;
      break;
    case "html":
      rendered = html;
      break;
    case "text":
      rendered = plainText;
      break;
  }

  const out: SummaryOutput = {
    topic: opts.topic,
    format,
    rendered,
    plainText,
    markdown,
    html,
    shareSafeApplied: !includePrivate,
    unverifiedNoticeIncluded: notice !== undefined,
    strippedPrivateCount: filteredItems.strippedPrivateCount,
  };
  if (gates !== undefined) out.spendGates = gates;
  if (notice !== undefined) out.unverifiedNotice = notice;
  return out;
}

export const SummaryBriefingBuilder = {
  spendGateBreakdown,
  build: buildSummary,
  parseTopic: parseSummaryTopic,
  parseFormat: parseSummaryFormat,
};
