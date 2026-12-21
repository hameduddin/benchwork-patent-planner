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
  buildEPMembership,
  compareScenarios,
  computeDeadlines,
  isExcessSizeSurcharge,
  loadEngineData,
  planFees,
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
  s.claims = "10";
  s.indep = "2";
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
