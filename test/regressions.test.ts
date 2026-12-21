// Regression tests covering security, validation, persistence, CSV/ICS, FX, UI, and fee/deadline edge cases.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyAnnotationMerge,
  buildEPMembership,
  computeDeadlines,
  decodePlanBundle,
  detectLegalCliffs,
  encodePlanBundle,
  InvalidParamsError,
  loadEngineData,
  parseMajorToMinor,
  parsePerWordRateToMinorPer1000,
  planFees,
  previewAnnotationMerge,
  resolveEntity,
  resolvePriorityRestoration,
  type PlanAnnotation,
} from "../src/engine/index.ts";
import { adjustDeadline } from "../src/engine/holidays.ts";
import { formatAnchorDisplay, renderAnnotationsBar, renderAnnotationsDialog, defaultAnnotationsDialogState } from "../src/ui/annotations.ts";
import { cellOut, planImport } from "../src/ui/csv.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import { isPlausibleDate } from "../src/ui/dates.ts";
import { allItems, renderDeadlines } from "../src/ui/deadlines.ts";
import { formatMissingInputLabel, formatUICitation, renderFees } from "../src/ui/fees.ts";
import { parseRate, parseToMinor } from "../src/ui/money.ts";
import { applyRuleEdits, countEdits, emptyRuleEdits, setAmount } from "../src/ui/rules.ts";
import { hasNonEmptyBrowserState } from "../src/ui/shareUrl.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import {
  applyPlanBundleToState,
  applyRelativeDateCascade,
  deadlineParams,
  defaultState,
  epPathGuidanceFor,
  migrateSavedState,
  planParams,
  reconcileEPStatesWithOffices,
  setFixedDateSpec,
  stateToPlanBundle,
  truncateUtf8Bytes,
  type State,
} from "../src/ui/state.ts";
import {
  buildBlurbOutputForState,
  buildCalendarICS,
  buildSummaryOutputForState,
  computeCostByYear,
  defaultSummaryDialogState,
  ICS_ESTIMATE_DISCLAIMER,
  renderSummaryDialog,
  sanitizeSummaryTextForUI,
} from "../src/ui/summary.ts";
import { expandDecimal, rawNumber } from "../worker/fx.js";
import { buildTimelineRenderParts, createWhatIfState } from "../src/ui/timelineCanvas.ts";
import type { DeadlinesReport, FeeSourceEntry, FXRate, PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = buildEPMembership(data.officialReferences);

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

const FX_USD_EUR: Record<string, FXRate> = {
  "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.38", rateDate: "2026-12-14", kind: "manual" },
  "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.52", rateDate: "2026-12-14", kind: "manual" },
};

function makeCtx(s: State, asOf = "2026-12-14", rates: Record<string, FXRate> = FX_USD_EUR): Ctx {
  const plan = planFees(planParams(s, asOf, rates, epMembership) as never, data) as unknown as PlanReport;
  const dl = computeDeadlines(deadlineParams(s, asOf, rates, epMembership) as never, data) as unknown as DeadlinesReport;
  return {
    s,
    cat,
    asOf,
    plan,
    dl,
    fx: { fetched: {}, errors: {}, loading: false },
    rates,
    epGuidance: epPathGuidanceFor(s, epMembership),
    shareSafeExport: true,
  };
}

test("decodePlanBundle rejects XSS/non-integer inputs fail-closed, sidebar escapes claims, and strict CSP is active", () => {
  const base = stateToPlanBundle(defaultState(), "2026-12-14", [], false);

  // Hostile HTML string in claimCount MUST be rejected
  const xssBundle = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
  xssBundle.inputs.claimCount = '20"><img src=x onerror=alert(1)>';
  assert.throws(() => decodePlanBundle(JSON.stringify(xssBundle)), InvalidParamsError);

  // Hostile office code rejected
  const badOffice = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
  badOffice.inputs.offices = ["US", "<script>alert(1)</script>"];
  assert.throws(() => decodePlanBundle(JSON.stringify(badOffice)), InvalidParamsError);

  // Implausible date year rejected
  const badYear = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
  badYear.inputs.grantDate = "0002-12-14";
  assert.throws(() => decodePlanBundle(JSON.stringify(badYear)), InvalidParamsError);

  // Defense-in-depth: even if claims is forcibly polluted in memory, renderSidebar escapes/clamps it
  const s = defaultState();
  (s as unknown as Record<string, unknown>).claims = '20"><svg onload=alert(1)>';
  const sideHtml = renderSidebar(makeCtx(s));
  assert.equal(sideHtml.includes("<svg"), false);
  assert.equal(sideHtml.includes("onload="), false);

  // Strict CSP in index.html & worker/index.js (no unsafe-inline in script-src)
  const indexHtml = readFileSync(join(here, "../index.html"), "utf8");
  assert.match(indexHtml, /http-equiv="Content-Security-Policy"/);
  assert.match(indexHtml, /script-src 'self'/);
  assert.equal(/script-src[^;]*unsafe-inline/i.test(indexHtml), false);

  const workerSrc = readFileSync(join(here, "../worker/index.js"), "utf8");
  assert.match(workerSrc, /Content-Security-Policy/);
  assert.match(workerSrc, /script-src 'self'/);
});

test("plausible date validation, linked Grant cascade on filing edit, and idempotent priority+12m", () => {
  assert.equal(isPlausibleDate("0002-12-14"), false);
  assert.equal(isPlausibleDate("2200-01-01"), false);
  assert.equal(isPlausibleDate("2031-12-14"), true);

  // defaultState links Grant to filing + 3yr; changing Direct Filing recalculates Grant immediately
  const s = defaultState();
  s.directFiling = { on: true, value: "2026-12-14" };
  s.grant = { on: true, value: "2029-12-14" };
  s.dateSpecs = undefined;
  setFixedDateSpec(s, "filing", true, "2026-04-14");
  s.directFiling.value = "2026-04-14";
  setFixedDateSpec(s, "filing", true, "2026-04-14");
  assert.equal(s.grant.value, "2029-04-14", "Linked grant must cascade to filing + 3yr");

  // Medium: repeated Apply of priority+12m does NOT compound onto itself
  const c = defaultState();
  c.directFiling = { on: true, value: "2026-06-01" };
  c.syncPriority = true;
  const r1 = applyRelativeDateCascade(c, { filing: "priority+12m" }, "2026-06-01");
  assert.equal(r1.error, undefined);
  assert.equal(c.priority.value, "2026-06-01");
  assert.equal(c.directFiling.value, "2027-06-01");
  const r2 = applyRelativeDateCascade(c, { filing: "priority+12m" }, "2026-06-01");
  assert.equal(r2.error, undefined);
  assert.equal(c.directFiling.value, "2027-06-01", "Repeated Apply must stay idempotent at 2027-06-01");
});

test("decimal commas parsed cleanly (never as thousands), >9 decimals rejected, semicolon CSV works", () => {
  assert.equal(parseRate("1,52"), "1.52");
  assert.equal(parseRate("1,385"), "1.385");
  assert.equal(parseRate("0,28"), "0.28");
  assert.equal(parseRate("1.1234567890"), null, "Rates with >9 decimals must be rejected");
  assert.equal(parseToMinor("1,52", 100), 152);
  assert.equal(parseToMinor("2.500,50", 100), 250050);
  assert.equal(parseToMinor("2,500.50", 100), 250050);
  assert.equal(parseMajorToMinor("1,52", "EUR"), 152);
  assert.equal(parseMajorToMinor("2.500,50", "EUR"), 250050);
  assert.equal(parsePerWordRateToMinorPer1000("0,28", "EUR"), 28000);

  // Semicolon CSV with European decimal comma
  const s = defaultState();
  const plan = planImport("currency;rate;to\nEUR;1,52;CAD\n", {
    data,
    state: s,
    asOf: "2026-12-14",
    attorneyStage: "firstFiling",
    attorneyDefaults: {},
  });
  assert.equal(plan.skipped.length, 0);
  assert.equal(plan.changes.length, 1);
  plan.apply(s);
  assert.equal(s.manualRates.EUR, "1.52");
});

test("PlanBundle round-trips customRules, manualRates, empty offices/0 years/muted, and hasNonEmptyBrowserState checks all edits", () => {
  const s = defaultState();
  s.manualRates = { EUR: "1.52", USD: "1.38" };
  setAmount(s.rules.fees, "US", "us.filing.utility", "large", 40000, 35000);
  s.muted = ["CA"];
  s.paidLines = ["US:us.filing.utility"];

  const bundle = stateToPlanBundle(s, "2026-12-14", [], false);
  const encoded = encodePlanBundle(bundle, false);
  const decoded = decodePlanBundle(encoded);
  const restored = applyPlanBundleToState(decoded, defaultState());
  assert.deepEqual(restored.manualRates, { EUR: "1.52", USD: "1.38" });
  assert.equal(restored.rules.fees.US?.["us.filing.utility"]?.large, 40000);
  assert.deepEqual(restored.muted, ["CA"]);
  assert.ok(restored.offices.includes("CA"));
  assert.deepEqual(restored.paidLines, ["US:us.filing.utility"]);

  // Loading a clean bundle WITHOUT customRules resets custom rules so old browser edits never leak onto the newly loaded plan
  const plainBundle = stateToPlanBundle(defaultState(), "2026-12-14", [], false);
  const resetOnClean = applyPlanBundleToState(plainBundle, restored);
  assert.equal(resetOnClean.rules.fees.US?.["us.filing.utility"]?.large, undefined);

  // Empty offices and 0 years round-trip accurately
  const emptyPlan = defaultState();
  emptyPlan.offices = [];
  emptyPlan.years = [];
  const emptyRestored = applyPlanBundleToState(
    decodePlanBundle(encodePlanBundle(stateToPlanBundle(emptyPlan, "2026-12-14", [], false), false)),
    defaultState(),
  );
  assert.deepEqual(emptyRestored.offices, []);
  assert.deepEqual(emptyRestored.years, []);

  // hasNonEmptyBrowserState catches dates, rules, manualRates, years, stages, pages, sheets
  const fresh = defaultState();
  assert.equal(hasNonEmptyBrowserState(fresh), false);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, pages: "120" }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, sheets: "150" }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, manualRates: { EUR: "1.52" } }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, years: [1, 2, 3] }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, stages: ["firstFiling"] }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, grant: { on: true, value: "2030-01-01" } }), true);
  const withRule = defaultState();
  setAmount(withRule.rules.fees, "US", "us.filing.utility", "large", 40000, 35000);
  assert.equal(hasNonEmptyBrowserState(withRule), true);
});

test("date anomalies, clear disclosure callout, forward grace bars, 20yr expiry, and past/upcoming split", () => {
  const s = defaultState();
  s.mode = "deadlines";
  s.dlView = "list";
  s.directFiling = { on: true, value: "2026-12-14" };
  s.syncPriority = false;
  s.priority = { on: true, value: "2027-03-01" }; // Impossible: priority > filing!
  s.disclosure = { on: true, value: "2026-07-14", kind: "existing" };
  const ctx = makeCtx(s, "2026-12-14");

  const html = renderDeadlines(ctx);
  // date-order anomaly banner visible in normal Deadlines view
  assert.match(html, /data-testid="date-anomaly-banner"/);
  assert.match(html, /precedes priority date/i);

  // top disclosure callout separates US/CA actionable dates from EP strict novelty
  assert.match(html, /data-testid="disclosure-answer-callout"/);
  assert.match(html, /file by Jul 14, 2027/i);
  assert.match(html, /EP · strict novelty \(no general grace\)/);
  assert.equal(/EP · file by/.test(html), false, "EP must NOT appear as a usable grace deadline chip");

  // Forward disclosure grace items exist natively in allItems with full windowStart -> date
  const items = allItems(ctx);
  const usGrace = items.find((i) => i.office === "US" && i.category === "gracePeriod" && i.date === "2027-07-14");
  assert.ok(usGrace);
  assert.equal(usGrace.windowStart, "2026-07-14");
  assert.equal(usGrace.date, "2027-07-14");

  // Native 20-year termExpiry milestones emitted by engine & Next upcoming deadline card rendered
  assert.ok(items.some((i) => i.category === "termExpiry" && i.date === "2046-12-14"));
  assert.match(html, /data-testid="next-deadline-card"/);
  assert.match(html, /Upcoming Deadlines/);
  // Past deadlines section appears when an actual deadline (not a backward grace lookback) is past due
  const pastS = defaultState();
  pastS.mode = "deadlines";
  pastS.dlView = "list";
  pastS.directFiling = { on: true, value: "2024-01-15" };
  const pastHtml = renderDeadlines(makeCtx(pastS, "2026-12-14"));
  assert.match(pastHtml, /data-testid="past-deadlines-section"/);
});

test("EP state restoration, CSV undo bundled values, tombstone non-resurrection, marker span drag, and clean UI labels", () => {
  // Removing European national country restores it to epStates
  const s = defaultState();
  s.offices = ["US", "CA", "EP", "DE"];
  reconcileEPStatesWithOffices(s);
  assert.equal(s.epStates.includes("DE"), false);
  s.offices = ["US", "CA", "EP"];
  reconcileEPStatesWithOffices(s);
  assert.equal(s.epStates.includes("DE"), true, "Removing DE chip must restore DE to epStates");

  // Importing bundled value in CSV undoes an edited fee rule
  const edited = defaultState();
  const bundledAmt = data.feeSchedules.US.items[0].rows[0].amounts.large;
  const itemId = data.feeSchedules.US.items[0].id;
  setAmount(edited.rules.fees, "US", itemId, "large", bundledAmt + 5000, bundledAmt);
  const csvText = `office,item_id,entity,amount,currency\nUS,${itemId},large,${bundledAmt / 100},USD\n`;
  const imp = planImport(csvText, {
    data,
    state: edited,
    asOf: "2026-12-14",
    attorneyStage: "firstFiling",
    attorneyDefaults: {},
  });
  assert.equal(imp.changes.length, 1, "Importing bundled value over edited rule must detect 1 change");
  imp.apply(edited);
  assert.equal(edited.rules.fees.US, undefined, "Applying bundled CSV must clear the rule edit");

  // Deleted shared note stays deleted when re-importing older bundle (tombstone check)
  const incomingNote: PlanAnnotation = {
    id: "ann_del_1",
    anchor: "fee:US",
    visibility: "shared",
    status: "open",
    body: "Old note",
    createdAt: "2026-06-01T10:00:00Z",
    updatedAt: "2026-06-01T10:00:00Z",
    baseRevision: 0,
    revision: 1,
    replies: [],
  };
  const localDeletions = [{ id: "ann_del_1", baseRevision: 1, deletedAt: "2026-06-02T10:00:00Z" }];
  const prev = previewAnnotationMerge([], [incomingNote], [], localDeletions);
  assert.equal(prev.added.length, 0, "Locally deleted note must NOT resurrect as added");
  const merged = applyAnnotationMerge([], [incomingNote], [], { localDeletions });
  assert.equal(merged.length, 0);

  // Dragging custom marker preserves span duration in timeline preview
  const ms = defaultState();
  ms.notes = [{ id: "note:span1", title: "Launch Window", start: "2027-01-01", end: "2027-01-31", color: "#6366f1", note: "" }];
  const mctx = makeCtx(ms, "2026-12-14");
  const wi = createWhatIfState(ms, "2026-12-14");
  wi.markerDrafts["note:span1"] = "2027-02-01";
  const parts = buildTimelineRenderParts(mctx, allItems(mctx), wi);
  const placedMarker = parts.layout.tracks
    .flatMap((t) => t.items)
    .find((it) => it.id === "note:span1");
  assert.ok(placedMarker);
  assert.equal(placedMarker.milestone.date, "2027-02-01");
  assert.equal(placedMarker.milestone.windowEndDate, "2027-03-03", "30-day marker span must shift endDate by +31 days");

  // Office-specific dates respected by detectLegalCliffs
  const cliffs = detectLegalCliffs({
    baselineDates: { filing: "2026-01-01", disclosure: "2025-06-01" },
    candidateDates: { filing: "2026-08-01", disclosure: "2025-06-01" },
    offices: ["US"],
    officeFilingDates: { US: "2026-02-01" }, // US has its own fixed filing date inside grace period
    data,
  });
  assert.equal(
    cliffs.some((c) => c.office === "US" && c.kind === "noveltyGraceCutoff"),
    false,
    "Office with fixed own filing date inside grace period must not fire false cliff",
  );

  // Zero internal text leaks in UI formatters & .ics disclaimer
  assert.equal(formatMissingInputLabel("US:us.applicationSize:sheetCount"), "US: Sheet count");
  assert.equal(formatUICitation("Estimate (attorney-fees.toml)"), "Estimate (bundled estimate)");
  assert.equal(formatAnchorDisplay("general:plan"), "General plan");
  assert.equal(sanitizeSummaryTextForUI("No scenarios evaluated. Supply --bundle specs or default presets to compare.").includes("--bundle"), false);
  const ics = buildCalendarICS(mctx.dl as never, "2026-12-14", { includePastDue: false });
  assert.ok(ics.includes("X-WR-CALDESC:"), "ICS export must include calendar disclaimer");
  assert.ok(ICS_ESTIMATE_DISCLAIMER.includes("Estimate only"));
});

test("scope callout, partial FX total, Cost by Year, and Custom fee rules badge", () => {
  const s = defaultState();
  s.offices = ["US", "CA", "EP"];
  setAmount(s.rules.fees, "US", "us.filing.utility", "large", 40000, 35000);
  // Provide USD/CAD only (omit EUR/CAD) to test partial total banner
  const partialRates: Record<string, FXRate> = {
    "USD/CAD": FX_USD_EUR["USD/CAD"],
  };
  const ctx = makeCtx(s, "2026-12-14", partialRates);
  ctx.custom = ["US"];

  const html = renderFees(ctx);
  assert.match(html, /data-testid="scope-callout"/);
  assert.match(html, /Official fees only/);
  assert.match(html, /\+ Add Attorney Estimates/);
  assert.match(html, /Compare EP UP vs\. Classic/);
  assert.match(html, /data-testid="partial-total"/);
  assert.match(html, /CAD [0-9,]+\.\d{2} \+ EUR [0-9,]+\.\d{2}/);
  assert.match(html, /data-testid="custom-rules-badge"/);
  assert.match(html, /Custom fee rules/);
  ctx.s.open.feeLens = "years";
  assert.match(renderFees(ctx), /data-testid="cost-by-year"/);
  ctx.s.open.feeLens = "offices";

  // Wording table: "Official fees" (never "Official Gov't") in subtotal strip when attorney fees are enabled
  const attS = defaultState();
  attS.attorney = true;
  const attHtml = renderFees(makeCtx(attS));
  assert.ok(attHtml.includes("Official fees"), "Subtotal strip must say 'Official fees'");
  assert.equal(attHtml.includes("Official Gov't"), false, "UI must not render 'Official Gov't'");

  // Cost by Year in Summary output too
  const sumDlg = defaultSummaryDialogState();
  const sumOut = buildSummaryOutputForState(sumDlg, { plan: ctx.plan as never, deadlines: ctx.dl as never });
  assert.match(sumOut.markdown, /## Cost by Year/);
  const rows = computeCostByYear(ctx.plan!);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(Number.isInteger(r.itemCount));
    if (r.convertedMinor !== undefined) assert.ok(Number.isInteger(r.convertedMinor));
  }

  // Notes bar defaults collapsed (results first) and does not leak raw general:plan in visible dialog text
  const barHtml = renderAnnotationsBar(defaultState(), true);
  assert.match(barHtml, /<details class="pf-notes-bar"/);
  assert.equal(/<details[^>]*open/.test(barHtml), false, "Notes bar must default collapsed");
  const dlgHtml = renderAnnotationsDialog(defaultState(), defaultAnnotationsDialogState());
  assert.equal(dlgHtml.includes("<code>general:plan</code>"), false);
});

test("grant offsetValue XSS escaped, private immunity on merge, Share-Safe privacy, and CR CSV guard", () => {
  // Polluted dateSpecs.grant.offsetValue is escaped in sidebar AND rejected by decodePlanBundle
  const s = defaultState();
  s.dateSpecs = {
    grant: {
      enabled: true,
      mode: "Linked",
      fixedDay: "2029-12-14",
      anchor: "filing",
      offsetValue: '<img src=x onerror=alert(1)>' as unknown as number,
      offsetUnit: "yr",
    },
  };
  const sidebarHtml = renderSidebar(makeCtx(s));
  assert.equal(sidebarHtml.includes("<img src=x"), false, "dateSpecs.grant.offsetValue must be HTML-escaped");
  assert.ok(sidebarHtml.includes("&lt;img src=x"), "escaped offsetValue must render as literal text");

  const valid = stateToPlanBundle(defaultState(), "2026-12-14", [], false);
  const poisonedOffset = JSON.parse(encodePlanBundle(valid));
  poisonedOffset.dateSpecs.grant.offsetValue = '<script>alert(1)</script>';
  assert.throws(() => decodePlanBundle(JSON.stringify(poisonedOffset)), InvalidParamsError);

  // AnnotationMerger keeps `.private` if EITHER side is `.private` (fast-forward, takeIncoming, keepBoth)
  const localShared: PlanAnnotation = {
    id: "ann_priv_check",
    anchor: "fee:US",
    body: "Shared text",
    visibility: "shared",
    status: "open",
    revision: 2,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    replies: [],
  };
  const incomingPrivateFF: PlanAnnotation = {
    ...localShared,
    body: "Updated private note",
    visibility: "private",
    baseRevision: 2,
    revision: 3,
    updatedAt: "2026-12-03T00:00:00Z",
  };
  const mergedFF = applyAnnotationMerge([localShared], [incomingPrivateFF], []);
  assert.equal(mergedFF[0].visibility, "private", "Fast-forward merge with incoming private must stay private");
  const previewFF = previewAnnotationMerge([localShared], [incomingPrivateFF], []);
  assert.equal(previewFF.updated[0]?.visibility, "private", "Preview fast-forward merge with incoming private must stay private");

  const incomingPrivateConflict: PlanAnnotation = {
    ...localShared,
    body: "Conflicting private backup",
    visibility: "private",
    baseRevision: 1,
    revision: 3,
    updatedAt: "2026-12-04T00:00:00Z",
  };
  const mergedTake = applyAnnotationMerge([localShared], [incomingPrivateConflict], [], {
    resolutions: { ann_priv_check: "takeIncoming" },
  });
  assert.equal(mergedTake[0].visibility, "private", "takeIncoming with incoming private must stay private");

  const mergedBoth = applyAnnotationMerge([localShared], [incomingPrivateConflict], [], {
    resolutions: { ann_priv_check: "keepBoth" },
  });
  assert.equal(mergedBoth.length, 2);
  assert.equal(mergedBoth[1].visibility, "private", "keepBoth copy of incoming private must stay private");

  // Privacy: Share-Safe never prints "omitted N private item(s)" and strips marker notes
  const ps = defaultState();
  ps.notes = [{ id: "m1", title: "Review", start: "2027-01-10", color: "#6366f1", note: "Confidential internal note" }];
  const shareSafeBundle = stateToPlanBundle(ps, "2026-12-14", [], false);
  assert.equal(shareSafeBundle.customMarkers[0].note, "", "Share-Safe bundle must strip marker note text");
  const fullBundle = stateToPlanBundle(ps, "2026-12-14", [], true);
  assert.equal(fullBundle.customMarkers[0].note, "Confidential internal note");

  const sumCtx = makeCtx(defaultState());
  const openItems = [
    { id: "p1", anchor: "fee:US", body: "Secret", visibility: "private" as const, status: "open" as const },
  ];
  const dlg = defaultSummaryDialogState();
  const sumOut = buildSummaryOutputForState(dlg, { plan: sumCtx.plan as never, deadlines: sumCtx.dl as never, openItems });
  assert.equal(sumOut.plainText.includes("omitted 1 private"), false, "Share-Safe summary must not leak private count");
  const blurbOut = buildBlurbOutputForState(dlg, { plan: sumCtx.plan as never, deadlines: sumCtx.dl as never, openItems });
  assert.equal(blurbOut.plainText.includes("omitted 1 private"), false, "Share-Safe blurb must not leak private count");
  const sumDlgHtml = renderSummaryDialog(dlg, { plan: sumCtx.plan as never, deadlines: sumCtx.dl as never, openItems }, "2026-12-14");
  assert.equal(sumDlgHtml.includes("omitted 1 private"), false, "Summary dialog must not display private omission count");

  // CSV formula guard against \r and multiline formula injection
  assert.equal(cellOut("\r=CMD|' /C calc'!A0").startsWith("\"'"), true);
  assert.ok(cellOut("hello\r=1+1").includes("\n'=1+1"), "Embedded CR formula must be neutralized and quoted");
  assert.equal(cellOut("hello\rworld").startsWith('"'), true, "CR inside cell must trigger CSV quoting");
});

test("EP pure-UP round-trip, RO/IB empty ISA, storage sanitization, resilient loading, FX scientific notation, and .ics export", async () => {
  // Unitary Patent only ("up") must round-trip as "up", NOT "up_plus_validation" with UK added
  const upState = defaultState();
  upState.offices = ["US", "CA", "EP"];
  upState.epMode = "up";
  upState.epStates = ["DE", "FR", "GB"];
  const upBundle = stateToPlanBundle(upState, "2026-12-14", [], false);
  assert.deepEqual(upBundle.inputs.epAdditionalClassicStates, []);
  const restoredUP = applyPlanBundleToState(upBundle, defaultState());
  assert.equal(restoredUP.epMode, "up", "UP-only plan must stay 'up' on decode");

  // RO/IB plan must preserve empty ISA instead of reverting to CA
  const ibState = defaultState();
  ibState.base = "pct";
  ibState.ro = "WO.IB";
  ibState.isa = "";
  const ibBundle = stateToPlanBundle(ibState, "2026-12-14", [], false);
  const restoredIB = applyPlanBundleToState(ibBundle, defaultState());
  assert.equal(restoredIB.ro, "WO.IB");
  assert.equal(restoredIB.isa, "", "RO/IB plan must not default ISA back to CA");

  // migrateSavedState sanitizes single bad field without dropping valid notes
  const base = defaultState();
  const migrated = migrateSavedState(
    {
      v: base.v,
      offices: "NOT_AN_ARRAY",
      claims: "bad",
      directFiling: null,
      annotations: [
        {
          id: "ann_keep",
          anchor: "fee:US",
          body: "Preserved note",
          visibility: "private",
          status: "open",
          revision: 1,
          createdAt: "2026-12-14T00:00:00Z",
          updatedAt: "2026-12-14T00:00:00Z",
          replies: [],
        },
      ],
    },
    base,
  );
  assert.deepEqual(migrated.offices, base.offices);
  assert.equal(migrated.claims, base.claims);
  assert.equal(migrated.annotations?.length, 1);
  assert.equal(migrated.annotations?.[0].body, "Preserved note");

  // loadEngineData tolerates a single failed unselected office file
  const partialData = await loadEngineData(async (p) => {
    if (p === "fees/QA.json") throw new Error("Simulated 500 on QA");
    return JSON.parse(readFileSync(join(dataDir, p), "utf8"));
  });
  assert.equal(partialData.feeSchedules.QA, undefined);
  assert.ok(partialData.feeSchedules.US, "Other offices must still load cleanly");

  // worker/fx.js pure-string scientific notation expansion (zero floats)
  assert.equal(expandDecimal("1e-5"), "0.00001");
  assert.equal(expandDecimal("1.25E-5"), "0.0000125");
  assert.equal(expandDecimal("1.2e3"), "1200");
  assert.equal(expandDecimal("0.05e-2"), "0.0005");
  assert.equal(rawNumber('{"rates":{"VND":1e-5,"EUR":1.52}}', "rates", "VND"), "0.00001");
  assert.equal(rawNumber('{"rates":{"VND":1e-5,"EUR":1.52}}', "rates", "EUR"), "1.52");

  // Importing attorney CSV for EP-validated country (GB) must NOT break Project Deadlines
  const epState = defaultState();
  epState.offices = ["US", "CA", "EP"];
  epState.epMode = "classic";
  epState.epStates = ["GB", "DE"];
  const attPlan = planImport("office,currency,filing\nGB,GBP,1500", {
    data,
    state: epState,
    asOf: "2026-12-14",
    attorneyStage: "firstFiling",
    attorneyDefaults: makeCatalog().attorneyDefaults as never,
  });
  attPlan.apply(epState);
  assert.equal(epState.offices.includes("GB"), false, "EP-validated GB must not be added as conflicting national filing");
  assert.equal(epState.attorneyOverrides.GB?.firstFiling, 150000);
  const dlRep = computeDeadlines(deadlineParams(epState, "2026-12-14", FX_USD_EUR, epMembership) as never, data);
  assert.ok(dlRep.milestones.length > 0, "Project Deadlines must compute cleanly after EP-country attorney CSV import");

  // Calendar .ics: 90/60/30/7 alarms and ESTIMATE grant-dependent titles
  const ics = buildCalendarICS(dlRep, "2026-12-14", {
    includePastDue: false,
    alarmDays: [90, 60, 30, 7],
    grantDate: "2029-12-14",
  });
  const unfoldedIcs = ics.replace(/\r\n /g, "");
  assert.ok(unfoldedIcs.includes("TRIGGER:-P90D"), "ICS must include 90-day reminder");
  assert.ok(unfoldedIcs.includes("TRIGGER:-P60D"), "ICS must include 60-day reminder");
  assert.ok(unfoldedIcs.includes("ESTIMATE:"), "ICS grant-dependent titles must include ESTIMATE prefix");
  assert.ok(unfoldedIcs.includes("if granted 14 Dec 2029"), "ICS grant-dependent titles must name assumed grant date");
});

test("UTF-8 truncation, Share-Safe round-trip, catalog validation, bounds checks, and legacy storage sanitization", () => {
  // CJK marker title >= 86 chars truncates cleanly to <= 256 UTF-8 bytes and exports cleanly
  const cjk = "特許".repeat(50); // 100 chars = 300 UTF-8 bytes
  const truncated = truncateUtf8Bytes(cjk, 256);
  assert.ok(Buffer.byteLength(truncated, "utf8") <= 256);
  assert.ok(truncated.length >= 85);

  const s = defaultState();
  s.notes = [{ id: "note:cjk", title: cjk, start: "2027-03-01", color: "#6366f1", note: "Private marker note" }];
  s.manualRates = { EUR: "1,52" };
  s.attorneyOverrides = { US: { currency: "USD", firstFiling: 350000 } };
  s.translationOverrides = { EP: { currency: "EUR", ratePer1000Words: 25000 } };
  // Share-Safe strips attorney/translation overrides and marker notes while normalizing legacy comma rate & CJK title
  const shareSafeBundle = stateToPlanBundle(s, "2026-12-14", [], false);
  const decodedSafe = decodePlanBundle(encodePlanBundle(shareSafeBundle, false));
  assert.deepEqual(decodedSafe.inputs.attorneyOverrides, {});
  assert.deepEqual(decodedSafe.inputs.translationRateOverrides, {});
  assert.equal(decodedSafe.customMarkers[0].note, "");
  assert.ok(Buffer.byteLength(decodedSafe.customMarkers[0].title, "utf8") <= 256);
  assert.equal(decodedSafe.manualRates?.EUR, "1.52");
  assert.equal(sanitizeSummaryTextForUI("Open items: 2 (1 private omitted)."), "Open items: 2.");

  // Undecided EP target states, muted office list position, and inactive date value round-trip cleanly
  const ms = defaultState();
  ms.offices = ["US", "EP", "CA"];
  ms.muted = ["EP"];
  ms.epMode = "undecided";
  ms.epStates = ["DE", "IT", "ES"];
  ms.grant = { on: false, value: "2031-03-01" };
  const msRestored = applyPlanBundleToState(decodePlanBundle(encodePlanBundle(stateToPlanBundle(ms, "2026-12-14", [], false), false)));
  assert.deepEqual(msRestored.offices, ["US", "EP", "CA"]);
  assert.deepEqual(msRestored.muted, ["EP"]);
  assert.deepEqual(msRestored.epStates, ["DE", "IT", "ES"]);
  assert.equal(msRestored.grant.on, false);
  assert.equal(msRestored.grant.value, "2031-03-01");

  // Fail-closed catalog validation in decodePlanBundle
  const validJson = encodePlanBundle(stateToPlanBundle(defaultState(), "2026-12-14", [], false), false);
  const mutateAndDecode = (fn: (obj: Record<string, unknown>) => void) => {
    const obj = JSON.parse(validJson) as Record<string, unknown>;
    fn(obj);
    return decodePlanBundle(JSON.stringify(obj));
  };
  assert.throws(() => mutateAndDecode((o) => ((o.inputs as Record<string, unknown>).targetCurrency = "ZZZ")));
  assert.throws(() => mutateAndDecode((o) => ((o.inputs as Record<string, unknown>).offices = ["WO.ZZ", "US"])));
  assert.throws(() => mutateAndDecode((o) => ((o.inputs as Record<string, unknown>).entityOverrides = { US: "bogusTier" })));
  assert.throws(() =>
    mutateAndDecode((o) => ((o.inputs as Record<string, unknown>).attorneyOverrides = { US: { currency: "ZZZ", firstFiling: 100 } })),
  );
  assert.throws(() =>
    mutateAndDecode((o) => {
      const inp = o.inputs as Record<string, unknown>;
      inp.epGrantPathKind = "classicValidation";
      inp.epClassicStates = ["US"];
    }),
  );

  // Sane bounds on fees & FX rates
  assert.equal(parseToMinor("9999999999999", 100), null);
  assert.equal(parseRate("999999999"), null);
  assert.equal(parseRate("0.0000001"), null);
  assert.equal(parseRate("1.52"), "1.52");
  assert.throws(() => mutateAndDecode((o) => (o.manualRates = { EUR: "999999999" })));
  assert.throws(() =>
    mutateAndDecode((o) => (o.customRules = { fees: { US: { "us.filing.utility": { large: Number.MAX_SAFE_INTEGER } } }, renewals: {}, grace: {}, deadlines: {} })),
  );

  // Legacy localStorage sanitization + null safety on notes.0.id and rules.*
  const reasons: string[] = [];
  const legacyMigrated = migrateSavedState(
    {
      v: 1,
      target: "ZZZ",
      ro: "WO.ZZ",
      pages: "9999999",
      words: "999999999",
      grant: { on: true, value: "0001-01-01" },
      manualRates: { EUR: "1,52" },
      notes: [{ id: null, title: cjk, start: "2027-06-01", color: "#6366f1", note: "" }],
      rules: { fees: null, renewals: null, grace: null, deadlines: null },
    },
    defaultState(),
    reasons,
  );
  assert.equal(legacyMigrated.target, "CAD");
  assert.equal(legacyMigrated.ro, "WO.CA");
  assert.equal(legacyMigrated.pages, "100000");
  assert.equal(legacyMigrated.words, "10000000");
  assert.ok(isPlausibleDate(legacyMigrated.grant.value));
  assert.equal(legacyMigrated.manualRates.EUR, "1.52");
  assert.equal(typeof legacyMigrated.notes[0].id, "string");
  assert.ok(legacyMigrated.notes[0].id.length > 0);
  assert.ok(Buffer.byteLength(legacyMigrated.notes[0].title, "utf8") <= 256);
  assert.equal(countEdits(legacyMigrated.rules), 0);
  assert.ok(reasons.length > 0);
});

test("UI anomaly banner, date bounds, disclosure collapse, rule scoping, CSV validation, Worker security headers, and README counts", async () => {
  // Fee Planner renders date-order anomaly banner when priority > filing
  const s = defaultState();
  s.syncPriority = false;
  s.priority = { on: true, value: "2028-01-01" };
  s.directFiling = { on: true, value: "2026-12-14" };
  const feeCtx = makeCtx(s, "2026-12-14");
  const feeHtml = renderFees(feeCtx);
  assert.ok(feeHtml.includes('data-testid="fee-date-anomalies-banner"'), "Fee Planner must display date-order anomaly banner");

  // Per-office filing and priority date inputs have min/max bounds
  s.officeFiling = { US: "2026-12-14" };
  s.officePriority = { US: "2026-12-14" };
  const sideHtml = renderSidebar(makeCtx(s, "2026-12-14"));
  assert.ok(
    sideHtml.includes('min="1900-01-01" max="2199-12-31" data-act="office-date" data-k="filing"'),
    "Per-office filing date input must enforce min/max bounds",
  );
  assert.ok(
    sideHtml.includes('min="1900-01-01" max="2199-12-31" data-act="office-date" data-k="priority"'),
    "Per-office priority date input must enforce min/max bounds",
  );

  // Disclosure callout collapses office-by-office details when >4 offices
  const ds = defaultState();
  ds.mode = "deadlines";
  ds.offices = ["US", "CA", "EP", "JP", "CN", "KR", "AU"];
  ds.disclosure = { on: true, value: "2026-06-01", kind: "existing" };
  const dlHtml = renderDeadlines(makeCtx(ds, "2026-12-14"));
  assert.ok(dlHtml.includes('data-section="disclosureDetails"'), "Disclosure callout must use collapsible <details> for >4 offices");

  // Effective-date row scoping preserves other dated rows when feeRowDates is set
  const multiRowData = structuredClone(data);
  const usSched = multiRowData.feeSchedules.US as unknown as {
    items: { id: string; rows: { effectiveFrom: string; amounts: Record<string, number> }[] }[];
  };
  const filingFee = usSched.items[0]!;
  const feeId = filingFee.id;
  const baseAmt = filingFee.rows[0].amounts.large;
  filingFee.rows = [
    { effectiveFrom: "2025-01-01", amounts: { large: baseAmt } },
    { effectiveFrom: "2027-01-01", amounts: { large: baseAmt + 5000 } },
  ];
  const scopedEdits = emptyRuleEdits();
  setAmount(scopedEdits.fees, "US", feeId, "large", baseAmt + 1234, baseAmt);
  scopedEdits.feeRowDates = { US: { [feeId]: "2025-01-01" } };
  const patched = applyRuleEdits(multiRowData, scopedEdits);
  const patchedUS = (patched.feeSchedules.US as unknown as typeof usSched).items.find((it) => it.id === feeId)!.rows;
  assert.equal(patchedUS[0].amounts.large, baseAmt + 1234, "Targeted 2025 effective row must be updated");
  assert.equal(patchedUS[1].amounts.large, baseAmt + 5000, "Future 2027 effective row must stay untouched");

  // Attorney CSV rejects dual-currency conflict for same office; leading space before quoted cell works & blank lines preserve line numbers
  const csvRes = planImport('office,currency,filing\n\nUS, "USD", 2500\nUS,EUR,3000\nBAD,USD,100', {
    data,
    state: defaultState(),
    asOf: "2026-12-14",
    attorneyStage: "firstFiling",
    attorneyDefaults: makeCatalog().attorneyDefaults as never,
  });
  assert.equal(csvRes.changes.length, 1, "First valid US USD row should apply");
  assert.ok(
    csvRes.skipped.some((m) => m.line === 4 && m.reason.includes("conflicts with")),
    "Dual-currency row must be skipped at physical line 4",
  );
  assert.ok(csvRes.skipped.some((m) => m.line === 5), "Row after blank line must report accurate physical line 5");

  // wrangler.jsonc routes HTML through Worker, worker/index.js sets HSTS, README reflects 57 offices (62 schedules)
  const wrangler = readFileSync(join(here, "../wrangler.jsonc"), "utf8");
  assert.ok(wrangler.includes('"run_worker_first": true'), "wrangler.jsonc must route HTML through Worker for security headers");
  const workerSrc = readFileSync(join(here, "../worker/index.js"), "utf8");
  assert.ok(workerSrc.includes("Strict-Transport-Security"), "worker/index.js must set HSTS header");
  const readme = readFileSync(join(here, "../README.md"), "utf8");
  assert.ok(!readme.includes("60+ patent offices"), "README must not claim 60+ patent offices");
  assert.ok(readme.includes("57 offices (62 schedules)"), "README must state 57 offices (62 schedules)");
});

test("passed UP deadline, NL closed-PCT notice, empty maintenance years, WO ISA handling, and ICS UID stability", () => {
  // Passed EP UP request deadline (grant 2025-06-10, asOf 2026-12-14) never recommends UP
  const sN5 = defaultState();
  sN5.offices = ["EP"];
  sN5.directFiling = { on: true, value: "2021-06-10" };
  sN5.grant = { on: true, value: "2025-06-10" };
  const gN5 = epPathGuidanceFor(sN5, epMembership, undefined, "2026-12-14");
  assert.equal(gN5.unitaryDeadlinePassed, "2025-07-10");
  assert.equal(gN5.classicValidationDeadlinePassed, "2025-09-10");
  assert.ok(!gN5.recommendedMode.startsWith("up"), `must not recommend UP after deadline, got ${gN5.recommendedMode}`);

  // PCT plan with NL (closed to direct PCT entry) warns renewals are not included and does not claim "N of N"
  const sN9 = defaultState();
  sN9.base = "pct";
  sN9.offices = ["NL"];
  const ctxN9 = makeCtx(sN9, "2026-12-14");
  const feesN9 = renderFees(ctxN9);
  assert.match(feesN9, /data-testid="missing-renewals-notice"/);
  assert.match(feesN9, /Maintenance\/renewal fees are not included for NL/i);
  assert.doesNotMatch(feesN9, /5 of 5 fee items included/);

  // Empty maintenance years keeps filing fees and non-zero total
  const sN27 = defaultState();
  sN27.years = [];
  const ctxN27 = makeCtx(sN27, "2026-12-14");
  assert.ok((ctxN27.plan?.lines ?? []).some((l) => l.stage === "firstFiling" && l.included));
  assert.ok((ctxN27.plan?.grandTotalConvertedMinor ?? 0) > 0);

  // RO/US + unbundled ISA/IL does not silently charge ISA/US search fee; bundled ISA/KR prices cleanly
  const sH8 = defaultState();
  sH8.base = "pct";
  sH8.ro = "WO.US";
  sH8.isa = "IL";
  sH8.offices = ["US"];
  const ctxH8 = makeCtx(sH8, "2026-12-14");
  const usSearchWrong = (ctxH8.plan?.lines ?? []).filter((l) => l.office === "WO.US" && /ISA\/US/.test(l.label));
  assert.equal(usSearchWrong.length, 0, "RO/US + ISA/IL must not charge ISA/US search fee");
  assert.ok((ctxH8.plan?.unpricedItems ?? []).some((u) => /search/i.test(u)));

  const sH8KR = defaultState();
  sH8KR.base = "pct";
  sH8KR.ro = "WO.US";
  sH8KR.isa = "KR";
  sH8KR.offices = ["US"];
  const ctxH8KR = makeCtx(sH8KR, "2026-12-14");
  const krSearchLine = (ctxH8KR.plan?.lines ?? []).find((l) => l.id === "WO.US:wo.us.searchKR");
  assert.equal(krSearchLine?.amountMinor, 86700, "RO/US + bundled ISA/KR must price KR search fee");
});

test("schedule data accuracy: RO/IB 90% isolation, JP Dec 28, GB renewal rollover, CH/SG/TR/BR fees, TH/CN rules", () => {
  // RO/IB: small and micro never fall back to reduced90 (90% reduction applies only to explicit reduced90 override)
  assert.equal(resolveEntity("small", ["standard", "reduced90"]), "standard");
  assert.equal(resolveEntity("micro", ["standard", "reduced90"]), "standard");
  assert.equal(resolveEntity("small", ["standard", "reduced90"], "reduced90"), "reduced90");

  const woibSched = data.feeSchedules["WO.IB"];
  assert.ok(woibSched, "WO.IB schedule must exist");
  assert.equal(resolveEntity("small", woibSched.entities), "small");
  assert.equal(resolveEntity("micro", woibSched.entities), "micro");

  const smallIB = planFees(
    {
      offices: ["WO.IB"],
      entityTier: "small",
      pctISA: "US",
      filingDate: "2026-06-01",
      asOf: "2026-06-01",
    },
    data,
  );
  const smallLines = Object.fromEntries(smallIB.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(smallLines["WO.IB:wo.ib.transmittal"], 10000, "RO/IB small entity pays full CHF 100 transmittal");
  assert.equal(smallLines["WO.IB:wo.ib.filingElectronic"], 113000, "RO/IB small entity does not receive 90% PCT reduction");
  assert.equal(smallLines["WO.IB:wo.ib.searchUS"], 76600, "RO/IB small entity ISA/US search fee is CHF 766");

  const microIB = planFees(
    {
      offices: ["WO.IB"],
      entityTier: "micro",
      pctISA: "US",
      filingDate: "2026-06-01",
      asOf: "2026-06-01",
    },
    data,
  );
  const microLines = Object.fromEntries(microIB.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(microLines["WO.IB:wo.ib.filingElectronic"], 113000, "RO/IB micro entity does not receive 90% PCT reduction");
  assert.equal(microLines["WO.IB:wo.ib.searchUS"], 38300, "RO/IB micro entity ISA/US search fee is CHF 383");

  const red90IB = planFees(
    {
      offices: ["WO.IB"],
      entityTier: "small",
      entityOverrides: { "WO.IB": "reduced90" },
      pctISA: "EP",
      filingDate: "2026-06-01",
      asOf: "2026-06-01",
    },
    data,
  );
  const red90Lines = Object.fromEntries(red90IB.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(red90Lines["WO.IB:wo.ib.transmittal"], 0, "Explicit reduced90 override waives RO/IB transmittal");
  assert.equal(red90Lines["WO.IB:wo.ib.filingElectronic"], 11300, "Explicit reduced90 override gets 90% reduction");
  assert.equal(red90Lines["WO.IB:wo.ib.searchEP"], 173400, "RO/IB ISA/EP search fee is CHF 1,734");

  // JP: Dec 28 is NOT a JPO closure (Dec 29-Jan 3 only)
  const jpDec28 = adjustDeadline("2026-12-28", "JP", false, false, data.deadlineHolidays);
  assert.equal(jpDec28.wasAdjusted, false, "JP 2026-12-28 (Monday) is a working day");
  assert.equal(jpDec28.adjustedDate, "2026-12-28");
  const jpDec29 = adjustDeadline("2026-12-29", "JP", false, false, data.deadlineHolidays);
  assert.equal(jpDec29.wasAdjusted, true, "JP 2026-12-29 is closed (year-end Dec 29-Jan 3)");
  assert.equal(jpDec29.adjustedDate, "2027-01-04");

  // GB: excluded-day rollover applies to renewals (Patents Act 1977 s. 120(2))
  const gbCal = data.deadlineHolidays.calendars.find((c) => c.office === "GB");
  assert.equal(gbCal?.appliesToRenewals, true, "GB appliesToRenewals must be true");
  const gbRenewalHoliday = adjustDeadline("2026-12-28", "GB", true, false, data.deadlineHolidays);
  assert.equal(gbRenewalHoliday.wasAdjusted, true, "GB renewal on Boxing Day substitute rolls forward");
  assert.equal(gbRenewalHoliday.adjustedDate, "2026-12-29");

  // CH updated renewals Y7=160 CHF, Y19=860 CHF
  const chRen = data.renewalSchedules.CH;
  assert.equal(chRen.stages.find((s) => s.id === "ch.renewal7")?.rows.at(-1)?.amounts.standard, 16000);
  assert.equal(chRen.stages.find((s) => s.id === "ch.renewal19")?.rows.at(-1)?.amounts.standard, 86000);

  // SG updated PF11 search & exam (2,050 SGD) and renewals Y5 (176 SGD) / Y20 (1,200 SGD)
  const sgPlan = planFees({ offices: ["SG"], filingDate: "2026-06-01", asOf: "2026-06-01" }, data);
  const sgExam = sgPlan.lines.find((l) => l.id === "SG:sg.searchAndExam");
  assert.equal(sgExam?.amountMinor, 205000);
  assert.equal(data.renewalSchedules.SG.stages.find((s) => s.id === "sg.renewal5")?.rows.at(-1)?.amounts.standard, 17600);
  assert.equal(data.renewalSchedules.SG.stages.find((s) => s.id === "sg.renewal20")?.rows.at(-1)?.amounts.standard, 120000);

  // TR split search (5,180 TRY) and examination (5,180 TRY) + updated renewals Y7/Y19
  const trPlan = planFees({ offices: ["TR"], filingDate: "2026-06-01", asOf: "2026-06-01" }, data);
  const trLines = Object.fromEntries(trPlan.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(trLines["TR:tr.search"], 518000);
  assert.equal(trLines["TR:tr.examination"], 518000);
  assert.equal(data.renewalSchedules.TR.stages.find((s) => s.id === "tr.renewal7")?.rows.at(-1)?.amounts.standard, 773000);
  assert.equal(data.renewalSchedules.TR.stages.find((s) => s.id === "tr.renewal19")?.rows.at(-1)?.amounts.standard, 2560000);

  // BR updated filing (260 BRL), exam (870 BRL), 50% small discount, and tiered excess claims (11-15/16-30/31+)
  const brStd = planFees(
    { offices: ["BR"], entityTier: "standard", claimCount: 35, filingDate: "2026-06-01", asOf: "2026-06-01" },
    data,
  );
  const brStdLines = Object.fromEntries(brStd.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(brStdLines["BR:br.filing"], 26000);
  assert.equal(brStdLines["BR:br.examination"], 87000);
  assert.equal(brStdLines["BR:br.excessClaims11to15"], 5 * 14000);
  assert.equal(brStdLines["BR:br.excessClaims16to30"], 15 * 29000);
  assert.equal(brStdLines["BR:br.excessClaims31plus"], 5 * 74000);

  const brSmall = planFees(
    { offices: ["BR"], entityTier: "small", claimCount: 12, filingDate: "2026-06-01", asOf: "2026-06-01" },
    data,
  );
  const brSmallLines = Object.fromEntries(brSmall.lines.map((l) => [l.id, l.amountMinor]));
  assert.equal(brSmallLines["BR:br.filing"], 13000, "BR small entity gets 50% discount on filing");
  assert.equal(brSmallLines["BR:br.examination"], 43500, "BR small entity gets 50% discount on examination");
  assert.equal(brSmallLines["BR:br.excessClaims11to15"], 2 * 7000, "BR small entity gets 50% discount on excess claims");

  // TH route-scoped priority restoration and CN grace-period anchor
  const thEntry = data.feeSources.sources.find((s) => s.office === "TH");
  assert.equal(resolvePriorityRestoration(thEntry, "direct", "2026-06-01").months, 12);
  assert.equal(resolvePriorityRestoration(thEntry, "pctNationalPhase", "2026-06-01").months, 14);
  assert.equal(resolvePriorityRestoration(thEntry, "pctNationalPhase", "2026-06-01").standard, "dueCare");
  assert.equal(data.gracePeriods.rules.find((r) => r.office === "CN")?.anchor, "priority");
});
