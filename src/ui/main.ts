// Benchwork Patent Planner: loads the bundled data, runs the engine in the
// browser, and renders the settings sidebar and the Fee Planner / Project
// Deadlines views. All settings stay in this browser (localStorage).

import {
  ANNOTATION_STATUS_LABELS,
  annotationAsSummaryOpenItem,
  applyAnnotationMerge,
  buildEPMembership,
  buildReviewPacketHTML,
  buildWhatIfDiff,
  compareScenarios,
  computeDeadlines,
  computeEPRouteEstimates,
  decodeNotesFile,
  decodePlanBundle,
  detectDateAnomalies,
  detectLegalCliffs,
  detectPlanFileKind,
  encodeNotesFile,
  encodePlanBundle,
  epGrantPathModeTitles,
  epGuidanceIsAllowed,
  fallbackAttorneyEstimate,
  filingDateSources,
  formatMajorInput,
  formatPerWordInput,
  formatScenarioComparisonCSV,
  formatScenarioComparisonMarkdown,
  hasCustomQuoteOverrides,
  isValidAnnotationAnchor,
  loadEngineData,
  officesWithExamRequestDeadline,
  parseMajorToMinor,
  parsePerWordRateToMinorPer1000,
  planFees,
  previewAnnotationMerge,
  resolveExportMode,
  sanitizeCustomMarkersForShareSafe,
  sanitizeDeadlineRowsForShareSafe,
  sanitizePlanReportForShareSafe,
  sanitizeScenariosForShareSafe,
  sanitizeStateForShareSafe,
  shortEventLabel,
  spendGateBreakdown,
  type AnnotationMergeResolution,
  type AnnotationStatus,
  type AnnotationVisibility,
  type ContextualSuggestion,
  type ExportMode,
  type FeesScenarioBundleSpec,
  type IntentDateKey,
  type IntentShiftUnit,
  type MapCoverageTable,
  type NotesFileEnvelope,
  type OfficialReferencesTable,
  type ParsedEventIntent,
  type ParsedIntent,
  type PresetsTable,
  type ProjectDateKey,
  type TimelineDragSnap,
  type UnifiedFeePlanParams,
} from "../engine/index.ts";
import type { Catalog, CompareRow, Ctx, RouteCompareRow } from "./ctx.ts";
import { officeLabel, officeName } from "./ctx.ts";
import { convertAmount } from "../engine/fx.ts";
import { addDays as addDaysEngine, daysBetween as daysBetweenEngine } from "../engine/dates.ts";
import { addMonths, isDate, isPlausibleDate, prettyDate, todayLocal } from "./dates.ts";
import { renderDeadlines, renderGrace, visibleItems } from "./deadlines.ts";
import { lineMatchesFeeFilter, renderFees } from "./fees.ts";
import { buildExampleState, EXAMPLE_PLANS } from "./examples.ts";
import { createCommandPalette } from "./commandPalette.ts";
import { createFullscreenController } from "./fullscreen.ts";
import { previewIntentDelta } from "./intentBar.ts";
import { syncFloatingToolbarTip as syncClampedToolbarTip } from "./toastAndTips.ts";
import { registerWebMCPTools } from "./webmcp.ts";
import { loadAtlas, mountMaps, type CountryState } from "./map.ts";
import { applyRuleEdits, countEdits, customOffices } from "./rules.ts";
import { exportKind, initRulesUI, openImporter, openRulesEditor } from "./rulesUi.ts";
import type { CSVKind } from "./csv.ts";
import { esc, escUi } from "./html.ts";
import { formatMinor, parseRate } from "./money.ts";
import { neededCurrencies, renderSidebar, setSidebarExamFeeHints } from "./sidebar.ts";
import {
  ALL_TIP_IDS,
  createTipsSessionState,
  dismissTip,
  ensureTipsSession,
  renderQuickTipCard,
  renderQuickTipIfActive,
  resetAllTips,
  resolveActiveTip,
  type TipId,
} from "./tips.ts";
import {
  PREVIOUS_PLAN_STORAGE_KEY,
  RECOVERY_STORAGE_KEY,
  STORAGE_KEY,
  activeOffices,
  applyPlanBundleToState,
  applyRelativeDateCascade,
  clearPreviousPlanRecovery,
  deadlineParams,
  defaultState,
  directFilingDate,
  epPathGuidanceFor,
  filingDate,
  generatePlanId,
  grantDate,
  isMeaningfullyCustomized,
  loadPreviousPlanRecovery,
  loadState,
  loadStateWithStatus,
  nationalOffices,
  pctActive,
  pctFilingDate,
  planParams,
  priorityDate,
  reconcileEPStatesWithOffices,
  reconcileStateEPMode,
  resetState,
  routeFor,
  savePreviousPlanRecovery,
  saveStateResult,
  setFixedDateSpec,
  stateToPlanBundle,
  syncLinkedDates,
  toggleEPState,
  truncateUtf8Bytes,
  DEADLINE_TYPES,
  KEY_DEADLINE_TYPES,
  PRESETS,
  STAGES,
  type EPMode,
  type PreviousPlanRecovery,
  type State,
} from "./state.ts";
import {
  checkImportFileByteLimit,
  createAnnotationRecord,
  defaultAnnotationsDialogState,
  deleteAnnotationWithTombstone,
  renderAnnotationsDialog,
  restoreDeletedAnnotation,
  toggleAnnotationVisibility,
  updateAnnotationBody,
  type AnnotationsDialogState,
} from "./annotations.ts";
import {
  SHARE_URL_PREFIX,
  decodePlanFromFragment,
  encodePlanToFragment,
  hasNonEmptyBrowserState,
} from "./shareUrl.ts";
import {
  buildBlurbOutputForState,
  buildCalendarICS,
  buildSummaryOutputForState,
  copyRichSummary,
  defaultSummaryDialogState,
  renderSummaryDialog,
  type SummaryBuildContext,
  type SummaryDialogState,
} from "./summary.ts";
import {
  TIMELINE_SPANS,
  buildTimelineA11yControlsHtml,
  buildTimelineRenderParts,
  createWhatIfState,
  mountTimelineCanvas,
} from "./timelineCanvas.ts";
import type { DeadlinesReport, FeeSourceEntry, FXRate, PlanLine, PlanReport, Stage } from "./types.ts";

/** Where the fee data is served: the page can say so with data-src on #pf-app. */
const DATA = document.getElementById("pf-app")?.dataset.src ?? "/tools/patent-planner/data/";

type EngineData = Awaited<ReturnType<typeof loadEngineData>>;

const root = document.getElementById("pf-app")!;
const sidebarEl = document.getElementById("pf-sidebar")!;
const mainEl = document.getElementById("pf-main")!;
const toolbarEl = root.querySelector<HTMLElement>(".pf-toolbar");
const layoutEl = document.getElementById("pf-layout") ?? root.querySelector<HTMLElement>(".pf-layout");
const stickyBarEl = document.getElementById("pf-sticky-bar");
const restoreSlotEl = document.getElementById("pf-restore-slot");
const scenariosSlotEl = document.getElementById("pf-scenarios-slot");
const toastWrapEl = document.getElementById("pf-toast-wrap");
const moreMenuEl = document.getElementById("pf-more-menu");
const moreBtnEl = document.getElementById("pf-more-btn");
const statusEl = document.getElementById("pf-status")!;
const liveTotalEl = document.getElementById("pf-live-total");
const mobileBarEl = document.getElementById("pf-mobile-bar");
const dialog = document.getElementById("pf-dialog") as HTMLDialogElement;
const dialogBody = document.getElementById("pf-dialog-body")!;
interface UndoSnapshot {
  state: State;
  activeHeroDrawer?: string;
  timelinePanOffsetDays?: number;
  timelineScrollLeft?: number;
}
let lastAnnouncedTotal = "";
let undoSnapshot: UndoSnapshot | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toastPaused = false;
let lastRenderedToastKey = "";
let heroObserver: IntersectionObserver | undefined;
let toolbarObserver: ResizeObserver | undefined;
let lastToolbarHeight = 0;
let heroScrolledOut = false;

function captureUndoSnapshot(preserveIfDefault = false) {
  // Guard against clobbering a real saved plan snapshot ONLY if the user resets an already-default plan twice.
  if (preserveIfDefault && undoSnapshot && !isMeaningfullyCustomized(ctx.s)) return;
  undoSnapshot = {
    state: JSON.parse(JSON.stringify(ctx.s)) as State,
    activeHeroDrawer: ctx.activeHeroDrawer,
    timelinePanOffsetDays: ctx.timelinePanOffsetDays,
    timelineScrollLeft: ctx.timelineScrollLeft,
  };
}

function formatEntityDisplay(entity: State["entity"]): string {
  return entity === "standard" ? "Standard (Large)" : entity === "small" ? "Small / SME" : "Micro";
}

function setUnifiedShareSafe(val: boolean) {
  summaryDlg.shareSafe = val;
  annDlg.shareSafeExport = val;
  ctx.shareSafeExport = val;
}

function clearTransientPlanBanners(exitFullSettings = true) {
  ctx.restoredBanner = undefined;
  ctx.resetSafeguardOpen = false;
  if (exitFullSettings && ctx.s.open.settingsLayout === "full") {
    ctx.s.open.settingsLayout = "sidebar";
  }
}

const initialLoad = loadStateWithStatus();
function summarizeRestoredPlan(s: State): string {
  const nat = nationalOffices(s).filter((o) => !s.muted.includes(o));
  const officesTxt = nat.length ? nat.slice(0, 5).join(", ") + (nat.length > 5 ? ` +${nat.length - 5}` : "") : "No offices";
  const routeTxt = s.base === "pct" ? "PCT Route" : "Direct Filing";
  const notesN = (s.annotations ?? []).length;
  return [officesTxt, routeTxt, notesN > 0 ? `${notesN} note${notesN === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
}
const ctx: Ctx = {
  s: initialLoad.state,
  cat: undefined as unknown as Catalog,
  asOf: todayLocal(),
  fx: { fetched: {}, errors: {}, loading: false },
  rates: {},
  compare: { rows: [], stale: false, saved: [] },
  shareSafeExport: true,
  storageRecoveryRaw: initialLoad.corruptRaw,
  storageSanitizedNotice: initialLoad.sanitizedNotice,
  restoredBanner: initialLoad.restoredNonDefault
    ? { visible: true, summary: summarizeRestoredPlan(initialLoad.state) }
    : undefined,
  tips: createTipsSessionState(initialLoad.state),
};
ctx.compare!.saved = ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [];
let engine: EngineData;
let bundled: EngineData;
let summaryDlg: SummaryDialogState = defaultSummaryDialogState();
let summaryFeedback = "";
let annDlg: AnnotationsDialogState = defaultAnnotationsDialogState();
let previousPlanRecovery: PreviousPlanRecovery | undefined = loadPreviousPlanRecovery();
let compareUsedCustomQuotes = false;
let lastDialogOpener: HTMLElement | null = null;
let lastSavedStateJSON: string | undefined = (() => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
})();
let lastEditedSettingSelector = "";
let renamingPlanActive = false;
let lastSavedAtLabel = "";
let lastSuccessfulPlanSummary = false;
let lastChipRemoveAt = 0;
let lastChipRemoveX = -1;
let lastChipRemoveY = -1;
let pendingPointerDownInRoot = false;
let pendingFocusTarget: HTMLElement | null = null;
let pendingDialogOpener: HTMLElement | null = null;
let deferredRenderTimer: ReturnType<typeof setTimeout> | undefined;
let deferredNeedsRender = false;
const typingDateInputs = new WeakSet<HTMLInputElement>();

function checkExternalStorageChange(): boolean {
  if (ctx.storageConflict) return true;
  if (lastSavedStateJSON === undefined) return false;
  try {
    const currentRaw = localStorage.getItem(STORAGE_KEY);
    if (currentRaw !== null && currentRaw !== lastSavedStateJSON) {
      ctx.storageConflict = true;
      return true;
    }
  } catch {
    /* ignore storage read failure */
  }
  return false;
}

function persistState(s: State): boolean {
  if (ctx.storageConflict) return false;
  if (checkExternalStorageChange()) {
    render({ skipSave: true });
    return false;
  }
  const res = saveStateResult(s);
  if (res.ok) {
    lastSavedStateJSON = res.raw;
    lastSavedAtLabel = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    ctx.saveError = undefined;
    return true;
  }
  ctx.saveError = res.error ?? "Browser storage is full or unavailable.";
  return false;
}

function refreshTodayIfChanged(shouldRecompute = false): boolean {
  const nowDay = todayLocal();
  if (nowDay !== ctx.asOf) {
    ctx.asOf = nowDay;
    if (shouldRecompute && ctx.cat) recompute();
    return true;
  }
  return false;
}

function syncISAForRO(s: State) {
  if (!ctx.cat) return;
  const isas = ctx.cat.isas[s.ro.slice(3)] ?? [];
  if (isas.length === 0) {
    s.isa = "";
  } else if (!isas.some((x) => x.code === s.isa)) {
    s.isa = isas[0]?.code ?? "";
  }
}

function captureAnnotationDraft() {
  const anchorEl = document.getElementById("pf-ann-anchor") as HTMLInputElement | null;
  const visEl = document.getElementById("pf-ann-vis") as HTMLSelectElement | null;
  const stEl = document.getElementById("pf-ann-status") as HTMLSelectElement | null;
  const authorEl = document.getElementById("pf-ann-author") as HTMLInputElement | null;
  const bodyEl = document.getElementById("pf-ann-body") as HTMLTextAreaElement | null;
  if (anchorEl) annDlg.draftAnchor = anchorEl.value;
  if (visEl) annDlg.draftVisibility = visEl.value as AnnotationVisibility;
  if (stEl) annDlg.draftStatus = stEl.value as AnnotationStatus;
  if (authorEl) annDlg.draftAuthor = authorEl.value;
  if (bodyEl) annDlg.draftBody = bodyEl.value;
}

function clearAnnotationDraft() {
  annDlg.draftAnchor = undefined;
  annDlg.draftBody = undefined;
  annDlg.draftAuthor = undefined;
  annDlg.draftVisibility = undefined;
  annDlg.draftStatus = undefined;
}

function renderPrintSummary(s: State): string {
  const offices = activeOffices(s).map(officeLabel).join(", ") || "None";
  const route = pctActive(s) ? `PCT (RO/${s.ro.slice(3)}${s.isa ? `, ISA/${s.isa}` : ""})` : "Direct filing";
  const dates: string[] = [];
  const pr = priorityDate(s);
  const df = directFilingDate(s);
  const pf = pctActive(s) && s.pctFiling.on ? s.pctFiling.value : undefined;
  const gr = grantDate(s);
  if (pr) dates.push(`Priority: ${prettyDate(pr)}`);
  if (df) dates.push(`Filing: ${prettyDate(df)}`);
  if (pf) dates.push(`PCT Filing: ${prettyDate(pf)}`);
  if (gr) dates.push(`Grant: ${prettyDate(gr)}`);
  if (s.disclosure.on && isDate(s.disclosure.value)) dates.push(`Disclosure: ${prettyDate(s.disclosure.value)}`);
  return `<section class="pf-print-summary" aria-label="Plan settings summary">
    <div><strong>Route:</strong> ${esc(route)} · <strong>Offices:</strong> ${esc(offices)}</div>
    <div><strong>Entity:</strong> ${esc(s.entity)} · <strong>Claims:</strong> ${esc(String(s.claims))} (${esc(String(s.independent))} independent) · <strong>Currency:</strong> ${esc(s.target)}</div>
    <div><strong>Dates:</strong> ${esc(dates.join(" · ") || "None set")}</div>
  </section>`;
}

function cancelDeferredRender() {
  deferredNeedsRender = false;
  if (deferredRenderTimer) {
    clearTimeout(deferredRenderTimer);
    deferredRenderTimer = undefined;
  }
}

function scheduleDeferredRender(delayMs = pendingPointerDownInRoot ? 1000 : 0) {
  deferredNeedsRender = true;
  if (deferredRenderTimer) clearTimeout(deferredRenderTimer);
  deferredRenderTimer = setTimeout(() => {
    deferredRenderTimer = undefined;
    pendingPointerDownInRoot = false;
    if (deferredNeedsRender) {
      deferredNeedsRender = false;
      render();
    }
  }, delayMs);
}

function openDialogModal() {
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "pf-dialog-title");
  if (!dialog.open) {
    lastDialogOpener = pendingDialogOpener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    pendingDialogOpener = null;
    dialog.showModal();
  }
  syncFloatingToolbarTip();
}

// ---------------------------------------------------------------------------
// Data

/** The signed pass ran out while the page was open: surface a non-destructive banner instead of reloading mid-edit (T26). */
const passExpired = () => {
  const hostBanner = document.getElementById("pf-session-expired");
  if (hostBanner) {
    hostBanner.hidden = false;
    ctx.sessionExpired = false;
    return;
  }
  if (!ctx.sessionExpired) {
    ctx.sessionExpired = true;
    render({ skipSave: true });
  }
};

const cache = new Map<string, Promise<unknown>>();
function getJSON(path: string): Promise<unknown> {
  const clean = path.replace(/^\/+/, "");
  if (!cache.has(clean)) {
    const p = fetch(DATA + clean)
      .then((r) => {
        if (r.status === 401) passExpired();
        if (!r.ok) throw new Error(`Could not load ${clean} (${r.status})`);
        return r.json();
      })
      .catch((err) => {
        // N21: Evict failed promises so Retry always sends a fresh network request.
        cache.delete(clean);
        throw err;
      });
    cache.set(clean, p);
  }
  return cache.get(clean)!;
}

async function buildCatalog(): Promise<Catalog> {
  const [sourcesT, offices, isaT, graceT, attyT, officialRefs, presets, mapCoverage, deadlineRulesT, meta] = (await Promise.all([
    getJSON("tables/fee-sources.json"),
    getJSON("offices.json"),
    getJSON("tables/isa-by-ro.json"),
    getJSON("tables/grace-periods.json"),
    getJSON("tables/attorney-fees.json"),
    getJSON("tables/official-references.json"),
    getJSON("tables/presets.json"),
    getJSON("tables/map-coverage.json"),
    getJSON("tables/deadline-rules.json").catch(() => ({ rules: [] })),
    getJSON("meta.json").catch(() => ({})),
  ])) as [
    { asOf: string; sources: FeeSourceEntry[] },
    { fees: string[]; renewals: string[] },
    { receivingOffices: { receivingOffice: string; searchAuthorities: { code: string; name: string }[] }[] },
    { rules: Record<string, unknown>[] },
    { estimates: Record<string, unknown>[] },
    OfficialReferencesTable,
    PresetsTable,
    MapCoverageTable,
    import("../engine/types.ts").DeadlineRulesTable,
    { exportedAt?: string },
  ];
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of sourcesT.sources) sources[src.office] = src;
  const entities: Record<string, string[]> = {};
  await Promise.all(
    offices.fees.map(async (o) => {
      try {
        const f = (await getJSON(`fees/${o}.json`)) as { entities?: string[] };
        entities[o] = f.entities ?? [];
      } catch {
        entities[o] = [];
      }
    })
  );
  const isas: Catalog["isas"] = {};
  for (const r of isaT.receivingOffices) isas[r.receivingOffice] = r.searchAuthorities;
  if (!isas.IB || isas.IB.length === 0) {
    const seen = new Map<string, { code: string; name: string }>();
    for (const r of isaT.receivingOffices) {
      for (const a of r.searchAuthorities) if (!seen.has(a.code)) seen.set(a.code, a);
    }
    const preferred = ["EP", "US", "CA"];
    isas.IB = [
      ...preferred.map((c) => seen.get(c)).filter((x): x is { code: string; name: string } => x !== undefined),
      ...[...seen.values()].filter((x) => !preferred.includes(x.code)),
    ];
  }
  const attorneyDefaults: Catalog["attorneyDefaults"] = {};
  for (const e of attyT.estimates) attorneyDefaults[String(e.office)] = e as unknown as Catalog["attorneyDefaults"][string];
  const regionOrder = ["North America", "Europe", "Asia-Pacific", "Latin America", "Middle East", "Africa", "Eurasia", "International"];
  const regions = [...new Set(sourcesT.sources.map((x) => x.region))].sort((a, b) => regionOrder.indexOf(a) - regionOrder.indexOf(b));
  const epMembership = buildEPMembership(officialRefs);
  const epc = [...epMembership.contractingStates];
  const top = ["DE", "FR", "GB", "CH", "IT", "NL", "ES"];
  return {
    sources,
    feeOffices: offices.fees,
    regions,
    isas,
    upStates: [...epMembership.unitaryPatentStates].sort(),
    epcStates: [...top.filter((c) => epc.includes(c)), ...epc.filter((c) => !top.includes(c)).sort()],
    epMembership,
    presets,
    mapCoverage,
    graceRules: graceT.rules,
    entities,
    attorneyDefaults,
    examRequestOffices: officesWithExamRequestDeadline(deadlineRulesT),
    eventTypes: deadlineRulesT.eventTypes ?? [],
    dataAsOf: (meta.exportedAt ?? sourcesT.asOf ?? "").slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// Exchange rates

function buildRates(): Record<string, FXRate> {
  const s = ctx.s;
  const out: Record<string, FXRate> = {};
  for (const [base, r] of Object.entries(ctx.fx.fetched)) if (r.quote === s.target) out[`${base}/${s.target}`] = r;
  for (const [base, text] of Object.entries(s.manualRates)) {
    const rate = parseRate(text);
    if (rate && base !== s.target) out[`${base}/${s.target}`] = { source: "manual", base, quote: s.target, rate, rateDate: ctx.asOf, kind: "manual" };
  }
  return out;
}

async function lookUpFX(force = false): Promise<Set<string>> {
  const succeeded = new Set<string>();
  const s = ctx.s;
  if (ctx.fx.lastTarget !== s.target) {
    ctx.fx.fetched = {};
    ctx.fx.errors = {};
    ctx.fx.lastTarget = s.target;
  }
  const need = [...new Set([...neededCurrencies(ctx), "USD", "EUR"].filter((c) => c !== s.target))];
  const missing = force ? need : need.filter((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c]);
  if (!missing.length) return succeeded;
  // A lookup in flight re-runs recompute when it ends, which asks again for anything still missing.
  if (ctx.fx.loading) {
    await fxInflight;
    return succeeded;
  }
  const initiatingPlanId = s.planId;
  const initiatingTarget = s.target;
  ctx.fx.loading = true;
  render();
  let done!: () => void;
  fxInflight = new Promise<void>((r) => (done = r));
  try {
    const res = await fetch(`/api/fx?to=${encodeURIComponent(initiatingTarget)}&from=${encodeURIComponent(missing.join(","))}`);
    if (res.status === 401) passExpired();
    if (!res.ok) throw new Error(`exchange-rate service returned ${res.status}`);
    const body = (await res.json()) as { rates: Record<string, FXRate>; errors: Record<string, string> };
    if (ctx.s.target !== initiatingTarget || ctx.s.planId !== initiatingPlanId) throw new StaleFX();
    for (const [base, r] of Object.entries(body.rates ?? {})) {
      ctx.fx.fetched[base] = r;
      delete ctx.fx.errors[base];
      succeeded.add(base);
    }
    for (const [base, e] of Object.entries(body.errors ?? {})) ctx.fx.errors[base] = e;
    // T19: Mark any requested currency absent from both `rates` and `errors` as failed so recompute never loops at 85 req/sec.
    for (const c of missing) {
      if (!ctx.fx.fetched[c] && !ctx.fx.errors[c]) {
        ctx.fx.errors[c] = "Live rate unavailable for this currency.";
      }
    }
  } catch (e) {
    if (!(e instanceof StaleFX) && ctx.s.target === initiatingTarget && ctx.s.planId === initiatingPlanId) {
      for (const c of missing) ctx.fx.errors[c] = e instanceof Error ? e.message : String(e);
    }
  } finally {
    ctx.fx.loading = false;
    fxInflight = undefined;
    done();
  }
  recompute();
  return succeeded;
}
class StaleFX extends Error {}
let fxInflight: Promise<void> | undefined;


// ---------------------------------------------------------------------------
// Engine runs

function officialExamLinesForOffice(s: State, office: string): PlanLine[] {
  const code = office.trim().toUpperCase();
  if (typeof engine !== "undefined" && engine) {
    try {
      const cleanState: State = { ...s, attorney: false, translation: false };
      const report = planFees(
        planParams(cleanState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never,
        engine,
      ) as unknown as PlanReport;
      return report.lines.filter(
        (l) =>
          l.included &&
          l.office.trim().toUpperCase() === code &&
          l.kind === "official" &&
          l.stage === "examination",
      );
    } catch {
      // Fall back to existing plan lines if partial inputs cannot evaluate full plan
    }
  }
  return (ctx.plan?.lines ?? []).filter(
    (l) =>
      l.included &&
      l.office.trim().toUpperCase() === code &&
      l.kind === "official" &&
      l.stage === "examination",
  );
}

function runPlan(overrides: Parameters<typeof planParams>[4] = {}): PlanReport {
  return planFees(planParams(ctx.s, ctx.asOf, ctx.rates, ctx.cat.epMembership, overrides) as never, engine) as unknown as PlanReport;
}

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return `The calculation stopped: ${msg}. Check the dates and inputs in the sidebar.`;
}

function computeRouteComparison(): RouteCompareRow[] | undefined {
  const s = ctx.s;
  const nat = nationalOffices(s).filter((o) => !s.muted.includes(o));
  if (!nat.length || !s.stages.length || !engine) return undefined;
  const buildFor = (route: "direct" | "pct"): RouteCompareRow | undefined => {
    const alt: State = {
      ...s,
      base: route,
      officeRoutes: route === "direct" ? {} : { ...s.officeRoutes },
    };
    const altOffices = route === "pct" ? [s.ro, ...nat] : [...nat];
    try {
      const p = planParams(alt, ctx.asOf, ctx.rates, ctx.cat.epMembership, { offices: altOffices }) as unknown as UnifiedFeePlanParams;
      const rep = planFees(p, engine);
      const gates = spendGateBreakdown(rep, ctx.asOf);
      const byKey = new Map(gates.buckets.map((b) => [b.gateKey, b]));
      const nowB = byKey.get("now");
      const yr1B = byKey.get("year1");
      const npeB = byKey.get("npe30m");
      const dueNowMinor = nowB?.totalConvertedMinor;
      const dueBy30mMinor =
        nowB?.totalConvertedMinor !== undefined &&
        yr1B?.totalConvertedMinor !== undefined &&
        npeB?.totalConvertedMinor !== undefined
          ? nowB.totalConvertedMinor + yr1B.totalConvertedMinor + npeB.totalConvertedMinor
          : undefined;
      return {
        route,
        label: route === "pct" ? `PCT Route (RO/${s.ro.slice(3)})` : "Direct Filing",
        dueNowMinor,
        dueBy30mMinor,
        totalMinor: rep.missingFXCurrencies.length ? undefined : rep.grandTotalConvertedMinor,
        missingFX: rep.missingFXCurrencies,
        targetCurrency: rep.targetCurrency,
        targetMinorUnitsPerMajor: rep.targetMinorUnitsPerMajor,
      };
    } catch {
      return undefined;
    }
  };
  const directRow = buildFor("direct");
  const pctRow = buildFor("pct");
  return directRow && pctRow ? [directRow, pctRow] : undefined;
}

function recompute(opts: { deferRender?: boolean; skipSave?: boolean } = {}) {
  refreshTodayIfChanged(false);
  const s = ctx.s;
  if (bundled) {
    engine = applyRuleEdits(bundled, s.rules);
    ctx.cat.graceRules = engine.gracePeriods.rules as unknown as Catalog["graceRules"];
    ctx.custom = customOffices(s.rules, bundled);
  }
  s.epMode = reconcileStateEPMode(s, ctx.cat.epMembership);
  ctx.epGuidance = epPathGuidanceFor(s, ctx.cat.epMembership, undefined, ctx.asOf);
  ctx.rates = buildRates();
  ctx.plan = undefined;
  ctx.dl = undefined;
  ctx.planError = ctx.dlError = undefined;
  ctx.epRoutes = undefined;
  ctx.routeCompare = undefined;
  ctx.filingSources = undefined;
  const active = activeOffices(s);
  if (active.length && engine) {
    try {
      const p = planParams(s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams;
      ctx.filingSources = filingDateSources({
        offices: p.offices,
        entityTier: p.entityTier ?? "standard",
        entityOverrides: p.entityOverrides ?? {},
        filingRoute: p.filingRoute ?? "direct",
        pctISA: p.pctISA,
        claimCountsByOffice: {},
        filingDate: p.filingDate,
        grantDate: p.grantDate,
        epGrantPath: p.epGrantPath ?? { undecided: {} },
        includedPhases: new Set(p.includedPhases ?? ["preGrant", "postGrant"]),
        excludedLineIDs: new Set(p.excludedLineIDs ?? []),
        targetCurrency: p.targetCurrency,
        fxRates: p.fxRates ?? {},
        asOf: p.asOf ?? ctx.asOf,
        feeSchedules: engine.feeSchedules,
        renewalSchedules: engine.renewalSchedules,
        variablesOverride: p.variablesOverride ?? {},
        adjustForHolidays: p.adjustForHolidays ?? false,
        officeFilingDates: p.officeFilingDates ?? {},
        officePriorityDates: p.officePriorityDates ?? {},
        pctFilingDate: p.pctFilingDate,
        officeRoutes: p.officeRoutes ?? {},
        feeRules: engine.feeRules,
        includeAttorneyFees: false,
        includeTranslationFees: false,
        attorneyOverrides: {},
        translationRateOverrides: {},
        priorityDate: p.priorityDate,
        officialReferences: engine.officialReferences,
        surface: "app",
      });
    } catch {
      ctx.filingSources = undefined;
    }
  }
      if (s.mode === "fees") {
        if (s.stages.length && active.length) {
          try {
            ctx.plan = runPlan();
            lastSuccessfulPlanSummary = true;
            ctx.routeCompare = computeRouteComparison();
            if ((active.includes("EP") || active.includes("EP-UP")) && (s.stages.includes("grant") || s.stages.includes("maintenance"))) {
              const baseParams = planParams(s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams;
              ctx.epRoutes = computeEPRouteEstimates(planFees, baseParams, ctx.epGuidance, engine);
            }
          } catch (e) {
            ctx.planError = errorText(e);
          }
        }
        // Keep the comparison current whenever NPE tiers, Full Comparison lens, or prior compare rows are active (N14).
        const tiersActive =
          Boolean(s.open.compare) ||
          s.open.feeLens === "compare" ||
          (s.open.npeTab === "tiers" && (Boolean(s.open.npeExpanded) || (pctActive(s) && s.open.npeMinimized !== true)));
        if (ctx.activeFeeFilter && ctx.plan) {
          const hasMatch = ctx.plan.lines.some((l) => l.included && lineMatchesFeeFilter(l, ctx));
          if (!hasMatch) ctx.activeFeeFilter = undefined;
        } else if (!ctx.plan) {
          ctx.activeFeeFilter = undefined;
        }
        if (ctx.plan && (tiersActive || (ctx.compare && ctx.compare.rows.length > 0))) runCompare();
      } else if (active.length) {
        try {
          ctx.dl = computeDeadlines(deadlineParams(s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never, engine) as unknown as DeadlinesReport;
          lastSuccessfulPlanSummary = true;
        } catch (e) {
          ctx.dlError = errorText(e);
        }
      }
      if (ctx.cat?.examRequestOffices?.length && engine) {
        const hints: Record<string, { lineIds: string[]; amountLabel?: string; profAmountLabel?: string }> = {};
        const activeSet = new Set(active.map((o) => o.toUpperCase()));
        const fmtLineAmounts = (list: PlanLine[]) => {
          const byCur = new Map<string, { minor: number; mupm: number }>();
          for (const l of list) {
            const prev = byCur.get(l.currency);
            if (prev) prev.minor += l.amountMinor;
            else byCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
          }
          return [...byCur.entries()]
            .map(([c, info]) => formatMinor(info.minor, c, info.mupm))
            .join(" + ");
        };
        for (const office of ctx.cat.examRequestOffices) {
          const code = office.trim().toUpperCase();
          if (!activeSet.has(code)) continue;
          const lines = officialExamLinesForOffice(s, code);
          if (lines.length > 0) {
            const amountLabel = fmtLineAmounts(lines);
            let profAmountLabel: string | undefined;
            if ((s.attorney || s.translation) && engine) {
              try {
                const pFull = planParams(s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams;
                const repFull = planFees(pFull, engine);
                const profLines = (repFull.lines as unknown as PlanLine[]).filter(
                  (l) => l.included && l.office.toUpperCase() === code && l.stage === "examination" && l.kind !== "official",
                );
                if (profLines.length > 0) profAmountLabel = fmtLineAmounts(profLines);
              } catch {
                profAmountLabel = undefined;
              }
            }
            hints[code] = { lineIds: lines.map((l) => l.id), amountLabel, profAmountLabel };
          }
        }
        setSidebarExamFeeHints(hints);
      } else {
        setSidebarExamFeeHints({});
      }
  if (opts.deferRender) {
    if (!opts.skipSave) persistState(s);
    scheduleDeferredRender(pendingPointerDownInRoot ? 180 : 0);
  } else {
    render({ skipSave: opts.skipSave });
  }
  const needed = neededCurrencies(ctx).filter((c) => !s.manualRates[c]);
  if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c]) || ctx.fx.lastTarget !== s.target) void lookUpFX();
}

// ---------------------------------------------------------------------------
// Scenario comparison

function computeCompareRowsForState(s: State): CompareRow[] {
  const ip5Preset = (ctx.cat.presets?.officePresets ?? PRESETS).find((p) => p.id === "ip5");
  const savedList = s.savedComparisons ?? ctx.compare?.saved ?? [];
  const scenarios: {
    id: string;
    name: string;
    offices: string[];
    removable?: boolean;
    savedBundle?: NonNullable<State["savedComparisons"]>[number];
  }[] = [
    { id: "tier.core", name: "Core (US, CA, EP)", offices: ["US", "CA", "EP"] },
    { id: "preset.ip5", name: "IP5", offices: ip5Preset ? [...ip5Preset.offices] : ["US", "EP", "JP", "CN", "KR"] },
    { id: "selection.current", name: "Current Selection", offices: nationalOffices(s).filter((o) => !s.muted.includes(o)) },
    ...savedList.map((b, idx) => ({ id: `custom.${idx + 1}`, name: b.name, offices: b.offices, removable: true, savedBundle: b })),
  ];
  const currentBaseParams = planParams(s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams;
  const currentRoPrefix = pctActive(s) ? [s.ro] : [];
  return scenarios.map((sc) => {
    const sb = sc.savedBundle;
    const bundle: FeesScenarioBundleSpec = {
      id: sc.id,
      name: sc.name,
      offices: sc.offices,
      isCustom: Boolean(sc.removable),
      ...(sb
        ? {
            epStates: [...sb.epStates],
            baseRoute: (sb.base === "pct" ? "pctNationalPhase" : "direct") as "direct" | "pctNationalPhase",
            ro: sb.ro,
            isa: sb.isa,
            entityTier: sb.entity,
            epMode: sb.epMode,
            officeRoutes: { ...sb.officeRoutes },
            includeAttorneyFees: sb.attorney,
            includeTranslationFees: sb.translation,
            ...(sb.isLegacyIncomplete ? { isLegacyIncomplete: true } : {}),
          }
        : {}),
    };
    const translationOffices = sc.offices.filter((o) => ctx.cat.sources[o]?.translationRequired === "required");
    const scenarioState: State = sb
      ? {
          ...s,
          base: sb.base,
          ro: sb.ro,
          isa: sb.isa,
          entity: sb.entity,
          epMode: sb.epMode,
          epStates: [...sb.epStates],
          officeRoutes: { ...sb.officeRoutes },
          attorney: sb.attorney,
          translation: sb.translation,
        }
      : s;
    const baseParams = sb
      ? (planParams(scenarioState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams)
      : currentBaseParams;
    const roPrefix = sb ? (sb.base === "pct" ? [sb.ro] : []) : currentRoPrefix;
    const baseRouteLabel =
      (sb ? sb.base : s.base) === "pct"
        ? `PCT (RO/${(sb ? sb.ro : s.ro).slice(3)})`
        : "Direct";
    const routeLabel = sb?.isLegacyIncomplete ? `${baseRouteLabel} · Legacy (verify)` : baseRouteLabel;
    try {
      const [engineRow] = compareScenarios({
        bundles: [bundle],
        baseParams,
        data: engine,
        defaultEPStates: scenarioState.epStates,
        roPrefix,
      });
      return {
        id: engineRow.id,
        name: engineRow.name,
        offices: engineRow.offices,
        routeLabel,
        official: engineRow.officialMinor,
        attorney: engineRow.attorneyMinor,
        translation: engineRow.translationMinor,
        total: engineRow.missingFXCurrencies.length ? undefined : engineRow.grandTotalMinor,
        translationOffices,
        translationRequiredCount: engineRow.translationRequiredCount,
        targetCurrency: engineRow.targetCurrency,
        targetMinorUnitsPerMajor: engineRow.targetMinorUnitsPerMajor,
        missingFX: engineRow.missingFXCurrencies,
        removable: sc.removable,
        savedBundle: sb,
        engineRow,
      };
    } catch {
      return {
        id: sc.id,
        name: sc.name,
        offices: sc.offices,
        routeLabel,
        translationOffices,
        translationRequiredCount: translationOffices.length,
        targetCurrency: s.target,
        targetMinorUnitsPerMajor: 100,
        missingFX: [],
        removable: sc.removable,
        savedBundle: sb,
      };
    }
  });
}

function runCompare() {
  const s = ctx.s;
  const savedList = s.savedComparisons ?? ctx.compare?.saved ?? [];
  compareUsedCustomQuotes = hasCustomQuoteOverrides(s);
  const rows = computeCompareRowsForState(s);
  ctx.compare = { rows, stale: false, saved: [...savedList] };
}

// ---------------------------------------------------------------------------
// Rendering

function render(opts: { skipSave?: boolean } = {}) {
  if (pendingPointerDownInRoot) {
    if (!opts.skipSave) persistState(ctx.s);
    scheduleDeferredRender(1000);
    return;
  }
  cancelDeferredRender();
  if (!ctx.cat) return;
  const s = ctx.s;
  const prevWrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
  if (prevWrap) {
    ctx.timelineScrollLeft = prevWrap.scrollLeft;
    if (prevWrap.clientWidth > 0) ctx.timelineViewportWidth = prevWrap.clientWidth;
  }
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    const on = b.dataset.mode === s.mode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const sideScroll = sidebarEl.scrollTop;
  const keep = snapshotUI();
  sidebarEl.innerHTML = renderSidebar(ctx);
  sidebarEl.scrollTop = sideScroll;
  const globalBanners: string[] = [];
  const hasLegacyIncompleteScenarios =
    (s.savedComparisons ?? []).some((b) => b.isLegacyIncomplete) &&
    Boolean(s.open.compare || s.open.feeLens === "compare");
  if (hasLegacyIncompleteScenarios) {
    globalBanners.push(
      `<div class="pf-callout warn pf-small" role="status" data-testid="legacy-scenario-warning">
        <strong>Legacy comparison warning:</strong> One or more saved comparison bundles lack full route, entity, or professional-fee settings and are inheriting defaults from the active plan. Verify or re-save them before relying on quotes.
      </div>`,
    );
  }
  const cmdkTipHtml = renderQuickTipIfActive(ctx, "cmdk-palette");
  const cmdkSlotHtml = cmdkTipHtml ? `<div class="pf-qt-slot-cmdk">${cmdkTipHtml}</div>` : "";
  const mainBody = s.open.grace ? renderGrace(ctx) : s.mode === "fees" ? renderFees(ctx) : renderDeadlines(ctx);
  mainEl.innerHTML = renderPrintSummary(s) + globalBanners.join("") + cmdkSlotHtml + mainBody;
  if (Object.entries(s.open).some(([k, v]) => k.startsWith("map:") && v)) loadAtlas(getJSON, render);
  mountMaps(() => ctx, { countryClick: mapCountryClick, rerender: render });
  if (s.mode === "deadlines" && s.dlView === "timeline" && !s.open.grace) {
    mountTimelineCanvas(mainEl, {
      getLayout: () => ctx.timelineLayout,
      getScrollLeft: () => ctx.timelineScrollLeft,
      getSnap: () => ctx.whatIf?.session.snap ?? "day",
      onScroll: (sl) => {
        ctx.timelineScrollLeft = sl;
      },
      onViewportWidth: (w) => {
        if (w > 0 && ctx.timelineViewportWidth !== w) {
          ctx.timelineViewportWidth = w;
          const svg = mainEl.querySelector<SVGSVGElement>(".pf-tl-svg");
          if (svg && !ctx.whatIf?.frozenLayout) {
            patchTimelineInPlace();
          }
        }
      },
      onFreezeLayout: (layout) => {
        if (!ctx.whatIf && layout) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
        if (ctx.whatIf) ctx.whatIf.frozenLayout = layout;
      },
      getPanOffsetDays: () => ctx.timelinePanOffsetDays ?? 0,
      onPanOffsetChange: (panDays) => {
        ctx.timelinePanOffsetDays = panDays;
        patchTimelineInPlace();
      },
      onZoom: (dir) => zoomTimeline(dir),
      onPin: (itemId) => {
        update((st) => {
          st.open.tlPinned = itemId;
        }, { compute: false });
      },
      onDragStart: (key) => {
        if (dismissTip(ctx, "timeline-drag")) {
          const tipSlot = mainEl.querySelector<HTMLElement>('[data-tl-tip-slot="1"]');
          if (tipSlot) {
            tipSlot.style.opacity = "0";
            tipSlot.style.pointerEvents = "none";
          }
        }
        if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
        ctx.whatIf.session.beginScrub(key);
        ctx.whatIf.draggingKey = key;
      },
      onDragMove: (key, rawISO) => {
        if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
        const active = activeOffices(ctx.s);
        const route = pctActive(ctx.s) ? "pctNationalPhase" : "direct";
        const delta = ctx.whatIf.session.previewDrag(key, rawISO, {
          offices: active,
          filingRoute: route,
          officeRoutes: ctx.s.officeRoutes,
          officeFilingDates: ctx.s.officeFiling,
          officePriorityDates: ctx.s.officePriority,
          data: engine,
        });
        ctx.whatIf.draggingKey = key;
        ctx.whatIf.draggingDay = delta.candidateDay;
        ctx.whatIf.cliffs = delta.cliffCrossings;
        ctx.whatIf.anomalies = delta.anomalies;
        if (delta.detachment) ctx.whatIf.lastDetachment = delta.detachment;
        patchTimelineInPlace();
        scheduleWhatIfDiff();
      },
      onDragEnd: () => {
        if (!ctx.whatIf) return;
        if (whatIfDebounce) {
          clearTimeout(whatIfDebounce);
          whatIfDebounce = undefined;
        }
        ctx.whatIf.frozenLayout = undefined;
        const prevUndoCount = ctx.whatIf.session.canUndo;
        ctx.whatIf.session.endScrub();
        if (ctx.whatIf.session.canUndo && (!prevUndoCount || ctx.whatIf.draggingDay)) {
          ctx.whatIf.undoOrder.push("session");
          ctx.whatIf.redoOrder = [];
          ctx.whatIf.markerRedoStack = [];
        }
        ctx.whatIf.draggingKey = undefined;
        ctx.whatIf.draggingDay = undefined;
        computeWhatIfDiffNow();
        render();
      },
      onDragCancel: () => {
        if (!ctx.whatIf) return;
        if (whatIfDebounce) {
          clearTimeout(whatIfDebounce);
          whatIfDebounce = undefined;
        }
        ctx.whatIf.frozenLayout = undefined;
        ctx.whatIf.session.endScrub();
        if (ctx.whatIf.draggingDay && ctx.whatIf.session.canUndo) {
          ctx.whatIf.session.undo();
        }
        ctx.whatIf.draggingKey = undefined;
        ctx.whatIf.draggingDay = undefined;
        computeWhatIfDiffNow();
        render();
      },
      onMarkerDrag: (markerId, rawISO, final) => {
        if (dismissTip(ctx, "timeline-drag")) {
          const tipSlot = mainEl.querySelector<HTMLElement>('[data-tl-tip-slot="1"]');
          if (tipSlot) {
            tipSlot.style.opacity = "0";
            tipSlot.style.pointerEvents = "none";
          }
        }
        if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
        if (!ctx.whatIf.markerGestureStarted) {
          ctx.whatIf.markerUndoStack.push({ ...ctx.whatIf.markerDrafts });
          ctx.whatIf.markerRedoStack = [];
          ctx.whatIf.undoOrder.push("marker");
          ctx.whatIf.redoOrder = [];
          ctx.whatIf.markerGestureStarted = true;
        }
        ctx.whatIf.markerDrafts[markerId] = rawISO;
        if (final) {
          ctx.whatIf.markerGestureStarted = false;
          ctx.whatIf.frozenLayout = undefined;
          ctx.whatIf.draggingMarkerId = undefined;
          ctx.whatIf.draggingMarkerDay = undefined;
          computeWhatIfDiffNow();
          render();
        } else {
          ctx.whatIf.draggingMarkerId = markerId;
          ctx.whatIf.draggingMarkerDay = rawISO;
          patchTimelineInPlace();
        }
      },
      onMarkerDragCancel: () => {
        if (!ctx.whatIf) return;
        if (ctx.whatIf.markerGestureStarted) {
          ctx.whatIf.markerDrafts = ctx.whatIf.markerUndoStack.pop() ?? {};
          if (ctx.whatIf.undoOrder[ctx.whatIf.undoOrder.length - 1] === "marker") {
            ctx.whatIf.undoOrder.pop();
          }
          ctx.whatIf.markerGestureStarted = false;
        }
        ctx.whatIf.frozenLayout = undefined;
        ctx.whatIf.draggingMarkerId = undefined;
        ctx.whatIf.draggingMarkerDay = undefined;
        computeWhatIfDiffNow();
        render();
      },
    });
  }
  const rb = document.getElementById("pf-rules");
  const rbMeta = document.getElementById("pf-rules-meta");
  const n = countEdits(s.rules);
  if (rbMeta) {
    rbMeta.textContent = n ? `${ctx.custom?.length ?? 0} custom` : "bundled";
  } else if (rb) {
    rb.textContent = n ? `Fee data: ${ctx.custom?.length ?? 0} custom` : "Fee data: bundled";
  }
  rb?.classList.toggle("custom", n > 0);
  syncChromeAndSlots();
  syncFloatingToolbarTip();
  updateNotesBadge();
  updateTotalAccessibilityAndMobileBar();
  syncHeroStickyObserver();
  restoreUI(keep);
  root.querySelectorAll<HTMLSelectElement>('select[data-act="target"]').forEach((sel) => {
    if (sel.value !== s.target) sel.value = s.target;
  });
  statusEl.textContent = `Data as of ${prettyDate(ctx.cat.dataAsOf)} · ${ctx.cat.feeOffices.length} fee schedules · calculated for ${prettyDate(ctx.asOf)}`;
  if (!opts.skipSave && !ctx.storageConflict) {
    const prevErr = ctx.saveError;
    persistState(s);
    if (ctx.saveError && !prevErr) {
      render({ skipSave: true });
    }
  }
}

function scheduleToastDismiss(delayMs = 6000) {
  if (toastTimer !== undefined) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastPaused) return;
    ctx.toast = undefined;
    undoSnapshot = undefined;
    renderToastSlot();
  }, delayMs);
}

function showToast(message: string, canUndo = false) {
  toastPaused = Boolean(toastWrapEl?.matches(":hover"));
  ctx.toast = { message, canUndo: canUndo && Boolean(undoSnapshot) };
  renderToastSlot();
  if (!toastPaused) scheduleToastDismiss(6000);
}

function renderToastSlot() {
  if (!toastWrapEl) return;
  const nextKey = ctx.toast ? `${ctx.toast.canUndo ? "1" : "0"}:${ctx.toast.message}` : "";
  if (nextKey === lastRenderedToastKey) return;
  lastRenderedToastKey = nextKey;
  if (!ctx.toast) {
    toastWrapEl.innerHTML = "";
    return;
  }
  toastWrapEl.innerHTML = `<div class="pf-toast" role="status" aria-live="polite">
    <span>${esc(ctx.toast.message)}</span>
    ${ctx.toast.canUndo ? `<button type="button" class="pf-toast-undo" data-act="undo-toast">Undo</button>` : ""}
  </div>`;
}

if (toastWrapEl) {
  const pauseToast = () => {
    toastPaused = true;
    if (toastTimer !== undefined) {
      clearTimeout(toastTimer);
      toastTimer = undefined;
    }
  };
  const resumeToast = () => {
    if (!toastPaused || !ctx.toast) return;
    toastPaused = false;
    scheduleToastDismiss(3500);
  };
  toastWrapEl.addEventListener("mouseenter", pauseToast);
  toastWrapEl.addEventListener("focusin", pauseToast);
  toastWrapEl.addEventListener("mouseleave", resumeToast);
  toastWrapEl.addEventListener("focusout", (ev) => {
    const next = ev.relatedTarget as Node | null;
    if (!next || !toastWrapEl.contains(next)) resumeToast();
  });
}

const SCENARIO_PILLS: { id: string; title: string; sub: string }[] = [
  { id: "startup-pct", title: "Startup PCT", sub: "CA, US, EP · Small" },
  { id: "prior-disclosure", title: "Prior Disclosure", sub: "Deadlines · Grace check" },
  { id: "global-ip5", title: "Global IP5 + UP", sub: "5 offices · Unitary" },
  { id: "hybrid-direct-pct", title: "Hybrid Direct + PCT", sub: "US Direct + PCT" },
];

function syncChromeAndSlots() {
  const s = ctx.s;
  const settingsLayout = s.open.settingsLayout === "full" || s.open.settingsLayout === "off" ? s.open.settingsLayout : "sidebar";
  const mobileView =
    s.open.mobileView === "settings" || settingsLayout === "full" ? "settings" : "results";
  if (layoutEl) {
    layoutEl.classList.toggle("pf-settings-full", settingsLayout === "full");
    layoutEl.classList.toggle("pf-settings-off", settingsLayout === "off");
    layoutEl.classList.toggle("pf-mobile-settings", mobileView === "settings");
    layoutEl.classList.toggle("pf-mobile-results", mobileView !== "settings");
  }
  document.querySelectorAll<HTMLButtonElement>('[data-act="settings-layout"]').forEach((b) => {
    const on = b.dataset.v === settingsLayout;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const toolbarRight = document.querySelector<HTMLElement>(".pf-toolbar .pf-right");
    const desktopSeg = document.querySelector<HTMLElement>(".pf-settings-seg");
    if (toolbarRight && desktopSeg && !document.getElementById("pf-mobile-view-seg")) {
      const mSeg = document.createElement("div");
      mSeg.id = "pf-mobile-view-seg";
      mSeg.className = "pf-seg pf-mobile-view-seg";
      mSeg.setAttribute("role", "group");
      mSeg.setAttribute("aria-label", "Mobile panel view");
      mSeg.innerHTML =
        `<button type="button" data-act="mobile-view" data-v="settings" aria-pressed="${mobileView === "settings"}">Settings</button>` +
        `<button type="button" data-act="mobile-view" data-v="results" aria-pressed="${mobileView === "results"}">Results</button>`;
      desktopSeg.after(mSeg);
    }
    document.querySelectorAll<HTMLButtonElement>('[data-act="mobile-view"]').forEach((b) => {
      const on = b.dataset.v === mobileView;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }

  const scenariosHidden = Boolean(s.open.scenariosHidden);
  const revealBtn = document.getElementById("pf-examples-reveal");
  if (revealBtn) {
    revealBtn.hidden = !scenariosHidden;
    revealBtn.setAttribute("aria-expanded", String(!scenariosHidden));
  }

  if (restoreSlotEl) {
    if (!restoreSlotEl.hasAttribute("aria-live")) restoreSlotEl.setAttribute("aria-live", "polite");
    const blocks: string[] = [];
    if (ctx.storageConflict) {
      blocks.push(
        `<div class="pf-callout warn pf-row pf-between pf-wrap" role="alert" data-testid="storage-conflict-banner">
          <span><strong>Auto-save is paused:</strong> Another browser tab changed your saved plan. Choose how to resolve before saving.</span>
          <span class="pf-row pf-wrap">
            <button type="button" class="pf-btn on" data-act="storage-load-latest">Keep other tab's version</button>
            <button type="button" class="pf-btn" data-act="storage-keep-local">Overwrite with my copy</button>
            <button type="button" class="pf-btn" data-act="reset-backup">Save full backup</button>
          </span>
        </div>`,
      );
    }
    if (ctx.storageRecoveryRaw) {
      blocks.push(
        `<div class="pf-callout warn pf-row pf-between pf-wrap" role="alert" data-testid="storage-recovery-banner">
          <span><strong>Recovered from unreadable saved data:</strong> Your previous browser data could not be parsed, so it was backed up safely instead of being deleted.</span>
          <span class="pf-row pf-wrap">
            <button type="button" class="pf-btn on" data-act="storage-download-backup">Download Corrupt Backup (.json)</button>
            <button type="button" class="pf-btn" data-act="storage-dismiss-recovery">Dismiss</button>
          </span>
        </div>`,
      );
    }
    if (ctx.saveError) {
      blocks.push(
        `<div class="pf-callout error pf-row pf-between pf-wrap" role="alert" data-testid="storage-save-error-banner">
          <span><strong>Changes could not be saved in this browser:</strong> ${esc(ctx.saveError)}. Save a backup (.ptplan.json) so you do not lose your work.</span>
          <span class="pf-row pf-wrap">
            <button type="button" class="pf-btn on" data-act="reset-backup">Save full backup</button>
            <button type="button" class="pf-btn" data-act="storage-retry-save">Retry</button>
          </span>
        </div>`,
      );
    }
    if (ctx.shareError) {
      blocks.push(
        `<div class="pf-callout error pf-row pf-between pf-wrap" role="alert" data-testid="share-error-banner">
          <span><strong>Shared plan link could not be loaded:</strong> ${esc(ctx.shareError)}</span>
          <button type="button" class="pf-btn" data-act="dismiss-share-error">Dismiss</button>
        </div>`,
      );
    }
    if (ctx.sessionExpired && !document.getElementById("pf-session-expired")) {
      blocks.push(
        `<div class="pf-callout warn pf-row pf-between pf-wrap" role="alert" data-testid="session-expired-banner">
          <span><strong>Access session expired:</strong> Live exchange-rate lookups are paused. Your inputs stay saved in this browser. Reload to confirm access.</span>
          <button type="button" class="pf-btn on" data-act="session-reload">Reload now</button>
        </div>`,
      );
    }
    if (ctx.storageSanitizedNotice) {
      blocks.push(
        `<div class="pf-callout info pf-row pf-between pf-wrap" role="status" data-testid="storage-sanitized-banner">
          <span>${esc(ctx.storageSanitizedNotice)}</span>
          <button type="button" class="pf-btn" data-act="storage-dismiss-sanitized">Dismiss</button>
        </div>`,
      );
    }
    if (ctx.dataLoadWarnings?.length) {
      blocks.push(
        `<div class="pf-callout warn pf-small" role="status">Some optional office data files failed to load (${esc(ctx.dataLoadWarnings.join(", "))}); all other offices remain available.</div>`,
      );
    }
    if (previousPlanRecovery && !ctx.resetSafeguardOpen) {
      blocks.push(`<div class="pf-restore-banner pf-previous-plan-banner" role="status" data-testid="previous-plan-banner">
        <span class="pf-row pf-wrap"><span class="pf-restore-dot" aria-hidden="true"></span><span><strong>Previous plan saved</strong> (${esc(previousPlanRecovery.summary)}).</span></span>
        <span class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="restore-previous-plan">Return to my previous plan</button>
          <button type="button" class="pf-btn pf-btn-ghost pf-dismiss-x" data-act="dismiss-previous-plan" aria-label="Dismiss previous plan notice">&times;</button>
        </span>
      </div>`);
    }
    if (ctx.restoredBanner?.visible && !ctx.resetSafeguardOpen) {
      blocks.push(`<div class="pf-restore-banner" role="status" data-testid="restored-session-banner">
        <span class="pf-row pf-wrap"><span class="pf-restore-dot" aria-hidden="true"></span><span><strong>Restored your previous plan</strong> (${esc(ctx.restoredBanner.summary)}). Auto-saved locally in this browser.</span></span>
        <span class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="restore-dismiss">Keep plan</button>
          <button type="button" class="pf-btn" data-act="start-fresh">Start fresh</button>
          <button type="button" class="pf-btn pf-btn-ghost pf-dismiss-x" data-act="restore-dismiss" aria-label="Dismiss restored notice">&times;</button>
        </span>
      </div>`);
    }
    if (ctx.resetSafeguardOpen) {
      const noteN = (s.annotations ?? []).length;
      const markerN = s.notes.length;
      const ruleN = countEdits(s.rules);
      const savedN = (s.savedComparisons ?? []).length;
      const hasPreservable = noteN > 0 || markerN > 0 || ruleN > 0 || savedN > 0;
      const parts = [
        noteN ? `${noteN} note${noteN === 1 ? "" : "s"}` : "",
        markerN ? `${markerN} timeline marker${markerN === 1 ? "" : "s"}` : "",
        ruleN ? `${ruleN} custom rule${ruleN === 1 ? "" : "s"}` : "",
        savedN ? `${savedN} saved bundle${savedN === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const conflictLead = ctx.storageConflict
        ? "Another browser tab saved newer changes. Resetting will discard them. "
        : "";
      const summaryLead = parts.length
        ? `This plan has ${parts.join(", ")}.`
        : ctx.storageConflict
          ? "Load the other tab's changes first or confirm reset below."
          : "This plan has saved items.";
      blocks.push(`<div class="pf-reset-safeguard" role="region" aria-label="Reset options" data-testid="reset-safeguard-bar">
        <span><strong>Keep your work?</strong> ${esc(conflictLead + summaryLead)}</span>
        <span class="pf-row pf-wrap">
          ${ctx.storageConflict ? `<button type="button" class="pf-btn on" data-act="storage-load-latest">Load other tab's plan</button>` : ""}
          ${hasPreservable ? `<button type="button" class="pf-btn${ctx.storageConflict ? "" : " on"}" data-act="reset-inputs-only">Reset inputs only (keep saved items)</button>` : ""}
          <button type="button" class="pf-btn pf-btn-danger" data-act="reset-confirm">${ctx.storageConflict ? "Discard & reset everything" : "Reset everything"}</button>
          <button type="button" class="pf-btn" data-act="reset-backup">Download backup</button>
          <button type="button" class="pf-btn pf-btn-ghost" data-act="reset-safeguard-cancel">Cancel</button>
        </span>
      </div>`);
    }
    restoreSlotEl.innerHTML = blocks.join("");
  }

  if (
    typeof document !== "undefined" &&
    typeof document.createElement === "function" &&
    layoutEl?.parentElement
  ) {
    let idBar = document.getElementById("pf-identity-bar");
    if (!idBar) {
      idBar = document.createElement("div");
      idBar.id = "pf-identity-bar";
      idBar.className = "pf-identity-bar";
      idBar.setAttribute("role", "region");
      idBar.setAttribute("aria-label", "Plan identity and save status");
      idBar.setAttribute("data-testid", "plan-identity-bar");
      layoutEl.parentElement.insertBefore(idBar, layoutEl);
    }
    const scopeLabel = s.open.activeExample
      ? "Example"
      : s.open.importedPlan
        ? "Imported plan"
        : "Scratch plan";
    const planIdShort = s.planId?.trim() || "draft";
    const defaultTitle = `Patent Plan (${activeOffices(s).join(", ") || "Draft"})`;
    const planTitle = s.title?.trim() || defaultTitle;
    const isRenaming = typeof renamingPlanActive !== "undefined" && renamingPlanActive;
    const hasSaved = typeof lastSavedStateJSON !== "undefined" && lastSavedStateJSON !== undefined;
    const savedTime = typeof lastSavedAtLabel !== "undefined" && lastSavedAtLabel ? ` (${lastSavedAtLabel})` : "";
    const saveBadge = ctx.saveError
      ? `<span class="pf-pill warn" role="status">Unsaved &middot; <button type="button" class="pf-linkbtn" data-act="storage-retry-save">Retry</button></span>`
      : ctx.storageConflict
        ? `<span class="pf-pill warn" role="status">Auto-save paused</span>`
        : hasSaved
          ? `<span class="pf-pill grace-broad" role="status">Saved on this device${esc(savedTime)}</span>`
          : `<span class="pf-pill" role="status">Local browser workspace</span>`;

    const isDefaultAssumptions =
      typeof isMeaningfullyCustomized === "function" &&
      !isMeaningfullyCustomized(s) &&
      !s.open.activeExample;
    const hasWhatIfPreview = Boolean(
      ctx.whatIf && (ctx.whatIf.session.isWhatIfActive || Object.keys(ctx.whatIf.markerDrafts).length > 0),
    );
    const hasGuardrailPreview = Boolean(ctx.guardrailPreview);
    const hasCalcError = Boolean(s.mode === "fees" ? ctx.planError : ctx.dlError);
    const calcBadge = hasWhatIfPreview
      ? `<span class="pf-pill warn">Preview &middot; <button type="button" class="pf-linkbtn" data-act="whatif-revert">Revert</button> / <button type="button" class="pf-linkbtn" data-act="whatif-apply">Apply</button></span>`
      : hasGuardrailPreview
        ? `<span class="pf-pill warn">Preview &middot; <button type="button" class="pf-linkbtn" data-act="guardrail-dismiss">Revert</button> / <button type="button" class="pf-linkbtn" data-act="${esc(ctx.guardrailPreview!.applyAct)}"${ctx.guardrailPreview!.applyValue ? ` data-v="${esc(ctx.guardrailPreview!.applyValue)}"` : ""}>Apply</button></span>`
        : hasCalcError
          ? `<span class="pf-pill warn">${typeof lastSuccessfulPlanSummary !== "undefined" && lastSuccessfulPlanSummary ? "Showing previous estimate" : "Estimate unavailable"}</span>`
          : ctx.compare?.stale
            ? `<span class="pf-pill warn">Showing previous estimate</span>`
            : isDefaultAssumptions
              ? `<span class="pf-pill warn">Default assumptions</span>`
              : `<span class="pf-pill">Estimate current</span>`;

    const missingFXCount = s.mode === "fees" ? (ctx.plan?.missingFXCurrencies.length ?? 0) : 0;
    const missingFXBtn =
      missingFXCount > 0
        ? `<button type="button" class="pf-btn pf-btn-xs on" data-act="resolve-missing-fx" data-testid="identity-resolve-fx">Resolve ${missingFXCount} missing rate${missingFXCount === 1 ? "" : "s"}</button>`
        : "";

    const titleHtml = isRenaming
      ? `<span class="pf-row pf-wrap">
          <input type="text" id="pf-plan-title-input" class="pf-input pf-select-sm" value="${esc(planTitle)}" aria-label="Plan title" maxlength="120"/>
          <button type="button" class="pf-btn pf-btn-xs on" data-act="rename-plan-save">Save</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="rename-plan-cancel">Cancel</button>
        </span>`
      : `<span class="pf-row pf-wrap">
          <strong class="pf-identity-title">${escUi(planTitle)}</strong>
          <code class="pf-muted pf-small">${esc(planIdShort)}</code>
          <button type="button" class="pf-linkbtn pf-small" data-act="rename-plan" aria-label="Rename plan">Rename</button>
        </span>`;

    idBar.innerHTML = `<div class="pf-identity-left pf-row pf-wrap">
        <span class="pf-tag">${esc(scopeLabel)}</span>
        ${titleHtml}
      </div>
      <div class="pf-identity-right pf-row pf-wrap">
        ${saveBadge}
        ${calcBadge}
        ${missingFXBtn}
      </div>`;
  }

  if (scenariosSlotEl) {
    if (scenariosHidden) {
      scenariosSlotEl.innerHTML = "";
    } else {
      const activeId = typeof s.open.activeExample === "string" ? s.open.activeExample : "";
      const activeTitle = SCENARIO_PILLS.find((p) => p.id === activeId)?.title;
      scenariosSlotEl.innerHTML = `<details class="pf-examples-chooser" data-section="examplesChooser"${s.open.examplesChooser ? " open" : ""} data-testid="examples-chooser">
        <summary class="pf-examples-summary">
          <span class="pf-row pf-wrap">
            <strong>Examples</strong>
            <span class="pf-muted pf-small">(4 starter plans)</span>
            ${activeTitle ? `<span class="pf-pill">${esc(activeTitle)}</span>` : ""}
          </span>
          <span class="pf-row pf-wrap">
            <span class="pf-muted pf-small">Browse presets</span>
            <button type="button" class="pf-btn pf-btn-ghost pf-scenario-hide" data-act="scenarios-toggle" data-v="hide" title="Collapse starter examples into Examples button">Hide &times;</button>
          </span>
        </summary>
        <div class="pf-scenario-strip" data-demo="btn-examples" data-testid="starter-scenarios-strip">
          <span class="pf-scenario-label">Start from:</span>
          <div class="pf-scenario-pills">
            ${SCENARIO_PILLS.map(
              (p) =>
                `<button type="button" class="pf-scenario-pill${activeId === p.id ? " on" : ""}" data-act="scenario-load" data-v="${esc(p.id)}" aria-pressed="${activeId === p.id}"><strong>${esc(p.title)}</strong> <span>${esc(p.sub)}</span></button>`,
            ).join("")}
          </div>
        </div>
      </details>`;
    }
  }
  renderToastSlot();
}

function syncFloatingToolbarTip() {
  syncClampedToolbarTip(toolbarEl, ctx);
}

function stageDateShiftPreview(
  dateKey: IntentDateKey,
  amount: number,
  unit: IntentShiftUnit,
): {
  ok: boolean;
  message: string;
  costDeltaSummary?: string;
  cliffCount: number;
  shiftedDeadlines: number;
} {
  const s = ctx.s;
  const targetKey: ProjectDateKey =
    dateKey === "filing" ? (pctActive(s) && s.base === "pct" ? "pctFiling" : "filing") : dateKey;
  const isTargetEnabled =
    targetKey === "pctFiling"
      ? s.pctFiling.on
      : targetKey === "filing"
        ? s.directFiling.on
        : targetKey === "priority"
          ? Boolean(priorityDate(s))
          : s.grant.on;
  const baseDay =
    targetKey === "pctFiling"
      ? s.pctFiling.value
      : targetKey === "filing"
        ? s.directFiling.value
        : targetKey === "priority"
          ? (priorityDate(s) ?? s.priority.value)
          : (grantDate(s) ?? s.grant.value);
  if (!isTargetEnabled || !baseDay || !isDate(baseDay)) {
    const errMsg = `Enable a ${dateKey} date in Key Dates before staging a shift.`;
    showToast(errMsg, false);
    return {
      ok: false,
      message: errMsg,
      cliffCount: 0,
      shiftedDeadlines: 0,
    };
  }
  const shiftedDay =
    unit === "d"
      ? addDaysEngine(baseDay, amount)
      : unit === "w"
        ? addDaysEngine(baseDay, amount * 7)
        : unit === "m"
          ? addMonths(baseDay, amount)
          : addMonths(baseDay, amount * 12);
  if (!shiftedDay || !isPlausibleDate(shiftedDay)) {
    const boundsMsg = "Shifted date is outside valid bounds (1900-2199).";
    showToast(boundsMsg, false);
    return {
      ok: false,
      message: boundsMsg,
      cliffCount: 0,
      shiftedDeadlines: 0,
    };
  }
  ctx.s.open.grace = false;
  ensureTipsSession(ctx).examplesJustCollapsed = false;
  if (ctx.s.mode !== "deadlines") {
    ensureTipsSession(ctx).deadlinesVisited = true;
    ctx.s.mode = "deadlines";
    ctx.s.dlView = "timeline";
    recompute({ skipSave: true });
  } else if (ctx.s.dlView !== "timeline") {
    ctx.s.dlView = "timeline";
  }
  if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf, "day");
  ctx.whatIf.session.previewDrag(targetKey, shiftedDay);
  computeWhatIfDiffNow();
  render({ skipSave: true });
  const cliffs = ctx.whatIf.cliffs.length;
  const diff = ctx.whatIf.diff;
  const shifted = diff?.deadlineChanges.length ?? 0;
  const costDeltaMinor = diff?.grandTotalDeltaMinor;
  const costDeltaSummary =
    costDeltaMinor !== undefined && diff
      ? costDeltaMinor === 0
        ? "No cost change"
        : costDeltaMinor < 0
          ? `Saves ${formatMinor(Math.abs(costDeltaMinor), diff.targetCurrency, diff.targetMinorUnitsPerMajor)}`
          : `+${formatMinor(costDeltaMinor, diff.targetCurrency, diff.targetMinorUnitsPerMajor)}`
      : undefined;
  const dateLabel =
    dateKey === "filing" ? "filing date" : dateKey === "priority" ? "priority date" : "grant date";
  const msg = `Staged What-If: ${dateLabel} \u2192 ${shiftedDay}${costDeltaSummary ? ` (${costDeltaSummary})` : ""}${cliffs ? ` · ${cliffs} legal cliff${cliffs === 1 ? "" : "s"}` : ""}. Click Apply What-If to commit.`;
  showToast(msg, false);
  return {
    ok: true,
    message: msg,
    costDeltaSummary,
    cliffCount: cliffs,
    shiftedDeadlines: shifted,
  };
}

function replayQuickTips() {
  resetAllTips(ctx);
  persistState(ctx.s);
  render({ skipSave: true });
  showToast("Quick tips reset. Contextual tips will appear as you explore.", false);
}

function updateStickyBar() {
  if (!stickyBarEl) return;
  const s = ctx.s;
  const settingsLayout = s.open.settingsLayout === "full" || s.open.settingsLayout === "off" ? s.open.settingsLayout : "sidebar";
  const shouldShow = heroScrolledOut && s.mode === "fees" && settingsLayout !== "full" && Boolean(ctx.plan) && !s.open.grace;
  stickyBarEl.hidden = !shouldShow;
  if (!shouldShow) return;
  const totalText = summarizePlanTotalText(ctx.plan);
  const natCount = activeOffices(s).filter((o) => !o.startsWith("WO.")).length;
  const routeWord = !pctActive(s) ? "Direct" : Object.values(s.officeRoutes).includes("direct") ? "Hybrid" : "PCT";
  stickyBarEl.innerHTML = `<div class="pf-sticky-inner">
    <span class="pf-row pf-wrap">
      <span class="pf-sticky-kicker">Live Estimate</span>
      <strong class="pf-sticky-total">${esc(totalText)}</strong>
      <span class="pf-pill">${esc(routeWord)} · ${natCount} office${natCount === 1 ? "" : "s"}</span>
    </span>
    <span class="pf-row pf-wrap">
      <div class="pf-seg pf-seg-xs" role="group" aria-label="Settings display mode">
        <span class="pf-seg-prefix" aria-hidden="true">Settings</span>
        <button type="button" class="${settingsLayout === "sidebar" ? "on" : ""}" aria-pressed="${settingsLayout === "sidebar"}" data-act="settings-layout" data-v="sidebar">Sidebar</button>
        <button type="button" aria-pressed="false" data-act="settings-layout" data-v="full">Full</button>
        <button type="button" class="${settingsLayout === "off" ? "on" : ""}" aria-pressed="${settingsLayout === "off"}" data-act="settings-layout" data-v="off">Off</button>
      </div>
      <button type="button" class="pf-btn" data-act="scroll-top">&uarr; Top</button>
    </span>
  </div>`;
}

function syncToolbarHeightVar() {
  const tb = root.querySelector<HTMLElement>(".pf-toolbar");
  if (!tb) return;
  const applyHeight = () => {
    const h = Math.round(tb.getBoundingClientRect().height);
    if (h > 0 && h !== lastToolbarHeight) {
      lastToolbarHeight = h;
      root.style.setProperty("--pf-toolbar-h", `${h}px`);
    }
  };
  applyHeight();
  if (typeof ResizeObserver !== "undefined" && !toolbarObserver) {
    toolbarObserver = new ResizeObserver(() => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHeight);
      else applyHeight();
    });
    toolbarObserver.observe(tb);
  }
}

function syncHeroStickyObserver() {
  syncToolbarHeightVar();
  if (typeof IntersectionObserver === "undefined" || !stickyBarEl) return;
  if (heroObserver) {
    heroObserver.disconnect();
    heroObserver = undefined;
  }
  const heroEl = document.getElementById("pf-hero-card");
  if (!heroEl) {
    heroScrolledOut = false;
    updateStickyBar();
    return;
  }
  const scrollRoot = fullscreen.isActive() ? root : null;
  heroObserver = new IntersectionObserver(
    (entries) => {
      heroScrolledOut = !entries[0]?.isIntersecting;
      updateStickyBar();
    },
    { root: scrollRoot, threshold: 0.08 },
  );
  heroObserver.observe(heroEl);
  updateStickyBar();
}

function summarizePlanTotalText(plan: PlanReport | undefined): string {
  if (!plan) return "";
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  if (!plan.missingFXCurrencies.length && plan.grandTotalConvertedMinor !== undefined) {
    return formatMinor(plan.grandTotalConvertedMinor, t, m);
  }
  const parts: string[] = [];
  let convertedMinor = 0;
  let hasConverted = false;
  const unconvByCur = new Map<string, { minor: number; mupm: number }>();
  for (const l of plan.lines) {
    if (!l.included) continue;
    if (l.convertedMinor !== undefined) {
      convertedMinor += l.convertedMinor;
      hasConverted = true;
    } else if (l.currency === t) {
      convertedMinor += l.amountMinor;
      hasConverted = true;
    } else {
      const prev = unconvByCur.get(l.currency);
      if (prev) prev.minor += l.amountMinor;
      else unconvByCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
    }
  }
  if (hasConverted) parts.push(formatMinor(convertedMinor, t, m));
  for (const [cur, info] of unconvByCur.entries()) {
    parts.push(formatMinor(info.minor, cur, info.mupm));
  }
  if (parts.length) return `${parts.join(" + ")} (${plan.missingFXCurrencies.join(", ")} FX needed)`;
  return `FX rate needed for ${plan.missingFXCurrencies.join(", ")}`;
}

function updateTotalAccessibilityAndMobileBar() {
  const s = ctx.s;
  const totalText = s.mode === "fees" ? summarizePlanTotalText(ctx.plan) : "";
  if (liveTotalEl && totalText && totalText !== lastAnnouncedTotal) {
    lastAnnouncedTotal = totalText;
    liveTotalEl.textContent = `Estimated total updated: ${totalText}`;
  }
  if (!mobileBarEl) return;
  if (s.mode === "fees" && ctx.plan) {
    const natCount = activeOffices(s).filter((o) => !o.startsWith("WO.")).length;
    const customTag = countEdits(s.rules) > 0 ? ' <span class="pf-pill custom">Custom rules</span>' : "";
    const missingN = ctx.plan.missingFXCurrencies.length;
    const fxAction =
      missingN > 0
        ? ` <button type="button" class="pf-btn pf-btn-xs on" data-act="resolve-missing-fx">Resolve ${missingN} rate${missingN === 1 ? "" : "s"}</button>`
        : "";
    mobileBarEl.innerHTML = `<span><span class="pf-muted pf-small">Est. total (${natCount} office${natCount === 1 ? "" : "s"}):</span> <span class="pf-mobile-bar-total">${esc(totalText)}</span>${customTag}</span>
      <span class="pf-row pf-wrap">${fxAction}<a class="pf-linkbtn" href="#pf-main" data-act="jump-results">View breakdown</a></span>`;
  } else if (s.mode === "deadlines" && ctx.dl) {
    const { items } = visibleItems(ctx);
    const upcoming = items.find((i) => !i.pastDue && i.date >= ctx.asOf && i.category !== "userDate");
    const nextText = upcoming ? `${prettyDate(upcoming.date)} · ${upcoming.title}` : `${items.length} deadlines`;
    mobileBarEl.innerHTML = `<span class="pf-small"><strong>${upcoming ? "Next:" : "Deadlines:"}</strong> ${escUi(nextText)}</span>
      <a class="pf-linkbtn" href="#pf-main" data-act="jump-results">View deadlines</a>`;
  } else {
    mobileBarEl.innerHTML = "";
  }
}

/** Remembers focus and the values of free-standing inputs (ids, e.g. quick-apply) across a re-render. */
function snapshotUI() {
  const active = document.activeElement as HTMLElement | null;
  const a =
    pendingFocusTarget && root.contains(pendingFocusTarget)
      ? pendingFocusTarget
      : active && root.contains(active)
        ? active
        : null;
  const inside = Boolean(a && root.contains(a));
  const values = new Map<string, string>();
  root.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#pf-sidebar [id], #pf-main [id]").forEach((el) => {
    if (el.id === "pf-jur-combo" || el.dataset.act) return;
    if ("value" in el && (el.tagName === "INPUT" || el.tagName === "SELECT")) values.set(el.id, el.value);
  });
  const isSelectableText =
    (a instanceof HTMLInputElement && /^(text|search|url|tel|password)$/.test(a.type)) || a instanceof HTMLTextAreaElement;
  const caret = isSelectableText
    ? {
        start: a.selectionStart,
        end: a.selectionEnd,
        dir: a.selectionDirection ?? undefined,
      }
    : null;
  const containerPrefix = (el: HTMLElement): string => {
    if (sidebarEl.contains(el)) return "#pf-sidebar ";
    if (mainEl.contains(el)) return "#pf-main ";
    if (stickyBarEl?.contains(el)) return "#pf-sticky-bar ";
    if (restoreSlotEl?.contains(el)) return "#pf-restore-slot ";
    if (scenariosSlotEl?.contains(el)) return "#pf-scenarios-slot ";
    if (toastWrapEl?.contains(el)) return "#pf-toast-wrap ";
    if (el.closest(".pf-toolbar")) return ".pf-toolbar ";
    return "";
  };
  const buildFocusSelector = (el: HTMLElement): string => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const prefix = containerPrefix(el);
    if (el.dataset.map) {
      return (
        `${prefix}[data-map="${CSS.escape(el.dataset.map)}"]` +
        (el.dataset.v !== undefined ? `[data-v="${CSS.escape(el.dataset.v)}"]` : "")
      );
    }
    if (el.dataset.act) {
      return (
        `${prefix}[data-act="${CSS.escape(el.dataset.act)}"]` +
        (el.dataset.k !== undefined ? `[data-k="${CSS.escape(el.dataset.k)}"]` : "") +
        (el.dataset.markerId !== undefined ? `[data-marker-id="${CSS.escape(el.dataset.markerId)}"]` : "") +
        (el.dataset.v !== undefined ? `[data-v="${CSS.escape(el.dataset.v)}"]` : "") +
        (el.dataset.anchor !== undefined ? `[data-anchor="${CSS.escape(el.dataset.anchor)}"]` : "")
      );
    }
    if (el.dataset.section) return `${prefix}[data-section="${CSS.escape(el.dataset.section)}"] > summary`;
    if (el.closest("[data-section]") && el.tagName === "SUMMARY") {
      return `${prefix}[data-section="${CSS.escape((el.closest("[data-section]") as HTMLElement).dataset.section!)}"] > summary`;
    }
    return "";
  };
  return {
    values,
    caret,
    focus: inside ? buildFocusSelector(a!) : "",
  };
}
function restoreUI(k: ReturnType<typeof snapshotUI>) {
  for (const [id, v] of k.values) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && el.type !== "file") el.value = v;
  }
  pendingFocusTarget = null;
  if (!k.focus) return;
  const el = root.querySelector<HTMLElement>(k.focus);
  if (!el || el.hidden || el.closest("[hidden]")) return;
  el.focus({ preventScroll: true });
  if (
    k.caret &&
    k.caret.start !== null &&
    ((el instanceof HTMLInputElement && /^(text|search|url|tel|password)$/.test(el.type)) || el instanceof HTMLTextAreaElement)
  ) {
    try {
      el.setSelectionRange(k.caret.start, k.caret.end ?? k.caret.start, k.caret.dir);
    } catch {
      /* ignore unsupported selection controls */
    }
  }
}

/** Shows a short inline message next to a field (by id) or inside a container, instead of a pop-up. */
function flash(target: string | Element | null, msg: string) {
  const field = typeof target === "string" ? document.getElementById(target) : null;
  const box = field ? (field.closest(".pf-subpanel, .pf-pop-body, .pf-field, .pf-panel") ?? field.parentElement) : (target as Element | null);
  if (!box) return void (statusEl.textContent = msg);
  box.querySelector(":scope > .pf-flash")?.remove();
  const p = document.createElement("p");
  p.className = "pf-warn pf-flash";
  p.setAttribute("role", "alert");
  p.textContent = msg;
  box.appendChild(p);
  if (field) {
    field.setAttribute("aria-invalid", "true");
    field.focus();
    field.addEventListener("input", () => {
      field.removeAttribute("aria-invalid");
      p.remove();
    }, { once: true });
  }
}

let whatIfDebounce: ReturnType<typeof setTimeout> | undefined;

/** Patches the timeline SVG & What-If banner in-place without destroying the `<svg>` DOM or losing pointer capture. */
function patchTimelineInPlace() {
  const svg = mainEl.querySelector<SVGSVGElement>(".pf-tl-svg");
  const whatIfSlot = mainEl.querySelector<HTMLElement>("[data-tl-whatif-slot]");
  const a11ySlot = mainEl.querySelector<HTMLElement>("[data-tl-a11y-slot]");
  if (!svg || !ctx.dl) return;
  const { items } = visibleItems(ctx);
  if (!items.length) return;
  const parts = buildTimelineRenderParts(ctx, items, ctx.whatIf);
  ctx.timelineLayout = parts.layout;
  svg.setAttribute("width", String(parts.width));
  svg.setAttribute("height", String(parts.height));
  svg.setAttribute("viewBox", `0 0 ${parts.width} ${parts.height}`);
  svg.innerHTML = parts.svgInner;
  if (whatIfSlot) whatIfSlot.innerHTML = parts.bannerHtml;
  if (a11ySlot && !ctx.whatIf?.draggingKey && !ctx.whatIf?.draggingMarkerId) {
    a11ySlot.innerHTML = buildTimelineA11yControlsHtml(ctx, ctx.whatIf);
  }
}

function zoomTimeline(dir: "in" | "out") {
  const curMonths = Number(ctx.s.open.tlSpan ?? 0) || 60;
  const idx = TIMELINE_SPANS.findIndex(([, m]) => m === curMonths);
  const safeIdx = idx >= 0 ? idx : 3;
  const nextIdx = dir === "in" ? Math.max(0, safeIdx - 1) : Math.min(TIMELINE_SPANS.length - 1, safeIdx + 1);
  if (nextIdx === safeIdx) return;
  const wrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
  const prevRatio = wrap && wrap.scrollWidth > 0 ? wrap.scrollLeft / wrap.scrollWidth : 0;
  ctx.s.open.tlSpan = String(TIMELINE_SPANS[nextIdx][1]);
  ctx.timelinePanOffsetDays = 0;
  render();
  const nextWrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
  if (nextWrap && prevRatio > 0) {
    nextWrap.scrollLeft = Math.round(prevRatio * nextWrap.scrollWidth);
    ctx.timelineScrollLeft = nextWrap.scrollLeft;
  }
}

function scheduleWhatIfDiff() {
  if (whatIfDebounce) clearTimeout(whatIfDebounce);
  whatIfDebounce = setTimeout(() => {
    whatIfDebounce = undefined;
    computeWhatIfDiffNow();
    if (ctx.whatIf?.draggingKey || ctx.whatIf?.draggingMarkerId) {
      patchTimelineInPlace();
    } else {
      render();
    }
  }, 120);
}

function computeWhatIfDiffNow() {
  if (!ctx.whatIf || !engine) return;
  const wi = ctx.whatIf;
  const s = ctx.s;
  const active = activeOffices(s);
  if (!active.length) return;
  const baseDates = wi.session.resolveBaselineDates();
  const candDates = wi.session.resolveCurrentDates();
  const route = pctActive(s) ? "pctNationalPhase" : "direct";
  wi.cliffs = detectLegalCliffs({
    baselineDates: baseDates,
    candidateDates: candDates,
    offices: active,
    filingRoute: route,
    officeRoutes: s.officeRoutes,
    officeFilingDates: s.officeFiling,
    officePriorityDates: s.officePriority,
    data: engine,
  });

  const makeStateWithDates = (dates: Partial<Record<ProjectDateKey, string>>): State => {
    const copy: State = structuredClone(s);
    if (dates.disclosure) copy.disclosure = { ...copy.disclosure, on: true, value: dates.disclosure };
    if (dates.priority) copy.priority = { on: true, value: dates.priority };
    if (dates.filing) copy.directFiling = { on: true, value: dates.filing };
    if (dates.pctFiling) copy.pctFiling = { on: true, value: dates.pctFiling };
    if (dates.grant) copy.grant = { on: true, value: dates.grant };
    return copy;
  };

  wi.costUnavailableReason = undefined;
  try {
    const baseState = makeStateWithDates(baseDates);
    const candState = makeStateWithDates(candDates);
    const basePlan = planFees(planParams(baseState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never, engine);
    const candPlan = planFees(planParams(candState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never, engine);
    const baseDl = computeDeadlines(deadlineParams(baseState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never, engine);
    const candDl = computeDeadlines(deadlineParams(candState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never, engine);
    wi.diff = buildWhatIfDiff({
      baselineDates: baseDates,
      candidateDates: candDates,
      baselinePlan: basePlan,
      candidatePlan: candPlan,
      baselineDeadlines: baseDl,
      candidateDeadlines: candDl,
      cliffCrossings: wi.cliffs,
    });
    wi.anomalies = wi.diff.anomalies;
  } catch (err) {
    wi.diff = undefined;
    const detected = detectDateAnomalies(candDates);
    wi.anomalies = detected.length > 0 ? detected : [err instanceof Error ? err.message : String(err)];
    wi.costUnavailableReason = detected.length > 0 ? "Fix date order" : "Unavailable";
  }
}

function applyWhatIfToState() {
  if (!ctx.whatIf) return;
  const wi = ctx.whatIf;
  const cand = wi.session.resolveCurrentDates();
  const nextSpecs = { ...wi.session.currentSpecs };
  const markerDrafts = { ...wi.markerDrafts };
  wi.session.commitAsBaseline();
  ctx.whatIf = undefined;
  update((s) => {
    if (cand.disclosure) s.disclosure = { ...s.disclosure, on: true, value: cand.disclosure };
    if (cand.priority) s.priority = { on: true, value: cand.priority };
    if (cand.filing) s.directFiling = { on: true, value: cand.filing };
    if (cand.pctFiling) s.pctFiling = { on: true, value: cand.pctFiling };
    if (cand.grant) s.grant = { on: true, value: cand.grant };
    s.dateSpecs = nextSpecs;
    for (const [id, newStart] of Object.entries(markerDrafts)) {
      const m = s.notes.find((n) => n.id === id);
      if (m) {
        if (m.end) {
          const deltaD = daysBetweenEngine(m.start, newStart);
          if (deltaD !== undefined) {
            m.end = addDaysEngine(m.end, deltaD) ?? m.end;
          }
        }
        m.start = newStart;
      }
    }
  });
}

function update(fn: (s: State) => void, opts: { compute?: boolean; deferRender?: boolean; keepBanners?: boolean } = {}) {
  if (opts.compute !== false && !opts.keepBanners) {
    if (ctx.restoredBanner?.visible) ctx.restoredBanner = undefined;
    if (ctx.resetSafeguardOpen) ctx.resetSafeguardOpen = false;
    ensureTipsSession(ctx).planEditCount += 1;
  }
  if (opts.compute !== false && !opts.keepBanners) ctx.s.open.activeExample = "";
  fn(ctx.s);
  if (opts.compute === false) {
    if (opts.deferRender) {
      persistState(ctx.s);
      scheduleDeferredRender(pendingPointerDownInRoot ? 180 : 0);
    } else {
      render();
    }
  } else {
    ctx.whatIf = undefined;
    ctx.guardrailPreview = undefined;
    recompute({ deferRender: opts.deferRender });
  }
}

// ---------------------------------------------------------------------------
// Actions

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function setOffices(s: State, offices: string[]) {
  s.offices = [...new Set(offices)];
  s.muted = s.muted.filter((o) => s.offices.includes(o));
  reconcileEPStatesWithOffices(s);
}

/** Adds an office if absent and clears any exclusion or hidden state (FeesPlannerModel.addOffice). */
function addOffice(s: State, o: string) {
  if (!o) return;
  if (!s.offices.includes(o)) s.offices = [...s.offices, o];
  s.muted = s.muted.filter((x) => x !== o);
  s.dlHiddenOffices = s.dlHiddenOffices.filter((x) => x !== o);
  reconcileEPStatesWithOffices(s);
}

/** World map click (WorldMapSectionCard.handleCountryClick). */
function mapCountryClick(code: string, st: CountryState) {
  dismissTip(ctx, "map-click");
  switch (st.kind) {
    case "included":
      return update((s) => {
        s.muted = toggle(s.muted, code);
        reconcileEPStatesWithOffices(s);
      });
    case "excluded":
      return update((s) => {
        s.dlHiddenOffices = s.dlHiddenOffices.filter((x) => x !== code);
        s.muted = toggle(s.muted, code);
        reconcileEPStatesWithOffices(s);
      });
    case "available":
      return update((s) => addOffice(s, code));
    case "regional":
      if (ctx.cat.feeOffices.includes(code)) return update((s) => addOffice(s, code));
      return;
    default:
      return;
  }
}

function applyQuickAttorney() {
  const cur = (document.getElementById("pf-qa-cur") as HTMLSelectElement).value;
  const stage = (document.getElementById("pf-qa-stage") as HTMLSelectElement).value as keyof Catalog["attorneyDefaults"][string];
  const amount = parseMajorToMinor((document.getElementById("pf-qa-amount") as HTMLInputElement).value, cur);
  if (amount === undefined) return flash("pf-qa-amount", "Enter an amount such as 2500.");
  const stageKeys = ["firstFiling", "nationalPhase", "examination", "grant", "maintenancePerYear"] as const;
  const skipped: string[] = [];
  let appliedCount = 0;
  update((s) => {
    for (const o of nationalOffices(s).filter((x) => !s.muted.includes(x))) {
      const def = ctx.cat.attorneyDefaults[o] ?? fallbackAttorneyEstimate(o, ctx.cat.presets);
      const prev = s.attorneyOverrides[o];
      const srcCur = prev?.currency ?? def?.currency ?? cur;
      const getBaseVal = (k: (typeof stageKeys)[number]): number =>
        prev?.[k] !== undefined ? prev[k]! : (def?.[k] ?? 0);
      if (srcCur === cur) {
        s.attorneyOverrides[o] = {
          currency: cur,
          firstFiling: getBaseVal("firstFiling"),
          nationalPhase: getBaseVal("nationalPhase"),
          examination: getBaseVal("examination"),
          grant: getBaseVal("grant"),
          maintenancePerYear: getBaseVal("maintenancePerYear"),
          [stage]: amount,
        };
        appliedCount++;
        continue;
      }
      // Convert existing stages from `srcCur` into `cur` via active FX rates so NO stage is wiped to 0.
      const converted: Partial<Record<(typeof stageKeys)[number], number>> = {};
      let ok = true;
      for (const k of stageKeys) {
        if (k === stage) {
          converted[k] = amount;
          continue;
        }
        const val = getBaseVal(k);
        if (val === 0) {
          converted[k] = 0;
          continue;
        }
        const conv = convertAmount(val, srcCur, cur, ctx.rates);
        if (conv === undefined) {
          ok = false;
          break;
        }
        converted[k] = conv;
      }
      if (!ok) {
        skipped.push(`${o} (${srcCur})`);
        continue;
      }
      s.attorneyOverrides[o] = {
        currency: cur,
        firstFiling: converted.firstFiling!,
        nationalPhase: converted.nationalPhase!,
        examination: converted.examination!,
        grant: converted.grant!,
        maintenancePerYear: converted.maintenancePerYear!,
      };
      appliedCount++;
    }
  });
  if (skipped.length > 0) {
    flash(
      "pf-qa-amount",
      `${appliedCount > 0 ? `Applied to ${appliedCount} office${appliedCount === 1 ? "" : "s"}. ` : ""}Skipped ${skipped.join(", ")} to avoid wiping other stages because no ${cur} FX rate is set yet. Click Look Up FX or edit per office.`,
    );
  }
}

function applyQuickTranslation() {
  const cur = (document.getElementById("pf-qt-cur") as HTMLSelectElement).value;
  const per1000 = parsePerWordRateToMinorPer1000((document.getElementById("pf-qt-rate") as HTMLInputElement).value, cur);
  if (per1000 === undefined) return flash("pf-qt-rate", "Enter a per-word rate such as 0.28.");
  update((s) => {
    for (const o of nationalOffices(s).filter((x) => !s.muted.includes(x))) s.translationOverrides[o] = { currency: cur, ratePer1000Words: per1000 };
  });
}

const STAGE_FIELDS: [string, string][] = [
  ["firstFiling", "First filing"],
  ["nationalPhase", "National/regional entry"],
  ["examination", "Examination"],
  ["grant", "Grant"],
  ["maintenancePerYear", "Maintenance (per year)"],
];

function majorText(minor: number | undefined, cur: string): string {
  if (minor === undefined) return "";
  return formatMajorInput(minor, cur);
}

function openEstimateEditor(office: string) {
  const s = ctx.s;
  const def = ctx.cat.attorneyDefaults[office] ?? fallbackAttorneyEstimate(office, ctx.cat.presets);
  const ov = s.attorneyOverrides[office];
  const cur = ov?.currency ?? def.currency;
  const tov = s.translationOverrides[office];
  const tcur = tov?.currency ?? def.translationCurrency;
  const tper1000 = tov?.ratePer1000Words ?? def.translationRatePer1000Words;
  const perWord = tper1000 === undefined ? "" : formatPerWordInput(tper1000, tcur);
  const curOpts = (sel: string) => [...new Set(["USD", "CAD", "EUR", "GBP", "CHF", "AUD", "JPY", "CNY", "KRW", "INR", "BRL", "MXN", sel])].map((c) => `<option${c === sel ? " selected" : ""}>${esc(c)}</option>`).join("");
  dialogBody.innerHTML = `<form method="dialog" class="pf-form" id="pf-est-form" data-office="${esc(office)}">
    <h3 class="pf-h2" id="pf-dialog-title">Estimates for ${esc(officeLabel(office))} <span class="pf-muted">${esc(officeName(ctx.cat, office))}</span></h3>
    <p class="pf-muted pf-small">Generic estimates, not quotes. Your changes stay in this browser.</p>
    <fieldset><legend>Attorney / associate fees</legend>
      <label class="pf-field">Currency <select class="pf-input" name="cur" data-prev-cur="${esc(cur)}">${curOpts(cur)}</select></label>
      ${STAGE_FIELDS.map(([k, l]) => `<label class="pf-field">${l} <input class="pf-input" name="${k}" inputmode="decimal" value="${esc(majorText((ov as unknown as Record<string, number> | undefined)?.[k] ?? (def.currency === cur ? (def as unknown as Record<string, number>)[k] : undefined), cur))}"/></label>`).join("")}
    </fieldset>
    <fieldset><legend>Translation</legend>
      <label class="pf-field">Currency <select class="pf-input" name="tcur" data-prev-cur="${esc(tcur)}">${curOpts(tcur)}</select></label>
      <label class="pf-field">Rate per word <input class="pf-input" name="perWord" inputmode="decimal" value="${esc(perWord)}"/></label>
    </fieldset>
    <p class="pf-warn pf-small" id="pf-est-err" hidden></p>
    <div class="pf-row pf-between"><button type="button" class="pf-btn" data-act="est-reset">Reset to Default</button>
      <span class="pf-row"><button type="button" class="pf-btn" data-act="dialog-close">Cancel</button><button type="submit" class="pf-btn on">Save</button></span></div>
  </form>`;
  const form = document.getElementById("pf-est-form") as HTMLFormElement | null;
  // N26: Converting or warning when switching currency inside Edit Estimates instead of silently relabeling numbers.
  const curSel = form?.querySelector<HTMLSelectElement>('select[name="cur"]');
  curSel?.addEventListener("change", () => {
    const oldCur = curSel.dataset.prevCur ?? cur;
    const newCur = curSel.value;
    curSel.dataset.prevCur = newCur;
    if (oldCur === newCur || !form) return;
    const err = document.getElementById("pf-est-err");
    let convertedAny = false;
    let skippedAny = false;
    for (const [k] of STAGE_FIELDS) {
      const inp = form.querySelector<HTMLInputElement>(`input[name="${k}"]`);
      if (!inp) continue;
      const text = inp.value.trim();
      if (!text) continue;
      const minor = parseMajorToMinor(text, oldCur);
      if (minor === undefined || minor === 0) continue;
      const conv = convertViaTargetRates(minor, oldCur, newCur);
      if (conv !== undefined) {
        inp.value = formatMajorInput(conv, newCur);
        convertedAny = true;
      } else {
        skippedAny = true;
      }
    }
    if (err) {
      if (skippedAny) {
        err.hidden = false;
        err.textContent = `Currency changed from ${oldCur} to ${newCur}. Live FX rate was unavailable to auto-convert existing amounts. Please verify the numbers before saving.`;
      } else if (convertedAny) {
        err.hidden = false;
        err.textContent = `Converted amounts from ${oldCur} to ${newCur} using active exchange rates.`;
      }
    }
  });
  openDialogModal();
}

function convertViaTargetRates(minor: number, fromCur: string, toCur: string): number | undefined {
  if (fromCur === toCur) return minor;
  return convertAmount(minor, fromCur, toCur, ctx.rates);
}

function saveEstimate() {
  const form = document.getElementById("pf-est-form") as HTMLFormElement;
  const office = form.dataset.office!;
  const fd = new FormData(form);
  const cur = String(fd.get("cur"));
  const err = document.getElementById("pf-est-err")!;
  const ov: Record<string, unknown> = { currency: cur };
  for (const [k, l] of STAGE_FIELDS) {
    const text = String(fd.get(k) ?? "").trim();
    if (!text) {
      ov[k] = 0;
      continue;
    }
    const v = parseMajorToMinor(text, cur);
    if (v === undefined) {
      err.hidden = false;
      err.textContent = `${l}: enter an amount such as 2500.`;
      return;
    }
    ov[k] = v;
  }
  const tcur = String(fd.get("tcur"));
  const pw = String(fd.get("perWord") ?? "").trim();
  let t: { currency: string; ratePer1000Words: number } | undefined;
  if (pw) {
    const v = parsePerWordRateToMinorPer1000(pw, tcur);
    if (v === undefined) {
      err.hidden = false;
      err.textContent = "Rate per word: enter a number such as 0.28.";
      return;
    }
    t = { currency: tcur, ratePer1000Words: v };
  }
  dialog.close();
  update((s) => {
    s.attorneyOverrides[office] = ov as unknown as State["attorneyOverrides"][string];
    if (t) s.translationOverrides[office] = t;
    else delete s.translationOverrides[office];
  });
}

// ---------------------------------------------------------------------------
// Export

function download(name: string, type: string, text: string) {
  const blob = new Blob([type === "text/csv" ? "\uFEFF" + text : text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const csvCell = (v: unknown) => {
  const normalized = String(v ?? "").replace(/\r\n?/g, "\n");
  // Neutralise spreadsheet formulas on leading line AND any embedded line after \r or \n.
  const safe = (/^[\n\t=+\-@]/.test(normalized) ? `'${normalized}` : normalized).replace(
    /\n([=+\-@\t])/g,
    "\n'$1",
  );
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const disclaimer = () =>
  DISCLAIMER_TEXT +
  (ctx.custom?.length ? ` Custom rules: values for ${ctx.custom.join(", ")} were edited in this browser and differ from the bundled data.` : "");
const DISCLAIMER_TEXT =
  "Estimates only; not legal advice and no practitioner-client relationship. Fees, rules and deadlines may be out of date or wrong: confirm with the patent office or a qualified patent professional before relying on them. Not a docketing system. Exchange rates are indicative. Attorney and translation amounts are generic estimates, not quotes.";

function buildSummaryContext(shareSafe = ctx.shareSafeExport ?? summaryDlg.shareSafe): SummaryBuildContext {
  const s = ctx.s;
  const active = activeOffices(s);
  const hasCustomQuotes = hasCustomQuoteOverrides(s);
  const effectiveState = shareSafe ? sanitizeStateForShareSafe(s) : s;
  let plan = ctx.plan as unknown as import("../engine/index.ts").FeePlannerReport | undefined;
  let deadlines = ctx.dl as unknown as import("../engine/index.ts").ProjectDeadlinesReport | undefined;
  const engineReady = typeof engine !== "undefined" && Boolean(engine);
  if (shareSafe && hasCustomQuotes) {
    if (active.length && engineReady && s.stages.length) {
      try {
        plan = planFees(
          planParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams,
          engine,
        );
      } catch {
        plan = undefined;
      }
    } else if (plan) {
      plan = sanitizePlanReportForShareSafe(plan, s);
    }
  } else if (!plan && active.length && engineReady && s.stages.length) {
    try {
      plan = planFees(
        planParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams,
        engine,
      );
    } catch {
      plan = undefined;
    }
  }
  if (!deadlines && active.length && engineReady) {
    try {
      deadlines = computeDeadlines(
        deadlineParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never,
        engine,
      );
    } catch {
      deadlines = undefined;
    }
  }
  let filteredDeadlines = deadlines;
  if (deadlines) {
    const prevDl = ctx.dl;
    ctx.dl = deadlines as unknown as DeadlinesReport;
    const { items } = visibleItems(ctx);
    ctx.dl = prevDl;
    const visibleIDs = new Set(items.filter((i) => i.m).map((i) => `${i.office}|${i.id}|${i.date}`));
    filteredDeadlines = {
      ...deadlines,
      milestones: deadlines.milestones.filter((m) => visibleIDs.has(`${m.office}|${m.id}|${m.date}`)),
    };
  }
  let scenarios = (ctx.compare?.rows ?? [])
    .map((r) => r.engineRow)
    .filter((r): r is NonNullable<typeof r> => r !== undefined);
  const compareTainted = hasCustomQuotes || compareUsedCustomQuotes;
  let scenariosRecomputedClean = false;
  if (shareSafe && scenarios.length > 0 && compareTainted) {
    if (engineReady && active.length && s.stages.length) {
      scenarios = computeCompareRowsForState(effectiveState)
        .map((r) => r.engineRow)
        .filter((r): r is NonNullable<typeof r> => r !== undefined);
      scenariosRecomputedClean = true;
    } else {
      scenarios = sanitizeScenariosForShareSafe(scenarios, s, compareUsedCustomQuotes);
    }
  }
  let epRoutes = ctx.epRoutes;
  if (shareSafe && hasCustomQuotes) {
    if (
      engineReady &&
      active.length &&
      s.stages.length &&
      (active.includes("EP") || active.includes("EP-UP")) &&
      (s.stages.includes("grant") || s.stages.includes("maintenance"))
    ) {
      try {
        const baseParams = planParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams;
        const guidance = ctx.epGuidance ?? epPathGuidanceFor(effectiveState, ctx.cat.epMembership, undefined, ctx.asOf);
        epRoutes = computeEPRouteEstimates(planFees, baseParams, guidance, engine);
      } catch {
        epRoutes = undefined;
      }
    } else {
      epRoutes = undefined;
    }
  }
  const openItems = (shareSafe
    ? (s.annotations ?? []).filter((a) => a.visibility !== "private")
    : (s.annotations ?? [])
  ).map(annotationAsSummaryOpenItem);
  const privateNotes = (s.annotations ?? []).filter((a) => a.visibility === "private").length;
  const quoteOffices = new Set([...Object.keys(s.attorneyOverrides), ...Object.keys(s.translationOverrides)]).size;
  const markerNotesCount = s.notes.filter((n) => (n.note ?? "").trim().length > 0).length;
  const planTitle = s.title?.trim() || `Patent Plan (${active.join(", ") || "Draft"})`;
  return {
    planId: s.planId,
    planTitle,
    activeOffices: active.map(officeLabel),
    excludedCounts: {
      privateNotes,
      quoteOverrides: quoteOffices,
      markerNotes: markerNotesCount,
    },
    plan,
    deadlines,
    filteredDeadlines,
    scenarios,
    hasCustomQuotes: scenariosRecomputedClean ? false : compareTainted,
    quoteOverrides: scenariosRecomputedClean ? effectiveState : s,
    epRoutes,
    openItems,
  };
}

function nowISOSeconds(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function renderAnnotationsModal() {
  const tips = ensureTipsSession(ctx);
  tips.notesOpened = true;
  tips.notesModalOpen = true;
  const tipHtml = resolveActiveTip(ctx) === "notes-annotation" ? renderQuickTipCard("notes-annotation") : "";
  if (tipHtml) {
    root.querySelectorAll(".pf-qt").forEach((el) => el.remove());
    toolbarEl?.querySelectorAll(".pf-qt-target-ring").forEach((el) => el.classList.remove("pf-qt-target-ring"));
  }
  dialogBody.innerHTML = renderAnnotationsDialog(ctx.s, annDlg, tipHtml);
  openDialogModal();
}

function updateNotesBadge() {
  const btn = document.getElementById("pf-notes-open");
  if (!btn) return;
  const count = (ctx.s.annotations ?? []).length;
  btn.innerHTML = count > 0 ? `Notes <span class="pf-nav-count">${count}</span>` : "Notes";
  btn.classList.toggle("has-notes", count > 0);
}

type ShareFeedbackTarget = "bar" | "modal" | "toast" | "summary";

function reportShareOrExportError(target: ShareFeedbackTarget, prefix: string, err: unknown): string {
  const detail = err instanceof Error ? err.message.trim() : String(err ?? "").trim();
  const msg = `${prefix}: ${detail || "Invalid plan data."}`;
  statusEl.textContent = msg;
  if (target === "bar") {
    ctx.notesBarFeedback = msg;
    ctx.shareError = msg;
    render();
  } else if (target === "summary") {
    summaryFeedback = msg;
    renderSummaryModal();
  } else if (target === "toast") {
    ctx.shareError = msg;
    showToast(msg, false);
  } else {
    annDlg.error = msg;
    annDlg.feedback = "";
    renderAnnotationsModal();
  }
  return msg;
}

function exportPlanBundleAction(target: ShareFeedbackTarget = "modal", opts: { includePrivate?: boolean } = {}): string {
  try {
    const shareSafe =
      opts.includePrivate !== undefined
        ? !opts.includePrivate
        : (ctx.shareSafeExport ?? (target === "summary" ? summaryDlg.shareSafe : annDlg.shareSafeExport));
    const includePrivate = !shareSafe;
    const mode: ExportMode = resolveExportMode(shareSafe);
    const bundle = stateToPlanBundle(
      ctx.s,
      ctx.asOf,
      ctx.plan?.unverifiedOffices ?? [],
      includePrivate,
    );
    const json = encodePlanBundle(bundle, includePrivate);
    download(`${bundle.planId}.ptplan.json`, "application/json", json);
    const actualShareSafe = JSON.parse(json).shareSafe === true;
    const privNotesN = (ctx.s.annotations ?? []).filter((a) => a.visibility === "private").length;
    const quoteN = new Set([...Object.keys(ctx.s.attorneyOverrides), ...Object.keys(ctx.s.translationOverrides)]).size;
    const markerNoteN = ctx.s.notes.filter((n) => (n.note ?? "").trim().length > 0).length;
    const officesCount = bundle.inputs.offices.length;
    const dlCount = ctx.dl?.milestones?.length ?? 0;
    const detailBits = [
      bundle.title,
      `${officesCount} office${officesCount === 1 ? "" : "s"}`,
      dlCount > 0 ? `${dlCount} dates` : "",
      mode === "shareSafe" && (privNotesN || quoteN || markerNoteN)
        ? `excluded ${privNotesN} private note${privNotesN === 1 ? "" : "s"}, ${quoteN} custom quote office${quoteN === 1 ? "" : "s"}, ${markerNoteN} marker note${markerNoteN === 1 ? "" : "s"}`
        : "",
    ].filter(Boolean);
    const msg =
      mode === "fullBackup"
        ? `Saved full backup (${bundle.planId}.ptplan.json${actualShareSafe ? "" : ", includes private items"}; ${detailBits.join(", ")}).`
        : `Prepared Share-Safe copy (${bundle.planId}.ptplan.json; ${detailBits.join(", ")}).`;
    ctx.shareError = undefined;
    if (target === "bar") {
      ctx.notesBarFeedback = msg;
      render();
    } else if (target === "toast") {
      showToast(msg, false);
    }
    return msg;
  } catch (err) {
    return reportShareOrExportError(target, "Could not export plan", err);
  }
}

function exportNotesFileAction(target: ShareFeedbackTarget = "modal"): string {
  try {
    const shareSafe =
      ctx.shareSafeExport ?? (target === "summary" ? summaryDlg.shareSafe : annDlg.shareSafeExport);
    const mode: ExportMode = resolveExportMode(shareSafe);
    const planId = ctx.s.planId && ctx.s.planId.trim().length > 0 ? ctx.s.planId : generatePlanId();
    const notesEnv: NotesFileEnvelope = {
      schemaVersion: 1,
      kind: "ptnotes",
      planId,
      exportedAt: nowISOSeconds(),
      shareSafe,
      annotations: [...(ctx.s.annotations ?? [])],
      deletedIds: [...(ctx.s.deletedIds ?? [])],
    };
    const json = encodeNotesFile(notesEnv, !shareSafe);
    download(`${notesEnv.planId}.ptnotes.json`, "application/json", json);
    const msg =
      mode === "shareSafe"
        ? `Exported ${notesEnv.planId}.ptnotes.json (Share-Safe).`
        : `Exported ${notesEnv.planId}.ptnotes.json (full backup, including private notes).`;
    ctx.shareError = undefined;
    if (target === "bar") {
      ctx.notesBarFeedback = msg;
      render();
    } else if (target === "toast") {
      showToast(msg, false);
    }
    return msg;
  } catch (err) {
    return reportShareOrExportError(target, "Could not export notes", err);
  }
}

function exportReviewPacketAction(target: ShareFeedbackTarget = "modal"): string {
  try {
    const shareSafe =
      ctx.shareSafeExport ?? (target === "summary" ? summaryDlg.shareSafe : annDlg.shareSafeExport);
    const ctxIn = buildSummaryContext(shareSafe);
    const bundle = stateToPlanBundle(
      ctx.s,
      ctx.asOf,
      ctxIn.plan?.unverifiedOffices ?? [],
      !shareSafe,
    );
    const rawHtml = buildReviewPacketHTML(bundle, ctxIn.plan, ctxIn.deadlines, {
      includePrivate: !shareSafe,
    });
    const cleanedHtml = (shareSafe
      ? rawHtml
          .replace(/<p>Share-Safe Mode omitted \d+ private item\(s\)\.<\/p>\n?/gi, "")
          .replace(/Share-Safe Mode omitted \d+ private item\(s\)\./gi, "")
          .replace(/<span[^>]*>\s*\d+\s+private note\(s\)\s+omitted\s*<\/span>/gi, "")
          .replace(/\s*\(\d+\s+private omitted\)/gi, "")
      : rawHtml
    ).replace(/\s*\u2014\s*/g, " - ");
    download(`${bundle.planId}-review-packet.html`, "text/html;charset=utf-8", cleanedHtml);
    const msg = `Downloaded offline Review Packet (${bundle.planId}-review-packet.html, ${shareSafe ? "Share-Safe" : "full backup"}).`;
    ctx.shareError = undefined;
    if (target === "bar") {
      ctx.notesBarFeedback = msg;
      render();
    } else if (target === "toast") {
      showToast(msg, false);
    }
    return msg;
  } catch (err) {
    return reportShareOrExportError(target, "Could not build Review Packet", err);
  }
}

function copyShareUrlAction(target: ShareFeedbackTarget = "modal") {
  try {
    const bundle = stateToPlanBundle(ctx.s, ctx.asOf, ctx.plan?.unverifiedOffices ?? [], false);
    void encodePlanToFragment(bundle)
      .then(async (res) => {
        let msg: string;
        let clipboardFailed = false;
        if (res.kind === "ok") {
          const fullUrl = `${location.origin}${location.pathname}${location.search}${res.fragment}`;
          try {
            if (!navigator.clipboard?.writeText) {
              throw new Error("Clipboard API unavailable in this browser context.");
            }
            await navigator.clipboard.writeText(fullUrl);
            msg = `Copied share link (${res.fragment.length} chars, private notes & custom quotes left out).`;
          } catch {
            clipboardFailed = true;
            msg = `Share link ready (${res.fragment.length} chars): ${fullUrl}`;
          }
        } else {
          download(`${bundle.planId}.ptplan.json`, "application/json", res.fallbackJson);
          msg = res.reason;
        }
        ctx.shareError = undefined;
        if (target === "bar") {
          ctx.notesBarFeedback = msg;
          render();
        } else if (target === "summary") {
          summaryFeedback = msg;
          renderSummaryModal();
        } else if (target === "toast") {
          if (clipboardFailed) {
            // Fall back to Notes dialog so the user can select and copy the full URL cleanly.
            annDlg.feedback = msg;
            annDlg.error = "";
            pendingDialogOpener = moreBtnEl;
            renderAnnotationsModal();
          } else {
            showToast(msg, false);
          }
        } else {
          annDlg.feedback = msg;
          annDlg.error = "";
          renderAnnotationsModal();
        }
      })
      .catch((err) => {
        reportShareOrExportError(target === "summary" ? "toast" : target, "Could not build share link", err);
      });
  } catch (err) {
    reportShareOrExportError(target === "summary" ? "toast" : target, "Could not build share link", err);
  }
}

function renderSummaryModal() {
  if (dismissTip(ctx, "summary-email")) {
    syncFloatingToolbarTip();
  }
  const input = buildSummaryContext();
  dialogBody.innerHTML = renderSummaryDialog(summaryDlg, input, ctx.asOf, summaryFeedback);
  openDialogModal();
}

function downloadICS(target: ShareFeedbackTarget = "bar"): boolean {
  const input = buildSummaryContext();
  const targetDl =
    summaryDlg.onlyFilteredICS && input.filteredDeadlines ? input.filteredDeadlines : input.deadlines;
  if (!targetDl) {
    const msg = "Nothing to export yet: choose at least one office.";
    statusEl.textContent = msg;
    if (target === "toast") showToast(msg, false);
    return false;
  }
  const icsText = buildCalendarICS(targetDl, ctx.asOf, {
    planId: ctx.s.planId,
    includePastDue: summaryDlg.includePastDueICS,
    includeDisclaimer: true,
    alarmDays: summaryDlg.icsAlarmDays,
    grantDate: grantDate(ctx.s),
  });
  download(`patent-deadlines-${ctx.asOf}.ics`, "text/calendar;charset=utf-8", icsText);
  if (target === "toast") showToast(`Exported patent-deadlines-${ctx.asOf}.ics.`, false);
  return true;
}

function exportFile(fmt: string, target: ShareFeedbackTarget = "bar"): boolean {
  if (fmt === "ics") return downloadICS(target);
  if (fmt === "ptplan") {
    const res = exportPlanBundleAction(target);
    return !res.startsWith("Could not ");
  }
  if (fmt === "ptnotes") {
    const res = exportNotesFileAction(target);
    return !res.startsWith("Could not ");
  }
  if (fmt === "packet") {
    const res = exportReviewPacketAction(target);
    return !res.startsWith("Could not ");
  }
  const shareSafe =
    ctx.shareSafeExport ?? (target === "summary" ? summaryDlg.shareSafe : annDlg.shareSafeExport);
  const mode: ExportMode = resolveExportMode(shareSafe);
  const s = ctx.s;
  const effectiveState = shareSafe ? sanitizeStateForShareSafe(s) : s;
  const stamp = ctx.asOf;
  if (s.mode === "fees") {
    let p = ctx.plan;
    if (!p) {
      const msg = "Nothing to export yet: choose at least one office and phase.";
      statusEl.textContent = msg;
      if (target === "toast") showToast(msg, false);
      return false;
    }
    if (shareSafe && hasCustomQuoteOverrides(s)) {
      if (typeof engine !== "undefined" && engine) {
        p = planFees(
          planParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never,
          engine,
        ) as unknown as PlanReport;
      } else {
        p = sanitizePlanReportForShareSafe(
          p as unknown as import("../engine/index.ts").FeePlannerReport,
          s,
        ) as unknown as PlanReport;
      }
    }
    const t = p.targetCurrency;
    const m = p.targetMinorUnitsPerMajor;
    const lines = p.lines.filter((l) => l.included);
    if (fmt === "json") {
      download(
        `patent-fees-${stamp}.json`,
        "application/json",
        JSON.stringify(
          {
            disclaimer: disclaimer(),
            exportMode: mode,
            shareSafe,
            settings: planParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership),
            report: p,
          },
          null,
          2,
        ),
      );
      if (target === "toast") showToast(`Exported patent-fees-${stamp}.json (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
    if (fmt === "csv") {
      download(
        `patent-fees-${stamp}.csv`,
        "text/csv",
        csv([
          ["Office", "Stage", "Kind", "Item", "Year", "Due date", "Currency", "Amount", `Converted (${t})`, "Citation", "Source"],
          ...lines.map((l) => [
            l.office,
            STAGES.find((x) => x.key === l.stage)?.full ?? l.stage,
            l.kind,
            l.label,
            l.yearNumber ?? "",
            l.dueDate ?? "",
            l.currency,
            formatMinor(l.amountMinor, "", l.minorUnitsPerMajor).trim(),
            l.convertedMinor === undefined ? "" : formatMinor(l.convertedMinor, "", m).trim(),
            l.citation,
            l.sourceURL ?? "",
          ]),
          [],
          ["Total", "", "", "", "", "", t, "", p.grandTotalConvertedMinor === undefined ? "FX needed" : formatMinor(p.grandTotalConvertedMinor, "", m).trim()],
          [],
          [disclaimer()],
        ])
      );
      if (target === "toast") showToast(`Exported patent-fees-${stamp}.csv (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
    if (fmt === "md") {
      let md = `# Patent fee estimate\n\nCalculated ${prettyDate(ctx.asOf)} with Benchwork Patent Planner, benchwork.ca (data as of ${prettyDate(ctx.cat.dataAsOf)}).\n\n> ${disclaimer()}\n\n**Total:** ${p.grandTotalConvertedMinor === undefined ? `FX rate needed for ${p.missingFXCurrencies.join(", ")}` : formatMinor(p.grandTotalConvertedMinor, t, m)}\n\n`;
      for (const o of p.officeTotals) {
        const officeLines = lines.filter((x) => x.office === o.office);
        md += `## ${officeLabel(o.office)} - ${officeName(ctx.cat, o.office)}\n\n| Item | Stage | Due | Amount |\n|---|---|---|---:|\n`;
        for (const l of officeLines)
          md += `| ${l.label.replace(/\|/g, "/")} | ${STAGES.find((x) => x.key === l.stage)?.short ?? l.stage} | ${l.dueDate ?? ""} | ${formatMinor(l.amountMinor, l.currency, l.minorUnitsPerMajor)} |\n`;
        const nativeByCur = new Map<string, { minor: number; mupm: number }>();
        for (const l of officeLines) {
          const prev = nativeByCur.get(l.currency);
          if (prev) prev.minor += l.amountMinor;
          else nativeByCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
        }
        const orderedCurrencies = [...nativeByCur.keys()].sort((a, b) =>
          a === o.currency ? -1 : b === o.currency ? 1 : a.localeCompare(b),
        );
        const nativeTotalsText =
          orderedCurrencies.length > 0
            ? orderedCurrencies
                .map((cur) => {
                  const info = nativeByCur.get(cur)!;
                  return formatMinor(info.minor, cur, info.mupm);
                })
                .join(" + ")
            : formatMinor(o.nativeTotalMinor, o.currency, o.minorUnitsPerMajor);
        const hasDifferentConverted =
          o.convertedTotalMinor !== undefined &&
          (orderedCurrencies.length > 1 || (orderedCurrencies.length === 1 && orderedCurrencies[0] !== t));
        const convertedText = hasDifferentConverted
          ? ` (≈ ${formatMinor(o.convertedTotalMinor, t, m)})`
          : "";
        md += `| **Total** | | | **${nativeTotalsText}**${convertedText} |\n\n`;
      }
      download(`patent-fees-${stamp}.md`, "text/markdown", md);
      if (target === "toast") showToast(`Exported patent-fees-${stamp}.md (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
  } else {
    if (!ctx.dl) {
      const msg = "Nothing to export yet: choose at least one office.";
      statusEl.textContent = msg;
      if (target === "toast") showToast(msg, false);
      return false;
    }
    // One list for every format: the deadlines currently shown (filters applied).
    const { items } = visibleItems(ctx);
    if (!items.length) {
      const msg = "Nothing to export: every deadline is hidden by the current filters.";
      statusEl.textContent = msg;
      if (target === "toast") showToast(msg, false);
      return false;
    }
    const typeTitle = (c: string) => DEADLINE_TYPES.find((t) => t.categories.includes(c))?.title ?? c;
    const who = (o: string) => (o === "USER" ? "You" : o === "NOTE" ? "Marker" : officeLabel(o));
    const visibleMarkerIds = new Set(items.filter((i) => i.category === "customNote").map((i) => i.id));
    const exportedMarkersRaw = s.notes.filter((n) => visibleMarkerIds.has(n.id));
    const exportedMarkers = shareSafe ? sanitizeCustomMarkersForShareSafe(exportedMarkersRaw) : exportedMarkersRaw;
    const rawRows = items.map((i) => ({
      date: i.date,
      endDate: i.end ?? "",
      office: who(i.office),
      type: typeTitle(i.category),
      category: i.category,
      milestone: i.title,
      detail: i.detail,
      fee: i.fee ?? "",
      pastDue: i.pastDue,
      ambiguous: i.ambiguous ?? "",
      holidayRoll: i.holiday ?? "",
      citation: i.citation ?? "",
      source: i.sourceURL ?? "",
    }));
    const rows = (shareSafe ? sanitizeDeadlineRowsForShareSafe(rawRows) : rawRows).map(
      ({ category: _cat, ...rest }) => rest,
    );
    if (fmt === "json") {
      download(
        `patent-deadlines-${stamp}.json`,
        "application/json",
        JSON.stringify(
          {
            disclaimer: disclaimer(),
            exportMode: mode,
            shareSafe,
            calculatedFor: ctx.asOf,
            settings: deadlineParams(effectiveState, ctx.asOf, ctx.rates, ctx.cat.epMembership),
            deadlines: rows,
            markers: exportedMarkers,
          },
          null,
          2,
        ),
      );
      if (target === "toast") showToast(`Exported patent-deadlines-${stamp}.json (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
    if (fmt === "csv") {
      download(
        `patent-deadlines-${stamp}.csv`,
        "text/csv",
        csv([
          ["Date", "End date", "Office", "Type", "Milestone", "Detail", "Fee", "Past due", "Ambiguous", "Holiday roll", "Citation", "Source"],
          ...rows.map((r) => [r.date, r.endDate, r.office, r.type, r.milestone, r.detail, r.fee, r.pastDue ? "yes" : "", r.ambiguous, r.holidayRoll, r.citation, r.source]),
          [],
          [disclaimer()],
        ])
      );
      if (target === "toast") showToast(`Exported patent-deadlines-${stamp}.csv (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
    if (fmt === "md") {
      const cell = (t: string) => t.replace(/\|/g, "/").replace(/\n/g, " ");
      let md = `# Patent deadlines\n\nCalculated ${prettyDate(ctx.asOf)} with Benchwork Patent Planner, benchwork.ca (data as of ${prettyDate(ctx.cat.dataAsOf)}).\n\n> ${disclaimer()}\n\n| Date | Office | Type | Milestone | Fee |\n|---|---|---|---|---:|\n`;
      for (const r of rows) md += `| ${r.date}${r.endDate ? ` – ${r.endDate}` : ""}${r.pastDue ? " (past)" : ""} | ${cell(r.office)} | ${cell(r.type)} | ${cell(r.milestone)}${r.ambiguous ? " ⚠" : ""} | ${cell(r.fee)} |\n`;
      download(`patent-deadlines-${stamp}.md`, "text/markdown", md);
      if (target === "toast") showToast(`Exported patent-deadlines-${stamp}.md (${shareSafe ? "Share-Safe" : "full backup"}).`, false);
      return true;
    }
  }
  if (fmt === "print") {
    window.print();
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Events

function act(el: HTMLElement, ev: Event) {
  const a = el.dataset.act!;
  const v = el.dataset.v ?? "";
  const k = el.dataset.k ?? "";
  const input = el as HTMLInputElement;
  const s = ctx.s;
  switch (a) {
    case "fullscreen-toggle":
      fullscreen.toggle();
      return;
    case "settings-layout": {
      const nextLayout = v === "full" || v === "off" ? v : "sidebar";
      if (nextLayout === "off") ensureTipsSession(ctx).settingsOffTriggered = true;
      s.open.settingsLayout = nextLayout;
      if (nextLayout === "full") s.open.mobileView = "settings";
      else if (nextLayout === "off") s.open.mobileView = "results";
      render();
      syncViewportMeasurements();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => syncViewportMeasurements());
      }
      return;
    }
    case "mobile-view": {
      const nextMobile = v === "settings" ? "settings" : "results";
      s.open.mobileView = nextMobile;
      if (nextMobile === "results" && s.open.settingsLayout === "full") {
        s.open.settingsLayout = "sidebar";
      } else if (nextMobile === "settings" && s.open.settingsLayout === "off") {
        s.open.settingsLayout = "sidebar";
      }
      render();
      syncViewportMeasurements();
      return;
    }
    case "jump-results": {
      if (typeof sidebarEl !== "undefined" && sidebarEl && typeof document !== "undefined") {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && sidebarEl.contains(activeEl) && typeof buildSidebarSelector === "function") {
          const sel = buildSidebarSelector(activeEl);
          if (sel) lastEditedSettingSelector = sel;
        }
      }
      if (s.open.settingsLayout === "full") s.open.settingsLayout = "sidebar";
      s.open.mobileView = "results";
      render();
      if (typeof document !== "undefined") {
        const heading = document.getElementById("pf-results-heading") ?? document.getElementById("pf-main");
        if (heading) {
          const reduced =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          if (typeof window !== "undefined" && typeof heading.getBoundingClientRect === "function") {
            const mBar = document.getElementById("pf-mobile-bar");
            const sBar = document.getElementById("pf-sticky-bar");
            const stickyH =
              (mBar && !mBar.hidden ? mBar.getBoundingClientRect().height : 0) +
              (sBar && !sBar.hidden ? sBar.getBoundingClientRect().height : 0);
            const targetTop = Math.max(0, window.scrollY + heading.getBoundingClientRect().top - stickyH - 12);
            window.scrollTo({ top: targetTop, behavior: reduced ? "auto" : "smooth" });
          } else {
            heading.scrollIntoView?.();
          }
          heading.focus({ preventScroll: true });
        }
      }
      return;
    }
    case "jump-settings": {
      s.open.mobileView = "settings";
      if (s.open.settingsLayout === "off") s.open.settingsLayout = "sidebar";
      render();
      if (typeof sidebarEl !== "undefined" && sidebarEl) {
        const targetSel = typeof lastEditedSettingSelector !== "undefined" ? lastEditedSettingSelector : "";
        const target =
          (targetSel ? sidebarEl.querySelector<HTMLElement>(targetSel) : null) ??
          sidebarEl.querySelector<HTMLElement>("input, select, button, summary");
        if (target) {
          target.scrollIntoView?.({ block: "center" });
          target.focus({ preventScroll: true });
        }
      }
      return;
    }
    case "resolve-missing-fx": {
      s.open.mobileView = "settings";
      if (s.open.settingsLayout === "off") s.open.settingsLayout = "sidebar";
      s.open.fx = true;
      render();
      if (typeof sidebarEl !== "undefined" && sidebarEl) {
        const firstMissing =
          sidebarEl.querySelector<HTMLInputElement>('[data-act="manual-rate"].edited, [data-act="manual-rate"]') ??
          sidebarEl.querySelector<HTMLElement>('[data-act="fx-lookup"]');
        firstMissing?.scrollIntoView?.({ block: "center" });
        firstMissing?.focus({ preventScroll: true });
      }
      void lookUpFX(true);
      return;
    }
    case "rename-plan": {
      if (typeof renamingPlanActive !== "undefined") renamingPlanActive = true;
      render({ skipSave: true });
      if (typeof document !== "undefined") {
        const inp = document.getElementById("pf-plan-title-input") as HTMLInputElement | null;
        inp?.focus();
        inp?.select();
      }
      return;
    }
    case "rename-plan-save": {
      const inp = typeof document !== "undefined" ? (document.getElementById("pf-plan-title-input") as HTMLInputElement | null) : null;
      const nextTitle = inp?.value.trim() ?? "";
      if (typeof renamingPlanActive !== "undefined") renamingPlanActive = false;
      update((st) => {
        st.title = nextTitle || undefined;
      }, { compute: false });
      return;
    }
    case "rename-plan-cancel": {
      if (typeof renamingPlanActive !== "undefined") renamingPlanActive = false;
      render({ skipSave: true });
      return;
    }
    case "sidebar-density": {
      const expandAll = v === "all";
      const keys = s.mode === "fees" ? ["phases", "years", "entity", "attorney", "fx"] : ["phases", "years"];
      s.open.sidebarDensity = expandAll ? "all" : "focused";
      s.open.jur = true;
      s.open.dates = true;
      for (const key of keys) s.open[key] = expandAll;
      render();
      return;
    }
    case "scenarios-toggle": {
      const hiding = v === "hide";
      const wasHidden = Boolean(s.open.scenariosHidden);
      s.open.scenariosHidden = hiding;
      if (hiding && !wasHidden) {
        ensureTipsSession(ctx).examplesJustCollapsed = true;
      } else if (!hiding) {
        dismissTip(ctx, "examples-collapsed");
      }
      render();
      if (hiding) document.getElementById("pf-examples-reveal")?.focus();
      return;
    }
    case "scenario-load":
      loadExamplePlan(v, { confirmOverwrite: false, withUndo: true });
      return;
    case "restore-dismiss":
      ctx.restoredBanner = undefined;
      render({ skipSave: true });
      mainEl.querySelector<HTMLElement>("button, select, summary, a")?.focus();
      return;
    case "restore-previous-plan": {
      const rec = previousPlanRecovery ?? loadPreviousPlanRecovery();
      if (!rec) {
        previousPlanRecovery = undefined;
        render({ skipSave: true });
        return;
      }
      ctx.whatIf = undefined;
      ctx.activeFeeFilter = undefined;
      ctx.s = structuredClone(rec.state);
      clearPreviousPlanRecovery();
      previousPlanRecovery = undefined;
      clearTransientPlanBanners(true);
      ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
      syncISAForRO(ctx.s);
      if (ctx.cat) {
        ctx.s.offices = ctx.s.offices.filter((o) => ctx.cat.feeOffices.includes(o));
        ctx.s.muted = ctx.s.muted.filter((o) => ctx.s.offices.includes(o));
        reconcileEPStatesWithOffices(ctx.s);
      }
      ctx.notesBarFeedback = "Returned to your previous plan.";
      recompute();
      showToast("Returned to your previous plan.", false);
      return;
    }
    case "dismiss-previous-plan":
      clearPreviousPlanRecovery();
      previousPlanRecovery = undefined;
      render({ skipSave: true });
      mainEl.querySelector<HTMLElement>("button, select, summary, a")?.focus();
      return;
    case "start-fresh":
      requestReset();
      return;
    case "reset-safeguard-cancel":
      ctx.resetSafeguardOpen = false;
      render({ skipSave: true });
      moreBtnEl?.focus();
      return;
    case "undo-toast":
      if (undoSnapshot) {
        const snap = undoSnapshot;
        ctx.s = JSON.parse(JSON.stringify(snap.state)) as State;
        undoSnapshot = undefined;
        ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
        ctx.whatIf = undefined;
        ctx.resetSafeguardOpen = false;
        ctx.activeHeroDrawer = snap.activeHeroDrawer;
        ctx.activeFeeFilter = undefined;
        ctx.timelinePanOffsetDays = snap.timelinePanOffsetDays ?? 0;
        ctx.timelineScrollLeft = snap.timelineScrollLeft ?? 0;
        ctx.toast = undefined;
        lastRenderedToastKey = "";
        recompute();
        showToast("Restored your previous state.", false);
      }
      return;
    case "gate-mode":
      s.open.gateMode = v === "stage" ? "stage" : "timing";
      render();
      return;
    case "npe-open": {
      const tab = v === "tiers" || v === "ep" ? v : "route";
      s.open.npeExpanded = true;
      s.open.npeMinimized = false;
      s.open.npeTab = tab;
      if (s.open.feeLens === "compare") s.open.feeLens = "offices";
      if (s.open.settingsLayout === "full") s.open.settingsLayout = "sidebar";
      if (tab === "tiers") {
        s.open.compare = true;
        runCompare();
      }
      render();
      if (liveTotalEl) liveTotalEl.textContent = "Quick Compare opened.";
      if (tab === "tiers") {
        const needed = neededCurrencies(ctx).filter((c) => !s.manualRates[c]);
        if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
      }
      return;
    }
    case "npe-tab": {
      const tab = v === "tiers" || v === "ep" ? v : "route";
      s.open.npeTab = tab;
      if (tab === "tiers") {
        s.open.compare = true;
        runCompare();
      } else if (s.open.feeLens !== "compare") {
        s.open.compare = false;
      }
      render();
      if (tab === "tiers") {
        const needed = neededCurrencies(ctx).filter((c) => !s.manualRates[c]);
        if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
      }
      return;
    }
    case "npe-minimize":
      s.open.npeExpanded = false;
      s.open.npeMinimized = true;
      if (s.open.feeLens !== "compare") s.open.compare = false;
      render();
      mainEl.querySelector<HTMLElement>('[data-act="npe-open"]')?.focus();
      return;
    case "fee-lens": {
      const lens = v === "years" || v === "compare" || v === "notes" ? v : "offices";
      s.open.feeLens = lens;
      if (lens === "notes") ensureTipsSession(ctx).notesOpened = true;
      if (lens === "compare") {
        s.open.compare = true;
        runCompare();
      } else if (!(s.open.npeTab === "tiers" && s.open.npeExpanded === true)) {
        s.open.compare = false;
      }
      render();
      if (lens === "compare") {
        const needed = neededCurrencies(ctx).filter((c) => !s.manualRates[c]);
        if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
      }
      return;
    }
    case "hero-drawer":
      ctx.activeHeroDrawer = ctx.activeHeroDrawer === v ? undefined : v;
      render({ skipSave: true });
      return;
    case "focus-entity":
      if (s.open.settingsLayout === "off") s.open.settingsLayout = "sidebar";
      s.open.entity = true;
      render();
      (sidebarEl.querySelector('[data-act="claims"]') as HTMLElement | null)?.focus();
      return;
    case "more-toggle": {
      ev.stopPropagation();
      if (moreMenuEl && moreBtnEl) {
        const willOpen = moreMenuEl.hidden;
        closePopovers();
        moreMenuEl.hidden = !willOpen;
        moreBtnEl.setAttribute("aria-expanded", String(willOpen));
        if (willOpen) {
          positionMoreMenu();
          moreMenuEl.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        }
      }
      return;
    }
    case "more-import": {
      closeMoreMenu();
      const picker = document.getElementById("pf-global-import-file") as HTMLInputElement | null;
      if (picker) {
        picker.value = "";
        picker.click();
      }
      return;
    }
    case "more-export-toggle": {
      setMoreExportExpanded();
      return;
    }
    case "more-export":
      closeMoreMenu();
      moreBtnEl?.focus();
      if (v) exportFile(v, "toast");
      return;
    case "more-share-link":
      closeMoreMenu();
      moreBtnEl?.focus();
      copyShareUrlAction("toast");
      return;
    case "scroll-top": {
      const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reduced ? "auto" : "smooth";
      if (fullscreen.isActive()) root.scrollTo({ top: 0, behavior });
      else window.scrollTo({ top: 0, behavior });
      return;
    }
    case "fee-filter-gate": {
      dismissTip(ctx, "spend-gates");
      const nextGate = ctx.activeFeeFilter?.gate === v ? undefined : v;
      const label = el.dataset.label || v;
      ctx.activeFeeFilter = nextGate ? { gate: nextGate, label } : undefined;
      if (nextGate && ctx.plan) {
        s.open.feeLens = "offices";
        let openedAny = false;
        for (const t of ctx.plan.officeTotals) {
          const hasMatch = ctx.plan.lines.some((l) => l.office === t.office && l.included && lineMatchesFeeFilter(l, ctx));
          if (hasMatch) {
            s.open[`office:${t.office}`] = true;
            openedAny = true;
          }
        }
        if (openedAny) ensureTipsSession(ctx).officeEverExpanded = true;
      }
      render({ skipSave: true });
      return;
    }
    case "fee-filter-kind": {
      const kind = v === "attorney" || v === "translation" ? v : "official";
      const nextKind = ctx.activeFeeFilter?.kind === kind ? undefined : kind;
      const labels = { official: "Official fees", attorney: "Est. Attorney", translation: "Est. Translation" };
      ctx.activeFeeFilter = nextKind ? { kind: nextKind, label: labels[nextKind] } : undefined;
      if (nextKind && ctx.plan) {
        s.open.feeLens = "offices";
        let openedAny = false;
        for (const t of ctx.plan.officeTotals) {
          const hasMatch = ctx.plan.lines.some((l) => l.office === t.office && l.included && lineMatchesFeeFilter(l, ctx));
          if (hasMatch) {
            s.open[`office:${t.office}`] = true;
            openedAny = true;
          }
        }
        if (openedAny) ensureTipsSession(ctx).officeEverExpanded = true;
      }
      render({ skipSave: true });
      return;
    }
    case "fee-filter-clear":
      ctx.activeFeeFilter = undefined;
      render({ skipSave: true });
      return;
    // Jurisdictions
    case "base":
      return update((s) => {
        const nextBase = input.type === "checkbox" ? (input.checked ? "pct" : "direct") : (v as State["base"]);
        s.base = nextBase;
        if (nextBase === "pct") {
          s.open.npeMinimized = false;
          if (liveTotalEl) liveTotalEl.textContent = "PCT route enabled.";
        } else {
          s.offices = s.offices.filter((o) => !o.startsWith("WO."));
        }
        syncLinkedDates(s);
      });
    case "ro":
      return update((s) => {
        s.ro = v;
        const isas = ctx.cat.isas[v.slice(3)] ?? [];
        if (!isas.some((x) => x.code === s.isa)) s.isa = isas[0]?.code ?? "";
      });
    case "isa":
      return update((s) => {
        s.isa = input.value;
      });
    case "preset": {
      const presets = ctx.cat.presets?.officePresets ?? PRESETS;
      const found = presets.find((p) => p.name === v);
      if (!found) return;
      captureUndoSnapshot();
      update((s) => setOffices(s, found.offices));
      showToast(`Replaced offices with "${found.name}" (${found.offices.join(", ")}).`, true);
      return;
    }
    case "preset-menu": {
      const val = (el as HTMLSelectElement).value;
      if (!val) return;
      const presets = ctx.cat.presets?.officePresets ?? PRESETS;
      captureUndoSnapshot();
      return update((s) => {
        if (val === "clear") setOffices(s, []);
        else {
          const [mode, name] = val.split(/:(.*)/s);
          const p = presets.find((x) => x.name === name)!;
          setOffices(s, mode === "add" ? [...s.offices, ...p.offices] : p.offices);
        }
      });
    }
    case "combo-office":
      update((s) => {
        if (s.offices.includes(v)) setOffices(s, s.offices.filter((o) => o !== v));
        else addOffice(s, v);
      });
      (document.getElementById("pf-jur-combo") as HTMLInputElement | null)?.focus({ preventScroll: true });
      return;
    case "add-office": {
      const o = (el as HTMLSelectElement).value;
      return update((s) => addOffice(s, o));
    }
    case "clear-offices": {
      if (!ctx.s.offices.length) return;
      captureUndoSnapshot();
      update((s) => setOffices(s, []));
      showToast("Cleared all selected offices.", true);
      return;
    }
    case "remove-office": {
      // N15: Ignore the second click of a double-click at the same pointer coordinate so removing one chip never shifts & deletes a neighbor, while allowing sequential clicks on different offices.
      const nowMs = Date.now();
      const me = ev as { detail?: number; clientX?: number; clientY?: number } | undefined;
      const cx = typeof me?.clientX === "number" ? me.clientX : 0;
      const cy = typeof me?.clientY === "number" ? me.clientY : 0;
      const sameSpot =
        (cx !== 0 || cy !== 0) &&
        lastChipRemoveX >= 0 &&
        Math.hypot(cx - lastChipRemoveX, cy - lastChipRemoveY) < 6 &&
        nowMs - lastChipRemoveAt < 320;
      if ((typeof me?.detail === "number" && me.detail > 1) || sameSpot) {
        return;
      }
      lastChipRemoveAt = nowMs;
      lastChipRemoveX = cx !== 0 || cy !== 0 ? cx : -1;
      lastChipRemoveY = cx !== 0 || cy !== 0 ? cy : -1;
      return update((s) => setOffices(s, s.offices.filter((o) => o !== v)));
    }
    case "toggle-mute":
      return update((s) => {
        s.muted = toggle(s.muted, v);
        reconcileEPStatesWithOffices(s);
      });
    case "toggle-route":
      dismissTip(ctx, "route-toggle");
      return update((s) => {
        s.officeRoutes[v] = routeFor(s, v) === "pctNationalPhase" ? "direct" : "pctNationalPhase";
        s.open.pctRouteTipDismissed = true;
      });
    // Phases & years
    case "stages-quick":
      return update((s) => {
        s.stages =
          v === "all" ? STAGES.map((x) => x.key) : v === "pre" ? STAGES.filter((x) => x.phase === "preGrant").map((x) => x.key) : v === "post" ? STAGES.filter((x) => x.phase === "postGrant").map((x) => x.key) : ["firstFiling"];
      });
    case "stage":
      return update((s) => {
        s.stages = STAGES.map((x) => x.key).filter((key) => (key === v ? input.checked : s.stages.includes(key))) as Stage[];
      });
    case "year-bucket": {
      const [a1, b1] = v.split("-").map(Number);
      const range = Array.from({ length: b1 - a1 + 1 }, (_, i) => a1 + i);
      return update((s) => {
        const all = range.every((y) => s.years.includes(y));
        s.years = all ? s.years.filter((y) => !range.includes(y)) : [...new Set([...s.years, ...range])];
      });
    }
    case "year":
      return update((s) => {
        s.years = toggle(s.years, Number(v));
      });
    case "years-all":
      return update((s) => {
        s.years = Array.from({ length: 20 }, (_, i) => i + 1);
      });
    case "years-none": {
      if (!ctx.s.years.length) return;
      captureUndoSnapshot();
      update((s) => {
        s.years = [];
      });
      showToast("Cleared all fee years.", true);
      return;
    }
    case "include-all":
      return update((s) => {
        s.muted = [];
        reconcileEPStatesWithOffices(s);
      });
    case "recheck-all":
      return update((s) => {
        s.excluded = [];
      });
    // Dates
    case "date-on":
      return update((s) => {
        const field = (s as unknown as Record<string, { on: boolean; value: string }>)[k];
        field.on = input.checked;
        // N10: Ticking Earliest Publication Date defaults to priority + 18m (or filing + 18m), not today + 18m.
        if (k === "publication" && field.on) {
          const basePubAnchor = priorityDate(s) ?? filingDate(s) ?? ctx.asOf;
          field.value = addMonths(basePubAnchor, 18);
        }
        const specKey = k === "directFiling" ? "filing" : k === "pctFiling" || k === "priority" || k === "grant" || k === "disclosure" ? k : undefined;
        if (specKey) setFixedDateSpec(s, specKey, field.on, field.value);
      });
    case "date-val": {
      const field = (s as unknown as Record<string, { on: boolean; value: string }>)[k];
      const rawVal = input.value.trim();
      const bad = Boolean(input.validity?.badInput) || (rawVal.length > 0 && !isPlausibleDate(rawVal));
      if (bad) {
        cancelDeferredRender();
        if (field?.value && isPlausibleDate(field.value)) input.value = field.value;
        flash(input.closest(".pf-daterow") ?? input, "Enter a valid date with a year between 1900 and 2199.");
        return;
      }
      if (!rawVal || rawVal === field?.value) return;
      return update((s) => {
        const f = (s as unknown as Record<string, { on: boolean; value: string }>)[k];
        f.value = rawVal;
        s.open.datesCustomized = true;
        const specKey = k === "directFiling" ? "filing" : k === "pctFiling" || k === "priority" || k === "grant" || k === "disclosure" ? k : undefined;
        if (specKey) setFixedDateSpec(s, specKey, f.on, f.value);
      }, { deferRender: true });
    }
    case "sync-priority":
      return update((s) => {
        s.syncPriority = input.checked;
        syncLinkedDates(s);
      });
    case "provisional-start":
      return update((s) => {
        s.syncPriority = false;
        const f = directFilingDate(s) ?? filingDate(s) ?? ctx.asOf;
        const prevPrio = s.priority.on && isDate(s.priority.value) && s.priority.value < f ? s.priority.value : addMonths(f, -12);
        s.priority = { on: true, value: prevPrio };
        s.open.datesCustomized = true;
        setFixedDateSpec(s, "priority", true, prevPrio);
        syncLinkedDates(s);
      });
    case "grant-default":
      return update((s) => {
        const f = filingDate(s) ?? ctx.asOf;
        const val = addMonths(f, 36);
        s.grant = { on: true, value: val };
        const anchor = pctActive(s) && s.base === "pct" ? "pctFiling" : "filing";
        s.dateSpecs = {
          ...(s.dateSpecs ?? {}),
          grant: {
            enabled: true,
            mode: "Linked",
            fixedDay: val,
            anchor,
            offsetValue: 3,
            offsetUnit: "yr",
          },
        };
      });
    case "date-cascade": {
      const key = (document.getElementById("pf-dc-key") as HTMLSelectElement).value as ProjectDateKey;
      const expr = (document.getElementById("pf-dc-expr") as HTMLInputElement).value.trim();
      const draft = JSON.parse(JSON.stringify(ctx.s)) as State;
      const res = applyRelativeDateCascade(draft, { [key]: expr }, ctx.asOf);
      if (res.error) return flash("pf-dc-expr", res.error);
      return update((st) => {
        applyRelativeDateCascade(st, { [key]: expr }, ctx.asOf);
        st.open.datesCustomized = true;
      });
    }
    case "disclosure-kind":
      return update((s) => {
        s.disclosure.kind = v as "existing" | "planned";
      });
    case "office-date-on":
      return update((s) => {
        const map = k === "filing" ? s.officeFiling : s.officePriority;
        // N10: Per-office Claimed Priority Date must default to the effective global priority date (not stale 1-year-early field).
        if (input.checked) {
          map[v] =
            (k === "filing"
              ? directFilingDate(s) ?? filingDate(s)
              : priorityDate(s) ?? filingDate(s)) ?? ctx.asOf;
        } else delete map[v];
      });
    case "office-date": {
      const prev = (k === "filing" ? s.officeFiling : s.officePriority)[v];
      const rawVal = input.value.trim();
      const bad = Boolean(input.validity?.badInput) || (rawVal.length > 0 && !isPlausibleDate(rawVal));
      if (bad) {
        cancelDeferredRender();
        if (prev && isPlausibleDate(prev)) input.value = prev;
        flash(input.closest(".pf-officedates") ?? input, "Enter a valid date with a year between 1900 and 2199.");
        return;
      }
      if (!rawVal || rawVal === prev) return;
      return update((s) => {
        (k === "filing" ? s.officeFiling : s.officePriority)[v] = rawVal;
      }, { deferRender: true });
    }
    case "clear-office-filing":
      return update((s) => {
        delete s.officeFiling[v];
      });
    case "office-exam-on": {
      captureUndoSnapshot();
      const code = v.trim().toUpperCase();
      const officialLines = officialExamLinesForOffice(s, v);
      const fil =
        s.officeFiling[v] ??
        (routeFor(s, v) === "pctNationalPhase" ? pctFilingDate(s) : directFilingDate(s)) ??
        filingDate(s);
      update((st) => {
        st.officeExamRequest = { ...(st.officeExamRequest ?? {}) };
        st.autoPaidExamLines = { ...(st.autoPaidExamLines ?? {}) };
        if (input.checked) {
          st.officeExamRequest[v] = fil && isDate(fil) ? fil : ctx.asOf;
          const prevPaid = new Set(st.paidLines ?? []);
          const newlyAuto = officialLines.map((l) => l.id).filter((id) => !prevPaid.has(id));
          st.paidLines = [...prevPaid, ...newlyAuto];
          st.autoPaidExamLines[code] = newlyAuto;
        } else {
          delete st.officeExamRequest[v];
          const autoSet = new Set(st.autoPaidExamLines[code] ?? []);
          if (autoSet.size > 0) {
            st.paidLines = (st.paidLines ?? []).filter((id) => !autoSet.has(id));
          }
          delete st.autoPaidExamLines[code];
        }
      });
      showToast(
        input.checked
          ? `Recorded ${code} exam request${officialLines.length > 0 ? " and marked official exam fee paid" : ""}.`
          : `Cleared ${code} exam request.`,
        true,
      );
      return;
    }
    case "office-exam-date": {
      const prev = ctx.s.officeExamRequest?.[v];
      const rawVal = input.value.trim();
      const bad = Boolean(input.validity?.badInput) || (rawVal.length > 0 && !isPlausibleDate(rawVal));
      if (bad) {
        cancelDeferredRender();
        if (prev && isPlausibleDate(prev)) input.value = prev;
        flash(input.closest(".pf-officedates") ?? input, "Enter a valid date with a year between 1900 and 2199.");
        return;
      }
      if (!rawVal || rawVal === prev) return;
      return update((s) => {
        s.officeExamRequest = { ...(s.officeExamRequest ?? {}), [v]: rawVal };
      }, { deferRender: true });
    }
    case "exam-at-filing": {
      const fil =
        s.officeFiling[v] ??
        (routeFor(s, v) === "pctNationalPhase" ? pctFilingDate(s) : directFilingDate(s)) ??
        filingDate(s);
      if (!fil || !isDate(fil)) {
        flash(el.closest(".pf-officedates") ?? el, "Enter a filing date first before recording exam requested at filing.");
        return;
      }
      captureUndoSnapshot();
      const code = v.trim().toUpperCase();
      const officialLines = officialExamLinesForOffice(s, v);
      update((st) => {
        st.officeExamRequest = { ...(st.officeExamRequest ?? {}), [v]: fil };
        st.autoPaidExamLines = { ...(st.autoPaidExamLines ?? {}) };
        const prevPaid = new Set(st.paidLines ?? []);
        const newlyAuto = officialLines.map((l) => l.id).filter((id) => !prevPaid.has(id));
        st.paidLines = [...prevPaid, ...newlyAuto];
        st.autoPaidExamLines[code] = newlyAuto;
      });
      showToast(`Recorded ${code} exam requested at filing (${prettyDate(fil)}).`, true);
      return;
    }
    case "office-exam-paid": {
      captureUndoSnapshot();
      const code = v.trim().toUpperCase();
      const officialLines = officialExamLinesForOffice(s, v);
      const ids = officialLines.map((l) => l.id);
      const idSet = new Set(ids);
      update((st) => {
        if (input.checked) {
          st.paidLines = [...new Set([...(st.paidLines ?? []), ...ids])];
        } else {
          st.paidLines = (st.paidLines ?? []).filter((id) => !idSet.has(id));
          if (st.autoPaidExamLines?.[code]) {
            const nextAuto = { ...(st.autoPaidExamLines ?? {}) };
            delete nextAuto[code];
            st.autoPaidExamLines = nextAuto;
          }
        }
      }, { compute: false });
      return;
    }
    case "search-requested":
      return update((s) => {
        s.searchRequested = input.checked;
      });
    case "holidays":
      return update((s) => {
        s.adjustHolidays = input.checked;
      });
    case "ep-mode":
      return update((s) => {
        s.epMode = v as EPMode;
      });
    case "ep-state":
      return update((s) => {
        toggleEPState(s, v);
      });
    case "ep-all":
      return update((s) => {
        s.open.epAll = true;
        s.open.epStates = true;
      }, { compute: false });
    // Entity & documents
    case "entity":
      return update((s) => {
        s.entity = v as State["entity"];
      });
    case "entity-override":
      return update((s) => {
        if (input.value) s.entityOverrides[v] = input.value;
        else delete s.entityOverrides[v];
      });
    case "claims": {
      const raw = input.value.trim();
      const parsed = raw === "" ? 0 : Number(raw);
      const notices = { ...(ctx.inputNotices ?? {}) };
      delete notices.claims;
      delete notices.independent;
      if (Number.isFinite(parsed) && parsed > 10_000) {
        notices.claims = "Claims capped at the maximum of 10,000.";
      }
      const nextClaims = Math.max(0, Math.min(10_000, Math.floor(Number.isFinite(parsed) ? parsed : 0)));
      if (s.independent > nextClaims) {
        notices.independent = `Independent claims adjusted from ${s.independent} to ${nextClaims} to match total claims.`;
      }
      ctx.inputNotices = notices;
      return update((s) => {
        s.claims = nextClaims;
        s.independent = Math.min(s.independent, s.claims);
      }, { deferRender: true });
    }
    case "independent": {
      const raw = input.value.trim();
      const parsed = raw === "" ? 0 : Number(raw);
      const notices = { ...(ctx.inputNotices ?? {}) };
      delete notices.independent;
      if (Number.isFinite(parsed) && parsed > s.claims) {
        notices.independent = `Independent claims capped at total claims (${s.claims}).`;
      }
      ctx.inputNotices = notices;
      return update((s) => {
        s.independent = Math.max(0, Math.min(s.claims, Math.floor(Number.isFinite(parsed) ? parsed : 0)));
      }, { deferRender: true });
    }
    case "mdc": {
      const raw = input.value.trim();
      const parsed = raw === "" ? 0 : Number(raw);
      const notices = { ...(ctx.inputNotices ?? {}) };
      delete notices.mdc;
      if (Number.isFinite(parsed) && parsed > 10_000) {
        notices.mdc = "Multiple dependent claims capped at the maximum of 10,000.";
      }
      const nextMdc = Math.max(0, Math.min(10_000, Math.floor(Number.isFinite(parsed) ? parsed : 0)));
      ctx.inputNotices = notices;
      return update((s) => {
        s.mdc = nextMdc;
      }, { deferRender: true });
    }
    case "pages":
    case "sheets":
      return update((s) => {
        s[a as "pages" | "sheets"] = input.value.trim();
      }, { deferRender: true });
    // Attorney & translation
    case "attorney":
      return update((s) => {
        s.attorney = input.checked;
      });
    case "translation":
      return update((s) => {
        s.translation = input.checked;
      });
    case "words":
      return update((s) => {
        s.words = input.value.trim();
      }, { deferRender: true });
    case "claims-words":
      return update((s) => {
        s.claimsWords = input.value.trim();
      }, { deferRender: true });
    case "qa-attorney":
      return applyQuickAttorney();
    case "qt-translation":
      return applyQuickTranslation();
    case "reset-overrides": {
      captureUndoSnapshot();
      update((s) => {
        s.attorneyOverrides = {};
        s.translationOverrides = {};
      });
      showToast("Reset custom attorney and translation overrides.", true);
      return;
    }
    case "edit-estimate":
      return openEstimateEditor(v);
    case "est-reset": {
      const office = (document.getElementById("pf-est-form") as HTMLFormElement).dataset.office!;
      dialog.close();
      return update((s) => {
        delete s.attorneyOverrides[office];
        delete s.translationOverrides[office];
      });
    }
    case "csv-import":
      return openImporter((el.dataset.v || undefined) as CSVKind | undefined);
    case "csv-export":
      return exportKind(el.dataset.v as CSVKind);
    case "rules-open":
      return openRulesEditor(el.dataset.v || undefined);
    case "dialog-close":
      return dialog.close();
    // Currency
    case "target":
      return update((s) => {
        // Typed rates are "1 X = r <target>"; they don't carry over to another target.
        if (s.target !== input.value) s.manualRates = {};
        s.target = input.value;
      });
    case "fx-lookup": {
      // Keep typed rates intact until each live rate actually succeeds AND was not edited mid-request (H6, UX-06).
      const initiatingPlanId = s.planId;
      const initiatingTarget = s.target;
      const preRequestManualRates = { ...s.manualRates };
      const prevManualKeys = Object.keys(preRequestManualRates);
      ctx.fx.errors = {};
      ctx.fx.updated = undefined;
      return void (async () => {
        if (fxInflight) await fxInflight; // let an automatic lookup finish, then fetch again
        return await lookUpFX(true);
      })().then((succeeded) => {
        if (ctx.s.target !== initiatingTarget || ctx.s.planId !== initiatingPlanId) return;
        let replaced = 0;
        let keptModified = 0;
        for (const c of prevManualKeys) {
          if (ctx.s.manualRates[c] !== preRequestManualRates[c]) {
            if (ctx.s.manualRates[c] !== undefined) keptModified++;
            continue;
          }
          if (succeeded.has(c) && ctx.fx.fetched[c] && ctx.fx.fetched[c].quote === ctx.s.target) {
            delete ctx.s.manualRates[c];
            replaced++;
          }
        }
        const keptTyped = Object.keys(ctx.s.manualRates).length;
        const got = succeeded.size;
        const failed = Object.keys(ctx.fx.errors).length;
        const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        ctx.fx.updated =
          failed && !got
            ? `Lookup failed at ${time}${keptTyped ? `; your ${keptTyped} typed rate${keptTyped === 1 ? "" : "s"} ${keptTyped === 1 ? "was" : "were"} kept` : ""}.`
            : `Live rates updated at ${time}${replaced ? `; ${replaced} typed rate${replaced === 1 ? "" : "s"} replaced` : ""}${keptModified ? `; ${keptModified} edited rate${keptModified === 1 ? "" : "s"} kept` : ""}${keptTyped && failed ? `; ${keptTyped} typed rate${keptTyped === 1 ? "" : "s"} kept` : ""}${failed ? `; ${failed} not found` : ""}.`;
        recompute();
      });
    }
    case "fx-live":
      return update((s) => {
        delete s.manualRates[v];
      });
    case "focus-fx":
      if (s.open.settingsLayout === "off") s.open.settingsLayout = "sidebar";
      s.open.fx = true;
      render();
      (sidebarEl.querySelector('[data-act="manual-rate"]') as HTMLInputElement | null)?.focus();
      return;
    case "manual-rate": {
      const text = input.value.trim();
      const parsed = text ? parseRate(text) : null;
      if (text && !parsed) {
        input.setCustomValidity("Enter a positive rate with up to 9 decimal places (e.g. 1.385 or 1,52).");
        input.reportValidity();
        return;
      }
      input.setCustomValidity("");
      return update((s) => {
        // Typing the live rate back (or clearing the box) returns to the live rate.
        if (parsed && parsed !== ctx.fx.fetched[v]?.rate) s.manualRates[v] = parsed;
        else delete s.manualRates[v];
      }, { deferRender: true });
    }
    case "storage-load-latest": {
      ctx.storageConflict = false;
      ctx.whatIf = undefined;
      ctx.activeFeeFilter = undefined;
      ctx.s = loadState();
      clearTransientPlanBanners(true);
      try {
        lastSavedStateJSON = localStorage.getItem(STORAGE_KEY) ?? undefined;
      } catch {
        /* ignore */
      }
      ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
      syncISAForRO(ctx.s);
      ctx.s.offices = ctx.s.offices.filter((o) => ctx.cat.feeOffices.includes(o));
      reconcileEPStatesWithOffices(ctx.s);
      recompute();
      return;
    }
    case "storage-keep-local": {
      ctx.storageConflict = false;
      lastSavedStateJSON = undefined;
      persistState(ctx.s);
      render();
      return;
    }
    case "storage-retry-save": {
      if (persistState(ctx.s)) {
        showToast("Saved plan to browser storage.", false);
      }
      render({ skipSave: true });
      return;
    }
    case "storage-dismiss-sanitized": {
      ctx.storageSanitizedNotice = undefined;
      render({ skipSave: true });
      return;
    }
    case "session-reload": {
      location.reload();
      return;
    }
    case "storage-download-backup": {
      if (ctx.storageRecoveryRaw) {
        download(`patent-planner-corrupt-backup-${ctx.asOf}.json`, "application/json", ctx.storageRecoveryRaw);
      }
      return;
    }
    case "storage-dismiss-recovery": {
      ctx.storageRecoveryRaw = undefined;
      try {
        localStorage.removeItem(RECOVERY_STORAGE_KEY);
      } catch {
        /* ignore */
      }
      render();
      return;
    }
    case "dismiss-share-error": {
      ctx.shareError = undefined;
      render();
      return;
    }
    // Results
    case "line":
      return update((s) => {
        s.excluded = input.checked ? s.excluded.filter((x) => x !== v) : [...s.excluded, v];
      });
    case "toggle-paid":
      dismissTip(ctx, "line-actions");
      return update((s) => {
        const cur = s.paidLines ?? [];
        s.paidLines = input.checked ? [...new Set([...cur, v])] : cur.filter((x) => x !== v);
      }, { compute: false });
    case "mark-past-paid":
      return update((s) => {
        const pastIds = (ctx.plan?.lines ?? [])
          .filter((l) => l.included && l.dueDate && l.dueDate < ctx.asOf)
          .map((l) => l.id);
        s.paidLines = [...new Set([...(s.paidLines ?? []), ...pastIds])];
      }, { compute: false });
    case "clear-paid":
      return update((s) => {
        s.paidLines = [];
      }, { compute: false });
    case "enable-attorney":
      return update((s) => {
        s.attorney = true;
        s.open.attorney = true;
      });
    case "enable-grant":
      return update((s) => {
        const f = filingDate(s) ?? ctx.asOf;
        const val = s.grant.value && isDate(s.grant.value) ? s.grant.value : addMonths(f, 36);
        s.grant = { on: true, value: val };
        s.open.dateGrantExpanded = true;
        const anchor = pctActive(s) && s.base === "pct" ? "pctFiling" : "filing";
        s.dateSpecs = {
          ...(s.dateSpecs ?? {}),
          grant: {
            enabled: true,
            mode: "Linked",
            fixedDay: val,
            anchor,
            offsetValue: 3,
            offsetUnit: "yr",
          },
        };
      });
    case "enable-disclosure":
      return update((s) => {
        s.disclosure.on = true;
        if (!s.disclosure.value) s.disclosure.value = ctx.asOf;
        setFixedDateSpec(s, "disclosure", true, s.disclosure.value);
      });
    case "hero-toggle-route": {
      captureUndoSnapshot();
      const nextRoute = pctActive(ctx.s) ? "direct" : "pct";
      update((s) => {
        s.base = nextRoute;
        if (nextRoute === "pct") s.open.npeMinimized = false;
        syncLinkedDates(s);
      });
      showToast(`Switched filing route to ${nextRoute === "pct" ? "PCT National Phase" : "Direct Filing"}.`, true);
      return;
    }
    case "hero-entity": {
      const nextEntity = input.value as State["entity"];
      if (nextEntity !== "standard" && nextEntity !== "small" && nextEntity !== "micro") return;
      captureUndoSnapshot();
      update((s) => {
        s.entity = nextEntity;
      });
      showToast(`Entity tier set to ${formatEntityDisplay(nextEntity)}.`, true);
      return;
    }
    case "hero-horizon": {
      const maxYr = Number.parseInt(input.value, 10);
      if (!Number.isInteger(maxYr) || maxYr < 1 || maxYr > 20) return;
      captureUndoSnapshot();
      update((s) => {
        s.years = Array.from({ length: maxYr }, (_, i) => i + 1);
        if (!s.stages.includes("maintenance")) s.stages = [...s.stages, "maintenance"];
      });
      showToast(`Renewal horizon set to Years 1-${maxYr}.`, true);
      return;
    }
    case "preview-trim-claims": {
      if (!engine || !ctx.plan) return;
      const clone: State = structuredClone(ctx.s);
      clone.claims = 15;
      if (clone.independent > 15) clone.independent = 15;
      try {
        const params = planParams(clone, ctx.asOf, ctx.rates, ctx.cat.epMembership);
        const nextReport = planFees(params as unknown as UnifiedFeePlanParams, engine);
        const curMinor = ctx.plan.grandTotalConvertedMinor;
        const nextMinor = nextReport.grandTotalConvertedMinor;
        let deltaText = "";
        let isCostUp = false;
        if (curMinor !== undefined && nextMinor !== undefined) {
          isCostUp = nextMinor > curMinor;
          deltaText =
            nextMinor < curMinor
              ? `Saves ${formatMinor(curMinor - nextMinor, ctx.plan.targetCurrency, ctx.plan.targetMinorUnitsPerMajor)}`
              : nextMinor > curMinor
                ? `+${formatMinor(nextMinor - curMinor, ctx.plan.targetCurrency, ctx.plan.targetMinorUnitsPerMajor)}`
                : "No cost change";
        } else {
          // Compute exact native-currency savings even when FX rates are unavailable.
          const byCur = new Map<string, { diff: number; mupm: number }>();
          for (const l of ctx.plan.lines) {
            if (!l.included) continue;
            const prev = byCur.get(l.currency);
            if (prev) prev.diff -= l.amountMinor;
            else byCur.set(l.currency, { diff: -l.amountMinor, mupm: l.minorUnitsPerMajor });
          }
          for (const l of nextReport.lines) {
            if (!l.included) continue;
            const prev = byCur.get(l.currency);
            if (prev) prev.diff += l.amountMinor;
            else byCur.set(l.currency, { diff: l.amountMinor, mupm: l.minorUnitsPerMajor });
          }
          const nonZero = [...byCur.entries()].filter(([, d]) => d.diff !== 0);
          if (nonZero.length === 0) {
            deltaText = "No cost change";
          } else if (nonZero.every(([, d]) => d.diff < 0)) {
            deltaText = `Saves ${nonZero.map(([c, d]) => formatMinor(Math.abs(d.diff), c, d.mupm)).join(" + ")}`;
          } else if (nonZero.every(([, d]) => d.diff > 0)) {
            isCostUp = true;
            deltaText = `+${nonZero.map(([c, d]) => formatMinor(d.diff, c, d.mupm)).join(" + ")}`;
          } else {
            deltaText = nonZero
              .map(([c, d]) => `${d.diff > 0 ? "+" : "-"}${formatMinor(Math.abs(d.diff), c, d.mupm)}`)
              .join(", ");
          }
        }
        ctx.guardrailPreview = {
          id: "trim-claims-15",
          title: `Trim claims from ${ctx.s.claims} to 15`,
          detail: "Removes EPO excess claim surcharges above 15 claims without changing offices or route.",
          deltaText,
          isCostUp,
          applyAct: "apply-trim-claims",
        };
        render({ skipSave: true });
      } catch {
        // Ignore preview error if inputs are incomplete.
      }
      return;
    }
    case "apply-trim-claims": {
      captureUndoSnapshot();
      const prev = ctx.s.claims;
      ctx.guardrailPreview = undefined;
      update((s) => {
        s.claims = 15;
        if (s.independent > 15) s.independent = 15;
      });
      showToast(`Trimmed claims from ${prev} to 15.`, true);
      return;
    }
    case "guardrail-dismiss":
      ctx.guardrailPreview = undefined;
      render({ skipSave: true });
      return;
    case "enable-translation":
      return update((s) => {
        s.translation = true;
        s.open.attorney = true;
      });
    case "use-route":
      return update((s) => {
        s.base = v === "pct" ? "pct" : "direct";
        if (s.base === "pct") {
          s.open.npeExpanded = true;
          s.open.npeMinimized = false;
        }
        syncLinkedDates(s);
      });
    case "compare-use": {
      const idx = Number(v);
      const row = ctx.compare?.rows?.[idx];
      if (!row) return;
      return update((s) => {
        if (row.savedBundle) {
          const sb = row.savedBundle;
          s.base = sb.base;
          s.ro = sb.ro;
          s.isa = sb.isa;
          s.entity = sb.entity;
          s.epMode = sb.epMode;
          s.epStates = [...sb.epStates];
          s.officeRoutes = { ...sb.officeRoutes };
          s.attorney = sb.attorney;
          s.translation = sb.translation;
          setOffices(s, sb.offices);
        } else {
          setOffices(s, row.offices.filter((o) => !o.startsWith("WO.")));
        }
        syncLinkedDates(s);
      });
    }
    case "reset-backup": {
      exportPlanBundleAction("toast", { includePrivate: true });
      return;
    }
    case "reset-inputs-only": {
      if (dialog.open) dialog.close();
      captureUndoSnapshot();
      const preservedAnnotations = [...(ctx.s.annotations ?? [])];
      const preservedDeletedIds = [...(ctx.s.deletedIds ?? [])];
      const preservedPlanId = ctx.s.planId;
      const preservedRules = structuredClone(ctx.s.rules);
      const preservedMarkers = structuredClone(ctx.s.notes);
      const preservedBundles = structuredClone(ctx.s.savedComparisons ?? []);
      const preservedLayout = ctx.s.open.settingsLayout;
      const preservedScenariosHidden = ctx.s.open.scenariosHidden;
      ctx.s = defaultState();
      if (preservedLayout) ctx.s.open.settingsLayout = preservedLayout;
      if (preservedScenariosHidden !== undefined) ctx.s.open.scenariosHidden = preservedScenariosHidden;
      ctx.s.open.activeExample = "";
      ctx.s.annotations = preservedAnnotations;
      ctx.s.deletedIds = preservedDeletedIds;
      if (preservedPlanId) ctx.s.planId = preservedPlanId;
      ctx.s.rules = preservedRules;
      ctx.s.notes = preservedMarkers;
      ctx.s.savedComparisons = preservedBundles;
      ctx.compare = { rows: [], stale: false, saved: [...preservedBundles] };
      ctx.whatIf = undefined;
      ctx.shareError = undefined;
      ctx.storageConflict = undefined;
      lastSavedStateJSON = undefined;
      ctx.inputNotices = undefined;
      ctx.editingMarkerId = undefined;
      ctx.restoredBanner = undefined;
      ctx.resetSafeguardOpen = false;
      ctx.activeHeroDrawer = undefined;
      ctx.activeFeeFilter = undefined;
      ctx.timelineScrollLeft = 0;
      ctx.timelinePanOffsetDays = 0;
      ensureTipsSession(ctx).planEditCount = 0;
      const keptParts = [
        preservedAnnotations.length ? `${preservedAnnotations.length} note${preservedAnnotations.length === 1 ? "" : "s"}` : "",
        preservedMarkers.length ? `${preservedMarkers.length} marker${preservedMarkers.length === 1 ? "" : "s"}` : "",
        countEdits(preservedRules) ? `${countEdits(preservedRules)} custom rule${countEdits(preservedRules) === 1 ? "" : "s"}` : "",
        preservedBundles.length ? `${preservedBundles.length} saved bundle${preservedBundles.length === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const keptSummary = keptParts.join(", ") || "saved items";
      ctx.notesBarFeedback = `Reset plan settings while keeping ${keptSummary}.`;
      summaryDlg = defaultSummaryDialogState();
      setUnifiedShareSafe(true);
      recompute();
      showToast(`Reset inputs to defaults (kept ${keptSummary}).`, true);
      return;
    }
    case "reset-confirm": {
      if (dialog.open) dialog.close();
      captureUndoSnapshot();
      if (isMeaningfullyCustomized(ctx.s)) {
        const saved = savePreviousPlanRecovery(ctx.s, "Before full reset");
        if (saved) previousPlanRecovery = saved;
      }
      const preservedLayout = ctx.s.open.settingsLayout;
      const preservedScenariosHidden = ctx.s.open.scenariosHidden;
      ctx.s = resetState();
      if (preservedLayout) ctx.s.open.settingsLayout = preservedLayout;
      if (preservedScenariosHidden !== undefined) ctx.s.open.scenariosHidden = preservedScenariosHidden;
      ctx.compare = { rows: [], stale: false, saved: [] };
      ctx.whatIf = undefined;
      ctx.shareError = undefined;
      ctx.storageConflict = undefined;
      lastSavedStateJSON = undefined;
      ctx.inputNotices = undefined;
      ctx.editingMarkerId = undefined;
      ctx.restoredBanner = undefined;
      ctx.resetSafeguardOpen = false;
      ctx.activeHeroDrawer = undefined;
      ctx.activeFeeFilter = undefined;
      ctx.timelineScrollLeft = 0;
      ctx.timelinePanOffsetDays = 0;
      ensureTipsSession(ctx).planEditCount = 0;
      ctx.notesBarFeedback = "";
      annDlg = defaultAnnotationsDialogState();
      summaryDlg = defaultSummaryDialogState();
      setUnifiedShareSafe(true);
      recompute();
      showToast("Reset plan to defaults.", true);
      return;
    }
    case "expand-all":
    case "collapse-all":
      if (a === "expand-all") ensureTipsSession(ctx).officeEverExpanded = true;
      return update((s) => {
        for (const t of ctx.plan?.officeTotals ?? []) s.open[`office:${t.office}`] = a === "expand-all";
      }, { compute: false });
    case "compare-run":
      s.open.compare = true;
      runCompare();
      render();
      {
        const needed = neededCurrencies(ctx).filter((c) => !s.manualRates[c]);
        if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
      }
      return;
    case "compare-save": {
      const saved = (s.savedComparisons ??= []);
      if (saved.length >= 4) return flash(el.closest(".pf-npe-slot, .pf-lens-card, .pf-panel"), "Up to four saved bundles. Remove one first.");
      const routeTag = s.base === "pct" ? "PCT" : "Direct";
      saved.push({
        name: `Bundle ${"ABCD"[saved.length]} (${routeTag})`,
        offices: nationalOffices(s).filter((o) => !s.muted.includes(o)),
        base: s.base,
        ro: s.ro,
        isa: s.isa,
        entity: s.entity,
        epMode: s.epMode,
        epStates: [...s.epStates],
        officeRoutes: { ...s.officeRoutes },
        attorney: s.attorney,
        translation: s.translation,
      });
      ctx.compare!.saved = [...saved];
      runCompare();
      return render();
    }
    case "compare-remove": {
      const saved = (s.savedComparisons ??= []);
      saved.splice(Number(v) - 3, 1);
      saved.forEach((b, i) => {
        const tag = b.base === "pct" ? "PCT" : "Direct";
        b.name = `Bundle ${"ABCD"[i]} (${tag})`;
      });
      ctx.compare!.saved = [...saved];
      runCompare();
      return render();
    }
    case "compare-csv": {
      const rows = ctx.compare?.rows ?? [];
      const t = ctx.plan?.targetCurrency ?? s.target;
      const engineRows = rows.map(
        (r) =>
          r.engineRow ?? {
            id: r.id,
            name: r.name,
            offices: r.offices,
            translationRequiredCount: r.translationRequiredCount,
            targetCurrency: r.targetCurrency,
            targetMinorUnitsPerMajor: r.targetMinorUnitsPerMajor,
            officialMinor: r.official,
            attorneyMinor: r.attorney,
            translationMinor: r.translation,
            grandTotalMinor: r.total,
            missingFXCurrencies: r.missingFX,
            isCustom: Boolean(r.removable),
          },
      );
      return download(
        `patent-fee-scenarios-${ctx.asOf}.csv`,
        "text/csv",
        formatScenarioComparisonCSV(engineRows, {
          targetCurrency: t,
          showAttorney: s.attorney,
          showTranslation: s.translation,
        }),
      );
    }
    case "compare-md": {
      const rows = ctx.compare?.rows ?? [];
      const t = ctx.plan?.targetCurrency ?? s.target;
      const engineRows = rows.map(
        (r) =>
          r.engineRow ?? {
            id: r.id,
            name: r.name,
            offices: r.offices,
            translationRequiredCount: r.translationRequiredCount,
            targetCurrency: r.targetCurrency,
            targetMinorUnitsPerMajor: r.targetMinorUnitsPerMajor,
            officialMinor: r.official,
            attorneyMinor: r.attorney,
            translationMinor: r.translation,
            grandTotalMinor: r.total,
            missingFXCurrencies: r.missingFX,
            isCustom: Boolean(r.removable),
          },
      );
      return download(
        `patent-fee-scenarios-${ctx.asOf}.md`,
        "text/markdown",
        formatScenarioComparisonMarkdown(engineRows, {
          title: "NPE Scenario Comparison",
          targetCurrency: t,
          showAttorney: s.attorney,
          showTranslation: s.translation,
        }),
      );
    }
    // Deadlines
    case "dl-type":
      return update((s) => {
        s.dlTypes = toggle(s.dlTypes, v);
      }, { compute: false });
    case "dl-types-all":
      return update((s) => {
        s.dlTypes = DEADLINE_TYPES.map((t) => t.id);
      }, { compute: false });
    case "dl-types-key":
      return update((s) => {
        s.dlTypes = [...KEY_DEADLINE_TYPES];
      }, { compute: false });
    case "dl-office":
      return update((s) => {
        s.dlHiddenOffices = toggle(s.dlHiddenOffices, v);
      }, { compute: false });
    case "dl-offices-all":
      return update((s) => {
        s.dlHiddenOffices = [];
      }, { compute: false });
    case "dl-offices-none":
      return update((s) => {
        s.dlHiddenOffices = [...new Set([...(ctx.dl?.milestones ?? []).map((m) => m.office), ...activeOffices(s)])];
      }, { compute: false });
    case "dl-show-all":
      return update((s) => {
        s.dlTypes = DEADLINE_TYPES.map((t) => t.id);
        s.dlHiddenOffices = [];
        s.stages = STAGES.map((x) => x.key);
        s.years = Array.from({ length: 20 }, (_, i) => i + 1);
      });
    case "dl-view":
      return update((s) => {
        s.dlView = v as State["dlView"];
      }, { compute: false });
    case "tl-span":
      return update((s) => {
        s.open.tlSpan = v;
        ctx.timelinePanOffsetDays = 0;
      }, { compute: false });
    case "tl-zoom":
      return zoomTimeline(v === "in" ? "in" : "out");
    case "tl-today": {
      ctx.timelinePanOffsetDays = 0;
      render();
      const wrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
      if (wrap && ctx.timelineLayout) {
        const target = Math.max(0, Math.round(ctx.timelineLayout.todayX - wrap.clientWidth * 0.25));
        wrap.scrollLeft = target;
        ctx.timelineScrollLeft = wrap.scrollLeft;
      }
      return;
    }
    case "tl-fit": {
      const { items } = visibleItems(ctx);
      let spanMonths = 240;
      if (items.length >= 2) {
        let minDate = items[0].date;
        let maxDate = items[0].end ?? items[0].date;
        for (const it of items) {
          const sDay = it.windowStart ?? it.date;
          const eDay = it.end ?? it.date;
          if (sDay < minDate) minDate = sDay;
          if (eDay > maxDate) maxDate = eDay;
        }
        const totalDays = Math.max(180, (daysBetweenEngine(minDate, maxDate) ?? 365 * 20) + 120);
        const neededMonths = Math.ceil(totalDays / 30.4375);
        const pick = TIMELINE_SPANS.find(([, m]) => m >= neededMonths);
        spanMonths = pick ? pick[1] : 240;
      }
      ctx.s.open.tlSpan = String(spanMonths);
      ctx.timelinePanOffsetDays = 0;
      ctx.timelineScrollLeft = 0;
      render();
      const wrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
      if (wrap) wrap.scrollLeft = 0;
      return;
    }
    case "tl-pin":
      return update((s) => {
        s.open.tlPinned = v;
      }, { compute: false });
    case "grace-open":
      return update((s) => {
        s.open.grace = true;
      }, { compute: false });
    case "grace-close":
      return update((s) => {
        s.open.grace = false;
      }, { compute: false });
    case "grace-scope":
      return update((s) => {
        s.open.graceAll = v === "all";
      }, { compute: false });
    case "grace-filter":
      return update((s) => {
        s.open.graceFilter = input.value;
      }, { compute: false });
    case "marker-preset":
      (document.getElementById("pf-mk-title") as HTMLInputElement).value = v;
      return;
    case "marker-add": {
      const rawTitle = (document.getElementById("pf-mk-title") as HTMLInputElement).value.trim() || "Marker";
      const safeTitle = truncateUtf8Bytes(rawTitle.slice(0, 120), 256) || "Marker";
      const start = (document.getElementById("pf-mk-date") as HTMLInputElement).value;
      const end = (document.getElementById("pf-mk-end") as HTMLInputElement).value;
      if (!isPlausibleDate(start)) return flash("pf-mk-date", "Choose a valid date (year 1900–2199) for the marker.");
      if (end && !(isPlausibleDate(end) && end > start)) return flash("pf-mk-end", "The end date must be a valid date after the start date, or leave it blank.");
      const color = (document.getElementById("pf-mk-color") as HTMLSelectElement).value;
      const noteText = (document.getElementById("pf-mk-note") as HTMLInputElement).value;
      const editId = ctx.editingMarkerId;
      for (const id of ["pf-mk-title", "pf-mk-end", "pf-mk-note"]) (document.getElementById(id) as HTMLInputElement).value = "";
      ctx.editingMarkerId = undefined;
      return update((s) => {
        if (editId) {
          const existing = s.notes.find((n) => n.id === editId);
          if (existing) {
            existing.title = safeTitle;
            existing.start = start;
            existing.end = isPlausibleDate(end) && end > start ? end : undefined;
            existing.color = color;
            existing.note = noteText.slice(0, 500);
          }
        } else {
          s.notes.push({
            id: `note:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
            title: safeTitle,
            start,
            end: isPlausibleDate(end) && end > start ? end : undefined,
            color,
            note: noteText.slice(0, 500),
          });
        }
        s.open.marker = false;
      }, { compute: false });
    }
    case "marker-edit": {
      ctx.editingMarkerId = v;
      ctx.s.open.marker = true;
      return render();
    }
    case "marker-cancel-edit": {
      ctx.editingMarkerId = undefined;
      ctx.s.open.marker = false;
      return render();
    }
    case "marker-delete": {
      if (ctx.editingMarkerId === v) ctx.editingMarkerId = undefined;
      return update((s) => {
        s.notes = s.notes.filter((n) => n.id !== v);
        if (ctx.whatIf?.markerDrafts[v]) delete ctx.whatIf.markerDrafts[v];
      }, { compute: false });
    }
    case "marker-clear":
      if (!confirm(`Remove all ${s.notes.length} markers?`)) return;
      ctx.editingMarkerId = undefined;
      return update((s) => {
        s.notes = [];
      }, { compute: false });
    case "event-open": {
      ctx.eventFilterOffice = undefined;
      if (ctx.s.mode !== "deadlines") switchTabMode("deadlines", false);
      ctx.s.open.eventLog = true;
      render({ skipSave: true });
      (document.getElementById("pf-ev-key") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    case "event-open-office": {
      ctx.eventFilterOffice = v;
      ctx.eventDraftKey = undefined;
      ctx.eventDraftDate = undefined;
      if (ctx.s.mode !== "deadlines") switchTabMode("deadlines", false);
      ctx.s.open.eventLog = true;
      render({ skipSave: true });
      (document.getElementById("pf-ev-key") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    case "event-close": {
      ctx.s.open.eventLog = false;
      ctx.eventFilterOffice = undefined;
      ctx.eventDraftKey = undefined;
      ctx.eventDraftDate = undefined;
      render({ skipSave: true });
      root.querySelector<HTMLElement>('details[data-section="eventLog"] > summary')?.focus({ preventScroll: true });
      return;
    }
    case "event-select-change": {
      const nextKey = input.value;
      ctx.eventDraftKey = nextKey;
      ctx.eventDraftDate = ctx.s.eventDates?.[nextKey] ?? ctx.asOf;
      ctx.s.open.eventLog = true;
      render({ skipSave: true });
      (document.getElementById("pf-ev-key") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    case "event-quick-date": {
      const nextDate =
        v === "-1m"
          ? addMonths(ctx.asOf, -1)
          : (addDaysEngine(ctx.asOf, Number(v) || 0) ?? ctx.asOf);
      ctx.eventDraftDate = nextDate;
      const dateEl = document.getElementById("pf-ev-date") as HTMLInputElement | null;
      if (dateEl) dateEl.value = nextDate;
      return;
    }
    case "event-save": {
      const keyEl = document.getElementById("pf-ev-key") as HTMLSelectElement | null;
      const dateEl = document.getElementById("pf-ev-date") as HTMLInputElement | null;
      const evKey = keyEl?.value?.trim() || ctx.eventDraftKey || "";
      const evDate = dateEl?.value?.trim() || ctx.eventDraftDate || ctx.asOf;
      if (!evKey) return;
      if (!isPlausibleDate(evDate)) {
        return flash("pf-ev-date", "Choose a valid event date (year 1900–2199).");
      }
      captureUndoSnapshot();
      const label = shortEventLabel(evKey, ctx.cat.eventTypes ?? []);
      ctx.eventFilterOffice = undefined;
      ctx.eventDraftKey = undefined;
      ctx.eventDraftDate = undefined;
      update((st) => {
        st.eventDates = { ...(st.eventDates ?? {}), [evKey]: evDate };
        st.open.eventLog = false;
      });
      showToast(`Logged ${label} (${prettyDate(evDate)}).`, true);
      return;
    }
    case "event-edit": {
      ctx.eventFilterOffice = undefined;
      ctx.eventDraftKey = v;
      ctx.eventDraftDate = ctx.s.eventDates?.[v] ?? ctx.asOf;
      if (ctx.s.mode !== "deadlines") switchTabMode("deadlines", false);
      ctx.s.open.eventLog = true;
      render({ skipSave: true });
      (document.getElementById("pf-ev-date") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    case "event-remove": {
      if (!ctx.s.eventDates?.[v]) return;
      captureUndoSnapshot();
      const label = shortEventLabel(v, ctx.cat.eventTypes ?? []);
      if (ctx.eventDraftKey === v) {
        ctx.eventDraftKey = undefined;
        ctx.eventDraftDate = undefined;
      }
      update((st) => {
        const next = { ...(st.eventDates ?? {}) };
        delete next[v];
        st.eventDates = next;
      });
      showToast(`Removed ${label}.`, true);
      return;
    }
    case "event-clear": {
      if (!Object.keys(ctx.s.eventDates ?? {}).length) return;
      captureUndoSnapshot();
      ctx.eventFilterOffice = undefined;
      ctx.eventDraftKey = undefined;
      ctx.eventDraftDate = undefined;
      update((st) => {
        st.eventDates = {};
        st.open.eventLog = false;
      });
      showToast("Cleared logged prosecution events.", true);
      return;
    }
    case "apply-grant-nudge": {
      if (!isPlausibleDate(v)) return;
      captureUndoSnapshot();
      update((st) => {
        st.grant = { on: true, value: v };
        setFixedDateSpec(st, "grant", true, v);
      });
      showToast(`Updated Est. Grant to ${prettyDate(v)}.`, true);
      return;
    }
    case "map-retry":
      return loadAtlas(getJSON, render, true);
    case "tip-dismiss": {
      const tipId = v as TipId;
      if (ALL_TIP_IDS.includes(tipId)) {
        dismissTip(ctx, tipId);
        if (tipId === "route-toggle") {
          persistState(ctx.s);
        }
        if (tipId === "notes-annotation" && dialog.open && ctx.tips?.notesModalOpen) {
          dialogBody.querySelector<HTMLElement>(".pf-qt-slot-notes")?.remove();
          return;
        }
        render({ skipSave: tipId !== "route-toggle" });
        if (tipId === "route-toggle") {
          sidebarEl.querySelector<HTMLElement>(".pf-route:not(:disabled)")?.focus({ preventScroll: true });
        }
      }
      return;
    }
    case "toggle-open": {
      const nextOpen = !s.open[v];
      if (v === "pctRouteTipDismissed") {
        dismissTip(ctx, "route-toggle");
      } else if ((v === "map:fees" || v === "map:timeline") && nextOpen) {
        ensureTipsSession(ctx).mapEverOpened = true;
      } else if (v.startsWith("formula:")) {
        dismissTip(ctx, "line-actions");
      }
      update((s) => {
        s.open[v] = nextOpen;
      }, { compute: false });
      if (v === "pctRouteTipDismissed") {
        sidebarEl.querySelector<HTMLElement>(".pf-route:not(:disabled)")?.focus({ preventScroll: true });
      }
      return;
    }
    case "sum-tab":
      summaryDlg.tab = v === "blurb" ? "blurb" : "summary";
      summaryFeedback = "";
      return renderSummaryModal();
    case "sum-topic":
      summaryDlg.topic = input.value as SummaryDialogState["topic"];
      summaryFeedback = "";
      return renderSummaryModal();
    case "blurb-template":
      summaryDlg.template = input.value as SummaryDialogState["template"];
      summaryFeedback = "";
      return renderSummaryModal();
    case "blurb-length":
      summaryDlg.length = input.value as SummaryDialogState["length"];
      summaryFeedback = "";
      return renderSummaryModal();
    case "blurb-prefix":
      summaryDlg.subjectPrefix = input.value;
      summaryFeedback = "";
      return renderSummaryModal();
    case "sum-sharesafe":
      setUnifiedShareSafe(input.checked);
      summaryFeedback = "";
      render({ skipSave: true });
      return renderSummaryModal();
    case "blurb-cost":
      summaryDlg.includeCostTable = input.checked;
      summaryFeedback = "";
      return renderSummaryModal();
    case "blurb-deadlines":
      summaryDlg.includeDeadlines = input.checked;
      summaryFeedback = "";
      return renderSummaryModal();
    case "blurb-openitems":
      summaryDlg.includeOpenItems = input.checked;
      summaryFeedback = "";
      return renderSummaryModal();
    case "sum-ics-pastdue":
      summaryDlg.includePastDueICS = input.checked;
      summaryFeedback = "";
      return renderSummaryModal();
    case "sum-ics-filtered":
      summaryDlg.onlyFilteredICS = input.checked;
      summaryFeedback = "";
      return renderSummaryModal();
    case "sum-ics-alarm": {
      const days = Number(v);
      const set = new Set(summaryDlg.icsAlarmDays ?? [30, 7]);
      if (input.checked) set.add(days);
      else set.delete(days);
      summaryDlg.icsAlarmDays = [...set].sort((a, b) => b - a);
      summaryFeedback = "";
      return renderSummaryModal();
    }
    case "sum-copy-rich": {
      const ctxIn = buildSummaryContext();
      const out =
        summaryDlg.tab === "summary"
          ? buildSummaryOutputForState(summaryDlg, ctxIn)
          : buildBlurbOutputForState(summaryDlg, ctxIn);
      const plain =
        summaryDlg.tab === "blurb"
          ? `Subject: ${(out as ReturnType<typeof buildBlurbOutputForState>).subject}\n\n${out.plainText}`
          : out.plainText;
      void copyRichSummary(out.html, plain).then((mode) => {
        summaryFeedback =
          mode === "rich"
            ? "Copied formatted summary (HTML + plain text) to clipboard."
            : mode === "plain"
              ? "Copied plain-text summary to clipboard."
              : "Could not access clipboard; copy directly from the preview above.";
        renderSummaryModal();
      });
      return;
    }
    case "sum-copy-md": {
      const ctxIn = buildSummaryContext();
      const out =
        summaryDlg.tab === "summary"
          ? buildSummaryOutputForState(summaryDlg, ctxIn)
          : buildBlurbOutputForState(summaryDlg, ctxIn);
      void copyRichSummary(out.html, out.markdown).then((mode) => {
        summaryFeedback =
          mode !== "error"
            ? "Copied Markdown summary to clipboard."
            : "Could not access clipboard; copy directly from the preview above.";
        renderSummaryModal();
      });
      return;
    }
    case "sum-download-ics":
      return void downloadICS();
    case "sum-copy-link":
      copyShareUrlAction("summary");
      return;
    case "sum-export": {
      if (!v) return;
      if (v === "print") {
        if (dialog.open) dialog.close();
        exportFile("print", "toast");
        return;
      }
      const ok = exportFile(v, "summary");
      const shareSafe = ctx.shareSafeExport ?? summaryDlg.shareSafe;
      const labels: Record<string, string> = {
        csv: "CSV",
        md: "Markdown",
        packet: "Review Packet (.html)",
        ptplan: "Saved plan (.ptplan.json)",
        ptnotes: "Saved notes (.ptnotes.json)",
        json: "JSON",
      };
      summaryFeedback = ok
        ? `Exported ${labels[v] ?? v}${v === "packet" || v === "ptplan" || v === "ptnotes" || v === "json" || v === "csv" || v === "md" ? (shareSafe ? " (Share-Safe)" : " (full backup, including private items)") : ""}.`
        : statusEl.textContent || "Nothing to export yet.";
      renderSummaryModal();
      return;
    }
    case "sum-export-sharesafe": {
      summaryFeedback = exportPlanBundleAction("summary", { includePrivate: false });
      renderSummaryModal();
      return;
    }
    case "sum-export-backup": {
      summaryFeedback = exportPlanBundleAction("summary", { includePrivate: true });
      renderSummaryModal();
      return;
    }
    case "tl-a11y-date": {
      const dayVal = input.value.trim();
      if (!k || !isPlausibleDate(dayVal)) return;
      if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
      const dateKey = k as ProjectDateKey;
      ctx.whatIf.session.beginScrub(dateKey);
      const active = activeOffices(ctx.s);
      const route = pctActive(ctx.s) ? "pctNationalPhase" : "direct";
      const delta = ctx.whatIf.session.previewDrag(dateKey, dayVal, {
        offices: active,
        filingRoute: route,
        officeRoutes: ctx.s.officeRoutes,
        officeFilingDates: ctx.s.officeFiling,
        officePriorityDates: ctx.s.officePriority,
        data: engine,
      });
      ctx.whatIf.session.endScrub();
      ctx.whatIf.undoOrder.push("session");
      ctx.whatIf.redoOrder = [];
      ctx.whatIf.cliffs = delta.cliffCrossings;
      ctx.whatIf.anomalies = delta.anomalies;
      if (delta.detachment) ctx.whatIf.lastDetachment = delta.detachment;
      computeWhatIfDiffNow();
      return render();
    }
    case "tl-a11y-marker-date": {
      const dayVal = input.value.trim();
      if (!v || !isPlausibleDate(dayVal)) return;
      if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
      ctx.whatIf.markerUndoStack.push({ ...ctx.whatIf.markerDrafts });
      ctx.whatIf.markerRedoStack = [];
      ctx.whatIf.undoOrder.push("marker");
      ctx.whatIf.redoOrder = [];
      ctx.whatIf.markerDrafts[v] = dayVal;
      computeWhatIfDiffNow();
      return render();
    }
    case "tl-a11y-step": {
      const dir = Number(v) >= 0 ? 1 : -1;
      const snap = ctx.whatIf?.session.snap ?? "day";
      const stepDate = (curDay: string): string | undefined =>
        snap === "month"
          ? addMonths(curDay, dir)
          : snap === "week"
            ? addDaysEngine(curDay, dir * 7)
            : addDaysEngine(curDay, dir);
      const markerId = el.dataset.markerId;
      if (markerId) {
        if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
        const curDay = ctx.whatIf.markerDrafts[markerId] ?? ctx.s.notes.find((n) => n.id === markerId)?.start;
        if (!curDay) return;
        const nextDay = stepDate(curDay);
        if (!nextDay || !isPlausibleDate(nextDay)) return;
        ctx.whatIf.markerUndoStack.push({ ...ctx.whatIf.markerDrafts });
        ctx.whatIf.markerRedoStack = [];
        ctx.whatIf.undoOrder.push("marker");
        ctx.whatIf.redoOrder = [];
        ctx.whatIf.markerDrafts[markerId] = nextDay;
        computeWhatIfDiffNow();
        return render();
      }
      if (!k) return;
      if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf);
      const dateKey = k as ProjectDateKey;
      const curDay = ctx.whatIf.session.resolveCurrentDates()[dateKey];
      if (!curDay) return;
      const nextDay = stepDate(curDay);
      if (!nextDay || !isPlausibleDate(nextDay)) return;
      ctx.whatIf.session.beginScrub(dateKey);
      const active = activeOffices(ctx.s);
      const route = pctActive(ctx.s) ? "pctNationalPhase" : "direct";
      const delta = ctx.whatIf.session.previewDrag(dateKey, nextDay, {
        offices: active,
        filingRoute: route,
        officeRoutes: ctx.s.officeRoutes,
        officeFilingDates: ctx.s.officeFiling,
        officePriorityDates: ctx.s.officePriority,
        data: engine,
      });
      ctx.whatIf.session.endScrub();
      ctx.whatIf.undoOrder.push("session");
      ctx.whatIf.redoOrder = [];
      ctx.whatIf.cliffs = delta.cliffCrossings;
      ctx.whatIf.anomalies = delta.anomalies;
      if (delta.detachment) ctx.whatIf.lastDetachment = delta.detachment;
      computeWhatIfDiffNow();
      return render();
    }
    case "tl-a11y-reset": {
      if (!ctx.whatIf) return;
      const escapeAttr = (raw: string) =>
        typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(raw) : raw.replace(/["\\]/g, "\\$&");
      const markerId = el.dataset.markerId;
      if (markerId) {
        if (ctx.whatIf.markerDrafts[markerId] !== undefined) {
          ctx.whatIf.markerUndoStack.push({ ...ctx.whatIf.markerDrafts });
          delete ctx.whatIf.markerDrafts[markerId];
          if (!ctx.whatIf.session.isWhatIfActive && Object.keys(ctx.whatIf.markerDrafts).length === 0) {
            ctx.whatIf = undefined;
          } else {
            computeWhatIfDiffNow();
          }
          const sel = `[data-act="tl-a11y-marker-date"][data-v="${escapeAttr(markerId)}"]`;
          if (typeof mainEl !== "undefined" && mainEl && typeof pendingFocusTarget !== "undefined") {
            pendingFocusTarget = mainEl.querySelector<HTMLElement>(sel);
          }
          render();
          if (typeof mainEl !== "undefined" && mainEl) {
            mainEl.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
          }
          return;
        }
        return;
      }
      if (!k) return;
      const dateKey = k as ProjectDateKey;
      const baseDay = ctx.whatIf.session.resolveBaselineDates()[dateKey];
      if (!baseDay) return;
      ctx.whatIf.session.beginScrub(dateKey);
      ctx.whatIf.session.previewDrag(dateKey, baseDay, {
        offices: activeOffices(ctx.s),
        filingRoute: pctActive(ctx.s) ? "pctNationalPhase" : "direct",
        officeRoutes: ctx.s.officeRoutes,
        officeFilingDates: ctx.s.officeFiling,
        officePriorityDates: ctx.s.officePriority,
        data: engine,
      });
      ctx.whatIf.session.endScrub();
      if (!ctx.whatIf.session.isWhatIfActive && Object.keys(ctx.whatIf.markerDrafts).length === 0) {
        ctx.whatIf = undefined;
      } else {
        computeWhatIfDiffNow();
      }
      const sel = `[data-act="tl-a11y-date"][data-k="${escapeAttr(dateKey)}"]`;
      if (typeof mainEl !== "undefined" && mainEl && typeof pendingFocusTarget !== "undefined") {
        pendingFocusTarget = mainEl.querySelector<HTMLElement>(sel);
      }
      render();
      if (typeof mainEl !== "undefined" && mainEl) {
        mainEl.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
      }
      return;
    }
    case "whatif-snap": {
      if (!ctx.whatIf) ctx.whatIf = createWhatIfState(ctx.s, ctx.asOf, v as TimelineDragSnap);
      else ctx.whatIf.session.snap = v as TimelineDragSnap;
      return render();
    }
    case "whatif-undo": {
      const wi = ctx.whatIf;
      if (!wi) return;
      const last = wi.undoOrder.pop();
      if (last === "marker" && wi.markerUndoStack.length > 0) {
        wi.markerRedoStack.push({ ...wi.markerDrafts });
        wi.markerDrafts = wi.markerUndoStack.pop()!;
        wi.redoOrder.push("marker");
        computeWhatIfDiffNow();
        render();
      } else if (wi.session.undo()) {
        wi.redoOrder.push("session");
        computeWhatIfDiffNow();
        render();
      } else if (wi.markerUndoStack.length > 0) {
        wi.markerRedoStack.push({ ...wi.markerDrafts });
        wi.markerDrafts = wi.markerUndoStack.pop()!;
        wi.redoOrder.push("marker");
        computeWhatIfDiffNow();
        render();
      }
      return;
    }
    case "whatif-redo": {
      const wi = ctx.whatIf;
      if (!wi) return;
      const next = wi.redoOrder.pop();
      if (next === "marker" && wi.markerRedoStack.length > 0) {
        wi.markerUndoStack.push({ ...wi.markerDrafts });
        wi.markerDrafts = wi.markerRedoStack.pop()!;
        wi.undoOrder.push("marker");
        computeWhatIfDiffNow();
        render();
      } else if (wi.session.redo()) {
        wi.undoOrder.push("session");
        computeWhatIfDiffNow();
        render();
      } else if (wi.markerRedoStack.length > 0) {
        wi.markerUndoStack.push({ ...wi.markerDrafts });
        wi.markerDrafts = wi.markerRedoStack.pop()!;
        wi.undoOrder.push("marker");
        computeWhatIfDiffNow();
        render();
      }
      return;
    }
    case "whatif-revert": {
      ctx.whatIf = undefined;
      return render();
    }
    case "whatif-apply":
      return applyWhatIfToState();
    case "whatif-relink": {
      const det = ctx.whatIf?.lastDetachment;
      const relinkSpec = det?.suggestedRelinkSpec ?? det?.previousSpec;
      if (ctx.whatIf && det && relinkSpec) {
        ctx.whatIf.session.relink(det.key, relinkSpec);
        ctx.whatIf.lastDetachment = undefined;
        computeWhatIfDiffNow();
        render();
      }
      return;
    }
    case "ann-popover": {
      const anchor = el.dataset.anchor || "general:plan";
      const label = el.dataset.label || anchor;
      if (anchor.startsWith("fee:")) dismissTip(ctx, "line-actions");
      annDlg.viewMode = "anchor";
      annDlg.focusAnchor = anchor;
      annDlg.focusLabel = label;
      annDlg.editingId = undefined;
      annDlg.feedback = "";
      annDlg.error = "";
      return renderAnnotationsModal();
    }
    case "ann-open-all":
    case "ann-view-all":
      annDlg.viewMode = "all";
      annDlg.editingId = undefined;
      annDlg.feedback = "";
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-sharesafe-bar":
      dismissTip(ctx, "notes-annotation");
      setUnifiedShareSafe(input.checked);
      ctx.notesBarFeedback = "";
      return render();
    case "ann-sharesafe":
      dismissTip(ctx, "notes-annotation");
      captureAnnotationDraft();
      setUnifiedShareSafe(input.checked);
      annDlg.feedback = "";
      annDlg.error = "";
      render();
      return renderAnnotationsModal();
    case "ann-filter":
      captureAnnotationDraft();
      annDlg.statusFilter = input.value as AnnotationsDialogState["statusFilter"];
      return renderAnnotationsModal();
    case "ann-add": {
      const anchor = (document.getElementById("pf-ann-anchor") as HTMLInputElement).value.trim();
      const vis = (document.getElementById("pf-ann-vis") as HTMLSelectElement).value as AnnotationVisibility;
      const st = (document.getElementById("pf-ann-status") as HTMLSelectElement).value as AnnotationStatus;
      const author = (document.getElementById("pf-ann-author") as HTMLInputElement).value.trim();
      const body = (document.getElementById("pf-ann-body") as HTMLTextAreaElement).value.trim();
      if (!isValidAnnotationAnchor(anchor)) {
        captureAnnotationDraft();
        annDlg.error = "Choose what this note is about (e.g. fee:US, deadline:US, date:grant, or general:plan).";
        annDlg.feedback = "";
        return renderAnnotationsModal();
      }
      if (!body) {
        captureAnnotationDraft();
        annDlg.error = "Note body is required.";
        annDlg.feedback = "";
        return renderAnnotationsModal();
      }
      const ann = createAnnotationRecord({
        id: `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        anchor,
        body,
        author: author || undefined,
        visibility: vis,
        status: st,
        nowISO: nowISOSeconds(),
      });
      ctx.s.annotations = [...(ctx.s.annotations ?? []), ann];
      dismissTip(ctx, "notes-annotation");
      clearAnnotationDraft();
      persistState(ctx.s);
      render();
      annDlg.error = "";
      annDlg.feedback = "Added review note.";
      return renderAnnotationsModal();
    }
    case "ann-edit-start":
      annDlg.editingId = v;
      annDlg.feedback = "";
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-edit-cancel":
      annDlg.editingId = undefined;
      return renderAnnotationsModal();
    case "ann-edit-save": {
      const bodyEl = document.getElementById(`pf-ann-edit-body-${v}`) as HTMLTextAreaElement | null;
      const nextBody = bodyEl?.value.trim() ?? "";
      if (!nextBody) {
        annDlg.error = "Note body cannot be empty.";
        return renderAnnotationsModal();
      }
      const res = updateAnnotationBody(ctx.s.annotations ?? [], v, nextBody, nowISOSeconds());
      if (res.updated) {
        ctx.s.annotations = res.annotations;
        dismissTip(ctx, "notes-annotation");
        persistState(ctx.s);
        render();
        annDlg.editingId = undefined;
        annDlg.error = "";
        annDlg.feedback = "Updated review note.";
      }
      return renderAnnotationsModal();
    }
    case "ann-toggle-vis": {
      const res = toggleAnnotationVisibility(ctx.s.annotations ?? [], v, nowISOSeconds());
      if (res.updated) {
        ctx.s.annotations = res.annotations;
        dismissTip(ctx, "notes-annotation");
        persistState(ctx.s);
        render();
        annDlg.error = "";
        annDlg.feedback = `Visibility set to ${res.updated.visibility === "private" ? "Private" : "Shared"}.`;
      }
      return renderAnnotationsModal();
    }
    case "ann-status": {
      const target = (ctx.s.annotations ?? []).find((x) => x.id === v);
      const nextSt = input.value as AnnotationStatus;
      if (target && target.status !== nextSt) {
        target.baseRevision = target.revision;
        target.revision += 1;
        target.status = nextSt;
        target.updatedAt = nowISOSeconds();
        persistState(ctx.s);
        render();
        annDlg.feedback = `Updated status to ${ANNOTATION_STATUS_LABELS[nextSt] ?? nextSt}.`;
      }
      return renderAnnotationsModal();
    }
    case "ann-reply": {
      const target = (ctx.s.annotations ?? []).find((x) => x.id === v);
      const authorEl = document.getElementById(`pf-rep-author-${v}`) as HTMLInputElement | null;
      const bodyEl = document.getElementById(`pf-rep-body-${v}`) as HTMLInputElement | null;
      const body = bodyEl?.value.trim() ?? "";
      if (!target || !body) {
        annDlg.error = "Reply text is required.";
        return renderAnnotationsModal();
      }
      const ts = nowISOSeconds();
      target.replies.push({
        id: `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        author: authorEl?.value.trim() || undefined,
        body,
        createdAt: ts,
      });
      target.updatedAt = ts;
      persistState(ctx.s);
      render();
      annDlg.error = "";
      annDlg.feedback = "Added reply.";
      return renderAnnotationsModal();
    }
    case "ann-delete": {
      const res = deleteAnnotationWithTombstone(
        ctx.s.annotations ?? [],
        ctx.s.deletedIds ?? [],
        v,
        nowISOSeconds(),
      );
      if (res.removed) {
        ctx.s.annotations = res.annotations;
        ctx.s.deletedIds = res.deletedIds;
        if (annDlg.editingId === v) annDlg.editingId = undefined;
        annDlg.lastDeleted = res.undo;
        persistState(ctx.s);
        render();
        annDlg.feedback = res.recordedTombstone
          ? "Shared note deleted."
          : "Deleted local private note.";
      }
      return renderAnnotationsModal();
    }
    case "ann-undo-delete": {
      if (annDlg.lastDeleted) {
        const restored = restoreDeletedAnnotation(
          ctx.s.annotations ?? [],
          ctx.s.deletedIds ?? [],
          annDlg.lastDeleted,
        );
        ctx.s.annotations = restored.annotations;
        ctx.s.deletedIds = restored.deletedIds;
        annDlg.lastDeleted = undefined;
        annDlg.error = "";
        annDlg.feedback = "Restored deleted review note.";
        persistState(ctx.s);
        render();
      }
      return renderAnnotationsModal();
    }
    case "ann-undo-dismiss":
      annDlg.lastDeleted = undefined;
      return renderAnnotationsModal();
    case "ann-export-sharesafe":
      annDlg.feedback = exportPlanBundleAction("modal", { includePrivate: false });
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-export-sharesafe-bar":
      exportPlanBundleAction("bar", { includePrivate: false });
      return;
    case "ann-export-plan":
      annDlg.feedback = exportPlanBundleAction("modal");
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-export-plan-bar":
      exportPlanBundleAction("bar");
      return;
    case "ann-export-backup":
      annDlg.feedback = exportPlanBundleAction("modal", { includePrivate: true });
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-export-backup-bar":
      exportPlanBundleAction("bar", { includePrivate: true });
      return;
    case "ann-export-notes":
      annDlg.feedback = exportNotesFileAction("modal");
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-export-notes-bar":
      exportNotesFileAction("bar");
      return;
    case "ann-export-packet":
      annDlg.feedback = exportReviewPacketAction("modal");
      annDlg.error = "";
      return renderAnnotationsModal();
    case "ann-export-packet-bar":
      exportReviewPacketAction("bar");
      return;
    case "ann-share-url":
      return copyShareUrlAction("modal");
    case "ann-share-url-bar":
      return copyShareUrlAction("bar");
    case "ann-import-file": {
      const file = input.files?.[0];
      if (!file) return;
      handleImportFile(file);
      return;
    }
    case "ann-resolve": {
      if (annDlg.pendingImport) {
        annDlg.pendingImport.resolutions[v] = input.value as AnnotationMergeResolution;
      }
      return;
    }
    case "ann-import-cancel":
      annDlg.pendingImport = undefined;
      return renderAnnotationsModal();
    case "ann-import-apply": {
      const pending = annDlg.pendingImport;
      if (!pending) return;
      const incoming = pending.bundle?.annotations ?? pending.notes?.annotations ?? [];
      const deletions = pending.bundle?.deletedIds ?? pending.notes?.deletedIds ?? [];
      const localDeletions = ctx.s.deletedIds ?? [];
      ctx.s.annotations = applyAnnotationMerge(ctx.s.annotations ?? [], incoming, deletions, {
        resolutions: pending.resolutions,
        localDeletions,
      });
      // Preserve merged tombstones so deleted notes stay deleted across future imports.
      const mergedTombstones = new Map(localDeletions.map((d) => [d.id, d]));
      for (const d of deletions) {
        const prev = mergedTombstones.get(d.id);
        if (!prev || d.baseRevision >= prev.baseRevision) mergedTombstones.set(d.id, d);
      }
      ctx.s.deletedIds = [...mergedTombstones.values()];
      annDlg.pendingImport = undefined;
      annDlg.feedback = `Merged notes from ${pending.fileName} (${ctx.s.annotations.length} total).`;
      annDlg.error = "";
      persistState(ctx.s);
      render();
      return renderAnnotationsModal();
    }
    case "ann-import-open-separate": {
      const pending = annDlg.pendingImport;
      if (!pending?.bundle) return;
      captureUndoSnapshot();
      if (isMeaningfullyCustomized(ctx.s)) {
        const saved = savePreviousPlanRecovery(ctx.s, "Before opening imported plan");
        if (saved) previousPlanRecovery = saved;
      }
      ctx.whatIf = undefined;
      ctx.s = applyPlanBundleToState(pending.bundle, ctx.s);
      ctx.s.open.importedPlan = true;
      clearTransientPlanBanners(true);
      ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
      syncISAForRO(ctx.s);
      if (ctx.cat) {
        ctx.s.offices = ctx.s.offices.filter((o) => ctx.cat.feeOffices.includes(o));
        ctx.s.muted = ctx.s.muted.filter((o) => ctx.s.offices.includes(o));
        reconcileEPStatesWithOffices(ctx.s);
      }
      annDlg.pendingImport = undefined;
      annDlg.editingId = undefined;
      annDlg.lastDeleted = undefined;
      annDlg.error = "";
      annDlg.feedback = `Opened ${pending.fileName} as a separate plan (${ctx.s.planId}).`;
      ctx.notesBarFeedback = annDlg.feedback;
      recompute();
      return renderAnnotationsModal();
    }
    case "ann-import-replace-plan": {
      const pending = annDlg.pendingImport;
      if (!pending?.bundle) return;
      if (isMeaningfullyCustomized(ctx.s)) {
        const saved = savePreviousPlanRecovery(ctx.s, "Before loading plan and merging notes");
        if (saved) previousPlanRecovery = saved;
      }
      const localDeletions = ctx.s.deletedIds ?? [];
      const mergedNotes = applyAnnotationMerge(
        ctx.s.annotations ?? [],
        pending.bundle.annotations,
        pending.bundle.deletedIds,
        { resolutions: pending.resolutions, localDeletions },
      );
      const mergedTombstones = new Map(localDeletions.map((d) => [d.id, d]));
      for (const d of pending.bundle.deletedIds) {
        const prev = mergedTombstones.get(d.id);
        if (!prev || d.baseRevision >= prev.baseRevision) mergedTombstones.set(d.id, d);
      }
      ctx.whatIf = undefined;
      ctx.s = applyPlanBundleToState(pending.bundle, ctx.s);
      ctx.s.open.importedPlan = true;
      clearTransientPlanBanners(true);
      ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
      syncISAForRO(ctx.s);
      if (ctx.cat) {
        ctx.s.offices = ctx.s.offices.filter((o) => ctx.cat.feeOffices.includes(o));
        ctx.s.muted = ctx.s.muted.filter((o) => ctx.s.offices.includes(o));
        reconcileEPStatesWithOffices(ctx.s);
      }
      ctx.s.annotations = mergedNotes;
      ctx.s.deletedIds = [...mergedTombstones.values()];
      annDlg.pendingImport = undefined;
      annDlg.feedback = `Loaded plan and merged notes from ${pending.fileName}.`;
      annDlg.error = "";
      recompute();
      return renderAnnotationsModal();
    }
  }
  void ev;
}

root.addEventListener("pointerdown", () => {
  pendingPointerDownInRoot = true;
});
const releaseRootPointer = () => {
  if (!pendingPointerDownInRoot) return;
  pendingPointerDownInRoot = false;
  if (deferredNeedsRender) {
    // Flush in a macrotask (`setTimeout(..., 0)`), NEVER `queueMicrotask`, so `click` always fires first (H3).
    scheduleDeferredRender(0);
  }
};
window.addEventListener("pointerup", releaseRootPointer);
window.addEventListener("pointercancel", releaseRootPointer);

root.addEventListener("keydown", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (
    target instanceof HTMLInputElement &&
    target.type === "date" &&
    (target.dataset.act === "date-val" || target.dataset.act === "office-date")
  ) {
    if (ev.key === "Enter") {
      typingDateInputs.delete(target);
      act(target, ev);
    } else if (ev.key.length === 1 || ev.key === "Backspace" || ev.key === "Delete") {
      typingDateInputs.add(target);
    }
  }
});

root.addEventListener("focusout", (ev) => {
  const rel = (ev as FocusEvent).relatedTarget;
  pendingFocusTarget = rel instanceof HTMLElement && root.contains(rel) ? rel : null;
  const target = ev.target as HTMLElement | null;
  if (
    target instanceof HTMLInputElement &&
    target.type === "date" &&
    (target.dataset.act === "date-val" || target.dataset.act === "office-date")
  ) {
    // H2: Chrome fires `focusout` when advancing between shadow-DOM date segments (YYYY -> MM -> DD).
    // Wait a microtask to confirm focus actually left the `<input type="date">` before committing or re-rendering.
    if (rel === target) return;
    queueMicrotask(() => {
      if (target.isConnected === false || document.activeElement === target) return;
      const wasTyping = typingDateInputs.has(target);
      typingDateInputs.delete(target);
      if (wasTyping || target.validity?.badInput || (target.value && !isPlausibleDate(target.value))) {
        act(target, ev);
      }
    });
  }
});

function buildSidebarSelector(el: HTMLElement): string {
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.dataset.act) {
    return (
      `[data-act="${CSS.escape(el.dataset.act)}"]` +
      (el.dataset.k !== undefined ? `[data-k="${CSS.escape(el.dataset.k)}"]` : "") +
      (el.dataset.v !== undefined ? `[data-v="${CSS.escape(el.dataset.v)}"]` : "")
    );
  }
  if (el.dataset.section) return `[data-section="${CSS.escape(el.dataset.section)}"] > summary`;
  const det = el.closest<HTMLElement>("[data-section]");
  if (det?.dataset.section && el.tagName === "SUMMARY") {
    return `[data-section="${CSS.escape(det.dataset.section)}"] > summary`;
  }
  return "";
}

sidebarEl.addEventListener("focusin", (ev) => {
  const t = ev.target as HTMLElement | null;
  if (!t) return;
  const sel = buildSidebarSelector(t);
  if (sel) lastEditedSettingSelector = sel;
});

const clickPopoverSections = new WeakMap<Event, string>();

root.addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || el.tagName === "INPUT" || el.tagName === "SELECT") return;
  if (sidebarEl.contains(el)) {
    const sel = buildSidebarSelector(el);
    if (sel) lastEditedSettingSelector = sel;
  }
  const popSection = el.closest<HTMLDetailsElement>("details.pf-pop[data-section]")?.dataset.section;
  if (popSection) clickPopoverSections.set(ev, popSection);
  pendingPointerDownInRoot = false;
  cancelDeferredRender();
  ev.preventDefault();
  act(el, ev);
});
root.addEventListener("keydown", (ev) => {
  const t = ev.target as HTMLElement | null;
  if (t?.id === "pf-plan-title-input") {
    if (ev.key === "Enter") {
      ev.preventDefault();
      renamingPlanActive = false;
      const val = (t as HTMLInputElement).value.trim();
      update((st) => {
        st.title = val || undefined;
      }, { compute: false });
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      renamingPlanActive = false;
      render({ skipSave: true });
    }
  }
});
root.addEventListener("change", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "SELECT")) return;
  if (sidebarEl.contains(el)) {
    const sel = buildSidebarSelector(el);
    if (sel) lastEditedSettingSelector = sel;
  }
  if (
    el instanceof HTMLInputElement &&
    el.type === "date" &&
    (el.dataset.act === "date-val" || el.dataset.act === "office-date") &&
    typingDateInputs.has(el)
  ) {
    // Wait until blur or Enter while the user is typing into the date input (H2).
    return;
  }
  act(el, ev);
});
root.addEventListener(
  "toggle",
  (ev) => {
    const el = ev.target as HTMLDetailsElement;
    const key = el.dataset?.section;
    if (key && ctx.s.open[key] !== el.open) {
      ctx.s.open[key] = el.open;
      persistState(ctx.s);
      if (key.startsWith("office:")) {
        if (el.open) {
          ensureTipsSession(ctx).officeEverExpanded = true;
          if (resolveActiveTip(ctx) === "line-actions") {
            render({ skipSave: true });
          }
        } else if (mainEl.querySelector('[data-tip-id="line-actions"]')) {
          render({ skipSave: true });
        }
      }
    }
  },
  true
);

function handleImportFile(file: File) {
  annDlg.viewMode = "all";
  const sizeErr = checkImportFileByteLimit(file.size);
  if (sizeErr) {
    annDlg.error = sizeErr;
    annDlg.feedback = "";
    annDlg.pendingImport = undefined;
    renderAnnotationsModal();
    return;
  }
  void file.text().then((text) => {
    try {
      const kind = detectPlanFileKind(text);
      if (kind === "ptplan") {
        const bundle = decodePlanBundle(text);
        const preview = previewAnnotationMerge(
          ctx.s.annotations ?? [],
          bundle.annotations,
          bundle.deletedIds,
          ctx.s.deletedIds ?? [],
        );
        annDlg.pendingImport = { kind, fileName: file.name, bundle, preview, resolutions: {} };
      } else {
        const notes = decodeNotesFile(text);
        const preview = previewAnnotationMerge(
          ctx.s.annotations ?? [],
          notes.annotations,
          notes.deletedIds,
          ctx.s.deletedIds ?? [],
        );
        annDlg.pendingImport = { kind, fileName: file.name, notes, preview, resolutions: {} };
      }
      annDlg.error = "";
      annDlg.feedback = "";
    } catch (err) {
      annDlg.error = err instanceof Error ? err.message : String(err);
      annDlg.pendingImport = undefined;
    }
    renderAnnotationsModal();
  });
}

document.getElementById("pf-global-import-file")?.addEventListener("change", (ev) => {
  const picker = ev.target as HTMLInputElement;
  const file = picker.files?.[0];
  picker.value = "";
  if (file) {
    pendingDialogOpener = moreBtnEl;
    handleImportFile(file);
  }
});

// N31: Sync tab switches with browser history so Back switches between tabs cleanly.
function switchTabMode(mode: State["mode"], pushHistory = true) {
  const wasFull = ctx.s.open.settingsLayout === "full";
  if (ctx.s.mode === mode && !ctx.s.open.grace && !wasFull) return;
  if (pushHistory && typeof history !== "undefined" && typeof history.pushState === "function") {
    try {
      history.pushState({ pfMode: mode }, "", location.pathname + location.search + location.hash);
    } catch {
      /* ignore restricted history contexts */
    }
  }
  ctx.activeFeeFilter = undefined;
  ensureTipsSession(ctx).examplesJustCollapsed = false;
  if (mode === "deadlines") {
    ensureTipsSession(ctx).deadlinesVisited = true;
  }
  update(
    (s) => {
      s.mode = mode;
      s.open.grace = false;
      if (s.open.settingsLayout === "full") s.open.settingsLayout = "sidebar";
    },
    { keepBanners: true },
  );
}

document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => switchTabMode(b.dataset.mode as State["mode"], true)),
);
window.addEventListener("popstate", (ev) => {
  const mode = (ev.state as { pfMode?: State["mode"] } | null)?.pfMode;
  if (mode === "fees" || mode === "deadlines") {
    switchTabMode(mode, false);
  }
});
function setMoreExportExpanded(forceOpen?: boolean) {
  const listEl = document.getElementById("pf-more-export-list");
  const toggleBtn = document.getElementById("pf-more-export-toggle");
  if (!listEl) return;
  const nextOpen = forceOpen !== undefined ? forceOpen : listEl.hidden;
  listEl.hidden = !nextOpen;
  toggleBtn?.setAttribute("aria-expanded", String(nextOpen));
  const meta = toggleBtn?.querySelector<HTMLElement>(".pf-more-meta");
  if (meta) meta.textContent = nextOpen ? "8 formats \u25B4" : "8 formats \u25BE";
  positionMoreMenu();
}

function positionMoreMenu() {
  if (!moreMenuEl || !moreBtnEl || moreMenuEl.hidden) return;
  moreMenuEl.classList.remove("pf-more-menu-left", "pf-more-menu-up");
  moreMenuEl.style.left = "";
  moreMenuEl.style.right = "";
  moreMenuEl.style.maxHeight = "";
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const btnRect = moreBtnEl.getBoundingClientRect();
  const spaceBelow = Math.floor(vh - btnRect.bottom - 14);
  const spaceAbove = Math.floor(btnRect.top - 14);
  if (spaceBelow < 360 && spaceAbove > spaceBelow) {
    moreMenuEl.classList.add("pf-more-menu-up");
    moreMenuEl.style.maxHeight = `${Math.max(96, Math.min(spaceAbove, vh - 24))}px`;
  } else {
    moreMenuEl.style.maxHeight = `${Math.max(96, Math.min(spaceBelow, vh - 24))}px`;
  }
  const rect = moreMenuEl.getBoundingClientRect();
  if (rect.left < 8) {
    moreMenuEl.classList.add("pf-more-menu-left");
    const flipped = moreMenuEl.getBoundingClientRect();
    if (flipped.right > vw - 8) {
      const shift = Math.ceil(flipped.right - (vw - 8));
      moreMenuEl.style.left = `${-shift}px`;
    }
  }
}

function closeMoreMenu() {
  if (moreMenuEl) {
    moreMenuEl.hidden = true;
    moreMenuEl.classList.remove("pf-more-menu-left", "pf-more-menu-up");
    moreMenuEl.style.left = "";
    moreMenuEl.style.right = "";
    moreMenuEl.style.maxHeight = "";
  }
  if (moreBtnEl) moreBtnEl.setAttribute("aria-expanded", "false");
  const exportList = document.getElementById("pf-more-export-list");
  if (exportList) exportList.hidden = true;
  const exportToggle = document.getElementById("pf-more-export-toggle");
  exportToggle?.setAttribute("aria-expanded", "false");
  const meta = exportToggle?.querySelector<HTMLElement>(".pf-more-meta");
  if (meta) meta.textContent = "8 formats \u25BE";
}

function requestReset() {
  closeMoreMenu();
  const s = ctx.s;
  const hasSavedArtifacts =
    (s.annotations?.length ?? 0) > 0 ||
    countEdits(s.rules) > 0 ||
    s.notes.length > 0 ||
    (s.savedComparisons?.length ?? 0) > 0;
  if (hasSavedArtifacts || ctx.storageConflict) {
    ctx.resetSafeguardOpen = true;
    render({ skipSave: true });
    restoreSlotEl?.querySelector<HTMLElement>(".pf-reset-safeguard button")?.focus();
    return;
  }
  captureUndoSnapshot(true);
  const preservedLayout = ctx.s.open.settingsLayout;
  const preservedScenariosHidden = ctx.s.open.scenariosHidden;
  ctx.s = resetState();
  if (preservedLayout) ctx.s.open.settingsLayout = preservedLayout;
  if (preservedScenariosHidden !== undefined) ctx.s.open.scenariosHidden = preservedScenariosHidden;
  ctx.compare = { rows: [], stale: false, saved: [] };
  ctx.whatIf = undefined;
  ctx.shareError = undefined;
  ctx.storageConflict = undefined;
  lastSavedStateJSON = undefined;
  ctx.inputNotices = undefined;
  ctx.editingMarkerId = undefined;
  ctx.restoredBanner = undefined;
  ctx.resetSafeguardOpen = false;
  ctx.activeHeroDrawer = undefined;
  ctx.activeFeeFilter = undefined;
  ctx.timelineScrollLeft = 0;
  ctx.timelinePanOffsetDays = 0;
  ctx.notesBarFeedback = "";
  annDlg = defaultAnnotationsDialogState();
  summaryDlg = defaultSummaryDialogState();
  setUnifiedShareSafe(true);
  recompute();
  showToast("Reset plan to defaults.", true);
}

function loadExamplePlan(exampleId: string, { confirmOverwrite = true, withUndo = true } = {}) {
  if (ctx.storageConflict) {
    if (!confirm("Another browser tab saved newer changes. Loading a starter scenario will overwrite them. Continue?")) {
      return;
    }
  }
  const next = buildExampleState(exampleId);
  if (!next) return;
  if (ctx.cat) next.epMode = reconcileStateEPMode(next, ctx.cat.epMembership);
  const hasCustomWork =
    (ctx.s.annotations?.length ?? 0) > 0 ||
    countEdits(ctx.s.rules) > 0 ||
    (ctx.s.savedComparisons?.length ?? 0) > 0;
  if (confirmOverwrite && !withUndo && hasCustomWork) {
    if (!confirm("Load this example plan? Your current browser settings and notes will be replaced.")) {
      return;
    }
  }
  if (withUndo) {
    captureUndoSnapshot();
  }
  const hasSavedPreviousUserPlan =
    Boolean(previousPlanRecovery) && !previousPlanRecovery?.state.open?.activeExample;
  const isEditingExample = Boolean(ctx.s.open?.activeExample);
  if (isMeaningfullyCustomized(ctx.s) && !(isEditingExample && hasSavedPreviousUserPlan)) {
    const saved = savePreviousPlanRecovery(ctx.s, "Before loading starter scenario");
    if (saved) previousPlanRecovery = saved;
  }
  const preservedLayout = ctx.s.open.settingsLayout === "full" ? "sidebar" : ctx.s.open.settingsLayout;
  const wasExamplesVisible = !ctx.s.open.scenariosHidden;
  next.open.activeExample = exampleId;
  if (preservedLayout) next.open.settingsLayout = preservedLayout;
  // Auto-recede the top scenario strip into the Examples button once a starter scenario is chosen.
  next.open.scenariosHidden = true;
  if (wasExamplesVisible) ensureTipsSession(ctx).examplesJustCollapsed = true;
  if (next.mode === "deadlines") ensureTipsSession(ctx).deadlinesVisited = true;
  next.open.npeExpanded = false;
  next.open.npeMinimized = false;
  const meta = EXAMPLE_PLANS.find((e) => e.id === exampleId);
  ctx.s = next;
  ctx.activeFeeFilter = undefined;
  ctx.compare = { rows: [], stale: false, saved: [] };
  ctx.whatIf = undefined;
  ctx.shareError = undefined;
  ctx.storageConflict = undefined;
  lastSavedStateJSON = undefined;
  ctx.inputNotices = undefined;
  ctx.editingMarkerId = undefined;
  ctx.restoredBanner = undefined;
  ctx.resetSafeguardOpen = false;
  ctx.activeHeroDrawer = undefined;
  ctx.timelineScrollLeft = 0;
  ctx.timelinePanOffsetDays = 0;
  ctx.notesBarFeedback = meta ? `Loaded example: ${meta.label}` : "";
  annDlg = defaultAnnotationsDialogState();
  summaryDlg = defaultSummaryDialogState();
  setUnifiedShareSafe(true);
  recompute();
  if (meta) showToast(`Loaded "${meta.label}".`, withUndo);
}

window.addEventListener("benchwork:load-example", (ev) => {
  const detail = (ev as CustomEvent<{ id?: string }>).detail;
  if (detail?.id) loadExamplePlan(detail.id, { confirmOverwrite: false, withUndo: true });
});

document.getElementById("pf-reset")?.addEventListener("click", () => {
  requestReset();
});
document.getElementById("pf-rules")?.addEventListener("click", () => {
  closeMoreMenu();
  if (ctx.cat) {
    pendingDialogOpener = moreBtnEl;
    openRulesEditor();
  }
});
document.getElementById("pf-splash-open")?.addEventListener("click", () => {
  closeMoreMenu();
});
document.getElementById("pf-more-feedback")?.addEventListener("click", () => {
  closeMoreMenu();
});
// WAI-ARIA keyboard navigation for #pf-more-menu and [role="tablist"] controls.
moreMenuEl?.querySelectorAll<HTMLElement>('[role="menuitem"]').forEach((item) => {
  item.setAttribute("tabindex", "-1");
});
moreMenuEl?.addEventListener("keydown", (ev) => {
  if (!moreMenuEl || moreMenuEl.hidden) return;
  const items = [...moreMenuEl.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')].filter(
    (el) => !el.closest("[hidden]"),
  );
  if (!items.length) return;
  const active = document.activeElement as HTMLElement | null;
  const idx = active ? items.indexOf(active) : -1;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    items[(idx + 1 + items.length) % items.length]?.focus();
  } else if (ev.key === "ArrowUp") {
    ev.preventDefault();
    items[(idx - 1 + items.length) % items.length]?.focus();
  } else if (ev.key === "Home") {
    ev.preventDefault();
    items[0]?.focus();
  } else if (ev.key === "End") {
    ev.preventDefault();
    items[items.length - 1]?.focus();
  } else if (ev.key === "ArrowRight" && active?.id === "pf-more-export-toggle") {
    ev.preventDefault();
    setMoreExportExpanded(true);
    document.querySelector<HTMLElement>('#pf-more-export-list [role="menuitem"]')?.focus();
  } else if (
    ev.key === "ArrowLeft" &&
    (active?.id === "pf-more-export-toggle" || active?.closest("#pf-more-export-list"))
  ) {
    ev.preventDefault();
    setMoreExportExpanded(false);
    document.getElementById("pf-more-export-toggle")?.focus();
  } else if (ev.key === "Tab") {
    closeMoreMenu();
  }
});
document.getElementById("pf-more-wrap")?.addEventListener("focusout", (ev) => {
  if (!moreMenuEl || moreMenuEl.hidden) return;
  const next = (ev as FocusEvent).relatedTarget as Node | null;
  const wrap = document.getElementById("pf-more-wrap");
  if (next && !wrap?.contains(next)) closeMoreMenu();
});
root.addEventListener("keydown", (ev) => {
  const tab = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[role="tab"]');
  if (!tab) return;
  const list = tab.closest<HTMLElement>('[role="tablist"]');
  if (!list) return;
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])')];
  if (tabs.length < 2) return;
  const idx = tabs.indexOf(tab);
  let nextIdx = -1;
  if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
  else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
  else if (ev.key === "Home") nextIdx = 0;
  else if (ev.key === "End") nextIdx = tabs.length - 1;
  if (nextIdx >= 0) {
    ev.preventDefault();
    const targetTab = tabs[nextIdx]!;
    pendingFocusTarget = targetTab;
    targetTab.focus();
    targetTab.click();
  }
});
document.getElementById("pf-summary-open")?.addEventListener("click", () => {
  summaryFeedback = "";
  if (ctx.cat) renderSummaryModal();
});
document.getElementById("pf-notes-open")?.addEventListener("click", () => {
  annDlg.viewMode = "all";
  annDlg.editingId = undefined;
  annDlg.feedback = "";
  annDlg.error = "";
  if (ctx.cat) renderAnnotationsModal();
});
const commandPalette = createCommandPalette({
  getCtx: () => ctx,
  onBeforeOpen: () => {
    closePopovers();
    if (dismissTip(ctx, "cmdk-palette")) {
      render({ skipSave: true });
    }
  },
  actions: {
    toggleOffice: (code) =>
      update((s) => {
        if (s.offices.includes(code)) setOffices(s, s.offices.filter((o) => o !== code));
        else addOffice(s, code);
      }),
    toggleRoute: () =>
      update((s) => {
        const nextBase = pctActive(s) ? "direct" : "pct";
        s.base = nextBase;
        if (nextBase === "pct") {
          s.open.npeMinimized = false;
          if (liveTotalEl) liveTotalEl.textContent = "PCT route enabled.";
        }
        syncLinkedDates(s);
      }),
    loadScenario: (id) => loadExamplePlan(id, { confirmOverwrite: false, withUndo: true }),
    switchTab: (mode) => switchTabMode(mode, true),
    switchFeeLens: (lens) => {
      if (ctx.s.mode !== "fees") switchTabMode("fees", true);
      ctx.s.open.feeLens = lens;
      if (lens === "notes") ensureTipsSession(ctx).notesOpened = true;
      if (lens === "compare") {
        ctx.s.open.compare = true;
        runCompare();
      } else if (!(ctx.s.open.npeTab === "tiers" && ctx.s.open.npeExpanded === true)) {
        ctx.s.open.compare = false;
      }
      render();
      if (lens === "compare") {
        const needed = neededCurrencies(ctx).filter((c) => !ctx.s.manualRates[c]);
        if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
      }
    },
    toggleMap: () =>
      update(
        (s) => {
          const key = s.mode === "deadlines" ? "map:timeline" : "map:fees";
          const nextOpen = !s.open[key];
          s.open[key] = nextOpen;
          if (nextOpen) ensureTipsSession(ctx).mapEverOpened = true;
        },
        { compute: false },
      ),
    setSettingsLayout: (layout) => {
      if (layout === "off") ensureTipsSession(ctx).settingsOffTriggered = true;
      ctx.s.open.settingsLayout = layout;
      render();
      syncViewportMeasurements();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => syncViewportMeasurements());
      }
    },
    toggleAttorney: () =>
      update((s) => {
        s.attorney = !s.attorney;
      }),
    toggleTranslation: () =>
      update((s) => {
        s.translation = !s.translation;
      }),
    openNpeCompare: () => {
      if (ctx.s.mode !== "fees") switchTabMode("fees", true);
      ctx.s.open.npeExpanded = true;
      ctx.s.open.npeMinimized = false;
      ctx.s.open.npeTab = "route";
      if (ctx.s.open.feeLens === "compare") ctx.s.open.feeLens = "offices";
      if (ctx.s.open.settingsLayout === "full") ctx.s.open.settingsLayout = "sidebar";
      render();
      if (liveTotalEl) liveTotalEl.textContent = "Quick Compare opened.";
    },
    openSummary: () => {
      summaryFeedback = "";
      if (ctx.cat) renderSummaryModal();
    },
    openNotes: () => {
      annDlg.viewMode = "all";
      annDlg.editingId = undefined;
      annDlg.feedback = "";
      annDlg.error = "";
      if (ctx.cat) renderAnnotationsModal();
    },
    resetTips: () => replayQuickTips(),
    requestReset: () => requestReset(),
    runSuggestion: (actionKey: ContextualSuggestion["actionKey"]) => {
      switch (actionKey) {
        case "enable-translation":
          captureUndoSnapshot();
          update((s) => {
            s.translation = true;
            s.open.attorney = true;
          });
          showToast("Translation estimates enabled.", true);
          break;
        case "review-excess-size":
          ctx.s.open.entity = true;
          if (ctx.s.open.settingsLayout === "off") ctx.s.open.settingsLayout = "sidebar";
          render({ skipSave: true });
          break;
        case "lookup-fx":
          void lookUpFX(true);
          break;
        case "apply-ep-recommended": {
          const g = ctx.epGuidance ?? epPathGuidanceFor(ctx.s, ctx.cat.epMembership, undefined, ctx.asOf);
          if (g.recommendedMode !== "undecided") {
            captureUndoSnapshot();
            update((s) => {
              s.epMode = g.recommendedMode;
            });
            showToast(`Applied EP post-grant path: ${epGrantPathModeTitles[g.recommendedMode] ?? g.recommendedMode}.`, true);
          }
          break;
        }
        case "compare-ep":
          if (ctx.s.mode !== "fees") switchTabMode("fees", true);
          ctx.s.open.npeExpanded = true;
          ctx.s.open.npeTab = "ep";
          render({ skipSave: true });
          break;
        case "inspect-cliffs":
        case "inspect-grace-timeline":
          switchTabMode("deadlines", true);
          ctx.s.dlView = "timeline";
          render({ skipSave: true });
          break;
        case "mark-past-paid": {
          captureUndoSnapshot();
          const pastIds = (ctx.plan?.lines ?? [])
            .filter((l) => l.included && l.dueDate && l.dueDate < ctx.asOf)
            .map((l) => l.id);
          update((s) => {
            s.paidLines = [...new Set([...(s.paidLines ?? []), ...pastIds])];
          });
          showToast(`Marked ${pastIds.length} past-dated fee item${pastIds.length === 1 ? "" : "s"} as paid.`, true);
          break;
        }
      }
    },
    logEvent: (intent: ParsedEventIntent) => {
      captureUndoSnapshot();
      update((st) => {
        st.eventDates = { ...(st.eventDates ?? {}), [intent.eventKey]: intent.date };
        st.mode = "deadlines";
      });
      showToast(`Logged ${intent.shortLabel} (${prettyDate(intent.date)}).`, true);
    },
    previewIntent: (intent: ParsedIntent) => previewIntentDelta(ctx, intent, engine, ctx.rates),
    runIntent: (intent: ParsedIntent) => {
      if (intent.kind === "shiftDate") {
        stageDateShiftPreview(intent.dateKey, intent.amount, intent.unit);
        return;
      }
      if (intent.kind === "openCompare") {
        if (intent.tab === "ep") {
          const active = activeOffices(ctx.s);
          const hasEP =
            (active.includes("EP") || active.includes("EP-UP")) &&
            (ctx.s.stages.includes("grant") || ctx.s.stages.includes("maintenance"));
          if (!hasEP) {
            showToast("Add EP and include Grant or Maintenance stages to compare EP post-grant paths.", false);
            return;
          }
        }
        if (ctx.s.mode !== "fees") switchTabMode("fees", true);
        ctx.s.open.npeExpanded = true;
        ctx.s.open.npeMinimized = false;
        ctx.s.open.npeTab = intent.tab;
        if (ctx.s.open.feeLens === "compare") ctx.s.open.feeLens = "offices";
        if (intent.tab === "tiers") {
          ctx.s.open.compare = true;
          runCompare();
        }
        render();
        if (intent.tab === "tiers") {
          const needed = neededCurrencies(ctx).filter((c) => !ctx.s.manualRates[c]);
          if (needed.some((c) => !ctx.fx.fetched[c] && !ctx.fx.errors[c])) void lookUpFX();
        }
        return;
      }
      switch (intent.kind) {
        case "addOffices": {
          const changed = intent.offices.filter(
            (code) => !ctx.s.offices.includes(code) || ctx.s.muted.includes(code),
          );
          if (!changed.length) {
            showToast(`${intent.offices.join(", ")} already active in your plan.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            for (const code of changed) addOffice(s, code);
          });
          showToast(`Added ${changed.join(", ")}.`, true);
          break;
        }
        case "removeOffices": {
          const present = intent.offices.filter((code) => ctx.s.offices.includes(code));
          if (!present.length) {
            showToast(`${intent.offices.join(", ")} not in your active plan.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            setOffices(
              s,
              s.offices.filter((o) => !present.includes(o)),
            );
          });
          showToast(`Removed ${present.join(", ")}.`, true);
          break;
        }
        case "setCurrency":
          if (ctx.s.target === intent.currency) {
            showToast(`Target currency is already ${intent.currency}.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            s.manualRates = {};
            s.target = intent.currency;
          });
          showToast(`Target currency switched to ${intent.currency}.`, true);
          break;
        case "setEntity":
          if (ctx.s.entity === intent.entity) {
            showToast(`Entity tier is already ${formatEntityDisplay(intent.entity)}.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            s.entity = intent.entity;
          });
          showToast(`Entity tier set to ${formatEntityDisplay(intent.entity)}.`, true);
          break;
        case "setHorizonYears": {
          const nextYears = Array.from({ length: intent.years }, (_, i) => i + 1);
          const sameYears =
            ctx.s.stages.includes("maintenance") &&
            ctx.s.years.length === nextYears.length &&
            nextYears.every((y, i) => ctx.s.years[i] === y);
          if (sameYears) {
            showToast(`Renewal horizon is already Years 1-${intent.years}.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            s.years = nextYears;
            if (!s.stages.includes("maintenance")) s.stages = [...s.stages, "maintenance"];
          });
          showToast(`Renewal horizon set to Years 1-${intent.years}.`, true);
          break;
        }
        case "setRoute":
          if (ctx.s.base === intent.route) {
            showToast(`Filing route is already ${intent.route === "pct" ? "PCT National Phase" : "Direct Filing"}.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            s.base = intent.route;
            if (intent.route === "pct") s.open.npeMinimized = false;
            syncLinkedDates(s);
          });
          showToast(`Switched filing route to ${intent.route === "pct" ? "PCT National Phase" : "Direct Filing"}.`, true);
          break;
        case "setEpMode": {
          const active = activeOffices(ctx.s);
          const hasEP = active.includes("EP") || active.includes("EP-UP");
          if (!hasEP) {
            showToast("Add EP to your plan before setting an EP post-grant path.", false);
            return;
          }
          const g = ctx.epGuidance ?? epPathGuidanceFor(ctx.s, ctx.cat.epMembership, undefined, ctx.asOf);
          if (!epGuidanceIsAllowed(g, intent.mode)) {
            showToast(`${epGrantPathModeTitles[intent.mode]} is unavailable for the current EP states or grant date.`, false);
            return;
          }
          if (ctx.s.epMode === intent.mode) {
            showToast(`EP post-grant path is already ${epGrantPathModeTitles[intent.mode]}.`, false);
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            s.epMode = intent.mode;
          });
          showToast(`EP post-grant path set to ${epGrantPathModeTitles[intent.mode]}.`, true);
          break;
        }
        case "toggleEstimate": {
          const cur = intent.target === "attorney" ? ctx.s.attorney : ctx.s.translation;
          if (cur === intent.enable) {
            showToast(
              `${intent.target === "attorney" ? "Attorney" : "Translation"} estimates are already ${intent.enable ? "enabled" : "hidden"}.`,
              false,
            );
            return;
          }
          captureUndoSnapshot();
          update((s) => {
            if (intent.target === "attorney") s.attorney = intent.enable;
            else s.translation = intent.enable;
          });
          showToast(intent.label + ".", true);
          break;
        }
      }
    },
  },
});
if (moreMenuEl && !document.getElementById("pf-cmdk-open")) {
  const cmdkBtn = document.createElement("button");
  cmdkBtn.type = "button";
  cmdkBtn.className = "pf-more-item";
  cmdkBtn.id = "pf-cmdk-open";
  cmdkBtn.setAttribute("role", "menuitem");
  cmdkBtn.setAttribute("tabindex", "-1");
  cmdkBtn.innerHTML = '<span>Command palette</span><span class="pf-more-meta">&#8984;K</span>';
  cmdkBtn.addEventListener("click", () => {
    closeMoreMenu();
    commandPalette.open(moreBtnEl);
  });
  moreMenuEl.prepend(cmdkBtn);
}
if (moreMenuEl && !document.getElementById("pf-tips-reset")) {
  const tipsBtn = document.createElement("button");
  tipsBtn.type = "button";
  tipsBtn.className = "pf-more-item";
  tipsBtn.id = "pf-tips-reset";
  tipsBtn.setAttribute("role", "menuitem");
  tipsBtn.setAttribute("tabindex", "-1");
  tipsBtn.innerHTML = '<span>Show tips again</span><span class="pf-more-meta">9 tips</span>';
  tipsBtn.addEventListener("click", () => {
    closeMoreMenu();
    replayQuickTips();
  });
  const resetEl = document.getElementById("pf-reset");
  if (resetEl && resetEl.parentElement === moreMenuEl) moreMenuEl.insertBefore(tipsBtn, resetEl);
  else moreMenuEl.appendChild(tipsBtn);
}
window.addEventListener("resize", () => syncFloatingToolbarTip());
document.addEventListener("close", () => syncFloatingToolbarTip(), true);
window.addEventListener("benchwork:modal-change", () => syncFloatingToolbarTip());
// Fullscreen mode (modeled on Drivewell Benchwork): native Fullscreen API with CSS viewport-fill fallback.
function syncViewportMeasurements() {
  const wrap = mainEl.querySelector<HTMLElement>(".pf-tl-canvas-wrap");
  if (wrap) {
    const w = Math.floor(wrap.clientWidth);
    if (w > 0 && ctx.timelineViewportWidth !== w) {
      ctx.timelineViewportWidth = w;
      if (!ctx.whatIf?.frozenLayout) patchTimelineInPlace();
    }
  }
  window.dispatchEvent(new Event("resize"));
}
const fullscreen = createFullscreenController({
  doc: document,
  button: document.getElementById("pf-fullscreen"),
  appEl: root,
  bindButtonClick: false,
  initialActive: document.documentElement.classList.contains("pf-fullscreen"),
  onLayoutChange: () => {
    syncViewportMeasurements();
    syncHeroStickyObserver();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        syncViewportMeasurements();
        syncHeroStickyObserver();
      });
    }
  },
});

// Unified Searchable Jurisdiction Combobox wiring (live filter + keyboard nav without full re-render on keystrokes).
function filterJurCombo(query: string) {
  const wrap = document.getElementById("pf-jur-combo-wrap");
  const menu = document.getElementById("pf-jur-combo-menu");
  if (!menu) return;
  const q = query.trim().toLowerCase();
  wrap?.classList.toggle("has-query", q.length > 0);
  const presetsWrap = menu.querySelector<HTMLElement>("[data-combo-presets]");
  if (presetsWrap) presetsWrap.hidden = q.length > 0;
  let totalVisible = 0;
  menu.querySelectorAll<HTMLElement>(".pf-combo-group").forEach((grp) => {
    let visible = 0;
    grp.querySelectorAll<HTMLElement>(".pf-combo-item").forEach((item) => {
      const hay = item.dataset.search ?? "";
      const show = !q || hay.includes(q);
      item.hidden = !show;
      if (show) visible++;
    });
    grp.hidden = visible === 0;
    totalVisible += visible;
  });
  const emptyEl = menu.querySelector<HTMLElement>("[data-combo-empty]");
  if (emptyEl) emptyEl.hidden = totalVisible > 0;
}

function setJurComboOpen(open: boolean) {
  const input = document.getElementById("pf-jur-combo") as HTMLInputElement | null;
  const menu = document.getElementById("pf-jur-combo-menu");
  if (!menu || !input) return;
  menu.hidden = !open;
  input.setAttribute("aria-expanded", String(open));
  if (open) filterJurCombo(input.value);
}

root.addEventListener("focusin", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (target?.id === "pf-jur-combo") setJurComboOpen(true);
});
root.addEventListener("focusout", (ev) => {
  const wrap = document.getElementById("pf-jur-combo-wrap");
  const menu = document.getElementById("pf-jur-combo-menu");
  if (!wrap || !menu || menu.hidden) return;
  const next = (ev as FocusEvent).relatedTarget as Node | null;
  if (next && wrap.contains(next)) return;
  setJurComboOpen(false);
});
root.addEventListener("input", (ev) => {
  const target = ev.target as HTMLInputElement | null;
  if (target?.id === "pf-jur-combo") {
    setJurComboOpen(true);
    filterJurCombo(target.value);
  }
});
root.addEventListener("keydown", (ev) => {
  const target = ev.target as HTMLElement | null;
  const wrap = document.getElementById("pf-jur-combo-wrap");
  const menu = document.getElementById("pf-jur-combo-menu");
  const input = document.getElementById("pf-jur-combo") as HTMLInputElement | null;
  if (!wrap || !menu || !input || !target || !wrap.contains(target)) return;
  if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp" && ev.key !== "Enter") return;
  if (menu.hidden && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
    setJurComboOpen(true);
  }
  const items = [...menu.querySelectorAll<HTMLButtonElement>(".pf-combo-item")].filter((b) => !b.hidden);
  if (!items.length) return;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    const idx = items.indexOf(target as HTMLButtonElement);
    items[(idx + 1) % items.length]?.focus();
  } else if (ev.key === "ArrowUp") {
    ev.preventDefault();
    const idx = items.indexOf(target as HTMLButtonElement);
    if (idx <= 0) input.focus();
    else items[idx - 1]?.focus();
  } else if (ev.key === "Enter" && target === input && input.value.trim()) {
    ev.preventDefault();
    items[0]?.click();
  }
});

// Filter popovers (Types, Offices, Marker, Token Popovers, Combobox) close on an outside click or Esc; Escape exits fullscreen only when nothing higher is open.
function closePopovers(except?: Node, keepSection?: string) {
  root.querySelectorAll<HTMLDetailsElement>("details.pf-pop[open]").forEach((d) => {
    if (keepSection && d.dataset.section === keepSection) return;
    if (except && d.contains(except)) return;
    d.open = false;
    if (d.dataset.section) ctx.s.open[d.dataset.section] = false;
  });
  const comboWrap = document.getElementById("pf-jur-combo-wrap");
  const comboMenu = document.getElementById("pf-jur-combo-menu");
  if (comboMenu && !comboMenu.hidden && (!except || !comboWrap?.contains(except))) {
    setJurComboOpen(false);
  }
  const moreWrap = document.getElementById("pf-more-wrap");
  if (moreMenuEl && !moreMenuEl.hidden && (!except || !moreWrap?.contains(except))) {
    closeMoreMenu();
  }
}
document.addEventListener("click", (ev) => closePopovers(ev.target as Node, clickPopoverSections.get(ev)));
document.addEventListener("keydown", (ev) => {
  if (
    ev.key === "/" &&
    !ev.metaKey &&
    !ev.ctrlKey &&
    !ev.altKey &&
    !dialog.open &&
    !document.querySelector("dialog[open]") &&
    !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLSelectElement)
  ) {
    const combo = document.getElementById("pf-jur-combo") as HTMLInputElement | null;
    if (combo && combo.offsetParent !== null) {
      ev.preventDefault();
      combo.focus();
      setJurComboOpen(true);
      return;
    }
  }
  if (ev.key !== "Escape" || ev.defaultPrevented) return;
  const anyOtherDialogOpen = Boolean(
    document.querySelector<HTMLDialogElement>("dialog[open]")
  );
  if (dialog.open || anyOtherDialogOpen) return;
  const comboMenu = document.getElementById("pf-jur-combo-menu");
  if (comboMenu && !comboMenu.hidden) {
    setJurComboOpen(false);
    document.getElementById("pf-jur-combo")?.focus();
    ev.preventDefault();
    return;
  }
  if (moreMenuEl && !moreMenuEl.hidden) {
    closeMoreMenu();
    moreBtnEl?.focus();
    ev.preventDefault();
    return;
  }
  const openPopovers = root.querySelectorAll<HTMLDetailsElement>("details.pf-pop[open]");
  if (openPopovers.length > 0) {
    const d = (document.activeElement as HTMLElement | null)?.closest("details.pf-pop[open]");
    closePopovers();
    if (d) (d.querySelector("summary") as HTMLElement).focus();
    ev.preventDefault();
    return;
  }
  if (fullscreen.handleEscape({ dialogOpen: dialog.open, hasOpenPopover: false, defaultPrevented: ev.defaultPrevented })) {
    ev.preventDefault();
  }
});

// Print every section expanded, then put them back.
let printOpened: HTMLDetailsElement[] = [];
window.addEventListener("beforeprint", () => {
  printOpened = [...mainEl.querySelectorAll<HTMLDetailsElement>("details:not([open]):not(.pf-pop)")];
  printOpened.forEach((d) => (d.open = true));
});
window.addEventListener("afterprint", () => {
  printOpened.forEach((d) => (d.open = false));
  printOpened = [];
});

// Enter in the estimate form saves it.
dialog.addEventListener("submit", (ev) => {
  if ((ev.target as HTMLElement).id !== "pf-est-form") return;
  ev.preventDefault();
  saveEstimate();
});

const DIALOG_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getDialogFocusables(): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.hidden || el.closest("[hidden]")) return false;
    const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : undefined;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    return true;
  });
}

function captureOpenNoteDraft() {
  captureAnnotationDraft();
  if (annDlg.draftBody && !annDlg.draftBody.trim()) annDlg.draftBody = undefined;
  if (annDlg.draftAuthor && !annDlg.draftAuthor.trim()) annDlg.draftAuthor = undefined;
}

/** Cancels active inline note edit or reply input on Escape without closing the modal; preserves drafts. */
function handleDialogInlineEscape(): boolean {
  if (annDlg.editingId) {
    const editedId = annDlg.editingId;
    const editEl = document.getElementById(`pf-ann-edit-body-${editedId}`) as HTMLTextAreaElement | null;
    const orig = (ctx.s.annotations ?? []).find((a) => a.id === editedId)?.body ?? "";
    if (editEl && editEl.value.trim() !== orig.trim()) {
      if (!confirm("Discard your unsaved changes to this note?")) return true;
    }
    annDlg.editingId = undefined;
    annDlg.error = "";
    renderAnnotationsModal();
    dialog
      .querySelector<HTMLElement>(`[data-act="ann-edit-start"][data-v="${CSS.escape(editedId)}"]`)
      ?.focus({ preventScroll: true });
    return true;
  }
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement &&
    (active.id.startsWith("pf-rep-body-") || active.id.startsWith("pf-rep-author-"))
  ) {
    const id = active.id.replace(/^pf-rep-(?:body|author)-/, "");
    const authorEl = document.getElementById(`pf-rep-author-${id}`) as HTMLInputElement | null;
    const bodyEl = document.getElementById(`pf-rep-body-${id}`) as HTMLInputElement | null;
    if (bodyEl?.value.trim() && !confirm("Discard your unsaved reply draft?")) return true;
    if (authorEl) authorEl.value = "";
    if (bodyEl) bodyEl.value = "";
    dialog.querySelector<HTMLElement>('[data-act="dialog-close"]')?.focus({ preventScroll: true });
    return true;
  }
  const draftEl = document.getElementById("pf-ann-body") as HTMLTextAreaElement | null;
  if (draftEl && draftEl.value.trim().length > 0) {
    captureOpenNoteDraft();
    ctx.notesBarFeedback = "Unsaved note draft preserved. Reopen Notes to continue.";
    render();
  }
  return false;
}

dialog.addEventListener("close", () => {
  captureOpenNoteDraft();
  annDlg.editingId = undefined;
  const wasNotesModal = Boolean(ctx.tips?.notesModalOpen);
  if (ctx.tips) ctx.tips.notesModalOpen = false;
  if (wasNotesModal && ctx.cat) {
    render({ skipSave: true });
  }
  syncFloatingToolbarTip();
  const opener = lastDialogOpener;
  lastDialogOpener = null;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
});

dialog.addEventListener("cancel", (ev) => {
  if (handleDialogInlineEscape()) {
    ev.preventDefault();
  }
});

dialog.addEventListener("keydown", (ev) => {
  if (!dialog.open) return;

  // Focus trap: Tab / Shift+Tab cycles strictly inside the active dialog.
  if (ev.key === "Tab") {
    const focusables = getDialogFocusables();
    if (focusables.length === 0) {
      ev.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (ev.shiftKey) {
      if (!active || active === first || !dialog.contains(active)) {
        ev.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialog.contains(active)) {
      ev.preventDefault();
      first.focus();
    }
    return;
  }

  // Consistent Escape: cancel Edit or Reply first without closing the modal; second Escape closes modal without exiting fullscreen.
  if (ev.key === "Escape") {
    ev.stopPropagation();
    if (handleDialogInlineEscape()) {
      ev.preventDefault();
    }
    return;
  }

  // Cmd+Enter / Ctrl+Enter submits Add Note, Save Edit, or Add Reply.
  if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    const editForm = target.closest(".pf-ann-edit-form");
    if (editForm) {
      const saveBtn = editForm.querySelector<HTMLElement>('[data-act="ann-edit-save"]');
      if (saveBtn) {
        ev.preventDefault();
        act(saveBtn, ev);
      }
      return;
    }
    const replyRow = target.closest(".pf-ann-reply-row");
    if (replyRow) {
      const replyBtn = replyRow.querySelector<HTMLElement>('[data-act="ann-reply"]');
      if (replyBtn) {
        ev.preventDefault();
        act(replyBtn, ev);
      }
      return;
    }
    const addFieldset = target.closest(".pf-ann-add");
    if (addFieldset) {
      const addBtn = addFieldset.querySelector<HTMLElement>('[data-act="ann-add"]');
      if (addBtn) {
        ev.preventDefault();
        act(addBtn, ev);
      }
    }
  }
});

let downOnBackdrop = false;
dialog.addEventListener("mousedown", (ev) => (downOnBackdrop = ev.target === dialog));
dialog.addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (el) {
    if (el.tagName === "INPUT" || el.tagName === "SELECT") return;
    ev.preventDefault();
    act(el, ev);
  } else if (ev.target === dialog && downOnBackdrop) dialog.close();
});
dialog.addEventListener("change", (ev) => {
  const rawTarget = ev.target as HTMLElement | null;
  if (rawTarget?.id === "pf-ann-vis") {
    annDlg.draftVisibility = (rawTarget as HTMLSelectElement).value as AnnotationVisibility;
    if (dismissTip(ctx, "notes-annotation")) {
      dialogBody.querySelector<HTMLElement>(".pf-qt-slot-notes")?.remove();
    }
    return;
  }
  const el = rawTarget?.closest<HTMLElement>("[data-act]");
  if (el && (el.tagName === "INPUT" || el.tagName === "SELECT")) act(el, ev);
});

async function hydrateFromLocationHash(triggerRecompute: boolean): Promise<boolean> {
  const rawHash = location.hash;
  if (!rawHash.startsWith("#plan=") || !ctx.cat) return false;
  let loaded = false;
  try {
    if (!rawHash.startsWith(SHARE_URL_PREFIX)) {
      throw new Error("Unsupported or damaged #plan= link format.");
    }
    const sharedBundle = await decodePlanFromFragment(rawHash);
    const shouldLoad =
      !hasNonEmptyBrowserState(ctx.s) ||
      confirm("Load the shared plan from this URL? Your current browser settings will be replaced.");
    if (shouldLoad) {
      if (hasNonEmptyBrowserState(ctx.s)) {
        const saved = savePreviousPlanRecovery(ctx.s, "Before opening shared link");
        if (saved) previousPlanRecovery = saved;
      }
      ctx.whatIf = undefined;
      ctx.s = applyPlanBundleToState(sharedBundle, ctx.s);
      clearTransientPlanBanners(true);
      ctx.compare = { rows: [], stale: false, saved: ctx.s.savedComparisons ? [...ctx.s.savedComparisons] : [] };
      syncISAForRO(ctx.s);
      ctx.s.offices = ctx.s.offices.filter((o) => ctx.cat.feeOffices.includes(o));
      ctx.s.muted = ctx.s.muted.filter((o) => ctx.s.offices.includes(o));
      reconcileEPStatesWithOffices(ctx.s);
      ctx.shareError = undefined;
      ctx.notesBarFeedback = `Loaded shared plan (${sharedBundle.annotations.length} shared note${sharedBundle.annotations.length === 1 ? "" : "s"}).`;
      loaded = true;
    }
    history.replaceState(null, "", location.pathname + location.search);
    if (triggerRecompute) recompute();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message.trim() : String(err ?? "").trim();
    ctx.shareError = rawMsg || "The shared plan link is damaged or incomplete.";
    statusEl.textContent = `Could not decode #plan= link: ${ctx.shareError}`;
    if (triggerRecompute) render();
  }
  return loaded;
}

window.addEventListener("hashchange", () => {
  void hydrateFromLocationHash(true);
});

window.addEventListener("storage", (ev) => {
  if (ev.key !== STORAGE_KEY || !ctx.cat) return;
  if (ev.newValue && ev.newValue === lastSavedStateJSON) return;
  ctx.storageConflict = true;
  render({ skipSave: true });
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    refreshTodayIfChanged(true);
    if (checkExternalStorageChange()) render({ skipSave: true });
  }
});
window.addEventListener("focus", () => {
  refreshTodayIfChanged(true);
  if (checkExternalStorageChange()) render({ skipSave: true });
});

// ---------------------------------------------------------------------------
// Start

(async () => {
  try {
    const [cat, data] = await Promise.all([buildCatalog(), loadEngineData(getJSON)]);
    const failedOffices = cat.feeOffices.filter((o) => !data.offices.fees.includes(o));
    if (failedOffices.length > 0) {
      cat.feeOffices = [...data.offices.fees];
      ctx.dataLoadWarnings = failedOffices;
    }
    cat.holidayTable = data.deadlineHolidays;
    ctx.cat = cat;
    bundled = data;
    engine = data;
    initRulesUI(
      {
        ctx: () => ctx,
        base: () => bundled,
        data: () => engine,
        rates: () => Object.fromEntries(Object.entries(ctx.rates).map(([k, r]) => [k.split("/")[0], r.rate])),
        update: (fn) => update(fn),
        download,
        attorneyDefaults: () => ctx.cat.attorneyDefaults as never,
        openModal: openDialogModal,
      },
      dialog,
      dialogBody,
    );
    // Saved ISA must belong to the saved receiving office.
    syncISAForRO(ctx.s);
    ctx.s.offices = ctx.s.offices.filter((o) => cat.feeOffices.includes(o));
    reconcileEPStatesWithOffices(ctx.s);
    const hydratedFromHash = await hydrateFromLocationHash(false);
    // Seed initial browser history state so Back returns cleanly between tabs (N31).
    if (typeof history !== "undefined" && typeof history.replaceState === "function") {
      try {
        history.replaceState({ pfMode: ctx.s.mode }, "", location.pathname + location.search + location.hash);
      } catch {
        /* ignore */
      }
    }
    // Skip persisting untouched cold defaults so tomorrow's rollover never triggers a false restored banner.
    const shouldSkipColdSave = !hydratedFromHash && !initialLoad.restoredNonDefault && !initialLoad.sanitizedNotice && lastSavedStateJSON === undefined;
    recompute({ skipSave: shouldSkipColdSave });
    registerWebMCPTools({
      getCtx: () => ctx,
      getEngineData: () => engine,
      buildRates: () => buildRates(),
      stageDateShiftPreview,
    });
  } catch (e) {
    mainEl.innerHTML = `<div class="pf-callout error" role="alert">The tool could not load its data: ${esc(e instanceof Error ? e.message : String(e))}. Reload the page to try again.</div>`;
  } finally {
    root.removeAttribute("aria-busy");
  }
})();

