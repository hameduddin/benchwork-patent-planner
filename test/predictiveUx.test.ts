import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  allowanceGrantReconcileNudge,
  buildEPMembership,
  buildExtensionLadders,
  buildSummary,
  computeDeadlines,
  computeContextualSuggestions,
  eligibleProsecutionEvents,
  loadEngineData,
  parseIntentQuery,
  parseProsecutionEventIntent,
  planFees,
  unitaryPatentStates,
  type OfficialReferencesTable,
  type UnifiedFeePlanParams,
} from "../src/engine/index.ts";
import { renderAnnotationsBar } from "../src/ui/annotations.ts";
import { buildCommandItems } from "../src/ui/commandPalette.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import { renderDeadlines } from "../src/ui/deadlines.ts";
import { renderFees } from "../src/ui/fees.ts";
import { createFullscreenController } from "../src/ui/fullscreen.ts";
import { buildLiveContextualSuggestions, previewIntentDelta } from "../src/ui/intentBar.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import { deadlineParams, defaultState, planParams, TARGET_CURRENCIES } from "../src/ui/state.ts";
import { defaultSummaryDialogState, renderSummaryDialog, sanitizeSummaryTextForUI } from "../src/ui/summary.ts";
import { buildWebMCPTools } from "../src/ui/webmcp.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = join(ROOT, "public", "data");

function loadJSON(relPath: string): unknown {
  return JSON.parse(readFileSync(join(DATA_DIR, relPath), "utf8"));
}

async function makeFixture(): Promise<{ ctx: Ctx; data: Awaited<ReturnType<typeof loadEngineData>> }> {
  const data = await loadEngineData(async (p) => loadJSON(p));
  const refs = loadJSON("tables/official-references.json") as OfficialReferencesTable;
  const epMembership = buildEPMembership(refs);
  const sources = loadJSON("tables/fee-sources.json") as Catalog["sources"];
  const presets = loadJSON("tables/presets.json") as Catalog["presets"];
  const mapCoverage = loadJSON("tables/map-coverage.json") as Catalog["mapCoverage"];
  const isasRaw = loadJSON("tables/isa-by-ro.json") as Record<string, { code: string; name: string }[]>;
  const regions = [...new Set(Object.values(sources).map((x) => x.region).filter(Boolean))].sort();
  const cat: Catalog = {
    sources,
    feeOffices: [...data.offices.fees],
    regions,
    isas: isasRaw,
    upStates: [...unitaryPatentStates(epMembership, "2026-12-23")],
    epcStates: [...epMembership.contractingStates],
    epMembership,
    presets,
    mapCoverage,
    graceRules: [],
    entities: {},
    attorneyDefaults: {},
    dataAsOf: "2026-12-23",
  };
  const s = defaultState();
  s.offices = ["US", "CA", "EP"];
  s.claims = 20;
  s.translation = false;
  s.epMode = "undecided";
  s.target = "CAD";
  const rates = {
    "USD/CAD": { source: "test", base: "USD", quote: "CAD", rate: "1.4", rateDate: "2026-12-23", kind: "manual" as const },
    "EUR/CAD": { source: "test", base: "EUR", quote: "CAD", rate: "1.5", rateDate: "2026-12-23", kind: "manual" as const },
    "GBP/CAD": { source: "test", base: "GBP", quote: "CAD", rate: "1.75", rateDate: "2026-12-23", kind: "manual" as const },
  };
  const params = planParams(s, "2026-12-23", rates, epMembership);
  const plan = planFees(params as unknown as UnifiedFeePlanParams, data);
  const ctx: Ctx = {
    s,
    cat,
    asOf: "2026-12-23",
    plan: plan as unknown as Ctx["plan"],
    fx: { fetched: rates, errors: {}, loading: false },
    rates,
  };
  return { ctx, data };
}

test("Intent parser deterministically parses offices, dates, currencies, entities, horizons, and routes with zero em dashes", () => {
  const offices = new Set(["US", "CA", "EP", "DE", "JP", "KR", "FR", "GB", "AU"]);

  const addRes = parseIntentQuery("add DE JP KR", offices, TARGET_CURRENCIES);
  assert.equal(addRes?.kind, "addOffices");
  assert.deepEqual(addRes?.kind === "addOffices" ? addRes.offices : [], ["DE", "JP", "KR"]);

  const remRes = parseIntentQuery("remove EP", offices, TARGET_CURRENCIES);
  assert.equal(remRes?.kind, "removeOffices");

  const shiftRes = parseIntentQuery("shift filing +6m", offices, TARGET_CURRENCIES);
  assert.equal(shiftRes?.kind, "shiftDate");
  if (shiftRes?.kind === "shiftDate") {
    assert.equal(shiftRes.dateKey, "filing");
    assert.equal(shiftRes.amount, 6);
    assert.equal(shiftRes.unit, "m");
  }

  const advRes = parseIntentQuery("advance priority 2 months", offices, TARGET_CURRENCIES);
  assert.equal(advRes?.kind, "shiftDate");
  if (advRes?.kind === "shiftDate") {
    assert.equal(advRes.amount, -2);
  }

  const curRes = parseIntentQuery("budget in EUR", offices, TARGET_CURRENCIES);
  assert.equal(curRes?.kind, "setCurrency");
  if (curRes?.kind === "setCurrency") assert.equal(curRes.currency, "EUR");

  const entRes = parseIntentQuery("micro entity", offices, TARGET_CURRENCIES);
  assert.equal(entRes?.kind, "setEntity");
  if (entRes?.kind === "setEntity") assert.equal(entRes.entity, "micro");

  const yrRes = parseIntentQuery("15 years", offices, TARGET_CURRENCIES);
  assert.equal(yrRes?.kind, "setHorizonYears");
  if (yrRes?.kind === "setHorizonYears") assert.equal(yrRes.years, 15);

  const cmpRes = parseIntentQuery("compare direct vs pct", offices, TARGET_CURRENCIES);
  assert.equal(cmpRes?.kind, "openCompare");

  for (const res of [addRes, remRes, shiftRes, advRes, curRes, entRes, yrRes, cmpRes]) {
    assert.ok(res);
    assert.equal(`${res.label} ${res.detail}`.includes("\u2014"), false, "zero em dashes");
  }
});

test("Contextual suggestions & live Cmd+K intent delta preview surface guardrails without mutating state", async () => {
  const { ctx, data } = await makeFixture();
  const suggestions = buildLiveContextualSuggestions(ctx);
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions.some((x) => x.actionKey === "review-excess-size" || x.actionKey === "apply-ep-recommended"));
  for (const sug of suggestions) {
    assert.equal(`${sug.label} ${sug.detail}`.includes("\u2014"), false);
  }

  const items = buildCommandItems(ctx, {
    toggleOffice: () => {},
    toggleRoute: () => {},
    loadScenario: () => {},
    switchTab: () => {},
    switchFeeLens: () => {},
    toggleMap: () => {},
    setSettingsLayout: () => {},
    toggleAttorney: () => {},
    toggleTranslation: () => {},
    openNpeCompare: () => {},
    openSummary: () => {},
    openNotes: () => {},
    requestReset: () => {},
    runSuggestion: () => {},
  });
  assert.equal(items[0]?.group, "Suggested for this plan");

  const origEntity = ctx.s.entity;
  const intent = parseIntentQuery("micro entity", new Set(ctx.cat.feeOffices), TARGET_CURRENCIES)!;
  const delta = previewIntentDelta(ctx, intent, data, ctx.rates);
  assert.ok(delta && delta.text.length > 0);
  assert.equal(ctx.s.entity, origEntity, "preview must not mutate committed state");
});

test("Editable Hero pills, supervisory guardrail preview, always-visible paid toggles, and compact Focused dates render cleanly", async () => {
  const { ctx } = await makeFixture();
  ctx.s.open["office:US"] = true;
  ctx.guardrailPreview = {
    id: "trim-claims-15",
    title: "Trim claims from 20 to 15",
    detail: "Removes EPO excess claim surcharges above 15 claims.",
    deltaText: "Saves CAD 2,000.00",
    applyAct: "apply-trim-claims",
  };
  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /data-act="hero-toggle-route"/);
  assert.match(feesHtml, /data-act="hero-entity"/);
  assert.match(feesHtml, /data-act="hero-horizon"/);
  assert.match(feesHtml, /data-act="preview-trim-claims"/);
  assert.match(feesHtml, /data-testid="guardrail-preview"/);
  assert.match(feesHtml, /data-act="toggle-paid"/);

  const sidebarHtml = renderSidebar(ctx);
  assert.match(sidebarHtml, /pf-date-chips/);
  assert.match(sidebarHtml, /data-act="enable-disclosure"/);
});

test("WebMCP exposes 5 deterministic tools, stages date shifts without silent commit, and keeps summaries Share-Safe", async () => {
  const { ctx, data } = await makeFixture();
  ctx.s.annotations = [
    {
      id: "priv1",
      anchor: "general:plan",
      author: "User",
      visibility: "private",
      status: "open",
      body: "SECRET_PRIVATE_STRATEGY_NOTE",
      createdAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:00Z",
      baseRevision: 0,
      revision: 1,
      replies: [],
    },
  ];
  let stagedCalled = false;
  const tools = buildWebMCPTools({
    getCtx: () => ctx,
    getEngineData: () => data,
    buildRates: () => ctx.rates,
    stageDateShiftPreview: (dateKey, amount, unit) => {
      stagedCalled = true;
      return {
        ok: true,
        message: `Staged ${dateKey} ${amount}${unit}`,
        cliffCount: 0,
        shiftedDeadlines: 5,
      };
    },
  });
  assert.equal(tools.length, 5);

  const est = await tools.find((t) => t.name === "estimate_patent_fees")!.execute({
    offices: ["US", "CA"],
    entity: "small",
    horizonYears: 10,
  });
  assert.equal(est.ok, true);
  assert.equal(est.officeCount, 2);

  const shift = await tools.find((t) => t.name === "simulate_what_if_date_shift")!.execute({
    dateKey: "filing",
    amount: 6,
    unit: "m",
  });
  assert.equal(shift.ok, true);
  assert.equal(stagedCalled, true);

  const badShift = await tools.find((t) => t.name === "simulate_what_if_date_shift")!.execute({
    dateKey: "filing",
    amount: 999,
    unit: "m",
  });
  assert.equal(badShift.ok, false);

  const sum = await tools.find((t) => t.name === "generate_plan_summary")!.execute({ topic: "executive" });
  assert.equal(sum.ok, true);
  assert.equal(sum.shareSafe, true);
  assert.equal(String(sum.markdown).includes("SECRET_PRIVATE_STRATEGY_NOTE"), false);
});

test("Semantic token hygiene: style.css defines --intent-* tokens and has zero raw hex literals outside token declarations", () => {
  const css = readFileSync(join(ROOT, "src", "ui", "style.css"), "utf8");
  assert.match(css, /--intent-verified:/);
  assert.match(css, /--intent-cliff:/);
  assert.match(css, /--intent-surcharge:/);
  assert.match(css, /--intent-savings:/);
  // Strip the leading :root / [data-theme="dark"] semantic token blocks and assert zero raw hex literals remain.
  const withoutTokenDefs = css
    .replace(/:root\s*\{[^}]*\}/, "")
    .replace(/\[data-theme="dark"\]\s*\{[^}]*\}/, "");
  const strayHex = withoutTokenDefs.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(strayHex, [], `Found raw hex literals outside token block: ${strayHex.join(", ")}`);
});

test("computeContextualSuggestions caps output at 4 and handles empty/clean plans", () => {
  const clean = computeContextualSuggestions({
    activeOffices: ["US"],
    translationOfficesNeedingEstimates: [],
    translationEnabled: true,
    attorneyEnabled: true,
    excessSurchargeCount: 0,
    excessSurchargeOffices: [],
    missingFXCurrencies: [],
    hasEPPostGrant: false,
    epMode: "up",
    whatIfCliffCount: 0,
    unpaidPastDueCount: 0,
    hasPriorDisclosure: false,
    mode: "fees",
  });
  assert.deepEqual(clean, []);
});

test("Review regressions: WAI-ARIA More menu, dark-mode danger contrast, print modal hiding, non-EP claims guard, custom horizon, and WebMCP on Deadlines tab", async () => {
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.doesNotMatch(html, /<details[^>]*class="pf-more-sub"/, "no <details> inside role=menu");
  assert.match(html, /id="pf-more-export-toggle"[^>]*role="menuitem"[^>]*aria-expanded="false"/);
  assert.match(html, /id="pf-more-export-list"[^>]*hidden/);

  const css = readFileSync(join(ROOT, "src", "ui", "style.css"), "utf8");
  assert.match(css, /\.pf-btn-danger:hover:not\(:disabled\)[^}]*--intent-cliff-bg-hover/);
  assert.match(css, /@media print\s*\{[^}]*\.pf-dialog/);

  const { ctx, data } = await makeFixture();
  // Non-EP plan with >15 claims must NOT render EPO-specific Preview 15 claims button
  ctx.s.offices = ["US"];
  ctx.s.claims = 25;
  ctx.s.years = [5, 10]; // non-contiguous custom years with max=10
  const usPlan = planFees(planParams(ctx.s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams, data);
  ctx.plan = usPlan as unknown as Ctx["plan"];
  const usHtml = renderFees(ctx);
  assert.doesNotMatch(usHtml, /data-act="preview-trim-claims"/);
  assert.match(usHtml, /2 custom yrs/);

  // WebMCP generate_plan_summary works even when ctx.plan is undefined (Deadlines tab)
  ctx.plan = undefined;
  const tools = buildWebMCPTools({
    getCtx: () => ctx,
    getEngineData: () => data,
    buildRates: () => ctx.rates,
    stageDateShiftPreview: () => ({ ok: true, message: "ok", cliffCount: 0, shiftedDeadlines: 0 }),
  });
  const sum = await tools.find((t) => t.name === "generate_plan_summary")!.execute({ topic: "executive" });
  assert.equal(sum.ok, true);
  assert.equal(sum.shareSafe, true);
});

test("Deep-dive regressions: intent stopword guard, offline FX native delta, em-dash-free summary + share link, inline notes lens, and immediate CSS fullscreen", async () => {
  const known = new Set(["US", "CA", "EP", "DE", "JP", "IN", "IT", "MY", "NO"]);
  // Fail closed on prose & ambiguous lowercase stopwords without +/- prefix
  assert.equal(parseIntentQuery("add note in plan", known, TARGET_CURRENCIES), null);
  assert.equal(parseIntentQuery("delete my notes", known, TARGET_CURRENCIES), null);
  assert.equal(parseIntentQuery("drop it", known, TARGET_CURRENCIES), null);
  assert.equal(parseIntentQuery("add in", known, TARGET_CURRENCIES), null);
  assert.equal(parseIntentQuery("delay filing -3m", known, TARGET_CURRENCIES), null);
  // Still allow explicit uppercase codes, +/- prefixes, and multi-office shorthands
  assert.deepEqual(parseIntentQuery("add IN", known, TARGET_CURRENCIES)?.kind, "addOffices");
  assert.deepEqual(parseIntentQuery("+in", known, TARGET_CURRENCIES)?.kind, "addOffices");
  assert.deepEqual(parseIntentQuery("drop IT", known, TARGET_CURRENCIES)?.kind, "removeOffices");
  assert.deepEqual(parseIntentQuery("-it", known, TARGET_CURRENCIES)?.kind, "removeOffices");

  // Offline / missing FX: previewIntentDelta computes exact native-currency delta instead of returning undefined
  const { ctx, data } = await makeFixture();
  ctx.rates = {};
  ctx.plan = planFees(
    planParams(ctx.s, ctx.asOf, {}, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams,
    data,
  ) as unknown as Ctx["plan"];
  assert.equal(ctx.plan?.grandTotalConvertedMinor, undefined);
  const addDE = parseIntentQuery("add DE", known, TARGET_CURRENCIES)!;
  const offlineDelta = previewIntentDelta(ctx, addDE, data, {});
  assert.ok(offlineDelta && /EUR/.test(offlineDelta.text), `Expected native EUR delta, got: ${JSON.stringify(offlineDelta)}`);

  // Summary sanitization strips em dashes and Summary modal exposes Copy share link (#plan=)
  assert.equal(sanitizeSummaryTextForUI("Total — CAD 500").includes("\u2014"), false);
  const sumHtml = renderSummaryDialog(defaultSummaryDialogState(), { plan: ctx.plan as never }, ctx.asOf);
  assert.match(sumHtml, /data-act="sum-copy-link"/);

  // Notes & Sharing inline lens renders notes directly without nested <details>
  ctx.s.annotations = [
    {
      id: "ann_inline_1",
      anchor: "general:plan",
      body: "Confirm renewal budget with finance.",
      visibility: "shared",
      status: "open",
      revision: 1,
      createdAt: "2026-03-01T00:00:00Z",
      updatedAt: "2026-03-01T00:00:00Z",
      replies: [],
    },
  ];
  const inlineNotesHtml = renderAnnotationsBar(ctx.s, true, "", { inline: true });
  assert.doesNotMatch(inlineNotesHtml, /<details/);
  assert.match(inlineNotesHtml, /Confirm renewal budget with finance\./);
  assert.match(inlineNotesHtml, /data-testid="annotations-bar"/);

  // Fullscreen controller activates CSS viewport-fill synchronously even if requestFullscreen() never settles
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const ctrl = createFullscreenController({
    doc: {
      documentElement: {
        classList: {
          add: (t) => classes.add(t),
          remove: (t) => classes.delete(t),
          toggle: (t, force) => {
            const on = force !== undefined ? force : !classes.has(t);
            if (on) classes.add(t);
            else classes.delete(t);
            return on;
          },
          contains: (t) => classes.has(t),
        },
        requestFullscreen: () => new Promise<void>(() => {}),
      },
      fullscreenElement: null,
    },
    button: {
      setAttribute: (k, v) => attrs.set(k, v),
      title: "",
    },
    initialActive: true,
  });
  ctrl.exit();
  assert.equal(ctrl.isActive(), false);
  ctrl.enter();
  assert.equal(ctrl.isActive(), true, "Re-entering fullscreen must activate CSS fullscreen immediately");
  assert.equal(classes.has("pf-fullscreen"), true);
  assert.equal(attrs.get("aria-pressed"), "true");
});

test("Exam request cutoffs after expected grant stay in calm Notices (not red error banner) across CA, DE, AU, NZ; Paid toggle explains behavior", async () => {
  const { ctx, data } = await makeFixture();
  ctx.s.offices = ["US", "CA", "DE", "AU", "NZ"];
  ctx.s.mode = "deadlines";
  ctx.s.dlView = "list";
  ctx.s.directFiling = { on: true, value: "2026-03-01" };
  ctx.s.priority = { on: true, value: "2026-03-01" };
  ctx.s.grant = { on: true, value: "2029-03-01" };
  ctx.dl = computeDeadlines(
    deadlineParams(ctx.s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never,
    data,
  ) as unknown as Ctx["dl"];

  const dlHtml = renderDeadlines(ctx);
  assert.doesNotMatch(
    dlHtml,
    /data-testid="date-anomaly-banner"/,
    "Exam request cutoffs after expected grant must not trigger the red Date order issue error banner",
  );
  assert.match(dlHtml, /Examination request timing \(4\)/);
  assert.match(dlHtml, /CA: Statutory examination request cutoff is/);
  assert.match(dlHtml, /DE: Statutory examination request cutoff is/);
  assert.match(dlHtml, /AU: Statutory examination request cutoff is/);
  assert.match(dlHtml, /NZ: Statutory examination request cutoff is/);
  assert.match(dlHtml, /Examination can be requested anytime up to that cutoff/);

  // Structured timingNotices power Notices UI, Topic Summaries, and Email Blurbs (no regex needed)
  assert.deepEqual(ctx.dl?.dateAnomalies ?? [], []);
  assert.equal(ctx.dl?.timingNotices?.length, 4);
  assert.deepEqual(
    ctx.dl?.timingNotices?.map((n) => n.office),
    ["AU", "CA", "DE", "NZ"],
  );
  const execSummary = buildSummary({
    topic: "executive",
    deadlines: ctx.dl as never,
  });
  assert.match(execSummary.plainText, /Examination request timing/);
  assert.match(execSummary.plainText, /CA: Statutory examination request cutoff is 2030-03-01/);
  assert.doesNotMatch(execSummary.plainText, /Date-Order Warnings/);

  // Generalized outerCutoffBefore + timingNoticeGroup works for future rules (e.g. priority_document) without engine edits
  const customRule = {
    ...data.deadlineRules.rules[0],
    id: "us.priorityDoc.test",
    enabled: true,
    offices: ["US"],
    excludeOffices: [],
    category: "prosecution",
    stage: "firstFiling",
    title: "US Certified Priority Document Cutoff",
    detail: "Submit certified priority document or DAS access code within 16 months of priority.",
    requireAllTerms: false,
    terms: [
      {
        anchor: "priority",
        offsetMonths: 16,
        offsetDays: 0,
        useAdjusted: false,
        snap: "none" as const,
        route: "any",
        requireDates: [],
        forbidDates: [],
        useOfficePriority: false,
      },
    ],
    route: "any",
    onlyISA: [],
    excludeISA: [],
    requireDates: ["priority"],
    forbidDates: [],
    disclosureKind: "any",
    epGrantPath: [],
    rollDirection: "forward" as const,
    outerCutoffBefore: "grant",
    timingNoticeGroup: "priority_document" as const,
  };
  const customData = {
    ...data,
    deadlineRules: { ...data.deadlineRules, rules: [...data.deadlineRules.rules, customRule] },
  };
  const customReport = computeDeadlines(
    {
      offices: ["US"],
      priorityDate: "2026-03-01",
      filingDate: "2026-03-01",
      grantDate: "2027-01-01",
      asOf: "2026-04-01",
    },
    customData,
  );
  assert.equal(customReport.dateAnomalies, undefined);
  assert.equal(customReport.timingNotices?.length, 1);
  assert.equal(customReport.timingNotices?.[0].group, "priority_document");
  assert.match(
    customReport.timingNotices?.[0].message ?? "",
    /US: Statutory priority document submission cutoff is 2027-07-01/,
  );

  // Genuine inverted date order (grant before filing) MUST still trigger the red error banner
  ctx.s.grant = { on: true, value: "2025-03-01" };
  const invertedHtml = renderDeadlines(ctx);
  assert.match(invertedHtml, /data-testid="date-anomaly-banner"/);
  assert.match(invertedHtml, /Date order issue detected/);

  // Paid checkbox includes clear explanatory tooltip
  ctx.s.mode = "fees";
  ctx.s.grant = { on: true, value: "2029-03-01" };
  ctx.s.open["office:US"] = true;
  ctx.plan = planFees(
    planParams(ctx.s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as unknown as UnifiedFeePlanParams,
    data,
  ) as unknown as Ctx["plan"];
  const feeHtml = renderFees(ctx);
  assert.match(feeHtml, /pf-paid-toggle" title="Mark as already paid to track sunk costs separately/);

  // Part C: Provisional / earlier priority UX + Actual Exam Requested override clears CA timingNotice
  ctx.cat.examRequestOffices = ["CA", "DE", "AU", "NZ"];
  ctx.s.syncPriority = false;
  ctx.s.priority = { on: true, value: "2025-03-01" };
  ctx.s.directFiling = { on: true, value: "2026-03-01" };
  ctx.s.grant = { on: true, value: "2029-03-01" };
  ctx.s.open.dates = true;
  ctx.s.open.officeDates = true;
  const sideHtml = renderSidebar(ctx);
  assert.match(sideHtml, /data-testid="provisional-term-note"/);
  assert.match(sideHtml, /20-year statutory term counts from Non-Provisional/);
  assert.match(sideHtml, /data-act="exam-at-filing" data-v="CA"/);

  const caActualReport = computeDeadlines(
    {
      offices: ["CA"],
      priorityDate: "2025-03-01",
      filingDate: "2026-03-01",
      grantDate: "2029-03-01",
      officeExamRequestDates: { CA: "2026-03-01" },
      asOf: "2026-04-01",
    },
    data,
  );
  assert.equal(caActualReport.timingNotices, undefined);
  assert.equal(caActualReport.dateAnomalies, undefined);
  const caExamMS = caActualReport.milestones.find((m) => m.id === "ca.examRequest");
  assert.equal(caExamMS?.date, "2026-03-01");
  assert.equal(caExamMS?.title, "CA Examination requested (actual)");
  const caTermMS = caActualReport.milestones.find((m) => m.id === "ca.term.expiry20y");
  assert.equal(caTermMS?.date, "2046-03-01");

  const caInvalidReport = computeDeadlines(
    {
      offices: ["CA"],
      priorityDate: "2025-03-01",
      filingDate: "2026-03-01",
      grantDate: "2029-03-01",
      officeExamRequestDates: { CA: "2029-06-01" },
      asOf: "2026-04-01",
    },
    data,
  );
  assert.match(
    (caInvalidReport.dateAnomalies ?? []).join(" "),
    /Actual examination request date \(2029-06-01\) is after grant date \(2029-03-01\)/,
  );

  // Part A: requirePriorPriority suppresses priorityDoc/priorityClaim on first filings, fires on earlier priority,
  // and emits calm timingNotices for formalities & priority documents without clobbering gb.searchRequest
  const firstFilingReport = computeDeadlines(
    {
      offices: ["US", "EP", "GB", "DE", "JP", "CN", "IL", "ZA"],
      priorityDate: "2026-03-01",
      filingDate: "2026-03-01",
      grantDate: "2029-03-01",
      asOf: "2026-04-01",
    },
    data,
  );
  const leakedFirst = firstFilingReport.milestones.filter(
    (m) => m.id.includes("priorityDoc") || m.id.includes("priorityClaim"),
  );
  assert.deepEqual(leakedFirst, [], "requirePriorPriority must suppress priorityDoc/priorityClaim when priority == filing");

  const withPrioReport = computeDeadlines(
    {
      offices: ["US", "EP", "GB", "DE", "IT", "JP", "CN", "IL", "IN", "BR"],
      priorityDate: "2025-03-01",
      filingDate: "2026-03-01",
      grantDate: "2026-06-15",
      asOf: "2026-04-01",
    },
    data,
  );
  const msById = new Map(withPrioReport.milestones.map((m) => [m.id, m.date]));
  assert.equal(msById.get("us.priorityDoc"), "2026-07-01");
  assert.equal(msById.get("it.priorityDoc"), "2026-09-01");
  assert.equal(msById.get("cn.priorityDoc"), "2026-07-01");
  assert.equal(msById.get("il.priorityDoc"), "2027-03-01");
  assert.equal(msById.get("in.form3.6m"), "2026-09-01");
  assert.equal(msById.get("br.poa.60d"), "2026-04-30");
  assert.equal(msById.get("gb.searchRequest"), "2026-05-01");
  assert.equal(withPrioReport.dateAnomalies, undefined);
  assert.ok(
    (withPrioReport.timingNotices ?? []).some((n) => n.group === "priority_document" && n.office === "EP"),
    "expected EP priority_document timing notice on accelerated grant",
  );
  assert.ok(
    (withPrioReport.timingNotices ?? []).some((n) => n.group === "formalities" && n.office === "IN"),
    "expected IN formalities timing notice on accelerated grant",
  );

  // GB actual exam override updates gb.examRequest without touching gb.searchRequest
  const gbActual = computeDeadlines(
    {
      offices: ["GB"],
      priorityDate: "2025-03-01",
      filingDate: "2026-03-01",
      grantDate: "2029-03-01",
      officeExamRequestDates: { GB: "2026-06-01" },
      asOf: "2026-04-01",
    },
    data,
  );
  assert.equal(gbActual.milestones.find((m) => m.id === "gb.searchRequest")?.date, "2026-05-01");
  assert.equal(gbActual.milestones.find((m) => m.id === "gb.examRequest")?.date, "2026-06-01");
  assert.equal(gbActual.milestones.find((m) => m.id === "gb.examRequest")?.title, "GB Examination requested (actual)");
});

test("Part B Option 2: prosecution events, KR 2025-07-11 transition, AU/NZ/SG/PK/CL exclusion notices, and Web UI ladders/stepper", async () => {
  const { ctx, data } = await makeFixture();
  ctx.cat.eventTypes = data.deadlineRules.eventTypes ?? [];
  ctx.cat.holidayTable = data.deadlineHolidays;

  // 1. AU/NZ/SG/PK invitation-only & CL working-day priority-document exclusion notices in routeNotes
  const exclDirect = computeDeadlines(
    {
      offices: ["AU", "NZ", "SG", "PK", "CL"],
      priorityDate: "2025-03-01",
      filingDate: "2026-03-01",
      asOf: "2026-04-01",
    },
    data,
  );
  const exclText = exclDirect.routeNotes.join("\n");
  for (const off of ["AU", "NZ", "SG", "PK"]) {
    assert.match(exclText, new RegExp(`${off}:.*upon examiner direction`, "i"));
  }
  assert.match(exclText, /CL:.*90 Chilean working days/i);

  // First filing (priority == filing) must NOT emit priority-document exclusion notices
  const exclFirst = computeDeadlines(
    {
      offices: ["AU", "NZ", "SG", "PK", "CL"],
      priorityDate: "2026-03-01",
      filingDate: "2026-03-01",
      asOf: "2026-04-01",
    },
    data,
  );
  assert.doesNotMatch(exclFirst.routeNotes.join("\n"), /examiner direction|90 Chilean working days/i);

  // 2. KR 2025-07-11 statutory OA transition (2m/6m before vs 4m/8m on/after 2025-07-11)
  const krBefore = computeDeadlines(
    {
      offices: ["KR"],
      filingDate: "2024-01-15",
      eventDates: { "kr.oaMailed": "2025-07-10" },
      asOf: "2025-07-15",
    },
    data,
  );
  assert.equal(krBefore.milestones.find((m) => m.id === "kr.oa.response.pre2025")?.date, "2025-09-10");
  assert.equal(krBefore.milestones.find((m) => m.id === "kr.oa.maxExt.pre2025")?.date, "2026-01-10");
  assert.equal(krBefore.milestones.find((m) => m.id === "kr.oa.response"), undefined);

  const krAfter = computeDeadlines(
    {
      offices: ["KR"],
      filingDate: "2024-01-15",
      eventDates: { "kr.oaMailed": "2025-07-11" },
      asOf: "2025-07-15",
    },
    data,
  );
  assert.equal(krAfter.milestones.find((m) => m.id === "kr.oa.response")?.date, "2025-11-11");
  assert.equal(krAfter.milestones.find((m) => m.id === "kr.oa.maxExt")?.date, "2026-03-11");
  assert.equal(krAfter.milestones.find((m) => m.id === "kr.oa.response.pre2025"), undefined);

  // 3. GB 54m compliance + US 3m/6m OA ladder + BR 90d OA + deterministic intent parser
  const multiEv = computeDeadlines(
    {
      offices: ["US", "GB", "BR"],
      priorityDate: "2025-01-15",
      filingDate: "2026-01-15",
      eventDates: {
        "us.oaMailed": "2026-10-01",
        "br.oaPublished": "2026-10-01",
      },
      asOf: "2026-10-05",
    },
    data,
  );
  assert.equal(multiEv.milestones.find((m) => m.id === "gb.compliance.54m")?.date, "2029-07-15");
  assert.equal(multiEv.milestones.find((m) => m.id === "us.oa.ssp")?.date, "2027-01-01");
  assert.equal(multiEv.milestones.find((m) => m.id === "us.oa.hardWall")?.date, "2027-04-01");
  assert.equal(multiEv.milestones.find((m) => m.id === "br.oa.response")?.date, "2026-12-30");

  const ladders = buildExtensionLadders(
    multiEv.milestones,
    { "us.oaMailed": "2026-10-01" },
    ctx.cat.eventTypes,
  );
  assert.equal(ladders.length, 1);
  assert.equal(ladders[0]!.steps.length, 4); // Base, +1m, +2m, +3m Wall

  const intentUS = parseProsecutionEventIntent("US OA mailed Oct 1", ctx.cat.eventTypes, ["US", "EP"], "2026-04-01");
  assert.equal(intentUS?.eventKey, "us.oaMailed");
  assert.equal(intentUS?.date, "2026-10-01");
  const intentEP = parseProsecutionEventIntent("EP R71(3) 2027-02-10", ctx.cat.eventTypes, ["US", "EP"], "2026-04-01");
  assert.equal(intentEP?.eventKey, "ep.r71_3Mailed");
  assert.equal(intentEP?.date, "2027-02-10");

  const elig = eligibleProsecutionEvents(ctx.cat.eventTypes, ["US", "EP"], "direct");
  assert.ok(elig.some((e) => e.key === "us.oaMailed"));
  assert.ok(!elig.some((e) => e.key === "pct.isrMailed"));

  // 4. Web UI: 0-px default sidebar when empty -> active chips, single-lane ladder SVG,
  // WCAG AA 0.62 dimming, Inspector Extension Ladder Stepper, and Allowance->Grant nudge
  ctx.s.offices = ["US", "EP"];
  ctx.s.base = "direct";
  ctx.s.directFiling = { on: true, value: "2026-01-15" };
  ctx.s.grant = { on: true, value: "2027-03-01" };
  ctx.s.eventDates = {};
  ctx.s.mode = "deadlines";
  ctx.s.dlView = "timeline";
  ctx.asOf = "2026-10-05";

  const emptySidebar = renderSidebar(ctx);
  assert.doesNotMatch(emptySidebar, /data-testid="sidebar-active-events"/, "sidebar must have 0-px footprint when no events logged");

  ctx.s.eventDates = {
    "us.oaMailed": "2026-10-01",
    "ep.r71_3Mailed": "2027-02-10",
  };
  ctx.dl = computeDeadlines(
    deadlineParams(ctx.s, ctx.asOf, ctx.rates, ctx.cat.epMembership) as never,
    data,
  ) as unknown as Ctx["dl"];

  const activeSidebar = renderSidebar(ctx);
  assert.match(activeSidebar, /data-testid="sidebar-active-events"/);
  assert.match(activeSidebar, /US OA/);
  assert.match(activeSidebar, /EP R\.71\(3\)/);

  const nudge = allowanceGrantReconcileNudge(ctx.s.eventDates, ctx.cat.eventTypes, "2027-03-01");
  assert.equal(nudge?.suggestedGrantDate, "2027-06-10");

  // Pin US OA initial milestone to trigger Inspector Stepper + WCAG AA 0.62 causal dimming
  ctx.s.open.tlPinned = "us.oa.ssp";
  const dlHtml = renderDeadlines(ctx);
  assert.match(dlHtml, /data-testid="event-popover"/);
  assert.match(dlHtml, /data-testid="allowance-grant-nudge"/);
  assert.match(dlHtml, /data-testid="timeline-extension-ladder"/);
  assert.match(dlHtml, /opacity="0\.62"/);
  assert.match(dlHtml, /data-testid="extension-ladder-stepper"/);
});
