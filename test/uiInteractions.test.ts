// Automated UI/DOM regression tests covering:
// - Timeline background drag-to-pan (both scrollLeft and panOffsetDays fallback) + Ctrl/Meta wheel zoom
// - Multi-step user-date handle & custom marker pointer scrub dragging (without destroying SVG)
// - Live drag tooltip, ghost baseline, and click-to-inspect without premature pointer capture
// - Visible annotations bar, contextual + Note / Notes (N) badges across Fee Planner, Deadlines, and Timeline
// - Focused anchor annotation popover rendering, inline edit, and Shared/Private visibility toggle
// - Zero-error HTML/wiring checks (toolbar buttons, export options, non-destructive drag patching)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildEPMembership,
  computeDeadlines,
  isValidAnnotationAnchor,
  loadEngineData,
  planFees,
  type PlanAnnotation,
  type ProjectDateKey,
} from "../src/engine/index.ts";
import {
  anchorForDeadlineItem,
  anchorForFeeLine,
  anchorForFeeOffice,
  createAnnotationRecord,
  defaultAnnotationsDialogState,
  deleteAnnotationWithTombstone,
  renderAnnotationsBar,
  renderAnnotationsDialog,
  renderNoteBadge,
  restoreDeletedAnnotation,
  toggleAnnotationVisibility,
  updateAnnotationBody,
} from "../src/ui/annotations.ts";
import type { Catalog, Ctx } from "../src/ui/ctx.ts";
import { allItems, renderDeadlines, renderGrace, roleNeutralDeadlinesText } from "../src/ui/deadlines.ts";
import { renderFees } from "../src/ui/fees.ts";
import {
  FULLSCREEN_CLASS,
  FULLSCREEN_LABEL_ENTER,
  FULLSCREEN_LABEL_EXIT,
  FULLSCREEN_TIP_ENTER,
  FULLSCREEN_TIP_EXIT,
  createFullscreenController,
  shouldEscapeExitFullscreen,
  type FullscreenButtonLike,
  type FullscreenDocumentLike,
} from "../src/ui/fullscreen.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import {
  buildCalendarICS,
  defaultSummaryDialogState,
  renderSummaryDialog,
} from "../src/ui/summary.ts";
import {
  applyRelativeDateCascade,
  deadlineParams,
  defaultState,
  epPathGuidanceFor,
  planParams,
} from "../src/ui/state.ts";
import {
  buildTimelineRenderParts,
  computeDraggedISOFromFrozenLayout,
  computeDraggedSvgX,
  createWhatIfState,
  formatCostDeltaLabel,
  mountTimelineCanvas,
  renderInteractiveTimeline,
  renderWhatIfBanner,
  type FrozenDragLayout,
} from "../src/ui/timelineCanvas.ts";
import { daysBetween, epochDays, parseDate } from "../src/engine/dates.ts";
import { xForDayInLayout } from "../src/engine/index.ts";
import { encodePlanToFragment } from "../src/ui/shareUrl.ts";
import { stateToPlanBundle } from "../src/ui/state.ts";
import type { DeadlinesReport, FeeSourceEntry, PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = buildEPMembership(data.officialReferences);

function makeCatalog(): Catalog {
  const sources: Record<string, FeeSourceEntry> = {};
  for (const src of data.feeSources.sources) sources[src.office] = src as unknown as FeeSourceEntry;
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
    entities: { US: ["large", "small", "micro"], EP: ["standard"] },
    attorneyDefaults: {},
    dataAsOf: "2026-06-01",
  };
}

function makeCtx(asOf = "2026-06-01"): Ctx {
  const s = defaultState();
  s.offices = ["US", "CA", "EP"];
  s.directFiling = { on: true, value: "2026-06-01" };
  s.grant = { on: true, value: "2029-06-01" };
  s.notes = [
    {
      id: "note:board1",
      title: "Board Review",
      start: "2027-06-15",
      color: "#6366f1",
      note: "Quarterly review",
    },
  ];
  const cat = makeCatalog();
  const plan = planFees(planParams(s, asOf, {}, epMembership) as never, data) as unknown as PlanReport;
  const dl = computeDeadlines(deadlineParams(s, asOf, {}, epMembership) as never, data) as unknown as DeadlinesReport;
  return {
    s,
    cat,
    asOf,
    plan,
    dl,
    fx: { fetched: {}, errors: {}, loading: false },
    rates: {},
    epGuidance: epPathGuidanceFor(s, epMembership),
    shareSafeExport: true,
  };
}

/** Minimal DOM EventTarget mock for exercising `mountTimelineCanvas` pointer & wheel gestures in Node. */
class MockEl {
  listeners = new Map<string, { fn: (ev: unknown) => void; capture: boolean }[]>();
  private classes = new Set<string>();
  classList = {
    add: (...c: string[]) => {
      for (const x of c) this.classes.add(x);
    },
    remove: (...c: string[]) => {
      for (const x of c) this.classes.delete(x);
    },
    contains: (c: string) => this.classes.has(c),
  };
  dataset: Record<string, string> = {};
  scrollLeft = 0;
  scrollWidth = 3000;
  clientWidth = 900;
  viewBox = { baseVal: { width: 3000 } };
  capturedPointerIds: number[] = [];
  releasedPointerIds: number[] = [];
  private rect = { left: 100, top: 50, width: 3000, height: 600 };

  private readonly matchesDrag?: MockEl;

  constructor(matchesDrag?: MockEl) {
    this.matchesDrag = matchesDrag;
  }

  addEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((l) => l.fn !== fn),
    );
  }
  dispatch(type: string, ev: Record<string, unknown>) {
    const list = this.listeners.get(type) ?? [];
    for (const l of [...list]) l.fn(ev);
  }
  getBoundingClientRect() {
    return this.rect;
  }
  getAttribute(name: string) {
    return name === "width" ? String(this.viewBox.baseVal.width) : null;
  }
  setPointerCapture(id: number) {
    this.capturedPointerIds.push(id);
  }
  releasePointerCapture(id: number) {
    this.releasedPointerIds.push(id);
  }
  closest(_sel: string) {
    return this.matchesDrag ?? null;
  }
}

function makeMockRoot(opts: { scrollWidth?: number; clientWidth?: number } = {}) {
  const wrap = new MockEl();
  wrap.scrollWidth = opts.scrollWidth ?? 3000;
  wrap.clientWidth = opts.clientWidth ?? 900;
  const svg = new MockEl();
  svg.viewBox = { baseVal: { width: wrap.scrollWidth } };
  const root = {
    querySelector(sel: string) {
      if (sel === ".pf-tl-canvas-wrap") return wrap;
      if (sel === ".pf-tl-svg") return svg;
      return null;
    },
  } as unknown as HTMLElement;
  return { root, wrap, svg };
}

test("UI regression: timeline background drag-to-pan (scrollLeft and panOffsetDays fallback) & wheel zoom", () => {
  const ctx = makeCtx();
  const items = allItems(ctx);
  const rendered = renderInteractiveTimeline(ctx, items);
  assert.ok(rendered.layout);
  assert.match(rendered.html, /data-act="tl-zoom" data-v="in"/);
  assert.match(rendered.html, /data-act="tl-zoom" data-v="out"/);
  assert.match(rendered.html, /data-act="tl-today"/);
  assert.match(rendered.html, /data-act="tl-fit"/);

  // 1. Scrollable container pan drag
  const { root, wrap, svg } = makeMockRoot({ scrollWidth: 3000, clientWidth: 900 });
  let savedScroll = 40;
  const zoomed: string[] = [];
  mountTimelineCanvas(root, {
    getLayout: () => rendered.layout,
    getScrollLeft: () => savedScroll,
    onScroll: (sl) => {
      savedScroll = sl;
    },
    onZoom: (dir) => zoomed.push(dir),
    onDragStart: () => {},
    onDragMove: () => {},
    onDragEnd: () => {},
    onMarkerDrag: () => {},
  });
  // Restored initial scrollLeft on mount
  assert.equal(wrap.scrollLeft, 40);

  const bgTarget = new MockEl(undefined);
  svg.dispatch("pointerdown", { button: 0, pointerType: "mouse", pointerId: 1, clientX: 500, target: bgTarget, preventDefault() {} });
  // Pointer capture must NOT engage before drag threshold so normal clicks still hit inner SVG targets
  assert.equal(svg.capturedPointerIds.length, 0);
  svg.dispatch("pointermove", { pointerId: 1, clientX: 350 });
  assert.equal(svg.capturedPointerIds.length, 1);
  assert.equal(wrap.scrollLeft, 190);
  assert.equal(savedScroll, 190);
  svg.dispatch("pointerup", { pointerId: 1, clientX: 350 });
  assert.equal(wrap.classList.contains("panning"), false);

  // Ctrl+wheel zoom in & out
  let prevented = false;
  wrap.dispatch("wheel", { ctrlKey: true, deltaY: -100, preventDefault() { prevented = true; } });
  wrap.dispatch("wheel", { metaKey: true, deltaY: 120, preventDefault() {} });
  assert.equal(prevented, true);
  assert.deepEqual(zoomed, ["in", "out"]);

  // 2. Narrow / fitted container fallback to engine panOffsetDays
  const fit = makeMockRoot({ scrollWidth: 900, clientWidth: 900 });
  let panDays = 0;
  mountTimelineCanvas(fit.root, {
    getLayout: () => rendered.layout,
    getPanOffsetDays: () => panDays,
    onPanOffsetChange: (d) => {
      panDays = d;
    },
    onDragStart: () => {},
    onDragMove: () => {},
    onDragEnd: () => {},
    onMarkerDrag: () => {},
  });
  fit.svg.dispatch("pointerdown", { button: 0, pointerType: "mouse", pointerId: 2, clientX: 400, target: bgTarget, preventDefault() {} });
  fit.svg.dispatch("pointermove", { pointerId: 2, clientX: 250 });
  fit.svg.dispatch("pointerup", { pointerId: 2, clientX: 250 });
  assert.ok(panDays > 0, `Expected positive panOffsetDays after leftward drag, got ${panDays}`);
});

test("UI regression: multi-step user-date handle & custom marker scrub dragging preserves capture and live tooltip", () => {
  const ctx = makeCtx();
  const items = allItems(ctx);
  const rendered = renderInteractiveTimeline(ctx, items);
  assert.ok(rendered.layout);
  const { root, svg } = makeMockRoot({ scrollWidth: Math.ceil(rendered.layout.plotWidth), clientWidth: 900 });

  const started: ProjectDateKey[] = [];
  const moves: { key: ProjectDateKey; iso: string }[] = [];
  const ended: ProjectDateKey[] = [];
  const markerMoves: { id: string; iso: string; final: boolean }[] = [];

  mountTimelineCanvas(root, {
    getLayout: () => rendered.layout,
    onDragStart: (k) => started.push(k),
    onDragMove: (k, iso) => moves.push({ key: k, iso }),
    onDragEnd: (k) => ended.push(k),
    onMarkerDrag: (id, iso, final) => markerMoves.push({ id, iso, final }),
  });

  // Multi-step drag on Direct Filing handle
  const handleEl = new MockEl();
  handleEl.dataset.dragKey = "filing";
  const hitTarget = new MockEl(handleEl);
  svg.dispatch("pointerdown", { button: 0, pointerType: "mouse", pointerId: 7, clientX: 200, target: hitTarget, preventDefault() {} });
  svg.dispatch("pointermove", { pointerId: 7, clientX: 240 });
  svg.dispatch("pointermove", { pointerId: 7, clientX: 310 });
  svg.dispatch("pointermove", { pointerId: 7, clientX: 400 });
  svg.dispatch("pointerup", { pointerId: 7, clientX: 400 });

  assert.deepEqual(started, ["filing"]);
  assert.equal(moves.length, 3, "All 3 pointermove frames must be delivered");
  assert.ok(moves[0].iso < moves[1].iso && moves[1].iso < moves[2].iso, "Dates must advance smoothly across drag steps");
  assert.deepEqual(ended, ["filing"]);

  // Drag on custom marker
  const markerEl = new MockEl();
  markerEl.dataset.dragMarker = "note:board1";
  const markerHit = new MockEl(markerEl);
  svg.dispatch("pointerdown", { button: 0, pointerType: "mouse", pointerId: 8, clientX: 300, target: markerHit, preventDefault() {} });
  svg.dispatch("pointermove", { pointerId: 8, clientX: 360 });
  svg.dispatch("pointerup", { pointerId: 8, clientX: 360 });
  assert.equal(markerMoves.length, 2);
  assert.equal(markerMoves[0].final, false);
  assert.equal(markerMoves[1].final, true);

  // Live drag tooltip & ghost baseline render cleanly in buildTimelineRenderParts
  const wi = createWhatIfState(ctx.s, ctx.asOf, "day");
  wi.session.beginScrub("filing");
  const delta = wi.session.previewDrag("filing", "2027-06-01", {
    offices: ["US", "CA", "EP"],
    filingRoute: "direct",
    data,
  });
  wi.draggingKey = "filing";
  wi.draggingDay = delta.candidateDay;
  wi.cliffs = delta.cliffCrossings;
  const parts = buildTimelineRenderParts(ctx, items, wi);
  assert.match(parts.svgInner, /data-testid="drag-tooltip"/);
  assert.match(parts.svgInner, /data-ghost-key="filing"/);
  assert.match(parts.bannerHtml, /What-If Preview Active/);
});

test("UI regression: visible annotations bar, contextual note badges, anchor popover, edit & visibility toggle", () => {
  const ctx = makeCtx();
  const feeAnchor = anchorForFeeOffice("US");
  const lineAnchor = anchorForFeeLine("US", ctx.plan!.lines[0].id);
  assert.equal(isValidAnnotationAnchor(feeAnchor), true);
  assert.equal(isValidAnnotationAnchor(lineAnchor), true);

  const note: PlanAnnotation = createAnnotationRecord({
    id: "ann_ui_1",
    anchor: "date:filing",
    body: "Confirm priority claim before filing.",
    author: "Sam",
    visibility: "shared",
    status: "question",
    nowISO: "2026-06-01T12:00:00Z",
  });
  ctx.s.annotations = [note];

  // Fee Planner renders general:plan + office + fee line badges, and Notes & Sharing lens renders annotations-bar
  const feesHtml = renderFees(ctx);
  assert.match(feesHtml, /data-anchor="general:plan"/);
  assert.match(feesHtml, /data-anchor="fee:US"/);
  assert.match(feesHtml, /class="pf-note-badge/);
  ctx.s.open.feeLens = "notes";
  assert.match(renderFees(ctx), /data-testid="annotations-bar"/);
  ctx.s.open.feeLens = "offices";

  // Deadlines List, Compact, and Timeline views render contextual badges (Notes bar lives in toolbar modal + Fees Notes lens)
  ctx.s.mode = "deadlines";
  ctx.s.dlView = "list";
  const listHtml = renderDeadlines(ctx);
  assert.match(listHtml, /data-anchor="date:filing"/);
  assert.match(listHtml, /Notes \(1\)/);
  assert.match(listHtml, /data-anchor="marker:note:board1"/);

  ctx.s.dlView = "compact";
  const compactHtml = renderDeadlines(ctx);
  assert.match(compactHtml, /data-anchor="date:filing"/);

  ctx.s.dlView = "timeline";
  ctx.s.open.tlPinned = "user.date.filing";
  const tlHtml = renderDeadlines(ctx);
  assert.match(tlHtml, /pf-tl-note-dot/);
  assert.match(tlHtml, /data-testid="timeline-inspector"/);
  assert.match(tlHtml, /data-anchor="date:filing"/);

  // Anchor-scoped popover & full modal rendering
  const dlg = defaultAnnotationsDialogState();
  dlg.viewMode = "anchor";
  dlg.focusAnchor = "date:filing";
  dlg.focusLabel = "You — Direct Filing Date";
  const popHtml = renderAnnotationsDialog(ctx.s, dlg);
  assert.match(popHtml, /data-testid="annotation-popover"/);
  assert.match(popHtml, /Confirm priority claim before filing\./);
  assert.match(popHtml, /data-act="ann-toggle-vis"/);
  assert.match(popHtml, /data-act="ann-edit-start"/);

  // Edit body & toggle visibility helpers advance revision cleanly
  const edited = updateAnnotationBody(ctx.s.annotations, "ann_ui_1", "Updated filing note.", "2026-06-02T10:00:00Z");
  assert.equal(edited.updated?.revision, 2);
  assert.equal(edited.updated?.baseRevision, 1);
  assert.equal(edited.updated?.body, "Updated filing note.");

  const toggled = toggleAnnotationVisibility(edited.annotations, "ann_ui_1", "2026-06-02T10:05:00Z");
  assert.equal(toggled.updated?.visibility, "private");
  assert.equal(toggled.updated?.revision, 3);

  const barHtml = renderAnnotationsBar({ ...ctx.s, annotations: toggled.annotations }, true);
  assert.match(barHtml, /1 note \(0 shared, 1 private\)/);

  const badgeHtml = renderNoteBadge(toggled.annotations, "date:filing", "Filing Date");
  assert.match(badgeHtml, /has-notes/);
  assert.match(badgeHtml, /has-private/);

  // Relative DateSpec cascade persists Linked spec into state.dateSpecs for detach/re-link
  const cascade = applyRelativeDateCascade(ctx.s, { grant: "filed+3y" }, "2026-06-01");
  assert.equal(cascade.error, undefined);
  assert.equal(ctx.s.dateSpecs?.grant?.mode, "Linked");
  assert.equal(ctx.s.dateSpecs?.grant?.offsetValue, 3);
  assert.equal(ctx.s.dateSpecs?.grant?.offsetUnit, "yr");

  // Validate deadline anchor generator produces valid anchors for all visible items
  for (const item of allItems(ctx)) {
    const a = anchorForDeadlineItem(item);
    assert.equal(isValidAnnotationAnchor(a), true, `Invalid anchor ${a} for item ${item.id}`);
  }
});

test("UI regression: index.html toolbar and non-destructive main.ts drag wiring", () => {
  const html = readFileSync(join(here, "../index.html"), "utf8");
  assert.match(html, /id="pf-notes-open"/);
  assert.match(html, /id="pf-summary-open"/);
  assert.match(html, /data-act="settings-layout"/);
  assert.match(html, /data-v="ics"/);
  assert.match(html, /data-v="ptplan"/);
  assert.match(html, /data-v="ptnotes"/);
  assert.match(html, /data-v="packet"/);

  const mainSrc = readFileSync(join(here, "../src/ui/main.ts"), "utf8");
  // Ensure onDragMove patches in-place rather than calling full render() and destroying <svg>
  const dragMoveBlock = mainSrc.slice(mainSrc.indexOf("onDragMove:"), mainSrc.indexOf("onDragEnd:"));
  assert.match(dragMoveBlock, /patchTimelineInPlace\(\)/);
  assert.equal(/\brender\(\)/.test(dragMoveBlock), false, "onDragMove must NOT call render() mid-drag");
});

test("UI regression: shareUrl drains CompressionStream concurrently (no Chromium backpressure deadlock) and 1-drag Undo keeps Redo reachable", async () => {
  // Verify shareUrl.ts initiates reader drain concurrently with writer.write/close
  const shareSrc = readFileSync(join(here, "../src/ui/shareUrl.ts"), "utf8");
  const compBlock = shareSrc.slice(
    shareSrc.indexOf("async function compressDeflateRaw"),
    shareSrc.indexOf("export async function decompressDeflateRawBounded"),
  );
  assert.equal(/await\s+writer\.close\(\)/.test(compBlock), false, "compressDeflateRaw must not await writer.close() before reading");
  assert.match(compBlock, /cs\.readable\.getReader\(\)/);

  // End-to-end encodePlanToFragment works cleanly
  const ctx = makeCtx();
  const bundle = stateToPlanBundle(ctx.s, ctx.asOf, [], false);
  const encoded = await encodePlanToFragment(bundle);
  assert.equal(encoded.kind, "ok");
  assert.ok(encoded.fragment.startsWith("#plan=v1."));

  // After 1 drag + Undo, banner stays rendered so Redo remains clickable
  const wi = createWhatIfState(ctx.s, ctx.asOf, "day");
  wi.session.beginScrub("filing");
  wi.session.previewDrag("filing", "2027-01-15", { offices: ["US"], filingRoute: "direct", data });
  wi.session.endScrub();
  assert.equal(wi.session.undo(), true);
  assert.equal(wi.session.isWhatIfActive, false);
  assert.equal(wi.session.canRedo, true);
  const bannerHtml = renderWhatIfBanner(wi);
  assert.match(bannerHtml, /data-act="whatif-redo"/);
  assert.equal(/data-act="whatif-redo" disabled/.test(bannerHtml), false);
});

test("UI regression: frozen-layout 1:1 drag math, Grant leftward direction, and default Linked Grant detach + Re-link", () => {
  const ctx = makeCtx("2026-12-13");
  ctx.s.directFiling = { on: true, value: "2026-12-13" };
  ctx.s.grant = { on: true, value: "2029-12-13" };
  ctx.s.dateSpecs = undefined; // Test default hydration
  const freshDefault = defaultState();
  assert.equal(freshDefault.dateSpecs?.grant?.mode, "Linked", "defaultState must link Grant to filing + 3 yr");
  assert.equal(freshDefault.dateSpecs?.grant?.offsetValue, 3);
  assert.equal(freshDefault.dateSpecs?.grant?.offsetUnit, "yr");

  const items = allItems(ctx);
  const rendered = renderInteractiveTimeline(ctx, items);
  assert.ok(rendered.layout);
  const layout = rendered.layout;
  const filingGuide = layout.userDateGuides.find((g) => g.id === "user.date.filing")!;
  const grantGuide = layout.userDateGuides.find((g) => g.id === "user.date.grant")!;
  assert.ok(filingGuide && grantGuide);

  // Simulate grabbing the middle of the wide Direct Filing pill (+85px right of the star) and dragging +100px right
  const frozenFiling: FrozenDragLayout = {
    layout,
    minEpochDay: layout.startDay,
    maxEpochDay: layout.startDay + Math.round(layout.totalTimelineDays),
    originDay: layout.originDay,
    plotWidth: layout.plotWidth,
    scaleX: 1,
    startClientX: 100 + filingGuide.x + 85,
    startScrollLeft: 0,
    startHandleX: filingGuide.x,
  };
  const svgMove = computeDraggedSvgX(frozenFiling, frozenFiling.startClientX + 100, 0);
  assert.ok(Math.abs(svgMove.deltaSvgX - 100) < 1e-9, `Delta SVG X must equal +100px regardless of pill grab offset (got ${svgMove.deltaSvgX})`);
  const movedFilingISO = computeDraggedISOFromFrozenLayout(frozenFiling, frozenFiling.startClientX + 100, 0);
  const fp = parseDate(movedFilingISO)!;
  const newFilingX = xForDayInLayout(epochDays(fp[0], fp[1], fp[2]), layout);
  assert.ok(
    Math.abs(newFilingX - (filingGuide.x + 100)) <= 1.5,
    `Direct Filing handle must move ~100px (moved ${(newFilingX - filingGuide.x).toFixed(1)}px)`,
  );

  // Edge auto-scroll +120px advances SVG X by exact +120px
  const autoScrollMove = computeDraggedSvgX(frozenFiling, frozenFiling.startClientX + 100, 120);
  assert.ok(Math.abs(autoScrollMove.deltaSvgX - 220) < 1e-9);

  // Simulate grabbing the center of Grant pill (+70px right of star) and dragging -60px LEFT -> MUST move EARLIER!
  const frozenGrant: FrozenDragLayout = {
    layout,
    minEpochDay: layout.startDay,
    maxEpochDay: layout.startDay + Math.round(layout.totalTimelineDays),
    originDay: layout.originDay,
    plotWidth: layout.plotWidth,
    scaleX: 1,
    startClientX: 100 + grantGuide.x + 70,
    startScrollLeft: 0,
    startHandleX: grantGuide.x,
  };
  const movedGrantISO = computeDraggedISOFromFrozenLayout(frozenGrant, frozenGrant.startClientX - 60, 0);
  const grantDeltaDays = daysBetween("2029-12-13", movedGrantISO)!;
  assert.ok(grantDeltaDays < -100, `Dragging Grant -60px left must move earlier (got ${grantDeltaDays}d -> ${movedGrantISO})`);
  const gp = parseDate(movedGrantISO)!;
  const newGrantX = xForDayInLayout(epochDays(gp[0], gp[1], gp[2]), layout);
  assert.ok(
    Math.abs(newGrantX - (grantGuide.x - 60)) <= 1.5,
    `Grant handle must move ~-60px (moved ${(newGrantX - grantGuide.x).toFixed(1)}px)`,
  );

  // Default Linked Grant detaches on arbitrary drag and exposes 1-click Re-link button in What-If banner
  const wi = createWhatIfState(freshDefault, "2026-12-13", "day");
  wi.session.beginScrub("grant");
  const detDelta = wi.session.previewDrag("grant", movedGrantISO, { offices: ["US", "CA", "EP"], filingRoute: "direct", data });
  assert.ok(detDelta.detachment, "Dragging default Linked Grant must emit detachment");
  wi.lastDetachment = detDelta.detachment;
  wi.session.endScrub();
  const banner = renderWhatIfBanner(wi);
  assert.match(banner, /data-act="whatif-relink"/, "What-If banner must expose 1-click Re-link button after Grant detach");
});

test("UI regression: zero vertical layout jump, anti-overlap, 20yr full width, and clear Cost Delta wording", () => {
  const ctx = makeCtx("2026-12-13");
  ctx.s.directFiling = { on: true, value: "2026-12-13" };
  ctx.s.grant = { on: true, value: "2026-12-20" }; // Close enough to collide horizontally with Direct Filing pill
  ctx.s.open.tlSpan = "240"; // 20yr
  ctx.timelineViewportWidth = 1002;
  ctx.timelinePanOffsetDays = 120; // After background drag

  const items = allItems(ctx);
  const rendered = renderInteractiveTimeline(ctx, items);
  assert.ok(rendered.layout);
  // Canvas wrapper MUST precede What-If slot so activating What-If causes 0px vertical SVG shift
  assert.ok(
    rendered.html.indexOf('data-tl-canvas-wrap="1"') < rendered.html.indexOf('data-tl-whatif-slot="1"'),
    "Timeline SVG canvas must render above the What-If banner slot",
  );
  // 20yr SVG spans at least container width (1002px) even after panOffsetDays != 0
  assert.ok(rendered.layout.plotWidth >= 1002, `Expected 20yr plotWidth >= 1002, got ${rendered.layout.plotWidth}`);

  // Close user-date pills vertically stagger into distinct lanes (0 and 1)
  const filingGuide = rendered.layout.userDateGuides.find((g) => g.id === "user.date.filing")!;
  const grantGuide = rendered.layout.userDateGuides.find((g) => g.id === "user.date.grant")!;
  assert.notEqual(filingGuide.lane, grantGuide.lane, "Colliding user-date grab pills must stagger into separate lanes");

  // Clear Cost Delta wording
  const wi = createWhatIfState(ctx.s, ctx.asOf, "day");
  wi.diff = {
    baselineDates: {},
    candidateDates: {},
    targetCurrency: "CAD",
    targetMinorUnitsPerMajor: 100,
    grandTotalDeltaMinor: -111399,
    officeDeltasMinor: {},
    deadlineChanges: [],
    cliffCrossings: [],
    anomalies: [],
  };
  assert.equal(formatCostDeltaLabel(wi)?.text, "Saves CAD 1,113.99");
  wi.diff.grandTotalDeltaMinor = 111399;
  assert.equal(formatCostDeltaLabel(wi)?.text, "+CAD 1,113.99");
  wi.diff.grandTotalDeltaMinor = 0;
  assert.equal(formatCostDeltaLabel(wi)?.text, "No cost change");
  wi.diff = undefined;
  wi.costUnavailableReason = "Fix date order";
  assert.equal(formatCostDeltaLabel(wi)?.text, "Fix date order");
});

test("UI regression: modal a11y, Escape/Cmd+Enter/Undo delete, role-neutral deadlines, and .ics past-due toggle", () => {
  // 1. index.html modal a11y + mobile wrap
  const html = readFileSync(join(here, "../index.html"), "utf8");
  assert.match(html, /id="pf-dialog"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /class="pf-right pf-row pf-wrap"/);

  // 2. main.ts keyboard trap, Escape cancel, Cmd/Ctrl+Enter submit
  const mainSrc = readFileSync(join(here, "../src/ui/main.ts"), "utf8");
  assert.match(mainSrc, /handleDialogInlineEscape/);
  assert.match(mainSrc, /ev\.metaKey \|\| ev\.ctrlKey/);
  assert.match(mainSrc, /ev\.key === "Tab"/);
  assert.match(mainSrc, /case "ann-undo-delete":/);

  // 3. Unlabeled sidebar checkbox now labeled
  const ctx = makeCtx("2026-12-13");
  const sidebarHtml = renderSidebar(ctx);
  assert.match(sidebarHtml, /disabled aria-label="Priority Date \(Matches Direct Filing Date\)"/);

  // 4. Role-neutral deadlines & grace text (zero "patent counsel" / "Counsel Advice Critical", including All Offices grace rules)
  ctx.s.mode = "deadlines";
  ctx.s.dlView = "list";
  const dlHtml = renderDeadlines(ctx);
  ctx.cat.graceRules = data.gracePeriods.rules as unknown as Catalog["graceRules"];
  ctx.s.open.graceAll = true;
  const graceHtml = renderGrace(ctx);
  assert.equal(/patent counsel/i.test(dlHtml), false, "renderDeadlines must not render 'patent counsel'");
  assert.equal(/counsel advice critical/i.test(dlHtml), false, "renderDeadlines must not render 'Counsel Advice Critical'");
  assert.equal(/patent counsel/i.test(graceHtml), false, "renderGrace(graceAll=true) must not render 'patent counsel'");
  assert.match(graceHtml, /Ukrainian patent professionals/, "Demonym + patent counsel must read grammatically");
  assert.equal(
    roleNeutralDeadlinesText("Confirm with qualified patent counsel."),
    "Confirm with a qualified patent professional.",
  );
  assert.equal(
    roleNeutralDeadlinesText("Get advice from patent counsel promptly."),
    "Get advice from a qualified patent professional promptly.",
  );
  assert.equal(
    roleNeutralDeadlinesText("Confirm with Canadian patent counsel."),
    "Confirm with Canadian patent professionals.",
  );

  // 5. Delete Undo restores shared note and reverts added tombstone
  const shared = createAnnotationRecord({
    id: "ann_shared_1",
    anchor: "general:plan",
    body: "Shared budget note",
    visibility: "shared",
    status: "open",
    nowISO: "2026-12-13T10:00:00Z",
  });
  const priv = createAnnotationRecord({
    id: "ann_priv_1",
    anchor: "fee:US",
    body: "Private scratch note",
    visibility: "private",
    status: "open",
    nowISO: "2026-12-13T10:01:00Z",
  });
  const delShared = deleteAnnotationWithTombstone([shared, priv], [], "ann_shared_1", "2026-12-13T10:05:00Z");
  assert.equal(delShared.annotations.length, 1);
  assert.equal(delShared.deletedIds.length, 1);
  assert.equal(delShared.deletedIds[0].id, "ann_shared_1");
  assert.ok(delShared.undo);

  const dlg = defaultAnnotationsDialogState();
  dlg.lastDeleted = delShared.undo;
  const modalHtml = renderAnnotationsDialog({ ...ctx.s, annotations: delShared.annotations }, dlg);
  assert.match(modalHtml, /data-testid="ann-undo-toast"/);
  assert.match(modalHtml, /data-act="ann-undo-delete"/);

  const restored = restoreDeletedAnnotation(delShared.annotations, delShared.deletedIds, delShared.undo);
  assert.equal(restored.annotations.length, 2);
  assert.equal(restored.annotations[0].id, "ann_shared_1", "Restored note returns to original index");
  assert.equal(restored.deletedIds.length, 0, "Undo must revert the added deletedIds tombstone");

  // 6. .ics past-due UI toggle (default unchecked omits past-due; checked includes past-due)
  const sumDlg = defaultSummaryDialogState();
  assert.equal(sumDlg.includePastDueICS, false, "Past-due .ics UI toggle defaults to unchecked");
  const pastState = { ...ctx.s, directFiling: { on: true, value: "2024-01-15" } };
  const dlReport = computeDeadlines(deadlineParams(pastState, "2026-12-13", {}, epMembership) as never, data);
  const sumHtml = renderSummaryDialog(sumDlg, { deadlines: dlReport }, "2026-12-13");
  assert.match(sumHtml, /data-act="sum-ics-pastdue"/);
  assert.match(sumHtml, /Include past-due deadlines/);
  const icsWithoutPast = buildCalendarICS(dlReport, "2026-12-13", { includePastDue: false });
  const icsWithPast = buildCalendarICS(dlReport, "2026-12-13", { includePastDue: true });
  const pastCount = dlReport.milestones.filter((m) => m.isPastDue).length;
  assert.ok(pastCount > 0, "Past-filed plan should have at least one past-due event to verify toggle");
  const countEvents = (ics: string) => (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  assert.equal(
    countEvents(icsWithPast) - countEvents(icsWithoutPast),
    pastCount,
    "Toggling includePastDue must add/remove exact past-due milestone count",
  );
});

test("UI regression: fullscreen toggle, ARIA attributes, Escape precedence, and layout cleanup", async () => {
  // 1. Markup, CSS, and main.ts wiring checks
  const html = readFileSync(join(here, "../index.html"), "utf8");
  assert.match(html, /id="pf-fullscreen"/);
  assert.match(html, /data-act="fullscreen-toggle"/);
  assert.match(html, /data-testid="pf-fullscreen-btn"/);
  assert.match(html, /aria-label="Expand to full screen"/);
  assert.match(html, /aria-pressed="false"/);
  assert.match(html, /pf-fs-icon-expand/);
  assert.match(html, /pf-fs-icon-compress/);

  const css = readFileSync(join(here, "../src/ui/style.css"), "utf8");
  assert.match(css, /html\.pf-fullscreen\s+#pf-app/);
  assert.match(css, /\.pf-dialog\s*\{\s*z-index:\s*1000/);
  assert.match(css, /html\.pf-fullscreen\s+#pf-app\s*\{\s*position:\s*static\s*!important/);

  const mainSrc = readFileSync(join(here, "../src/ui/main.ts"), "utf8");
  assert.match(mainSrc, /case "fullscreen-toggle":/);
  assert.match(mainSrc, /syncViewportMeasurements/);
  assert.match(mainSrc, /if \(dialog\.open \|\| anyOtherDialogOpen\) return;/);

  // Helper to build lightweight mock DOM for controller testing
  function makeMockEnv(mode: "native" | "reject" | "unsupported") {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const labelEl = { textContent: FULLSCREEN_LABEL_ENTER as string | null };
    const docListeners = new Map<string, Set<() => void>>();
    const btnListeners = new Map<string, Set<() => void>>();
    const appEl = { scrollTop: 0 };
    const layoutEvents: boolean[] = [];

    const doc: FullscreenDocumentLike & { emitFullscreenChange(): void } = {
      fullscreenElement: null,
      documentElement: {
        classList: {
          add: (t) => void classes.add(t),
          remove: (t) => void classes.delete(t),
          toggle: (t, force) => {
            const on = force !== undefined ? force : !classes.has(t);
            if (on) classes.add(t);
            else classes.delete(t);
            return on;
          },
          contains: (t) => classes.has(t),
        },
        requestFullscreen:
          mode === "unsupported"
            ? undefined
            : () => {
                if (mode === "reject") return Promise.reject(new Error("blocked"));
                doc.fullscreenElement = {} as Element;
                return Promise.resolve();
              },
      },
      exitFullscreen: () => {
        doc.fullscreenElement = null;
        return Promise.resolve();
      },
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type, fn) => {
        docListeners.get(type)?.delete(fn);
      },
      emitFullscreenChange: () => {
        docListeners.get("fullscreenchange")?.forEach((fn) => fn());
      },
    };

    const button: FullscreenButtonLike = {
      title: FULLSCREEN_TIP_ENTER,
      setAttribute: (name, value) => void attrs.set(name, value),
      querySelector: (sel) => (sel === ".pf-fs-label" ? labelEl : null),
      addEventListener: (type, fn) => {
        if (!btnListeners.has(type)) btnListeners.set(type, new Set());
        btnListeners.get(type)!.add(fn);
      },
      removeEventListener: (type, fn) => {
        btnListeners.get(type)?.delete(fn);
      },
    };

    const ctrl = createFullscreenController({
      doc,
      button,
      appEl,
      onLayoutChange: (active) => layoutEvents.push(active),
    });

    return { classes, attrs, labelEl, doc, button, appEl, layoutEvents, ctrl, docListeners, btnListeners };
  }

  // 2. Native Fullscreen API toggle + ARIA updates + browser fullscreenchange exit sync
  const nativeEnv = makeMockEnv("native");
  assert.equal(nativeEnv.ctrl.isActive(), false);
  assert.equal(nativeEnv.attrs.get("aria-pressed"), "false");
  assert.equal(nativeEnv.attrs.get("aria-label"), FULLSCREEN_TIP_ENTER);
  assert.equal(nativeEnv.labelEl.textContent, FULLSCREEN_LABEL_ENTER);

  nativeEnv.ctrl.toggle();
  await Promise.resolve();
  assert.equal(nativeEnv.ctrl.isActive(), true);
  assert.equal(nativeEnv.classes.has(FULLSCREEN_CLASS), true);
  assert.equal(nativeEnv.attrs.get("aria-pressed"), "true");
  assert.equal(nativeEnv.attrs.get("aria-label"), FULLSCREEN_TIP_EXIT);
  assert.equal(nativeEnv.button.title, FULLSCREEN_TIP_EXIT);
  assert.equal(nativeEnv.labelEl.textContent, FULLSCREEN_LABEL_EXIT);
  assert.deepEqual(nativeEnv.layoutEvents, [true]);

  // Simulate user exiting native fullscreen via browser UI (fullscreenchange with null)
  nativeEnv.appEl.scrollTop = 240;
  nativeEnv.doc.fullscreenElement = null;
  nativeEnv.doc.emitFullscreenChange();
  assert.equal(nativeEnv.ctrl.isActive(), false);
  assert.equal(nativeEnv.classes.has(FULLSCREEN_CLASS), false);
  assert.equal(nativeEnv.attrs.get("aria-pressed"), "false");
  assert.equal(nativeEnv.labelEl.textContent, FULLSCREEN_LABEL_ENTER);
  assert.equal(nativeEnv.appEl.scrollTop, 0, "Exiting fullscreen must clean up container scrollTop");
  assert.deepEqual(nativeEnv.layoutEvents, [true, false]);

  // 3. CSS viewport-fill fallback when requestFullscreen rejects (e.g. restricted iframe / headless)
  const rejectEnv = makeMockEnv("reject");
  rejectEnv.ctrl.toggle();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(rejectEnv.ctrl.isActive(), true);
  assert.equal(rejectEnv.classes.has(FULLSCREEN_CLASS), true);
  assert.equal(rejectEnv.attrs.get("aria-pressed"), "true");
  assert.deepEqual(rejectEnv.layoutEvents, [true]);

  // 4. Escape precedence: modal / inline edit / popover / defaultPrevented MUST block exiting fullscreen
  assert.equal(shouldEscapeExitFullscreen(true, { dialogOpen: true, hasOpenPopover: false }), false);
  assert.equal(shouldEscapeExitFullscreen(true, { dialogOpen: false, inlineEditActive: true, hasOpenPopover: false }), false);
  assert.equal(shouldEscapeExitFullscreen(true, { dialogOpen: false, hasOpenPopover: true }), false);
  assert.equal(shouldEscapeExitFullscreen(true, { dialogOpen: false, hasOpenPopover: false, defaultPrevented: true }), false);
  assert.equal(shouldEscapeExitFullscreen(false, { dialogOpen: false, hasOpenPopover: false }), false);

  assert.equal(rejectEnv.ctrl.handleEscape({ dialogOpen: true, hasOpenPopover: false }), false);
  assert.equal(rejectEnv.ctrl.isActive(), true, "Escape while modal is open must NOT exit fullscreen");
  assert.equal(rejectEnv.ctrl.handleEscape({ dialogOpen: false, inlineEditActive: true, hasOpenPopover: false }), false);
  assert.equal(rejectEnv.ctrl.isActive(), true, "Escape during inline edit must NOT exit fullscreen");
  assert.equal(rejectEnv.ctrl.handleEscape({ dialogOpen: false, hasOpenPopover: true }), false);
  assert.equal(rejectEnv.ctrl.isActive(), true, "Escape while popover is open must NOT exit fullscreen");

  // Once modal, inline edit, and popovers are closed, Escape cleanly exits fullscreen
  assert.equal(rejectEnv.ctrl.handleEscape({ dialogOpen: false, hasOpenPopover: false }), true);
  assert.equal(rejectEnv.ctrl.isActive(), false);
  assert.equal(rejectEnv.classes.has(FULLSCREEN_CLASS), false);
  assert.equal(rejectEnv.attrs.get("aria-pressed"), "false");
  assert.deepEqual(rejectEnv.layoutEvents, [true, false]);

  // 5. Unsupported Fullscreen API fallback + destroy() listener & layout cleanup
  const fallbackEnv = makeMockEnv("unsupported");
  fallbackEnv.ctrl.enter();
  fallbackEnv.appEl.scrollTop = 128;
  assert.equal(fallbackEnv.ctrl.isActive(), true);
  assert.equal(fallbackEnv.classes.has(FULLSCREEN_CLASS), true);
  fallbackEnv.ctrl.destroy();
  assert.equal(fallbackEnv.ctrl.isActive(), false);
  assert.equal(fallbackEnv.classes.has(FULLSCREEN_CLASS), false);
  assert.equal(fallbackEnv.appEl.scrollTop, 0);
  assert.equal(fallbackEnv.docListeners.get("fullscreenchange")?.size ?? 0, 0);
  assert.equal(fallbackEnv.btnListeners.get("click")?.size ?? 0, 0);
});
