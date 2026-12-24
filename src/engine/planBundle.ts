// Versioned `.ptplan.json` (PlanBundleEnvelope) and `.ptnotes.json` (NotesFileEnvelope) schemas,
// hardened validation caps, Share-Safe `.private` stripping, and canonical encoding (Phase C3).
// Port of PTService Interface/PlanBundle.swift & Impl/PlanBundleStoreImpl.swift.
// Integer-only monetary fields (zero floats); role-neutral vocabulary ONLY.

import {
  ANNOTATION_STATUSES,
  ANNOTATION_VISIBILITIES,
  isValidAnnotationAnchor,
  redactAnnotations,
  type AnnotationDeletionRef,
  type AnnotationStatus,
  type AnnotationVisibility,
  type PlanAnnotation,
  type PlanAnnotationReply,
} from "./annotations.ts";
import { isDate } from "./dates.ts";
import { PROJECT_DATE_KEYS, type DateSpec, type ProjectDateKey } from "./dateSpec.ts";
import { InvalidParamsError } from "./errors.ts";
import { minorUnitsPerMajor, ratio } from "./fx.ts";
import type { FeesScenarioBundleSpec } from "./scenarios.ts";
import { computeDeadlines, planFees } from "./service.ts";
import { utf8ByteLength } from "./sha256.ts";
import type {
  AttorneyFeeOverride,
  DisclosureKind,
  EngineData,
  EPGrantPath,
  FeeFilingRoute,
  FeeLifecycleStage,
  FeePlannerReport,
  FXRate,
  ProjectDeadlinesReport,
  TranslationRateOverride,
  UnifiedEntityTier,
} from "./types.ts";

export const PLAN_BUNDLE_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024, // 2,097,152 bytes (2 MiB)
  maxSchemaVersion: 1,
  maxAnnotations: 2_000,
  maxRepliesPerAnnotation: 200,
  maxBodyUTF8Bytes: 8_000,
  maxAuthorUTF8Bytes: 120,
  maxIdentifierUTF8Bytes: 128,
} as const;

export type PlanFileKind = "ptplan" | "ptnotes";

export const PLAN_BUNDLE_ACCEPTED_KINDS = new Set<string>(["ptplan", "pt-plan"]);
export const NOTES_FILE_ACCEPTED_KINDS = new Set<string>(["ptnotes", "pt-notes"]);

export interface CustomTimelineNote {
  id: string;
  title: string;
  startDate: string;
  endDate?: string;
  colorKey: string;
  note: string;
}

export interface PlanInputsSnapshot {
  offices: string[];
  entityTier: string;
  entityOverrides: Record<string, string>;
  filingRoute: string;
  officeRoutes: Record<string, string>;
  pctISA?: string;
  claimCount?: number;
  independentCount?: number;
  multipleDependentClaims: number;
  pages?: number;
  sheets?: number;
  wordCount?: number;
  claimsWordCount?: number;
  epGrantPathKind: string;
  epClassicStates: string[];
  epAdditionalClassicStates: string[];
  selectedStages: string[];
  includedYears?: number[];
  excludedLineIDs: string[];
  targetCurrency: string;
  asOf: string;
  adjustForHolidays: boolean;
  searchRequested: boolean;
  disclosureKind: string;
  filingIsEarliestPriority: boolean;
  disclosureDate?: string;
  priorityDate?: string;
  filingDate?: string;
  pctFilingDate?: string;
  publicationDate?: string;
  grantDate?: string;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  officeExamRequestDates?: Record<string, string>;
  eventDates?: Record<string, string>;
  includeAttorneyFees: boolean;
  includeTranslationFees: boolean;
  attorneyOverrides: Record<string, AttorneyFeeOverride>;
  translationRateOverrides: Record<string, TranslationRateOverride>;
}

export interface PlanRuleEditsSnapshot {
  fees: Record<string, Record<string, Record<string, number>>>;
  renewals: Record<string, Record<string, Record<string, number>>>;
  grace: Record<string, number>;
  deadlines: Record<string, { enabled?: boolean; terms?: Record<number, { months: number; days: number }> }>;
  feeRowDates?: Record<string, Record<string, string>>;
  renewalRowDates?: Record<string, Record<string, string>>;
}

export interface PlanBundleEnvelope {
  schemaVersion: number;
  kind: string;
  planId: string;
  title: string;
  exportedAt: string;
  verified: number;
  shareSafe: boolean;
  unverifiedNotice?: string;
  inputs: PlanInputsSnapshot;
  dateSpecs: Record<string, DateSpec>;
  customMarkers: CustomTimelineNote[];
  customScenarios: FeesScenarioBundleSpec[];
  annotations: PlanAnnotation[];
  deletedIds: AnnotationDeletionRef[];
  /** Optional browser-compatible custom fee/grace/deadline rule edits (omitted when empty). */
  customRules?: PlanRuleEditsSnapshot;
  /** Optional typed exchange rates (`{ EUR: "1.52" }`) relative to `inputs.targetCurrency` (omitted when empty). */
  manualRates?: Record<string, string>;
  /** Optional muted (selected-but-excluded) national offices (omitted when empty). */
  mutedOffices?: string[];
  /** Optional ordered national office list preserving excluded office positions (omitted when no offices muted). */
  officeOrder?: string[];
  /** Optional target European states preserved when `epGrantPathKind === "undecided"`. */
  epTargetStates?: string[];
  /** Optional saved values for toggled-off dates (e.g. `grant`, `publication`) so round-trip preserves them. */
  inactiveDates?: Record<string, string>;
  /** Optional fee line IDs marked as already paid (omitted when empty). */
  paidLineIDs?: string[];
}

export interface NotesFileEnvelope {
  schemaVersion: number;
  kind: string;
  planId: string;
  exportedAt: string;
  sourcePacketRevision?: number;
  shareSafe: boolean;
  annotations: PlanAnnotation[];
  deletedIds: AnnotationDeletionRef[];
}

export function defaultUnverifiedNotice(unverifiedOffices: string[] = []): string {
  if (unverifiedOffices.length === 0) {
    return "Estimate only — confirm all fees and deadlines against official schedules.";
  }
  return `Estimate only — unverified schedules (${unverifiedOffices.join(", ")}); confirm against official schedules.`;
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateIdentifier(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string") {
    throw new InvalidParamsError(`invalid or empty ${field}`);
  }
  if (value.trim().length === 0 || utf8ByteLength(value) > PLAN_BUNDLE_LIMITS.maxIdentifierUTF8Bytes) {
    throw new InvalidParamsError(`invalid or empty ${field}`);
  }
  if (hasControlChars(value)) {
    throw new InvalidParamsError(`${field} contains control characters`);
  }
}

function validateAnnotationsList(
  annotations: PlanAnnotation[],
  deletedIds: AnnotationDeletionRef[],
): void {
  if (annotations.length > PLAN_BUNDLE_LIMITS.maxAnnotations) {
    throw new InvalidParamsError(
      `annotation count ${annotations.length} exceeds limit ${PLAN_BUNDLE_LIMITS.maxAnnotations}`,
    );
  }
  if (deletedIds.length > PLAN_BUNDLE_LIMITS.maxAnnotations) {
    throw new InvalidParamsError(
      `deletedIds count ${deletedIds.length} exceeds limit ${PLAN_BUNDLE_LIMITS.maxAnnotations}`,
    );
  }
  const seenIDs = new Set<string>();
  for (const ann of annotations) {
    validateIdentifier(ann.id, "annotation.id");
    if (seenIDs.has(ann.id)) {
      throw new InvalidParamsError(`duplicate annotation id '${ann.id}'`);
    }
    seenIDs.add(ann.id);
    if (!isValidAnnotationAnchor(ann.anchor)) {
      throw new InvalidParamsError(`invalid annotation anchor '${ann.anchor}' on annotation '${ann.id}'`);
    }
    if (!(ANNOTATION_VISIBILITIES as readonly string[]).includes(ann.visibility)) {
      throw new InvalidParamsError(`invalid visibility '${ann.visibility}' on annotation '${ann.id}'`);
    }
    if (!(ANNOTATION_STATUSES as readonly string[]).includes(ann.status)) {
      throw new InvalidParamsError(`invalid status '${ann.status}' on annotation '${ann.id}'`);
    }
    if (utf8ByteLength(ann.body) > PLAN_BUNDLE_LIMITS.maxBodyUTF8Bytes) {
      throw new InvalidParamsError(
        `annotation '${ann.id}' body exceeds ${PLAN_BUNDLE_LIMITS.maxBodyUTF8Bytes} UTF-8 bytes`,
      );
    }
    if (ann.author !== undefined && utf8ByteLength(ann.author) > PLAN_BUNDLE_LIMITS.maxAuthorUTF8Bytes) {
      throw new InvalidParamsError(
        `annotation '${ann.id}' author exceeds ${PLAN_BUNDLE_LIMITS.maxAuthorUTF8Bytes} UTF-8 bytes`,
      );
    }
    if (ann.replies.length > PLAN_BUNDLE_LIMITS.maxRepliesPerAnnotation) {
      throw new InvalidParamsError(
        `annotation '${ann.id}' replies count exceeds ${PLAN_BUNDLE_LIMITS.maxRepliesPerAnnotation}`,
      );
    }
    const seenReplyIDs = new Set<string>();
    for (const rep of ann.replies) {
      validateIdentifier(rep.id, "reply.id");
      if (seenReplyIDs.has(rep.id)) {
        throw new InvalidParamsError(`duplicate reply id '${rep.id}' on annotation '${ann.id}'`);
      }
      seenReplyIDs.add(rep.id);
      if (utf8ByteLength(rep.body) > PLAN_BUNDLE_LIMITS.maxBodyUTF8Bytes) {
        throw new InvalidParamsError(
          `reply '${rep.id}' body exceeds ${PLAN_BUNDLE_LIMITS.maxBodyUTF8Bytes} UTF-8 bytes`,
        );
      }
      if (rep.author !== undefined && utf8ByteLength(rep.author) > PLAN_BUNDLE_LIMITS.maxAuthorUTF8Bytes) {
        throw new InvalidParamsError(
          `reply '${rep.id}' author exceeds ${PLAN_BUNDLE_LIMITS.maxAuthorUTF8Bytes} UTF-8 bytes`,
        );
      }
    }
  }
  for (const del of deletedIds) {
    validateIdentifier(del.id, "deletedIds.id");
  }
}

const VALID_ENTITY_TIERS = new Set(["standard", "small", "micro"]);
const VALID_FILING_ROUTES = new Set(["direct", "pctNationalPhase"]);
const VALID_EP_GRANT_KINDS = new Set(["undecided", "unitaryPatent", "classicValidation"]);
const VALID_DISCLOSURE_KINDS = new Set(["existing", "planned"]);
const VALID_STAGES = new Set([
  "firstFiling",
  "nationalPhase",
  "examination",
  "grant",
  "maintenance",
  "postGrantRemedy",
]);
const VALID_DATE_SPEC_MODES = new Set(["Fixed", "Linked"]);
const VALID_DATE_OFFSET_UNITS = new Set(["mo", "yr"]);
const VALID_PROJECT_DATE_KEYS = new Set<string>(PROJECT_DATE_KEYS);
const VALID_INACTIVE_DATE_KEYS = new Set<string>([...PROJECT_DATE_KEYS, "publication"]);
const VALID_PCT_ROS = new Set(["WO.CA", "WO.US", "WO.EP", "WO.IB"]);
const VALID_BUNDLE_ENTITY_NAMES = new Set(["large", "micro", "reduced90", "small", "standard"]);
const VALID_EP_STATES = new Set([
  "AL", "AT", "BA", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GE",
  "GR", "HR", "HU", "IE", "IS", "IT", "KH", "LA", "LI", "LT", "LU", "LV", "MA", "MC", "MD", "ME",
  "MK", "MT", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "SM", "TN", "TR",
]);
const MAX_BUNDLE_FEE_MINOR = 1_000_000_000_000;
const RATE_MIN_DEN = 1_000_000n;
const RATE_MAX_NUM = 1_000_000n;
const OFFICE_CODE_RE = /^[A-Z0-9][A-Z0-9.-]{0,15}$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;
const SIMPLE_TOKEN_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function assertKnownCurrency(value: unknown, field: string): string {
  if (typeof value !== "string" || !CURRENCY_CODE_RE.test(value) || minorUnitsPerMajor(value) === undefined) {
    throw new InvalidParamsError(`invalid currency '${String(value)}' for ${field}`);
  }
  return value;
}

function assertEPStateArray(value: unknown, field: string): string[] {
  const arr = assertOfficeArray(value, field);
  for (const st of arr) {
    if (!VALID_EP_STATES.has(st)) {
      throw new InvalidParamsError(`invalid European validation state '${st}' in ${field}`);
    }
  }
  return arr;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function hasUnsafeHTMLOrControl(s: string): boolean {
  return hasControlChars(s) || /[<>]/.test(s);
}

function assertCleanDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !isDate(value)) {
    throw new InvalidParamsError(`invalid ISO date for ${field}`);
  }
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year > 2199) {
    throw new InvalidParamsError(`date year out of range (1900-2199) for ${field}`);
  }
  return value;
}

function assertOptionalCleanDate(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return assertCleanDate(value, field);
}

function assertOptionalBoundedInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new InvalidParamsError(`${field} must be an integer`);
  }
  if (value < min || value > max) {
    throw new InvalidParamsError(`${field} out of range (${min}..${max})`);
  }
  return value;
}

function assertBoolean(value: unknown, field: string, fallback?: boolean): boolean {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new InvalidParamsError(`${field} must be a boolean`);
  }
  return value;
}

function assertOfficeCode(value: unknown, field: string): string {
  if (typeof value !== "string" || !OFFICE_CODE_RE.test(value)) {
    throw new InvalidParamsError(`invalid office code in ${field}`);
  }
  return value;
}

function assertOfficeArray(value: unknown, field: string, maxLen = 200): string[] {
  if (!Array.isArray(value) || value.length > maxLen) {
    throw new InvalidParamsError(`${field} must be an array of office codes`);
  }
  return value.map((item, idx) => assertOfficeCode(item, `${field}[${idx}]`));
}

function assertTokenArray(value: unknown, field: string, maxLen = 5000): string[] {
  if (!Array.isArray(value) || value.length > maxLen) {
    throw new InvalidParamsError(`${field} must be an array of identifiers`);
  }
  return value.map((item, idx) => {
    if (typeof item !== "string" || item.length === 0 || item.length > 200 || hasUnsafeHTMLOrControl(item)) {
      throw new InvalidParamsError(`invalid identifier in ${field}[${idx}]`);
    }
    return item;
  });
}

function assertStringMap(
  value: unknown,
  field: string,
  validateEntry: (k: string, v: unknown) => string,
  maxEntries = 200,
): Record<string, string> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw new InvalidParamsError(`${field} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > maxEntries) throw new InvalidParamsError(`${field} exceeds maximum entries`);
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      throw new InvalidParamsError(`disallowed key in ${field}`);
    }
    out[k] = validateEntry(k, v);
  }
  return out;
}

function validateAttorneyOverrides(value: unknown): Record<string, AttorneyFeeOverride> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw new InvalidParamsError("inputs.attorneyOverrides must be an object");
  const entries = Object.entries(value);
  if (entries.length > 200) throw new InvalidParamsError("inputs.attorneyOverrides exceeds limit");
  const out: Record<string, AttorneyFeeOverride> = {};
  for (const [office, raw] of entries) {
    assertOfficeCode(office, "inputs.attorneyOverrides key");
    if (!isPlainObject(raw)) throw new InvalidParamsError(`invalid attorney override for ${office}`);
    const cur = assertKnownCurrency(raw.currency, `attorneyOverrides.${office}`);
    const ov: AttorneyFeeOverride = { currency: cur };
    for (const stage of [
      "firstFiling",
      "nationalPhase",
      "examination",
      "grant",
      "maintenancePerYear",
    ] as const) {
      const n = assertOptionalBoundedInt(
        raw[stage],
        `inputs.attorneyOverrides.${office}.${stage}`,
        0,
        MAX_BUNDLE_FEE_MINOR,
      );
      if (n !== undefined) ov[stage] = n;
    }
    out[office] = ov;
  }
  return out;
}

function validateTranslationOverrides(value: unknown): Record<string, TranslationRateOverride> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw new InvalidParamsError("inputs.translationRateOverrides must be an object");
  const entries = Object.entries(value);
  if (entries.length > 200) throw new InvalidParamsError("inputs.translationRateOverrides exceeds limit");
  const out: Record<string, TranslationRateOverride> = {};
  for (const [office, raw] of entries) {
    assertOfficeCode(office, "inputs.translationRateOverrides key");
    if (!isPlainObject(raw)) throw new InvalidParamsError(`invalid translation override for ${office}`);
    const cur = assertKnownCurrency(raw.currency, `translationRateOverrides.${office}`);
    const rate = assertOptionalBoundedInt(
      raw.ratePer1000Words,
      `inputs.translationRateOverrides.${office}.ratePer1000Words`,
      0,
      MAX_BUNDLE_FEE_MINOR,
    );
    if (rate === undefined) {
      throw new InvalidParamsError(`missing ratePer1000Words in translationRateOverrides.${office}`);
    }
    out[office] = { currency: cur, ratePer1000Words: rate };
  }
  return out;
}

function normalizeInputs(raw: unknown): PlanInputsSnapshot {
  if (!isPlainObject(raw)) {
    throw new InvalidParamsError("invalid plan bundle JSON: inputs must be an object");
  }
  const offices = assertOfficeArray(raw.offices, "inputs.offices");
  for (const o of offices) {
    if (o.startsWith("WO.") && !VALID_PCT_ROS.has(o)) {
      throw new InvalidParamsError(`unknown PCT receiving office '${o}' in inputs.offices`);
    }
  }
  if (typeof raw.entityTier !== "string" || !VALID_ENTITY_TIERS.has(raw.entityTier)) {
    throw new InvalidParamsError(`invalid inputs.entityTier '${String(raw.entityTier)}'`);
  }
  const entityOverrides = assertStringMap(raw.entityOverrides, "inputs.entityOverrides", (k, v) => {
    assertOfficeCode(k, "inputs.entityOverrides key");
    if (typeof v !== "string" || !VALID_BUNDLE_ENTITY_NAMES.has(v)) {
      throw new InvalidParamsError(`invalid entity override '${String(v)}' for ${k}`);
    }
    return v;
  });
  if (typeof raw.filingRoute !== "string" || !VALID_FILING_ROUTES.has(raw.filingRoute)) {
    throw new InvalidParamsError(`invalid inputs.filingRoute '${String(raw.filingRoute)}'`);
  }
  const officeRoutes = assertStringMap(raw.officeRoutes, "inputs.officeRoutes", (k, v) => {
    assertOfficeCode(k, "inputs.officeRoutes key");
    if (typeof v !== "string" || !VALID_FILING_ROUTES.has(v)) {
      throw new InvalidParamsError(`invalid office route for ${k}`);
    }
    return v;
  });
  let pctISA: string | undefined;
  if (raw.pctISA !== undefined) {
    pctISA = assertOfficeCode(raw.pctISA, "inputs.pctISA");
  }
  const claimCount = assertOptionalBoundedInt(raw.claimCount, "inputs.claimCount", 0, 10_000);
  const independentCount = assertOptionalBoundedInt(raw.independentCount, "inputs.independentCount", 0, 10_000);
  const multipleDependentClaims =
    assertOptionalBoundedInt(raw.multipleDependentClaims, "inputs.multipleDependentClaims", 0, 10_000) ?? 0;
  const pages = assertOptionalBoundedInt(raw.pages, "inputs.pages", 0, 100_000);
  const sheets = assertOptionalBoundedInt(raw.sheets, "inputs.sheets", 0, 100_000);
  const wordCount = assertOptionalBoundedInt(raw.wordCount, "inputs.wordCount", 0, 10_000_000);
  const claimsWordCount = assertOptionalBoundedInt(raw.claimsWordCount, "inputs.claimsWordCount", 0, 10_000_000);

  const epGrantPathKind = raw.epGrantPathKind === undefined ? "undecided" : raw.epGrantPathKind;
  if (typeof epGrantPathKind !== "string" || !VALID_EP_GRANT_KINDS.has(epGrantPathKind)) {
    throw new InvalidParamsError(`invalid inputs.epGrantPathKind '${String(epGrantPathKind)}'`);
  }
  const epClassicStates =
    raw.epClassicStates === undefined ? [] : assertEPStateArray(raw.epClassicStates, "inputs.epClassicStates");
  const epAdditionalClassicStates =
    raw.epAdditionalClassicStates === undefined
      ? []
      : assertEPStateArray(raw.epAdditionalClassicStates, "inputs.epAdditionalClassicStates");

  if (!Array.isArray(raw.selectedStages) || raw.selectedStages.length > 10) {
    throw new InvalidParamsError("inputs.selectedStages must be an array");
  }
  const selectedStages = raw.selectedStages.map((st, idx) => {
    if (typeof st !== "string" || !VALID_STAGES.has(st)) {
      throw new InvalidParamsError(`invalid stage in inputs.selectedStages[${idx}]`);
    }
    return st;
  });

  let includedYears: number[] | undefined;
  if (raw.includedYears !== undefined) {
    if (!Array.isArray(raw.includedYears) || raw.includedYears.length > 25) {
      throw new InvalidParamsError("inputs.includedYears must be an array of integers 1..20");
    }
    includedYears = raw.includedYears.map((y, idx) => {
      const n = assertOptionalBoundedInt(y, `inputs.includedYears[${idx}]`, 1, 20);
      if (n === undefined) throw new InvalidParamsError(`invalid inputs.includedYears[${idx}]`);
      return n;
    });
  }

  const excludedLineIDs =
    raw.excludedLineIDs === undefined ? [] : assertTokenArray(raw.excludedLineIDs, "inputs.excludedLineIDs");

  const targetCurrency = assertKnownCurrency(raw.targetCurrency, "inputs.targetCurrency");
  const asOf = assertCleanDate(raw.asOf, "inputs.asOf");
  const adjustForHolidays = assertBoolean(raw.adjustForHolidays, "inputs.adjustForHolidays", false);
  const searchRequested = assertBoolean(raw.searchRequested, "inputs.searchRequested", false);

  const disclosureKind = raw.disclosureKind === undefined ? "existing" : raw.disclosureKind;
  if (typeof disclosureKind !== "string" || !VALID_DISCLOSURE_KINDS.has(disclosureKind)) {
    throw new InvalidParamsError(`invalid inputs.disclosureKind '${String(disclosureKind)}'`);
  }
  const filingIsEarliestPriority = assertBoolean(
    raw.filingIsEarliestPriority,
    "inputs.filingIsEarliestPriority",
    false,
  );
  const disclosureDate = assertOptionalCleanDate(raw.disclosureDate, "inputs.disclosureDate");
  const priorityDate = assertOptionalCleanDate(raw.priorityDate, "inputs.priorityDate");
  const filingDate = assertOptionalCleanDate(raw.filingDate, "inputs.filingDate");
  const pctFilingDate = assertOptionalCleanDate(raw.pctFilingDate, "inputs.pctFilingDate");
  const publicationDate = assertOptionalCleanDate(raw.publicationDate, "inputs.publicationDate");
  const grantDate = assertOptionalCleanDate(raw.grantDate, "inputs.grantDate");

  const officeFilingDates = assertStringMap(raw.officeFilingDates, "inputs.officeFilingDates", (k, v) => {
    assertOfficeCode(k, "inputs.officeFilingDates key");
    return assertCleanDate(v, `inputs.officeFilingDates.${k}`);
  });
  const officePriorityDates = assertStringMap(raw.officePriorityDates, "inputs.officePriorityDates", (k, v) => {
    assertOfficeCode(k, "inputs.officePriorityDates key");
    return assertCleanDate(v, `inputs.officePriorityDates.${k}`);
  });
  const officeExamRequestDates =
    raw.officeExamRequestDates === undefined
      ? undefined
      : assertStringMap(raw.officeExamRequestDates, "inputs.officeExamRequestDates", (k, v) => {
          assertOfficeCode(k, "inputs.officeExamRequestDates key");
          return assertCleanDate(v, `inputs.officeExamRequestDates.${k}`);
        });
  const eventDates =
    raw.eventDates === undefined
      ? undefined
      : assertStringMap(raw.eventDates, "inputs.eventDates", (k, v) => {
          if (!k.trim()) throw new InvalidParamsError("inputs.eventDates key must not be empty");
          return assertCleanDate(v, `inputs.eventDates.${k}`);
        });

  const includeAttorneyFees = assertBoolean(raw.includeAttorneyFees, "inputs.includeAttorneyFees", false);
  const includeTranslationFees = assertBoolean(raw.includeTranslationFees, "inputs.includeTranslationFees", false);
  const attorneyOverrides = validateAttorneyOverrides(raw.attorneyOverrides);
  const translationRateOverrides = validateTranslationOverrides(raw.translationRateOverrides);

  const out: PlanInputsSnapshot = {
    offices,
    entityTier: raw.entityTier,
    entityOverrides,
    filingRoute: raw.filingRoute,
    officeRoutes,
    multipleDependentClaims,
    epGrantPathKind,
    epClassicStates,
    epAdditionalClassicStates,
    selectedStages,
    excludedLineIDs,
    targetCurrency,
    asOf,
    adjustForHolidays,
    searchRequested,
    disclosureKind,
    filingIsEarliestPriority,
    officeFilingDates,
    officePriorityDates,
    includeAttorneyFees,
    includeTranslationFees,
    attorneyOverrides,
    translationRateOverrides,
  };
  if (pctISA !== undefined) out.pctISA = pctISA;
  if (claimCount !== undefined) out.claimCount = claimCount;
  if (independentCount !== undefined) out.independentCount = independentCount;
  if (pages !== undefined) out.pages = pages;
  if (sheets !== undefined) out.sheets = sheets;
  if (wordCount !== undefined) out.wordCount = wordCount;
  if (claimsWordCount !== undefined) out.claimsWordCount = claimsWordCount;
  if (includedYears !== undefined) out.includedYears = includedYears;
  if (disclosureDate !== undefined) out.disclosureDate = disclosureDate;
  if (priorityDate !== undefined) out.priorityDate = priorityDate;
  if (filingDate !== undefined) out.filingDate = filingDate;
  if (pctFilingDate !== undefined) out.pctFilingDate = pctFilingDate;
  if (publicationDate !== undefined) out.publicationDate = publicationDate;
  if (grantDate !== undefined) out.grantDate = grantDate;
  if (officeExamRequestDates !== undefined && Object.keys(officeExamRequestDates).length > 0) {
    out.officeExamRequestDates = officeExamRequestDates;
  }
  if (eventDates !== undefined && Object.keys(eventDates).length > 0) out.eventDates = eventDates;
  return out;
}

function normalizeDateSpecs(raw: unknown): Record<string, DateSpec> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) throw new InvalidParamsError("dateSpecs must be an object");
  const out: Record<string, DateSpec> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!VALID_PROJECT_DATE_KEYS.has(k)) throw new InvalidParamsError(`invalid dateSpecs key '${k}'`);
    if (!isPlainObject(v)) throw new InvalidParamsError(`invalid dateSpecs.${k}`);
    const enabled = assertBoolean(v.enabled, `dateSpecs.${k}.enabled`);
    if (typeof v.mode !== "string" || !VALID_DATE_SPEC_MODES.has(v.mode)) {
      throw new InvalidParamsError(`invalid dateSpecs.${k}.mode`);
    }
    const fixedDay = assertCleanDate(v.fixedDay, `dateSpecs.${k}.fixedDay`);
    if (typeof v.anchor !== "string" || !VALID_PROJECT_DATE_KEYS.has(v.anchor)) {
      throw new InvalidParamsError(`invalid dateSpecs.${k}.anchor`);
    }
    const offsetValue = assertOptionalBoundedInt(v.offsetValue, `dateSpecs.${k}.offsetValue`, -1200, 1200);
    if (offsetValue === undefined) throw new InvalidParamsError(`invalid dateSpecs.${k}.offsetValue`);
    if (typeof v.offsetUnit !== "string" || !VALID_DATE_OFFSET_UNITS.has(v.offsetUnit)) {
      throw new InvalidParamsError(`invalid dateSpecs.${k}.offsetUnit`);
    }
    out[k] = {
      enabled,
      mode: v.mode as DateSpec["mode"],
      fixedDay,
      anchor: v.anchor as ProjectDateKey,
      offsetValue,
      offsetUnit: v.offsetUnit as DateSpec["offsetUnit"],
    };
  }
  return out;
}

function normalizeCustomMarkers(raw: unknown): CustomTimelineNote[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 500) {
    throw new InvalidParamsError("customMarkers must be an array (max 500)");
  }
  return raw.map((m, idx) => {
    if (!isPlainObject(m)) throw new InvalidParamsError(`invalid customMarkers[${idx}]`);
    validateIdentifier(m.id, `customMarkers[${idx}].id`);
    if (typeof m.title !== "string" || utf8ByteLength(m.title) > 256 || hasControlChars(m.title)) {
      throw new InvalidParamsError(`invalid customMarkers[${idx}].title`);
    }
    const startDate = assertCleanDate(m.startDate, `customMarkers[${idx}].startDate`);
    const endDate = assertOptionalCleanDate(m.endDate, `customMarkers[${idx}].endDate`);
    if (typeof m.colorKey !== "string" || !HEX_COLOR_RE.test(m.colorKey)) {
      throw new InvalidParamsError(`invalid customMarkers[${idx}].colorKey`);
    }
    if (typeof m.note !== "string" || utf8ByteLength(m.note) > 2000) {
      throw new InvalidParamsError(`invalid customMarkers[${idx}].note`);
    }
    const out: CustomTimelineNote = {
      id: m.id,
      title: m.title,
      startDate,
      colorKey: m.colorKey,
      note: m.note,
    };
    if (endDate !== undefined) out.endDate = endDate;
    return out;
  });
}

const VALID_SCENARIO_EP_MODES = new Set(["undecided", "up", "up_plus_validation", "classic"]);

function normalizeCustomScenarios(raw: unknown): FeesScenarioBundleSpec[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 50) {
    throw new InvalidParamsError("customScenarios must be an array (max 50)");
  }
  return raw.map((sc, idx) => {
    if (!isPlainObject(sc)) throw new InvalidParamsError(`invalid customScenarios[${idx}]`);
    validateIdentifier(sc.id, `customScenarios[${idx}].id`);
    if (typeof sc.name !== "string" || utf8ByteLength(sc.name) > 128 || hasControlChars(sc.name)) {
      throw new InvalidParamsError(`invalid customScenarios[${idx}].name`);
    }
    const offices = assertOfficeArray(sc.offices, `customScenarios[${idx}].offices`);
    const out: FeesScenarioBundleSpec = {
      id: sc.id,
      name: sc.name,
      offices,
      isCustom: typeof sc.isCustom === "boolean" ? sc.isCustom : true,
    };
    if (sc.epStates !== undefined) {
      out.epStates = assertEPStateArray(sc.epStates, `customScenarios[${idx}].epStates`);
    }
    if (sc.baseRoute !== undefined) {
      if (typeof sc.baseRoute !== "string" || !VALID_FILING_ROUTES.has(sc.baseRoute)) {
        throw new InvalidParamsError(`invalid customScenarios[${idx}].baseRoute`);
      }
      out.baseRoute = sc.baseRoute as FeeFilingRoute;
    }
    if (sc.ro !== undefined) {
      if (typeof sc.ro !== "string" || !VALID_PCT_ROS.has(sc.ro)) {
        throw new InvalidParamsError(`invalid customScenarios[${idx}].ro`);
      }
      out.ro = sc.ro;
    }
    if (sc.isa !== undefined) {
      if (typeof sc.isa !== "string") {
        throw new InvalidParamsError(`invalid customScenarios[${idx}].isa`);
      }
      out.isa = sc.isa === "" ? "" : assertOfficeCode(sc.isa, `customScenarios[${idx}].isa`);
    }
    if (sc.entityTier !== undefined) {
      if (typeof sc.entityTier !== "string" || !VALID_ENTITY_TIERS.has(sc.entityTier)) {
        throw new InvalidParamsError(`invalid customScenarios[${idx}].entityTier`);
      }
      out.entityTier = sc.entityTier as UnifiedEntityTier;
    }
    if (sc.epMode !== undefined) {
      if (typeof sc.epMode !== "string" || !VALID_SCENARIO_EP_MODES.has(sc.epMode)) {
        throw new InvalidParamsError(`invalid customScenarios[${idx}].epMode`);
      }
      out.epMode = sc.epMode as FeesScenarioBundleSpec["epMode"];
    }
    if (sc.officeRoutes !== undefined) {
      out.officeRoutes = assertStringMap(sc.officeRoutes, `customScenarios[${idx}].officeRoutes`, (k, v) => {
        assertOfficeCode(k, `customScenarios[${idx}].officeRoutes key`);
        if (typeof v !== "string" || !VALID_FILING_ROUTES.has(v)) {
          throw new InvalidParamsError(`invalid office route in customScenarios[${idx}].officeRoutes.${k}`);
        }
        return v;
      }) as Record<string, FeeFilingRoute>;
    }
    if (sc.includeAttorneyFees !== undefined) {
      out.includeAttorneyFees = assertBoolean(
        sc.includeAttorneyFees,
        `customScenarios[${idx}].includeAttorneyFees`,
      );
    }
    if (sc.includeTranslationFees !== undefined) {
      out.includeTranslationFees = assertBoolean(
        sc.includeTranslationFees,
        `customScenarios[${idx}].includeTranslationFees`,
      );
    }
    if (sc.isLegacyIncomplete !== undefined) {
      out.isLegacyIncomplete = assertBoolean(
        sc.isLegacyIncomplete,
        `customScenarios[${idx}].isLegacyIncomplete`,
      );
    }
    return out;
  });
}

function normalizeManualRates(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  const map = assertStringMap(raw, "manualRates", (k, v) => {
    assertKnownCurrency(k, "manualRates currency");
    if (typeof v !== "string") {
      throw new InvalidParamsError(`invalid FX rate for ${k} in manualRates`);
    }
    const r = ratio(v.trim());
    if (r === undefined) {
      throw new InvalidParamsError(`invalid FX rate for ${k} in manualRates`);
    }
    const [num, den] = r;
    if (num <= 0n || num * RATE_MIN_DEN < den || num > den * RATE_MAX_NUM) {
      throw new InvalidParamsError(`FX rate out of range for ${k} in manualRates`);
    }
    return v.trim();
  });
  return Object.keys(map).length > 0 ? map : undefined;
}

function normalizeRowDateTable(raw: unknown, field: string): Record<string, Record<string, string>> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw new InvalidParamsError(`${field} must be an object`);
  const out: Record<string, Record<string, string>> = {};
  for (const [office, items] of Object.entries(raw)) {
    assertOfficeCode(office, `${field} office`);
    if (!isPlainObject(items)) throw new InvalidParamsError(`${field}.${office} must be an object`);
    const itemMap: Record<string, string> = {};
    for (const [itemId, eff] of Object.entries(items)) {
      if (!SIMPLE_TOKEN_RE.test(itemId)) throw new InvalidParamsError(`invalid item id in ${field}.${office}`);
      itemMap[itemId] = assertCleanDate(eff, `${field}.${office}.${itemId}`);
    }
    if (Object.keys(itemMap).length > 0) out[office] = itemMap;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeAmountTable(
  raw: unknown,
  field: string,
): Record<string, Record<string, Record<string, number>>> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) throw new InvalidParamsError(`${field} must be an object`);
  const out: Record<string, Record<string, Record<string, number>>> = {};
  for (const [office, items] of Object.entries(raw)) {
    assertOfficeCode(office, `${field} office`);
    if (!isPlainObject(items)) throw new InvalidParamsError(`${field}.${office} must be an object`);
    const itemMap: Record<string, Record<string, number>> = {};
    for (const [itemId, entities] of Object.entries(items)) {
      if (!SIMPLE_TOKEN_RE.test(itemId)) throw new InvalidParamsError(`invalid item id in ${field}.${office}`);
      if (!isPlainObject(entities)) throw new InvalidParamsError(`${field}.${office}.${itemId} must be an object`);
      const entMap: Record<string, number> = {};
      for (const [ent, amt] of Object.entries(entities)) {
        if (!VALID_BUNDLE_ENTITY_NAMES.has(ent)) throw new InvalidParamsError(`invalid entity '${ent}' in ${field}.${office}.${itemId}`);
        const n = assertOptionalBoundedInt(amt, `${field}.${office}.${itemId}.${ent}`, 0, MAX_BUNDLE_FEE_MINOR);
        if (n === undefined) throw new InvalidParamsError(`invalid amount in ${field}.${office}.${itemId}.${ent}`);
        entMap[ent] = n;
      }
      if (Object.keys(entMap).length > 0) itemMap[itemId] = entMap;
    }
    if (Object.keys(itemMap).length > 0) out[office] = itemMap;
  }
  return out;
}

function normalizeCustomRules(raw: unknown): PlanRuleEditsSnapshot | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw new InvalidParamsError("customRules must be an object");
  const fees = normalizeAmountTable(raw.fees, "customRules.fees");
  const renewals = normalizeAmountTable(raw.renewals, "customRules.renewals");
  const grace: Record<string, number> = {};
  if (raw.grace !== undefined) {
    if (!isPlainObject(raw.grace)) throw new InvalidParamsError("customRules.grace must be an object");
    for (const [office, months] of Object.entries(raw.grace)) {
      assertOfficeCode(office, "customRules.grace office");
      const m = assertOptionalBoundedInt(months, `customRules.grace.${office}`, 0, 36);
      if (m === undefined) throw new InvalidParamsError(`invalid customRules.grace.${office}`);
      grace[office] = m;
    }
  }
  const deadlines: PlanRuleEditsSnapshot["deadlines"] = {};
  if (raw.deadlines !== undefined) {
    if (!isPlainObject(raw.deadlines)) throw new InvalidParamsError("customRules.deadlines must be an object");
    for (const [ruleId, edit] of Object.entries(raw.deadlines)) {
      if (!SIMPLE_TOKEN_RE.test(ruleId)) throw new InvalidParamsError("invalid rule id in customRules.deadlines");
      if (!isPlainObject(edit)) throw new InvalidParamsError(`invalid customRules.deadlines.${ruleId}`);
      const next: { enabled?: boolean; terms?: Record<number, { months: number; days: number }> } = {};
      if (edit.enabled !== undefined) next.enabled = assertBoolean(edit.enabled, `customRules.deadlines.${ruleId}.enabled`);
      if (edit.terms !== undefined) {
        if (!isPlainObject(edit.terms)) throw new InvalidParamsError(`invalid customRules.deadlines.${ruleId}.terms`);
        const terms: Record<number, { months: number; days: number }> = {};
        for (const [idxStr, term] of Object.entries(edit.terms)) {
          if (!/^\d+$/.test(idxStr) || Number(idxStr) > 20) {
            throw new InvalidParamsError(`invalid term index in customRules.deadlines.${ruleId}`);
          }
          if (!isPlainObject(term)) throw new InvalidParamsError(`invalid term in customRules.deadlines.${ruleId}`);
          const months = assertOptionalBoundedInt(term.months, `customRules.deadlines.${ruleId}.terms.${idxStr}.months`, -1200, 1200);
          const days = assertOptionalBoundedInt(term.days, `customRules.deadlines.${ruleId}.terms.${idxStr}.days`, -1200, 1200);
          if (months === undefined || days === undefined) {
            throw new InvalidParamsError(`missing months/days in customRules.deadlines.${ruleId}`);
          }
          terms[Number(idxStr)] = { months, days };
        }
        if (Object.keys(terms).length > 0) next.terms = terms;
      }
      if (next.enabled !== undefined || next.terms !== undefined) deadlines[ruleId] = next;
    }
  }
  const feeRowDates = normalizeRowDateTable(raw.feeRowDates, "customRules.feeRowDates");
  const renewalRowDates = normalizeRowDateTable(raw.renewalRowDates, "customRules.renewalRowDates");
  const hasAny =
    Object.keys(fees).length > 0 ||
    Object.keys(renewals).length > 0 ||
    Object.keys(grace).length > 0 ||
    Object.keys(deadlines).length > 0;
  if (!hasAny) return undefined;
  const out: PlanRuleEditsSnapshot = { fees, renewals, grace, deadlines };
  if (feeRowDates) out.feeRowDates = feeRowDates;
  if (renewalRowDates) out.renewalRowDates = renewalRowDates;
  return out;
}

export function validatePlanBundle(bundle: PlanBundleEnvelope): void {
  if (
    !Number.isInteger(bundle.schemaVersion) ||
    bundle.schemaVersion < 1 ||
    bundle.schemaVersion > PLAN_BUNDLE_LIMITS.maxSchemaVersion
  ) {
    throw new InvalidParamsError(
      `unsupported plan bundle schemaVersion ${bundle.schemaVersion}; maximum supported is ${PLAN_BUNDLE_LIMITS.maxSchemaVersion}`,
    );
  }
  if (!PLAN_BUNDLE_ACCEPTED_KINDS.has(bundle.kind)) {
    throw new InvalidParamsError(`unsupported plan bundle kind '${bundle.kind}'`);
  }
  validateIdentifier(bundle.planId, "planId");
  if (typeof bundle.title !== "string" || utf8ByteLength(bundle.title) > 512 || hasControlChars(bundle.title)) {
    throw new InvalidParamsError("invalid plan bundle title");
  }
  if (typeof bundle.exportedAt !== "string" || utf8ByteLength(bundle.exportedAt) > 64 || hasControlChars(bundle.exportedAt)) {
    throw new InvalidParamsError("invalid plan bundle exportedAt");
  }
  normalizeInputs(bundle.inputs);
  normalizeDateSpecs(bundle.dateSpecs);
  normalizeCustomMarkers(bundle.customMarkers);
  normalizeCustomScenarios(bundle.customScenarios);
  if (bundle.manualRates !== undefined) normalizeManualRates(bundle.manualRates);
  if (bundle.customRules !== undefined) normalizeCustomRules(bundle.customRules);
  if (bundle.mutedOffices !== undefined) assertOfficeArray(bundle.mutedOffices, "mutedOffices");
  if (bundle.paidLineIDs !== undefined) assertTokenArray(bundle.paidLineIDs, "paidLineIDs");
  validateAnnotationsList(bundle.annotations, bundle.deletedIds);
}

export function validateNotesFile(notes: NotesFileEnvelope): void {
  if (
    !Number.isInteger(notes.schemaVersion) ||
    notes.schemaVersion < 1 ||
    notes.schemaVersion > PLAN_BUNDLE_LIMITS.maxSchemaVersion
  ) {
    throw new InvalidParamsError(
      `unsupported notes file schemaVersion ${notes.schemaVersion}; maximum supported is ${PLAN_BUNDLE_LIMITS.maxSchemaVersion}`,
    );
  }
  if (!NOTES_FILE_ACCEPTED_KINDS.has(notes.kind)) {
    throw new InvalidParamsError(`unsupported notes file kind '${notes.kind}'`);
  }
  validateIdentifier(notes.planId, "planId");
  if (typeof notes.exportedAt !== "string" || utf8ByteLength(notes.exportedAt) > 64 || hasControlChars(notes.exportedAt)) {
    throw new InvalidParamsError("invalid notes file exportedAt");
  }
  validateAnnotationsList(notes.annotations, notes.deletedIds);
}

function normalizeReply(raw: unknown): PlanAnnotationReply {
  if (raw === null || typeof raw !== "object") {
    throw new InvalidParamsError("invalid reply object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.body !== "string" || typeof r.createdAt !== "string") {
    throw new InvalidParamsError("reply missing required fields");
  }
  const out: PlanAnnotationReply = { id: r.id, body: r.body, createdAt: r.createdAt };
  if (typeof r.author === "string") out.author = r.author;
  return out;
}

function normalizeAnnotation(raw: unknown): PlanAnnotation {
  if (raw === null || typeof raw !== "object") {
    throw new InvalidParamsError("invalid annotation object");
  }
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== "string" ||
    typeof r.anchor !== "string" ||
    typeof r.body !== "string" ||
    typeof r.createdAt !== "string"
  ) {
    throw new InvalidParamsError("annotation missing required fields");
  }
  const visibility = (typeof r.visibility === "string" ? r.visibility : "shared") as AnnotationVisibility;
  const status = (typeof r.status === "string" ? r.status : "open") as AnnotationStatus;
  const out: PlanAnnotation = {
    id: r.id,
    anchor: r.anchor,
    visibility,
    status,
    body: r.body,
    createdAt: r.createdAt,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : r.createdAt,
    baseRevision: typeof r.baseRevision === "number" && Number.isInteger(r.baseRevision) ? r.baseRevision : 0,
    revision: typeof r.revision === "number" && Number.isInteger(r.revision) ? r.revision : 1,
    replies: Array.isArray(r.replies) ? r.replies.map(normalizeReply) : [],
  };
  if (typeof r.author === "string") out.author = r.author;
  if (typeof r.parentID === "string") out.parentID = r.parentID;
  return out;
}

function normalizeDeletionRef(raw: unknown): AnnotationDeletionRef {
  if (raw === null || typeof raw !== "object") throw new InvalidParamsError("invalid deletedIds entry");
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.baseRevision !== "number" || !Number.isInteger(r.baseRevision)) {
    throw new InvalidParamsError("deletedIds entry missing id or baseRevision");
  }
  const out: AnnotationDeletionRef = { id: r.id, baseRevision: r.baseRevision };
  if (typeof r.deletedAt === "string") out.deletedAt = r.deletedAt;
  return out;
}

function canonicalizeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonicalizeKeys(v);
    }
    return out;
  }
  return value;
}

export function encodePlanBundle(bundle: PlanBundleEnvelope, includePrivate = false): string {
  const prepared: PlanBundleEnvelope = {
    ...bundle,
    inputs: includePrivate
      ? {
          ...bundle.inputs,
          attorneyOverrides: { ...(bundle.inputs.attorneyOverrides ?? {}) },
          translationRateOverrides: { ...(bundle.inputs.translationRateOverrides ?? {}) },
        }
      : {
          ...bundle.inputs,
          attorneyOverrides: {},
          translationRateOverrides: {},
        },
    customMarkers: includePrivate
      ? bundle.customMarkers.map((m) => ({ ...m }))
      : bundle.customMarkers.map((m) => ({ ...m, note: "" })),
    annotations: includePrivate
      ? [...bundle.annotations]
      : bundle.annotations.filter((a) => a.visibility !== "private"),
  };
  const hasPrivateAnnotations = prepared.annotations.some((a) => a.visibility === "private");
  const hasAttorneyOverrides = Object.keys(prepared.inputs.attorneyOverrides ?? {}).length > 0;
  const hasTranslationOverrides = Object.keys(prepared.inputs.translationRateOverrides ?? {}).length > 0;
  const hasMarkerNotes = prepared.customMarkers.some((m) => m.note.trim().length > 0);
  prepared.shareSafe =
    !hasPrivateAnnotations &&
    !hasAttorneyOverrides &&
    !hasTranslationOverrides &&
    !hasMarkerNotes;
  validatePlanBundle(prepared);
  const text = JSON.stringify(canonicalizeKeys(prepared), null, 2) + "\n";
  if (utf8ByteLength(text) > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    throw new InvalidParamsError(
      `encoded plan bundle exceeds ${PLAN_BUNDLE_LIMITS.maxFileBytes} bytes`,
    );
  }
  return text;
}

export function encodeNotesFile(notes: NotesFileEnvelope, includePrivate = false): string {
  const prepared: NotesFileEnvelope = {
    ...notes,
    annotations: includePrivate
      ? [...notes.annotations]
      : notes.annotations.filter((a) => a.visibility !== "private"),
  };
  prepared.shareSafe = includePrivate
    ? !prepared.annotations.some((a) => a.visibility === "private")
    : true;
  validateNotesFile(prepared);
  const text = JSON.stringify(canonicalizeKeys(prepared), null, 2) + "\n";
  if (utf8ByteLength(text) > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    throw new InvalidParamsError(
      `encoded notes file exceeds ${PLAN_BUNDLE_LIMITS.maxFileBytes} bytes`,
    );
  }
  return text;
}

export function detectPlanFileKind(rawText: string): PlanFileKind {
  if (utf8ByteLength(rawText) > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    throw new InvalidParamsError(`file exceeds ${PLAN_BUNDLE_LIMITS.maxFileBytes} bytes limit`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new InvalidParamsError("invalid JSON in bundle file");
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new InvalidParamsError("cannot detect bundle kind");
  }
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.schemaVersion === "number" &&
    (!Number.isInteger(obj.schemaVersion) ||
      obj.schemaVersion < 1 ||
      obj.schemaVersion > PLAN_BUNDLE_LIMITS.maxSchemaVersion)
  ) {
    throw new InvalidParamsError(
      `unsupported schemaVersion ${obj.schemaVersion}; maximum supported is ${PLAN_BUNDLE_LIMITS.maxSchemaVersion}`,
    );
  }
  if (typeof obj.kind !== "string") throw new InvalidParamsError("cannot detect bundle kind");
  if (PLAN_BUNDLE_ACCEPTED_KINDS.has(obj.kind)) return "ptplan";
  if (NOTES_FILE_ACCEPTED_KINDS.has(obj.kind)) return "ptnotes";
  throw new InvalidParamsError(`unsupported bundle kind '${obj.kind}'`);
}

export function decodePlanBundle(rawText: string): PlanBundleEnvelope {
  if (utf8ByteLength(rawText) > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    throw new InvalidParamsError(`plan bundle exceeds ${PLAN_BUNDLE_LIMITS.maxFileBytes} bytes limit`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new InvalidParamsError(
      `invalid plan bundle JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new InvalidParamsError("invalid plan bundle JSON");
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r.schemaVersion !== "number" || typeof r.kind !== "string") {
    throw new InvalidParamsError("invalid plan bundle JSON: missing schemaVersion or kind");
  }
  if (r.schemaVersion < 1 || r.schemaVersion > PLAN_BUNDLE_LIMITS.maxSchemaVersion) {
    throw new InvalidParamsError(
      `unsupported plan bundle schemaVersion ${r.schemaVersion}; maximum supported is ${PLAN_BUNDLE_LIMITS.maxSchemaVersion}`,
    );
  }
  if (!PLAN_BUNDLE_ACCEPTED_KINDS.has(r.kind)) {
    throw new InvalidParamsError(`unexpected plan bundle kind '${r.kind}'`);
  }
  if (
    typeof r.planId !== "string" ||
    typeof r.exportedAt !== "string" ||
    r.inputs === null ||
    typeof r.inputs !== "object"
  ) {
    throw new InvalidParamsError("invalid plan bundle JSON: missing planId, exportedAt, or inputs");
  }

  const bundle: PlanBundleEnvelope = {
    schemaVersion: r.schemaVersion,
    kind: r.kind,
    planId: r.planId,
    title: typeof r.title === "string" ? r.title : "",
    exportedAt: r.exportedAt,
    verified: typeof r.verified === "number" && Number.isInteger(r.verified) ? r.verified : 0,
    shareSafe: typeof r.shareSafe === "boolean" ? r.shareSafe : true,
    inputs: normalizeInputs(r.inputs),
    dateSpecs: normalizeDateSpecs(r.dateSpecs),
    customMarkers: normalizeCustomMarkers(r.customMarkers),
    customScenarios: normalizeCustomScenarios(r.customScenarios),
    annotations: Array.isArray(r.annotations) ? r.annotations.map(normalizeAnnotation) : [],
    deletedIds: Array.isArray(r.deletedIds) ? r.deletedIds.map(normalizeDeletionRef) : [],
  };
  if (typeof r.unverifiedNotice === "string" && utf8ByteLength(r.unverifiedNotice) <= 2000 && !hasControlChars(r.unverifiedNotice)) {
    bundle.unverifiedNotice = r.unverifiedNotice;
  }
  const manualRates = normalizeManualRates(r.manualRates);
  if (manualRates) bundle.manualRates = manualRates;
  const customRules = normalizeCustomRules(r.customRules);
  if (customRules) bundle.customRules = customRules;
  if (r.mutedOffices !== undefined) {
    const muted = assertOfficeArray(r.mutedOffices, "mutedOffices");
    if (muted.length > 0) bundle.mutedOffices = muted;
  }
  if (r.officeOrder !== undefined) {
    const order = assertOfficeArray(r.officeOrder, "officeOrder");
    if (order.length > 0) bundle.officeOrder = order;
  }
  if (r.epTargetStates !== undefined) {
    const epTargets = assertEPStateArray(r.epTargetStates, "epTargetStates");
    bundle.epTargetStates = epTargets;
  }
  if (r.inactiveDates !== undefined) {
    const inact = assertStringMap(r.inactiveDates, "inactiveDates", (k, v) => {
      if (!VALID_INACTIVE_DATE_KEYS.has(k)) throw new InvalidParamsError(`invalid inactiveDates key '${k}'`);
      return assertCleanDate(v, `inactiveDates.${k}`);
    });
    if (Object.keys(inact).length > 0) bundle.inactiveDates = inact;
  }
  if (r.paidLineIDs !== undefined) {
    const paid = assertTokenArray(r.paidLineIDs, "paidLineIDs");
    if (paid.length > 0) bundle.paidLineIDs = paid;
  }
  validatePlanBundle(bundle);
  return bundle;
}

export function decodeNotesFile(rawText: string): NotesFileEnvelope {
  if (utf8ByteLength(rawText) > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    throw new InvalidParamsError(`notes file exceeds ${PLAN_BUNDLE_LIMITS.maxFileBytes} bytes limit`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new InvalidParamsError(
      `invalid notes file JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new InvalidParamsError("invalid notes file JSON");
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r.schemaVersion !== "number" || typeof r.kind !== "string") {
    throw new InvalidParamsError("invalid notes file JSON: missing schemaVersion or kind");
  }
  if (r.schemaVersion < 1 || r.schemaVersion > PLAN_BUNDLE_LIMITS.maxSchemaVersion) {
    throw new InvalidParamsError(
      `unsupported notes file schemaVersion ${r.schemaVersion}; maximum supported is ${PLAN_BUNDLE_LIMITS.maxSchemaVersion}`,
    );
  }
  if (!NOTES_FILE_ACCEPTED_KINDS.has(r.kind)) {
    throw new InvalidParamsError(`unexpected notes file kind '${r.kind}'`);
  }
  if (typeof r.planId !== "string" || typeof r.exportedAt !== "string") {
    throw new InvalidParamsError("invalid notes file JSON: missing planId or exportedAt");
  }

  const notes: NotesFileEnvelope = {
    schemaVersion: r.schemaVersion,
    kind: r.kind,
    planId: r.planId,
    exportedAt: r.exportedAt,
    shareSafe: typeof r.shareSafe === "boolean" ? r.shareSafe : true,
    annotations: Array.isArray(r.annotations) ? r.annotations.map(normalizeAnnotation) : [],
    deletedIds: Array.isArray(r.deletedIds) ? r.deletedIds.map(normalizeDeletionRef) : [],
  };
  if (typeof r.sourcePacketRevision === "number" && Number.isInteger(r.sourcePacketRevision)) {
    notes.sourcePacketRevision = r.sourcePacketRevision;
  }
  validateNotesFile(notes);
  return notes;
}

export function redactPlanBundle(bundle: PlanBundleEnvelope): PlanBundleEnvelope {
  return { ...bundle, annotations: redactAnnotations(bundle.annotations) };
}

export function redactNotesFile(notes: NotesFileEnvelope): NotesFileEnvelope {
  return { ...notes, annotations: redactAnnotations(notes.annotations) };
}

function epGrantPathFromInputs(inputs: PlanInputsSnapshot): EPGrantPath {
  switch (inputs.epGrantPathKind) {
    case "unitaryPatent":
      return { unitaryPatent: { additionalClassicStates: inputs.epAdditionalClassicStates ?? [] } };
    case "classicValidation":
      return { classicValidation: { states: inputs.epClassicStates ?? [] } };
    default:
      return { undecided: {} };
  }
}

/**
 * Shared stage & renewal-year normalization used by both browser `planParams` and `evaluatePlanBundleReports`.
 * Choosing no maintenance years (`includedYears: []`) strips `"maintenance"` and clears the year filter so
 * year-1 filing/examination/grant items remain intact.
 */
export function normalizeStagesAndYears(
  stages: readonly string[],
  includedYears?: readonly number[],
): { includedStages: FeeLifecycleStage[]; includedYears?: number[] } {
  const hasEmptyYears = includedYears !== undefined && includedYears.length === 0;
  const includedStages = (
    hasEmptyYears ? stages.filter((k) => k !== "maintenance") : [...stages]
  ) as FeeLifecycleStage[];
  const normalizedYears =
    includedYears === undefined || includedYears.length === 0 || includedYears.length === 20
      ? undefined
      : [...new Set(includedYears)].sort((a, b) => a - b);
  return { includedStages, includedYears: normalizedYears };
}

export function evaluatePlanBundleReports(
  inputs: PlanInputsSnapshot,
  data: EngineData,
  fxRates: Record<string, FXRate> = {},
): { plan?: FeePlannerReport; deadlines?: ProjectDeadlinesReport } {
  if (!inputs.offices || inputs.offices.length === 0) return {};
  const epGrantPath = epGrantPathFromInputs(inputs);
  const filingRoute = (inputs.filingRoute || "direct") as FeeFilingRoute;
  const entityTier = (inputs.entityTier || "standard") as UnifiedEntityTier;
  const officeRoutes: Record<string, FeeFilingRoute> = {};
  for (const [k, v] of Object.entries(inputs.officeRoutes ?? {})) {
    officeRoutes[k] = v as FeeFilingRoute;
  }
  const variablesOverride: Record<string, number> = {};
  if (inputs.searchRequested) variablesOverride.searchRequested = 1;
  const { includedStages, includedYears } = normalizeStagesAndYears(
    inputs.selectedStages ?? [],
    inputs.includedYears,
  );

  const plan = planFees(
    {
      offices: inputs.offices,
      entityTier,
      entityOverrides: inputs.entityOverrides ?? {},
      filingRoute,
      pctISA: inputs.pctISA,
      claimCount: inputs.claimCount,
      independentCount: inputs.independentCount,
      multipleDependentClaims: inputs.multipleDependentClaims ?? 0,
      pages: inputs.pages,
      sheets: inputs.sheets,
      filingDate: inputs.filingDate,
      grantDate: inputs.grantDate,
      epGrantPath,
      includedStages,
      includedYears,
      excludedLineIDs: inputs.excludedLineIDs ?? [],
      targetCurrency: inputs.targetCurrency || "USD",
      fxRates,
      asOf: inputs.asOf,
      variablesOverride,
      adjustForHolidays: inputs.adjustForHolidays ?? false,
      officeFilingDates: inputs.officeFilingDates ?? {},
      officePriorityDates: inputs.officePriorityDates ?? {},
      pctFilingDate: inputs.pctFilingDate,
      officeRoutes,
      includeAttorneyFees: inputs.includeAttorneyFees ?? false,
      includeTranslationFees: inputs.includeTranslationFees ?? false,
      wordCount: inputs.wordCount,
      claimsWordCount: inputs.claimsWordCount,
      attorneyOverrides: inputs.attorneyOverrides ?? {},
      translationRateOverrides: inputs.translationRateOverrides ?? {},
      priorityDate: inputs.priorityDate,
    },
    data,
  );

  const deadlines = computeDeadlines(
    {
      offices: inputs.offices,
      entityTier,
      entityOverrides: inputs.entityOverrides ?? {},
      filingRoute,
      pctISA: inputs.pctISA,
      disclosureDate: inputs.disclosureDate,
      disclosureKind: (inputs.disclosureKind || "existing") as DisclosureKind,
      priorityDate: inputs.priorityDate,
      filingDate: inputs.filingDate,
      grantDate: inputs.grantDate,
      epGrantPath,
      asOf: inputs.asOf,
      targetCurrency: inputs.targetCurrency || "USD",
      fxRates,
      adjustForHolidays: inputs.adjustForHolidays ?? false,
      officeFilingDates: inputs.officeFilingDates ?? {},
      officePriorityDates: inputs.officePriorityDates ?? {},
      officeExamRequestDates: inputs.officeExamRequestDates ?? {},
      pctFilingDate: inputs.pctFilingDate,
      publicationDate: inputs.publicationDate,
      eventDates: inputs.eventDates ?? {},
      officeRoutes,
      claimCount: inputs.claimCount,
    },
    data,
  );

  return { plan, deadlines };
}
