// Wave 3 regression & acceptance tests (W3-M4) covering:
// - UX-03: #pf-restore-slot position & visibility across Sidebar/Full/Off layouts for storage conflict,
//          save error, and corrupt-backup recovery banners with accessible alert/status roles.
// - UX-06: lookUpFX race guard ignoring stale responses after planId/target change and preserving
//          manual FX overrides edited while an FX lookup is in flight.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

import * as engine from "../src/engine/index.ts";
import { officeLabel, officeName, type Catalog, type Ctx } from "../src/ui/ctx.ts";
import { esc } from "../src/ui/html.ts";
import { prettyDate } from "../src/ui/dates.ts";
import { visibleItems } from "../src/ui/deadlines.ts";
import { formatMinor } from "../src/ui/money.ts";
import { countEdits } from "../src/ui/rules.ts";
import * as uiState from "../src/ui/state.ts";
import { buildSummaryOutputForState, defaultSummaryDialogState } from "../src/ui/summary.ts";
import { defaultAnnotationsDialogState } from "../src/ui/annotations.ts";
import type { FeeSourceEntry } from "../src/ui/types.ts";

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
  hidden = false;
  classList = new FakeClassList();
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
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
}

function createWave3Harness(opts: {
  fetchImpl?: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  neededCurrencies?: string[];
  persistOk?: boolean;
} = {}) {
  const mainSourceText = readFileSync(join(rootDir, "src/ui/main.ts"), "utf8");
  const srcFile = ts.createSourceFile("main.ts", mainSourceText, ts.ScriptTarget.Latest, true);
  const targetNames = [
    "lookUpFX",
    "StaleFX",
    "fxInflight",
    "SCENARIO_PILLS",
    "syncChromeAndSlots",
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

  const s = uiState.defaultState();
  s.offices = ["US", "EP", "CA"];
  s.target = "CAD";

  const cat = makeCatalog();
  const ctx: Ctx = {
    s,
    cat,
    asOf: "2026-12-22",
    fx: { fetched: {}, errors: {}, loading: false },
    rates: {},
    compare: { rows: [], stale: false, saved: [] },
    shareSafeExport: true,
  };

  const layoutEl = new FakeElement("pf-layout");
  const restoreSlotEl = new FakeElement("pf-restore-slot");
  const scenariosSlotEl = new FakeElement("pf-scenarios-slot");
  const toastWrapEl = new FakeElement("pf-toast-wrap");
  const revealBtn = new FakeElement("pf-examples-reveal");
  const settingsLayoutBtns = [
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "sidebar" } }),
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "full" } }),
    Object.assign(new FakeElement(), { dataset: { act: "settings-layout", v: "off" } }),
  ];

  const toasts: string[] = [];
  let recomputeCount = 0;
  let renderCount = 0;
  const noop = () => {};

  const env: Record<string, unknown> = {
    ...uiState,
    ...engine,
    ctx,
    engine: data,
    structuredClone,
    esc,
    countEdits,
    formatMinor,
    prettyDate,
    officeLabel,
    officeName,
    visibleItems,
    defaultSummaryDialogState,
    defaultAnnotationsDialogState,
    summaryDlg: defaultSummaryDialogState(),
    annDlg: defaultAnnotationsDialogState(),
    previousPlanRecovery: undefined,
    lastRenderedToastKey: "",
    layoutEl,
    restoreSlotEl,
    scenariosSlotEl,
    toastWrapEl,
    dialog: { open: false, close: noop },
    sidebarEl: { querySelector: () => null },
    neededCurrencies: () => opts.neededCurrencies ?? ["USD", "EUR"],
    passExpired: noop,
    persistState: (st: uiState.State) => {
      if (opts.persistOk === false) {
        ctx.saveError = "QuotaExceededError: Storage limit exceeded";
        return false;
      }
      ctx.saveError = undefined;
      void st;
      return true;
    },
    fetch:
      opts.fetchImpl ??
      (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ rates: {}, errors: {} }),
      })),
    document: {
      getElementById: (id: string) => {
        if (id === "pf-examples-reveal") return revealBtn;
        if (id === "pf-session-expired") return null;
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === '[data-act="settings-layout"]') return settingsLayoutBtns;
        return [];
      },
    },
    recompute: () => {
      recomputeCount += 1;
    },
    render: () => {
      renderCount += 1;
      (env.syncChromeAndSlots as () => void)();
    },
    update: (mut: (st: uiState.State) => void) => {
      mut(ctx.s);
      (env.recompute as () => void)();
    },
    showToast: (msg: string) => toasts.push(msg),
    exportPlanBundleAction: noop,
    exportNotesFileAction: noop,
    exportFile: () => true,
    exportKind: noop,
    openRulesEditor: noop,
    captureUndoSnapshot: noop,
    clearTransientPlanBanners: noop,
    syncISAForRO: noop,
    reconcileEPStatesWithOffices: noop,
    loadState: () => uiState.defaultState(),
    lastSavedStateJSON: undefined,
    localStorage: { getItem: () => null },
    STORAGE_KEY: "benchwork.patentFees.v1",
    buildSummaryOutputForState,
    reportShareOrExportError: noop,
    download: noop,
  };

  vm.runInNewContext(ts.transpile(extracted, { target: ts.ScriptTarget.ES2022 }), env);
  return {
    env,
    ctx,
    layoutEl,
    restoreSlotEl,
    toasts,
    getRecomputeCount: () => recomputeCount,
    getRenderCount: () => renderCount,
    syncChromeAndSlots: () => (env.syncChromeAndSlots as () => void)(),
    lookUpFX: (force = false) => (env.lookUpFX as (f?: boolean) => Promise<Set<string>>)(force),
    act: (actName: string, v = "", checked = false) =>
      (env.act as (el: unknown, ev: unknown) => void)({ dataset: { act: actName, v }, checked }, {}),
  };
}

test("UX-03: #pf-restore-slot stays above #pf-layout and renders conflict, save error, and corrupt-backup banners across Sidebar/Full/Off", () => {
  const html = readFileSync(join(rootDir, "index.html"), "utf8");
  const restorePos = html.indexOf('<div id="pf-restore-slot"></div>');
  const layoutPos = html.indexOf('<div class="pf-layout" id="pf-layout">');
  assert.ok(restorePos > 0, "index.html should contain #pf-restore-slot");
  assert.ok(layoutPos > restorePos, "#pf-restore-slot must be mounted above #pf-layout");

  const css = readFileSync(join(rootDir, "src/ui/style.css"), "utf8");
  assert.match(css, /#pf-restore-slot:empty\s*\{\s*display:\s*none;\s*\}/);
  assert.doesNotMatch(css, /\.pf-settings-(full|off)[^}]*#pf-restore-slot/);

  const h = createWave3Harness({ persistOk: false });
  h.ctx.storageConflict = true;
  h.ctx.saveError = "QuotaExceededError";
  h.ctx.storageRecoveryRaw = "{corrupt-json";

  for (const mode of ["sidebar", "full", "off"] as const) {
    h.ctx.s.open.settingsLayout = mode;
    h.syncChromeAndSlots();

    assert.equal(h.layoutEl.classList.contains("pf-settings-full"), mode === "full");
    assert.equal(h.layoutEl.classList.contains("pf-settings-off"), mode === "off");
    assert.equal(h.restoreSlotEl.getAttribute("aria-live"), "polite");

    const htmlOut = h.restoreSlotEl.innerHTML;
    assert.ok(
      htmlOut.includes('role="alert" data-testid="storage-conflict-banner"') &&
        htmlOut.includes("Auto-save is paused:"),
      `storage conflict banner should render with role=alert in ${mode} layout`,
    );
    assert.ok(
      htmlOut.includes('role="alert" data-testid="storage-save-error-banner"') &&
        htmlOut.includes("Changes could not be saved in this browser:") &&
        htmlOut.includes('data-act="storage-retry-save"'),
      `save error banner + retry action should render with role=alert in ${mode} layout`,
    );
    assert.ok(
      htmlOut.includes('role="alert" data-testid="storage-recovery-banner"') &&
        htmlOut.includes("Download Corrupt Backup (.json)"),
      `corrupt-backup recovery banner should render with role=alert in ${mode} layout`,
    );
  }

  // Triggering retry save when storage remains failing keeps saveError visible
  h.act("storage-retry-save");
  assert.ok(h.ctx.saveError);
  assert.ok(h.restoreSlotEl.innerHTML.includes('data-testid="storage-save-error-banner"'));
});

test("UX-06: lookUpFX ignores stale responses after planId/target switch and preserves manual FX edited mid-flight", async () => {
  let resolveFetch!: (val: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
  const fetchCalls: string[] = [];
  const h = createWave3Harness({
    neededCurrencies: ["USD", "EUR"],
    fetchImpl: (url: string) => {
      fetchCalls.push(url);
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    },
  });

  const planAId = h.ctx.s.planId;
  h.ctx.s.target = "CAD";
  const inFlightA = h.lookUpFX(true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(h.ctx.fx.loading, true);

  // User switches to a different plan (different planId) while request A is in flight
  h.ctx.s.planId = "plan-B-switch";
  resolveFetch({
    ok: true,
    status: 200,
    json: async () => ({
      rates: {
        USD: { source: "boc", base: "USD", quote: "CAD", rate: 1.35, rateDate: "2026-12-22", kind: "live" },
      },
      errors: { EUR: "stale error from plan A" },
    }),
  });
  const resA = await inFlightA;
  assert.equal(resA.size, 0, "stale response from old planId must return empty succeeded set");
  assert.equal(h.ctx.fx.fetched.USD, undefined, "stale response must not populate ctx.fx.fetched for plan B");
  assert.equal(h.ctx.fx.errors.EUR, undefined, "stale errors must not leak into plan B");
  assert.notEqual(h.ctx.s.planId, planAId);

  // Now verify target change also rejects stale responses
  let resolveTargetFetch!: (val: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
  const hTarget = createWave3Harness({
    neededCurrencies: ["USD"],
    fetchImpl: () =>
      new Promise((resolve) => {
        resolveTargetFetch = resolve;
      }),
  });
  hTarget.ctx.s.target = "CAD";
  const inFlightTarget = hTarget.lookUpFX(true);
  hTarget.ctx.s.target = "GBP";
  resolveTargetFetch({
    ok: true,
    status: 200,
    json: async () => ({
      rates: {
        USD: { source: "boc", base: "USD", quote: "CAD", rate: 1.4, rateDate: "2026-12-22", kind: "live" },
      },
      errors: {},
    }),
  });
  const targetRes = await inFlightTarget;
  assert.equal(targetRes.size, 0);
  assert.equal(hTarget.ctx.fx.fetched.USD, undefined);

  // Verify fx-lookup preserves manual FX overrides edited while an FX request is in flight,
  // while still clearing untouched manual rates when live FX succeeds.
  let resolveMidFlight!: (val: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
  const hEdit = createWave3Harness({
    neededCurrencies: ["USD", "EUR"],
    fetchImpl: () =>
      new Promise((resolve) => {
        resolveMidFlight = resolve;
      }),
  });
  hEdit.ctx.s.target = "CAD";
  hEdit.ctx.s.manualRates = {
    USD: "1.31", // will NOT be modified mid-flight -> should be replaced by live FX
    EUR: "1.45", // WILL be edited mid-flight -> must be preserved!
  };

  hEdit.act("fx-lookup");
  // Simulate user editing EUR while the FX request is still awaiting fetch resolution
  hEdit.ctx.s.manualRates.EUR = "1.52";

  resolveMidFlight({
    ok: true,
    status: 200,
    json: async () => ({
      rates: {
        USD: { source: "boc", base: "USD", quote: "CAD", rate: 1.38, rateDate: "2026-12-22", kind: "live" },
        EUR: { source: "ecb", base: "EUR", quote: "CAD", rate: 1.48, rateDate: "2026-12-22", kind: "live" },
      },
      errors: {},
    }),
  });

  // Flush the microtask chain queued by act("fx-lookup")
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(hEdit.ctx.s.manualRates.USD, undefined, "untouched manual rate should switch to succeeded live FX");
  assert.equal(hEdit.ctx.s.manualRates.EUR, "1.52", "manual rate edited mid-flight must NOT be overwritten");
  assert.match(hEdit.ctx.fx.updated ?? "", /1 edited rate kept/);
});
