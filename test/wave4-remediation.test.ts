// Wave 4 regression & acceptance tests (W4-M4) covering:
// - UX-04: jump-results switches out of Full settings/mobile Settings view to reveal #pf-main and focuses
//          #pf-results-heading; jump-settings restores view & focus to #pf-sidebar.
// - UX-07: interactive <svg> uses role="group" inside role="region" (never role="img"), sliders carry
//          numeric aria-valuemin/aria-valuemax/aria-valuenow, and timeline-a11y-controls renders
//          date/step/revert controls that update What-If dates and preserve focus.
// - Workflow Upgrades #1-#4: #pf-identity-bar, "Default assumptions", expandable Examples chooser,
//          "Resolve N missing rates", < 768 px Settings | Results CSS/toggle, Recorded Events /
//          Projected Deadlines / What-If Simulations + row-driver-holiday + "Mark official exam fee paid",
//          and distinct "Prepare Share-Safe copy" vs "Save full backup" + export-scope-summary.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

import * as engine from "../src/engine/index.ts";
import { addDays as addDaysEngine } from "../src/engine/dates.ts";
import { defaultAnnotationsDialogState, renderAnnotationsDialog } from "../src/ui/annotations.ts";
import { officeLabel, officeName, type Catalog, type Ctx } from "../src/ui/ctx.ts";
import { addMonths, isDate, isPlausibleDate, prettyDate } from "../src/ui/dates.ts";
import { renderDeadlines, visibleItems } from "../src/ui/deadlines.ts";
import { renderFees } from "../src/ui/fees.ts";
import { esc, escUi } from "../src/ui/html.ts";
import { formatMinor } from "../src/ui/money.ts";
import { countEdits } from "../src/ui/rules.ts";
import { renderSidebar } from "../src/ui/sidebar.ts";
import * as uiState from "../src/ui/state.ts";
import { defaultSummaryDialogState, renderSummaryDialog } from "../src/ui/summary.ts";
import { createWhatIfState, renderInteractiveTimeline } from "../src/ui/timelineCanvas.ts";
import type { FeeSourceEntry, PlanReport, DeadlinesReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, "..");
const dataDir = join(rootDir, "public/data");
const data = await engine.loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const epMembership = engine.buildEPMembership(data.officialReferences);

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
    eventTypes: data.deadlineRules.eventTypes ?? [],
    dataAsOf: "2026-12-22",
  };
}

class FakeClassList {
  private set = new Set<string>();
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  id: string;
  innerHTML = "";
  className = "";
  hidden = false;
  classList = new FakeClassList();
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  parentElement: FakeParent | null = null;
  focusedCount = 0;
  scrolledCount = 0;
  constructor(id = "") {
    this.id = id;
  }
  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }
  setAttribute(name: string, val: string): void {
    this.attributes[name] = val;
  }
  getAttribute(name: string): string | undefined {
    return this.attributes[name];
  }
  closest() {
    return null;
  }
  getBoundingClientRect() {
    return { top: 240, height: 32 };
  }
  scrollIntoView() {
    this.scrolledCount += 1;
  }
  focus() {
    this.focusedCount += 1;
    this.onFocus?.();
  }
  onFocus?: () => void;
}

class FakeParent {
  children: FakeElement[] = [];
  insertBefore(newNode: FakeElement, refNode: FakeElement | null): FakeElement {
    newNode.parentElement = this;
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    if (idx >= 0) this.children.splice(idx, 0, newNode);
    else this.children.push(newNode);
    return newNode;
  }
}

function createWave4Harness(s: uiState.State) {
  const mainSourceText = readFileSync(join(rootDir, "src/ui/main.ts"), "utf8");
  const srcFile = ts.createSourceFile("main.ts", mainSourceText, ts.ScriptTarget.Latest, true);
  const targetNames = [
    "SCENARIO_PILLS",
    "syncChromeAndSlots",
    "snapshotUI",
    "restoreUI",
    "renderToastSlot",
    "act",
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

  const cat = makeCatalog();
  const plan = engine.planFees(
    uiState.planParams(s, "2026-12-22", {}, cat.epMembership) as never,
    data,
  ) as unknown as PlanReport;
  const dl = engine.computeDeadlines(
    uiState.deadlineParams(s, "2026-12-22", cat.epMembership) as never,
    data,
  ) as unknown as DeadlinesReport;

  const ctx: Ctx = {
    s,
    cat,
    asOf: "2026-12-22",
    fx: { fetched: {}, errors: {}, loading: false },
    rates: {},
    plan,
    dl,
    compare: { rows: [], stale: false, saved: [] },
    shareSafeExport: true,
  };

  const parentEl = new FakeParent();
  const restoreSlotEl = new FakeElement("pf-restore-slot");
  const scenariosSlotEl = new FakeElement("pf-scenarios-slot");
  const layoutEl = new FakeElement("pf-layout");
  const toastWrapEl = new FakeElement("pf-toast-wrap");
  parentEl.insertBefore(restoreSlotEl, null);
  parentEl.insertBefore(scenariosSlotEl, null);
  parentEl.insertBefore(layoutEl, null);

  const headingEl = new FakeElement("pf-results-heading");
  const settingTargetEl = new FakeElement("pf-sidebar-setting");
  const mainEl = new FakeElement("pf-main");
  const revealBtn = new FakeElement("pf-examples-reveal");
  const mobileBtns = [
    Object.assign(new FakeElement(), { dataset: { act: "mobile-view", v: "settings" } }),
    Object.assign(new FakeElement(), { dataset: { act: "mobile-view", v: "results" } }),
  ];
  const settingsLayoutBtns = [
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "sidebar" } }),
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "full" } }),
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "off" } }),
  ];

  const dynamicEls = new Map<string, FakeElement>();
  const windowScrolls: number[] = [];
  let diffComputedCount = 0;
  let documentActiveEl: FakeElement = settingTargetEl;
  const bodyEl = new FakeElement("body");
  settingTargetEl.onFocus = () => {
    documentActiveEl = settingTargetEl;
  };
  headingEl.onFocus = () => {
    documentActiveEl = headingEl;
  };

  let mainRenderedHTML = "";
  const makeControlEl = (attrs: Record<string, string>) => {
    const el = new FakeElement();
    el.dataset = { ...attrs };
    el.onFocus = () => {
      documentActiveEl = el;
    };
    return el;
  };
  let mainControlMap = new Map<string, FakeElement>();
  const rebuildMainControls = () => {
    mainRenderedHTML = ctx.s.mode === "deadlines" && ctx.s.dlView === "timeline"
      ? renderInteractiveTimeline(ctx, visibleItems(ctx).items, ctx.whatIf).html
      : "";
    mainControlMap = new Map();
    const candidates: [string, Record<string, string>][] = [
      ['#pf-main [data-act="tl-a11y-step"][data-k="filing"][data-v="1"]', { act: "tl-a11y-step", k: "filing", v: "1" }],
      ['[data-act="tl-a11y-step"][data-k="filing"][data-v="1"]', { act: "tl-a11y-step", k: "filing", v: "1" }],
      ['#pf-main [data-act="tl-a11y-date"][data-k="filing"]', { act: "tl-a11y-date", k: "filing" }],
      ['[data-act="tl-a11y-date"][data-k="filing"]', { act: "tl-a11y-date", k: "filing" }],
      ['#pf-main [data-act="tl-a11y-reset"][data-k="filing"]', { act: "tl-a11y-reset", k: "filing" }],
      ['[data-act="tl-a11y-reset"][data-k="filing"]', { act: "tl-a11y-reset", k: "filing" }],
      ['#pf-main [data-act="tl-a11y-marker-date"][data-v="m-custom"]', { act: "tl-a11y-marker-date", v: "m-custom" }],
      ['[data-act="tl-a11y-marker-date"][data-v="m-custom"]', { act: "tl-a11y-marker-date", v: "m-custom" }],
      ['#pf-main [data-act="tl-a11y-reset"][data-marker-id="m-custom"]', { act: "tl-a11y-reset", markerId: "m-custom" }],
      ['[data-act="tl-a11y-reset"][data-marker-id="m-custom"]', { act: "tl-a11y-reset", markerId: "m-custom" }],
    ];
    for (const [sel, attrs] of candidates) {
      const present = Object.entries(attrs).every(([k, val]) => {
        const attrName = k === "markerId" ? "data-marker-id" : `data-${k}`;
        return mainRenderedHTML.includes(`${attrName}="${val}"`);
      });
      if (present) {
        const key = JSON.stringify(attrs);
        const existing = [...mainControlMap.values()].find((v) => JSON.stringify(v.dataset) === key);
        mainControlMap.set(sel, existing ?? makeControlEl(attrs));
      }
    }
  };
  rebuildMainControls();

  const mainElProxy = Object.assign(mainEl, {
    contains: (node: unknown) => {
      if (node === mainEl) return true;
      for (const el of mainControlMap.values()) {
        if (el === node) return true;
      }
      return false;
    },
    querySelector: (sel: string) => mainControlMap.get(sel) ?? null,
  });

  const env: Record<string, unknown> = {
    ...uiState,
    ...engine,
    ctx,
    engine: data,
    structuredClone,
    esc,
    escUi,
    countEdits,
    formatMinor,
    prettyDate,
    isDate,
    isPlausibleDate,
    addDaysEngine,
    addMonths,
    createWhatIfState,
    officeLabel,
    officeName,
    visibleItems,
    defaultSummaryDialogState,
    defaultAnnotationsDialogState,
    summaryDlg: defaultSummaryDialogState(),
    annDlg: defaultAnnotationsDialogState(),
    previousPlanRecovery: undefined,
    pendingFocusTarget: null,
    lastRenderedToastKey: "",
    lastSavedStateJSON: "saved",
    lastSavedAtLabel: "10:15",
    lastEditedSettingSelector: '[data-act="target"]',
    renamingPlanActive: false,
    CSS: { escape: (raw: string) => raw.replace(/["\\]/g, "\\$&") },
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    stickyBarEl: undefined,
    layoutEl,
    restoreSlotEl,
    scenariosSlotEl,
    toastWrapEl,
    mainEl: mainElProxy,
    dialog: { open: false, close: () => {} },
    root: {
      contains: (node: unknown) =>
        node === settingTargetEl || mainElProxy.contains(node),
      querySelector: (sel: string) => mainControlMap.get(sel) ?? null,
      querySelectorAll: () => [],
    },
    sidebarEl: {
      contains: (node: unknown) => node === settingTargetEl,
      querySelector: (sel: string) => (sel ? settingTargetEl : null),
    },
    window: {
      scrollY: 0,
      matchMedia: () => ({ matches: true }),
      scrollTo: (opts: { top?: number }) => {
        if (typeof opts?.top === "number") windowScrolls.push(opts.top);
      },
    },
    document: {
      body: bodyEl,
      get activeElement() {
        return documentActiveEl;
      },
      set activeElement(v: FakeElement) {
        documentActiveEl = v;
      },
      createElement: (tag: string) => {
        void tag;
        return new FakeElement();
      },
      getElementById: (id: string) => {
        if (id === "pf-identity-bar") {
          const found = parentEl.children.find((c) => c.id === "pf-identity-bar") ?? null;
          return found ?? dynamicEls.get(id) ?? null;
        }
        if (id === "pf-examples-reveal") return revealBtn;
        if (id === "pf-results-heading") return headingEl;
        if (id === "pf-main") return mainElProxy;
        if (id === "pf-mobile-bar" || id === "pf-sticky-bar") return new FakeElement(id);
        return null;
      },
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === '[data-act="settings-layout"]') return settingsLayoutBtns;
        if (sel === '[data-act="mobile-view"]') return mobileBtns;
        return [];
      },
    },
    computeWhatIfDiffNow: () => {
      diffComputedCount += 1;
    },
    syncViewportMeasurements: () => {},
    recompute: () => {},
    render: () => {
      const keep = (env.snapshotUI as () => unknown)();
      (env.syncChromeAndSlots as () => void)();
      const oldActive = documentActiveEl;
      rebuildMainControls();
      if ([...mainControlMap.values()].includes(oldActive) || oldActive === mainEl) {
        // Detach replaced DOM node: simulate browser fallback to body before restoreUI/focus runs
        documentActiveEl = bodyEl;
      }
      (env.restoreUI as (k: unknown) => void)(keep);
    },
    update: (mut: (st: uiState.State) => void) => mut(ctx.s),
    showToast: () => {},
    exportFile: () => true,
    exportPlanBundleAction: () => "",
    exportNotesFileAction: () => "",
    exportKind: () => {},
    openRulesEditor: () => {},
    buildSidebarSelector: () => '[data-act="target"]',
  };

  vm.runInNewContext(ts.transpile(extracted, { target: ts.ScriptTarget.ES2022 }), env);
  return {
    env,
    ctx,
    parentEl,
    layoutEl,
    headingEl,
    settingTargetEl,
    scenariosSlotEl,
    windowScrolls,
    bodyEl,
    getActiveElement: () => documentActiveEl,
    setActiveElement: (el: FakeElement) => {
      documentActiveEl = el;
    },
    findMainControl: (sel: string) => mainControlMap.get(sel) ?? null,
    getDiffComputedCount: () => diffComputedCount,
    syncChromeAndSlots: () => (env.syncChromeAndSlots as () => void)(),
    act: (actName: string, opts: { v?: string; k?: string; value?: string; markerId?: string } = {}) =>
      (env.act as (el: unknown, ev: unknown) => void)(
        {
          dataset: {
            act: actName,
            v: opts.v ?? "",
            k: opts.k ?? "",
            markerId: opts.markerId,
          },
          value: opts.value ?? "",
          checked: false,
        },
        {},
      ),
  };
}

test("UX-04: jump-results leaves Full settings, reveals #pf-main, focuses #pf-results-heading, and jump-settings restores #pf-sidebar focus", () => {
  const s = uiState.defaultState();
  s.offices = ["US", "EP"];
  s.open.settingsLayout = "full";
  s.open.mobileView = "settings";

  const h = createWave4Harness(s);
  h.syncChromeAndSlots();
  assert.equal(h.layoutEl.classList.contains("pf-settings-full"), true);
  assert.equal(h.layoutEl.classList.contains("pf-mobile-settings"), true);

  h.act("jump-results");
  assert.equal(h.ctx.s.open.settingsLayout, "sidebar");
  assert.equal(h.ctx.s.open.mobileView, "results");
  assert.equal(h.layoutEl.classList.contains("pf-settings-full"), false);
  assert.equal(h.layoutEl.classList.contains("pf-mobile-results"), true);
  assert.ok(h.windowScrolls.length >= 1, "jump-results should scroll to results heading");
  assert.equal(h.headingEl.focusedCount, 1, "#pf-results-heading must receive focus");

  h.act("jump-settings");
  assert.equal(h.ctx.s.open.mobileView, "settings");
  assert.equal(h.layoutEl.classList.contains("pf-mobile-settings"), true);
  assert.equal(h.settingTargetEl.focusedCount, 1, "jump-settings must restore focus to sidebar control");

  // Rendered Fees & Deadlines headings carry #pf-results-heading and back-to-settings-btn
  const feesHtml = renderFees(h.ctx);
  const dlHtml = renderDeadlines(h.ctx);
  assert.match(feesHtml, /id="pf-results-heading"[^>]*tabindex="-1"/);
  assert.match(feesHtml, /data-act="jump-settings"[^>]*data-testid="back-to-settings-btn"/);
  assert.match(dlHtml, /id="pf-results-heading"[^>]*tabindex="-1"/);
  assert.match(dlHtml, /data-act="jump-settings"[^>]*data-testid="back-to-settings-btn"/);
});

test("UX-07: Interactive SVG uses role=group inside role=region, numeric slider aria-value* bounds, and keyboard timeline-a11y-controls work cleanly", () => {
  const s = uiState.defaultState();
  s.mode = "deadlines";
  s.dlView = "timeline";
  s.offices = ["US", "EP"];
  s.directFiling = { mode: "Fixed", fixedDay: "2026-12-22", value: "2026-12-22", on: true };
  s.notes = [
    { id: "m-custom", title: "Board Gate", start: "2027-06-01", color: "#6366f1", note: "" },
  ];

  const h = createWave4Harness(s);
  const baseFiling = h.ctx.s.directFiling.value;
  const expectedNextDay = addDaysEngine(baseFiling, 1)!;
  const { items } = visibleItems(h.ctx);
  const rendered = renderInteractiveTimeline(h.ctx, items, h.ctx.whatIf);

  // Outer region wrapping role="group" <svg>, never role="img" on the interactive SVG
  assert.match(rendered.html, /<div[^>]*data-tl-canvas-wrap="1"[^>]*role="region"/);
  assert.match(rendered.html, /<svg[^>]*class="pf-tl-svg"[^>]*role="group"/);
  assert.doesNotMatch(rendered.html, /<svg[^>]*role="img"/);

  // Numeric slider ARIA bounds on handles
  assert.match(rendered.html, /role="slider"[^>]*aria-valuemin="-?\d+"[^>]*aria-valuemax="\d+"[^>]*aria-valuenow="-?\d+"/);

  // Companion keyboard/VoiceOver controls strip with date input & step buttons
  assert.match(rendered.html, /data-testid="timeline-a11y-controls"/);
  assert.match(rendered.html, /<input type="date"[^>]*data-act="tl-a11y-date"[^>]*data-k="filing"/);
  assert.match(rendered.html, /data-act="tl-a11y-step"[^>]*data-k="filing"[^>]*data-v="1"/);

  // Focus-restoration: focus stays on tl-a11y-step across re-render
  const stepBtnBefore = h.findMainControl('[data-act="tl-a11y-step"][data-k="filing"][data-v="1"]');
  assert.ok(stepBtnBefore);
  stepBtnBefore.focus();

  // Activating keyboard date input & step auto-starts What-If and shifts candidate date cleanly
  h.act("tl-a11y-step", { k: "filing", v: "1" });
  assert.ok(h.ctx.whatIf?.session.isWhatIfActive);
  assert.equal(h.ctx.whatIf?.session.resolveCurrentDates().filing, expectedNextDay);
  assert.ok(h.getDiffComputedCount() >= 1);
  assert.notEqual(h.getActiveElement(), h.bodyEl, "focus must not drop to document.body after tl-a11y-step");
  assert.equal(h.getActiveElement().dataset.act, "tl-a11y-step");
  assert.equal(h.getActiveElement().dataset.k, "filing");

  h.act("tl-a11y-date", { k: "filing", value: "2027-01-15" });
  assert.equal(h.ctx.whatIf?.session.resolveCurrentDates().filing, "2027-01-15");

  // Rendered timeline after What-If includes Revert control for shifted filing date
  const afterHtml = renderInteractiveTimeline(h.ctx, visibleItems(h.ctx).items, h.ctx.whatIf).html;
  assert.match(afterHtml, /data-act="tl-a11y-reset"[^>]*data-k="filing"/);

  // Focusing Revert button before tl-a11y-reset lands focus cleanly on [data-act="tl-a11y-date"][data-k="filing"]
  const resetBtn = h.findMainControl('[data-act="tl-a11y-reset"][data-k="filing"]');
  assert.ok(resetBtn);
  resetBtn.focus();
  h.act("tl-a11y-reset", { k: "filing" });
  const afterReset = h.ctx.whatIf?.session.resolveCurrentDates().filing;
  assert.equal(afterReset ?? baseFiling, baseFiling);
  assert.notEqual(h.getActiveElement(), h.bodyEl, "focus must not fall back to document.body on tl-a11y-reset");
  assert.equal(h.getActiveElement().dataset.act, "tl-a11y-date");
  assert.equal(h.getActiveElement().dataset.k, "filing");

  // Marker reset also lands focus cleanly on [data-act="tl-a11y-marker-date"][data-v="m-custom"]
  h.act("tl-a11y-step", { markerId: "m-custom", v: "1" });
  const markerResetBtn = h.findMainControl('[data-act="tl-a11y-reset"][data-marker-id="m-custom"]');
  assert.ok(markerResetBtn);
  markerResetBtn.focus();
  h.act("tl-a11y-reset", { markerId: "m-custom" });
  assert.notEqual(h.getActiveElement(), h.bodyEl);
  assert.equal(h.getActiveElement().dataset.act, "tl-a11y-marker-date");
  assert.equal(h.getActiveElement().dataset.v, "m-custom");
});

test("Workflow Upgrades #1-#4: identity bar, mobile decision-first layout, recorded/projected/what-if sections, exam fee label, and distinct export buttons", () => {
  const htmlDoc = readFileSync(join(rootDir, "index.html"), "utf8");
  const css = readFileSync(join(rootDir, "src/ui/style.css"), "utf8");

  // Mobile < 768 px Settings | Results switcher styles and toolbar control
  assert.match(css, /@media\s*\(\s*max-width:\s*767px\s*\)/);
  assert.match(css, /\.pf-mobile-view-seg/);
  assert.match(css, /\.pf-layout\.pf-mobile-settings\s+\.pf-main-col/);
  assert.match(css, /\.pf-layout\.pf-mobile-results:not\(\.pf-settings-full\)\s+\.pf-sidebar/);

  // Upgrade #1 & #2: Default assumptions on clean defaultState, plus identity bar & expandable Examples chooser
  const freshState = uiState.defaultState();
  const hFresh = createWave4Harness(freshState);
  hFresh.syncChromeAndSlots();
  const idBarFresh = hFresh.parentEl.children.find((c) => c.id === "pf-identity-bar");
  assert.ok(idBarFresh, "#pf-identity-bar should be mounted before #pf-layout");
  assert.match(idBarFresh.innerHTML, /Scratch plan/);
  assert.match(idBarFresh.innerHTML, /Saved on this device/);
  assert.match(idBarFresh.innerHTML, /Default assumptions/);
  assert.match(renderFees(hFresh.ctx), /data-testid="default-assumptions-pill"[^>]*>Default assumptions</);
  assert.match(hFresh.scenariosSlotEl.innerHTML, /data-testid="examples-chooser"/);
  assert.match(hFresh.scenariosSlotEl.innerHTML, /<details[^>]*class="pf-examples-chooser"/);

  // Missing FX rate action in identity bar & hero card when target lacks offline FX
  const s = uiState.defaultState();
  s.offices = ["US", "EP"];
  s.target = "JPY";
  s.mode = "fees";

  const h = createWave4Harness(s);
  h.syncChromeAndSlots();

  const idBar = h.parentEl.children.find((c) => c.id === "pf-identity-bar");
  assert.ok(idBar);
  assert.match(idBar.innerHTML, /Resolve \d+ missing rate/);

  const feesHtml = renderFees(h.ctx);
  assert.match(feesHtml, /data-testid="resolve-missing-fx-btn"[^>]*>Resolve \d+ missing rate/);

  // Upgrade #3: Deadlines Recorded Events / Projected Deadlines / What-If Simulations + row-driver-holiday
  h.ctx.s.mode = "deadlines";
  h.ctx.s.dlView = "list";
  h.ctx.s.offices = ["CA", "US"];
  h.ctx.s.attorney = true;
  h.ctx.s.officeExamRequest = { CA: "2026-12-23" };
  h.ctx.s.eventDates = { "us.oaMailed": "2027-01-15" };
  h.ctx.plan = engine.planFees(
    uiState.planParams(h.ctx.s, "2026-12-22", {}, h.ctx.cat.epMembership) as never,
    data,
  ) as unknown as PlanReport;
  h.ctx.dl = engine.computeDeadlines(
    uiState.deadlineParams(h.ctx.s, "2026-12-22", h.ctx.cat.epMembership) as never,
    data,
  ) as unknown as DeadlinesReport;
  h.act("tl-a11y-step", { k: "filing", v: "1" });
  const dlListHtml = renderDeadlines(h.ctx);
  assert.match(dlListHtml, /data-testid="recorded-events-section"/);
  const recMatch = dlListHtml.match(/data-testid="recorded-events-section"[\s\S]*?<\/section>/);
  assert.ok(recMatch, "recorded-events-section must render");
  assert.match(recMatch[0], /CA Examination Requested/);
  assert.match(dlListHtml, /data-testid="projected-deadlines-section"/);
  assert.match(dlListHtml, /data-testid="whatif-simulations-section"/);
  assert.match(dlListHtml, /data-testid="row-driver-holiday"/);

  // Sidebar: "Mark official exam fee paid" with official fee amount
  const sidebarHtml = renderSidebar(h.ctx);
  assert.match(sidebarHtml, /Mark official exam fee paid/);
  assert.match(sidebarHtml, /data-testid="exam-prof-separate"/);

  // Upgrade #4: Distinct "Prepare Share-Safe copy" vs "Save full backup" + export-scope-summary
  const sumDlg = defaultSummaryDialogState();
  const sumHtml = renderSummaryDialog(
    sumDlg,
    {
      plan: h.ctx.plan as unknown as engine.UnifiedFeePlanReport,
      deadlines: h.ctx.dl as unknown as engine.ProjectDeadlinesReport,
    },
    "2026-12-22",
    "",
  );
  assert.match(sumHtml, /data-testid="export-scope-summary"/);
  assert.match(sumHtml, /Prepare Share-Safe copy \(\.ptplan\.json\)/);
  assert.match(sumHtml, /Save full backup \(\.ptplan\.json\)/);

  const annDlg = defaultAnnotationsDialogState();
  const annHtml = renderAnnotationsDialog(h.ctx.s, annDlg);
  assert.match(annHtml, /Prepare Share-Safe copy/);
  assert.match(annHtml, /Save full backup/);

  // Ensure index.html remains untouched & clean (no leftover broken markup)
  assert.ok(htmlDoc.includes('id="pf-layout"'));
});
