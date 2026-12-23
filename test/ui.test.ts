// Unit tests for UI logic: EPPathGuidance wiring, Romania 2024-09-01 cutoff,
// pre-2023-06-01 UP mode preservation, 40-state World Map + 6 ext/val states, DE searchRequested toggle,
// unverified schedule & holiday horizon banners, and PCT settled office-date controls.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildEPMembership,
  computeDeadlines,
  computeEPRouteEstimates,
  filingDateSources,
  loadEngineData,
  planFees,
  type UnifiedFeePlanParams,
} from "../src/engine/index.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import {
  buildCommandItems,
  filterCommands,
  isCommandPaletteShortcut,
  shouldHandleCommandPaletteShortcut,
  type CommandPaletteActions,
} from "../src/ui/commandPalette.ts";
import { defaultAnnotationsDialogState, renderAnnotationsDialog } from "../src/ui/annotations.ts";
import { renderDeadlines } from "../src/ui/deadlines.ts";
import { buildExampleState, EXAMPLE_PLANS } from "../src/ui/examples.ts";
import { lineGateKey, lineMatchesFeeFilter, renderFees } from "../src/ui/fees.ts";
import { coveredCountries, membershipSummary, renderMapCard, resolveState } from "../src/ui/map.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import { defaultSummaryDialogState, renderSummaryDialog } from "../src/ui/summary.ts";
import {
  ALL_TIP_IDS,
  QUICK_TIPS,
  TIPS_STORAGE_KEY,
  createTipsSessionState,
  dismissTip,
  loadDismissedTips,
  renderQuickTipCard,
  renderQuickTipIfActive,
  resetAllTips,
  resolveActiveTip,
  type TipId,
  type TipStorage,
} from "../src/ui/tips.ts";
import {
  PRESETS,
  applyPlanBundleToState,
  applyRelativeDateCascade,
  deadlineParams,
  defaultState,
  epGrantPath,
  epPathGuidanceFor,
  isMeaningfullyCustomized,
  migrateSavedState,
  offersSearchRequest,
  planParams,
  reconcileEPStatesWithOffices,
  reconcileStateEPMode,
  stateToPlanBundle,
  toggleEPState,
  type State,
} from "../src/ui/state.ts";
import type { DeadlinesReport, FeeSourceEntry, PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const engine = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = buildEPMembership(engine.officialReferences);

function makeCatalog(): Catalog {
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of engine.feeSources.sources) sources[src.office] = src as unknown as FeeSourceEntry;
  const entities: Record<string, string[]> = {};
  for (const o of engine.offices.fees) entities[o] = engine.feeSchedules[o]?.entities ?? [];
  const top = ["DE", "FR", "GB", "CH", "IT", "NL", "ES"];
  const epc = [...epMembership.contractingStates];
  return {
    sources,
    feeOffices: engine.offices.fees,
    regions: [...new Set(engine.feeSources.sources.map((x) => x.region))],
    isas: Object.fromEntries(engine.isaByRO.receivingOffices.map((r) => [r.receivingOffice, r.searchAuthorities])),
    upStates: [...epMembership.unitaryPatentStates].sort(),
    epcStates: [...top.filter((c) => epc.includes(c)), ...epc.filter((c) => !top.includes(c)).sort()],
    epMembership,
    presets: engine.presets,
    mapCoverage: engine.mapCoverage,
    graceRules: engine.gracePeriods.rules as unknown as Catalog["graceRules"],
    entities,
    attorneyDefaults: {},
    dataAsOf: "2026-12-13",
  };
}

const cat = makeCatalog();

function makeCtx(s: State, asOf = "2026-06-01"): Ctx {
  const rates: Record<string, { base: string; quote: string; rate: string; rateDate: string; source: string; kind: "manual" }> = {};
  for (const [base, rate] of Object.entries(s.manualRates ?? {})) {
    rates[base] = { base, quote: s.target, rate, rateDate: asOf, source: "manual", kind: "manual" };
  }
  const epGuidance = epPathGuidanceFor(s, epMembership);
  const p = planParams(s, asOf, rates, epMembership) as unknown as UnifiedFeePlanParams;
  const filingSources = filingDateSources({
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
    fxRates: {},
    asOf,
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
  const ctx: Ctx = {
    s,
    cat,
    asOf,
    fx: { fetched: {}, errors: {}, loading: false },
    rates,
    epGuidance,
    filingSources,
  };
  if (s.mode === "fees") {
    ctx.plan = planFees(p, engine) as unknown as PlanReport;
    if (p.offices.includes("EP") || p.offices.includes("EP-UP")) {
      ctx.epRoutes = computeEPRouteEstimates(planFees, p, epGuidance, engine);
    }
  } else {
    ctx.dl = computeDeadlines(
      deadlineParams(s, asOf, {}, epMembership) as never,
      engine,
    ) as unknown as DeadlinesReport;
  }
  return ctx;
}

test("Romania pre-2024-09-01 is classic validation across guidance, badges, route estimates, and map", () => {
  const s = defaultState();
  s.offices = ["EP"];
  s.epStates = ["DE", "RO"];
  s.epMode = "up_plus_validation";
  s.directFiling = { on: true, value: "2021-01-10" };
  s.grant = { on: true, value: "2024-08-31" };
  s.open.epStates = true;
  s.open.epAll = true;

  assert.equal(reconcileStateEPMode(s, epMembership), "up_plus_validation");
  const gBefore = epPathGuidanceFor(s, epMembership, undefined, "2024-08-31");
  assert.deepEqual(gBefore.upStates, ["DE"]);
  assert.deepEqual(gBefore.nonUPStates, ["RO"]);
  assert.ok(gBefore.allowedModes.includes("up_plus_validation"));
  assert.equal(gBefore.recommendedMode, "up_plus_validation");
  assert.deepEqual(epGrantPath(s, gBefore), { unitaryPatent: { additionalClassicStates: ["RO"] } });

  const ctxBefore = makeCtx(s);
  const sideBefore = renderSidebar(ctxBefore);
  assert.match(sideBefore, /RO <span class="pf-tag">Non-UP<\/span>/);
  assert.match(sideBefore, /DE <span class="pf-tag">UP<\/span>/);
  assert.equal(resolveState(ctxBefore, "RO").kind, "available");
  assert.deepEqual(resolveState(ctxBefore, "DE"), { kind: "regional", offices: ["EP-UP"] });

  // Move grant date to 2024-09-01: RO joins UP and up_plus_validation reconciles to up.
  s.grant = { on: true, value: "2024-09-01" };
  assert.equal(reconcileStateEPMode(s, epMembership), "up");
  s.epMode = "up";
  const gOn = epPathGuidanceFor(s, epMembership);
  assert.deepEqual(gOn.upStates, ["DE", "RO"]);
  assert.deepEqual(gOn.nonUPStates, []);

  const ctxOn = makeCtx(s);
  const sideOn = renderSidebar(ctxOn);
  assert.match(sideOn, /RO <span class="pf-tag">UP<\/span>/);
  assert.deepEqual(resolveState(ctxOn, "RO"), { kind: "regional", offices: ["EP-UP"] });
});

test("Early grant (< 2023-06-01) preserves chosen UP mode, shows notice, plans classic, and falls back on map", () => {
  const s = defaultState();
  s.offices = ["EP"];
  s.epStates = ["DE", "FR", "GB"];
  s.epMode = "up_plus_validation";
  s.directFiling = { on: true, value: "2019-06-01" };
  s.grant = { on: true, value: "2022-06-01" };
  s.open["help:epPath"] = true;

  // Must preserve the user's UP+Validation choice without overwriting it.
  assert.equal(reconcileStateEPMode(s, epMembership), "up_plus_validation");
  const g = epPathGuidanceFor(s, epMembership);
  assert.ok(g.noUnitaryPatentNote?.includes("2023-06-01"));
  assert.equal(g.allowedModes.includes("up"), false);
  assert.equal(g.allowedModes.includes("up_plus_validation"), false);
  assert.deepEqual(epGrantPath(s, g), { unitaryPatent: { additionalClassicStates: ["DE", "FR", "GB"] } });

  const ctx = makeCtx(s);
  const side = renderSidebar(ctx);
  assert.match(side, /2023-06-01/);
  assert.match(side, /preserved/);
  assert.match(side, /listing <code>EP-UP<\/code> chooses the Unitary Patent/i);

  // Map falls back to 40-state EP coverage (including MD and RO).
  assert.deepEqual(resolveState(ctx, "MD"), { kind: "regional", offices: ["EP"] });
  assert.deepEqual(resolveState(ctx, "RO"), { kind: "regional", offices: ["EP"] });
  assert.deepEqual(resolveState(ctx, "GB"), { kind: "regional", offices: ["EP"] });

  // Fees banner skips EP-UP from unverified offices when grant < 2023-06-01.
  ctx.activeHeroDrawer = "schedules";
  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /EP: Classic Validation/);
  assert.match(feesHtml, /Unverified bundled schedules/);
  assert.equal(/Unverified bundled schedules[^<]*EP-UP/.test(feesHtml), false);

  // Deadlines view also suppresses EP-UP unverified warning pre-2023-06-01.
  s.mode = "deadlines";
  s.dlView = "list";
  s.offices = ["EP", "EP-UP"];
  const dlCtx = makeCtx(s);
  const dlHtml = renderDeadlines(dlCtx);
  assert.match(dlHtml, /No UP for this grant date/);
  assert.equal(dlHtml.includes("EP-UP fee schedule"), false);
  assert.equal(dlHtml.includes("EP-UP renewal schedule"), false);
});

test("World Map reads 40 EPC states (incl. MD) and 6 ext/val states from EPMembership", () => {
  const cov = coveredCountries(["EP"], false, epMembership);
  assert.equal(Object.keys(cov).length, 40);
  assert.deepEqual(cov["MD"], ["EP"]);

  const covUPPreRO = coveredCountries(["EP"], true, epMembership, "2024-08-31");
  assert.equal(Object.keys(covUPPreRO).length, 17);
  assert.equal(covUPPreRO["RO"], undefined);

  const covUPPostRO = coveredCountries(["EP"], true, epMembership, "2024-09-01");
  assert.equal(Object.keys(covUPPostRO).length, 18);
  assert.deepEqual(covUPPostRO["RO"], ["EP-UP"]);

  for (const ext of ["BA", "GE", "KH", "LA", "MA", "TN"]) {
    assert.match(membershipSummary(ext, epMembership) ?? "", /EPO Extension \/ Validation State/);
  }
  assert.equal(membershipSummary("MD", epMembership), "EPO Member");
});

test("DE searchRequested toggle appears for direct DE, updates summary count/label, and wires variablesOverride", () => {
  const s = defaultState();
  s.offices = ["DE"];
  s.directFiling = { on: true, value: "2026-03-01" };
  s.searchRequested = false;

  assert.equal(offersSearchRequest(s, "DE"), true);
  assert.equal(offersSearchRequest(s, "US"), false);

  const ctxOff = makeCtx(s);
  assert.equal(ctxOff.plan!.lines.some((l) => l.id === "DE:de.search"), false);

  s.searchRequested = true;
  const ctxOn = makeCtx(s);
  assert.equal(ctxOn.plan!.lines.some((l) => l.id === "DE:de.search"), true);
  const side = renderSidebar(ctxOn);
  assert.match(side, /1 override · DE search/);
  assert.match(side, /Search requested before examination/);

  // On PCT route, DE does not offer search request toggle.
  s.base = "pct";
  assert.equal(offersSearchRequest(s, "DE"), false);
});

test("PCT settled office-date controls, HR missing-fee routeNotes, and CN holiday horizon banners render cleanly", () => {
  // Ignored PCT own filing date + PCT badge + Clear date control.
  const s = defaultState();
  s.base = "pct";
  s.offices = ["US", "EP"];
  s.pctFiling = { on: true, value: "2026-01-10" };
  s.officeFiling = { EP: "2026-02-01" };
  const pctCtx = makeCtx(s);
  const pctSide = renderSidebar(pctCtx);
  assert.match(pctSide, /Jurisdiction-Specific Dates \(1 unused date\)/);
  assert.match(pctSide, /<span class="pf-tag">PCT<\/span>/);
  assert.match(pctSide, /data-act="clear-office-filing"/);
  assert.match(pctSide, /File directly in EP/);
  pctCtx.activeHeroDrawer = "routenotes";
  const pctFees = renderFees(pctCtx);
  assert.match(pctFees, /class="warn"[^>]*>EP is on the PCT route/);

  // HR missing-fee state routeNote.
  const hrState = defaultState();
  hrState.offices = ["EP"];
  hrState.epMode = "classic";
  hrState.epStates = ["HR"];
  hrState.directFiling = { on: true, value: "2023-01-10" };
  hrState.grant = { on: true, value: "2026-01-10" };
  const hrCtx = makeCtx(hrState);
  hrCtx.activeHeroDrawer = "routenotes";
  const hrFees = renderFees(hrCtx);
  assert.match(hrFees, /no fees for HR/);

  // CN holiday calendar knownThrough horizon banner on deadlines & fees.
  const cnState = defaultState();
  cnState.mode = "deadlines";
  cnState.offices = ["CN"];
  cnState.directFiling = { on: true, value: "2026-01-01" };
  cnState.grant = { on: true, value: "2028-06-01" };
  cnState.adjustHolidays = true;
  const cnDl = renderDeadlines(makeCtx(cnState, "2026-01-01"));
  assert.match(cnDl, /Holiday calendar horizon/);
  assert.match(cnDl, /CN: closures after 2027-12-31/);
  assert.match(cnDl, /Unverified schedules/);
});

test("EP country route reconciliation prevents routeConflict on Europe preset, national add, toggleEPState, and compare overrides", () => {
  // 1. Built-in Europe preset (["EP", "GB", "CH"]) with default epStates (["DE", "FR", "GB"])
  const s = defaultState();
  const europe = PRESETS.find((p) => p.name === "Europe")!;
  s.offices = [...europe.offices];
  reconcileEPStatesWithOffices(s);
  assert.equal(s.epStates.includes("GB"), false);
  assert.deepEqual(s.epStates, ["DE", "FR"]);

  for (const mode of ["up_plus_validation", "classic"] as const) {
    s.epMode = mode;
    s.epMode = reconcileStateEPMode(s, epMembership);
    const feeRep = planFees(planParams(s, "2026-06-01", {}, epMembership) as never, engine);
    assert.ok(feeRep.officeTotals.some((t) => t.office === "GB"));
    const dlRep = computeDeadlines(deadlineParams(s, "2026-06-01", {}, epMembership) as never, engine);
    assert.ok(dlRep.milestones.length > 0);
  }

  // 2. Adding DE nationally removes DE from epStates; toggling DE back via EP removes DE from offices.
  s.offices = [...s.offices, "DE"];
  reconcileEPStatesWithOffices(s);
  assert.equal(s.epStates.includes("DE"), false);
  assert.equal(s.offices.includes("DE"), true);

  toggleEPState(s, "DE");
  assert.equal(s.epStates.includes("DE"), true);
  assert.equal(s.offices.includes("DE"), false);

  // 3. planParams with overrides.offices (as in runCompare) excludes overlapping national EPC offices from epGrantPath.
  const cmp = defaultState();
  cmp.offices = ["US", "CA", "EP"];
  cmp.epStates = ["DE", "FR", "GB"];
  for (const mode of ["up_plus_validation", "classic"] as const) {
    cmp.epMode = mode;
    const p = planParams(cmp, "2026-06-01", {}, epMembership, { offices: ["EP", "GB", "CH"] });
    const rep = planFees(p as never, engine);
    assert.ok(rep.officeTotals.some((t) => t.office === "GB"));
    assert.ok(rep.officeTotals.some((t) => t.office === "CH"));
  }
});

test("UI: relative DateSpec cascade helper, presets.json WIPO URL, and scenario Export MD button", () => {
  const s = defaultState();
  s.base = "pct";
  s.priority = { on: true, value: "2025-01-31" };
  s.directFiling = { on: true, value: "2025-01-31" };
  const ok = applyRelativeDateCascade(s, { pctFiling: "priority+12m", grant: "pct-filed+3y" }, "2026-06-01");
  assert.equal(ok.error, undefined);
  assert.equal(s.pctFiling.value, "2026-01-31");
  assert.equal(s.grant.value, "2029-01-31");

  const bad = applyRelativeDateCascade(s, { grant: "bad-expr" }, "2026-06-01");
  assert.ok(bad.error?.includes("invalid date expression"));

  s.open.compare = true;
  s.open.npeExpanded = true;
  s.open.npeTab = "tiers";
  const ctx = makeCtx(s);
  const sideHtml = renderSidebar(ctx);
  assert.match(sideHtml, /Relative Date Cascade/);
  assert.match(sideHtml, /https:\/\/www\.wipo\.int\/pct\/en\/texts\/time_limits\.html/);

  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /data-act="compare-csv"/);
  assert.match(feesHtml, /data-act="compare-md"/);
});

test("UI: PCT checkbox, route swap cue & dismissible tip, promoted direct filing dates, stage label, and attorney by-office list", () => {
  const s = defaultState();
  s.offices = ["US", "EP", "TW"];
  const directSide = renderSidebar(makeCtx(s));
  assert.match(directSide, /type="checkbox" data-act="base"/);
  assert.match(directSide, /Include PCT application/);
  assert.equal(/Base Filing:/.test(directSide), false);
  assert.equal(/pf-route-tip/.test(directSide), false);
  assert.equal(/pf-direct-dates/.test(directSide), false);
  assert.match(directSide, /National\/regional entry/);
  assert.equal(/Entering each country/.test(directSide), false);
  assert.equal(/data-section="attorneyByOffice"/.test(directSide), false);

  // Enable PCT, switch US to direct, set US filing date, enable attorney fees with custom US override.
  s.base = "pct";
  s.officeRoutes = { US: "direct" };
  s.officeFiling = { US: "2026-04-01" };
  s.attorney = true;
  s.attorneyOverrides = { US: { currency: "USD", firstFiling: 400000 } };
  const pctCtx = makeCtx(s);
  const pctSide = renderSidebar(pctCtx);

  assert.match(pctSide, /type="checkbox" data-act="base" checked/);
  // Route tip appears directly before chips and can be dismissed.
  const tipIdx = pctSide.indexOf("pf-route-tip");
  const chipsIdx = pctSide.indexOf('<div class="pf-chips">');
  assert.ok(tipIdx > 0 && tipIdx < chipsIdx, "route tip should appear before jurisdiction chips");
  assert.match(pctSide, /data-act="tip-dismiss" data-v="route-toggle"/);
  // Unlocked badge shows swap cue; locked TW badge does not.
  assert.match(pctSide, /data-act="toggle-route" data-v="EP"[^>]*title="EP via PCT\. Click to switch to Direct\."[^>]*>PCT <span class="pf-route-swap"/);
  assert.match(pctSide, /data-act="toggle-route" data-v="US"[^>]*title="US via Direct\. Click to switch to PCT\."[^>]*>Direct <span class="pf-route-swap"/);
  assert.match(pctSide, /data-act="toggle-route" data-v="TW"[^>]*disabled>Direct<\/button>/);

  // Promoted direct filing date appears above officeDates without duplication inside officeDates.
  const promotedIdx = pctSide.indexOf("pf-direct-dates");
  const officeDatesIdx = pctSide.indexOf('data-section="officeDates"');
  assert.ok(promotedIdx > 0 && promotedIdx < officeDatesIdx, "Direct Filing Dates should appear above officeDates");
  assert.match(pctSide.slice(promotedIdx, officeDatesIdx), /aria-label="Filing date for US"[^>]*value="2026-04-01"/);
  assert.match(pctSide.slice(promotedIdx, officeDatesIdx), /Needed for a direct filing in TW/);
  const insideOfficeDates = pctSide.slice(officeDatesIdx);
  assert.equal(/aria-label="Filing date for US"/.test(insideOfficeDates), false);
  assert.match(insideOfficeDates, /Jurisdiction-Specific Dates \(optional\)/);

  // Attorney stage select and fee pills use National/regional entry.
  assert.match(pctSide, /<option value="nationalPhase">National\/regional entry<\/option>/);
  assert.equal(/Entering each country/.test(pctSide), false);
  const pctFees = renderFees(pctCtx);
  assert.equal(/Entering each country/.test(pctFees), false);
  assert.match(pctFees, /National\/regional entry/);

  // Attorney By office collapsible list exposes edit-estimate per active office.
  assert.match(pctSide, /data-section="attorneyByOffice"/);
  assert.match(pctSide, /By office \(1 custom\)/);
  assert.match(pctSide, /data-act="edit-estimate" data-v="US"/);
  assert.match(pctSide, /data-act="edit-estimate" data-v="EP"/);

  // Dismissing tip hides it.
  s.open.pctRouteTipDismissed = true;
  assert.equal(/pf-route-tip/.test(renderSidebar(makeCtx(s))), false);
});

test("UI Wave 1: all 4 starter scenarios have zero date-order anomalies, zero UP downgrades, and zero rendered em dashes", () => {
  for (const meta of EXAMPLE_PLANS) {
    const ex = buildExampleState(meta.id);
    assert.ok(ex, `example ${meta.id} should build`);
    assert.equal(ex.open["map:timeline"], false, `${meta.id} should keep Deadlines map collapsed`);
    ex.epMode = reconcileStateEPMode(ex, epMembership);
    const ctx = makeCtx(ex);
    const dlHtml = renderDeadlines(ctx);
    const feesHtml = renderFees(ctx);
    const sideHtml = renderSidebar(ctx);
    assert.equal(/date-anomaly-banner/.test(dlHtml), false, `${meta.id} should have no date-order anomaly`);
    assert.equal(/Unitary Patent doesn't cover/.test(sideHtml), false, `${meta.id} should not contradict its UP choice`);
    assert.equal(/Unitary Patent alone omits/.test(sideHtml), false, `${meta.id} should not emit UP omission warning`);
    assert.equal(/No filing date is given for the direct filing in US/.test(dlHtml), false, `${meta.id} should have US direct filing date`);
    assert.equal(/\u2014/.test(feesHtml), false, `${meta.id} fees HTML must not render em dashes`);
    assert.equal(/\u2014/.test(sideHtml), false, `${meta.id} sidebar HTML must not render em dashes`);
    assert.equal(/\u2014/.test(dlHtml), false, `${meta.id} deadlines timeline HTML must not render em dashes`);

    // Also verify List, Compact, and Email Draft views render zero em dashes.
    for (const view of ["list", "compact"] as const) {
      ex.dlView = view;
      const viewHtml = renderDeadlines(makeCtx(ex));
      assert.equal(/\u2014/.test(viewHtml), false, `${meta.id} deadlines ${view} HTML must not render em dashes`);
    }
    const blurbHtml = renderSummaryDialog(
      { ...defaultSummaryDialogState(), tab: "blurb" },
      { plan: ctx.plan, deadlines: ctx.dl, epRoutes: ctx.epRoutes },
      ctx.asOf,
    );
    assert.equal(/\u2014/.test(blurbHtml), false, `${meta.id} email draft modal HTML must not render em dashes`);
  }
});

test("UI Wave 1: Quick Compare WAI-ARIA tabs, Full Comparison deduplication, static Full Settings cards, rollover safety, and savedComparisons round-trip", () => {
  // Quick Compare promoted in PCT mode uses proper WAI-ARIA tabs, and auto-collapses when Full Comparison is open.
  const s = defaultState();
  s.base = "pct";
  s.open.npeExpanded = true;
  s.open.npeTab = "route";
  const pctFees = renderFees(makeCtx(s));
  assert.match(pctFees, /role="tablist"/);
  assert.match(pctFees, /id="pf-npe-tab-route" role="tab"[^>]*aria-selected="true"/);
  assert.match(pctFees, /id="pf-npe-panel"[^>]*role="tabpanel"/);
  assert.equal(/data-act="npe-tab"[^>]*aria-pressed/.test(pctFees), false);

  s.open.feeLens = "compare";
  const fullCompFees = renderFees(makeCtx(s));
  assert.match(fullCompFees, /Showing full comparison below/);
  assert.equal((fullCompFees.match(/data-demo="compare-scenarios"/g) ?? []).length, 1);

  // Fullscreen Settings renders static non-collapsible section cards.
  s.open.settingsLayout = "full";
  const fullSide = renderSidebar(makeCtx(s));
  assert.match(fullSide, /<section class="pf-card pf-card-static"/);
  assert.equal(/<details class="pf-card"/.test(fullSide), false);

  // Rollover-safe customization check: untouched yesterday state must NOT falsely report customized today.
  const yesterday = defaultState();
  yesterday.directFiling = { on: true, value: "2026-12-18" };
  yesterday.pctFiling = { on: true, value: "2026-12-18" };
  yesterday.priority = { on: false, value: "2025-12-18" };
  yesterday.grant = { on: true, value: "2029-12-18" };
  yesterday.disclosure = { on: false, value: "2026-12-18", kind: "existing" };
  yesterday.publication = { on: false, value: "2028-06-18" };
  assert.equal(isMeaningfullyCustomized(yesterday, defaultState()), false);

  // Legacy V1 open flags migrate once to V2 Focused defaults and clear open.grace.
  const migrated = migrateSavedState({
    ...defaultState(),
    open: { jur: true, phases: true, dates: true, years: true, entity: true, attorney: true, fx: true, grace: true },
  });
  assert.equal(migrated.open.phases, false);
  assert.equal(migrated.open.grace, false);
  assert.equal(migrated.open.v2DensityMigrated, true);

  // savedComparisons round-trip through customScenarios in .ptplan.json bundle.
  const withBundle = defaultState();
  withBundle.savedComparisons = [
    {
      name: "Bundle A (Direct)",
      offices: ["US", "EP"],
      base: "direct",
      ro: "WO.CA",
      isa: "CA",
      entity: "standard",
      epMode: "undecided",
      epStates: ["DE", "FR", "GB"],
      officeRoutes: {},
      attorney: false,
      translation: false,
    },
  ];
  const env = stateToPlanBundle(withBundle, "2026-12-19", [], true);
  assert.equal(env.customScenarios.length, 1);
  const restored = applyPlanBundleToState(env, defaultState());
  assert.equal(restored.savedComparisons?.length, 1);
  assert.equal(restored.savedComparisons?.[0]?.name, "Bundle A (Direct)");
});

test("UI Calm Dynamic V2.5: Option A Ink Tip + Caret, Unified Combobox, Token Popovers, Cross-Filtering, Insight Bar, On-Demand Map HUD, and Unified Notices", () => {
  const s = defaultState();
  assert.equal(s.open["map:fees"], false, "World Map defaults collapsed on Fee Planner");
  s.base = "pct";
  s.offices = ["CA", "US", "EP"];
  s.attorney = true;
  s.translation = true;
  s.manualRates = { USD: "1.38", EUR: "1.50", CHF: "1.55" };

  // 1. Sidebar: Option A Inverted Ink Tip + Caret, Unified Combobox, Token Popovers (not inline).
  const ctx = makeCtx(s);
  const sideHtml = renderSidebar(ctx);
  assert.match(sideHtml, /class="pf-qt caret-down pf-qt-sidebar pf-route-tip"/);
  assert.match(sideHtml, /class="pf-qt-eye"/);
  assert.match(sideHtml, /class="pf-qt-gotit nowrap"/);
  assert.match(sideHtml, /id="pf-jur-combo"/);
  assert.match(sideHtml, /data-demo="preset-europe"/);
  assert.match(sideHtml, /data-act="combo-office" data-v="JP"/);
  assert.match(sideHtml, /data-section="popRoute"/);
  assert.match(sideHtml, /data-section="popEP"/);
  assert.match(sideHtml, /data-section="popDatesExtra"/);

  // Full Settings mode expands route, EP, and optional dates inline without popovers.
  s.open.settingsLayout = "full";
  const fullSideHtml = renderSidebar(makeCtx(s));
  assert.equal(/data-section="popRoute"/.test(fullSideHtml), false);
  assert.equal(/data-section="popEP"/.test(fullSideHtml), false);
  assert.equal(/data-section="popDatesExtra"/.test(fullSideHtml), false);
  s.open.settingsLayout = "sidebar";

  // 2. Fees Canvas: 1-line Insight Bar (collapsed by default), on-demand Map pill, connected Spend-Gate strip, borderless Cost-Split cols, unified Notices.
  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /class="pf-insight-bar"/);
  assert.equal(/class="pf-npe-inline-drawer"/.test(feesHtml), false, "Quick Compare drawer stays collapsed until clicked");
  assert.match(feesHtml, /class="pf-map-pill-btn"[^>]*aria-expanded="false"/);
  assert.equal(/class="pf-map-hud-tl"/.test(feesHtml), false, "Map canvas hidden while collapsed");
  assert.match(feesHtml, /pf-gate-strip/);
  assert.match(feesHtml, /data-act="fee-filter-gate"/);
  assert.match(feesHtml, /data-act="fee-filter-kind" data-v="official"/);
  assert.match(feesHtml, /data-act="fee-filter-kind" data-v="attorney"/);
  assert.match(feesHtml, /data-act="hero-drawer" data-v="notices"/);
  assert.match(feesHtml, /class="pf-line-label-btn"/);
  assert.match(feesHtml, /class="pf-line-hover-acts"/);

  // Expanding World Map renders embedded map host inside the workspace lens card.
  s.open["map:fees"] = true;
  const mapOpenHtml = renderFees(makeCtx(s));
  assert.match(mapOpenHtml, /class="pf-map-pill-btn on"[^>]*aria-expanded="true"/);
  assert.match(mapOpenHtml, /class="pf-map pf-map-embedded" data-map-card="fees"/);
  s.open["map:fees"] = false;

  // 3. Interactive Spend-Gate & Cost-Split Cross-Filtering dims non-matching lines and shows clear-filter banner.
  const sampleLine = ctx.plan!.lines.find((l) => l.included)!;
  const gate = lineGateKey(sampleLine, ctx.asOf);
  assert.ok(["now", "year1", "npe30m", "prosecution", "grant", "postGrant"].includes(gate));
  assert.equal(lineMatchesFeeFilter(sampleLine, { ...ctx, activeFeeFilter: { gate, label: "Filtered Gate" } }), true);
  assert.equal(
    lineMatchesFeeFilter(sampleLine, { ...ctx, activeFeeFilter: { kind: "attorney", label: "Est. Attorney" } }),
    sampleLine.kind === "attorney",
  );

  const filteredCtx: Ctx = { ...ctx, activeFeeFilter: { gate: "npe30m", label: "Month 30 NPE" } };
  const filteredHtml = renderFees(filteredCtx);
  assert.match(filteredHtml, /class="pf-filter-banner"/);
  assert.match(filteredHtml, /data-act="fee-filter-clear"/);
  assert.match(filteredHtml, /class="pf-line[^"]*dimmed"/);

  // Neon High regression checks: role="combobox", gateMode="stage" persistence, By Year filtering, zero-match empty state, and popDatesExtra close.
  assert.match(sideHtml, /id="pf-jur-combo"[^>]*role="combobox"/);
  assert.match(sideHtml, /data-combo-empty/);
  const migratedStage = migrateSavedState({ ...defaultState(), open: { gateMode: "stage" } });
  assert.equal(migratedStage.open.gateMode, "stage");
  const migratedLegacy = migrateSavedState({ ...defaultState(), open: { gateMode: "lifecycle" } });
  assert.equal(migratedLegacy.open.gateMode, "stage");

  s.open.feeLens = "years";
  const filteredYearsHtml = renderFees({ ...makeCtx(s), activeFeeFilter: { gate: "npe30m", label: "Month 30 NPE" } });
  assert.match(filteredYearsHtml, /showing matching items by year/);
  s.open.feeLens = "offices";

  const zeroMatchHtml = renderFees({ ...ctx, activeFeeFilter: { kind: "translation", label: "Est. Translation" } });
  if (!zeroMatchHtml.includes("pf-office-stack")) {
    assert.match(zeroMatchHtml, /No fee items match/);
  }
  s.officeFiling = { US: "2026-04-01" };
  s.open.popDatesExtra = false;
  const closedDatesSide = renderSidebar(makeCtx(s));
  assert.match(closedDatesSide, /data-section="popDatesExtra">/);

  // 4. Deadlines folds non-critical informational notices into compact <details class="pf-dl-notices">.
  s.mode = "deadlines";
  s.adjustHolidays = true;
  const dlHtml = renderDeadlines(makeCtx(s));
  assert.match(dlHtml, /class="pf-dl-notices"/);
  assert.equal(/\u2014/.test(sideHtml), false);
  assert.equal(/\u2014/.test(feesHtml), false);
  assert.equal(/\u2014/.test(filteredHtml), false);
  assert.equal(/\u2014/.test(dlHtml), false);
});

test("Command Palette: builds all command categories, supports fuzzy/substring search, guards modals, and has zero em dashes", () => {
  const s = buildExampleState("global-ip5")!;
  s.manualRates = { EUR: "1.08", CNY: "0.14", JPY: "0.0065", KRW: "0.00072", CHF: "1.13" };
  const ctx = makeCtx(s);
  const log: string[] = [];
  const actions: CommandPaletteActions = {
    toggleOffice: (code) => log.push(`office:${code}`),
    toggleRoute: () => log.push("route"),
    loadScenario: (id) => log.push(`scenario:${id}`),
    switchTab: (mode) => log.push(`tab:${mode}`),
    switchFeeLens: (lens) => log.push(`lens:${lens}`),
    toggleMap: () => log.push("map"),
    setSettingsLayout: (layout) => log.push(`layout:${layout}`),
    toggleAttorney: () => log.push("attorney"),
    toggleTranslation: () => log.push("translation"),
    openNpeCompare: () => log.push("npe"),
    openSummary: () => log.push("summary"),
    openNotes: () => log.push("notes"),
    resetTips: () => log.push("tips"),
    requestReset: () => log.push("reset"),
  };

  const items = buildCommandItems(ctx, actions);
  // Core commands + starter scenarios + all fee offices (excluding WO.* and EP-UP)
  const expectedOffices = cat.feeOffices.filter((o) => !o.startsWith("WO.") && o !== "EP-UP");
  assert.equal(items.filter((i) => i.group === "Offices").length, expectedOffices.length);
  assert.equal(items.filter((i) => i.group === "Scenarios").length, EXAMPLE_PLANS.length);

  // Selected offices show Remove, unselected show Add
  const usItem = items.find((i) => i.id === "office:US")!;
  const auItem = items.find((i) => i.id === "office:AU")!;
  assert.match(usItem.label, /^Remove US/);
  assert.equal(usItem.badge, "Selected");
  assert.match(auItem.label, /^Add AU/);
  assert.equal(auItem.badge, "Add");

  // Active PCT route offers switch to Direct
  const routeItem = items.find((i) => i.id === "route-toggle")!;
  assert.match(routeItem.label, /Switch filing route to Direct/);
  routeItem.run();
  usItem.run();
  auItem.run();
  items.find((i) => i.id === "lens-years")!.run();
  items.find((i) => i.id === "toggle-map")!.run();
  items.find((i) => i.id === "settings-off")!.run();
  items.find((i) => i.id === "toggle-attorney")!.run();
  items.find((i) => i.id === "toggle-translation")!.run();
  items.find((i) => i.id === "npe-compare")!.run();
  items.find((i) => i.id === "summary-open")!.run();
  items.find((i) => i.id === "notes-open")!.run();
  items.find((i) => i.id === "reset-tips")!.run();
  items.find((i) => i.id === "reset-plan")!.run();
  assert.deepEqual(log, [
    "route",
    "office:US",
    "office:AU",
    "lens:years",
    "map",
    "layout:off",
    "attorney",
    "translation",
    "npe",
    "summary",
    "notes",
    "tips",
    "reset",
  ]);

  // Substring, multi-token, and fuzzy subsequence matching
  assert.equal(filterCommands(items, "").length, items.length);
  assert.equal(filterCommands(items, "npe")[0]?.id, "npe-compare");
  assert.equal(filterCommands(items, "ip5")[0]?.id, "scenario:global-ip5");
  assert.equal(filterCommands(items, "add au")[0]?.id, "office:AU");
  assert.equal(filterCommands(items, "remove jp")[0]?.id, "office:JP");
  assert.ok(filterCommands(items, "tips").some((i) => i.id === "reset-tips"));
  assert.ok(filterCommands(items, "byy").some((i) => i.id === "lens-years"));
  assert.ok(filterCommands(items, "deadlines").some((i) => i.id === "tab-deadlines"));
  assert.deepEqual(filterCommands(items, "zzzz-no-match-999"), []);

  // Shortcut & modal guard logic
  assert.equal(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false }), true);
  assert.equal(isCommandPaletteShortcut({ key: "K", metaKey: false, ctrlKey: true, altKey: false }), true);
  assert.equal(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: true, altKey: false }), false);
  assert.equal(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: true }), false);
  assert.equal(isCommandPaletteShortcut({ key: "k", metaKey: false, ctrlKey: false, altKey: false }), false);
  assert.equal(
    shouldHandleCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, hasOtherModalOpen: false }),
    true,
  );
  assert.equal(
    shouldHandleCommandPaletteShortcut({ key: "k", metaKey: false, ctrlKey: true, altKey: false, hasOtherModalOpen: true }),
    false,
  );

  // Zero em dashes in any command palette text or source file
  for (const item of items) {
    assert.equal(/\u2014|&mdash;/.test(`${item.label} ${item.detail ?? ""} ${item.badge ?? ""}`), false);
  }
  const cmdkSrc = readFileSync(join(here, "../src/ui/commandPalette.ts"), "utf8");
  assert.equal(/\u2014|&mdash;/.test(cmdkSrc), false);
});

test("Hero and sidebar currency selects stay synced to state.target on Global IP5 scenario load", () => {
  const ip5 = buildExampleState("global-ip5")!;
  assert.equal(ip5.target, "USD");
  ip5.manualRates = { EUR: "1.08", CNY: "0.14", JPY: "0.0065", KRW: "0.00072", CHF: "1.13" };
  const ctx = makeCtx(ip5);
  assert.equal(ctx.plan?.targetCurrency, "USD");

  const feesHtml = renderFees(ctx);
  const sideHtml = renderSidebar(ctx);
  assert.match(feesHtml, /id="pf-hero-target"[^>]*data-act="target"[^>]*>.*?<option value="USD" selected>USD<\/option>/);
  assert.equal(/id="pf-hero-target"[^>]*>.*?<option value="CAD" selected>/.test(feesHtml), false);
  assert.match(sideHtml, /id="pf-side-target"[^>]*data-act="target"[^>]*>.*?<option value="USD" selected>USD<\/option>/);
  assert.equal(/id="pf-side-target"[^>]*>.*?<option value="CAD" selected>/.test(sideHtml), false);

  // Regression guard: snapshotUI in main.ts must skip state-bound [data-act] controls so stale DOM selects cannot overwrite state.target.
  const mainSrc = readFileSync(join(here, "../src/ui/main.ts"), "utf8");
  assert.match(mainSrc, /if \(el\.id === "pf-jur-combo" \|\| el\.dataset\.act\) return;/);
});

function makeMemStorage(initial: Record<string, string> = {}): TipStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key]! : null),
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
  };
}

function countRenderedTips(html: string): number {
  return (html.match(/data-tip-id="/g) ?? []).length;
}

test("Contextual Quick Tips: strict 1-at-a-time lock across all 9 triggers, carets, and anchors", () => {
  assert.equal(QUICK_TIPS.length, 9);
  assert.equal(ALL_TIP_IDS.length, 9);

  // Verify zero em dashes across all tip definitions and tips.ts source
  for (const tip of QUICK_TIPS) {
    assert.equal(/\u2014|&mdash;/.test(`${tip.title} ${tip.copyHtml}`), false);
  }
  const tipsSrc = readFileSync(join(here, "../src/ui/tips.ts"), "utf8");
  assert.equal(/\u2014|&mdash;/.test(tipsSrc), false);

  const mem = makeMemStorage();
  const s = buildExampleState("global-ip5")!;
  s.manualRates = { EUR: "1.08", CNY: "0.14", JPY: "0.0065", KRW: "0.00072", CHF: "1.13" };
  s.open.scenariosHidden = false;
  s.open["map:fees"] = false;
  s.open["office:US"] = false;
  s.open["office:EP"] = false;
  const ctx = makeCtx(s);
  ctx.tips = createTipsSessionState(s, mem);

  // 01: PCT active -> route-toggle wins in sidebar; spend-gates does NOT render simultaneously
  assert.equal(resolveActiveTip(ctx), "route-toggle");
  const side01 = renderSidebar(ctx);
  const fees01 = renderFees(ctx);
  assert.match(side01, /class="pf-qt caret-down pf-qt-sidebar pf-route-tip" role="status" data-tip-id="route-toggle"/);
  assert.equal(countRenderedTips(side01 + fees01), 1);

  // 02: Examples strip collapses -> examples-collapsed takes precedence over route-toggle
  s.open.scenariosHidden = true;
  ctx.tips.examplesJustCollapsed = true;
  assert.equal(resolveActiveTip(ctx), "examples-collapsed");
  assert.equal(countRenderedTips(renderSidebar(ctx) + renderFees(ctx)), 0);
  const card02 = renderQuickTipIfActive(ctx, "examples-collapsed", "pf-qt-float");
  assert.match(card02, /class="pf-qt caret-up pf-qt-float" role="status" data-tip-id="examples-collapsed"/);
  assert.equal(dismissTip(ctx, "examples-collapsed", mem), true);
  assert.equal(ctx.tips.examplesJustCollapsed, false);
  assert.equal(resolveActiveTip(ctx), "route-toggle");

  // Dismiss 01 -> 03 spend-gates appears above Budget by Timing strip
  assert.equal(dismissTip(ctx, "route-toggle", mem), true);
  assert.equal(s.open.pctRouteTipDismissed, true);
  assert.equal(resolveActiveTip(ctx), "spend-gates");
  const fees03 = renderFees(ctx);
  assert.match(fees03, /class="pf-qt caret-down" role="status" data-tip-id="spend-gates"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + fees03), 1);

  // Direct mode starts directly at 03 spend-gates (skipping 01 route-toggle)
  const directState = defaultState();
  directState.base = "direct";
  directState.offices = ["US", "EP"];
  const directCtx = makeCtx(directState);
  directCtx.tips = createTipsSessionState(directState, makeMemStorage());
  assert.equal(resolveActiveTip(directCtx), "spend-gates");

  // 04: Opening World Map takes precedence over spend-gates and renders centered inside map panel
  s.open["map:fees"] = true;
  ctx.tips.mapEverOpened = true;
  assert.equal(resolveActiveTip(ctx), "map-click");
  const fees04 = renderFees(ctx);
  assert.match(fees04, /class="pf-qt caret-down-center" role="status" data-tip-id="map-click"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + fees04), 1);
  assert.equal(dismissTip(ctx, "map-click", mem), true);
  s.open["map:fees"] = false;

  // 05: Expanding offices in By Office triggers line-actions once (only inside first expanded office)
  s.open["office:US"] = true;
  s.open["office:EP"] = true;
  ctx.tips.officeEverExpanded = true;
  assert.equal(resolveActiveTip(ctx), "line-actions");
  const fees05 = renderFees(ctx);
  assert.match(fees05, /class="pf-qt caret-down" role="status" data-tip-id="line-actions"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + fees05), 1);
  assert.equal(dismissTip(ctx, "line-actions", mem), true);

  // 06: Visiting Project Deadlines triggers timeline-drag centered above SVG timeline
  s.mode = "deadlines";
  s.dlView = "timeline";
  ctx.dl = computeDeadlines(deadlineParams(s, ctx.asOf, {}, epMembership) as never, engine) as unknown as DeadlinesReport;
  ctx.tips.deadlinesVisited = true;
  assert.equal(resolveActiveTip(ctx), "timeline-drag");
  const dl06 = renderDeadlines(ctx);
  assert.match(dl06, /class="pf-qt caret-down-center" role="status" data-tip-id="timeline-drag"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + dl06), 1);
  assert.equal(dismissTip(ctx, "timeline-drag", mem), true);
  s.mode = "fees";

  // 07: Switching Settings to Off triggers cmdk-palette at top of full-width canvas
  s.open.settingsLayout = "off";
  ctx.tips.settingsOffTriggered = true;
  assert.equal(resolveActiveTip(ctx), "cmdk-palette");
  const card07 = renderQuickTipIfActive(ctx, "cmdk-palette");
  assert.match(card07, /class="pf-qt caret-none" role="status" data-tip-id="cmdk-palette"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + renderFees(ctx) + card07), 1);
  assert.equal(dismissTip(ctx, "cmdk-palette", mem), true);
  s.open.settingsLayout = "sidebar";

  // 08: Notes & Sharing lens shows notes-annotation inline; opening Notes modal shows it in modal only
  s.open.feeLens = "notes";
  ctx.tips.notesOpened = true;
  ctx.tips.notesModalOpen = false;
  assert.equal(resolveActiveTip(ctx), "notes-annotation");
  const fees08Lens = renderFees(ctx);
  assert.match(fees08Lens, /class="pf-qt caret-down" role="status" data-tip-id="notes-annotation"/);
  assert.equal(countRenderedTips(fees08Lens), 1);

  ctx.tips.notesModalOpen = true;
  assert.equal(resolveActiveTip(ctx), "notes-annotation");
  const fees08WhileModal = renderFees(ctx);
  const modal08 = renderAnnotationsDialog(s, defaultAnnotationsDialogState(), renderQuickTipCard("notes-annotation"));
  assert.equal(countRenderedTips(fees08WhileModal), 0, "inline Notes lens tip must yield while Notes modal is open");
  assert.equal(countRenderedTips(modal08), 1);
  assert.equal(dismissTip(ctx, "notes-annotation", mem), true);
  ctx.tips.notesModalOpen = false;
  s.open.feeLens = "offices";

  // 09: summary-email requires planEditCount >= 2 AND earlier Fee Planner tips dismissed
  ctx.tips.planEditCount = 2;
  // spend-gates is still undismissed, so spend-gates wins first
  assert.equal(resolveActiveTip(ctx), "spend-gates");
  assert.equal(dismissTip(ctx, "spend-gates", mem), true);
  assert.equal(resolveActiveTip(ctx), "summary-email");
  const card09 = renderQuickTipIfActive(ctx, "summary-email", "pf-qt-float");
  assert.match(card09, /class="pf-qt caret-up-right pf-qt-float" role="status" data-tip-id="summary-email"/);
  assert.equal(countRenderedTips(renderSidebar(ctx) + renderFees(ctx) + card09), 1);

  // Dismissing 09 completes all 9 tips -> queue returns null
  assert.equal(dismissTip(ctx, "summary-email", mem), true);
  assert.equal(resolveActiveTip(ctx), null);
  assert.equal(ctx.tips.dismissed.size, 9);

  // Persisted storage contains all 9 dismissed tip IDs
  const stored = JSON.parse(mem.data[TIPS_STORAGE_KEY]!) as TipId[];
  assert.deepEqual([...stored].sort(), [...ALL_TIP_IDS].sort());
});

test("Contextual Quick Tips: legacy migration, Show tips again reset, and main.ts auto-dismiss wiring", () => {
  // 1. Legacy pctRouteTipDismissed=true migrates into bw_pp_dismissed_tips_v1 on first boot
  const mem = makeMemStorage();
  const legacyState = defaultState();
  legacyState.base = "pct";
  legacyState.offices = ["US", "EP"];
  legacyState.open.pctRouteTipDismissed = true;

  const migrated = loadDismissedTips(legacyState, mem);
  assert.equal(migrated.has("route-toggle"), true);
  assert.deepEqual(JSON.parse(mem.data[TIPS_STORAGE_KEY]!), ["route-toggle"]);

  const ctx = makeCtx(legacyState);
  ctx.tips = createTipsSessionState(legacyState, mem);
  assert.equal(resolveActiveTip(ctx), "spend-gates", "migrated user skips Tip 01 and advances to Tip 03");

  // 2. Show tips again clears storage, clears legacy flag, and does NOT re-migrate on reload
  dismissTip(ctx, "spend-gates", mem);
  assert.equal(resolveActiveTip(ctx), null);
  resetAllTips(ctx, mem);
  assert.equal(ctx.tips.dismissed.size, 0);
  assert.equal(ctx.s.open.pctRouteTipDismissed, false);
  assert.deepEqual(JSON.parse(mem.data[TIPS_STORAGE_KEY]!), []);
  assert.equal(resolveActiveTip(ctx), "route-toggle");

  // Even if legacy state had pctRouteTipDismissed=true, an explicit empty [] in bw_pp_dismissed_tips_v1 is respected
  const afterReset = loadDismissedTips({ open: { pctRouteTipDismissed: true } }, mem);
  assert.equal(afterReset.size, 0);

  // 3. Re-seeding active contextual surfaces on Show tips again (e.g. Deadlines tab or Map open)
  ctx.s.mode = "deadlines";
  ctx.s.dlView = "timeline";
  ctx.dl = computeDeadlines(deadlineParams(ctx.s, ctx.asOf, {}, epMembership) as never, engine) as unknown as DeadlinesReport;
  resetAllTips(ctx, mem);
  assert.equal(ctx.tips.deadlinesVisited, true);
  assert.equal(resolveActiveTip(ctx), "timeline-drag");

  // 4. Verify renderMapCard renders map-click tip directly on deadlines map too
  ctx.s.open["map:timeline"] = true;
  ctx.tips.mapEverOpened = true;
  dismissTip(ctx, "timeline-drag", mem);
  assert.equal(resolveActiveTip(ctx), "map-click");
  assert.match(renderMapCard(ctx, "timeline"), /data-tip-id="map-click"/);

  // 5. Verify main.ts wires action-based auto-dismissal for all 9 tips + Show tips again in #pf-more-menu
  const mainSrc = readFileSync(join(here, "../src/ui/main.ts"), "utf8");
  for (const tipId of ALL_TIP_IDS) {
    assert.ok(mainSrc.includes(`"${tipId}"`), `main.ts should reference auto-dismissal/handling for ${tipId}`);
  }
  assert.match(mainSrc, /id = "pf-tips-reset"/);
  assert.match(mainSrc, /Show tips again/);
  assert.match(mainSrc, /resetTips: \(\) => replayQuickTips\(\)/);
  assert.match(mainSrc, /dismissTip\(ctx, "map-click"\)/);
  assert.match(mainSrc, /dismissTip\(ctx, "timeline-drag"\)/);
  assert.match(mainSrc, /dismissTip\(ctx, "cmdk-palette"\)/);
  assert.match(mainSrc, /dismissTip\(ctx, "summary-email"\)/);
});
