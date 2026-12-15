// Unit & UI tests: TimelineLayoutEngine, TimelineScrubSession (1900-2199 clamp,
// day/week/month snap, ±3d relink, bounded 50-entry undo/redo), all 10 data-driven LegalCliffKinds,
// interactive timelineCanvas rendering (ghost baseline, cost delta pill, cliff banner), and role-neutrality.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  LEGAL_CLIFF_KINDS,
  MAX_DRAG_DAY,
  MAX_UNDO_DEPTH,
  MIN_DRAG_DAY,
  TimelineLayoutEngine,
  TimelineScrubSession,
  buildEPMembership,
  buildFeeScheduleEffectiveSteps,
  buildTimelineLayout,
  buildWhatIfDiff,
  clampDragDay,
  computeDeadlines,
  computeSuggestedRelinkSpec,
  dayForX,
  defaultDateSpecs,
  detectLegalCliffs,
  fromTimelineMilestoneID,
  isoFromEpochDays,
  loadEngineData,
  planFees,
  snapDragDay,
  timelineMilestoneID,
  xForDayInLayout,
} from "../src/engine/index.ts";
import { epochDays, parseDate } from "../src/engine/dates.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import { allItems } from "../src/ui/deadlines.ts";
import { defaultState, deadlineParams, epPathGuidanceFor } from "../src/ui/state.ts";
import { createWhatIfState, renderInteractiveTimeline } from "../src/ui/timelineCanvas.ts";
import type { DeadlinesReport, FeeSourceEntry } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = buildEPMembership(data.officialReferences);

test("clamp 1900-2199, day/week/month snapping, and canonical timelineMilestoneID", () => {
  assert.equal(clampDragDay("1850-05-01"), MIN_DRAG_DAY);
  assert.equal(clampDragDay("2250-01-01"), MAX_DRAG_DAY);
  assert.equal(clampDragDay("2026-06-15"), "2026-06-15");

  // 2026-03-04 is Wednesday -> snaps back to Monday 2026-03-02; 2026-03-06 is Friday -> snaps forward to Monday 2026-03-09
  assert.equal(snapDragDay("2026-03-04", "week"), "2026-03-02");
  assert.equal(snapDragDay("2026-03-06", "week"), "2026-03-09");
  // Month snap: 2026-03-10 -> 2026-03-01; 2026-03-20 -> 2026-04-01
  assert.equal(snapDragDay("2026-03-10", "month"), "2026-03-01");
  assert.equal(snapDragDay("2026-03-20", "month"), "2026-04-01");

  assert.equal(timelineMilestoneID("grant"), "user.date.grant");
  assert.equal(fromTimelineMilestoneID("user.date.grant"), "grant");
  assert.equal(fromTimelineMilestoneID("user.date.unknown"), undefined);
});

test("TimelineScrubSession ±3d relink, 1-snapshot-per-gesture, and bounded 50-entry undo/redo", () => {
  const specs = defaultDateSpecs("2026-01-15");
  const session = new TimelineScrubSession(specs, "day", false, false);

  // Dragging linked grant (filed+3y = 2029-01-15) to 2030-01-17 (+2d from 4y) suggests filed+4y
  session.beginScrub("grant");
  session.previewDrag("grant", "2030-01-10");
  const delta = session.previewDrag("grant", "2030-01-17");
  assert.ok(delta.detachment);
  assert.equal(delta.detachment.suggestedRelinkSpec?.offsetUnit, "yr");
  assert.equal(delta.detachment.suggestedRelinkSpec?.offsetValue, 4);
  session.endScrub();
  // Multiple previewDrag frames during one gesture push at most ONE undo entry
  assert.equal(session.undoStack.length, 1);
  assert.equal(session.isWhatIfActive, true);

  // Beyond ±3d -> no relink suggestion
  const far = computeSuggestedRelinkSpec(
    "grant",
    specs.grant,
    "2030-01-22",
    { filing: "2026-01-15", grant: "2030-01-22" },
  );
  assert.equal(far, undefined);

  // Within ±3d of non-12m multiple (e.g. +30m = 2028-07-15) suggests months
  const mo = computeSuggestedRelinkSpec(
    "grant",
    specs.grant,
    "2028-07-16",
    { filing: "2026-01-15", grant: "2028-07-16" },
  );
  assert.equal(mo?.offsetUnit, "mo");
  assert.equal(mo?.offsetValue, 30);

  // Undo & redo
  assert.equal(session.undo(), true);
  assert.equal(session.isWhatIfActive, false);
  assert.equal(session.redo(), true);
  assert.equal(session.isWhatIfActive, true);

  // Bounded max 50 undo entries
  for (let i = 0; i < 65; i++) {
    session.beginScrub("grant");
    const yr = 2030 + Math.floor(i / 12);
    const m = String((i % 12) + 1).padStart(2, "0");
    session.previewDrag("grant", `${yr}-${m}-15`);
    session.endScrub();
  }
  assert.equal(session.undoStack.length, MAX_UNDO_DEPTH);
});

test("all 10 LegalCliffKinds trigger deterministically from bundled public/data/", () => {
  const seen = new Set<string>();
  const collect = (c: ReturnType<typeof detectLegalCliffs>) => {
    for (const x of c) {
      seen.add(x.kind);
      assert.ok(x.citation.length > 0, `Missing RFC 0002 §5.3 citation on ${x.id}`);
    }
  };

  // UPC + Romania + feeScheduleBeforeEarliest
  collect(
    detectLegalCliffs({
      baselineDates: { filing: "2020-01-15", grant: "2025-01-15" },
      candidateDates: { filing: "2020-01-15", grant: "2023-05-01" },
      offices: ["EP"],
      data,
    }),
  );
  // MX 2026-04-04 rule change + restoration window + non-restorable route
  collect(
    detectLegalCliffs({
      baselineDates: { priority: "2025-03-01", filing: "2026-03-15" },
      candidateDates: { priority: "2025-03-01", filing: "2026-04-10" },
      offices: ["MX", "DE", "US"],
      data,
    }),
  );
  // 12m Paris/PCT cutoff + DE PCT non-restorable
  collect(
    detectLegalCliffs({
      baselineDates: { priority: "2025-01-15", pctFiling: "2026-01-10" },
      candidateDates: { priority: "2025-01-15", pctFiling: "2026-01-30" },
      offices: ["DE", "EP"],
      filingRoute: "pctNationalPhase",
      data,
    }),
  );
  // Novelty strict bar (EP/CN) + grace cutoff (US) + feeScheduleEffectiveStep (CA)
  collect(
    detectLegalCliffs({
      baselineDates: { disclosure: "2025-06-01", filing: "2025-05-01" },
      candidateDates: { disclosure: "2025-06-01", filing: "2026-08-01" },
      offices: ["US", "EP", "CN", "CA"],
      data,
    }),
  );

  for (const kind of LEGAL_CLIFF_KINDS) {
    assert.ok(seen.has(kind), `Expected LegalCliffKind '${kind}' to be detected`);
  }

  // Verify data-driven fee effective steps include multi-row bundled schedules
  const steps = buildFeeScheduleEffectiveSteps(data);
  assert.ok((steps["CA"]?.length ?? 0) >= 2);
  assert.ok((steps["EP"]?.length ?? 0) >= 2);
});

test("TimelineLayoutEngine dayForX round-trip and interactive timelineCanvas rendering", () => {
  const s = defaultState();
  s.mode = "deadlines";
  s.offices = ["EP"];
  s.epMode = "up";
  s.epStates = ["DE", "FR", "RO"];
  s.directFiling = { on: true, value: "2020-01-15" };
  s.grant = { on: true, value: "2025-01-15" };

  const dl = computeDeadlines(deadlineParams(s, "2026-03-01", {}, epMembership) as never, data);
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of data.feeSources.sources) sources[src.office] = src as unknown as FeeSourceEntry;
  const cat: Catalog = {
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
    entities: {},
    attorneyDefaults: {},
    dataAsOf: "2026-03-01",
  };
  const ctx: Ctx = {
    s,
    cat,
    asOf: "2026-03-01",
    dl: dl as unknown as DeadlinesReport,
    fx: { fetched: {}, errors: {}, loading: false },
    rates: {},
    epGuidance: epPathGuidanceFor(s, epMembership),
  };

  const wi = createWhatIfState(s, "2026-03-01", "day");
  wi.session.beginScrub("grant");
  const delta = wi.session.previewDrag("grant", "2023-05-01", {
    offices: ["EP"],
    filingRoute: "direct",
    data,
  });
  wi.session.endScrub();
  wi.cliffs = delta.cliffCrossings;
  const basePlan = planFees({ offices: ["EP"], filingDate: "2020-01-15", grantDate: "2025-01-15", targetCurrency: "EUR", asOf: "2026-03-01" }, data);
  const candPlan = planFees({ offices: ["EP"], filingDate: "2020-01-15", grantDate: "2023-05-01", targetCurrency: "EUR", asOf: "2026-03-01" }, data);
  wi.diff = buildWhatIfDiff({
    baselineDates: wi.session.resolveBaselineDates(),
    candidateDates: wi.session.resolveCurrentDates(),
    baselinePlan: basePlan,
    candidatePlan: candPlan,
    cliffCrossings: wi.cliffs,
  });

  const items = allItems(ctx);
  const rendered = renderInteractiveTimeline(ctx, items, wi);
  assert.ok(rendered.layout);
  assert.match(rendered.html, /pf-tl-svg/);
  assert.match(rendered.html, /data-drag-key="grant"/);
  assert.match(rendered.html, /data-ghost-key="grant"/);
  assert.match(rendered.html, /What-If Preview Active/);
  assert.match(rendered.html, /Legal Cliff Alerts/);
  assert.match(rendered.html, /data-act="whatif-apply"/);
  assert.match(rendered.html, /data-act="whatif-revert"/);

  // Verify dayForX / xForDay round-trip accuracy
  const p = parseDate("2024-09-01")!;
  const targetDay = epochDays(p[0], p[1], p[2]);
  const x = xForDayInLayout(targetDay, rendered.layout);
  assert.equal(isoFromEpochDays(dayForX(x, rendered.layout)), "2024-09-01");
  assert.ok(TimelineLayoutEngine.clampVisibleMonths(500) === 240);
  assert.ok(buildTimelineLayout({ milestones: [], userDateMilestones: [], asOf: "2026-03-01", monthsVisible: 60 }).axisSpan > 0);
});

test("role-neutral vocabulary gate across timeline and legal-cliff modules", () => {
  const files = [
    join(here, "../src/engine/timelineLayout.ts"),
    join(here, "../src/engine/legalCliffs.ts"),
    join(here, "../src/engine/timelineScrub.ts"),
    join(here, "../src/ui/timelineCanvas.ts"),
  ];
  const forbidden = /\b(clientShareable|internalOnly|foreignAssociate|attorney-client|partner|counsel)\b|\bclient(?!-side)\b/i;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const match = src.match(forbidden);
    assert.equal(match, null, `Forbidden role-biased term ${match?.[0]} found in ${f}`);
  }
});
