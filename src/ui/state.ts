// Page state for the fees & deadlines tool, with the desktop app's defaults
// (patent-toolbox app/FeesPlannerModel*.swift), saved in this browser only.

import {
  ATTORNEY_CURRENCIES,
  closedDirectPCTOffices,
  DateSpecParseError,
  defaultUnverifiedNotice,
  effectiveCountryGuidanceDate,
  epAllSelectedStates,
  evaluateEPPathGuidance,
  isValidAnnotationAnchor,
  nonPCTOffices,
  officePresetsList,
  offersSearchRequestForRoute,
  parseDateExpression,
  receivingOfficesList,
  reconcileEPGrantPathMode,
  resolveDateExpressions,
  resolveEffectiveDateSpecs,
  type AnnotationDeletionRef,
  type DateSpec,
  type EPGrantPath,
  type EPMembershipData,
  type EPPathGuidanceResult,
  type PlanAnnotation,
  type PlanBundleEnvelope,
  type ProjectDateKey,
} from "../engine/index.ts";
import { minorUnitsPerMajor } from "../engine/fx.ts";
import { normalizeStagesAndYears } from "../engine/planBundle.ts";
import { utf8ByteLength, utf8ByteLengthOfCodePoint } from "../engine/sha256.ts";
import { addMonths, isDate, isPlausibleDate, todayLocal } from "./dates.ts";
import { parseRate } from "./money.ts";
import type { Entity, FXRate, Route, Stage } from "./types.ts";
import { countEdits, emptyRuleEdits, type RuleEdits } from "./rules.ts";

const VALID_PCT_ROS = new Set(["WO.CA", "WO.US", "WO.EP", "WO.IB"]);
const VALID_ENTITY_TIERS = new Set(["large", "micro", "reduced90", "small", "standard"]);
const MAX_LOCAL_PAGES = 100_000;
const MAX_LOCAL_WORDS = 10_000_000;
const MAX_MARKER_TITLE_BYTES = 256;

/** Truncates a UTF-8 string cleanly at code-point boundaries so its byte length stays <= `maxBytes` (T3/T5). */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const len = utf8ByteLengthOfCodePoint(cp);
    if (bytes + len > maxBytes) break;
    out += ch;
    bytes += len;
  }
  return out;
}

export const STAGES: { key: Stage; short: string; full: string; phase: "preGrant" | "postGrant" }[] = [
  { key: "firstFiling", short: "First Filing", full: "First / Priority Filing", phase: "preGrant" },
  { key: "nationalPhase", short: "NPE", full: "National Phase Entry (NPE)", phase: "preGrant" },
  { key: "examination", short: "Exam", full: "Examination", phase: "preGrant" },
  { key: "grant", short: "Grant", full: "Allowance & Grant", phase: "postGrant" },
  { key: "maintenance", short: "Maintenance", full: "Post-Grant Maintenance", phase: "postGrant" },
  { key: "postGrantRemedy", short: "Remedies", full: "Post-Grant Remedies", phase: "postGrant" },
];

/** Single-source tables hydrated from `public/data/tables/presets.json` via `loadEngineData`. */
export const PRESETS = officePresetsList;
export const RECEIVING_OFFICES = receivingOfficesList;
export const CLOSED_PCT = closedDirectPCTOffices;
export const NON_PCT = nonPCTOffices;

export const TARGET_CURRENCIES = ["CAD", "USD", "EUR", "GBP", "CNY", "AUD", "CHF"];
export { ATTORNEY_CURRENCIES };

export type EPMode = "undecided" | "up" | "up_plus_validation" | "classic";
export type DeadlineView = "timeline" | "compact" | "list";

export const DEADLINE_TYPES: { id: string; title: string; color: string; categories: string[] }[] = [
  { id: "userDates", title: "User Dates", color: "#6366f1", categories: ["userDate"] },
  { id: "customNotes", title: "Markers", color: "#ec4899", categories: ["customNote"] },
  { id: "grace", title: "Disclosure & Grace Period", color: "#ef4444", categories: ["gracePeriod"] },
  { id: "priority", title: "Priority & PCT", color: "#a855f7", categories: ["priority", "pctNationalPhase"] },
  { id: "prosecution", title: "Exam & Follow-On", color: "#3b82f6", categories: ["prosecution", "divisionalCutoff"] },
  { id: "grant", title: "Grant & EPO Fork", color: "#14b8a6", categories: ["grantValidation", "unitaryPatent"] },
  { id: "remedies", title: "Post-Grant Remedies", color: "#f97316", categories: ["postGrantChallenge", "postGrantRemedy"] },
  { id: "renewals", title: "Renewals", color: "#22c55e", categories: ["renewal", "termExpiry"] },
];
export const KEY_DEADLINE_TYPES = ["userDates", "customNotes", "grace", "priority", "prosecution", "grant"];

export interface DateField {
  on: boolean;
  value: string;
}

export interface PlanningNote {
  id: string;
  title: string;
  start: string;
  end?: string;
  color: string;
  note: string;
}

export interface AttorneyOverride {
  currency: string;
  firstFiling?: number;
  nationalPhase?: number;
  examination?: number;
  grant?: number;
  maintenancePerYear?: number;
}
export interface TranslationOverride {
  currency: string;
  ratePer1000Words: number;
}

export interface SavedComparisonBundle {
  name: string;
  offices: string[];
  base: "direct" | "pct";
  ro: string;
  isa: string;
  entity: Entity;
  epMode: EPMode;
  epStates: string[];
  officeRoutes: Record<string, Route>;
  attorney: boolean;
  translation: boolean;
  isLegacyIncomplete?: boolean;
}

export interface State {
  v: number;
  mode: "fees" | "deadlines";
  base: "direct" | "pct";
  ro: string;
  isa: string;
  offices: string[];
  muted: string[];
  officeRoutes: Record<string, Route>;
  stages: Stage[];
  years: number[];
  directFiling: DateField;
  syncPriority: boolean;
  pctFiling: DateField;
  priority: DateField;
  grant: DateField;
  disclosure: DateField & { kind: "existing" | "planned" };
  publication: DateField;
  adjustHolidays: boolean;
  officeFiling: Record<string, string>;
  officePriority: Record<string, string>;
  officeExamRequest?: Record<string, string>;
  /** Optional logged prosecution event dates keyed by event key (e.g. `us.oaMailed` -> `YYYY-MM-DD`). */
  eventDates?: Record<string, string>;
  searchRequested: boolean;
  epMode: EPMode;
  epStates: string[];
  /** EP states temporarily suppressed because the user added that country as an active national office. */
  epStatesSuppressed?: string[];
  entity: Entity;
  entityOverrides: Record<string, string>;
  claims: number;
  independent: number;
  mdc: number;
  pages: string;
  sheets: string;
  attorney: boolean;
  translation: boolean;
  words: string;
  claimsWords: string;
  attorneyOverrides: Record<string, AttorneyOverride>;
  translationOverrides: Record<string, TranslationOverride>;
  target: string;
  manualRates: Record<string, string>;
  excluded: string[];
  /** Fee line IDs marked by the user as already paid (excluded from Due Now / Remaining). */
  paidLines?: string[];
  /** Official examination fee line IDs automatically marked paid per office when recording exam request dates. */
  autoPaidExamLines?: Record<string, string[]>;
  /** Saved comparison bundles persisted in browser storage with full route & scenario settings. */
  savedComparisons?: SavedComparisonBundle[];
  notes: PlanningNote[];
  /** Value edits to the bundled rules (this browser only). */
  rules: RuleEdits;
  dlTypes: string[];
  dlHiddenOffices: string[];
  dlView: DeadlineView;
  /** UI state: open panels (true/false) plus a few view strings (timeline span, filters). */
  open: Record<string, boolean | string>;
  /** Phase C3 portable plan identifier, optional DateSpecs, and role-neutral review annotations. */
  planId?: string;
  title?: string;
  dateSpecs?: Partial<Record<ProjectDateKey, DateSpec>>;
  annotations?: PlanAnnotation[];
  deletedIds?: AnnotationDeletionRef[];
}

export function generatePlanId(): string {
  const raw =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `plan_${raw}`;
}

export function defaultState(): State {
  const today = todayLocal();
  const defaultGrant = addMonths(today, 36);
  const state: State = {
    v: 1,
    mode: "fees",
    base: "direct",
    ro: "WO.CA",
    isa: "CA",
    offices: ["US", "CA", "EP"],
    muted: [],
    officeRoutes: {},
    stages: STAGES.map((s) => s.key),
    years: Array.from({ length: 20 }, (_, i) => i + 1),
    directFiling: { on: true, value: today },
    syncPriority: true,
    pctFiling: { on: true, value: today },
    priority: { on: false, value: addMonths(today, -12) },
    grant: { on: true, value: defaultGrant },
    disclosure: { on: false, value: today, kind: "existing" },
    publication: { on: false, value: addMonths(today, 18) },
    adjustHolidays: false,
    officeFiling: {},
    officePriority: {},
    officeExamRequest: {},
    eventDates: {},
    searchRequested: false,
    epMode: "undecided",
    epStates: ["DE", "FR", "GB"],
    epStatesSuppressed: [],
    entity: "standard",
    entityOverrides: {},
    claims: 20,
    independent: 3,
    mdc: 0,
    pages: "",
    sheets: "",
    attorney: false,
    translation: false,
    words: "8000",
    claimsWords: "",
    attorneyOverrides: {},
    translationOverrides: {},
    target: "CAD",
    manualRates: {},
    excluded: [],
    paidLines: [],
    autoPaidExamLines: {},
    savedComparisons: [],
    notes: [],
    rules: emptyRuleEdits(),
    dlTypes: DEADLINE_TYPES.map((t) => t.id),
    dlHiddenOffices: [],
    dlView: "timeline",
    open: {
      jur: true,
      phases: false,
      dates: true,
      years: false,
      entity: false,
      attorney: false,
      fx: false,
      "map:fees": false,
      "map:timeline": false,
      notesBar: false,
      compare: false,
      settingsLayout: "sidebar",
      gateMode: "timing",
      feeLens: "offices",
      npeTab: "route",
      npeExpanded: false,
      scenariosHidden: false,
      v2DensityMigrated: true,
    },
    planId: generatePlanId(),
    annotations: [],
    deletedIds: [],
  };
  state.dateSpecs = hydrateDateSpecsFromFields(state);
  return state;
}

export const STORAGE_KEY = "benchwork.patentFees.v1";
export const RECOVERY_STORAGE_KEY = "benchwork.patentFees.v1.corruptBackup";
export const PREVIOUS_PLAN_STORAGE_KEY = "benchwork.patentFees.v1.previousPlan";
const KEY = STORAGE_KEY;

export interface PreviousPlanRecovery {
  savedAt: string;
  reason: string;
  summary: string;
  state: State;
}

export function summarizePlanForRecovery(s: State): string {
  const nat = nationalOffices(s).filter((o) => !s.muted.includes(o));
  const officesTxt = nat.length
    ? nat.slice(0, 5).join(", ") + (nat.length > 5 ? ` +${nat.length - 5}` : "")
    : "No offices";
  const routeTxt = s.base === "pct" ? "PCT Route" : "Direct Filing";
  const notesN = (s.annotations ?? []).length;
  return [officesTxt, routeTxt, notesN > 0 ? `${notesN} note${notesN === 1 ? "" : "s"}` : ""]
    .filter(Boolean)
    .join(" · ");
}

export function savePreviousPlanRecovery(
  s: State,
  reason: string,
  savedAt: string = new Date().toISOString(),
): PreviousPlanRecovery | undefined {
  const record: PreviousPlanRecovery = {
    savedAt,
    reason,
    summary: summarizePlanForRecovery(s),
    state: structuredClone(s),
  };
  try {
    if (typeof localStorage === "undefined") return record;
    localStorage.setItem(PREVIOUS_PLAN_STORAGE_KEY, JSON.stringify(record));
    return record;
  } catch {
    return undefined;
  }
}

export function loadPreviousPlanRecovery(): PreviousPlanRecovery | undefined {
  try {
    if (typeof localStorage === "undefined") return undefined;
    const raw = localStorage.getItem(PREVIOUS_PLAN_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || !parsed.state || typeof parsed.state !== "object") {
      return undefined;
    }
    const base = defaultState();
    const migrated = migrateSavedState(parsed.state as Record<string, unknown>, base);
    return {
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : "",
      reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason : "Previous plan",
      summary:
        typeof parsed.summary === "string" && parsed.summary.trim()
          ? parsed.summary
          : summarizePlanForRecovery(migrated),
      state: migrated,
    };
  } catch {
    return undefined;
  }
}

export function clearPreviousPlanRecovery(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(PREVIOUS_PLAN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Lazily hydrates `dateSpecs` from flat `DateField` values when migrating older saved browser states. */
export function hydrateDateSpecsFromFields(s: State): Partial<Record<ProjectDateKey, DateSpec>> {
  const mk = (on: boolean, value: string): DateSpec => ({
    enabled: on,
    mode: "Fixed",
    fixedDay: value,
    anchor: "filing",
    offsetValue: 0,
    offsetUnit: "mo",
  });
  const grantAnchor: ProjectDateKey = pctActive(s) && s.base === "pct" ? "pctFiling" : "filing";
  const baseFilingVal = grantAnchor === "pctFiling" ? s.pctFiling.value : s.directFiling.value;
  const grantLinked =
    s.grant.on &&
    isDate(baseFilingVal) &&
    isDate(s.grant.value) &&
    s.grant.value === addMonths(baseFilingVal, 36);
  return {
    disclosure: mk(s.disclosure.on, s.disclosure.value),
    priority: mk(s.priority.on, s.priority.value),
    filing: mk(s.directFiling.on, s.directFiling.value),
    pctFiling: mk(s.pctFiling.on, s.pctFiling.value),
    grant: grantLinked
      ? {
          enabled: true,
          mode: "Linked",
          fixedDay: s.grant.value,
          anchor: grantAnchor,
          offsetValue: 3,
          offsetUnit: "yr",
        }
      : mk(s.grant.on, s.grant.value),
  };
}

/** Backwards-compatible migration for parsed `localStorage` JSON objects without data loss (N18, T4, T5). */
export function migrateSavedState(
  saved: Record<string, unknown>,
  base: State = defaultState(),
  sanitizedReasons?: string[],
): State {
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || saved.v !== base.v) return base;
  const noteSanitized = (reason: string) => {
    if (sanitizedReasons && !sanitizedReasons.includes(reason)) sanitizedReasons.push(reason);
  };
  const strArr = (v: unknown, fallback: string[]) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : fallback;
  const recStr = (v: unknown, fallback: Record<string, string>) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return fallback;
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === "string") out[k] = val;
    }
    return out;
  };
  const clampNumStr = (v: unknown, fallback: string, max: number, label: string): string => {
    if (typeof v !== "string") return fallback;
    const t = v.trim();
    if (!t) return "";
    if (/^\d+$/.test(t)) {
      const n = Number(t);
      if (!Number.isSafeInteger(n) || n > max) {
        noteSanitized(`${label} clamped to ${max}`);
        return String(max);
      }
      return String(n);
    }
    noteSanitized(`invalid ${label} cleared`);
    return "";
  };
  const dateField = (v: unknown, fallback: DateField): DateField => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return fallback;
    const obj = v as Record<string, unknown>;
    let value = fallback.value;
    if (typeof obj.value === "string") {
      const rawDate: string | undefined = obj.value;
      if (isPlausibleDate(rawDate)) {
        value = rawDate;
      } else if (obj.value.trim()) {
        noteSanitized("out-of-range saved date reset");
      }
    }
    return {
      on: typeof obj.on === "boolean" ? obj.on : fallback.on,
      value,
    };
  };
  const notes: PlanningNote[] = [];
  if (Array.isArray(saved.notes)) {
    saved.notes.forEach((raw: unknown, idx: number) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const n = raw as Record<string, unknown>;
      if (typeof n.title !== "string" || typeof n.start !== "string" || !isPlausibleDate(n.start)) {
        noteSanitized("invalid saved marker skipped");
        return;
      }
      if (n.end !== undefined && (typeof n.end !== "string" || !isPlausibleDate(n.end) || n.end <= n.start)) {
        noteSanitized("invalid saved marker end date cleared");
      }
      const rawId = typeof n.id === "string" && n.id.trim().length > 0 ? n.id.trim() : `note:migrated_${idx}`;
      const rawTitle = n.title.trim() || "Marker";
      const safeTitle = truncateUtf8Bytes(rawTitle, MAX_MARKER_TITLE_BYTES) || "Marker";
      if (safeTitle !== rawTitle) noteSanitized("long marker title shortened to 256 bytes");
      const safeColor = typeof n.color === "string" && /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : "#6366f1";
      notes.push({
        id: rawId,
        title: safeTitle,
        start: n.start,
        end: typeof n.end === "string" && isPlausibleDate(n.end) && n.end > n.start ? n.end : undefined,
        color: safeColor,
        note: typeof n.note === "string" ? n.note.slice(0, 500) : "",
      });
    });
  }
  const rawOpen =
    saved.open && typeof saved.open === "object" && !Array.isArray(saved.open)
      ? (saved.open as Record<string, boolean | string>)
      : {};
  const open: Record<string, boolean | string> = {
    ...base.open,
    ...rawOpen,
  };
  for (const k of ["dlTypes", "dlOffices", "marker", "eventLog"]) delete open[k];
  // Clear transient Grace view on reload and apply one-time V2 Focused density defaults for V1 saved states.
  open.grace = false;
  if (rawOpen.v2DensityMigrated !== true) {
    open.jur = true;
    open.dates = true;
    open.phases = false;
    open.years = false;
    open.entity = false;
    open.attorney = false;
    open.fx = false;
    open["map:timeline"] = false;
    open.v2DensityMigrated = true;
  }
  if (open.settingsLayout !== "sidebar" && open.settingsLayout !== "full" && open.settingsLayout !== "off") {
    open.settingsLayout = "sidebar";
  }
  if (open.gateMode === "lifecycle") {
    open.gateMode = "stage";
  } else if (open.gateMode !== "timing" && open.gateMode !== "stage") {
    open.gateMode = "timing";
  }
  if (open.feeLens !== "offices" && open.feeLens !== "years" && open.feeLens !== "compare" && open.feeLens !== "notes") {
    open.feeLens = "offices";
  }
  if (open.npeTab !== "route" && open.npeTab !== "tiers" && open.npeTab !== "ep") {
    open.npeTab = "route";
  }
  const rawAnnotations = Array.isArray(saved.annotations) ? (saved.annotations as PlanAnnotation[]) : [];
  const annotations = rawAnnotations.filter(
    (a) =>
      a &&
      typeof a.id === "string" &&
      typeof a.anchor === "string" &&
      isValidAnnotationAnchor(a.anchor) &&
      typeof a.body === "string",
  );
  const deletedIds = Array.isArray(saved.deletedIds)
    ? (saved.deletedIds as AnnotationDeletionRef[]).filter(
        (d) => d && typeof d.id === "string" && Number.isInteger(d.baseRevision),
      )
    : [];
  const savedComparisons = Array.isArray(saved.savedComparisons)
    ? (saved.savedComparisons as SavedComparisonBundle[])
        .filter((b) => b && typeof b.name === "string" && Array.isArray(b.offices))
        .map((b) => ({
          ...b,
          ...(b.isLegacyIncomplete ? { isLegacyIncomplete: true } : {}),
        }))
    : [];
  const paidLines = strArr(saved.paidLines, []);
  const autoPaidExamLines: Record<string, string[]> = {};
  if (saved.autoPaidExamLines && typeof saved.autoPaidExamLines === "object" && !Array.isArray(saved.autoPaidExamLines)) {
    for (const [k, v] of Object.entries(saved.autoPaidExamLines as Record<string, unknown>)) {
      if (Array.isArray(v)) autoPaidExamLines[k] = v.filter((x): x is string => typeof x === "string");
    }
  }
  const epStatesSuppressed = strArr(saved.epStatesSuppressed, []);
  const safeClaims =
    typeof saved.claims === "number" && Number.isFinite(saved.claims)
      ? Math.max(0, Math.min(10_000, Math.floor(saved.claims)))
      : base.claims;
  const safeIndep =
    typeof saved.independent === "number" && Number.isFinite(saved.independent)
      ? Math.max(0, Math.min(safeClaims, Math.floor(saved.independent)))
      : Math.min(base.independent, safeClaims);
  const safeMdc =
    typeof saved.mdc === "number" && Number.isFinite(saved.mdc)
      ? Math.max(0, Math.min(10_000, Math.floor(saved.mdc)))
      : base.mdc;
  const validStages = new Set<string>(STAGES.map((x) => x.key));
  const stages = Array.isArray(saved.stages)
    ? [...new Set(saved.stages.filter((x): x is Stage => typeof x === "string" && validStages.has(x)))]
    : base.stages;
  const years = Array.isArray(saved.years)
    ? [...new Set(saved.years.filter((y): y is number => typeof y === "number" && Number.isInteger(y) && y >= 1 && y <= 20))]
    : base.years;
  const discObj = saved.disclosure && typeof saved.disclosure === "object" ? (saved.disclosure as Record<string, unknown>) : undefined;
  let discVal = base.disclosure.value;
  if (typeof discObj?.value === "string") {
    const rawDisc: string | undefined = discObj.value;
    if (isPlausibleDate(rawDisc)) discVal = rawDisc;
    else if (discObj.value.trim()) noteSanitized("out-of-range disclosure date reset");
  }
  const disclosure: State["disclosure"] = {
    on: typeof discObj?.on === "boolean" ? discObj.on : base.disclosure.on,
    value: discVal,
    kind: discObj?.kind === "planned" ? "planned" : "existing",
  };
  const validEpModes = new Set(["undecided", "up", "up_plus_validation", "classic"]);
  const validEntities = new Set(["standard", "small", "micro"]);
  const rawRules = saved.rules && typeof saved.rules === "object" && !Array.isArray(saved.rules)
    ? (saved.rules as Record<string, unknown>)
    : {};
  const plainObj = <T>(v: unknown): Record<string, T> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
  const safeRules: RuleEdits = {
    fees: plainObj(rawRules.fees),
    renewals: plainObj(rawRules.renewals),
    grace: plainObj(rawRules.grace),
    deadlines: plainObj(rawRules.deadlines),
    ...(rawRules.feeRowDates && typeof rawRules.feeRowDates === "object" && !Array.isArray(rawRules.feeRowDates)
      ? { feeRowDates: plainObj(rawRules.feeRowDates) }
      : {}),
    ...(rawRules.renewalRowDates && typeof rawRules.renewalRowDates === "object" && !Array.isArray(rawRules.renewalRowDates)
      ? { renewalRowDates: plainObj(rawRules.renewalRowDates) }
      : {}),
  };
  const rawManualRates = recStr(saved.manualRates, base.manualRates);
  const manualRates: Record<string, string> = {};
  for (const [cur, val] of Object.entries(rawManualRates)) {
    if (!minorUnitsPerMajor(cur)) continue;
    const parsed = parseRate(val);
    if (parsed) {
      if (parsed !== val.trim()) noteSanitized("legacy decimal-comma exchange rate normalized");
      manualRates[cur] = parsed;
    } else if (val.trim()) {
      noteSanitized(`invalid saved exchange rate for ${cur} cleared`);
    }
  }
  const sanitizeOfficeDates = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [o, d] of Object.entries(recStr(v, {}))) {
      if (isPlausibleDate(d)) out[o] = d;
      else noteSanitized(`out-of-range saved date for ${o} cleared`);
    }
    return out;
  };
  const sanitizeEventDates = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, d] of Object.entries(recStr(v, {}))) {
      const cleanKey = k.trim();
      if (/^[a-z0-9._-]+$/i.test(cleanKey) && isPlausibleDate(d)) out[cleanKey] = d;
      else if (cleanKey) noteSanitized(`invalid saved prosecution event date for ${cleanKey} cleared`);
    }
    return out;
  };
  const rawEntityOverrides = recStr(saved.entityOverrides, base.entityOverrides);
  const entityOverrides: Record<string, string> = {};
  for (const [o, ent] of Object.entries(rawEntityOverrides)) {
    if (VALID_ENTITY_TIERS.has(ent)) entityOverrides[o] = ent;
  }
  const loaded: State = {
    ...base,
    mode: saved.mode === "deadlines" ? "deadlines" : "fees",
    base: saved.base === "pct" ? "pct" : "direct",
    ro: typeof saved.ro === "string" && VALID_PCT_ROS.has(saved.ro) ? saved.ro : base.ro,
    isa: typeof saved.isa === "string" ? saved.isa : base.isa,
    offices: strArr(saved.offices, base.offices),
    muted: strArr(saved.muted, base.muted),
    officeRoutes: recStr(saved.officeRoutes, base.officeRoutes) as Record<string, Route>,
    entity: typeof saved.entity === "string" && validEntities.has(saved.entity) ? (saved.entity as Entity) : base.entity,
    entityOverrides,
    claims: safeClaims,
    independent: safeIndep,
    mdc: safeMdc,
    pages: clampNumStr(saved.pages, base.pages, MAX_LOCAL_PAGES, "pages"),
    sheets: clampNumStr(saved.sheets, base.sheets, MAX_LOCAL_PAGES, "sheets"),
    words: clampNumStr(saved.words, base.words, MAX_LOCAL_WORDS, "word count"),
    claimsWords: clampNumStr(saved.claimsWords, base.claimsWords, MAX_LOCAL_WORDS, "claims word count"),
    epMode: typeof saved.epMode === "string" && validEpModes.has(saved.epMode) ? (saved.epMode as EPMode) : base.epMode,
    epStates: strArr(saved.epStates, base.epStates),
    epStatesSuppressed,
    stages,
    years,
    excluded: strArr(saved.excluded, base.excluded),
    paidLines,
    autoPaidExamLines,
    target:
      typeof saved.target === "string" && minorUnitsPerMajor(saved.target) !== undefined
        ? saved.target
        : base.target,
    manualRates,
    adjustHolidays: typeof saved.adjustHolidays === "boolean" ? saved.adjustHolidays : base.adjustHolidays,
    searchRequested: typeof saved.searchRequested === "boolean" ? saved.searchRequested : base.searchRequested,
    syncPriority: typeof saved.syncPriority === "boolean" ? saved.syncPriority : base.syncPriority,
    disclosure,
    priority: dateField(saved.priority, base.priority),
    directFiling: dateField(saved.directFiling, base.directFiling),
    pctFiling: dateField(saved.pctFiling, base.pctFiling),
    publication: dateField(saved.publication, base.publication),
    grant: dateField(saved.grant, base.grant),
    officeFiling: sanitizeOfficeDates(saved.officeFiling),
    officePriority: sanitizeOfficeDates(saved.officePriority),
    officeExamRequest: sanitizeOfficeDates(saved.officeExamRequest),
    eventDates: sanitizeEventDates(saved.eventDates),
    attorney: typeof saved.attorney === "boolean" ? saved.attorney : base.attorney,
    translation: typeof saved.translation === "boolean" ? saved.translation : base.translation,
    attorneyOverrides:
      saved.attorneyOverrides && typeof saved.attorneyOverrides === "object" && !Array.isArray(saved.attorneyOverrides)
        ? (saved.attorneyOverrides as State["attorneyOverrides"])
        : base.attorneyOverrides,
    translationOverrides:
      saved.translationOverrides && typeof saved.translationOverrides === "object" && !Array.isArray(saved.translationOverrides)
        ? (saved.translationOverrides as State["translationOverrides"])
        : base.translationOverrides,
    dlTypes: strArr(saved.dlTypes, base.dlTypes),
    dlHiddenOffices: strArr(saved.dlHiddenOffices, base.dlHiddenOffices),
    dlView: saved.dlView === "timeline" || saved.dlView === "compact" || saved.dlView === "list" ? saved.dlView : base.dlView,
    notes,
    open,
    savedComparisons,
    rules: safeRules,
    planId: typeof saved.planId === "string" && saved.planId.trim().length > 0 ? saved.planId : base.planId,
    ...(typeof saved.title === "string" && saved.title.trim().length > 0
      ? { title: truncateUtf8Bytes(saved.title.trim(), 160) }
      : {}),
    annotations,
    deletedIds,
  };
  const savedSpecs =
    saved.dateSpecs && typeof saved.dateSpecs === "object" && !Array.isArray(saved.dateSpecs)
      ? (saved.dateSpecs as Partial<Record<ProjectDateKey, DateSpec>>)
      : undefined;
  if (!savedSpecs || Object.keys(savedSpecs).length === 0) {
    loaded.dateSpecs = hydrateDateSpecsFromFields(loaded);
  } else {
    loaded.dateSpecs = savedSpecs;
  }
  reconcileEPStatesWithOffices(loaded);
  return loaded;
}

export interface LoadStateResult {
  state: State;
  corruptRaw?: string;
  sanitizedNotice?: string;
  /** True when a non-default saved plan was silently restored from localStorage on reload. */
  restoredNonDefault?: boolean;
}

/** Returns true when `s` differs meaningfully from default inputs/rules/annotations without triggering midnight rollover false positives. */
export function isMeaningfullyCustomized(s: State, base: State = defaultState()): boolean {
  if (s.title && s.title.trim().length > 0 && !s.open?.activeExample) return true;
  if ((s.annotations?.length ?? 0) > 0 || s.notes.length > 0 || (s.savedComparisons?.length ?? 0) > 0) return true;
  if (countEdits(s.rules) > 0) return true;
  if (Object.keys(s.manualRates).length > 0) return true;
  if (Object.keys(s.attorneyOverrides).length > 0 || Object.keys(s.translationOverrides).length > 0) return true;
  if (Object.keys(s.entityOverrides).length > 0 || Object.keys(s.officeRoutes).length > 0) return true;
  if (
    Object.keys(s.officeFiling).length > 0 ||
    Object.keys(s.officePriority).length > 0 ||
    Object.keys(s.officeExamRequest ?? {}).length > 0 ||
    Object.keys(s.eventDates ?? {}).length > 0
  ) return true;
  if (s.excluded.length > 0 || (s.paidLines?.length ?? 0) > 0 || s.muted.length > 0) return true;
  if (s.offices.join(",") !== base.offices.join(",")) return true;
  if (s.epStates.join(",") !== base.epStates.join(",")) return true;
  if (s.stages.join(",") !== base.stages.join(",")) return true;
  if (s.years.join(",") !== base.years.join(",")) return true;
  if (s.base !== base.base || s.ro !== base.ro || s.isa !== base.isa || s.entity !== base.entity || s.epMode !== base.epMode) return true;
  if (s.target !== base.target || s.attorney !== base.attorney || s.translation !== base.translation) return true;
  if (s.claims !== base.claims || s.independent !== base.independent || (s.mdc ?? 0) !== (base.mdc ?? 0)) return true;
  if (s.pages.trim() !== base.pages.trim() || s.sheets.trim() !== base.sheets.trim()) return true;
  if (s.words.trim() !== base.words.trim() || s.claimsWords.trim() !== base.claimsWords.trim()) return true;
  if (s.adjustHolidays !== base.adjustHolidays || s.searchRequested !== base.searchRequested || s.syncPriority !== base.syncPriority) return true;
  if (s.directFiling.on !== base.directFiling.on) return true;
  if (s.pctFiling.on !== base.pctFiling.on || (s.pctFiling.on && s.pctFiling.value !== s.directFiling.value)) return true;
  if (s.priority.on !== base.priority.on || (s.priority.on && isDate(s.directFiling.value) && s.priority.value !== addMonths(s.directFiling.value, -12))) return true;
  if (s.grant.on !== base.grant.on || (s.grant.on && isDate(s.directFiling.value) && s.grant.value !== addMonths(s.directFiling.value, 36))) return true;
  if (s.disclosure.on !== base.disclosure.on || (s.disclosure.on && (s.disclosure.kind !== base.disclosure.kind || s.disclosure.value !== s.directFiling.value))) return true;
  if (s.publication.on !== base.publication.on || (s.publication.on && isDate(s.directFiling.value) && s.publication.value !== addMonths(s.directFiling.value, 18))) return true;
  if (s.open?.datesCustomized === true) return true;
  return false;
}

export function loadStateWithStatus(): LoadStateResult {
  const base = defaultState();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { state: base };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        localStorage.setItem(RECOVERY_STORAGE_KEY, raw);
      } catch {
        /* ignore backup quota failure */
      }
      return { state: base, corruptRaw: raw };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as Record<string, unknown>).v !== base.v) {
      try {
        localStorage.setItem(RECOVERY_STORAGE_KEY, raw);
      } catch {
        /* ignore backup quota failure */
      }
      return { state: base, corruptRaw: raw };
    }
    const reasons: string[] = [];
    const state = migrateSavedState(parsed as Record<string, unknown>, base, reasons);
    return {
      state,
      sanitizedNotice: reasons.length > 0 ? `Adjusted legacy saved settings: ${reasons.join("; ")}.` : undefined,
      restoredNonDefault: isMeaningfullyCustomized(state, base),
    };
  } catch {
    return { state: base };
  }
}

export function loadState(): State {
  return loadStateWithStatus().state;
}

/** Converts browser UI `State` into a portable `.ptplan.json` `PlanBundleEnvelope`. */
export function stateToPlanBundle(
  s: State,
  asOf: string,
  unverifiedOffices: string[] = [],
  includePrivate = false,
): PlanBundleEnvelope {
  const annotations = includePrivate
    ? [...(s.annotations ?? [])]
    : (s.annotations ?? []).filter((a) => a.visibility !== "private");
  const rawDateSpecs =
    s.dateSpecs && Object.keys(s.dateSpecs).length > 0
      ? structuredClone(s.dateSpecs)
      : hydrateDateSpecsFromFields(s);
  const fallbackSpecs = hydrateDateSpecsFromFields(s);
  const syncSpec = (k: ProjectDateKey, field: DateField) => {
    const existing = rawDateSpecs[k] ?? fallbackSpecs[k]!;
    const validDay = isPlausibleDate(field.value) ? field.value : existing.fixedDay;
    rawDateSpecs[k] = {
      ...existing,
      enabled: field.on,
      fixedDay: existing.mode === "Fixed" || !field.on ? validDay : existing.fixedDay,
    };
  };
  syncSpec("disclosure", s.disclosure);
  syncSpec("priority", s.priority);
  syncSpec("filing", s.directFiling);
  syncSpec("pctFiling", s.pctFiling);
  syncSpec("grant", s.grant);
  const dateSpecs = rawDateSpecs;
  const epKind =
    s.epMode === "classic"
      ? "classicValidation"
      : s.epMode === "up" || s.epMode === "up_plus_validation"
        ? "unitaryPatent"
        : "undecided";
  const clampOptInt = (raw: string, max: number): number | undefined => {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return undefined;
    const n = Number(t);
    if (!Number.isSafeInteger(n)) return max;
    return Math.max(0, Math.min(max, n));
  };
  const wordsNum = clampOptInt(s.words, MAX_LOCAL_WORDS);
  const claimsWordsNum = clampOptInt(s.claimsWords, MAX_LOCAL_WORDS);
  const pagesNum = clampOptInt(s.pages, MAX_LOCAL_PAGES);
  const sheetsNum = clampOptInt(s.sheets, MAX_LOCAL_PAGES);
  const safeOptDate = (d: string | undefined): string | undefined => (d && isPlausibleDate(d) ? d : undefined);
  const safeOfficeDateMap = (m: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(m)) {
      if (isPlausibleDate(v)) out[k] = v;
    }
    return out;
  };
  // Share-Safe links/bundles omit private notes AND custom attorney/translation fee quotes.
  const safeAttorneyOverrides = includePrivate ? { ...s.attorneyOverrides } : {};
  const safeTranslationOverrides = includePrivate ? { ...s.translationOverrides } : {};
  const customMarkers = s.notes
    .filter((n) => isPlausibleDate(n.start))
    .map((n) => ({
      id: typeof n.id === "string" && n.id.trim() ? n.id.trim() : `note:${n.start}`,
      title: truncateUtf8Bytes(n.title.trim() || "Marker", MAX_MARKER_TITLE_BYTES) || "Marker",
      startDate: n.start,
      endDate: n.end && isPlausibleDate(n.end) && n.end > n.start ? n.end : undefined,
      colorKey: /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : "#6366f1",
      note: includePrivate ? n.note : "",
    }));
  const isShareSafe =
    !annotations.some((a) => a.visibility === "private") &&
    Object.keys(safeAttorneyOverrides).length === 0 &&
    Object.keys(safeTranslationOverrides).length === 0 &&
    !customMarkers.some((m) => m.note.trim().length > 0);
  const safeClaims = Number.isFinite(Number(s.claims)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.claims)))) : 0;
  const safeIndep = Number.isFinite(Number(s.independent))
    ? Math.max(0, Math.min(safeClaims, Math.floor(Number(s.independent))))
    : 0;
  const safeMdc = Number.isFinite(Number(s.mdc)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.mdc)))) : 0;

  const bundle: PlanBundleEnvelope = {
    schemaVersion: 1,
    kind: "ptplan",
    planId: s.planId && s.planId.trim().length > 0 ? s.planId : generatePlanId(),
    title: s.title?.trim() || `Patent Plan (${activeOffices(s).join(", ") || "Draft"})`,
    exportedAt: `${asOf}T00:00:00Z`,
    verified: 0,
    shareSafe: isShareSafe,
    unverifiedNotice: defaultUnverifiedNotice(unverifiedOffices),
    inputs: {
      offices: activeOffices(s),
      entityTier: s.entity,
      entityOverrides: { ...s.entityOverrides },
      filingRoute: s.base === "pct" ? "pctNationalPhase" : "direct",
      officeRoutes: { ...s.officeRoutes },
      pctISA: pctActive(s) ? s.isa || undefined : undefined,
      claimCount: safeClaims,
      independentCount: safeIndep,
      multipleDependentClaims: safeMdc,
      pages: pagesNum,
      sheets: sheetsNum,
      wordCount: wordsNum,
      claimsWordCount: claimsWordsNum,
      epGrantPathKind: epKind,
      epClassicStates: epKind === "classicValidation" ? [...s.epStates] : [],
      epAdditionalClassicStates: s.epMode === "up_plus_validation" ? [...s.epStates] : [],
      selectedStages: [...s.stages],
      includedYears: [...s.years],
      excludedLineIDs: [...s.excluded],
      targetCurrency: minorUnitsPerMajor(s.target) !== undefined ? s.target : "CAD",
      asOf,
      adjustForHolidays: s.adjustHolidays,
      searchRequested: s.searchRequested,
      disclosureKind: s.disclosure.kind,
      filingIsEarliestPriority: s.syncPriority,
      disclosureDate: s.disclosure.on ? safeOptDate(s.disclosure.value) : undefined,
      priorityDate: safeOptDate(priorityDate(s)),
      filingDate: safeOptDate(directFilingDate(s)),
      pctFilingDate: safeOptDate(pctFilingDate(s)),
      publicationDate: s.publication.on ? safeOptDate(s.publication.value) : undefined,
      grantDate: safeOptDate(grantDate(s)),
      officeFilingDates: safeOfficeDateMap(s.officeFiling),
      officePriorityDates: safeOfficeDateMap(s.officePriority),
      ...(Object.keys(safeOfficeDateMap(s.officeExamRequest ?? {})).length > 0
        ? { officeExamRequestDates: safeOfficeDateMap(s.officeExamRequest ?? {}) }
        : {}),
      ...(Object.keys(safeOfficeDateMap(s.eventDates ?? {})).length > 0
        ? { eventDates: safeOfficeDateMap(s.eventDates ?? {}) }
        : {}),
      includeAttorneyFees: s.attorney,
      includeTranslationFees: s.translation,
      attorneyOverrides: safeAttorneyOverrides,
      translationRateOverrides: safeTranslationOverrides,
    },
    dateSpecs: dateSpecs as Record<string, DateSpec>,
    customMarkers,
    customScenarios: (s.savedComparisons ?? []).map((b, i) => ({
      id: `saved_${i + 1}`,
      name: b.name,
      offices: [...b.offices],
      epStates: [...b.epStates],
      baseRoute: b.base === "pct" ? "pctNationalPhase" : "direct",
      ro: b.ro,
      isa: b.isa,
      entityTier: b.entity,
      epMode: b.epMode,
      officeRoutes: { ...b.officeRoutes },
      includeAttorneyFees: b.attorney,
      includeTranslationFees: b.translation,
      ...(b.isLegacyIncomplete ? { isLegacyIncomplete: true } : {}),
      isCustom: true,
    })),
    annotations,
    deletedIds: [...(s.deletedIds ?? [])],
  };
  if (countEdits(s.rules) > 0) {
    bundle.customRules = structuredClone(s.rules);
  }
  const cleanManualRates: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.manualRates)) {
    if (!minorUnitsPerMajor(k)) continue;
    const parsed = parseRate(v ?? "");
    if (parsed) cleanManualRates[k] = parsed;
  }
  if (Object.keys(cleanManualRates).length > 0) {
    bundle.manualRates = cleanManualRates;
  }
  if (s.muted.length > 0) {
    bundle.mutedOffices = [...s.muted];
    bundle.officeOrder = [...nationalOffices(s)];
  }
  bundle.epTargetStates = [...s.epStates];
  const inactiveDates: Record<string, string> = {};
  const inactivePairs: [string, DateField, boolean][] = [
    ["disclosure", s.disclosure, Boolean(s.disclosure.on)],
    ["priority", s.priority, Boolean(priorityDate(s))],
    ["filing", s.directFiling, Boolean(directFilingDate(s))],
    ["pctFiling", s.pctFiling, Boolean(pctFilingDate(s))],
    ["publication", s.publication, Boolean(s.publication.on)],
    ["grant", s.grant, Boolean(grantDate(s))],
  ];
  for (const [dk, df, isEffective] of inactivePairs) {
    if ((!df.on || !isEffective) && isPlausibleDate(df.value)) {
      inactiveDates[dk] = df.value;
    }
  }
  if (Object.keys(inactiveDates).length > 0) {
    bundle.inactiveDates = inactiveDates;
  }
  if ((s.paidLines?.length ?? 0) > 0) {
    bundle.paidLineIDs = [...(s.paidLines ?? [])];
  }
  return bundle;
}

/** Applies a validated `PlanBundleEnvelope` onto a fresh browser `State` while preserving existing UI preferences. */
export function applyPlanBundleToState(bundle: PlanBundleEnvelope, current: State = defaultState()): State {
  const next = defaultState();
  const inp = bundle.inputs;
  next.mode = current.mode;
  next.dlView = current.dlView;
  next.planId = bundle.planId;
  if (bundle.title && bundle.title.trim().length > 0) {
    next.title = truncateUtf8Bytes(bundle.title.trim(), 160);
  }
  const roOffice = inp.offices.find((o) => o.startsWith("WO."));
  const national = inp.offices.filter((o) => !o.startsWith("WO."));
  const muted = (bundle.mutedOffices ?? []).filter((o) => !o.startsWith("WO."));
  next.base = inp.filingRoute === "pctNationalPhase" ? "pct" : "direct";
  if (roOffice && VALID_PCT_ROS.has(roOffice)) next.ro = roOffice;
  if (inp.pctISA) next.isa = inp.pctISA;
  else if (roOffice === "WO.IB") next.isa = "";
  // Preserve exact office list & order (including empty `[]`, muted offices, and WO.* when hybrid direct base).
  if (bundle.officeOrder && bundle.officeOrder.length > 0) {
    const allowed = new Set([...national, ...muted]);
    const ordered = bundle.officeOrder.filter((o) => allowed.has(o));
    for (const o of [...national, ...muted]) {
      if (!ordered.includes(o)) ordered.push(o);
    }
    next.offices = roOffice && next.base === "direct" ? [...ordered, roOffice] : ordered;
  } else {
    const baseOffices = [...new Set([...national, ...muted])];
    next.offices = roOffice && next.base === "direct" ? [...baseOffices, roOffice] : baseOffices;
  }
  next.muted = muted.filter((o) => !national.includes(o));
  next.officeRoutes = { ...(inp.officeRoutes as Record<string, Route>) };
  next.entity = (inp.entityTier as Entity) || "standard";
  next.entityOverrides = { ...(inp.entityOverrides ?? {}) };
  if (inp.claimCount !== undefined) next.claims = Math.max(0, Math.min(10_000, Math.floor(inp.claimCount)));
  if (inp.independentCount !== undefined) {
    next.independent = Math.max(0, Math.min(next.claims, Math.floor(inp.independentCount)));
  }
  next.mdc = Math.max(0, Math.min(10_000, Math.floor(inp.multipleDependentClaims ?? 0)));
  next.pages = inp.pages !== undefined ? String(inp.pages) : "";
  next.sheets = inp.sheets !== undefined ? String(inp.sheets) : "";
  next.words = inp.wordCount !== undefined ? String(inp.wordCount) : next.words;
  next.claimsWords = inp.claimsWordCount !== undefined ? String(inp.claimsWordCount) : "";
  next.epMode =
    inp.epGrantPathKind === "classicValidation"
      ? "classic"
      : inp.epGrantPathKind === "unitaryPatent"
        ? inp.epAdditionalClassicStates.length > 0
          ? "up_plus_validation"
          : "up"
        : "undecided";
  const states =
    bundle.epTargetStates !== undefined
      ? bundle.epTargetStates
      : inp.epGrantPathKind === "classicValidation"
        ? inp.epClassicStates
        : inp.epAdditionalClassicStates.length > 0
          ? inp.epAdditionalClassicStates
          : next.epStates;
  next.epStates = [...states];
  if (Array.isArray(inp.selectedStages)) next.stages = inp.selectedStages as Stage[];
  if (Array.isArray(inp.includedYears)) next.years = [...inp.includedYears];
  next.excluded = [...(inp.excludedLineIDs ?? [])];
  next.paidLines = [...(bundle.paidLineIDs ?? [])];
  next.target = inp.targetCurrency || "CAD";
  next.manualRates = bundle.manualRates ? { ...bundle.manualRates } : {};
  // T2: Replace custom fee rules with the loaded plan's rules (or bundled defaults if none) so old custom edits never leak onto a clean shared plan.
  next.rules = bundle.customRules
    ? { ...emptyRuleEdits(), ...structuredClone(bundle.customRules) }
    : emptyRuleEdits();
  next.adjustHolidays = Boolean(inp.adjustForHolidays);
  next.searchRequested = Boolean(inp.searchRequested);
  next.syncPriority = Boolean(inp.filingIsEarliestPriority);
  const inactiveVal = (k: string, fallback: string): string => {
    const fromInactive = bundle.inactiveDates?.[k];
    if (fromInactive && isPlausibleDate(fromInactive)) return fromInactive;
    const fromSpec = bundle.dateSpecs?.[k]?.fixedDay;
    if (fromSpec && isPlausibleDate(fromSpec)) return fromSpec;
    return fallback;
  };
  const specEnabled = (k: ProjectDateKey, fallback: boolean): boolean =>
    bundle.dateSpecs?.[k]?.enabled !== undefined ? Boolean(bundle.dateSpecs[k]!.enabled) : fallback;
  next.disclosure = {
    on: specEnabled("disclosure", Boolean(inp.disclosureDate)),
    value: inp.disclosureDate ?? inactiveVal("disclosure", next.disclosure.value),
    kind: inp.disclosureKind === "planned" ? "planned" : "existing",
  };
  next.priority = {
    on: specEnabled("priority", Boolean(inp.priorityDate)),
    value: inp.priorityDate ?? inactiveVal("priority", next.priority.value),
  };
  next.directFiling = {
    on: specEnabled("filing", Boolean(inp.filingDate)),
    value: inp.filingDate ?? inactiveVal("filing", next.directFiling.value),
  };
  next.pctFiling = {
    on: specEnabled("pctFiling", Boolean(inp.pctFilingDate)),
    value: inp.pctFilingDate ?? inactiveVal("pctFiling", next.pctFiling.value),
  };
  next.publication = { on: Boolean(inp.publicationDate), value: inp.publicationDate ?? inactiveVal("publication", next.publication.value) };
  next.grant = {
    on: specEnabled("grant", Boolean(inp.grantDate)),
    value: inp.grantDate ?? inactiveVal("grant", next.grant.value),
  };
  next.officeFiling = { ...(inp.officeFilingDates ?? {}) };
  next.officePriority = { ...(inp.officePriorityDates ?? {}) };
  next.officeExamRequest = { ...(inp.officeExamRequestDates ?? {}) };
  next.eventDates = { ...(inp.eventDates ?? {}) };
  next.attorney = Boolean(inp.includeAttorneyFees);
  next.translation = Boolean(inp.includeTranslationFees);
  next.attorneyOverrides = { ...(inp.attorneyOverrides ?? {}) };
  next.translationOverrides = { ...(inp.translationRateOverrides ?? {}) };
  next.notes = (bundle.customMarkers ?? []).map((m) => ({
    id: m.id,
    title: m.title,
    start: m.startDate,
    end: m.endDate,
    color: /^#[0-9a-f]{6}$/i.test(m.colorKey) ? m.colorKey : "#6366f1",
    note: m.note,
  }));
  next.dateSpecs =
    bundle.dateSpecs && Object.keys(bundle.dateSpecs).length > 0
      ? (bundle.dateSpecs as Partial<Record<ProjectDateKey, DateSpec>>)
      : hydrateDateSpecsFromFields(next);
  next.annotations = [...(bundle.annotations ?? [])];
  next.deletedIds = [...(bundle.deletedIds ?? [])];
  next.savedComparisons = Array.isArray(bundle.customScenarios)
    ? bundle.customScenarios
        .filter((cs) => cs && typeof cs.name === "string" && Array.isArray(cs.offices))
        .map((cs) => {
          const legacyIncomplete =
            Boolean(cs.isLegacyIncomplete) ||
            cs.baseRoute === undefined ||
            cs.entityTier === undefined ||
            cs.epMode === undefined ||
            cs.includeAttorneyFees === undefined ||
            cs.includeTranslationFees === undefined;
          return {
            name: cs.name,
            offices: [...cs.offices],
            base:
              cs.baseRoute === "pctNationalPhase"
                ? "pct"
                : cs.baseRoute === "direct"
                  ? "direct"
                  : next.base,
            ro: cs.ro ?? next.ro,
            isa: cs.isa ?? next.isa,
            entity: (cs.entityTier as Entity | undefined) ?? next.entity,
            epMode: (cs.epMode as EPMode | undefined) ?? next.epMode,
            epStates: Array.isArray(cs.epStates) ? [...cs.epStates] : [...next.epStates],
            officeRoutes: cs.officeRoutes ? { ...(cs.officeRoutes as Record<string, Route>) } : { ...next.officeRoutes },
            attorney: cs.includeAttorneyFees ?? next.attorney,
            translation: cs.includeTranslationFees ?? next.translation,
            ...(legacyIncomplete ? { isLegacyIncomplete: true } : {}),
          };
        })
    : [];
  reconcileEPStatesWithOffices(next);
  return next;
}

export interface SaveStateResult {
  ok: boolean;
  raw?: string;
  error?: string;
}

export function saveStateResult(s: State): SaveStateResult {
  try {
    const raw = JSON.stringify(s);
    localStorage.setItem(KEY, raw);
    return { ok: true, raw };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function saveState(s: State): string | undefined {
  const res = saveStateResult(s);
  return res.ok ? res.raw : undefined;
}

export function resetState(): State {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return defaultState();
}

// ---- Derived values -------------------------------------------------------

export function pctActive(s: State): boolean {
  return s.base === "pct" || s.offices.some((o) => o.startsWith("WO."));
}

export function nationalOffices(s: State): string[] {
  return s.offices.filter((o) => !o.startsWith("WO."));
}

/** Offices sent to the engine: the receiving office first (PCT), then national offices, minus excluded ones. */
export function activeOffices(s: State): string[] {
  const out: string[] = [];
  if (pctActive(s)) out.push(s.ro);
  for (const o of nationalOffices(s)) if (!s.muted.includes(o)) out.push(o);
  return out;
}

export function routeFor(s: State, office: string): Route {
  if (NON_PCT.includes(office)) return "direct";
  if (!pctActive(s)) return "direct";
  if (CLOSED_PCT.includes(office)) return "direct";
  return s.officeRoutes[office] ?? (s.base === "pct" ? "pctNationalPhase" : "direct");
}

export function directFilingDate(s: State): string | undefined {
  if (s.base === "pct") return undefined;
  return s.directFiling.on && isDate(s.directFiling.value) ? s.directFiling.value : undefined;
}

export function pctFilingDate(s: State): string | undefined {
  return pctActive(s) && s.pctFiling.on && isDate(s.pctFiling.value) ? s.pctFiling.value : undefined;
}

export function filingDate(s: State): string | undefined {
  return s.base === "pct" ? pctFilingDate(s) : directFilingDate(s);
}

/** Only a direct DE filing has the § 43 PatG search request toggle; on PCT it has no effect. */
export function offersSearchRequest(s: State, office: string): boolean {
  return offersSearchRequestForRoute(office, routeFor(s, office));
}

/** Updates a single `s.dateSpecs[key]` entry as a Fixed spec while keeping other entries intact, then cascades linked dependents. */
export function setFixedDateSpec(s: State, key: ProjectDateKey, enabled: boolean, value: string): void {
  const specs = s.dateSpecs && Object.keys(s.dateSpecs).length > 0 ? { ...s.dateSpecs } : hydrateDateSpecsFromFields(s);
  specs[key] = {
    enabled,
    mode: "Fixed",
    fixedDay: value,
    anchor: "filing",
    offsetValue: 0,
    offsetUnit: "mo",
  };
  s.dateSpecs = specs;
  syncLinkedDates(s);
}

/**
 * Recalculates any enabled `Linked` dates in `s.dateSpecs` (e.g. Grant linked to `filing + 3yr`)
 * whenever an anchor date or base filing route changes, keeping the flat DateField values in sync.
 */
export function syncLinkedDates(s: State): void {
  const specs = s.dateSpecs && Object.keys(s.dateSpecs).length > 0 ? { ...s.dateSpecs } : hydrateDateSpecsFromFields(s);
  const isPCT = pctActive(s) && s.base === "pct";
  // Keep enabled Fixed spec days synchronized with current DateFields.
  if (specs.disclosure && specs.disclosure.mode === "Fixed") {
    specs.disclosure = { ...specs.disclosure, enabled: s.disclosure.on, fixedDay: s.disclosure.value };
  }
  if (specs.priority && specs.priority.mode === "Fixed") {
    specs.priority = { ...specs.priority, enabled: s.priority.on, fixedDay: s.priority.value };
  }
  if (specs.filing && specs.filing.mode === "Fixed") {
    specs.filing = { ...specs.filing, enabled: s.directFiling.on, fixedDay: s.directFiling.value };
  }
  if (specs.pctFiling && specs.pctFiling.mode === "Fixed") {
    specs.pctFiling = { ...specs.pctFiling, enabled: pctActive(s) && s.pctFiling.on, fixedDay: s.pctFiling.value };
  }
  if (specs.grant) {
    const g = { ...specs.grant, enabled: s.grant.on };
    if (g.mode === "Linked") {
      if (isPCT && g.anchor === "filing") g.anchor = "pctFiling";
      else if (!isPCT && g.anchor === "pctFiling") g.anchor = "filing";
    } else {
      g.fixedDay = s.grant.value;
    }
    specs.grant = g;
  }

  const resolved = resolveEffectiveDateSpecs(specs, s.base === "direct" && s.syncPriority, isPCT);
  if (specs.disclosure?.mode === "Linked" && specs.disclosure.enabled && resolved.disclosure && isPlausibleDate(resolved.disclosure)) {
    s.disclosure = { ...s.disclosure, value: resolved.disclosure };
    specs.disclosure = { ...specs.disclosure, fixedDay: resolved.disclosure };
  }
  if (specs.priority?.mode === "Linked" && specs.priority.enabled && resolved.priority && isPlausibleDate(resolved.priority)) {
    s.priority = { ...s.priority, value: resolved.priority };
    specs.priority = { ...specs.priority, fixedDay: resolved.priority };
  }
  if (specs.filing?.mode === "Linked" && specs.filing.enabled && resolved.filing && isPlausibleDate(resolved.filing)) {
    s.directFiling = { ...s.directFiling, value: resolved.filing };
    specs.filing = { ...specs.filing, fixedDay: resolved.filing };
  }
  if (specs.pctFiling?.mode === "Linked" && specs.pctFiling.enabled && resolved.pctFiling && isPlausibleDate(resolved.pctFiling)) {
    s.pctFiling = { ...s.pctFiling, value: resolved.pctFiling };
    specs.pctFiling = { ...specs.pctFiling, fixedDay: resolved.pctFiling };
  }
  if (specs.grant?.mode === "Linked" && specs.grant.enabled && resolved.grant && isPlausibleDate(resolved.grant)) {
    s.grant = { ...s.grant, value: resolved.grant };
    specs.grant = { ...specs.grant, fixedDay: resolved.grant };
  }
  s.dateSpecs = specs;
}

/**
 * Resolves a set of relative DateSpec expressions (e.g. `{ grant: "filed+3y", pctFiling: "priority+12m" }`)
 * seeded from the current state's enabled dates and applies the resolved civil days (and linked DateSpecs) back onto `s`.
 */
export function applyRelativeDateCascade(
  s: State,
  overrides: Partial<Record<ProjectDateKey, string>>,
  today: string,
): { resolved?: Partial<Record<ProjectDateKey, string>>; error?: string } {
  const exprs: Partial<Record<ProjectDateKey, string>> = {};
  const df = directFilingDate(s);
  const pf = pctFilingDate(s);
  const pr = priorityDate(s);
  const gr = grantDate(s);
  if (s.disclosure.on && isDate(s.disclosure.value)) exprs.disclosure = s.disclosure.value;
  if (pr) exprs.priority = pr;
  if (df) exprs.filing = df;
  if (pf) exprs.pctFiling = pf;
  if (gr) exprs.grant = gr;

  // Prevent repeated-Apply compounding when Direct Filing is linked to `priority+...` while `syncPriority` is true:
  // pin `priority` to its current fixed date before shifting filing so repeated Apply stays idempotent.
  const nextSpecs = s.dateSpecs && Object.keys(s.dateSpecs).length > 0 ? { ...s.dateSpecs } : hydrateDateSpecsFromFields(s);
  let detachSyncPriority = false;
  for (const [k, raw] of Object.entries(overrides) as [ProjectDateKey, string | undefined][]) {
    if (!raw || raw.trim().length === 0) continue;
    exprs[k] = raw.trim();
    if (s.base === "direct" && s.syncPriority && (k === "filing" || k === "pctFiling")) {
      try {
        const parsed = parseDateExpression(raw.trim(), today);
        if (parsed.mode === "Linked" && parsed.anchor === "priority" && pr) {
          detachSyncPriority = true;
        }
      } catch {
        // Validation error will be surfaced by resolveDateExpressions below.
      }
    }
  }
  try {
    const resolved = resolveDateExpressions(exprs, today);
    if (detachSyncPriority && pr) {
      s.syncPriority = false;
      s.priority = { on: true, value: pr };
      nextSpecs.priority = {
        enabled: true,
        mode: "Fixed",
        fixedDay: pr,
        anchor: "filing",
        offsetValue: 0,
        offsetUnit: "mo",
      };
    }
    if (overrides.disclosure && resolved.disclosure) s.disclosure = { ...s.disclosure, on: true, value: resolved.disclosure };
    if (overrides.priority && resolved.priority) {
      s.syncPriority = false;
      s.priority = { on: true, value: resolved.priority };
    }
    if (overrides.filing && resolved.filing) s.directFiling = { on: true, value: resolved.filing };
    if (overrides.pctFiling && resolved.pctFiling) s.pctFiling = { on: true, value: resolved.pctFiling };
    if (overrides.grant && resolved.grant) s.grant = { on: true, value: resolved.grant };
    for (const [k, raw] of Object.entries(overrides) as [ProjectDateKey, string | undefined][]) {
      if (raw && raw.trim().length > 0 && resolved[k]) {
        const parsed = parseDateExpression(raw.trim(), today);
        nextSpecs[k] = { ...parsed, enabled: true, fixedDay: resolved[k]! };
      }
    }
    s.dateSpecs = nextSpecs;
    syncLinkedDates(s);
    return { resolved };
  } catch (err) {
    return { error: err instanceof DateSpecParseError ? err.message : String(err) };
  }
}

export function priorityDate(s: State): string | undefined {
  if (s.base === "direct" && s.syncPriority && s.directFiling.on) return filingDate(s);
  return s.priority.on && isDate(s.priority.value) ? s.priority.value : undefined;
}

export function hasPostGrant(s: State): boolean {
  return s.stages.some((k) => STAGES.find((x) => x.key === k)?.phase === "postGrant");
}

export function hasPreGrant(s: State): boolean {
  return s.stages.some((k) => STAGES.find((x) => x.key === k)?.phase === "preGrant");
}

export function grantDate(s: State): string | undefined {
  return hasPostGrant(s) && s.grant.on && isDate(s.grant.value) ? s.grant.value : undefined;
}

/** Ensures no active national office is also in `s.epStates` (one route per European country), restoring temporarily suppressed states when the national chip is removed/muted. */
export function reconcileEPStatesWithOffices(s: State): void {
  const activeNational = new Set(
    activeOffices(s)
      .map((o) => o.trim().toUpperCase())
      .filter((o) => !o.startsWith("WO.") && o !== "EP" && o !== "EP-UP"),
  );
  const suppressed = new Set((s.epStatesSuppressed ?? []).map((c) => c.trim().toUpperCase()));

  // Restore any previously suppressed EP states that are no longer active nationally.
  const restored: string[] = [];
  for (const c of [...suppressed]) {
    if (!activeNational.has(c)) {
      suppressed.delete(c);
      if (!s.epStates.includes(c)) restored.push(c);
    }
  }
  if (restored.length > 0) {
    s.epStates = [...s.epStates, ...restored];
  }

  // Temporarily suppress any EP state that is now active nationally.
  if (activeNational.size > 0) {
    const kept: string[] = [];
    for (const c of s.epStates) {
      const u = c.trim().toUpperCase();
      if (activeNational.has(u)) {
        suppressed.add(u);
      } else {
        kept.push(c);
      }
    }
    s.epStates = kept;
  }
  s.epStatesSuppressed = [...suppressed];
}

/** Toggles an EPC country in `s.epStates`; turning it ON removes it from national `s.offices` (one route per country). */
export function toggleEPState(s: State, code: string): void {
  const c = code.trim().toUpperCase();
  s.epStatesSuppressed = (s.epStatesSuppressed ?? []).filter((x) => x.trim().toUpperCase() !== c);
  if (s.epStates.includes(c)) {
    s.epStates = s.epStates.filter((x) => x !== c);
  } else {
    s.epStates = [...s.epStates, c];
    s.offices = s.offices.filter((o) => o.trim().toUpperCase() !== c);
    s.muted = s.muted.filter((o) => o.trim().toUpperCase() !== c);
  }
}

export function epPathGuidanceFor(
  s: State,
  epMembership: EPMembershipData,
  officesOverride?: string[],
  asOf: string = todayLocal(),
): EPPathGuidanceResult {
  const national = officesOverride ?? activeOffices(s);
  const activeNational = new Set(
    national
      .map((o) => o.trim().toUpperCase())
      .filter((o) => !o.startsWith("WO.") && o !== "EP" && o !== "EP-UP"),
  );
  const selectedStates = s.epStates.filter((c) => !activeNational.has(c.trim().toUpperCase()));
  return evaluateEPPathGuidance({
    selectedStates,
    nationalStates: national,
    grantDate: grantDate(s),
    asOf,
    epMembership,
  });
}

/**
 * Reconciles `s.epMode` after state or grant-date changes using `effectiveCountryGuidanceDate`,
 * so Romania pre-`2024-09-01` is reconciled accurately while early grants (`< 2023-06-01`)
 * preserve the user's chosen UP mode without permanently overwriting it.
 */
export function reconcileStateEPMode(s: State, epMembership: EPMembershipData): EPMode {
  const effectiveDate = effectiveCountryGuidanceDate(grantDate(s));
  const countryGuidance = evaluateEPPathGuidance({
    selectedStates: s.epStates,
    nationalStates: activeOffices(s),
    grantDate: effectiveDate,
    epMembership,
  });
  return reconcileEPGrantPathMode(s.epMode, countryGuidance);
}

export function epGrantPath(s: State, guidance: EPPathGuidanceResult): EPGrantPath {
  switch (s.epMode) {
    case "up":
      return {
        unitaryPatent: {
          additionalClassicStates: guidance.noUnitaryPatentNote === undefined ? [] : guidance.nonUPStates,
        },
      };
    case "up_plus_validation":
      return { unitaryPatent: { additionalClassicStates: guidance.nonUPStates } };
    case "classic":
      return { classicValidation: { states: epAllSelectedStates(guidance) } };
    default:
      return { undecided: {} };
  }
}

function positiveInt(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n > 0 ? n : undefined;
}

export function wordsValid(text: string): boolean {
  return text.trim() === "" || positiveInt(text) !== undefined;
}

function officeDates(s: State, map: Record<string, string>): Record<string, string> {
  const active = new Set(activeOffices(s));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) if (active.has(k) && isDate(v)) out[k] = v;
  return out;
}

function officeRoutesMap(s: State): Record<string, Route> {
  const out: Record<string, Route> = {};
  if (!pctActive(s)) return out;
  for (const o of nationalOffices(s)) out[o] = routeFor(s, o);
  return out;
}

export function planParams(
  s: State,
  asOf: string,
  fxRates: Record<string, FXRate>,
  epMembership: EPMembershipData,
  overrides: Partial<{ offices: string[]; epMode: EPMode }> = {}
): Record<string, unknown> {
  const st = overrides.epMode ? { ...s, epMode: overrides.epMode } : s;
  const offices = overrides.offices ?? activeOffices(s);
  const guidance = epPathGuidanceFor(st, epMembership, offices, asOf);
  const { includedStages: stages, includedYears } = normalizeStagesAndYears(s.stages, s.years);
  const phases = [...new Set(stages.map((k) => STAGES.find((x) => x.key === k)!.phase))];
  const pages = positiveInt(s.pages);
  const sheets = positiveInt(s.sheets);
  const words = positiveInt(s.words);
  const claimsWords = positiveInt(s.claimsWords);
  const pct = pctActive(s);
  const variablesOverride: Record<string, number> = {};
  if (s.searchRequested) variablesOverride.searchRequested = 1;
  const safeClaims = Number.isFinite(Number(s.claims)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.claims)))) : 0;
  const safeIndep = Number.isFinite(Number(s.independent))
    ? Math.max(0, Math.min(safeClaims, Math.floor(Number(s.independent))))
    : 0;
  const safeMdc = Number.isFinite(Number(s.mdc)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.mdc)))) : 0;
  const params: Record<string, unknown> = {
    offices,
    entityTier: s.entity,
    entityOverrides: s.entityOverrides,
    filingRoute: s.base === "pct" ? "pctNationalPhase" : "direct",
    claimCount: safeClaims,
    independentCount: safeIndep,
    multipleDependentClaims: safeMdc,
    claimCountsByOffice: {},
    epGrantPath: epGrantPath(st, guidance),
    includedPhases: phases,
    includedYears,
    excludedLineIDs: s.excluded,
    targetCurrency: s.target,
    fxRates,
    asOf,
    variablesOverride,
    adjustForHolidays: s.adjustHolidays,
    officeFilingDates: officeDates(s, s.officeFiling),
    officePriorityDates: officeDates(s, s.officePriority),
    includedStages: stages,
    officeRoutes: officeRoutesMap(s),
    includeAttorneyFees: s.attorney,
    includeTranslationFees: s.translation,
    attorneyOverrides: s.attorneyOverrides,
    translationRateOverrides: s.translationOverrides,
    surface: "app",
  };
  if (s.isa && pct) params.pctISA = s.isa;
  if (pages !== undefined) params.pages = pages;
  if (sheets !== undefined) params.sheets = sheets;
  const pr = priorityDate(s);
  if (pr) params.priorityDate = pr;
  const filed = directFilingDate(s);
  if (filed) params.filingDate = filed;
  const granted = grantDate(s);
  if (granted) params.grantDate = granted;
  const pctFiled = pctFilingDate(s);
  if (pctFiled) params.pctFilingDate = pctFiled;
  if (s.publication.on && isDate(s.publication.value)) params.publicationDate = s.publication.value;
  if (s.translation) {
    params.wordCount = words ?? 8000;
    if (claimsWords !== undefined) params.claimsWordCount = claimsWords;
  }
  return params;
}

export function deadlineParams(s: State, asOf: string, fxRates: Record<string, FXRate>, epMembership: EPMembershipData): Record<string, unknown> {
  const pct = pctActive(s);
  const guidance = epPathGuidanceFor(s, epMembership, undefined, asOf);
  const trimmedPlanId = s.planId?.trim() ?? "";
  const params: Record<string, unknown> = {
    ...(trimmedPlanId.length > 0 ? { planId: trimmedPlanId } : {}),
    offices: activeOffices(s),
    entityTier: s.entity,
    entityOverrides: s.entityOverrides,
    filingRoute: s.base === "pct" ? "pctNationalPhase" : "direct",
    disclosureKind: s.disclosure.kind,
    epGrantPath: epGrantPath(s, guidance),
    asOf,
    targetCurrency: s.target,
    fxRates,
    adjustForHolidays: s.adjustHolidays,
    officeFilingDates: officeDates(s, s.officeFiling),
    officePriorityDates: officeDates(s, s.officePriority),
    ...(Object.keys(officeDates(s, s.officeExamRequest ?? {})).length > 0
      ? { officeExamRequestDates: officeDates(s, s.officeExamRequest ?? {}) }
      : {}),
    eventDates: Object.fromEntries(
      Object.entries(s.eventDates ?? {}).filter(([k, v]) => /^[a-z0-9._-]+$/i.test(k) && isDate(v)),
    ),
    officeRoutes: officeRoutesMap(s),
    claimCount: Number.isFinite(Number(s.claims)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.claims)))) : 0,
    surface: "app",
  };
  if (s.isa && pct) params.pctISA = s.isa;
  if (s.disclosure.on && isDate(s.disclosure.value)) params.disclosureDate = s.disclosure.value;
  const pr = priorityDate(s);
  if (pr) params.priorityDate = pr;
  const filed = directFilingDate(s);
  if (filed) params.filingDate = filed;
  const granted = grantDate(s);
  if (granted) params.grantDate = granted;
  const pctFiled = pctFilingDate(s);
  if (pctFiled) params.pctFilingDate = pctFiled;
  if (s.publication.on && isDate(s.publication.value)) params.publicationDate = s.publication.value;
  return params;
}
