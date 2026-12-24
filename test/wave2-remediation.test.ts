// Wave 2 regression & acceptance tests (W2-M4) covering:
// - WEB-04: Plan-scoped ICS UIDs across distinct planIds, stable UIDs on date move, legacy UIDs when planId omitted
// - WEB-05: Full SavedComparison / FeesScenarioBundleSpec fidelity & isLegacyIncomplete flag
// - WEB-07 & WEB-08: officeExamRequestDates & eventDates round-trip and evaluation parity
// - WEB-09: claimCount=501 & multipleDependentClaims=1 parity across UI state & evaluatePlanBundleReports
// - WEB-10: includedYears=[] parity across planParams->planFees and evaluatePlanBundleReports
// - WEB-11 & UX-05: Official-only exam request auto-paid selection & Requested-at-filing guard
// - WEB-13 & WEB-14: Explicit enabled dateSpecs flags & epTargetStates=[] / pure UP preservation
// - UX-11 & UX-12: manualRates/mutedOffices/officeOrder import reset+preservation & hybrid Direct+WO.* base preservation

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

import * as engine from "../src/engine/index.ts";
import { officeLabel, officeName, type Catalog, type Ctx } from "../src/ui/ctx.ts";
import { prettyDate } from "../src/ui/dates.ts";
import { visibleItems } from "../src/ui/deadlines.ts";
import { formatMinor } from "../src/ui/money.ts";
import { countEdits } from "../src/ui/rules.ts";
import { renderSidebar, setSidebarExamFeeHints } from "../src/ui/sidebar.ts";
import * as uiState from "../src/ui/state.ts";
import { buildCalendarICS, defaultSummaryDialogState } from "../src/ui/summary.ts";
import { defaultAnnotationsDialogState } from "../src/ui/annotations.ts";
import type { DeadlinesReport, FeeSourceEntry, PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, "..");
const dataDir = join(rootDir, "public/data");
const data = await engine.loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = engine.buildEPMembership(data.officialReferences);

function extractICSUIDs(ics: string): string[] {
  return [...ics.matchAll(/^UID:([^\r\n]+)/gm)].map((m) => m[1]);
}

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
    examRequestOffices: engine.officesWithExamRequestDeadline(data.deadlineRules),
    dataAsOf: "2026-12-22",
  };
}

function createMainExamHarness(asOf = "2026-12-22") {
  const mainSourceText = readFileSync(join(rootDir, "src/ui/main.ts"), "utf8");
  const srcFile = ts.createSourceFile("main.ts", mainSourceText, ts.ScriptTarget.Latest, true);
  const targetNames = [
    "act",
    "officialExamLinesForOffice",
    "setUnifiedShareSafe",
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
  const flashes: string[] = [];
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
    dialog: { open: false, close: noop },
    statusEl: { textContent: "" },
    lastSavedStateJSON: undefined,
    captureUndoSnapshot: noop,
    renderSummaryModal: noop,
    renderAnnotationsModal: noop,
    render: noop,
    ensureTipsSession: () => ({}),
    recompute: noop,
    update: (fn: (st: uiState.State) => void) => fn(ctx.s),
    flash: (_el: unknown, msg: string) => flashes.push(msg),
    showToast: (msg: string) => toasts.push(msg),
  };

  vm.runInNewContext(ts.transpile(extracted, { target: ts.ScriptTarget.ES2022 }), env);
  return {
    env,
    ctx,
    flashes,
    toasts,
    act: (actName: string, v = "", checked = false) =>
      (env.act as (el: unknown, ev: unknown) => void)(
        { dataset: { act: actName, v }, checked, closest: () => null },
        {},
      ),
    officialExamLinesForOffice: (st: uiState.State, office: string) =>
      (env.officialExamLinesForOffice as (st: uiState.State, office: string) => PlanReport["lines"])(st, office),
  };
}

test("WEB-04: Plan-scoped ICS UIDs prevent cross-plan collisions, remain stable on date move, and preserve legacy UIDs when planId omitted", () => {
  const s1 = uiState.defaultState();
  s1.planId = "plan_alpha_1";
  s1.offices = ["US", "CA", "EP"];
  s1.directFiling = { on: true, value: "2026-12-22" };
  s1.grant = { on: true, value: "2030-01-15" };

  const s2 = uiState.defaultState();
  s2.planId = "plan_beta_2";
  s2.offices = ["US", "CA", "EP"];
  s2.directFiling = { on: true, value: "2026-12-22" };
  s2.grant = { on: true, value: "2030-01-15" };

  const dl1 = engine.computeDeadlines(
    uiState.deadlineParams(s1, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const dl2 = engine.computeDeadlines(
    uiState.deadlineParams(s2, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const uids1 = extractICSUIDs(buildCalendarICS(dl1, "2026-12-22"));
  const uids2 = extractICSUIDs(buildCalendarICS(dl2, "2026-12-22"));

  assert.ok(uids1.length > 0);
  assert.equal(uids1.length, uids2.length);
  const overlap = uids1.filter((u) => new Set(uids2).has(u));
  assert.deepEqual(overlap, [], "distinct planIds must produce zero colliding ICS UIDs");

  // Moving a date within the same planId updates the event date while keeping identical UIDs
  const s1Moved = structuredClone(s1);
  s1Moved.directFiling = { on: true, value: "2026-12-29" };
  const dl1Moved = engine.computeDeadlines(
    uiState.deadlineParams(s1Moved, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const uids1Moved = extractICSUIDs(buildCalendarICS(dl1Moved, "2026-12-22"));
  assert.deepEqual(uids1Moved, uids1);

  // CLI renderICS without planId preserves legacy UID format
  const sNoPlan = structuredClone(s1);
  sNoPlan.planId = "";
  const dlLegacy = engine.computeDeadlines(
    uiState.deadlineParams(sNoPlan, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const legacyUIDs = extractICSUIDs(engine.renderDeadlinesICS(dlLegacy, "20261222T000000Z", {}));
  assert.equal(legacyUIDs.length, uids1.length);
  assert.equal(legacyUIDs.some((u) => new Set(uids1).has(u)), false);
});

test("WEB-05: SavedComparison / FeesScenarioBundleSpec round-trips full strategy settings, produces distinct totals, and flags isLegacyIncomplete", () => {
  const s = uiState.defaultState();
  s.offices = ["US", "EP"];
  s.base = "direct";
  s.entity = "standard";
  s.target = "USD";
  s.attorney = false;
  s.translation = false;
  s.savedComparisons = [
    {
      name: "PCT Small + Attorney + Translation",
      offices: ["US", "EP", "JP"],
      base: "pct",
      ro: "WO.CA",
      isa: "CA",
      entity: "small",
      epMode: "up",
      epStates: ["DE", "FR"],
      officeRoutes: { US: "pctNationalPhase", EP: "pctNationalPhase", JP: "pctNationalPhase" },
      attorney: true,
      translation: true,
    },
    {
      name: "Direct Micro Official Only",
      offices: ["US", "EP"],
      base: "direct",
      ro: "WO.CA",
      isa: "CA",
      entity: "micro",
      epMode: "classic",
      epStates: ["DE", "FR", "GB"],
      officeRoutes: { US: "direct", EP: "direct" },
      attorney: false,
      translation: false,
    },
  ];

  // Build bundle manually matching main.ts serialization of SavedComparisonBundle -> FeesScenarioBundleSpec
  const bundle = uiState.stateToPlanBundle(s, "2026-12-22", [], false);
  bundle.customScenarios = s.savedComparisons.map((b, i) => ({
    id: `saved_${i + 1}`,
    name: b.name,
    offices: [...b.offices],
    epStates: [...b.epStates],
    isCustom: true,
    baseRoute: b.base === "pct" ? "pctNationalPhase" : "direct",
    ro: b.ro,
    isa: b.isa,
    entityTier: b.entity,
    epMode: b.epMode,
    officeRoutes: { ...b.officeRoutes },
    includeAttorneyFees: b.attorney,
    includeTranslationFees: b.translation,
  }));

  const decoded = engine.decodePlanBundle(engine.encodePlanBundle(bundle, false));
  const restored = uiState.applyPlanBundleToState(decoded, uiState.defaultState());
  assert.equal(restored.savedComparisons?.length, 2);
  const sc0 = restored.savedComparisons![0];
  const sc1 = restored.savedComparisons![1];
  assert.equal(sc0.base, "pct");
  assert.equal(sc0.ro, "WO.CA");
  assert.equal(sc0.isa, "CA");
  assert.equal(sc0.entity, "small");
  assert.equal(sc0.epMode, "up");
  assert.equal(sc0.attorney, true);
  assert.equal(sc0.translation, true);
  assert.equal(sc0.isLegacyIncomplete, undefined);
  assert.equal(sc1.base, "direct");
  assert.equal(sc1.entity, "micro");
  assert.equal(sc1.epMode, "classic");

  // compareScenarios computes distinct totals matching each bundle's own strategy/attorney/translation settings
  const rates: Record<string, engine.FXRate> = {
    "EUR/USD": { source: "manual", base: "EUR", quote: "USD", rate: "1.1", rateDate: "2026-12-22", kind: "manual" },
    "GBP/USD": { source: "manual", base: "GBP", quote: "USD", rate: "1.27", rateDate: "2026-12-22", kind: "manual" },
    "CAD/USD": { source: "manual", base: "CAD", quote: "USD", rate: "0.72", rateDate: "2026-12-22", kind: "manual" },
    "JPY/USD": { source: "manual", base: "JPY", quote: "USD", rate: "0.0067", rateDate: "2026-12-22", kind: "manual" },
  };
  const baseParams = uiState.planParams(s, "2026-12-22", rates, epMembership) as unknown as engine.UnifiedFeePlanParams;
  const rows = engine.compareScenarios({
    bundles: decoded.customScenarios,
    baseParams,
    data,
    defaultEPStates: s.epStates,
    roPrefix: [],
  });
  assert.equal(rows.length, 2);
  assert.ok((rows[0].attorneyMinor ?? 0) > 0);
  assert.ok((rows[0].translationMinor ?? 0) > 0);
  assert.equal(rows[1].attorneyMinor, 0);
  assert.equal(rows[1].translationMinor, 0);
  assert.notEqual(rows[0].grandTotalMinor, rows[1].grandTotalMinor);

  // Legacy bundle missing per-scenario metadata sets isLegacyIncomplete = true
  const legacyBundle = structuredClone(decoded);
  legacyBundle.customScenarios = [{ id: "legacy_1", name: "Legacy Bundle", offices: ["US", "EP"], isCustom: true }];
  const legacyRestored = uiState.applyPlanBundleToState(legacyBundle, uiState.defaultState());
  assert.equal(legacyRestored.savedComparisons?.[0].isLegacyIncomplete, true);
});

test("WEB-07 & WEB-08: officeExamRequestDates & eventDates survive bundle round-trip and match evaluatePlanBundleReports", () => {
  const s = uiState.defaultState();
  s.offices = ["US", "CA"];
  s.directFiling = { on: true, value: "2026-12-22" };
  s.officeExamRequest = { CA: "2027-03-15" };
  s.eventDates = { "us.oaMailed": "2027-01-15" };

  const bundle = uiState.stateToPlanBundle(s, "2026-12-22", [], false);
  const decoded = engine.decodePlanBundle(engine.encodePlanBundle(bundle, false));
  assert.deepEqual(decoded.inputs.officeExamRequestDates, { CA: "2027-03-15" });
  assert.deepEqual(decoded.inputs.eventDates, { "us.oaMailed": "2027-01-15" });

  const restored = uiState.applyPlanBundleToState(decoded, uiState.defaultState());
  assert.deepEqual(restored.officeExamRequest, { CA: "2027-03-15" });
  assert.deepEqual(restored.eventDates, { "us.oaMailed": "2027-01-15" });

  const evaluated = engine.evaluatePlanBundleReports(decoded.inputs, data);
  const dlFromUI = engine.computeDeadlines(
    uiState.deadlineParams(restored, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const evalIDs = new Set(evaluated.deadlines!.milestones.map((m) => `${m.id}@${m.date}`));
  const uiIDs = new Set(dlFromUI.milestones.map((m) => `${m.id}@${m.date}`));
  assert.deepEqual(evalIDs, uiIDs);
  assert.ok(evalIDs.has("ca.examRequest@2027-03-15"));
  assert.ok(evaluated.deadlines!.milestones.some((m) => m.id === "us.oa.ssp"));
  assert.ok(evaluated.deadlines!.milestones.some((m) => m.id === "us.oa.hardWall"));
});

test("WEB-09: claimCount=501 and multipleDependentClaims=1 survive applyPlanBundleToState -> planParams -> planFees with exact cost equality", () => {
  const bundle = uiState.stateToPlanBundle(uiState.defaultState(), "2026-12-22", [], false);
  bundle.inputs.offices = ["US"];
  bundle.inputs.targetCurrency = "USD";
  bundle.inputs.claimCount = 501;
  bundle.inputs.independentCount = 4;
  bundle.inputs.multipleDependentClaims = 1;

  const decoded = engine.decodePlanBundle(engine.encodePlanBundle(bundle, false));
  const restored = uiState.applyPlanBundleToState(decoded, uiState.defaultState());
  assert.equal(restored.claims, 501);
  assert.equal(restored.mdc, 1);

  const uiReport = engine.planFees(
    uiState.planParams(restored, "2026-12-22", {}, epMembership) as never,
    data,
  );
  const evalReport = engine.evaluatePlanBundleReports(decoded.inputs, data).plan!;
  assert.equal(uiReport.grandTotalConvertedMinor, evalReport.grandTotalConvertedMinor);
  assert.deepEqual(
    uiReport.lines.map((l) => [l.id, l.amountMinor, l.included]),
    evalReport.lines.map((l) => [l.id, l.amountMinor, l.included]),
  );
});

test("WEB-10: includedYears=[] produces identical line IDs and minor-unit totals across planParams->planFees and evaluatePlanBundleReports", () => {
  const s = uiState.defaultState();
  s.offices = ["US", "EP"];
  s.target = "USD";
  s.years = [];

  const rates: Record<string, engine.FXRate> = {
    "EUR/USD": { source: "manual", base: "EUR", quote: "USD", rate: "1.1", rateDate: "2026-12-22", kind: "manual" },
  };
  const bundle = uiState.stateToPlanBundle(s, "2026-12-22", [], false);
  const decoded = engine.decodePlanBundle(engine.encodePlanBundle(bundle, false));
  assert.deepEqual(decoded.inputs.includedYears, []);

  const restored = uiState.applyPlanBundleToState(decoded, uiState.defaultState());
  assert.deepEqual(restored.years, []);

  const uiPlan = engine.planFees(
    uiState.planParams(restored, "2026-12-22", rates, epMembership) as never,
    data,
  );
  const evalPlan = engine.evaluatePlanBundleReports(decoded.inputs, data, rates).plan!;
  assert.equal(uiPlan.grandTotalConvertedMinor, evalPlan.grandTotalConvertedMinor);
  assert.deepEqual(
    uiPlan.lines.map((l) => [l.id, l.amountMinor, l.included]),
    evalPlan.lines.map((l) => [l.id, l.amountMinor, l.included]),
  );
});

test("WEB-11 & UX-05: Exam request auto-paid selects ONLY official examination fees across Fees & Deadlines and guards missing filing date", () => {
  // Check across both Fees and Deadlines modes
  for (const mode of ["fees", "deadlines"] as const) {
    const h = createMainExamHarness();
    h.ctx.s.mode = mode;
    h.ctx.s.offices = ["CA"];
    h.ctx.s.attorney = true;
    h.ctx.s.translation = true;
    h.ctx.s.directFiling = { on: true, value: "2026-12-22" };
    h.ctx.plan = engine.planFees(
      uiState.planParams(h.ctx.s, h.ctx.asOf, {}, epMembership) as never,
      data,
    ) as unknown as PlanReport;

    const officialLines = h.officialExamLinesForOffice(h.ctx.s, "CA");
    assert.ok(officialLines.length > 0);
    assert.equal(officialLines.every((l) => l.kind === "official" && l.stage === "examination"), true);

    h.act("office-exam-on", "CA", true);
    const paidSet = new Set(h.ctx.s.paidLines ?? []);
    assert.deepEqual([...paidSet], officialLines.map((l) => l.id));

    // Confirm attorney/translation examination lines are NEVER marked paid
    const fullPlan = engine.planFees(
      uiState.planParams(h.ctx.s, h.ctx.asOf, {}, epMembership) as never,
      data,
    );
    const nonOfficialExamLines = fullPlan.lines.filter(
      (l) => l.office === "CA" && l.stage === "examination" && l.kind !== "official",
    );
    assert.ok(nonOfficialExamLines.length > 0);
    for (const l of nonOfficialExamLines) {
      assert.equal(paidSet.has(l.id), false);
    }
  }

  // UX-05: Guard "Requested at filing" when no filing date exists
  const hNoFiling = createMainExamHarness();
  hNoFiling.ctx.s.offices = ["CA"];
  hNoFiling.ctx.s.directFiling = { on: false, value: "2026-12-22" };
  hNoFiling.ctx.s.pctFiling = { on: false, value: "2026-12-22" };
  hNoFiling.ctx.s.open.dates = true;
  hNoFiling.ctx.s.open.jur = true;

  setSidebarExamFeeHints({});
  const sidebarHtml = renderSidebar(hNoFiling.ctx);
  assert.match(sidebarHtml, /data-act="exam-at-filing"[^>]*disabled/);

  hNoFiling.act("exam-at-filing", "CA");
  assert.equal(hNoFiling.ctx.s.officeExamRequest?.CA, undefined);
  assert.ok(hNoFiling.flashes.some((m) => /filing date/i.test(m)));
});

test("WEB-13 & WEB-14: Explicit enabled dateSpecs survive route changes; epTargetStates=[] and pure UP ['IT','FR'] do not revert to defaults", () => {
  // WEB-13: Grant & Direct enabled flags persist explicitly in dateSpecs even when stages omit postGrant or route is PCT
  const s13 = uiState.defaultState();
  s13.base = "pct";
  s13.stages = ["firstFiling", "nationalPhase"];
  uiState.setFixedDateSpec(s13, "filing", true, "2026-05-01");
  s13.directFiling = { on: true, value: "2026-05-01" };
  uiState.setFixedDateSpec(s13, "grant", true, "2029-05-01");
  s13.grant = { on: true, value: "2029-05-01" };

  const bundle13 = uiState.stateToPlanBundle(s13, "2026-12-22", [], false);
  const decoded13 = engine.decodePlanBundle(engine.encodePlanBundle(bundle13, false));
  const restored13 = uiState.applyPlanBundleToState(decoded13, uiState.defaultState());
  assert.equal(restored13.directFiling.on, true);
  assert.equal(restored13.directFiling.value, "2026-05-01");
  assert.equal(restored13.grant.on, true);
  assert.equal(restored13.grant.value, "2029-05-01");

  // WEB-14a: epTargetStates = [] stays [] (never reverts to ['DE', 'FR', 'GB'])
  const s14Empty = uiState.defaultState();
  s14Empty.epMode = "undecided";
  s14Empty.epStates = [];
  const bundleEmpty = uiState.stateToPlanBundle(s14Empty, "2026-12-22", [], false);
  assert.deepEqual(bundleEmpty.epTargetStates, []);
  const decodedEmpty = engine.decodePlanBundle(engine.encodePlanBundle(bundleEmpty, false));
  const restoredEmpty = uiState.applyPlanBundleToState(decodedEmpty, uiState.defaultState());
  assert.deepEqual(restoredEmpty.epStates, []);

  // WEB-14b: pure UP with epStates=['IT','FR'] preserves ['IT','FR'] across round-trip
  const s14UP = uiState.defaultState();
  s14UP.epMode = "up";
  s14UP.epStates = ["IT", "FR"];
  const bundleUP = uiState.stateToPlanBundle(s14UP, "2026-12-22", [], false);
  assert.deepEqual(bundleUP.epTargetStates, ["IT", "FR"]);
  const decodedUP = engine.decodePlanBundle(engine.encodePlanBundle(bundleUP, false));
  const restoredUP = uiState.applyPlanBundleToState(decodedUP, uiState.defaultState());
  assert.equal(restoredUP.epMode, "up");
  assert.deepEqual(restoredUP.epStates, ["IT", "FR"]);
});

test("UX-11 & UX-12: Import clears stale manualRates and preserves manualRates/mutedOffices/officeOrder; hybrid Direct+WO.* preserves base='direct' & directFiling", () => {
  // UX-11
  const current = uiState.defaultState();
  current.manualRates = { JPY: "0.0099", GBP: "1.99" };

  const source = uiState.defaultState();
  source.offices = ["US", "EP", "CA"];
  source.muted = ["EP"];
  source.target = "CAD";
  source.manualRates = { EUR: "1.52" };

  const bundle11 = uiState.stateToPlanBundle(source, "2026-12-22", [], false);
  const decoded11 = engine.decodePlanBundle(engine.encodePlanBundle(bundle11, false));
  const restored11 = uiState.applyPlanBundleToState(decoded11, current);

  assert.deepEqual(restored11.manualRates, { EUR: "1.52" });
  assert.equal(restored11.manualRates.JPY, undefined);
  assert.deepEqual(restored11.muted, ["EP"]);
  assert.deepEqual(restored11.offices, ["US", "EP", "CA"]);

  // UX-12: Hybrid Direct base + WO.CA + CA pctNationalPhase preserves base === "direct" & directFiling date
  const hybrid = uiState.defaultState();
  hybrid.base = "direct";
  hybrid.ro = "WO.CA";
  hybrid.offices = ["WO.CA", "US", "CA"];
  hybrid.officeRoutes = { US: "direct", CA: "pctNationalPhase" };
  hybrid.directFiling = { on: true, value: "2026-12-22" };
  hybrid.pctFiling = { on: true, value: "2027-12-22" };

  const bundle12 = uiState.stateToPlanBundle(hybrid, "2026-12-22", [], false);
  assert.equal(bundle12.inputs.filingRoute, "direct");
  assert.equal(bundle12.inputs.filingDate, "2026-12-22");
  assert.equal(bundle12.inputs.pctFilingDate, "2027-12-22");
  assert.ok(bundle12.inputs.offices.includes("WO.CA"));

  const decoded12 = engine.decodePlanBundle(engine.encodePlanBundle(bundle12, false));
  const restored12 = uiState.applyPlanBundleToState(decoded12, uiState.defaultState());
  assert.equal(restored12.base, "direct");
  assert.equal(uiState.directFilingDate(restored12), "2026-12-22");
  assert.equal(uiState.pctFilingDate(restored12), "2027-12-22");
  assert.equal(uiState.routeFor(restored12, "US"), "direct");
  assert.equal(uiState.routeFor(restored12, "CA"), "pctNationalPhase");
});
