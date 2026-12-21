// Regression tests for Wave 1-5 Swift engine and worker parity sync:
// ENG-11 (.grace renewal pricing & mixed-currency office totals),
// FEE-P1-4 (hybrid Direct+PCT scenario comparison routing),
// FEE-P1-15 (AST-derived isExcessSizeSurcharge and UI guardrail),
// SEC-02 (blocking HTTP redirects in worker/fx.js).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  adjustDeadline,
  buildEPMembership,
  compareScenarios,
  computeDeadlines,
  FeeVariable,
  feeScheduleProblems,
  isExcessSizeSurcharge,
  isExtensionOrValidationEligible,
  loadEngineData,
  planFees,
  projectFees,
  renewalTimeline,
  type FeeItem,
  type RenewalSchedule,
} from "../src/engine/index.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import { renderFees } from "../src/ui/fees.ts";
import { deadlineParams, defaultState, epPathGuidanceFor, planParams } from "../src/ui/state.ts";
import type { DeadlinesReport, FeeSourceEntry, FXRate, PlanReport } from "../src/ui/types.ts";
import { handleFX } from "../worker/fx.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = buildEPMembership(data.officialReferences);

const FX_RATES: Record<string, FXRate> = {
  "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.38", rateDate: "2026-12-14", kind: "manual" },
  "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.50", rateDate: "2026-12-14", kind: "manual" },
  "JPY/CAD": { source: "manual", base: "JPY", quote: "CAD", rate: "0.0093", rateDate: "2026-12-14", kind: "manual" },
  "CNY/CAD": { source: "manual", base: "CNY", quote: "CAD", rate: "0.19", rateDate: "2026-12-14", kind: "manual" },
  "KRW/CAD": { source: "manual", base: "KRW", quote: "CAD", rate: "0.00098", rateDate: "2026-12-14", kind: "manual" },
  "TWD/CAD": { source: "manual", base: "TWD", quote: "CAD", rate: "0.043", rateDate: "2026-12-14", kind: "manual" },
  "JPY/USD": { source: "manual", base: "JPY", quote: "USD", rate: "0.0067", rateDate: "2026-12-14", kind: "manual" },
};

function makeCatalog(): Catalog {
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of data.feeSources.sources) sources[src.office] = src as unknown as FeeSourceEntry;
  const entities: Record<string, string[]> = {};
  for (const o of data.offices.fees) entities[o] = data.feeSchedules[o]?.entities ?? [];
  return {
    sources,
    feeOffices: data.offices.fees,
    regions: [...new Set(data.feeSources.sources.map((x) => x.region))],
    isas: Object.fromEntries(data.isaByRO.receivingOffices.map((r) => [r.receivingOffice, r.searchAuthorities])),
    upStates: [...epMembership.unitaryPatentStates].sort(),
    epcStates: [...epMembership.contractingStates],
    epMembership,
    presets: data.presets,
    mapCoverage: data.mapCoverage,
    graceRules: data.gracePeriods.rules as unknown as Catalog["graceRules"],
    entities,
    attorneyDefaults: {},
    dataAsOf: "2026-12-14",
  };
}

const cat = makeCatalog();

// ---------------------------------------------------------------------------------------------------------------
// 1. ENG-11: .grace renewal pricing at max(due, today) & outstandingWithSurcharges

test("ENG-11: grace renewal stages price at max(due, today) and report outstandingWithSurcharges", () => {
  // Fee revision takes effect 2026-04-01 during the grace window (due 2026-01-15, grace to 2026-07-15).
  const fixedSurchargeSchedule: RenewalSchedule = {
    office: "XX",
    currency: "USD",
    minorUnitsPerMajor: 100,
    asOf: "2026-05-01",
    sourceURL: "https://example.test/renewals",
    verifiedBy: "",
    verifiedOn: "",
    entities: ["large", "small"],
    basis: "filing",
    dueRule: "sameDay",
    earlyMonths: 6,
    graceMonths: 6,
    surcharge: {
      citation: "S",
      rows: [
        { effectiveFrom: "2025-01-01", amounts: { large: 2000, small: 1000 } },
        { effectiveFrom: "2026-04-01", amounts: { large: 3000, small: 1500 } },
      ],
    },
    endsAtGrant: false,
    countFromBasis: false,
    notes: [],
    stages: [
      {
        id: "y2",
        label: "Year 2",
        citation: "c",
        monthsFromBasis: 24,
        rows: [
          { effectiveFrom: "2025-01-01", amounts: { large: 10000, small: 5000 } },
          { effectiveFrom: "2026-04-01", amounts: { large: 12000, small: 6000 } },
        ],
      },
    ],
  };

  // During .grace after 2026-04-01: priced at today (2026-05-01) using revised base rate and surcharge.
  const inGrace = renewalTimeline(fixedSurchargeSchedule, {
    entity: "large",
    filingDate: "2024-01-15",
    projectionDate: "2026-05-01",
    paid: [],
  });
  assert.equal(inGrace.lines.length, 1);
  assert.equal(inGrace.lines[0].status, "grace");
  assert.equal(inGrace.lines[0].amount, 12000);
  assert.equal(inGrace.lines[0].surcharge, 3000);
  assert.equal(inGrace.lines[0].effectiveFrom, "2026-04-01");
  assert.equal(inGrace.lines[0].atLatestKnownRate, false);
  assert.equal(inGrace.outstanding, 12000);
  assert.equal(inGrace.outstandingWithSurcharges, 15000);

  // While .open before due date: priced at due (2026-01-15), no grace surcharge in outstandingWithSurcharges.
  const whileOpen = renewalTimeline(fixedSurchargeSchedule, {
    entity: "large",
    filingDate: "2024-01-15",
    projectionDate: "2026-01-10",
    paid: [],
  });
  assert.equal(whileOpen.lines[0].status, "open");
  assert.equal(whileOpen.lines[0].amount, 10000);
  assert.equal(whileOpen.lines[0].surcharge, 2000);
  assert.equal(whileOpen.outstanding, 10000);
  assert.equal(whileOpen.outstandingWithSurcharges, 10000);

  // Percentage surcharge (50%) applies to revised grace-date base amount (50% of 120.00 = 60.00).
  const pctSchedule: RenewalSchedule = {
    ...fixedSurchargeSchedule,
    surcharge: { citation: "R", percent: 50 },
  };
  const pctGrace = renewalTimeline(pctSchedule, {
    entity: "large",
    filingDate: "2024-01-15",
    projectionDate: "2026-05-01",
    paid: [],
  });
  assert.equal(pctGrace.lines[0].amount, 12000);
  assert.equal(pctGrace.lines[0].surcharge, 6000);
  assert.equal(pctGrace.outstanding, 12000);
  assert.equal(pctGrace.outstandingWithSurcharges, 18000);

  // startsAfterGrant without grantDate returns 0 for both outstanding and outstandingWithSurcharges.
  const postGrantOnly: RenewalSchedule = {
    ...fixedSurchargeSchedule,
    startsAfterGrant: true,
  };
  const ungranted = renewalTimeline(postGrantOnly, {
    entity: "large",
    filingDate: "2024-01-15",
    projectionDate: "2026-05-01",
    paid: [],
  });
  assert.equal(ungranted.lines.length, 0);
  assert.equal(ungranted.outstanding, 0);
  assert.equal(ungranted.outstandingWithSurcharges, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// 2. ENG-11: Mixed-currency nativeTotalMinor handling on FeePlannerOfficeTotal

test("ENG-11: mixed-currency office totals preserve non-native currency sums and line counts", () => {
  const report = planFees(
    {
      offices: ["US", "JP"],
      filingRoute: "pctNationalPhase",
      filingDate: "2026-01-15",
      asOf: "2026-06-01",
      targetCurrency: "USD",
      fxRates: FX_RATES,
      includeTranslationFees: true,
      wordCount: 8000,
    },
    data,
  );

  const jpTot = report.officeTotals.find((t) => t.office === "JP");
  assert.ok(jpTot, "JP office total must exist");
  const jpIncluded = report.lines.filter((l) => l.office === "JP" && l.included);
  const jpNative = jpIncluded.filter((l) => l.currency === "JPY");
  const jpUSD = jpIncluded.filter((l) => l.currency === "USD");
  assert.ok(jpUSD.length > 0, "JP must include USD translation line");
  const expectedUSDSum = jpUSD.reduce((acc, l) => acc + l.amountMinor, 0);
  const expectedJPYSum = jpNative.reduce((acc, l) => acc + l.amountMinor, 0);

  assert.equal(jpTot.currency, "JPY");
  assert.equal(jpTot.nativeTotalMinor, expectedJPYSum);
  assert.equal(jpTot.hasMixedCurrencies, true);
  assert.deepEqual(jpTot.additionalCurrencyTotals, { USD: expectedUSDSum });
  assert.equal(jpTot.nativeIncludedLineCount, jpNative.length);
  assert.equal(jpTot.includedLineCount, jpIncluded.length);

  // Single-currency office (US) omits mixed-currency fields.
  const usTot = report.officeTotals.find((t) => t.office === "US");
  assert.ok(usTot, "US office total must exist");
  assert.equal(usTot.hasMixedCurrencies, undefined);
  assert.equal(usTot.additionalCurrencyTotals, undefined);
  assert.equal(usTot.nativeIncludedLineCount, undefined);
});

// ---------------------------------------------------------------------------------------------------------------
// 3. FEE-P1-4: Hybrid Direct+PCT NPE Scenario Comparison routing

test("FEE-P1-4: hybrid Direct+PCT scenario comparison defaults non-direct-only offices to pctNationalPhase", () => {
  const sharedBase = {
    offices: ["US", "WO.CA"],
    filingRoute: "direct" as const,
    pctISA: "CA",
    filingDate: "2026-01-15",
    pctFilingDate: "2027-01-15",
    asOf: "2026-06-01",
    targetCurrency: "CAD",
    fxRates: FX_RATES,
    officeRoutes: { US: "direct" as const },
  };

  // Hybrid mode via roPrefix: EP/JP/CN/KR default to pctNationalPhase, US stays direct, TW stays direct.
  const [hybridEP] = compareScenarios({
    bundles: [{ id: "ep", name: "EP", offices: ["EP"] }],
    baseParams: sharedBase,
    data,
    roPrefix: ["WO.CA"],
  });
  const [explicitPCTEP] = compareScenarios({
    bundles: [{ id: "ep", name: "EP", offices: ["EP"] }],
    baseParams: { ...sharedBase, filingRoute: "pctNationalPhase", officeRoutes: {} },
    data,
    roPrefix: ["WO.CA"],
  });
  const [directEP] = compareScenarios({
    bundles: [{ id: "ep", name: "EP", offices: ["EP"] }],
    baseParams: {
      ...sharedBase,
      offices: ["US"],
      officeRoutes: { US: "direct" },
    },
    data,
    roPrefix: [],
  });
  assert.equal(
    hybridEP.officialMinor,
    explicitPCTEP.officialMinor,
    "Hybrid EP bundle must price via PCT national phase, matching explicit PCT route",
  );
  assert.notEqual(
    hybridEP.officialMinor,
    directEP.officialMinor,
    "Hybrid EP bundle must differ from pure direct EP filing",
  );

  // Direct override on US and direct-only TW remain direct while EP/JP/CN/KR route as PCT NPE.
  const [hybridBundle] = compareScenarios({
    bundles: [{ id: "ip5-tw", name: "IP5 + TW", offices: ["US", "EP", "JP", "CN", "KR", "TW"] }],
    baseParams: sharedBase,
    data,
    roPrefix: ["WO.CA"],
  });
  const expectedReport = planFees(
    {
      ...sharedBase,
      offices: ["WO.CA", "US", "EP", "JP", "CN", "KR", "TW"],
      officeRoutes: {
        US: "direct",
        EP: "pctNationalPhase",
        JP: "pctNationalPhase",
        CN: "pctNationalPhase",
        KR: "pctNationalPhase",
        TW: "direct",
      },
    },
    data,
  );
  assert.equal(hybridBundle.grandTotalMinor, expectedReport.grandTotalConvertedMinor);

  // Hybrid mode detected even without roPrefix when baseParams.officeRoutes has a pctNationalPhase entry.
  const [routeTriggeredHybrid] = compareScenarios({
    bundles: [{ id: "ep", name: "EP", offices: ["EP"] }],
    baseParams: {
      ...sharedBase,
      offices: ["US", "JP"],
      officeRoutes: { US: "direct", JP: "pctNationalPhase" },
    },
    data,
    roPrefix: [],
  });
  const expectedEPPctOnly = planFees(
    {
      ...sharedBase,
      offices: ["EP"],
      officeRoutes: { EP: "pctNationalPhase" },
    },
    data,
  );
  assert.equal(routeTriggeredHybrid.officialMinor, expectedEPPctOnly.kindSubtotals?.official);
});

// ---------------------------------------------------------------------------------------------------------------
// 4. FEE-P1-15: AST-derived isExcessSizeSurcharge & UI guardrail

test("FEE-P1-15: isExcessSizeSurcharge derives from FeeItem AST and drives UI excess-size guardrail", () => {
  const baseRow = [{ effectiveFrom: "2025-01-01", amounts: { standard: 1000 } }];
  const makeItem = (overrides: Partial<FeeItem>): FeeItem => ({
    id: "test.item",
    label: "Arbitrary localized label",
    trigger: "filing",
    citation: "Test",
    rows: baseRow,
    ...overrides,
  });

  // Positive AST cases
  assert.equal(
    isExcessSizeSurcharge(makeItem({ units: { op: "sub", args: [{ var: "claimCount" }, { const: 20 }] } })),
    true,
  );
  assert.equal(
    isExcessSizeSurcharge(makeItem({ units: { op: "sub", args: [{ var: "independentCount" }, { const: 3 }] } })),
    true,
  );
  assert.equal(
    isExcessSizeSurcharge(
      makeItem({
        units: {
          op: "ceilDiv",
          args: [{ op: "sub", args: [{ var: "sheetCount" }, { const: 100 }] }, { const: 50 }],
        },
      }),
    ),
    true,
  );
  assert.equal(
    isExcessSizeSurcharge(
      makeItem({ predicate: { op: "gt", lhs: { var: "pageCount" }, rhs: { const: 35 } } }),
    ),
    true,
  );
  assert.equal(
    isExcessSizeSurcharge(
      makeItem({ predicate: { op: "eq", lhs: { var: "hasMultipleDependent" }, rhs: { const: 1 } } }),
    ),
    true,
  );

  // Negative AST cases: plain per-claim base fee (starting at claim 1) or constant fee
  assert.equal(isExcessSizeSurcharge(makeItem({ units: { var: "claimCount" } })), false);
  assert.equal(isExcessSizeSurcharge(makeItem({ units: { const: 1 } })), false);

  // End-to-end planFees check on US, EP, JP
  const report = planFees(
    {
      offices: ["US", "EP", "JP"],
      filingDate: "2026-01-15",
      asOf: "2026-06-01",
      claimCount: 25,
      independentCount: 4,
      multipleDependentClaims: 1,
      pages: 40,
      sheets: 120,
      targetCurrency: "CAD",
      fxRates: FX_RATES,
    },
    data,
  );
  const surchargeIDs = new Set(report.lines.filter((l) => l.isExcessSizeSurcharge === true).map((l) => l.id));
  assert.ok(surchargeIDs.has("US:us.excessClaims"), "US excess claims must be flagged");
  assert.ok(surchargeIDs.has("US:us.excessIndependent"), "US excess independent claims must be flagged");
  assert.ok(surchargeIDs.has("US:us.applicationSize"), "US application size fee must be flagged");
  assert.ok(surchargeIDs.has("US:us.multipleDependent"), "US multiple-dependent claim fee must be flagged");
  assert.ok(surchargeIDs.has("EP:ep.claims16to50"), "EP 16-50 claims fee must be flagged");
  assert.ok(surchargeIDs.has("EP:ep.pages"), "EP excess pages fee must be flagged");
  assert.ok(!surchargeIDs.has("US:us.filing"), "Basic filing fee must not be flagged");
  assert.ok(
    !surchargeIDs.has("JP:jp.examinationPerClaim"),
    "Per-claim base fee starting at claim 1 must not be flagged as a threshold surcharge",
  );

  // UI guardrail relies on structured isExcessSizeSurcharge, not English label regex.
  const s = defaultState();
  s.offices = ["US"];
  s.claims = 10;
  s.independent = 2;
  s.pages = "";
  s.sheets = "";
  const basePlan = planFees(planParams(s, "2026-06-01", FX_RATES, epMembership) as never, data) as unknown as PlanReport;
  const baseDl = computeDeadlines(
    deadlineParams(s, "2026-06-01", FX_RATES, epMembership) as never,
    data,
  ) as unknown as DeadlinesReport;

  const makeUiCtx = (plan: PlanReport): Ctx => ({
    s,
    cat,
    asOf: "2026-06-01",
    plan,
    dl: baseDl,
    fx: { fetched: {}, errors: {}, loading: false },
    rates: FX_RATES,
    epGuidance: epPathGuidanceFor(s, epMembership),
    shareSafeExport: true,
  });

  // Synthetic non-English label with isExcessSizeSurcharge: true MUST trigger guardrail.
  const flaggedPlan: PlanReport = {
    ...basePlan,
    lines: [
      ...basePlan.lines,
      {
        id: "EP:ep.localizedSurcharge",
        office: "EP",
        label: "Zusatzgebuehr",
        phase: "preGrant",
        amountMinor: 27500,
        currency: "EUR",
        minorUnitsPerMajor: 100,
        convertedMinor: 41250,
        included: true,
        citation: "Rule 45 EPC",
        resolvedEntity: "standard",
        stage: "firstFiling",
        kind: "official",
        isExcessSizeSurcharge: true,
      },
    ],
  };
  assert.match(renderFees(makeUiCtx(flaggedPlan)), /data-testid="excess-size-guardrail"/);

  // Line with English surcharge words in label but WITHOUT isExcessSizeSurcharge MUST NOT trigger guardrail.
  const regexBaitPlan: PlanReport = {
    ...basePlan,
    lines: basePlan.lines.map((l) => ({
      ...l,
      label: "Excess additional claim application size sheet fee",
      isExcessSizeSurcharge: undefined,
    })),
  };
  assert.doesNotMatch(renderFees(makeUiCtx(regexBaitPlan)), /data-testid="excess-size-guardrail"/);
});

// ---------------------------------------------------------------------------------------------------------------
// 5. SEC-02: Block HTTP redirects in Cloudflare FX Worker

test("SEC-02: worker/fx.js passes redirect manual, never follows or caches 3xx, and rejects cleanly", async () => {
  const origFetch = globalThis.fetch;
  const origCaches = (globalThis as { caches?: unknown }).caches;
  const cacheStore = new Map<string, Response>();
  let putCount = 0;

  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(req: Request) {
        const hit = cacheStore.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req: Request, res: Response) {
        putCount += 1;
        cacheStore.set(req.url, res.clone());
      },
    },
  };

  try {
    // Case A: All upstream providers return HTTP 302 redirects -> never followed, never cached, 502 returned.
    const callsA: { url: string; redirect?: RequestRedirect }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      callsA.push({ url, redirect: init?.redirect });
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example/ssrf-target" },
      });
    }) as typeof fetch;

    const resA = await handleFX(new Request("https://planner.example/api/fx?to=CAD&from=EUR"));
    assert.equal(resA.status, 502);
    assert.equal(resA.headers.get("Cache-Control"), "no-store");
    const bodyA = (await resA.json()) as { rates: Record<string, unknown>; errors: Record<string, string> };
    assert.deepEqual(bodyA.rates, {});
    assert.match(bodyA.errors.EUR, /redirect blocked \(HTTP 302\)/);
    assert.equal(putCount, 0, "3xx responses must never be cached");
    assert.ok(callsA.length >= 3, "All fallback providers should be attempted");
    assert.ok(
      callsA.every((c) => c.redirect === "manual"),
      "Every upstream fetch must specify redirect: manual",
    );
    assert.ok(
      callsA.every((c) => !c.url.includes("evil.example")),
      "Worker must never follow redirect Location targets",
    );

    // Case B: First provider (Bank of Canada) returns 301 redirect, second provider (Frankfurter) succeeds.
    cacheStore.clear();
    putCount = 0;
    const callsB: { url: string; redirect?: RequestRedirect }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      callsB.push({ url, redirect: init?.redirect });
      if (url.includes("bankofcanada.ca")) {
        return new Response(null, { status: 301, headers: { Location: "https://evil.example/boc" } });
      }
      if (url.includes("frankfurter.dev")) {
        return new Response(JSON.stringify({ date: "2026-12-20", rates: { CAD: 1.5123 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected provider call: ${url}`);
    }) as typeof fetch;

    const resB = await handleFX(new Request("https://planner.example/api/fx?to=CAD&from=EUR"));
    assert.equal(resB.status, 200);
    const bodyB = (await resB.json()) as {
      rates: Record<string, { source: string; rate: string }>;
      errors: Record<string, string>;
    };
    assert.equal(bodyB.rates.EUR.source, "Frankfurter (ECB)");
    assert.equal(bodyB.rates.EUR.rate, "1.5123");
    assert.deepEqual(bodyB.errors, {});
    assert.equal(putCount, 1, "Only the 200 provider response should be cached");
    assert.ok(callsB.every((c) => c.redirect === "manual"));
    assert.ok(callsB.every((c) => !c.url.includes("evil.example")));
  } finally {
    globalThis.fetch = origFetch;
    if (origCaches === undefined) {
      delete (globalThis as { caches?: unknown }).caches;
    } else {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 6. Wave 6 ENG-12: sundayToMonday weekend roll, EP 2025 dated closures, and closed direct-PCT offices

test("ENG-12: sundayToMonday shifts Sunday to Monday without shifting Saturday, and EP 2025 closures apply", () => {
  const usCal = data.deadlineHolidays.calendars.find((c) => c.office === "US");
  assert.ok(usCal, "US holiday calendar must exist");
  const inaug = usCal.recurring.find((r) => r.name === "Inauguration Day");
  assert.equal(inaug?.weekendRoll, "sundayToMonday");

  // 2041-01-20 is Sunday -> observed Monday 2041-01-21 (5 U.S.C. s. 6103(c)) -> rolls to Tuesday 2041-01-22.
  const sunAdj = adjustDeadline("2041-01-20", "US", false, false, data.deadlineHolidays);
  assert.equal(sunAdj.wasAdjusted, true);
  assert.equal(sunAdj.adjustedDate, "2041-01-22");
  const monAdj = adjustDeadline("2041-01-21", "US", false, false, data.deadlineHolidays);
  assert.equal(monAdj.wasAdjusted, true);
  assert.equal(monAdj.adjustedDate, "2041-01-22");

  // 2029-01-20 is Saturday -> must NOT observe on Friday 2029-01-19 (only Sunday rolls to Monday).
  const friAdj = adjustDeadline("2029-01-19", "US", false, false, data.deadlineHolidays);
  assert.equal(friAdj.wasAdjusted, false);
  assert.equal(friAdj.adjustedDate, "2029-01-19");

  // 2025 EP dated closures (OJ EPO 2024, A91): Liberation Day (The Hague) and Bridging Days.
  const libAdj = adjustDeadline("2025-05-05", "EP", false, false, data.deadlineHolidays);
  assert.equal(libAdj.wasAdjusted, true);
  assert.equal(libAdj.adjustedDate, "2025-05-06");
  const bridgeAdj = adjustDeadline("2025-12-29", "EP", false, false, data.deadlineHolidays);
  assert.equal(bridgeAdj.wasAdjusted, true);
  assert.equal(bridgeAdj.adjustedDate, "2026-01-02");
});

test("ENG-12: closed direct-PCT offices (BE, FR, GR, IE, NL) have pctNationalPhaseMonths === 0 and route via EP only", () => {
  const closed = new Set(["BE", "FR", "GR", "IE", "NL"]);
  for (const src of data.feeSources.sources) {
    if (closed.has(src.office)) {
      assert.equal(src.pctNationalPhaseMonths, 0, `${src.office} must have pctNationalPhaseMonths === 0`);
    } else {
      assert.ok(
        src.pctNationalPhaseMonths === 30 || src.pctNationalPhaseMonths === 31,
        `${src.office} must have pctNationalPhaseMonths 30 or 31`,
      );
    }
  }

  // On PCT route, closed direct-PCT offices emit no direct PCT NPE deadline and no national-phase fee lines.
  const dl = computeDeadlines(
    {
      offices: ["BE", "FR", "GR", "IE", "NL", "EP"],
      filingRoute: "pctNationalPhase",
      priorityDate: "2026-01-15",
      pctFilingDate: "2027-01-15",
      asOf: "2026-06-01",
    },
    data,
  );
  for (const code of closed) {
    assert.equal(
      dl.milestones.some((m) => m.office === code && m.category === "pctNationalPhase"),
      false,
      `${code} must not emit a direct PCT national phase deadline`,
    );
  }
  assert.ok(
    dl.milestones.some((m) => m.office === "EP" && m.category === "pctNationalPhase"),
    "EP regional phase entry deadline must still be emitted",
  );
  assert.ok(dl.routeNotes.some((n) => n.includes("Closed direct PCT route")));

  const plan = planFees(
    {
      offices: ["BE", "FR", "GR", "IE", "NL", "EP"],
      filingRoute: "pctNationalPhase",
      priorityDate: "2026-01-15",
      pctFilingDate: "2027-01-15",
      asOf: "2026-06-01",
      targetCurrency: "EUR",
      fxRates: FX_RATES,
    },
    data,
  );
  for (const code of closed) {
    assert.equal(
      plan.lines.some((l) => l.office === code && l.included),
      false,
      `${code} must omit direct national-phase fees in PCT mode`,
    );
  }
  assert.ok(plan.lines.some((l) => l.office === "EP" && l.included));
});

// ---------------------------------------------------------------------------------------------------------------
// 7. Wave 6 ENG-13: FY2025 US opt-in prosecution fees, EP ext/val start-date guards + MD, and WO.US 6 ISAs

test("ENG-13: FY2025 US prosecution opt-in items validate and price accurately across entity tiers", () => {
  for (const [office, sched] of Object.entries(data.feeSchedules)) {
    assert.deepEqual(feeScheduleProblems(sched), [], `${office} schedule must have zero schema problems`);
  }

  const us = data.feeSchedules.US;
  assert.ok(us, "US fee schedule must exist");
  const projectUS = (entity: string, vars: Record<string, number>) => {
    const proj = projectFees(us, {
      entity,
      variables: {
        [FeeVariable.claimCount]: 15,
        [FeeVariable.independentCount]: 3,
        [FeeVariable.hasMultipleDependent]: 0,
        [FeeVariable.sheetCount]: 25,
        [FeeVariable.paidClaimCount]: 0,
        [FeeVariable.paidIndependentCount]: 0,
        [FeeVariable.paidMultipleDependent]: 0,
        [FeeVariable.filingPaid]: 0,
        [FeeVariable.examinationPaid]: 0,
        [FeeVariable.paperFiling]: 0,
        [FeeVariable.nonDocx]: 0,
        ...vars,
      },
      eventDates: {},
      projectionDate: "2026-06-01",
    });
    assert.deepEqual(proj.needsInput, []);
    return Object.fromEntries(proj.lines.map((l) => [l.itemID, l.amount]));
  };

  // Baseline omits all opt-in items.
  const baseline = projectUS("large", {});
  assert.equal(baseline["us.idsSize51to100"], undefined);
  assert.equal(baseline["us.continuingApp6to9"], undefined);
  assert.equal(baseline["us.rceFirst"], undefined);
  assert.equal(baseline["us.eot1Month"], undefined);

  // 37 CFR 1.17(v) IDS size fees (flat across entity tiers).
  assert.equal(projectUS("large", { [FeeVariable.idsCitationCount]: 50 })["us.idsSize51to100"], undefined);
  for (const entity of ["large", "small", "micro"]) {
    assert.equal(projectUS(entity, { [FeeVariable.idsCitationCount]: 75 })["us.idsSize51to100"], 20000);
    assert.equal(projectUS(entity, { [FeeVariable.idsCitationCount]: 150 })["us.idsSize101to200"], 50000);
    assert.equal(projectUS(entity, { [FeeVariable.idsCitationCount]: 250 })["us.idsSizeOver200"], 80000);
  }

  // 37 CFR 1.17(w) Continuing application fees.
  assert.equal(projectUS("large", { [FeeVariable.continuingAgeYears]: 6 })["us.continuingApp6to9"], undefined);
  assert.equal(projectUS("large", { [FeeVariable.continuingAgeYears]: 7 })["us.continuingApp6to9"], 270000);
  assert.equal(projectUS("small", { [FeeVariable.continuingAgeYears]: 7 })["us.continuingApp6to9"], 108000);
  assert.equal(projectUS("micro", { [FeeVariable.continuingAgeYears]: 7 })["us.continuingApp6to9"], 54000);
  assert.equal(projectUS("large", { [FeeVariable.continuingAgeYears]: 10 })["us.continuingAppOver9"], 400000);
  assert.equal(projectUS("small", { [FeeVariable.continuingAgeYears]: 10 })["us.continuingAppOver9"], 160000);
  assert.equal(projectUS("micro", { [FeeVariable.continuingAgeYears]: 10 })["us.continuingAppOver9"], 80000);

  // 37 CFR 1.17(e) RCE fees and 37 CFR 1.17(a) Extension of time fees.
  assert.equal(projectUS("large", { [FeeVariable.rceCount]: 1 })["us.rceFirst"], 150000);
  assert.equal(projectUS("small", { [FeeVariable.rceCount]: 2 })["us.rceSecondPlus"], 114400);
  assert.equal(projectUS("micro", { [FeeVariable.eotMonths]: 1 })["us.eot1Month"], 4700);
  assert.equal(projectUS("large", { [FeeVariable.eotMonths]: 5 })["us.eot5Months"], 339500);
});

test("ENG-13: EP extension/validation designation fees, start-date guards, and Moldova (MD) EPC membership", () => {
  assert.equal(epMembership.contractingStates.size, 40);
  assert.equal(epMembership.contractingStates.has("MD"), true, "MD is the 40th EPC contracting state");
  assert.equal(epMembership.extensionAndValidationStates.size, 6);
  assert.equal(epMembership.extensionAndValidationStates.has("MD"), false);
  assert.equal(isExtensionOrValidationEligible("LA", "2025-04-01"), true);
  assert.equal(isExtensionOrValidationEligible("LA", "2025-03-31"), false);
  assert.equal(isExtensionOrValidationEligible("BA", "2004-12-01"), true);
  assert.equal(isExtensionOrValidationEligible("BA", "2004-11-30"), false);

  const epStatesAndFees: [string, string, number][] = [
    ["BA", "EP:ep.extensionBA", 10200],
    ["GE", "EP:ep.validationGE", 20000],
    ["KH", "EP:ep.validationKH", 18000],
    ["LA", "EP:ep.validationLA", 18000],
    ["MA", "EP:ep.validationMA", 24000],
    ["TN", "EP:ep.validationTN", 18000],
  ];

  // Filing date on/after 2025-04-01 makes all 6 states eligible (micro === standard: no Rule 7a(3) reduction).
  for (const tier of ["standard", "micro"] as const) {
    const plan = planFees(
      {
        offices: ["EP"],
        entityTier: tier,
        claimCount: 10,
        independentCount: 1,
        pages: 20,
        filingDate: "2025-04-01",
        grantDate: "2028-04-01",
        epGrantPath: { classicValidation: { states: ["BA", "GE", "KH", "LA", "MA", "TN", "MD"] } },
        targetCurrency: "EUR",
        asOf: "2026-12-14",
      },
      data,
    );
    for (const [state, lineID, fee] of epStatesAndFees) {
      assert.equal(
        plan.lines.find((l) => l.id === lineID)?.amountMinor,
        fee,
        `${state} (${tier}) designation fee`,
      );
    }
    assert.equal(
      plan.routeNotes.some((n) => n.includes("unavailable for filing date")),
      false,
      "All 6 ext/val states and MD must be eligible on 2025-04-01",
    );
  }

  // Filing date 2025-03-31 (1 day before LA entry into force): LA is excluded with explicit advisory note.
  const preLAPlan = planFees(
    {
      offices: ["EP"],
      entityTier: "standard",
      claimCount: 10,
      independentCount: 1,
      pages: 20,
      filingDate: "2025-03-31",
      grantDate: "2028-03-31",
      epGrantPath: { classicValidation: { states: ["LA", "MA"] } },
      targetCurrency: "EUR",
      asOf: "2026-12-14",
    },
    data,
  );
  assert.equal(preLAPlan.lines.find((l) => l.id === "EP:ep.validationLA"), undefined);
  assert.equal(preLAPlan.lines.find((l) => l.id === "EP:ep.validationMA")?.amountMinor, 24000);
  assert.ok(preLAPlan.routeNotes.some((n) => n.includes("LA") && n.includes("2025-04-01")));

  // computeDeadlines also excludes ineligible LA from selectedClassicStates and emits advisory notes.
  const preLADeadlines = computeDeadlines(
    {
      offices: ["EP"],
      filingDate: "2025-03-31",
      grantDate: "2028-03-31",
      epGrantPath: { classicValidation: { states: ["LA", "MA"] } },
      asOf: "2026-12-14",
    },
    data,
  );
  assert.deepEqual(preLADeadlines.epPostGrantFork?.selectedClassicStates, ["MA"]);
  assert.ok(preLADeadlines.epPostGrantFork?.notes.some((n) => n.includes("LA") && n.includes("2025-04-01")));
  assert.ok(preLADeadlines.routeNotes.some((n) => n.includes("LA") && n.includes("2025-04-01")));
});

test("ENG-13: WO.US supports all 6 bundled ISAs (US, EP, KR, AU, JP, SG) and flags unbundled ISAs", () => {
  const expectedForeign: [string, string, number][] = [
    ["EP", "WO.US:wo.us.searchEP", 223700],
    ["KR", "WO.US:wo.us.searchKR", 86700],
    ["AU", "WO.US:wo.us.searchAU", 155500],
    ["JP", "WO.US:wo.us.searchJP", 105900],
    ["SG", "WO.US:wo.us.searchSG", 181600],
  ];

  // ISA/US prices standard US search fee (with small/micro discounts).
  const usPlan = planFees(
    {
      offices: ["WO.US"],
      entityTier: "standard",
      filingRoute: "pctNationalPhase",
      pctISA: "US",
      sheets: 30,
      includedPhases: ["preGrant"],
      targetCurrency: "USD",
      asOf: "2026-12-14",
    },
    data,
  );
  assert.ok(usPlan.lines.some((l) => l.id === "WO.US:wo.us.searchUS"));
  assert.deepEqual(usPlan.unpricedItems, []);

  // Foreign bundled ISAs (EP, KR, AU, JP, SG) are uniform across entity tiers with zero unpriced items.
  for (const [isa, lineID, amount] of expectedForeign) {
    for (const tier of ["standard", "small", "micro"] as const) {
      const plan = planFees(
        {
          offices: ["WO.US"],
          entityTier: tier,
          filingRoute: "pctNationalPhase",
          pctISA: isa,
          sheets: 30,
          includedPhases: ["preGrant"],
          targetCurrency: "USD",
          asOf: "2026-12-14",
        },
        data,
      );
      assert.equal(plan.lines.find((l) => l.id === lineID)?.amountMinor, amount, `WO.US ISA/${isa} (${tier})`);
      assert.equal(plan.lines.some((l) => l.id === "WO.US:wo.us.searchUS"), false);
      assert.deepEqual(plan.unpricedItems, []);
    }
  }

  // Unbundled ISAs (IL, PH) never silently charge ISA/US and emit explicit unpriced item + route note.
  for (const isa of ["IL", "PH"]) {
    const plan = planFees(
      {
        offices: ["WO.US"],
        entityTier: "standard",
        filingRoute: "pctNationalPhase",
        pctISA: isa,
        sheets: 30,
        includedPhases: ["preGrant"],
        targetCurrency: "USD",
        asOf: "2026-12-14",
      },
      data,
    );
    assert.equal(plan.lines.some((l) => l.id === "WO.US:wo.us.searchUS"), false);
    assert.deepEqual(plan.unpricedItems, [`WO.US:wo.us.search${isa}`]);
    assert.ok(
      plan.routeNotes.some((n) => n.includes(`ISA/${isa}`) && n.includes("US, EP, KR, AU, JP, SG")),
      `WO.US ISA/${isa} must mention all 6 bundled ISAs`,
    );
  }
});
