// Service wiring: validation, defaults and table selection exactly as PTService
// Impl/ProjectDeadlinesServiceImpl.swift (projectDeadlines / unifiedFeePlan), over the bundled data only.

import { todayLocal } from "./dates.ts";
import { FeeError, InvalidParamsError } from "./errors.ts";
import { FeeVariable } from "./feeEngine.ts";
import { normalizeOffices } from "./offices.ts";
import { planUnified, type PlannerInput } from "./planner.ts";
import { computeProjectDeadlines, type DeadlinesInput } from "./projectDeadlines.ts";
import type {
  EngineData,
  FeeClaimCounts,
  FeePhase,
  FeePlannerReport,
  ProjectDeadlinesParams,
  ProjectDeadlinesReport,
  UnifiedFeePlanParams,
} from "./types.ts";

/** Fee-schedule office IDs, sorted (JurisdictionRegistry.knownFeeOffices / knownAllOffices without packs). */
export function knownFeeOffices(data: EngineData): string[] {
  return [...data.offices.fees].sort();
}

function validateKnownOffices(offices: string[], data: EngineData): void {
  if (offices.length === 0) throw new InvalidParamsError("at least one office code is required");
  const supported = knownFeeOffices(data);
  const known = new Set(supported);
  for (const office of offices) {
    if (!known.has(office)) {
      throw new InvalidParamsError(`unknown office '${office}'; supported offices: ${supported.join(", ")}`);
    }
  }
}

function rethrow(err: unknown): never {
  if (err instanceof FeeError) throw new InvalidParamsError(err.serviceMessage());
  throw err;
}

/** ProjectDeadlinesServiceImpl.projectDeadlines. Throws InvalidParamsError with the service's messages. */
export function computeDeadlines(
  params: ProjectDeadlinesParams & { planId?: string },
  data: EngineData,
): ProjectDeadlinesReport & { planId?: string } {
  const offices = normalizeOffices(params.offices);
  validateKnownOffices(offices, data);
  if (params.claimCount !== undefined && params.claimCount < 0) {
    throw new InvalidParamsError("claimCount cannot be negative");
  }
  const adjust = params.adjustForHolidays ?? false;
  const rawPlanId = params.planId;
  const trimmedPlanId = typeof rawPlanId === "string" ? rawPlanId.trim() : "";
  const input: DeadlinesInput = {
    offices,
    entityTier: params.entityTier ?? "standard",
    entityOverrides: params.entityOverrides ?? {},
    filingRoute: params.filingRoute ?? "direct",
    pctISA: params.pctISA,
    disclosureDate: params.disclosureDate,
    disclosureKind: params.disclosureKind ?? "existing",
    priorityDate: params.priorityDate,
    filingDate: params.filingDate,
    grantDate: params.grantDate,
    epGrantPath: params.epGrantPath ?? { undecided: {} },
    asOf: params.asOf ?? todayLocal(),
    targetCurrency: params.targetCurrency?.toUpperCase(),
    fxRates: params.fxRates ?? {},
    feeSchedules: data.feeSchedules,
    renewalSchedules: data.renewalSchedules,
    graceTable: data.gracePeriods,
    feeSources: data.feeSources,
    lifecycleRules: data.lifecycleRules,
    adjustForHolidays: adjust,
    holidayTable: adjust ? data.deadlineHolidays : undefined,
    officeFilingDates: params.officeFilingDates ?? {},
    officePriorityDates: params.officePriorityDates ?? {},
    officeExamRequestDates: params.officeExamRequestDates ?? {},
    pctFilingDate: params.pctFilingDate,
    publicationDate: params.publicationDate,
    eventDates: params.eventDates ?? {},
    deadlineRules: data.deadlineRules,
    officeRoutes: params.officeRoutes ?? {},
    officialReferences: data.officialReferences,
    surface: params.surface ?? "cli",
    claimCount: params.claimCount,
  };
  try {
    const report = computeProjectDeadlines(input) as ProjectDeadlinesReport & { planId?: string };
    if (trimmedPlanId.length > 0) {
      report.planId = trimmedPlanId;
    }
    return report;
  } catch (err) {
    rethrow(err);
  }
}

/** ProjectDeadlinesServiceImpl.unifiedFeePlan. Throws InvalidParamsError with the service's messages. */
export function planFees(params: UnifiedFeePlanParams, data: EngineData): FeePlannerReport {
  const offices = normalizeOffices(params.offices);
  validateKnownOffices(offices, data);
  const includeAttorney = params.includeAttorneyFees ?? false;
  const includeTranslation = params.includeTranslationFees ?? false;
  const mdc = params.multipleDependentClaims ?? 0;
  if (mdc < 0) throw new InvalidParamsError("multipleDependentClaims cannot be negative");
  if (params.wordCount !== undefined && params.wordCount < 0) {
    throw new InvalidParamsError("wordCount cannot be negative");
  }
  if (params.claimsWordCount !== undefined && params.claimsWordCount < 0) {
    throw new InvalidParamsError("claimsWordCount cannot be negative");
  }
  const countsByOffice: Record<string, FeeClaimCounts> = { ...(params.claimCountsByOffice ?? {}) };
  for (const counts of Object.values(countsByOffice)) {
    if (counts.claimCount < 0) throw new InvalidParamsError("claimCount cannot be negative");
  }
  const varsOverride: Record<string, number> = { ...(params.variablesOverride ?? {}) };
  if (params.claimCount !== undefined) {
    const claimCount = params.claimCount;
    if (claimCount < 0) throw new InvalidParamsError("claimCount cannot be negative");
    const indep = params.independentCount ?? Math.min(claimCount, 3);
    if (indep < 0 || indep > claimCount) {
      throw new InvalidParamsError("independentCount must be between 0 and claimCount");
    }
    const synthetic: FeeClaimCounts = {
      claimCount,
      independentCount: indep,
      multipleDependentClaims: mdc,
      weights: [],
      improperMultipleDependent: [],
    };
    for (const office of offices) {
      if (!Object.prototype.hasOwnProperty.call(countsByOffice, office)) countsByOffice[office] = synthetic;
    }
  } else if (mdc > 0 && !Object.prototype.hasOwnProperty.call(varsOverride, FeeVariable.hasMultipleDependent)) {
    varsOverride[FeeVariable.hasMultipleDependent] = 1;
  }
  const phases: FeePhase[] =
    params.includedPhases === undefined || params.includedPhases.length === 0
      ? ["preGrant", "postGrant"]
      : params.includedPhases;
  const adjust = params.adjustForHolidays ?? false;
  const input: PlannerInput = {
    offices,
    entityTier: params.entityTier ?? "standard",
    entityOverrides: params.entityOverrides ?? {},
    filingRoute: params.filingRoute ?? "direct",
    pctISA: params.pctISA,
    claimCountsByOffice: countsByOffice,
    pages: params.pages,
    sheets: params.sheets,
    filingDate: params.filingDate,
    grantDate: params.grantDate,
    epGrantPath: params.epGrantPath ?? { undecided: {} },
    includedPhases: new Set(phases),
    includedYears: params.includedYears ? new Set(params.includedYears) : undefined,
    excludedLineIDs: new Set(params.excludedLineIDs ?? []),
    targetCurrency: params.targetCurrency?.toUpperCase(),
    fxRates: params.fxRates ?? {},
    asOf: params.asOf ?? todayLocal(),
    feeSchedules: data.feeSchedules,
    renewalSchedules: data.renewalSchedules,
    variablesOverride: varsOverride,
    adjustForHolidays: adjust,
    holidayTable: adjust ? data.deadlineHolidays : undefined,
    includedStages: params.includedStages ? new Set(params.includedStages) : undefined,
    officeFilingDates: params.officeFilingDates ?? {},
    officePriorityDates: params.officePriorityDates ?? {},
    pctFilingDate: params.pctFilingDate,
    officeRoutes: params.officeRoutes ?? {},
    feeRules: data.feeRules,
    includeAttorneyFees: includeAttorney,
    includeTranslationFees: includeTranslation,
    wordCount: params.wordCount,
    claimsWordCount: params.claimsWordCount,
    attorneyOverrides: params.attorneyOverrides ?? {},
    translationRateOverrides: params.translationRateOverrides ?? {},
    attorneyFeesTable: includeAttorney || includeTranslation ? data.attorneyFees : undefined,
    feeSources: data.feeSources,
    priorityDate: params.priorityDate,
    publicationDate: params.publicationDate,
    deadlineRules: data.deadlineRules,
    officialReferences: data.officialReferences,
    surface: params.surface ?? "cli",
  };
  try {
    return planUnified(input);
  } catch (err) {
    rethrow(err);
  }
}
