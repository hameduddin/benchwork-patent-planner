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
import { renderDeadlines } from "../src/ui/deadlines.ts";
import { renderFees } from "../src/ui/fees.ts";
import { coveredCountries, membershipSummary, resolveState } from "../src/ui/map.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import {
  PRESETS,
  applyRelativeDateCascade,
  deadlineParams,
  defaultState,
  epGrantPath,
  epPathGuidanceFor,
  offersSearchRequest,
  planParams,
  reconcileEPStatesWithOffices,
  reconcileStateEPMode,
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
  const epGuidance = epPathGuidanceFor(s, epMembership);
  const p = planParams(s, asOf, {}, epMembership) as unknown as UnifiedFeePlanParams;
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
    rates: {},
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
  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /EP: Classic Validation/);
  assert.match(feesHtml, /Unverified schedules/);
  assert.equal(/Unverified schedules[^<]*EP-UP/.test(feesHtml), false);

  // Deadlines view also suppresses EP-UP unverified warning pre-2023-06-01.
  s.mode = "deadlines";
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
  const pctFees = renderFees(pctCtx);
  assert.match(pctFees, /class="warn"[^>]*>EP is on the PCT route/);

  // HR missing-fee state routeNote.
  const hrState = defaultState();
  hrState.offices = ["EP"];
  hrState.epMode = "classic";
  hrState.epStates = ["HR"];
  hrState.directFiling = { on: true, value: "2023-01-10" };
  hrState.grant = { on: true, value: "2026-01-10" };
  const hrFees = renderFees(makeCtx(hrState));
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
  assert.match(pctSide, /data-act="toggle-open" data-v="pctRouteTipDismissed"/);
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
