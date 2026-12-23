import type {
  DeadlineEventType,
  DeadlineHolidaysTable,
  EPMembershipData,
  EPPathGuidanceResult,
  EPRouteOptionEstimate,
  FeesScenarioComparisonRow,
  MapCoverageTable,
  OfficeFilingDateSource,
  PresetsTable,
} from "../engine/index.ts";
import type { SavedComparisonBundle, State } from "./state.ts";
import type { TipsSessionState } from "./tips.ts";
import type { TimelineWhatIfState } from "./timelineCanvas.ts";
import type { TimelineLayoutMilestone, TimelineLayoutSnapshot } from "../engine/index.ts";
import type { DeadlinesReport, FeeSourceEntry, FXRate, PlanReport } from "./types.ts";

export interface Catalog {
  sources: Record<string, FeeSourceEntry>;
  feeOffices: string[];
  regions: string[];
  /** Competent ISAs per receiving office code ("CA", "US", "EP", "IB"). */
  isas: Record<string, { code: string; name: string }[]>;
  upStates: string[];
  epcStates: string[];
  epMembership: EPMembershipData;
  presets: PresetsTable;
  mapCoverage: MapCoverageTable;
  graceRules: Record<string, unknown>[];
  /** Entity tiers each office's fee schedule prices. */
  entities: Record<string, string[]>;
  attorneyDefaults: Record<string, { currency: string; translationCurrency: string; translationRatePer1000Words: number; firstFiling: number; nationalPhase: number; examination: number; grant: number; maintenancePerYear: number }>;
  /** Offices that have a statutory examination-request outer-cutoff rule in deadline-rules.json. */
  examRequestOffices?: string[];
  /** Catalog of optional prosecution events (Part B) from deadline-rules.json. */
  eventTypes?: DeadlineEventType[];
  /** Holiday calendar table used for intermediate extension-ladder holiday adjustments. */
  holidayTable?: DeadlineHolidaysTable;
  dataAsOf: string;
}

export interface FXState {
  fetched: Record<string, FXRate>;
  errors: Record<string, string>;
  loading: boolean;
  lastTarget?: string;
  /** Local time of the last lookup the user asked for, and what it changed. */
  updated?: string;
}

export interface CompareRow {
  id: string;
  name: string;
  offices: string[];
  routeLabel?: string;
  official?: number;
  attorney?: number;
  translation?: number;
  total?: number;
  translationOffices: string[];
  translationRequiredCount: number;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  missingFX: string[];
  removable?: boolean;
  /** Saved bundle snapshot so "Use this" can restore full route + scenario settings. */
  savedBundle?: SavedComparisonBundle;
  /** Canonical engine row used for CSV / Markdown export. */
  engineRow?: FeesScenarioComparisonRow;
}

export interface RouteCompareRow {
  route: "direct" | "pct";
  label: string;
  dueNowMinor?: number;
  dueBy30mMinor?: number;
  totalMinor?: number;
  missingFX: string[];
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
}

export interface Ctx {
  s: State;
  cat: Catalog;
  asOf: string;
  plan?: PlanReport;
  planError?: string;
  dl?: DeadlinesReport;
  dlError?: string;
  fx: FXState;
  rates: Record<string, FXRate>;
  epGuidance?: EPPathGuidanceResult;
  epRoutes?: EPRouteOptionEstimate[];
  filingSources?: Record<string, OfficeFilingDateSource>;
  compare?: { rows: CompareRow[]; stale: boolean; saved: SavedComparisonBundle[] };
  /** Side-by-side Direct vs PCT comparison rows for the active selection. */
  routeCompare?: RouteCompareRow[];
  /** Offices whose bundled rules were edited in this browser. */
  custom?: string[];
  /** Active interactive What-If scrub session & last rendered timeline layout. */
  whatIf?: TimelineWhatIfState;
  timelineLayout?: TimelineLayoutSnapshot<TimelineLayoutMilestone>;
  /** Preserved horizontal scroll position, viewport width, and engine pan offset for the interactive timeline. */
  timelineScrollLeft?: number;
  timelineViewportWidth?: number;
  timelinePanOffsetDays?: number;
  /** Shared Share-Safe toggle state mirrored between the inline Notes bar and dialog. */
  shareSafeExport?: boolean;
  /** Short status message shown inside the inline Plan Notes & Sharing bar. */
  notesBarFeedback?: string;
  /** Prominent error banner shown when decoding a damaged/corrupt `#plan=` share link fails. */
  shareError?: string;
  /** Set when another browser tab updates `localStorage` so we warn instead of silently overwriting. */
  storageConflict?: boolean;
  /** Raw corrupt `localStorage` JSON backed up during boot so the user can download/recover notes (N17). */
  storageRecoveryRaw?: string;
  /** Visible error banner when `localStorage.setItem` fails due to quota or blocked storage (N19). */
  saveError?: string;
  /** Non-fatal office data files that failed to load during startup (N21). */
  dataLoadWarnings?: string[];
  /** Custom marker ID currently loaded into the inline marker form for editing (N30). */
  editingMarkerId?: string;
  /** Transient draft state for the Prosecution Event popover (Part B). */
  eventDraftKey?: string;
  eventDraftDate?: string;
  eventFilterOffice?: string;
  /** Inline feedback notices for sidebar inputs (e.g. claims cap or independent adjustment). */
  inputNotices?: Record<string, string>;
  /** Non-destructive notice shown if the signed access pass expires mid-session (T26). */
  sessionExpired?: boolean;
  /** Notice shown when legacy localStorage fields were sanitized/clamped on load (T5). */
  storageSanitizedNotice?: string;
  /** Non-blocking banner shown on refresh when customized localStorage state was silently restored. */
  restoredBanner?: { visible: boolean; summary: string };
  /** Inline non-blocking reset safeguard bar shown when resetting a plan with notes, rules, or saved bundles. */
  resetSafeguardOpen?: boolean;
  /** Active Layer-3 hero status drawer key ("notices" | "schedules" | "routenotes" | "holiday" | "caveats"). */
  activeHeroDrawer?: string;
  /** Active Hero Spend-Gate or Cost-Split cross-filter applied to the By Office breakdown. */
  activeFeeFilter?: {
    gate?: string;
    kind?: "official" | "attorney" | "translation";
    label: string;
  };
  /** Transient bottom toast with optional 1-click Undo snapshot. */
  toast?: { message: string; canUndo?: boolean };
  /** Active supervisory guardrail preview (e.g. previewing claim trim or EP path before applying). */
  guardrailPreview?: {
    id: string;
    title: string;
    detail: string;
    deltaText: string;
    isCostUp?: boolean;
    applyAct: string;
    applyValue?: string;
  };
  /** Contextual Quick Tips session state (1-at-a-time queue + dismissed set). */
  tips?: TipsSessionState;
}

export function officeName(cat: Catalog, code: string): string {
  if (code.startsWith("WO.")) return `PCT (RO/${code.slice(3)})`;
  return cat.sources[code]?.name ?? code;
}

export function officeLabel(code: string): string {
  return code.startsWith("WO.") ? `PCT (RO/${code.slice(3)})` : code;
}
