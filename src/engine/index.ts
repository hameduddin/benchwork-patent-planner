// Public API of the TypeScript port of the patent-toolbox fee & deadline engine.
// See README.md for the Swift ↔ TypeScript file map.

import { attorneyEstimateFor } from "./attorney.ts";
import { setAttorneyFallbackDefaults } from "./attorneyMath.ts";
import { resolveEntity } from "./entity.ts";
import { closedDirectPCTOffices, configureRouteSetsFromPresets, nonPCTOffices } from "./feeRules.ts";
import { configureMapCoverageTable } from "./mapCoverage.ts";
import { epStateLists } from "./projectDeadlines.ts";
import { knownFeeOffices } from "./service.ts";
import type {
  AttorneyFeesTable,
  CompetentAuthority,
  DeadlineHolidaysTable,
  DeadlineRulesTable,
  EngineData,
  FeeRulesTable,
  FeeSchedule,
  FeeSourceRegistry,
  GracePeriodTable,
  LifecycleRulesTable,
  MapCoverageTable,
  OfficialReferencesTable,
  PresetsTable,
  RenewalSchedule,
  SearchAuthorityTable,
} from "./types.ts";

export type * from "./types.ts";
export { computeDeadlines, planFees, knownFeeOffices } from "./service.ts";
export { officesWithExamRequestDeadline } from "./projectDeadlines.ts";
export { parseIntentQuery, computeContextualSuggestions } from "./intentParser.ts";
export type {
  IntentDateKey,
  IntentShiftUnit,
  IntentEntity,
  IntentEPMode,
  ParsedIntent,
  ContextualSuggestionInput,
  ContextualSuggestion,
} from "./intentParser.ts";
export {
  parseCLIArgs,
  runCLI,
  runDatesResolveCLI,
  runCompareCLI,
  runCoverageCLI,
  runDeadlinesCLIWithICS,
  runSummaryCLI,
  runBlurbCLI,
  runWhatIfCLI,
  validateDeadlinesICSArgs,
  CLIUsageError,
  splitCSV,
} from "./cli.ts";
export type {
  CLIKind,
  VersionedEnvelope,
  DeadlinesICSSpec,
  DeadlinesCLIExecution,
  SummaryCLIOptions,
  SummaryCLIResult,
  BlurbCLIResult,
  WhatIfCLIResult,
} from "./cli.ts";
export { sha256Hex, sha256BytesHex, encodeUTF8, utf8ByteLength, utf8ByteLengthOfCodePoint } from "./sha256.ts";
export {
  SUMMARY_TOPICS,
  SUMMARY_TOPIC_DISPLAY_NAMES,
  TIMING_NOTICE_GROUP_HEADINGS,
  SummaryBriefingBuilder,
  groupTimingNotices,
  parseSummaryTopic,
  parseSummaryFormat,
  mapPlanSnapshot,
  mapDeadlinesSnapshot,
  formatFeeMoney,
  formatMissingInputTag,
  formatUnpricedItemTag,
  formattedDisclosureGraceLines,
  graceCategoryLabel,
  milestoneTimingLabel,
  stripLeadingOfficePrefix,
  escapeSummaryHTML,
  buildUnverifiedNotice,
  filterOpenItems,
  parseOpenItemsJSON,
  renderMarkdownSections,
  renderPlainTextSections,
  renderHTMLSections,
  spendGateBreakdown,
  buildSummary,
} from "./summaries.ts";
export type {
  FeePlannerLineItem,
  FeeOfficeSummaryItem,
  FeePlanSnapshot,
  MilestoneItem,
  GraceAlertItem,
  PriorityRestorationAlertItem,
  DeadlinesSnapshot,
  TimingNoticeSection,
  SummaryTopic,
  SummaryFormat,
  SummaryOpenItem,
  SpendGateBucket,
  SpendGateBreakdown,
  SummaryOutput,
  SummaryBriefingResult,
  SummarySection,
  BuildSummaryOptions,
} from "./summaries.ts";
export {
  BLURB_TEMPLATES,
  BLURB_TEMPLATE_DISPLAY_NAMES,
  BLURB_LENGTHS,
  BLURB_LENGTH_DISPLAY_NAMES,
  EmailBlurbBuilder,
  BlurbInvariantChecker,
  parseBlurbTemplate,
  parseBlurbLength,
  extractBlurbInvariantTokens,
  verifyBlurbInvariants,
  buildEmailBlurb,
} from "./blurbs.ts";
export type {
  BlurbTemplate,
  BlurbLength,
  BlurbOptions,
  NormalizedMoneyToken,
  BlurbInvariantTokens,
  GeneratedBlurb,
  BlurbInvariantCheckResult,
  BuildEmailBlurbParams,
} from "./blurbs.ts";
export {
  ICSCalendarExporter,
  defaultDTStampUTC,
  isValidDTStampUTC,
  parseAlarmDays,
  escapeICSText,
  foldICSLine,
  renderICS,
  renderDeadlinesICS,
} from "./ics.ts";
export type { ICSExportOptions } from "./ics.ts";
export {
  TimelinePalette,
  TimelineLayoutEngine,
  TIMELINE_CONSTANTS,
  timelineRGBToCSS,
  isoFromEpochDays,
  clampVisibleMonths,
  zoomedVisibleMonths,
  pannedOffsetDays,
  dayForX,
  xForDayInLayout,
  estimatedPinLabelWidth,
  estimatedStarLabelWidth,
  buildCalendarTicks,
  buildElapsedTicks,
  userDateFlagTitle,
  shortChipTitle,
  windowDurationDays,
  spanBarTitle,
  buildTimelineLayout,
} from "./timelineLayout.ts";
export type {
  TimelineLayoutMilestone,
  TimelineRGB,
  TimelineTrackSpec,
  TimelineRulerTick,
  TimelineDropLineEndpoint,
  TimelineDropLine,
  TimelinePlacedItem,
  TimelineUserDateGuidePlacement,
  TimelineTrackLayout,
  TimelineLayoutSnapshot,
  BuildTimelineLayoutParams,
} from "./timelineLayout.ts";
export {
  LEGAL_CLIFF_KINDS,
  LegalCliffDetector,
  buildFeeScheduleEffectiveSteps,
  detectLegalCliffs,
} from "./legalCliffs.ts";
export type {
  LegalCliffKind,
  LegalCliffSeverity,
  LegalCliffDirection,
  LegalCliffCrossing,
  FeeScheduleEffectiveStep,
  DetectLegalCliffsParams,
} from "./legalCliffs.ts";
export {
  MIN_DRAG_DAY,
  MAX_DRAG_DAY,
  MAX_UNDO_DEPTH,
  RELINK_THRESHOLD_DAYS,
  TimelineScrubSession,
  WhatIfEvaluator,
  parseTimelineDragSnap,
  clampDragDay,
  isoWeekdayOf,
  snapDragDay,
  computeSuggestedRelinkSpec,
  detectDateAnomalies,
  parseWhatIfShift,
  applyWhatIfShift,
  buildWhatIfDiff,
  formatWhatIfDiffMarkdown,
} from "./timelineScrub.ts";
export type {
  TimelineDragSnap,
  TimelineScrubDetachment,
  TimelineScrubDelta,
  WhatIfDateShift,
  WhatIfDeadlineChange,
  WhatIfDiff,
  PreviewDragOptions,
  BuildWhatIfDiffParams,
} from "./timelineScrub.ts";
export {
  ANNOTATION_ANCHOR_KINDS,
  ANNOTATION_VISIBILITIES,
  ANNOTATION_STATUSES,
  ANNOTATION_STATUS_LABELS,
  ANNOTATION_REDACTOR_PLACEHOLDER,
  AnnotationAnchor,
  AnnotationRedactor,
  parseAnnotationAnchor,
  isValidAnnotationAnchor,
  parseAnnotationMergeResolution,
  redactAnnotation,
  redactAnnotations,
  redactMergePreview,
  annotationAsSummaryOpenItem,
} from "./annotations.ts";
export type {
  AnnotationAnchorKind,
  ParsedAnnotationAnchor,
  AnnotationVisibility,
  AnnotationStatus,
  PlanAnnotationReply,
  PlanAnnotation,
  AnnotationDeletionRef,
  AnnotationMergeConflict,
  AnnotationMergePreview,
  AnnotationMergeResolution,
} from "./annotations.ts";
export {
  AnnotationMerger,
  deterministicKeepBothID,
  previewAnnotationMerge,
  applyAnnotationMerge,
} from "./annotationMerge.ts";
export type { ApplyAnnotationMergeOptions } from "./annotationMerge.ts";
export {
  PLAN_BUNDLE_LIMITS,
  PLAN_BUNDLE_ACCEPTED_KINDS,
  NOTES_FILE_ACCEPTED_KINDS,
  defaultUnverifiedNotice,
  validatePlanBundle,
  validateNotesFile,
  encodePlanBundle,
  encodeNotesFile,
  detectPlanFileKind,
  decodePlanBundle,
  decodeNotesFile,
  redactPlanBundle,
  redactNotesFile,
  evaluatePlanBundleReports,
} from "./planBundle.ts";
export {
  resolveExportMode,
  hasCustomQuoteOverrides,
  sanitizeStateForShareSafe,
  sanitizePlanReportForShareSafe,
  sanitizeCustomMarkersForShareSafe,
  sanitizeDeadlineRowsForShareSafe,
  sanitizeDeadlinesForShareSafe,
  sanitizeScenariosForShareSafe,
} from "./exportPolicy.ts";
export type { ExportMode, OverrideSourceLike } from "./exportPolicy.ts";
export type {
  PlanFileKind,
  CustomTimelineNote,
  PlanInputsSnapshot,
  PlanBundleEnvelope,
  NotesFileEnvelope,
} from "./planBundle.ts";
export {
  allowanceGrantReconcileNudge,
  buildExtensionLadders,
  eligibleProsecutionEvents,
  parseProsecutionEventIntent,
  shortEventLabel,
} from "./prosecutionEvents.ts";
export type {
  ExtensionLadderModel,
  ExtensionLadderStep,
  GrantReconcileNudge,
  ParsedEventIntent,
} from "./prosecutionEvents.ts";
export {
  ReviewPacketHTMLBuilder,
  escapeJSONForScriptTag,
  buildReviewPacketHTML,
} from "./reviewPacket.ts";
export type { ReviewPacketOptions } from "./reviewPacket.ts";
export { FeeError, InvalidParamsError } from "./errors.ts";
export {
  minorUnitsPerMajor,
  knownCurrencies,
  supportedTargetCurrencies,
  convertAmount,
  canConvert,
  fxConvert,
  fxInvert,
  fxProblems,
} from "./fx.ts";
export {
  resolveEntity,
  entityTierDisplayNames,
  lifecycleStages,
  lifecycleStageDisplayNames,
  milestoneCategories,
} from "./entity.ts";
export {
  closedDirectPCTOffices,
  nonPCTOffices,
  officePresetsList,
  receivingOfficesList,
  closedDirectPCTOfficesFrom,
  nonPCTOfficesFrom,
  isDirectOnlyOffice,
  offersSearchRequestForRoute,
  wipoPCTTimeLimitsURL,
  wipoNationalChapterURL,
  parseOfficePreset,
  officePresetMenuLabel,
  configureRouteSetsFromPresets,
  activePresetsTable,
  normalizeISA,
} from "./feeRules.ts";
export {
  PROJECT_DATE_KEYS,
  PROJECT_DATE_LABELS,
  timelineMilestoneID,
  fromTimelineMilestoneID,
  DateSpecParseError,
  DateSpecResolver,
  totalMonthsForOffset,
  dateSpecLinkSummary,
  parseAnchorToken,
  defaultDateSpecs,
  defaultLinkSettings,
  availableAnchors,
  clampDateOffset,
  convertDateOffset,
  resolveAllDateSpecs,
  resolveEffectiveDateSpecs,
  parseDateExpression,
  resolveDateExpressions,
} from "./dateSpec.ts";
export type { ProjectDateKey, DateSpecMode, DateOffsetUnit, DateSpec, DateSpecParseErrorKind } from "./dateSpec.ts";
export {
  ATTORNEY_CURRENCIES,
  ZERO_DECIMAL_CURRENCIES,
  AttorneyFeeMath,
  attorneyMinorUnitsPerMajor,
  parseMajorToMinor,
  parsePerWordRateToMinorPer1000,
  formatMajorInput,
  formatPerWordInput,
  fallbackAttorneyEstimate,
  setAttorneyFallbackDefaults,
  parseAttorneyOverrides,
  parseTranslationRateOverrides,
} from "./attorneyMath.ts";
export {
  DEFAULT_EP_STATES,
  reconcileEPStatesWithOfficesList,
  compareScenarios,
  formatScenarioComparisonCSV,
  formatScenarioComparisonMarkdown,
} from "./scenarios.ts";
export type {
  FeesScenarioBundleSpec,
  FeesScenarioComparisonRow,
  CompareScenariosOptions,
  ScenarioExportOptions,
} from "./scenarios.ts";
export {
  WORLD_MAP_MIN_ZOOM,
  WORLD_MAP_MAX_ZOOM,
  configureMapCoverageTable,
  activeMapCoverageTable,
  regionalOfficeEntry,
  formatRegionalCode,
  memberStatesForRegionalOffice,
  regionalOfficesCovering,
  regionalCoveredCountries,
  resolveCountryState,
  resolveAllCountryStates,
  buildCoverageReport,
  regionalMembershipSummary,
  worldBoundsMetrics,
  defaultWorldViewport,
  mapRegionPresets,
  mapBaseScale,
  mapScaleOf,
  projectLonLat10,
  unprojectPoint,
  mapMicroRadius,
  mapHitTolerance10,
  clampMapViewport,
  zoomMapAt,
  isDefaultWorldViewport,
  fitMapBBox,
  fitSelectedOffices,
  pointInRing10,
  hitTestAtlas,
  WorldMapCountryStateResolver,
  WorldMapViewportMath,
} from "./mapCoverage.ts";
export type {
  WorldMapBBox,
  WorldMapAtlasCountry,
  WorldMapAtlas,
  WorldMapCountryState,
  FeesCoverageCountryEntry,
  FeesCoverageReport,
  WorldMapViewport,
  WorldMapSize,
  WorldBoundsMetrics,
} from "./mapCoverage.ts";
export {
  epStateLists,
  defaultClassicComparisonStates,
  resolvePriorityRestoration,
} from "./projectDeadlines.ts";
export {
  EPMembership,
  buildEPMembership,
  allowsUnitaryPatent,
  isExtensionOrValidationEligible,
  unitaryPatentStates,
  unitaryPatentStatesForGrantDate,
  UNITARY_PATENT_FROM,
  UNITARY_EFFECT_IN_ROMANIA_FROM,
  EXTENSION_VALIDATION_AGREEMENT_START_DATES,
} from "./epMembership.ts";
export type { EPMembershipData } from "./epMembership.ts";
export {
  checkEPCountryRoutes,
  epConflicts,
  epConflictMessage,
  unusedEPStatesNote,
  noUnitaryPatentNote,
  plansEP,
  cleanEPStates,
  validationStatesOf,
  usesDefaultClassicStates,
  extensionValidationVariable,
  isEligibleEPState,
  ineligibleExtensionValidationNotes,
} from "./epCountryRoutes.ts";
export {
  evaluateEPPathGuidance,
  effectiveCountryGuidanceDate,
  reconcileEPGrantPathMode,
  epHeadlineLabel,
  epDisabledReason,
  epRouteDetail,
  epFallbackRouteEstimates,
  computeEPRouteEstimates,
  epPlannedMode,
  epPlansUnitaryPatent,
  epAllSelectedStates,
  epGuidanceIsAllowed,
  epGrantPathModeTitles,
  parseEPGrantPathMode,
} from "./epPathGuidance.ts";
export { filingDateSources } from "./planner.ts";
export { FeeVariable, feeScheduleProblems, isExcessSizeSurcharge, projectFees } from "./feeEngine.ts";
export { adjustDeadline, holidayNotices } from "./holidays.ts";
export { renewalBaseOnlyNote, RenewalEvent, renewalTimeline } from "./renewals.ts";
export {
  OfficialFeeReferences,
  officialReferencesFrom,
  feeScheduleLabel,
  renewalLabel,
  manualLabel,
  gracePeriodLabel,
} from "./references.ts";
export { attorneyEstimateFor, builtinAttorneyDefault } from "./attorney.ts";
export { todayLocal, addMonths, daysBetween, isDate } from "./dates.ts";

/**
 * Loads the bundled data exported by tools/export-web-data. `getJSON` resolves paths relative to the data
 * folder (e.g. `(p) => fetch(`/tools/patent-planner/data/${p}`).then((r) => r.json())`).
 */
export async function loadEngineData(getJSON: (path: string) => Promise<unknown>): Promise<EngineData> {
  const offices = (await getJSON("offices.json")) as { fees: string[]; renewals: string[] };
  const [fees, renewals, tables] = await Promise.all([
    Promise.allSettled(offices.fees.map((id) => getJSON(`fees/${id}.json`) as Promise<FeeSchedule>)),
    Promise.allSettled(offices.renewals.map((id) => getJSON(`renewals/${id}.json`) as Promise<RenewalSchedule>)),
    Promise.all(
      [
        "fee-sources",
        "grace-periods",
        "lifecycle-rules",
        "isa-by-ro",
        "deadline-holidays",
        "deadline-rules",
        "fee-rules",
        "attorney-fees",
        "official-references",
        "presets",
        "map-coverage",
      ].map((name) => getJSON(`tables/${name}.json`)),
    ),
  ]);
  const feeSchedules: Record<string, FeeSchedule> = {};
  const loadedFees: string[] = [];
  offices.fees.forEach((id, i) => {
    const r = fees[i];
    if (r.status === "fulfilled") {
      feeSchedules[id] = r.value;
      loadedFees.push(id);
    }
  });
  if (loadedFees.length === 0) {
    throw new Error("Could not load any office fee schedules.");
  }
  const renewalSchedules: Record<string, RenewalSchedule> = {};
  const loadedRenewals: string[] = [];
  offices.renewals.forEach((id, i) => {
    const r = renewals[i];
    if (r.status === "fulfilled") {
      renewalSchedules[id] = r.value;
      loadedRenewals.push(id);
    }
  });
  const presets = tables[9] as PresetsTable;
  const mapCoverage = tables[10] as MapCoverageTable;
  configureRouteSetsFromPresets(presets);
  setAttorneyFallbackDefaults(presets.attorneyFallback);
  configureMapCoverageTable(mapCoverage);
  return {
    offices: { fees: loadedFees, renewals: loadedRenewals },
    feeSchedules,
    renewalSchedules,
    feeSources: tables[0] as FeeSourceRegistry,
    gracePeriods: tables[1] as GracePeriodTable,
    lifecycleRules: tables[2] as LifecycleRulesTable,
    isaByRO: tables[3] as SearchAuthorityTable,
    deadlineHolidays: tables[4] as DeadlineHolidaysTable,
    deadlineRules: tables[5] as DeadlineRulesTable,
    feeRules: tables[6] as FeeRulesTable,
    attorneyFees: tables[7] as AttorneyFeesTable,
    officialReferences: tables[8] as OfficialReferencesTable,
    presets,
    mapCoverage,
  };
}

/** Catalog entry for an office picker. */
export interface OfficeCatalogEntry {
  office: string;
  name: string;
  region?: string;
  currency: string;
  minorUnitsPerMajor: number;
  entities: string[];
  hasRenewals: boolean;
  isPCTReceivingOffice: boolean;
  isClosedToDirectPCT: boolean;
  isNonPCT: boolean;
  epMember: boolean;
  upParticipating: boolean;
}

/** Every bundled fee office (sorted as the service lists them) with display metadata from fee-sources. */
export function officeCatalog(data: EngineData): OfficeCatalogEntry[] {
  return knownFeeOffices(data).map((office) => {
    const fs = data.feeSchedules[office];
    const src = data.feeSources.sources.find((s) => s.office === office);
    return {
      office,
      name: src?.name ?? office,
      region: src?.region,
      currency: fs.currency,
      minorUnitsPerMajor: fs.minorUnitsPerMajor,
      entities: fs.entities,
      hasRenewals: Object.prototype.hasOwnProperty.call(data.renewalSchedules, office),
      isPCTReceivingOffice: office.startsWith("WO."),
      isClosedToDirectPCT: closedDirectPCTOffices.includes(office),
      isNonPCT: nonPCTOffices.includes(office),
      epMember: src?.epMember ?? false,
      upParticipating: src?.upParticipating ?? false,
    };
  });
}

/** PCT receiving-office schedules bundled (`WO.*`). */
export function receivingOffices(data: EngineData): string[] {
  return knownFeeOffices(data).filter((o) => o.startsWith("WO."));
}

/**
 * ISAs competent for an international application filed with `receivingOffice` (a two-letter RO code such as
 * "CA" or "IB", or a "WO.CA" schedule id). Port of SearchAuthoritiesImpl.competent: for RO/IB the union of the
 * applicant States' rows; throws when the RO is unknown or RO/IB is given no applicant State.
 */
export function competentISAs(
  data: EngineData,
  receivingOffice: string,
  applicantStates: string[] = [],
): CompetentAuthority[] {
  const table = data.isaByRO;
  const norm = (s: string) => s.trim().toUpperCase().replace(/^WO\./, "");
  const row = (code: string) => table.receivingOffices.find((r) => r.receivingOffice === norm(code));
  const r = row(receivingOffice);
  if (!r) throw new Error(`unknown receiving Office ${norm(receivingOffice)}`);
  if (!r.asForApplicantState) return r.searchAuthorities;
  const out: CompetentAuthority[] = [];
  const seen = new Set<string>();
  for (const raw of applicantStates) {
    const state = raw.trim().toUpperCase();
    if (seen.has(state)) continue;
    seen.add(state);
    const national = row(state);
    if (!national || national.asForApplicantState) throw new Error(`unknown applicant State ${state}`);
    for (const a of national.searchAuthorities) if (!out.some((o) => o.code === a.code)) out.push(a);
  }
  if (seen.size === 0) throw new Error(`receiving Office ${r.receivingOffice} needs an applicant State`);
  return out;
}

/** EP Unitary-Patent and non-UP EPC state lists (from fee-sources + official-references, as the EP post-grant fork uses them). */
export function epStates(data: EngineData): { upStates: string[]; nonUPStates: string[] } {
  return epStateLists(data.feeSources, data.officialReferences);
}

/** Entity key the engine will use for `office` under `tier` (honoring a valid override). */
export function resolveEntityForOffice(
  data: EngineData,
  office: string,
  tier: "standard" | "small" | "micro",
  override?: string,
): string {
  const entities =
    data.feeSchedules[office]?.entities ?? data.renewalSchedules[office]?.entities ?? ["standard"];
  return resolveEntity(tier, entities, override);
}

export { runPlanCLI, runNotesCLI } from "./cliPlan.ts";
export type { PlanCLIIO, PlanCLIResult } from "./cliPlan.ts";

/** Attorney / translation estimate the planner would use for `office`. */
export function attorneyEstimate(data: EngineData, office: string) {
  return attorneyEstimateFor(data.attorneyFees, office);
}
