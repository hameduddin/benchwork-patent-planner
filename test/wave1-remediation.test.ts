// Wave 1 regression & acceptance tests (W1-M4) covering:
// - UX-01: reset-inputs-only unified Share-Safe policy sync across Summary & Notes exports
// - WEB-01: Deadlines JSON/CSV/MD Share-Safe export excludes filtered-out markers & strips marker.note
// - WEB-02: Scenario summary in Share-Safe mode never leaks custom quote overrides
// - WEB-03: encodePlanBundle(..., false) strips private annotations, overrides, marker notes & derives shareSafe
// - WEB-06: applyPlanBundleToState replaces savedComparisons with [] (no inheritance)
// - WEB-12: Markdown office totals emit all native currencies & emit converted total only on complete FX
// - WEB-15: Unique planId per defaultState() and buildExampleState(); merge preview mismatch & separate-plan action
// - UX-02: Previous plan recovery save/load/clear round-trip across simulated reload

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

import * as engine from "../src/engine/index.ts";
import {
  defaultAnnotationsDialogState,
  renderAnnotationsDialog,
} from "../src/ui/annotations.ts";
import { officeLabel, officeName, type Catalog, type Ctx } from "../src/ui/ctx.ts";
import { prettyDate } from "../src/ui/dates.ts";
import { visibleItems } from "../src/ui/deadlines.ts";
import { EXAMPLE_PLANS, buildExampleState } from "../src/ui/examples.ts";
import { formatMinor } from "../src/ui/money.ts";
import { countEdits } from "../src/ui/rules.ts";
import * as uiState from "../src/ui/state.ts";
import {
  buildSummaryOutputForState,
  defaultSummaryDialogState,
} from "../src/ui/summary.ts";
import type { DeadlinesReport, FeeSourceEntry, PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, "..");
const dataDir = join(rootDir, "public/data");
const data = await engine.loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = engine.buildEPMembership(data.officialReferences);

function makeCatalog(): Catalog {
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of data.feeSources.sources) {
    sources[src.office] = src as unknown as FeeSourceEntry;
  }
  return {
    sources,
    feeOffices: data.offices.fees,
    regions: [],
    isas: {},
    upStates: [...epMembership.unitaryPatentStates],
    epcStates: [...epMembership.contractingStates],
    epMembership,
    presets: data.presets,
    mapCoverage: data.mapCoverage,
    graceRules: [],
    entities: { US: ["large", "small", "micro"], CA: ["standard", "small"], EP: ["standard"] },
    attorneyDefaults: {},
    dataAsOf: "2026-12-22",
  };
}

function createMainHandlerHarness(asOf = "2026-12-22") {
  const mainSourceText = readFileSync(join(rootDir, "src/ui/main.ts"), "utf8");
  const srcFile = ts.createSourceFile("main.ts", mainSourceText, ts.ScriptTarget.Latest, true);
  const targetNames = [
    "act",
    "setUnifiedShareSafe",
    "buildSummaryContext",
    "computeCompareRowsForState",
    "exportFile",
    "exportPlanBundleAction",
    "exportNotesFileAction",
    "DISCLAIMER_TEXT",
    "csvCell",
    "csv",
    "disclaimer",
    "nowISOSeconds",
  ];
  const extracted = srcFile.statements
    .filter((stmt) => {
      if ("name" in stmt && stmt.name && "text" in stmt.name) {
        return targetNames.includes((stmt.name as ts.Identifier).text);
      }
      if (ts.isVariableStatement(stmt)) {
        const declName = stmt.declarationList.declarations[0]?.name;
        if (declName && ts.isIdentifier(declName)) {
          return targetNames.includes(declName.text);
        }
      }
      return false;
    })
    .map((stmt) => stmt.getText(srcFile))
    .join("\n");

  const s = uiState.defaultState();
  const cat = makeCatalog();
  const ctx: Ctx = {
    s,
    cat,
    asOf,
    fx: { fetched: {}, errors: {}, loading: false },
    rates: {},
    compare: { rows: [], stale: false, saved: [] },
    shareSafeExport: true,
  };
  const downloads: { name: string; type: string; text: string }[] = [];
  const toasts: string[] = [];
  const noop = () => {};

  const env: Record<string, unknown> = {
    ...uiState,
    ...engine,
    ctx,
    engine: data,
    structuredClone,
    defaultSummaryDialogState,
    defaultAnnotationsDialogState,
    formatMinor,
    prettyDate,
    officeLabel,
    officeName,
    countEdits,
    visibleItems,
    summaryDlg: defaultSummaryDialogState(),
    annDlg: defaultAnnotationsDialogState(),
    summaryFeedback: "",
    compareUsedCustomQuotes: false,
    dialog: { open: false, close: noop },
    statusEl: { textContent: "" },
    lastSavedStateJSON: undefined,
    captureUndoSnapshot: noop,
    renderSummaryModal: noop,
    renderAnnotationsModal: noop,
    render: noop,
    ensureTipsSession: () => ({}),
    recompute: noop,
    showToast: (msg: string) => toasts.push(msg),
    download: (name: string, type: string, text: string) => downloads.push({ name, type, text }),
    reportShareOrExportError: (_target: string, _prefix: string, err: unknown) => {
      throw err;
    },
  };

  vm.runInNewContext(ts.transpile(extracted, { target: ts.ScriptTarget.ES2022 }), env);
  return {
    env,
    ctx,
    downloads,
    toasts,
    act: (actName: string, v = "", checked = false) =>
      (env.act as (el: unknown, ev: unknown) => void)({ dataset: { act: actName, v }, checked }, {}),
    exportFile: (fmt: string, target = "summary") =>
      (env.exportFile as (fmt: string, target?: string) => boolean)(fmt, target),
    buildSummaryContext: (shareSafe?: boolean) =>
      (env.buildSummaryContext as (shareSafe?: boolean) => ReturnType<typeof buildSummaryOutputForState>)(shareSafe),
    computeCompareRowsForState: (st: uiState.State) =>
      (env.computeCompareRowsForState as (st: uiState.State) => NonNullable<Ctx["compare"]>["rows"])(st),
  };
}

test("UX-01: reset-inputs-only synchronizes Share-Safe policy across Summary preview, Notes & Plan exports, and labels", () => {
  const h = createMainHandlerHarness();
  const s = h.ctx.s;
  s.offices = ["US"];
  s.target = "USD";
  s.attorney = true;
  s.attorneyOverrides = { US: { currency: "USD", firstFiling: 1234567 } };
  s.translation = true;
  s.translationOverrides = { EP: { currency: "EUR", ratePer1000Words: 98765 } };
  s.notes = [
    {
      id: "note:priv_marker",
      title: "Filing Milestone",
      start: "2026-12-22",
      color: "#6366f1",
      note: "PRIVATE_MARKER_SENTINEL",
    },
  ];
  s.annotations = [
    {
      id: "ann_priv_1",
      anchor: "general:plan",
      visibility: "private",
      status: "open",
      body: "PRIVATE_NOTE_SENTINEL",
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
    {
      id: "ann_shared_1",
      anchor: "general:plan",
      visibility: "shared",
      status: "question",
      body: "SHARED_NOTE_SENTINEL",
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
  ];

  // Toggle Share-Safe OFF before resetting inputs
  h.act("sum-sharesafe", "", false);
  assert.equal((h.env.summaryDlg as { shareSafe: boolean }).shareSafe, false);
  assert.equal((h.env.annDlg as { shareSafeExport: boolean }).shareSafeExport, false);
  assert.equal(h.ctx.shareSafeExport, false);

  // reset-inputs-only must restore unified Share-Safe = true while keeping saved notes/markers
  h.act("reset-inputs-only");
  const summaryDlg = h.env.summaryDlg as ReturnType<typeof defaultSummaryDialogState>;
  const annDlg = h.env.annDlg as ReturnType<typeof defaultAnnotationsDialogState>;
  assert.equal(summaryDlg.shareSafe, true);
  assert.equal(annDlg.shareSafeExport, true);
  assert.equal(h.ctx.shareSafeExport, true);

  // Recompute plan/summary context after reset (and seed overrides again to verify policy strips them)
  h.ctx.s.attorney = true;
  h.ctx.s.attorneyOverrides = { US: { currency: "USD", firstFiling: 1234567 } };
  h.ctx.plan = engine.planFees(
    uiState.planParams(h.ctx.s, h.ctx.asOf, {}, epMembership) as never,
    data,
  ) as unknown as PlanReport;

  // Summary preview agrees with Share-Safe policy (strips private note & custom quote)
  const summaryInput = h.buildSummaryContext();
  const execPreview = buildSummaryOutputForState(summaryDlg, summaryInput as never);
  assert.equal(execPreview.plainText.includes("PRIVATE_NOTE_SENTINEL"), false);
  assert.equal(execPreview.plainText.includes("12,345.67"), false);
  const openItemsPreview = buildSummaryOutputForState(
    { ...summaryDlg, topic: "open-items" },
    summaryInput as never,
  );
  assert.equal(openItemsPreview.plainText.includes("PRIVATE_NOTE_SENTINEL"), false);
  assert.equal(openItemsPreview.plainText.includes("SHARED_NOTE_SENTINEL"), true);

  // Export .ptplan.json & .ptnotes.json via summary action & verify bytes + confirmation labels
  h.act("sum-export", "ptplan");
  const planExport = h.downloads.at(-1)!;
  const planFeedback = String(h.env.summaryFeedback);
  assert.match(planExport.name, /\.ptplan\.json$/);
  assert.equal(planExport.text.includes("PRIVATE_NOTE_SENTINEL"), false);
  assert.equal(planExport.text.includes("PRIVATE_MARKER_SENTINEL"), false);
  assert.equal(planExport.text.includes("1234567"), false);
  assert.equal(planExport.text.includes("SHARED_NOTE_SENTINEL"), true);
  assert.equal(JSON.parse(planExport.text).shareSafe, true);
  assert.match(planFeedback, /Share-Safe/i);

  h.act("sum-export", "ptnotes");
  const notesExport = h.downloads.at(-1)!;
  const notesFeedback = String(h.env.summaryFeedback);
  assert.match(notesExport.name, /\.ptnotes\.json$/);
  assert.equal(notesExport.text.includes("PRIVATE_NOTE_SENTINEL"), false);
  assert.equal(notesExport.text.includes("SHARED_NOTE_SENTINEL"), true);
  assert.equal(JSON.parse(notesExport.text).shareSafe, true);
  assert.match(notesFeedback, /Share-Safe/i);
});

test("WEB-01: Deadlines JSON/CSV/MD Share-Safe export excludes filtered-out markers & strips marker.note; full backup retains them", () => {
  const h = createMainHandlerHarness();
  const s = h.ctx.s;
  s.mode = "deadlines";
  s.offices = ["US"];
  s.directFiling = { on: true, value: "2026-12-22" };
  s.notes = [
    {
      id: "note:visible_marker",
      title: "Visible Board Gate",
      start: "2027-03-15",
      color: "#6366f1",
      note: "PRIVATE_VISIBLE_MARKER_NOTE",
    },
  ];
  h.ctx.dl = engine.computeDeadlines(
    uiState.deadlineParams(s, h.ctx.asOf, {}, epMembership) as never,
    data,
  ) as unknown as DeadlinesReport;

  // 1) With customNotes filtered OUT -> marker excluded from JSON, CSV, and MD even in full backup
  s.dlTypes = s.dlTypes.filter((t) => t !== "customNotes");
  h.act("sum-sharesafe", "", false);
  assert.equal(h.exportFile("json", "summary"), true);
  const filteredJson = JSON.parse(h.downloads.at(-1)!.text);
  assert.equal(filteredJson.markers.length, 0);
  assert.equal(filteredJson.deadlines.some((d: { milestone: string }) => d.milestone === "Visible Board Gate"), false);
  assert.ok(filteredJson.deadlines.length > 0, "visible deadlines remain intact");

  assert.equal(h.exportFile("csv", "summary"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("Visible Board Gate"), false);

  assert.equal(h.exportFile("md", "summary"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("Visible Board Gate"), false);

  // 2) With customNotes visible + Share-Safe ON -> marker included, marker.note stripped, deadlines intact
  s.dlTypes = [...s.dlTypes, "customNotes"];
  h.act("sum-sharesafe", "", true);
  assert.equal(h.exportFile("json", "summary"), true);
  const safeJson = JSON.parse(h.downloads.at(-1)!.text);
  assert.equal(safeJson.shareSafe, true);
  assert.equal(safeJson.markers.length, 1);
  assert.equal(safeJson.markers[0].title, "Visible Board Gate");
  assert.equal(safeJson.markers[0].note, "");
  const safeRow = safeJson.deadlines.find((d: { milestone: string }) => d.milestone === "Visible Board Gate");
  assert.ok(safeRow);
  assert.equal(safeRow.detail, "");
  assert.equal(h.downloads.at(-1)!.text.includes("PRIVATE_VISIBLE_MARKER_NOTE"), false);

  assert.equal(h.exportFile("csv", "summary"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("Visible Board Gate"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("PRIVATE_VISIBLE_MARKER_NOTE"), false);

  assert.equal(h.exportFile("md", "summary"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("Visible Board Gate"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("PRIVATE_VISIBLE_MARKER_NOTE"), false);

  // 3) With customNotes visible + Full Backup (Share-Safe OFF) -> marker.note retained
  h.act("sum-sharesafe", "", false);
  assert.equal(h.exportFile("json", "summary"), true);
  const fullJson = JSON.parse(h.downloads.at(-1)!.text);
  assert.equal(fullJson.shareSafe, false);
  assert.equal(fullJson.markers[0].note, "PRIVATE_VISIBLE_MARKER_NOTE");

  assert.equal(h.exportFile("csv", "summary"), true);
  assert.equal(h.downloads.at(-1)!.text.includes("PRIVATE_VISIBLE_MARKER_NOTE"), true);
});

test("WEB-02: Scenario summary in Share-Safe mode never leaks custom quote overrides and matches clean baseline", () => {
  const cleanHarness = createMainHandlerHarness();
  cleanHarness.ctx.s.offices = ["US", "EP"];
  cleanHarness.ctx.s.target = "USD";
  cleanHarness.ctx.s.attorney = true;
  cleanHarness.ctx.s.translation = true;
  cleanHarness.ctx.rates = {
    "EUR/USD": { source: "manual", base: "EUR", quote: "USD", rate: "1.1", rateDate: "2026-12-22", kind: "manual" },
    "CAD/USD": { source: "manual", base: "CAD", quote: "USD", rate: "0.72", rateDate: "2026-12-22", kind: "manual" },
  };
  cleanHarness.ctx.s.manualRates = { EUR: "1.1", CAD: "0.72" };
  cleanHarness.ctx.plan = engine.planFees(
    uiState.planParams(cleanHarness.ctx.s, cleanHarness.ctx.asOf, cleanHarness.ctx.rates, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  cleanHarness.ctx.compare = {
    rows: cleanHarness.computeCompareRowsForState(cleanHarness.ctx.s),
    stale: false,
    saved: [],
  };

  const dirtyHarness = createMainHandlerHarness();
  dirtyHarness.ctx.s.offices = ["US", "EP"];
  dirtyHarness.ctx.s.target = "USD";
  dirtyHarness.ctx.s.attorney = true;
  dirtyHarness.ctx.s.translation = true;
  dirtyHarness.ctx.s.manualRates = { EUR: "1.1", CAD: "0.72" };
  dirtyHarness.ctx.rates = { ...cleanHarness.ctx.rates };
  dirtyHarness.ctx.s.attorneyOverrides = {
    US: { currency: "USD", firstFiling: 987_654_321 },
  };
  dirtyHarness.ctx.s.translationOverrides = {
    EP: { currency: "EUR", ratePer1000Words: 555_000 },
  };
  dirtyHarness.ctx.plan = engine.planFees(
    uiState.planParams(dirtyHarness.ctx.s, dirtyHarness.ctx.asOf, dirtyHarness.ctx.rates, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  dirtyHarness.ctx.compare = {
    rows: dirtyHarness.computeCompareRowsForState(dirtyHarness.ctx.s),
    stale: false,
    saved: [],
  };

  const cleanContext = dirtyHarness.buildSummaryContext.call(null, true);
  // Compare against cleanHarness Share-Safe context directly
  const cleanCtx = cleanHarness.buildSummaryContext(true);
  const dirtySafeCtx = dirtyHarness.buildSummaryContext(true);

  assert.ok((dirtySafeCtx as unknown as { scenarios: engine.FeesScenarioComparisonRow[] }).scenarios.length > 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify((dirtySafeCtx as unknown as { scenarios: engine.FeesScenarioComparisonRow[] }).scenarios)),
    JSON.parse(JSON.stringify((cleanCtx as unknown as { scenarios: engine.FeesScenarioComparisonRow[] }).scenarios)),
  );

  const safeDlg = { ...defaultSummaryDialogState(), topic: "scenarios" as const, shareSafe: true };
  const cleanSummary = buildSummaryOutputForState(safeDlg, cleanCtx as never);
  const dirtySafeSummary = buildSummaryOutputForState(safeDlg, dirtySafeCtx as never);
  assert.equal(dirtySafeSummary.markdown, cleanSummary.markdown);
  assert.equal(dirtySafeSummary.plainText.includes("9,876,543.21"), false);

  // Full backup (shareSafe = false) DOES include custom quote comparison numbers
  const fullDlg = { ...defaultSummaryDialogState(), topic: "scenarios" as const, shareSafe: false };
  const dirtyFullCtx = dirtyHarness.buildSummaryContext(false);
  const dirtyFullSummary = buildSummaryOutputForState(fullDlg, dirtyFullCtx as never);
  assert.notEqual(dirtyFullSummary.markdown, cleanSummary.markdown);
  void cleanContext;
});

test("WEB-03: encodePlanBundle strips private annotations, overrides, and marker notes and derives shareSafe strictly from final payload", () => {
  const s = uiState.defaultState();
  s.offices = ["US", "EP"];
  s.attorney = true;
  s.translation = true;
  s.attorneyOverrides = { US: { currency: "USD", firstFiling: 450_000 } };
  s.translationOverrides = { EP: { currency: "EUR", ratePer1000Words: 25_000 } };
  s.notes = [
    {
      id: "note:m1",
      title: "Board Gate",
      start: "2027-01-10",
      color: "#6366f1",
      note: "CONFIDENTIAL_MARKER_NOTE",
    },
  ];
  s.annotations = [
    {
      id: "a_shared",
      anchor: "general:plan",
      visibility: "shared",
      status: "open",
      body: "Public note",
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
    {
      id: "a_priv",
      anchor: "general:plan",
      visibility: "private",
      status: "open",
      body: "Private note",
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
  ];

  // Construct a full bundle (even deliberately lying with shareSafe: true)
  const fullBundle = uiState.stateToPlanBundle(s, "2026-12-22", [], true);
  fullBundle.shareSafe = true;

  // encodePlanBundle(..., false) strips all 4 private categories and sets shareSafe = true
  const safeJson = engine.encodePlanBundle(fullBundle, false);
  const decodedSafe = engine.decodePlanBundle(safeJson);
  assert.equal(decodedSafe.shareSafe, true);
  assert.deepEqual(decodedSafe.annotations.map((a) => a.id), ["a_shared"]);
  assert.deepEqual(decodedSafe.inputs.attorneyOverrides, {});
  assert.deepEqual(decodedSafe.inputs.translationRateOverrides, {});
  assert.equal(decodedSafe.customMarkers[0].note, "");

  // encodePlanBundle(..., true) derives shareSafe = false strictly from final payload even if input said true
  const fullJson = engine.encodePlanBundle(fullBundle, true);
  const decodedFull = engine.decodePlanBundle(fullJson);
  assert.equal(decodedFull.shareSafe, false);
  assert.equal(decodedFull.annotations.length, 2);
  assert.equal(decodedFull.inputs.attorneyOverrides.US?.firstFiling, 450_000);
  assert.equal(decodedFull.inputs.translationRateOverrides.EP?.ratePer1000Words, 25_000);
  assert.equal(decodedFull.customMarkers[0].note, "CONFIDENTIAL_MARKER_NOTE");

  // Even when only customMarkers[].note is non-empty, includePrivate=true derives shareSafe = false
  const markerOnlyBundle = engine.decodePlanBundle(safeJson);
  markerOnlyBundle.customMarkers[0].note = "Marker note only";
  markerOnlyBundle.shareSafe = true;
  const decodedMarkerOnly = engine.decodePlanBundle(engine.encodePlanBundle(markerOnlyBundle, true));
  assert.equal(decodedMarkerOnly.shareSafe, false);
});

test("WEB-06: applyPlanBundleToState with customScenarios: [] replaces savedComparisons with [] (no inheritance)", () => {
  const existing = uiState.defaultState();
  existing.savedComparisons = [
    {
      name: "Old Plan Scenario",
      offices: ["US", "JP"],
      base: "direct",
      ro: "WO.CA",
      isa: "CA",
      entity: "small",
      epMode: "up",
      epStates: ["DE", "FR"],
      officeRoutes: {},
      attorney: false,
      translation: false,
    },
  ];
  const incomingBundle = uiState.stateToPlanBundle(uiState.defaultState(), "2026-12-22", [], false);
  incomingBundle.customScenarios = [];

  const applied = uiState.applyPlanBundleToState(incomingBundle, existing);
  assert.deepEqual(applied.savedComparisons, []);
});

test("WEB-12: Markdown office totals emit all native-currency subtotals and emit converted total only when FX coverage is complete", () => {
  // 1) Foreign-only office (EP in EUR, target CAD): complete FX vs missing FX
  const h1 = createMainHandlerHarness();
  h1.ctx.s.offices = ["EP"];
  h1.ctx.s.target = "CAD";
  h1.ctx.s.attorney = false;
  h1.ctx.rates = {
    "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.5", rateDate: "2026-12-22", kind: "manual" },
  };
  h1.ctx.plan = engine.planFees(
    uiState.planParams(h1.ctx.s, h1.ctx.asOf, h1.ctx.rates, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  assert.equal(h1.exportFile("md", "summary"), true);
  const foreignCompleteMd = h1.downloads.at(-1)!.text;
  assert.match(foreignCompleteMd, /\*\*Total\*\* \| \| \| \*\*EUR [\d,.]+\*\* \(≈ CAD [\d,.]+\)/);

  // Missing FX -> native subtotal emitted, NO converted total
  h1.ctx.rates = {};
  h1.ctx.plan = engine.planFees(
    uiState.planParams(h1.ctx.s, h1.ctx.asOf, {}, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  assert.equal(h1.exportFile("md", "summary"), true);
  const foreignMissingMd = h1.downloads.at(-1)!.text;
  assert.match(foreignMissingMd, /\*\*Total\*\* \| \| \| \*\*EUR [\d,.]+\*\* \|/);
  assert.equal(foreignMissingMd.includes("≈ CAD"), false);

  // 2) Mixed-currency office (EP official EUR + custom USD attorney override, target CAD):
  // Complete FX -> emits EUR ... + USD ... (≈ CAD ...)
  // Partial missing FX (only EUR/CAD provided, USD missing) -> emits EUR ... + USD ... with NO ≈ CAD
  const h2 = createMainHandlerHarness();
  h2.act("sum-sharesafe", "", false);
  h2.ctx.s.offices = ["EP"];
  h2.ctx.s.target = "CAD";
  h2.ctx.s.attorney = true;
  h2.ctx.s.attorneyOverrides = { EP: { currency: "USD", firstFiling: 200_000 } };
  h2.ctx.rates = {
    "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.5", rateDate: "2026-12-22", kind: "manual" },
    "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.4", rateDate: "2026-12-22", kind: "manual" },
  };
  h2.ctx.plan = engine.planFees(
    uiState.planParams(h2.ctx.s, h2.ctx.asOf, h2.ctx.rates, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  assert.equal(h2.exportFile("md", "summary"), true);
  const mixedCompleteMd = h2.downloads.at(-1)!.text;
  assert.match(mixedCompleteMd, /\*\*EUR [\d,.]+ \+ USD [\d,.]+\*\* \(≈ CAD [\d,.]+\)/);

  // Drop USD/CAD -> FX coverage incomplete
  h2.ctx.rates = {
    "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.5", rateDate: "2026-12-22", kind: "manual" },
  };
  h2.ctx.plan = engine.planFees(
    uiState.planParams(h2.ctx.s, h2.ctx.asOf, h2.ctx.rates, epMembership) as never,
    data,
  ) as unknown as PlanReport;
  assert.equal(h2.exportFile("md", "summary"), true);
  const mixedIncompleteMd = h2.downloads.at(-1)!.text;
  assert.match(mixedIncompleteMd, /\*\*EUR [\d,.]+ \+ USD [\d,.]+\*\* \|/);
  assert.equal(mixedIncompleteMd.includes("≈ CAD"), false);
});

test("WEB-15: Unique planId per defaultState() and buildExampleState(); merge preview highlights mismatches & separate-plan action", () => {
  const defaultIds = new Set([
    uiState.defaultState().planId,
    uiState.defaultState().planId,
    uiState.defaultState().planId,
  ]);
  assert.equal(defaultIds.size, 3);

  const starterIds = new Set<string>();
  for (const ex of EXAMPLE_PLANS) {
    const st = buildExampleState(ex.id);
    assert.ok(st?.planId);
    starterIds.add(st!.planId!);
  }
  assert.equal(starterIds.size, EXAMPLE_PLANS.length);

  const current = uiState.defaultState();
  const incoming = uiState.stateToPlanBundle(buildExampleState("startup-pct")!, "2026-12-22", [], false);
  assert.notEqual(incoming.planId, current.planId);

  const preview = engine.previewAnnotationMerge([], incoming.annotations, [], []);
  const dlg = {
    ...defaultAnnotationsDialogState(),
    pendingImport: {
      kind: "ptplan" as const,
      fileName: "other.ptplan.json",
      bundle: incoming,
      preview,
      resolutions: {},
    },
  };
  const mismatchHtml = renderAnnotationsDialog(current, dlg);
  assert.match(mismatchHtml, /data-testid="merge-plan-id-compare"/);
  assert.match(mismatchHtml, /data-testid="merge-plan-id-mismatch"/);
  assert.match(mismatchHtml, /Different plan ID/);
  assert.match(mismatchHtml, /data-act="ann-import-open-separate"/);

  // Matching planId does not emit mismatch warning
  const sameIncoming = { ...incoming, planId: current.planId! };
  const samePreview = engine.previewAnnotationMerge([], sameIncoming.annotations, [], []);
  const sameHtml = renderAnnotationsDialog(current, {
    ...dlg,
    pendingImport: { ...dlg.pendingImport, bundle: sameIncoming, preview: samePreview },
  });
  assert.equal(sameHtml.includes('data-testid="merge-plan-id-mismatch"'), false);
  assert.match(sameHtml, /Same plan ID/);
});

test("UX-02: savePreviousPlanRecovery / loadPreviousPlanRecovery / clearPreviousPlanRecovery round-trip across simulated reload", () => {
  const store = new Map<string, string>();
  const origLS = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  try {
    const custom = uiState.defaultState();
    custom.offices = ["US", "JP", "KR"];
    custom.base = "pct";
    custom.claims = 37;
    custom.target = "EUR";
    const originalPlanId = custom.planId;

    const saved = uiState.savePreviousPlanRecovery(custom, "Loaded starter example", "2026-12-22T12:00:00Z");
    assert.ok(saved);
    assert.ok(store.has(uiState.PREVIOUS_PLAN_STORAGE_KEY));

    // Simulate reload by loading straight from localStorage into a fresh migrated state
    const reloaded = uiState.loadPreviousPlanRecovery();
    assert.ok(reloaded);
    assert.equal(reloaded!.reason, "Loaded starter example");
    assert.equal(reloaded!.savedAt, "2026-12-22T12:00:00Z");
    assert.deepEqual(reloaded!.state.offices, ["US", "JP", "KR"]);
    assert.equal(reloaded!.state.base, "pct");
    assert.equal(reloaded!.state.claims, 37);
    assert.equal(reloaded!.state.target, "EUR");
    assert.equal(reloaded!.state.planId, originalPlanId);

    uiState.clearPreviousPlanRecovery();
    assert.equal(uiState.loadPreviousPlanRecovery(), undefined);
    assert.equal(store.has(uiState.PREVIOUS_PLAN_STORAGE_KEY), false);
  } finally {
    if (origLS === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage: Storage }).localStorage = origLS;
    }
  }
});

test("WEB-02 (Gate 2): Share-Safe strategy summary omits custom overrides from EP Post-Grant Options", () => {
  const cleanHarness = createMainHandlerHarness();
  cleanHarness.ctx.s.offices = ["US", "EP"];
  cleanHarness.ctx.s.target = "USD";
  cleanHarness.ctx.s.attorney = true;
  cleanHarness.ctx.s.translation = true;
  cleanHarness.ctx.s.manualRates = { EUR: "1.1", CAD: "0.72" };
  cleanHarness.ctx.rates = {
    "EUR/USD": { source: "manual", base: "EUR", quote: "USD", rate: "1.1", rateDate: "2026-12-22", kind: "manual" },
    "CAD/USD": { source: "manual", base: "CAD", quote: "USD", rate: "0.72", rateDate: "2026-12-22", kind: "manual" },
  };
  const cleanParams = uiState.planParams(
    cleanHarness.ctx.s,
    cleanHarness.ctx.asOf,
    cleanHarness.ctx.rates,
    epMembership,
  ) as unknown as engine.UnifiedFeePlanParams;
  const cleanGuidance = uiState.epPathGuidanceFor(cleanHarness.ctx.s, epMembership, undefined, cleanHarness.ctx.asOf);
  cleanHarness.ctx.plan = engine.planFees(cleanParams as never, data) as unknown as PlanReport;
  cleanHarness.ctx.epGuidance = cleanGuidance;
  cleanHarness.ctx.epRoutes = engine.computeEPRouteEstimates(engine.planFees, cleanParams, cleanGuidance, data);

  const dirtyHarness = createMainHandlerHarness();
  dirtyHarness.ctx.s.offices = ["US", "EP"];
  dirtyHarness.ctx.s.target = "USD";
  dirtyHarness.ctx.s.attorney = true;
  dirtyHarness.ctx.s.translation = true;
  dirtyHarness.ctx.s.manualRates = { EUR: "1.1", CAD: "0.72" };
  dirtyHarness.ctx.rates = { ...cleanHarness.ctx.rates };
  dirtyHarness.ctx.s.attorneyOverrides = {
    US: { currency: "USD", firstFiling: 987_654_321 },
    EP: { currency: "USD", grant: 888_888_88 },
  };
  dirtyHarness.ctx.s.translationOverrides = {
    EP: { currency: "EUR", ratePer1000Words: 555_000 },
  };
  const dirtyParams = uiState.planParams(
    dirtyHarness.ctx.s,
    dirtyHarness.ctx.asOf,
    dirtyHarness.ctx.rates,
    epMembership,
  ) as unknown as engine.UnifiedFeePlanParams;
  const dirtyGuidance = uiState.epPathGuidanceFor(dirtyHarness.ctx.s, epMembership, undefined, dirtyHarness.ctx.asOf);
  dirtyHarness.ctx.plan = engine.planFees(dirtyParams as never, data) as unknown as PlanReport;
  dirtyHarness.ctx.epGuidance = dirtyGuidance;
  dirtyHarness.ctx.epRoutes = engine.computeEPRouteEstimates(engine.planFees, dirtyParams, dirtyGuidance, data);

  const strategyDlg = { ...defaultSummaryDialogState(), topic: "strategy" as const, shareSafe: true };
  const cleanCtx = cleanHarness.buildSummaryContext(true);
  const dirtySafeCtx = dirtyHarness.buildSummaryContext(true);

  const cleanOut = buildSummaryOutputForState(strategyDlg, cleanCtx as never);
  const dirtySafeOut = buildSummaryOutputForState(strategyDlg, dirtySafeCtx as never);

  assert.match(cleanOut.markdown, /## EP Post-Grant Options/);
  assert.equal(dirtySafeOut.markdown, cleanOut.markdown);
  assert.equal(dirtySafeOut.plainText.includes("8,888,888.88"), false);
  assert.equal(dirtySafeOut.plainText.includes("9,876,543.21"), false);

  // Full Backup (shareSafe: false) retains custom override figures in strategy summary
  const fullDlg = { ...strategyDlg, shareSafe: false };
  const dirtyFullCtx = dirtyHarness.buildSummaryContext(false);
  const dirtyFullOut = buildSummaryOutputForState(fullDlg, dirtyFullCtx as never);
  assert.notEqual(dirtyFullOut.markdown, cleanOut.markdown);
});

test("Gate 2: buildReviewPacketHTML Full Backup with custom attorneyOverrides renders Full Backup and mixed-currency office row", () => {
  const s = uiState.defaultState();
  s.offices = ["EP"];
  s.target = "CAD";
  s.attorney = true;
  s.attorneyOverrides = { EP: { currency: "USD", firstFiling: 200_000 } };
  s.annotations = [
    {
      id: "ann_shared_only",
      anchor: "general:plan",
      visibility: "shared",
      status: "open",
      body: "Shared review item",
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
  ];
  const rates: Record<string, engine.FXRate> = {
    "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.5", rateDate: "2026-12-22", kind: "manual" },
    "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.4", rateDate: "2026-12-22", kind: "manual" },
  };
  const plan = engine.planFees(
    uiState.planParams(s, "2026-12-22", rates, epMembership) as never,
    data,
  );
  const bundle = uiState.stateToPlanBundle(s, "2026-12-22", [], true);

  // Full Backup (includePrivate: true) with custom attorneyOverrides and zero private annotations
  // must render Full Backup badge + "shareSafe":false, NOT Share-Safe Mode.
  const packetHtml = engine.buildReviewPacketHTML(bundle, plan, undefined, { includePrivate: true });
  assert.match(packetHtml, /Full Backup \(Includes Private Items\)/);
  assert.match(packetHtml, /"shareSafe":false/);
  assert.equal(packetHtml.includes("Share-Safe Mode"), false);

  // Mixed-currency office row on both buildSummary and buildReviewPacketHTML renders EUR ... + USD ...
  assert.match(packetHtml, /EUR [\d,.]+ \+ USD [\d,.]+/);
  const summaryOut = engine.buildSummary({
    topic: "cost",
    format: "md",
    plan,
    includePrivate: true,
  });
  assert.match(summaryOut.markdown, /EUR [\d,.]+ \+ USD [\d,.]+/);
});
