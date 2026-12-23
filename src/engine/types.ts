// Types mirroring the Swift PTFees / PTJurisdictions / PTService models. Field names are identical to the Swift
// JSON (Codable) encoding; optional fields are the Swift optionals (omitted from JSON when nil).

// ---------------------------------------------------------------------------------------------------------------
// Fee schedules (PTFees Interface/FeeSchedule.swift)

export type FeeExpr =
  | { const: number }
  | { var: string }
  | { op: "add" | "mul" | "max" | "min" | "sub" | "ceilDiv"; args: FeeExpr[] };

export type FeeComparison = "gt" | "gte" | "lt" | "lte" | "eq";

export type FeePredicate =
  | { op: FeeComparison; lhs: FeeExpr; rhs: FeeExpr }
  | { op: "and" | "or"; args: FeePredicate[] }
  | { op: "not"; arg: FeePredicate };

export interface FeeRow {
  effectiveFrom: string;
  amounts: Record<string, number>;
}

export interface FeeItem {
  id: string;
  label: string;
  trigger: string;
  citation: string;
  predicate?: FeePredicate;
  units?: FeeExpr;
  rows: FeeRow[];
  note?: string;
}

export interface FeeSchedule {
  office: string;
  currency: string;
  minorUnitsPerMajor: number;
  entities: string[];
  asOf: string;
  sourceURL: string;
  verifiedOn: string;
  verifiedBy: string;
  items: FeeItem[];
}

// FeeEngine.swift
export interface FeeProjectionInput {
  entity: string;
  variables: Record<string, number>;
  eventDates: Record<string, string>;
  projectionDate: string;
}

export interface FeeLine {
  itemID: string;
  label: string;
  trigger: string;
  citation: string;
  eventDate: string;
  effectiveFrom: string;
  units: number;
  unitAmount: number;
  amount: number;
  note?: string;
}

export interface FeeTotal {
  trigger: string;
  amount: number;
}

export interface FeeNeed {
  itemID: string;
  variable: string;
}

export interface FeeProjection {
  office: string;
  currency: string;
  minorUnitsPerMajor: number;
  scheduleAsOf: string;
  entity: string;
  projectionDate: string;
  lines: FeeLine[];
  totals: FeeTotal[];
  total: number;
  unpriced: string[];
  needsInput: FeeNeed[];
}

// FeeCounting.swift
export interface FeeClaimWeight {
  claim: number;
  weight: number;
}

export interface FeeClaimCounts {
  claimCount: number;
  independentCount: number;
  multipleDependentClaims: number;
  weights: FeeClaimWeight[];
  improperMultipleDependent: number[];
}

// ---------------------------------------------------------------------------------------------------------------
// Renewals (Renewals.swift)

export type RenewalBasis = "grant" | "filing";
export type RenewalDueRule = "sameDay" | "monthEnd";

export interface RenewalSurcharge {
  citation: string;
  rows?: FeeRow[];
  percent?: number;
}

export interface RenewalPerUnit {
  units: FeeExpr;
  rows: FeeRow[];
}

export interface RenewalLateGrant {
  monthsAfterGrant: number;
  citation: string;
  sourceURL: string;
}

export interface RenewalGrantYear {
  citation: string;
  sourceURL: string;
}

export interface RenewalStage {
  id: string;
  label: string;
  citation: string;
  monthsFromBasis: number;
  earlyMonths?: number;
  rows: FeeRow[];
  deferredTo?: string;
  perUnit?: RenewalPerUnit;
}

export interface RenewalSchedule {
  office: string;
  currency: string;
  minorUnitsPerMajor: number;
  asOf: string;
  sourceURL: string;
  verifiedBy: string;
  verifiedOn: string;
  entities: string[];
  basis: RenewalBasis;
  dueRule: RenewalDueRule;
  earlyMonths?: number;
  graceMonths: number;
  surcharge?: RenewalSurcharge;
  endsAtGrant: boolean;
  startsAfterGrant?: boolean;
  maxTermYearsFromFiling?: number;
  lateGrant?: RenewalLateGrant;
  grantYear?: RenewalGrantYear;
  countFromBasis: boolean;
  notes: string[];
  stages: RenewalStage[];
}

export interface RenewalInput {
  entity: string;
  filingDate?: string;
  grantDate?: string;
  projectionDate: string;
  paid: string[];
  eventDates?: Record<string, string>;
  grantedByEPO?: boolean;
  variables?: Record<string, number>;
}

export type RenewalStatus = "paid" | "upcoming" | "open" | "grace" | "pastGrace";

export interface RenewalLine {
  stageID: string;
  label: string;
  citation: string;
  windowOpens?: string;
  dueDate: string;
  graceEnds: string;
  amount?: number;
  surcharge?: number;
  effectiveFrom?: string;
  atLatestKnownRate: boolean;
  status: RenewalStatus;
  units?: number;
  unitAmount?: number;
  dueAtGrant?: boolean;
}

export interface RenewalTimeline {
  office: string;
  currency: string;
  minorUnitsPerMajor: number;
  scheduleAsOf: string;
  entity: string;
  basis: RenewalBasis;
  basisDate: string;
  projectionDate: string;
  lines: RenewalLine[];
  outstanding: number;
  /** Total still to pay including applicable late-payment surcharges for stages currently in `.grace`. */
  outstandingWithSurcharges?: number;
  unpriced: string[];
  notes: string[];
  needsInput?: FeeNeed[];
}

// ---------------------------------------------------------------------------------------------------------------
// FX (FX.swift)

export interface FXRate {
  source: string;
  base: string;
  quote: string;
  rate: string;
  rateDate: string;
  retrievedAt?: string;
  kind: string;
}

// ---------------------------------------------------------------------------------------------------------------
// PTJurisdictions tables

export type RuleClarity = "clear" | "conditionalOrAmbiguous";

export type TranslationRequirement = "none" | "englishAccepted" | "required" | "conditional";
export type TranslationScope = "none" | "claimsOnly" | "fullSpec";
export type PriorityRestorationStandard = "unintentional" | "dueCare" | "both" | "none";
export type PriorityRestorationRoute = "any" | "direct" | "pctNationalPhase";
export type PriorityRestorationFilingRoute = "direct" | "pctNationalPhase";

export interface PriorityRestorationRule {
  route: PriorityRestorationRoute;
  effectiveFrom?: string;
  months: number;
  standard: PriorityRestorationStandard;
  note?: string;
}

export interface ResolvedPriorityRestoration {
  months: number;
  standard: PriorityRestorationStandard;
  note: string;
  matchedRoute: PriorityRestorationRoute;
  effectiveFrom?: string;
  nextEffectiveFrom?: string;
}

export interface OfficialReferenceEntry {
  id: string;
  label: string;
  url: string;
  citation: string;
  asOf: string;
  notes: string;
  states?: string[];
}

export interface OfficialReferencesTable {
  schemaVersion: number;
  asOf: string;
  references: OfficialReferenceEntry[];
}

export interface FeeSourceEntry {
  office: string;
  name: string;
  region: string;
  currency: string;
  minorUnitsPerMajor: number;
  feeScheduleFile: string;
  renewalScheduleFile?: string;
  officialFeeURL: string;
  officialRenewalURL?: string;
  wipoGracePeriodURL: string;
  reviewCadenceDays: number;
  pctNationalPhaseMonths: number;
  examRequestMonthsFromFiling?: number;
  examRequestAnchor?: string;
  epMember: boolean;
  upParticipating: boolean;
  londonAgreementNote?: string;
  translationRequired: TranslationRequirement;
  translationScope: TranslationScope;
  translationLanguage: string;
  translationNote: string;
  priorityRestorationMonths: number;
  priorityRestorationStandard: PriorityRestorationStandard;
  priorityRestorationNote: string;
  priorityRestorationRules?: PriorityRestorationRule[];
  asOf: string;
  verifiedOn: string;
  verifiedBy: string;
}

export interface FeeSourceRegistry {
  asOf: string;
  sources: FeeSourceEntry[];
}

export type GracePeriodCategory = "broad" | "conditionalDeclaration" | "narrowExceptions";
export type GracePeriodAnchor = "filing" | "effectiveFiling" | "priority";

export interface GracePeriodRule {
  office: string;
  name: string;
  months: number;
  anchor: GracePeriodAnchor;
  category: GracePeriodCategory;
  summary: string;
  coveredDisclosures: string[];
  excludedOrRisks: string[];
  declarationRequired: boolean;
  declarationDeadline?: string;
  citation: string;
  sourceURL: string;
  asOf: string;
  verifiedOn: string;
  verifiedBy: string;
  notes: string;
}

export interface GracePeriodTable {
  asOf: string;
  sourceURL: string;
  rules: GracePeriodRule[];
}

export type LifecycleRuleKind =
  | "opposition"
  | "reissue"
  | "reexamination"
  | "disclaimer"
  | "reinstatement"
  | "divisionalCutoff";
export type LifecycleAnchor = "grant" | "allowance" | "abandonment" | "anytimeDuringTerm" | "beforeGrant";

export interface LifecycleRule {
  id: string;
  office: string;
  kind: LifecycleRuleKind;
  title: string;
  anchor: LifecycleAnchor;
  monthsFromAnchor?: number;
  daysFromAnchor?: number;
  summary: string;
  manualSource: string;
  clarity: RuleClarity;
  ambiguityNote?: string;
  citation: string;
  sourceURL: string;
  asOf: string;
  verifiedOn: string;
  verifiedBy: string;
  notes: string;
}

export interface LifecycleRulesTable {
  asOf: string;
  sourceURL: string;
  counselNotice: string;
  rules: LifecycleRule[];
}

export interface CompetentAuthority {
  code: string;
  name: string;
  note?: string;
}

export interface ReceivingOfficeAuthorities {
  receivingOffice: string;
  name: string;
  searchAuthorities: CompetentAuthority[];
  asForApplicantState: boolean;
  citation: string;
  quote: string;
  notes: string;
  sourceURL: string;
  sourceUpdated: string;
  asOf: string;
  verifiedOn: string;
  verifiedBy: string;
}

export interface SearchAuthorityTable {
  asOf: string;
  sourceURL: string;
  receivingOffices: ReceivingOfficeAuthorities[];
}

export type HolidayWeekendRoll = "none" | "nextMonday" | "sundayToMonday" | "usFederal" | "caChristmasBoxing";
export type HolidayRuleKind = "fixed" | "nthWeekday" | "weekdayBefore" | "easterOffset";

export interface HolidayRecurrence {
  name: string;
  kind: HolidayRuleKind;
  month?: number;
  day?: number;
  weekday?: number;
  nth?: number;
  offsetDays?: number;
  weekendRoll?: HolidayWeekendRoll;
  everyYears?: number;
  anchorYear?: number;
}

export interface DatedHoliday {
  date: string;
  name: string;
}

export interface HolidayCalendarHorizon {
  office: string;
  knownThrough: string;
}

export interface OfficeHolidayCalendar {
  office: string;
  name: string;
  weekendDays: number[];
  appliesToRenewals: boolean;
  distinguishesFromOfficeClosure: boolean;
  summary: string;
  manualSource: string;
  sourceLabel: string;
  sourceURL: string;
  clarity: RuleClarity;
  ambiguityNote?: string;
  recurring: HolidayRecurrence[];
  datedHolidays: DatedHoliday[];
  asOf: string;
  verifiedOn: string;
  verifiedBy: string;
  notes: string;
  knownThrough?: string;
}

export interface DeadlineHolidaysTable {
  asOf: string;
  sourceURL: string;
  counselNotice: string;
  calendars: OfficeHolidayCalendar[];
}

export type DeadlineRuleCombine = "earlier_of" | "later_of";
export type DeadlineDateSnap = "none" | "endOfMonth" | "startOfNextMonth";
export type DeadlineRollDirection = "forward" | "backward" | "none";
export type DeadlineTimingNoticeGroup =
  | "exam_request"
  | "priority_document"
  | "priority_claim"
  | "formalities";

export type DeadlineLadderTier = "initial" | "max";
export type DeadlineEventScope = "family" | "office";
export type DeadlineEventStageGroup = "search" | "examination" | "allowance";

export interface DeadlineEventType {
  key: string;
  office: string;
  scope: DeadlineEventScope;
  route: string;
  label: string;
  shortLabel: string;
  stageGroup: DeadlineEventStageGroup;
  help: string;
}

export interface DeadlineTimingNotice {
  group: DeadlineTimingNoticeGroup;
  office: string;
  ruleID: string;
  cutoffDate: string;
  assumedBeforeAnchor: string;
  assumedBeforeDate: string;
  message: string;
}

export interface DeadlineRuleTerm {
  anchor: string;
  offsetMonths: number;
  offsetDays: number;
  useAdjusted: boolean;
  snap: DeadlineDateSnap;
  route?: string;
  requireDates?: string[];
  forbidDates?: string[];
  useOfficePriority?: boolean;
}

export interface DeadlineRule {
  id: string;
  enabled: boolean;
  offices: string[];
  excludeOffices: string[];
  category: string;
  stage: string;
  title: string;
  detail: string;
  combine?: DeadlineRuleCombine;
  requireAllTerms: boolean;
  terms: DeadlineRuleTerm[];
  route: string;
  onlyISA: string[];
  excludeISA: string[];
  requireDates: string[];
  forbidDates: string[];
  disclosureKind: string;
  epGrantPath: string[];
  rollDirection: DeadlineRollDirection;
  checkDate?: string;
  checkOp?: string;
  citation: string;
  manualSource: string;
  sourceLabel: string;
  sourceURL: string;
  clarity: RuleClarity;
  ambiguityNote?: string;
  spanFromAnchor: boolean;
  outerCutoffBefore?: string;
  timingNoticeGroup?: DeadlineTimingNoticeGroup;
  requirePriorPriority?: boolean;
  ladderGroup?: string;
  ladderTier?: DeadlineLadderTier;
  effectiveFrom?: string;
  effectiveBefore?: string;
}

export interface DeadlineRulesTable {
  schemaVersion: number;
  asOf: string;
  sourceURL: string;
  counselNotice: string;
  eventTypes?: DeadlineEventType[];
  rules: DeadlineRule[];
}

export type FeeRuleAction =
  | "override_amount"
  | "waive"
  | "add_item"
  | "classify_stage"
  | "route_note"
  | "closed_direct_pct";

export interface FeeRule {
  id: string;
  enabled: boolean;
  offices: string[];
  excludeOffices: string[];
  action: FeeRuleAction;
  itemID?: string;
  route: string;
  onlyISA: string[];
  excludeISA: string[];
  effectiveFrom?: string;
  effectiveBefore?: string;
  stage?: string;
  amounts: Record<string, number>;
  currency?: string;
  minorUnitsPerMajor?: number;
  label?: string;
  note?: string;
  citation?: string;
  manualSource?: string;
  sourceLabel?: string;
  sourceURL: string;
}

export interface FeeRulesTable {
  schemaVersion: number;
  asOf: string;
  sourceURL: string;
  disclaimerNote: string;
  rules: FeeRule[];
}

// AttorneyFees.swift
export interface AttorneyFeeAssociate {
  name: string;
  firm?: string;
  role: string;
  date?: string;
  notes?: string;
}

export interface AttorneyFeeEstimate {
  office: string;
  currency: string;
  firstFiling: number;
  nationalPhase: number;
  examination: number;
  grant: number;
  maintenancePerYear: number;
  translationCurrency: string;
  translationRatePer1000Words: number;
  notes: string;
  associates: AttorneyFeeAssociate[];
}

export interface AttorneyFeesTable {
  schemaVersion: number;
  asOf: string;
  disclaimer: string;
  defaultEstimate: AttorneyFeeEstimate;
  estimates: AttorneyFeeEstimate[];
}

export interface AttorneyFeeOverride {
  currency: string;
  firstFiling?: number;
  nationalPhase?: number;
  examination?: number;
  grant?: number;
  maintenancePerYear?: number;
}

export interface TranslationRateOverride {
  currency: string;
  ratePer1000Words: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Planner / deadlines (UnifiedFeePlanner.swift, ProjectDeadlines.swift, FeeLifecycleStage.swift)

export type UnifiedEntityTier = "standard" | "small" | "micro";
export type FeePhase = "preGrant" | "postGrant";
export type FeeFilingRoute = "direct" | "pctNationalPhase";
export type FeePlanSurface = "cli" | "mcp" | "app";
export type FeeLineKind = "official" | "attorney" | "translation";
export type DisclosureKind = "existing" | "planned";
export type EPGrantPathMode = "undecided" | "up" | "up_plus_validation" | "classic";

export interface OfficeFilingDateSource {
  route: FeeFilingRoute;
  followsEP: boolean;
  filingDate?: string;
  hasOwnFilingDate: boolean;
  canSwitchToDirect: boolean;
  unusedDateNotice?: string;
}

export interface EPPathGuidanceResult {
  upStates: string[];
  nonUPStates: string[];
  allowedModes: EPGrantPathMode[];
  recommendedMode: EPGrantPathMode;
  guidanceNote: string;
  upOnlyOmissionNote?: string;
  noUnitaryPatentNote?: string;
  undecidedPlansUnitaryPatent: boolean;
  unitaryDeadlinePassed?: string;
  classicValidationDeadlinePassed?: string;
}

export interface EPRouteOptionEstimate {
  mode: EPGrantPathMode;
  title: string;
  detail: string;
  grandTotalMinor?: number;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  missingFXCurrencies: string[];
  isAllowed: boolean;
  isRecommended: boolean;
  statusNote?: string;
}
export type FeeLifecycleStage =
  | "firstFiling"
  | "nationalPhase"
  | "examination"
  | "grant"
  | "maintenance"
  | "postGrantRemedy";

/** Swift's synthesized Codable shape of `EPGrantPath` (an enum with associated values). */
export type EPGrantPath =
  | { undecided: Record<string, never> }
  | { unitaryPatent: { additionalClassicStates: string[] } }
  | { classicValidation: { states: string[] } };

export type ProjectMilestoneCategory =
  | "gracePeriod"
  | "priority"
  | "pctNationalPhase"
  | "prosecution"
  | "divisionalCutoff"
  | "grantValidation"
  | "unitaryPatent"
  | "postGrantChallenge"
  | "postGrantRemedy"
  | "renewal"
  | "termExpiry";

export interface FeeStageSubtotals {
  firstFiling: number;
  nationalPhase: number;
  examination: number;
  grant: number;
  maintenance: number;
}

export interface FeeKindSubtotals {
  official: number;
  attorney: number;
  translation: number;
}

export interface FeePlannerLine {
  id: string;
  office: string;
  label: string;
  phase: FeePhase;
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
  stage: FeeLifecycleStage;
  kind: FeeLineKind;
  calendarHorizon?: HolidayCalendarHorizon;
  /** True when the line is a claim-count, page-count, sheet-count, or multiple-dependent threshold surcharge. */
  isExcessSizeSurcharge?: boolean;
}

export interface FeePlannerOfficeTotal {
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
  /** Included non-native currency subtotals (`{ [currency]: minorUnits }`) when mixed-currency lines are present. */
  additionalCurrencyTotals?: Record<string, number>;
  /** Count of included lines denominated in `currency` when mixed-currency lines are present. */
  nativeIncludedLineCount?: number;
  /** True when this office includes at least one line in a currency other than `currency`. */
  hasMixedCurrencies?: boolean;
}

export interface FeePlannerReport {
  asOf: string;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  lines: FeePlannerLine[];
  officeTotals: FeePlannerOfficeTotal[];
  grandTotalConvertedMinor?: number;
  missingFXCurrencies: string[];
  unverifiedOffices: string[];
  filingRoute: FeeFilingRoute;
  pctISA?: string;
  routeNotes: string[];
  unpricedItems: string[];
  missingInputs: string[];
  stageSubtotals?: FeeStageSubtotals;
  kindSubtotals?: FeeKindSubtotals;
  disclaimer: string;
  holidayNotices?: string[];
  dateAnomalies?: string[];
  timingNotices?: DeadlineTimingNotice[];
}

export interface ProjectMilestone {
  id: string;
  office: string;
  category: ProjectMilestoneCategory;
  title: string;
  date: string;
  detail: string;
  citation: string;
  phase: FeePhase;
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
  clarity?: RuleClarity;
  ambiguityNote?: string;
  sourceURL?: string;
  sourceLabel?: string;
  nominalDate?: string;
  holidayAdjustmentNote?: string;
  holidaySourceURL?: string;
  holidaySourceLabel?: string;
  stage: FeeLifecycleStage;
  windowStartDate?: string;
  windowEndDate?: string;
  calendarHorizon?: HolidayCalendarHorizon;
  triggerEventKey?: string;
  ladderGroup?: string;
  ladderTier?: DeadlineLadderTier;
}

export interface GracePeriodEvaluation {
  office: string;
  disclosureDate: string;
  deadlineDate?: string;
  severity: GracePeriodCategory;
  isPlannedDisclosure: boolean;
  isExpired: boolean;
  warning: string;
  rule: GracePeriodRule;
}

export type PriorityRestorationAlertSeverity = "restorationRequired" | "expired";

export interface PriorityRestorationAlert {
  office: string;
  priorityDate: string;
  filingDate: string;
  severity: PriorityRestorationAlertSeverity;
  restorationMonths: number;
  standard: PriorityRestorationStandard;
  cutoffDate: string;
  message: string;
  sourceURL: string;
  sourceLabel: string;
}

export interface EPPostGrantForkSummary {
  grantDate: string;
  unitaryRequestDeadline?: string;
  classicValidationDeadline: string;
  participatingUPStates: string[];
  nonUPEPCStates: string[];
  selectedClassicStates: string[];
  additionalClassicStates: string[];
  upCumulative10YearEUR?: number;
  upCumulative20YearEUR?: number;
  upCumulative10YearConverted?: number;
  upCumulative20YearConverted?: number;
  classicCumulative10YearEUR?: number;
  classicCumulative20YearEUR?: number;
  classicCumulative10YearConverted?: number;
  classicCumulative20YearConverted?: number;
  classicStateTotals20Year: Record<string, number>;
  classicStateCurrencies: Record<string, string>;
  targetCurrency?: string;
  notes: string[];
  unitaryGuideURL?: string;
  unitaryGuideLabel?: string;
  classicGuideURL?: string;
  classicGuideLabel?: string;
}

export interface ProjectDeadlinesReport {
  asOf: string;
  milestones: ProjectMilestone[];
  graceAlerts: GracePeriodEvaluation[];
  priorityRestorationAlerts: PriorityRestorationAlert[];
  epPostGrantFork?: EPPostGrantForkSummary;
  staleScheduleWarnings: string[];
  unverifiedScheduleWarnings: string[];
  lifecycleAdvisories: LifecycleRule[];
  filingRoute: FeeFilingRoute;
  pctISA?: string;
  routeNotes: string[];
  counselNotice: string;
  disclaimer: string;
  holidayNotices?: string[];
  dateAnomalies?: string[];
  timingNotices?: DeadlineTimingNotice[];
}

// ---------------------------------------------------------------------------------------------------------------
// Service parameters (PTService Interface/ProjectDeadlinesService.swift). Fields with Swift defaults are optional
// here; omitted means the Swift default.

export interface ProjectDeadlinesParams {
  offices: string[];
  entityTier?: UnifiedEntityTier;
  entityOverrides?: Record<string, string>;
  filingRoute?: FeeFilingRoute;
  pctISA?: string;
  disclosureDate?: string;
  disclosureKind?: DisclosureKind;
  priorityDate?: string;
  filingDate?: string;
  grantDate?: string;
  epGrantPath?: EPGrantPath;
  asOf?: string;
  targetCurrency?: string;
  fxRates?: Record<string, FXRate>;
  adjustForHolidays?: boolean;
  officeFilingDates?: Record<string, string>;
  officePriorityDates?: Record<string, string>;
  officeExamRequestDates?: Record<string, string>;
  pctFilingDate?: string;
  publicationDate?: string;
  eventDates?: Record<string, string>;
  officeRoutes?: Record<string, FeeFilingRoute>;
  surface?: FeePlanSurface;
  claimCount?: number;
}

export interface UnifiedFeePlanParams {
  offices: string[];
  entityTier?: UnifiedEntityTier;
  entityOverrides?: Record<string, string>;
  filingRoute?: FeeFilingRoute;
  pctISA?: string;
  claimCount?: number;
  independentCount?: number;
  multipleDependentClaims?: number;
  claimCountsByOffice?: Record<string, FeeClaimCounts>;
  pages?: number;
  sheets?: number;
  filingDate?: string;
  grantDate?: string;
  epGrantPath?: EPGrantPath;
  includedPhases?: FeePhase[];
  includedYears?: number[];
  excludedLineIDs?: string[];
  targetCurrency?: string;
  fxRates?: Record<string, FXRate>;
  asOf?: string;
  variablesOverride?: Record<string, number>;
  adjustForHolidays?: boolean;
  officeFilingDates?: Record<string, string>;
  officePriorityDates?: Record<string, string>;
  pctFilingDate?: string;
  includedStages?: FeeLifecycleStage[];
  officeRoutes?: Record<string, FeeFilingRoute>;
  includeAttorneyFees?: boolean;
  includeTranslationFees?: boolean;
  wordCount?: number;
  claimsWordCount?: number;
  attorneyOverrides?: Record<string, AttorneyFeeOverride>;
  translationRateOverrides?: Record<string, TranslationRateOverride>;
  priorityDate?: string;
  publicationDate?: string;
  surface?: FeePlanSurface;
}

export interface OfficePresetDefinition {
  id: string;
  name: string;
  offices: string[];
}

export interface PCTReceivingOfficeOption {
  code: string;
  label: string;
  shortLabel: string;
}

export interface PCTISAOption {
  code: string;
  label: string;
}

export interface AttorneyFallbackDefaults {
  currency: string;
  firstFiling: number;
  nationalPhase: number;
  examination: number;
  grant: number;
  maintenancePerYear: number;
  translationCurrency: string;
  translationRatePer1000Words: number;
}

export interface PresetsTable {
  schemaVersion: number;
  asOf: string;
  officePresets: OfficePresetDefinition[];
  receivingOffices: PCTReceivingOfficeOption[];
  isaOptions: PCTISAOption[];
  closedDirectPCTOffices: string[];
  nonPCTOffices: string[];
  wipoPCTTimeLimitsURL: string;
  wipoNationalChapterURLTemplate: string;
  attorneyFallback: AttorneyFallbackDefaults;
}

export interface RegionalOfficeCoverage {
  code: string;
  displayCode: string;
  name: string;
  memberLabel: string;
  members: string[];
  sourceReferenceID?: string;
}

export interface WorldMapRegionPreset {
  id: string;
  displayName: string;
  bbox: [number, number, number, number];
  regionCode?: string;
}

export interface MapCoverageTable {
  schemaVersion: number;
  asOf: string;
  worldBounds: [number, number, number, number];
  regionalFallbackOrder: string[];
  regionalOffices: RegionalOfficeCoverage[];
  regionPresets: WorldMapRegionPreset[];
}

/** Every bundled schedule and table, as exported by tools/export-web-data (JSON of the Swift decoders). */
export interface EngineData {
  offices: { fees: string[]; renewals: string[] };
  feeSchedules: Record<string, FeeSchedule>;
  renewalSchedules: Record<string, RenewalSchedule>;
  feeSources: FeeSourceRegistry;
  gracePeriods: GracePeriodTable;
  lifecycleRules: LifecycleRulesTable;
  isaByRO: SearchAuthorityTable;
  deadlineHolidays: DeadlineHolidaysTable;
  deadlineRules: DeadlineRulesTable;
  feeRules: FeeRulesTable;
  attorneyFees: AttorneyFeesTable;
  officialReferences: OfficialReferencesTable;
  presets: PresetsTable;
  mapCoverage: MapCoverageTable;
}
