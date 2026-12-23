// Shapes of the engine's inputs and reports as the page uses them. They mirror
// the Swift types' JSON (see src/tools/patent-planner/engine), kept loose on purpose.

export type Stage = "firstFiling" | "nationalPhase" | "examination" | "grant" | "maintenance" | "postGrantRemedy";
export type Route = "direct" | "pctNationalPhase";
export type Entity = "standard" | "small" | "micro";

export interface FXRate {
  source: string;
  base: string;
  quote: string;
  rate: string;
  rateDate: string;
  retrievedAt?: string;
  kind: string;
}

export interface StageSubtotals {
  firstFiling: number;
  nationalPhase: number;
  examination: number;
  grant: number;
  maintenance: number;
}
export interface KindSubtotals {
  official: number;
  attorney: number;
  translation: number;
}

export interface HolidayCalendarHorizon {
  office: string;
  knownThrough: string;
}

export interface PlanLine {
  id: string;
  office: string;
  label: string;
  phase: "preGrant" | "postGrant";
  yearNumber?: number;
  dueDate?: string;
  amountMinor: number;
  currency: string;
  minorUnitsPerMajor: number;
  convertedMinor?: number;
  included: boolean;
  citation: string;
  isUnverified?: boolean;
  resolvedEntity: string;
  note?: string;
  sourceURL?: string;
  sourceLabel?: string;
  nominalDate?: string;
  holidayAdjustmentNote?: string;
  holidaySourceURL?: string;
  holidaySourceLabel?: string;
  stage: Stage;
  kind: "official" | "attorney" | "translation";
  calendarHorizon?: HolidayCalendarHorizon;
  isExcessSizeSurcharge?: boolean;
}

export interface OfficeTotal {
  office: string;
  resolvedEntity: string;
  currency: string;
  minorUnitsPerMajor: number;
  nativeTotalMinor: number;
  convertedTotalMinor?: number;
  includedLineCount: number;
  isUnverified?: boolean;
  scheduleAsOf?: string;
  sourceURL?: string;
  sourceLabel?: string;
  unpricedItems: string[];
  missingInputs: string[];
  stageSubtotalsNative: StageSubtotals;
  stageSubtotalsConverted?: StageSubtotals;
  kindSubtotalsNative: KindSubtotals;
  kindSubtotalsConverted?: KindSubtotals;
  additionalCurrencyTotals?: Record<string, number>;
  nativeIncludedLineCount?: number;
  hasMixedCurrencies?: boolean;
}

export interface PlanReport {
  asOf: string;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  lines: PlanLine[];
  officeTotals: OfficeTotal[];
  grandTotalConvertedMinor?: number;
  missingFXCurrencies: string[];
  unverifiedOffices?: string[];
  filingRoute: Route;
  pctISA?: string;
  routeNotes: string[];
  unpricedItems: string[];
  missingInputs: string[];
  stageSubtotals?: StageSubtotals;
  kindSubtotals?: KindSubtotals;
  disclaimer: string;
  holidayNotices?: string[];
}

export interface Milestone {
  id: string;
  office: string;
  category: string;
  title: string;
  date: string;
  detail: string;
  citation: string;
  phase: "preGrant" | "postGrant";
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
  clarity?: string;
  ambiguityNote?: string;
  sourceURL?: string;
  sourceLabel?: string;
  nominalDate?: string;
  holidayAdjustmentNote?: string;
  holidaySourceURL?: string;
  holidaySourceLabel?: string;
  stage: Stage;
  windowStartDate?: string;
  windowEndDate?: string;
  calendarHorizon?: HolidayCalendarHorizon;
  triggerEventKey?: string;
  ladderGroup?: string;
  ladderTier?: "initial" | "max";
}

export interface GraceRule {
  office: string;
  months?: number;
  anchor?: string;
  category?: string;
  [key: string]: unknown;
}

export interface GraceAlert {
  office: string;
  disclosureDate: string;
  deadlineDate?: string;
  severity: string;
  isPlannedDisclosure: boolean;
  isExpired: boolean;
  warning: string;
  rule: GraceRule;
}

export interface PriorityAlert {
  office?: string;
  [key: string]: unknown;
}

export interface EPFork {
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
  targetCurrency?: string;
  notes: string[];
  unitaryGuideURL?: string;
  unitaryGuideLabel?: string;
  classicGuideURL?: string;
  classicGuideLabel?: string;
}

export interface LifecycleAdvisory {
  id: string;
  office: string;
  [key: string]: unknown;
}

export interface DeadlinesReport {
  asOf: string;
  milestones: Milestone[];
  graceAlerts: GraceAlert[];
  priorityRestorationAlerts: PriorityAlert[];
  epPostGrantFork?: EPFork;
  staleScheduleWarnings?: string[];
  unverifiedScheduleWarnings?: string[];
  lifecycleAdvisories: LifecycleAdvisory[];
  filingRoute: Route;
  pctISA?: string;
  routeNotes: string[];
  counselNotice: string;
  disclaimer: string;
  holidayNotices?: string[];
  dateAnomalies?: string[];
  timingNotices?: import("../engine/types.ts").DeadlineTimingNotice[];
}

export interface FeeSourceEntry {
  office: string;
  name: string;
  region: string;
  currency: string;
  minorUnitsPerMajor: number;
  officialFeeURL: string;
  epMember: boolean;
  upParticipating: boolean;
  translationRequired: string;
  translationScope: string;
  translationLanguage: string;
  translationNote: string;
  [key: string]: unknown;
}
