// Unit tests covering MX/DE priority restoration, EPMembership, EPCountryRoutes,
// EPPathGuidance, SettledFilings, PlannerMilestoneDates, perUnit/lateGrant/grantYear/deferredTo renewals,
// searchRequested, and holiday calendar horizon notices.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  allowsUnitaryPatent,
  AttorneyFeeMath,
  buildCoverageReport,
  buildEPMembership,
  checkEPCountryRoutes,
  closedDirectPCTOffices,
  compareScenarios,
  computeDeadlines,
  computeEPRouteEstimates,
  DateSpecParseError,
  DateSpecResolver,
  epDisabledReason,
  epHeadlineLabel,
  epPlannedMode,
  epPlansUnitaryPatent,
  epRouteDetail,
  evaluateEPPathGuidance,
  fallbackAttorneyEstimate,
  FeeError,
  filingDateSources,
  formatMajorInput,
  formatPerWordInput,
  formatScenarioComparisonCSV,
  formatScenarioComparisonMarkdown,
  InvalidParamsError,
  loadEngineData,
  nonPCTOffices,
  noUnitaryPatentNote,
  parseAttorneyOverrides,
  parseMajorToMinor,
  parseOfficePreset,
  parsePerWordRateToMinorPer1000,
  parseTranslationRateOverrides,
  planFees,
  reconcileEPGrantPathMode,
  reconcileEPStatesWithOfficesList,
  resolveDateExpressions,
  resolvePriorityRestoration,
  runCLI,
  runCompareCLI,
  runCoverageCLI,
  unitaryPatentStatesForGrantDate,
  unusedEPStatesNote,
  wipoNationalChapterURL,
  wipoPCTTimeLimitsURL,
  WorldMapViewportMath,
  ZERO_DECIMAL_CURRENCIES,
  type WorldMapAtlas,
} from "../src/engine/index.ts";
import { renewalTimeline } from "../src/engine/renewals.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));

test("EPMembership reads tables/official-references.json with MD, 6 ext/val, 18 UP, and date cutoffs", () => {
  const m = buildEPMembership(data.officialReferences);
  assert.equal(m.contractingStates.size, 40);
  assert.ok(m.contractingStates.has("MD"));
  assert.equal(m.extensionAndValidationStates.size, 6);
  assert.equal(m.unitaryPatentStates.size, 18);

  assert.equal(allowsUnitaryPatent(undefined), true);
  assert.equal(allowsUnitaryPatent("2023-06-01"), true);
  assert.equal(allowsUnitaryPatent("2023-05-31"), false);

  assert.equal(unitaryPatentStatesForGrantDate(m, "2023-05-31").size, 0);
  const preRO = unitaryPatentStatesForGrantDate(m, "2024-08-31");
  assert.equal(preRO.size, 17);
  assert.equal(preRO.has("RO"), false);
  const postRO = unitaryPatentStatesForGrantDate(m, "2024-09-01");
  assert.equal(postRO.size, 18);
  assert.equal(postRO.has("RO"), true);
});

test("MX effective-date and DE route-aware priority restoration rules", () => {
  const mx = data.feeSources.sources.find((s) => s.office === "MX");
  const de = data.feeSources.sources.find((s) => s.office === "DE");
  assert.ok(mx && de);

  const mxBefore = resolvePriorityRestoration(mx, "direct", "2026-04-03");
  assert.equal(mxBefore.months, 12);
  assert.equal(mxBefore.standard, "none");
  assert.equal(mxBefore.nextEffectiveFrom, "2026-04-04");

  const mxOn = resolvePriorityRestoration(mx, "direct", "2026-04-04");
  assert.equal(mxOn.months, 14);
  assert.equal(mxOn.standard, "unintentional");

  const deDirect = resolvePriorityRestoration(de, "direct", "2026-05-01");
  assert.equal(deDirect.months, 14);
  assert.equal(deDirect.standard, "dueCare");
  assert.equal(deDirect.matchedRoute, "direct");

  const dePCT = resolvePriorityRestoration(de, "pctNationalPhase", "2026-05-01");
  assert.equal(dePCT.months, 12);
  assert.equal(dePCT.standard, "none");
  assert.equal(dePCT.matchedRoute, "pctNationalPhase");

  const repBefore = computeDeadlines(
    { offices: ["MX"], priorityDate: "2025-03-01", filingDate: "2026-04-03", asOf: "2026-05-01" },
    data,
  );
  assert.equal(repBefore.priorityRestorationAlerts[0]?.severity, "expired");
  assert.match(repBefore.priorityRestorationAlerts[0]?.message ?? "", /for filings before 2026-04-04/);

  const repOn = computeDeadlines(
    { offices: ["MX"], priorityDate: "2025-03-01", filingDate: "2026-04-04", asOf: "2026-05-01" },
    data,
  );
  assert.equal(repOn.priorityRestorationAlerts[0]?.severity, "restorationRequired");
});

test("perUnit renewals (JP/KR), DE searchRequested, CN grantYear, GB lateGrant, EP deferredTo pctEntry", () => {
  const jp = renewalTimeline(data.renewalSchedules["JP"], {
    entity: "standard",
    filingDate: "2024-01-01",
    grantDate: "2026-06-01",
    projectionDate: "2026-01-01",
    paid: [],
    variables: { claimCount: 10 },
  });
  const jpY4 = jp.lines.find((l) => l.stageID === "jp.renewal4");
  assert.ok(jpY4 && jpY4.units === 10 && jpY4.unitAmount !== undefined && jpY4.amount !== undefined);

  const jpNoClaims = renewalTimeline(data.renewalSchedules["JP"], {
    entity: "standard",
    filingDate: "2024-01-01",
    grantDate: "2026-06-01",
    projectionDate: "2026-01-01",
    paid: [],
  });
  assert.ok(jpNoClaims.needsInput && jpNoClaims.needsInput.length > 0);

  const cn = renewalTimeline(data.renewalSchedules["CN"], {
    entity: "standard",
    filingDate: "2024-05-01",
    grantDate: "2026-08-15",
    projectionDate: "2026-09-01",
    paid: [],
  });
  const cnGrantYear = cn.lines.find((l) => l.dueAtGrant === true);
  assert.ok(cnGrantYear);
  assert.equal(cnGrantYear.dueDate, "2026-08-15");
  assert.equal(cnGrantYear.graceEnds, "2026-08-15");
  assert.equal(cnGrantYear.status, "paid");

  const gbLate = renewalTimeline(data.renewalSchedules["GB"], {
    entity: "standard",
    filingDate: "2020-01-15",
    grantDate: "2026-02-10",
    projectionDate: "2026-01-01",
    paid: [],
  });
  assert.equal(gbLate.lines[0]?.dueDate, "2026-05-31");
  assert.equal(gbLate.lines[0]?.windowOpens, "2026-02-10");

  const deNoSearch = planFees({ offices: ["DE"], filingDate: "2026-03-01", asOf: "2026-03-01" }, data);
  assert.equal(deNoSearch.lines.some((l) => l.id === "DE:de.search"), false);
  const deWithSearch = planFees(
    { offices: ["DE"], filingDate: "2026-03-01", asOf: "2026-03-01", variablesOverride: { searchRequested: 1 } },
    data,
  );
  assert.equal(deWithSearch.lines.some((l) => l.id === "DE:de.search"), true);

  const epDeferred = planFees(
    {
      offices: ["EP"],
      filingRoute: "pctNationalPhase",
      priorityDate: "2024-01-10",
      pctFilingDate: "2024-01-10",
      asOf: "2026-01-01",
    },
    data,
  );
  const epY3 = epDeferred.lines.find((l) => l.id === "EP:ep.renewal3");
  assert.equal(epY3?.dueDate, "2026-08-10");
});

test("EP post-grant rules: pre-2023 grant suppresses UP & EP-UP warnings, RO pre-2024-09-01, HR missing fees, conflicts", () => {
  const pre2023 = computeDeadlines(
    {
      offices: ["EP", "EP-UP"],
      filingDate: "2020-01-10",
      grantDate: "2023-05-31",
      epGrantPath: { unitaryPatent: { additionalClassicStates: ["DE", "GB"] } },
      asOf: "2026-01-01",
    },
    data,
  );
  assert.equal(pre2023.epPostGrantFork?.unitaryRequestDeadline, undefined);
  assert.equal(pre2023.unverifiedScheduleWarnings.some((w) => w.startsWith("EP-UP ")), false);
  assert.ok(pre2023.routeNotes.some((n) => n.includes("before 2023-06-01")));

  const preRO = computeDeadlines(
    {
      offices: ["EP"],
      filingDate: "2021-01-10",
      grantDate: "2024-08-31",
      epGrantPath: { unitaryPatent: { additionalClassicStates: ["RO", "GB"] } },
      asOf: "2026-01-01",
    },
    data,
  );
  assert.ok(preRO.epPostGrantFork?.additionalClassicStates.includes("RO"));
  assert.ok(preRO.routeNotes.some((n) => n.includes("2024-09-01")));
  const classicVal = preRO.milestones.find((m) => m.id === "ep.classic.validation");
  assert.equal(classicVal?.forkGroup, "ep-up");

  const hrNote = computeDeadlines(
    {
      offices: ["EP"],
      filingDate: "2023-01-10",
      grantDate: "2026-01-10",
      epGrantPath: { classicValidation: { states: ["HR"] } },
      asOf: "2026-01-01",
    },
    data,
  );
  assert.ok(hrNote.routeNotes.some((n) => n.includes("no fees for HR")));

  const m = buildEPMembership(data.officialReferences);
  assert.throws(
    () =>
      checkEPCountryRoutes({
        offices: ["EP", "DE"],
        epStates: ["DE"],
        filingRoute: "direct",
        officeRoutes: {},
        surface: "cli",
        epMembership: m,
      }),
    (e: unknown) => e instanceof FeeError && e.kind === "routeConflict",
  );
  assert.throws(
    () =>
      computeDeadlines(
        {
          offices: ["EP"],
          epGrantPath: { classicValidation: { states: ["UK"] } },
          asOf: "2026-01-01",
        },
        data,
      ),
    (e: unknown) => e instanceof InvalidParamsError && e.message.includes("The code of the United Kingdom is GB."),
  );

  const undecidedUnused = runCLI(
    "deadlines",
    ["--offices", "EP,EP-UP", "--ep-path", "undecided", "--ep-states", "GB", "--as-of", "2026-01-01", "--json"],
    data,
  );
  assert.ok(undecidedUnused.payload.routeNotes.some((n) => n.includes("EP-UP is listed")));
  assert.ok(unusedEPStatesNote({ offices: ["EP"], epStates: ["GB"], surface: "app" })?.includes("Via EP"));
});

test("EPPathGuidance domain logic and live route estimates", () => {
  const gMixed = evaluateEPPathGuidance({
    selectedStates: ["DE", "FR", "GB"],
    grantDate: "2025-01-01",
    officialReferences: data.officialReferences,
  });
  assert.deepEqual(gMixed.upStates, ["DE", "FR"]);
  assert.deepEqual(gMixed.nonUPStates, ["GB"]);
  assert.equal(gMixed.recommendedMode, "up_plus_validation");
  assert.equal(epHeadlineLabel("up_plus_validation", gMixed, true), "EP: UP + Validation (+GB)");
  assert.equal(epPlansUnitaryPatent(gMixed, "up_plus_validation"), true);

  const gPre2023 = evaluateEPPathGuidance({
    selectedStates: ["DE", "FR"],
    grantDate: "2023-05-01",
    officialReferences: data.officialReferences,
  });
  assert.equal(gPre2023.noUnitaryPatentNote, noUnitaryPatentNote("2023-05-01"));
  assert.equal(epPlannedMode(gPre2023, "up"), "classic");
  assert.equal(reconcileEPGrantPathMode("up", gPre2023), "classic");
  assert.ok(epDisabledReason("up", gPre2023)?.includes("2023-06-01"));
  assert.ok(epRouteDetail("classic", gPre2023).includes("DE, FR"));

  const estimates = computeEPRouteEstimates(
    planFees,
    {
      offices: ["EP"],
      filingDate: "2023-01-01",
      grantDate: "2026-01-01",
      asOf: "2026-01-01",
      targetCurrency: "EUR",
      fxRates: {
        "GBP/EUR": { source: "manual", base: "GBP", quote: "EUR", rate: "1.17", rateDate: "2026-01-01", kind: "manual" },
      },
    },
    gMixed,
    data,
  );
  assert.equal(estimates.length, 3);
  assert.ok(estimates.every((e) => e.isAllowed && e.grandTotalMinor !== undefined));
});

test("Holiday calendar horizon notices and SettledFilings filingDateSources", () => {
  const rep = computeDeadlines(
    {
      offices: ["CN"],
      filingDate: "2026-01-01",
      grantDate: "2028-06-01",
      adjustForHolidays: true,
      asOf: "2026-01-01",
    },
    data,
  );
  assert.ok(rep.holidayNotices?.some((n) => n.startsWith("CN: closures after 2027-12-31")));

  const sources = filingDateSources({
    offices: ["US", "EP"],
    entityTier: "standard",
    entityOverrides: {},
    filingRoute: "pctNationalPhase",
    claimCountsByOffice: {},
    filingDate: "2026-01-01",
    epGrantPath: { undecided: {} },
    includedPhases: new Set(["preGrant", "postGrant"]),
    excludedLineIDs: new Set(),
    fxRates: {},
    asOf: "2026-01-01",
    feeSchedules: data.feeSchedules,
    renewalSchedules: data.renewalSchedules,
    variablesOverride: {},
    adjustForHolidays: false,
    officeFilingDates: { EP: "2026-06-01" },
    officePriorityDates: {},
    officeRoutes: { US: "direct" },
    feeRules: data.feeRules,
    includeAttorneyFees: false,
    includeTranslationFees: false,
    attorneyOverrides: {},
    translationRateOverrides: {},
    officialReferences: data.officialReferences,
  });
  assert.equal(sources["US"]?.filingDate, "2026-01-01");
  assert.equal(sources["EP"]?.filingDate, undefined);
  assert.ok(sources["EP"]?.unusedDateNotice?.includes("PCT route"));
});

test("presets.json & map-coverage.json single-source tables hydrate routes, URLs, and fallback defaults", () => {
  assert.equal(data.presets.officePresets.length, 7);
  assert.deepEqual(parseOfficePreset("europe", data.presets)?.offices, ["EP", "GB", "CH"]);
  assert.deepEqual(parseOfficePreset("North America", data.presets)?.offices, ["US", "CA"]);
  assert.deepEqual(closedDirectPCTOffices, ["FR", "NL", "BE", "IE", "GR"]);
  assert.deepEqual(nonPCTOffices, ["TW", "HK", "AR", "PK"]);
  assert.equal(wipoPCTTimeLimitsURL(data.presets), "https://www.wipo.int/pct/en/texts/time_limits.html");
  assert.equal(
    wipoNationalChapterURL("JP", data.presets),
    "https://pctlegal.wipo.int/eGuide/view-doc.xhtml?doc-code=JP&doc-lang=en",
  );
  assert.equal(wipoNationalChapterURL("TW", data.presets), undefined);
  assert.equal(wipoNationalChapterURL("WO.US", data.presets), undefined);

  const fb = fallbackAttorneyEstimate("XX", data.presets);
  assert.equal(fb.office, "XX");
  assert.equal(fb.currency, data.presets.attorneyFallback.currency);
  assert.equal(fb.firstFiling, data.presets.attorneyFallback.firstFiling);

  assert.deepEqual(data.mapCoverage.regionalFallbackOrder, ["EP", "EP-UP", "EA", "AP", "OA"]);
  assert.deepEqual(data.mapCoverage.worldBounds, [-1800, -600, 1800, 850]);
  assert.ok(data.mapCoverage.regionPresets.every((p) => p.bbox.every(Number.isInteger)));
});

test("DateSpec civil-day cascade, month-end clamping, cycle detection, and missing anchors", () => {
  const resolved = resolveDateExpressions(
    {
      priority: "2025-01-31",
      filing: "priority+1m",
      pctFiling: "priority+12m",
      grant: "filed+3y",
      disclosure: "priority-6m",
    },
    "2026-06-01",
  );
  assert.equal(resolved.priority, "2025-01-31");
  assert.equal(resolved.filing, "2025-02-28");
  assert.equal(resolved.pctFiling, "2026-01-31");
  assert.equal(resolved.grant, "2028-02-28");
  assert.equal(resolved.disclosure, "2024-07-31");

  const leapResolved = resolveDateExpressions({ filing: "2024-02-29", grant: "filed+1y" }, "2026-06-01");
  assert.equal(leapResolved.grant, "2025-02-28");

  const todayResolved = resolveDateExpressions({ filing: "today+6m" }, "2026-06-01");
  assert.equal(todayResolved.filing, "2026-12-01");

  assert.throws(
    () => resolveDateExpressions({ filing: "grant-1y", grant: "filed+1y" }, "2026-06-01"),
    (e: unknown) => e instanceof DateSpecParseError && e.kind === "cycleDetected",
  );
  assert.throws(
    () => resolveDateExpressions({ grant: "filed+3y" }, "2026-06-01"),
    (e: unknown) => e instanceof DateSpecParseError && e.kind === "missingAnchor",
  );

  // Non-throwing UI resolver breaks cycles safely using fixedDay
  const specs = DateSpecResolver.defaultSpecs("2026-06-01");
  specs.filing = { enabled: true, mode: "Linked", fixedDay: "2026-06-01", anchor: "grant", offsetValue: -3, offsetUnit: "yr" };
  specs.grant = { enabled: true, mode: "Linked", fixedDay: "2029-06-01", anchor: "filing", offsetValue: 3, offsetUnit: "yr" };
  const safe = DateSpecResolver.resolveAll(specs, "2026-06-01");
  assert.ok(safe.filing && safe.grant);
});

test("AttorneyFeeMath exact 9 zero-decimal currencies, minor-unit math, and CLI override parsing", () => {
  assert.equal(ZERO_DECIMAL_CURRENCIES.size, 9);
  for (const c of ["CLP", "COP", "HUF", "IDR", "ISK", "JPY", "KRW", "VND", "XAF"]) {
    assert.equal(AttorneyFeeMath.minorUnitsPerMajor(c), 1);
  }
  assert.equal(AttorneyFeeMath.minorUnitsPerMajor("USD"), 100);

  assert.equal(parseMajorToMinor("2,500.50", "USD"), 250050);
  assert.equal(parseMajorToMinor("2500", "JPY"), 2500);
  assert.equal(parseMajorToMinor("2500.5", "JPY"), undefined);
  assert.equal(parseMajorToMinor("-100", "USD"), undefined);
  assert.equal(formatMajorInput(250000, "USD"), "2500");
  assert.equal(formatMajorInput(250050, "USD"), "2500.50");
  assert.equal(formatMajorInput(2500, "JPY"), "2500");

  assert.equal(parsePerWordRateToMinorPer1000("0.28", "USD"), 28000);
  assert.equal(parsePerWordRateToMinorPer1000("32", "JPY"), 32000);
  assert.equal(formatPerWordInput(28000, "USD"), "0.28");
  assert.equal(formatPerWordInput(32000, "JPY"), "32");
  assert.equal(formatPerWordInput(0, "USD"), "0.00");
  assert.equal(formatPerWordInput(0, "JPY"), "0");

  const attOv = parseAttorneyOverrides(["US:filing=4500,exam=2500:USD", "JP:filing=300000:JPY"], "test");
  assert.deepEqual(attOv["US"], { currency: "USD", firstFiling: 450000, examination: 250000 });
  assert.deepEqual(attOv["JP"], { currency: "JPY", firstFiling: 300000 });
  const transOv = parseTranslationRateOverrides(["JP=0.28:USD", "KR=30:JPY"], "test");
  assert.deepEqual(transOv["JP"], { currency: "USD", ratePer1000Words: 28000 });
  assert.deepEqual(transOv["KR"], { currency: "JPY", ratePer1000Words: 30000 });
});

test("compareScenarios preserves pure UP non-overcount vs UP+validation, reconciles Europe preset, and exports CSV/MD", () => {
  const fxRates = {
    "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.38", rateDate: "2026-06-01", kind: "manual" },
    "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.50", rateDate: "2026-06-01", kind: "manual" },
    "GBP/CAD": { source: "manual", base: "GBP", quote: "CAD", rate: "1.75", rateDate: "2026-06-01", kind: "manual" },
    "CHF/CAD": { source: "manual", base: "CHF", quote: "CAD", rate: "1.55", rateDate: "2026-06-01", kind: "manual" },
  };
  const bundles = [
    { id: "core", name: "Core", offices: ["US", "CA", "EP"] },
    { id: "europe", name: "Europe", offices: ["EP", "GB", "CH"] },
  ];

  // Pure UP: additionalClassicStates = [] MUST NOT inject defaultEPStates (GB) into Core!
  const pureUP = compareScenarios({
    bundles,
    baseParams: {
      offices: ["US", "CA", "EP"],
      filingDate: "2026-01-15",
      grantDate: "2029-01-15",
      epGrantPath: { unitaryPatent: { additionalClassicStates: [] } },
      targetCurrency: "CAD",
      fxRates,
      asOf: "2026-06-01",
    },
    data,
    defaultEPStates: ["DE", "FR", "GB"],
  });

  // UP + Validation (with GB): Core includes GB classic validation, so Core total MUST be strictly higher than pure UP!
  const upPlusVal = compareScenarios({
    bundles,
    baseParams: {
      offices: ["US", "CA", "EP"],
      filingDate: "2026-01-15",
      grantDate: "2029-01-15",
      epGrantPath: { unitaryPatent: { additionalClassicStates: ["DE", "FR", "GB"] } },
      targetCurrency: "CAD",
      fxRates,
      asOf: "2026-06-01",
    },
    data,
    defaultEPStates: ["DE", "FR", "GB"],
  });

  assert.ok(pureUP[0].grandTotalMinor! < upPlusVal[0].grandTotalMinor!, "pure UP must not overcount GB validation");
  // Europe bundle has national GB & CH, so reconciling removes GB -> Europe pure UP == Europe UP+validation!
  assert.equal(pureUP[1].grandTotalMinor, upPlusVal[1].grandTotalMinor);
  assert.deepEqual(reconcileEPStatesWithOfficesList(["EP", "GB", "CH"], ["DE", "FR", "GB"]), ["DE", "FR"]);

  // CLI compare with --preset europe + --ep-path up never triggers routeConflict
  const cliCmp = runCompareCLI(
    [
      "--preset",
      "europe",
      "--filed",
      "2026-01-15",
      "--granted",
      "filed+3y",
      "--ep-path",
      "up",
      "--ep-states",
      "DE,FR,GB",
      "--fx-to",
      "CAD",
      "--fx-rate",
      "EUR=1.50,GBP=1.75,CHF=1.55",
      "--as-of",
      "2026-06-01",
      "--json",
    ],
    data,
  );
  assert.equal(cliCmp.payload.length, 1);
  assert.deepEqual(cliCmp.payload[0].offices, ["EP", "GB", "CH"]);

  const csvOut = formatScenarioComparisonCSV(pureUP, { targetCurrency: "CAD" });
  assert.match(csvOut, /^"Bundle","Offices","Office Count","Translations Required","Official Gov't","Combined Total"/);
  assert.match(csvOut, /"Core","US CA EP","3"/);

  const mdOut = formatScenarioComparisonMarkdown(pureUP, { targetCurrency: "CAD" });
  assert.match(mdOut, /# NPE Scenario Comparison \(CAD\)/);
  assert.match(mdOut, /\| Core \(`US, CA, EP`\) \| 3 \|/);
});

test("WorldMapCountryStateResolver & WorldMapViewportMath cover EP 40 states incl. MD, RO pre/post 2024-09-01, and lon10 bounds", () => {
  const rawAtlas = JSON.parse(readFileSync(join(dataDir, "world-map.json"), "utf8")) as {
    attribution: string;
    countries: WorldMapAtlas["countries"];
  };
  const atlas: WorldMapAtlas = {
    attribution: rawAtlas.attribution,
    countries: rawAtlas.countries,
    byISO2: Object.fromEntries(rawAtlas.countries.map((c) => [c.iso2.toUpperCase(), c])),
  };
  const epMembership = buildEPMembership(data.officialReferences);

  const preRO = buildCoverageReport({
    atlas,
    offices: ["EP-UP"],
    grantDate: "2024-08-31",
    epMembership,
    mapCoverage: data.mapCoverage,
  });
  assert.equal(preRO.coveredCount, 17);
  assert.equal(preRO.countries.some((c) => c.iso2 === "RO"), false);

  const postRO = buildCoverageReport({
    atlas,
    offices: ["EP-UP"],
    grantDate: "2024-09-01",
    epMembership,
    mapCoverage: data.mapCoverage,
  });
  assert.equal(postRO.coveredCount, 18);
  assert.equal(postRO.countries.some((c) => c.iso2 === "RO"), true);

  const epAll = runCoverageCLI(["--offices", "EP", "--json"], data, atlas).payload;
  assert.equal(epAll.countries.some((c) => c.iso2 === "MD"), true);
  assert.equal(epAll.coveredCount, 40);

  const wb = WorldMapViewportMath.worldBoundsMetrics(data.mapCoverage);
  assert.equal(wb.minLon10, -1800);
  assert.equal(wb.maxLat10, 850);
  const vp = WorldMapViewportMath.defaultWorldViewport(data.mapCoverage);
  const pt = WorldMapViewportMath.project(vp, { w: 720, h: 290 }, 0, 125, data.mapCoverage);
  assert.deepEqual(pt, [360, 145]);
  const back = WorldMapViewportMath.unproject(vp, { w: 720, h: 290 }, 360, 145, data.mapCoverage);
  assert.deepEqual(back, [0, 125]);
});
