// Rules dialog: a form editor over the bundled values, and the CSV importer.

import type { EngineData } from "../engine/types.ts";
import type { Ctx } from "./ctx.ts";
import { officeName } from "./ctx.ts";
import { ATTORNEY_STAGES, CSV_KINDS, exportCSV, planImport, type CSVKind, type ImportPlan } from "./csv.ts";
import { prettyDate } from "./dates.ts";
import { esc } from "./html.ts";
import { formatMinor, parseToMinor } from "./money.ts";
import { countEdits, currentRow, customOffices, resetOffice, rulesForOffice, setAmount } from "./rules.ts";
import { activeOffices, nationalOffices, type AttorneyOverride, type State } from "./state.ts";

type Tab = "fees" | "renewals" | "deadlines";

interface UI {
  view: "editor" | "import";
  office?: string;
  tab: Tab;
  importText?: string;
  importName?: string;
  importError?: string;
  plan?: ImportPlan;
  stage: keyof Omit<AttorneyOverride, "currency">;
  returnTo: "editor" | "close";
}
const ui: UI = { view: "editor", tab: "fees", stage: "firstFiling", returnTo: "close" };

export interface RulesHost {
  ctx: () => Ctx;
  base: () => EngineData;
  data: () => EngineData;
  rates: () => Record<string, string>;
  update: (fn: (s: State) => void) => void;
  download: (name: string, type: string, text: string) => void;
  attorneyDefaults: () => Record<string, Record<string, unknown> & { currency: string }>;
  openModal?: () => void;
}

let host: RulesHost;
let dialog: HTMLDialogElement;
let body: HTMLElement;
let pendingDialogPointerDown = false;
let pendingDialogFocusTarget: HTMLElement | null = null;
let deferredDialogRender: ReturnType<typeof setTimeout> | undefined;

function cancelDeferredDialogRender() {
  if (deferredDialogRender) {
    clearTimeout(deferredDialogRender);
    deferredDialogRender = undefined;
  }
}

/**
 * Defers dialog DOM replacement into a macrotask (`setTimeout`) so in-flight pointer clicks
 * (e.g. clicking "Done" right after typing an amount) and keyboard Tab focus traversal finish
 * before `body.innerHTML` is replaced (H3).
 */
function scheduleDialogRender(delayMs = pendingDialogPointerDown ? 1000 : 0) {
  cancelDeferredDialogRender();
  deferredDialogRender = setTimeout(() => {
    deferredDialogRender = undefined;
    pendingDialogPointerDown = false;
    if (dialog.open) render();
  }, delayMs);
}

export function initRulesUI(h: RulesHost, d: HTMLDialogElement, b: HTMLElement) {
  host = h;
  dialog = d;
  body = b;
  d.addEventListener("pointerdown", () => {
    pendingDialogPointerDown = true;
  });
  const clearDown = () => {
    if (!pendingDialogPointerDown) return;
    pendingDialogPointerDown = false;
    if (deferredDialogRender) {
      // Flush in a macrotask (`setTimeout(..., 0)`), NEVER `queueMicrotask`, so `click` always fires first.
      scheduleDialogRender(0);
    }
  };
  d.addEventListener("pointerup", clearDown);
  d.addEventListener("pointercancel", clearDown);
  d.addEventListener("focusout", (ev) => {
    const rel = (ev as FocusEvent).relatedTarget;
    pendingDialogFocusTarget = rel instanceof HTMLElement && body.contains(rel) ? rel : null;
  });
  d.addEventListener("close", () => {
    cancelDeferredDialogRender();
    pendingDialogPointerDown = false;
    pendingDialogFocusTarget = null;
  });
  d.addEventListener("click", onClick);
  d.addEventListener("change", onChange);
  d.addEventListener("dragover", (e) => {
    if (ui.view === "import" && dialog.open) e.preventDefault();
  });
  d.addEventListener("drop", (e) => {
    if (ui.view !== "import" || !dialog.open) return;
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) void readFile(f);
  });
}

export function openRulesEditor(office?: string) {
  const ctx = host.ctx();
  ui.view = "editor";
  ui.office = office ?? ui.office ?? nationalOffices(ctx.s).find((o) => host.base().feeSchedules[o]) ?? "US";
  ui.returnTo = "close";
  render();
  if (host.openModal) host.openModal();
  else if (!dialog.open) dialog.showModal();
}

export function openImporter(kind?: CSVKind) {
  ui.view = "import";
  ui.plan = undefined;
  ui.importText = undefined;
  ui.importName = undefined;
  ui.importError = undefined;
  ui.returnTo = dialog.open && kind === undefined ? "editor" : "close";
  render(kind);
  if (host.openModal) host.openModal();
  else if (!dialog.open) dialog.showModal();
}

export function exportKind(kind: CSVKind) {
  const ctx = host.ctx();
  const base = host.base();
  let offices = activeOffices(ctx.s).filter((o) => !o.startsWith("WO."));
  if (!offices.length) offices = Object.keys(base.feeSchedules).filter((o) => !o.startsWith("WO."));
  const text = exportCSV(kind, { data: host.data(), state: ctx.s, asOf: ctx.asOf, attorneyDefaults: host.attorneyDefaults(), offices, rates: host.rates() });
  host.download(`patent-${kind}-${ctx.asOf}.csv`, "text/csv", text);
}

// ---- Rendering ---------------------------------------------------------------

function render(highlight?: CSVKind) {
  if (pendingDialogPointerDown && dialog.open) {
    scheduleDialogRender(1000);
    return;
  }
  const scroll = body.querySelector(".pf-rules-table")?.scrollTop ?? 0;
  const active = document.activeElement as HTMLElement | null;
  const a = active && body.contains(active) ? active : pendingDialogFocusTarget;
  const focusSel = a && body.contains(a) && a.dataset.r ? `[data-r="${CSS.escape(a.dataset.r)}"]${a.dataset.id ? `[data-id="${CSS.escape(a.dataset.id)}"]` : ""}${a.dataset.e ? `[data-e="${CSS.escape(a.dataset.e)}"]` : ""}${a.dataset.i ? `[data-i="${CSS.escape(a.dataset.i)}"]` : ""}${a.dataset.v ? `[data-v="${CSS.escape(a.dataset.v)}"]` : ""}` : "";
  body.innerHTML = ui.view === "editor" ? editorHTML() : importHTML(highlight);
  const t = body.querySelector(".pf-rules-table");
  if (t) t.scrollTop = scroll;
  if (focusSel) body.querySelector<HTMLElement>(focusSel)?.focus({ preventScroll: true });
  pendingDialogFocusTarget = null;
  const h = body.querySelector("h3");
  if (h) {
    h.id = "pf-dialog-title";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "pf-dialog-title");
  }
}

function moneyInput(attrs: string, value: number | undefined, bundled: number | undefined, m: number): string {
  const edited = value !== bundled;
  const text = value === undefined ? "" : formatMinor(value, "", m).trim().replace(/,/g, "");
  return `<input class="pf-input pf-num ${edited ? "edited" : ""}" inputmode="decimal" ${attrs} value="${esc(text)}" title="${edited ? `Bundled: ${bundled === undefined ? "-" : formatMinor(bundled, "", m).trim()}` : ""}"/>`;
}

function editorHTML(): string {
  const ctx = host.ctx();
  const base = host.base();
  const s = ctx.s;
  const office = ui.office!;
  const custom = customOffices(s.rules, base);
  const edits = countEdits(s.rules);
  const offices = Object.keys(base.feeSchedules).filter((o) => !o.startsWith("WO.")).sort();
  const active = new Set(nationalOffices(s));
  const opt = (o: string) => `<option value="${esc(o)}"${o === office ? " selected" : ""}>${custom.includes(o) ? "✎ " : ""}${esc(o)}: ${esc(officeName(ctx.cat, o))}</option>`;
  const select = `<select class="pf-input" data-r="office" aria-label="Office">
    <optgroup label="Selected offices">${offices.filter((o) => active.has(o)).map(opt).join("")}</optgroup>
    <optgroup label="All offices">${offices.filter((o) => !active.has(o)).map(opt).join("")}</optgroup></select>`;
  const tabs = ([["fees", "Official fees"], ["renewals", "Renewals"], ["deadlines", "Grace & deadlines"]] as [Tab, string][])
    .map(([k, l]) => `<button type="button" data-r="tab" data-v="${k}" class="${ui.tab === k ? "on" : ""}" aria-pressed="${ui.tab === k}">${l}</button>`)
    .join("");
  let table = "";
  if (ui.tab === "fees" || ui.tab === "renewals") {
    const sched = ui.tab === "fees" ? base.feeSchedules[office] : base.renewalSchedules[office];
    if (!sched) table = `<p class="pf-muted pf-small">No bundled ${ui.tab === "fees" ? "fee" : "renewal"} schedule for ${esc(office)}.</p>`;
    else {
      const edits = (ui.tab === "fees" ? s.rules.fees : s.rules.renewals)[office] ?? {};
      const rowDates = (ui.tab === "fees" ? s.rules.feeRowDates : s.rules.renewalRowDates)?.[office] ?? {};
      const items = ui.tab === "fees" ? (sched as EngineData["feeSchedules"][string]).items : (sched as EngineData["renewalSchedules"][string]).stages;
      const m = sched.minorUnitsPerMajor;
      const refDate = (ctx.s.base === "pct" && ctx.s.pctFiling.on ? ctx.s.pctFiling.value : ctx.s.directFiling.on ? ctx.s.directFiling.value : ctx.asOf) || ctx.asOf;
      table = `<div class="pf-tablewrap pf-rules-table"><table class="pf-table"><thead><tr><th>${ui.tab === "fees" ? "Fee item" : "Renewal"}</th>${sched.entities.map((e) => `<th class="r">${esc(e)} (${esc(sched.currency)})</th>`).join("")}<th></th></tr></thead><tbody>
        ${items
          .map((it) => {
            const scopedEff = rowDates[it.id];
            const row = (scopedEff ? it.rows.find((r) => r.effectiveFrom === scopedEff) : undefined) ?? currentRow(it.rows, refDate);
            const effLabel = row?.effectiveFrom ? ` · effective ${esc(row.effectiveFrom)}` : "";
            const multiNote = it.rows.length > 1 ? ` (edit applies to ${esc(row?.effectiveFrom ?? "this")} row only; ${it.rows.length} dated rows)` : "";
            const edited = !!edits[it.id];
            return `<tr class="${edited ? "edited" : ""}"><td><div>${esc(it.label)}</div><div class="pf-muted pf-small"><code>${esc(it.id)}</code>${"monthsFromBasis" in it ? ` · ${(it as { monthsFromBasis: number }).monthsFromBasis} months` : ""}${effLabel}${multiNote}</div></td>
            ${sched.entities
              .map((e) => {
                const bundled = row?.amounts[e];
                const v = edits[it.id]?.[e] ?? bundled;
                return `<td class="r">${bundled === undefined && v === undefined ? "-" : moneyInput(`data-r="amount" data-id="${esc(it.id)}" data-e="${esc(e)}" data-eff="${esc(row?.effectiveFrom ?? "")}" aria-label="${esc(it.label)}, ${esc(e)}"`, v, bundled, m)}</td>`;
              })
              .join("")}
            <td>${edited ? `<button type="button" class="pf-linkbtn" data-r="reset-item" data-id="${esc(it.id)}" title="Back to bundled values" aria-label="Reset ${esc(it.label)} to bundled values">↺</button>` : ""}</td></tr>`;
          })
          .join("")}</tbody></table></div>
        <p class="pf-muted pf-small">Showing rows in effect for ${esc(prettyDate(refDate))} (schedule as of ${esc(prettyDate(sched.asOf))}). Amounts are per unit where an item is charged per claim, page or year.</p>`;
    }
  } else {
    const g = base.gracePeriods.rules.find((x) => x.office === office);
    const gv = s.rules.grace[office] ?? g?.months;
    const rules = rulesForOffice(base, office);
    table = `<div class="pf-panel pf-small">${
      g
        ? `<label class="pf-row">Grace period: <input type="number" min="0" max="36" class="pf-input pf-num ${s.rules.grace[office] !== undefined ? "edited" : ""}" data-r="grace" value="${gv}"/> months <span class="pf-muted">(${esc(g.anchor)}; bundled ${g.months})</span></label>`
        : `<span class="pf-muted">No bundled grace-period rule for ${esc(office)}.</span>`
    }</div>
    ${
      rules.length
        ? `<div class="pf-tablewrap pf-rules-table"><table class="pf-table"><thead><tr><th>On</th><th>Deadline rule</th><th>Period</th></tr></thead><tbody>
      ${rules
        .map((r) => {
          const e = s.rules.deadlines[r.id];
          const enabled = e?.enabled ?? r.enabled;
          const shared = r.offices.length > 1 ? `<span class="pf-tag" title="${esc(r.offices.join(", "))}">shared by ${r.offices.length} offices</span>` : "";
          return `<tr class="${e ? "edited" : ""}"><td><input type="checkbox" data-r="dl-enabled" data-id="${esc(r.id)}"${enabled ? " checked" : ""} aria-label="Use ${esc(r.title)}"/></td>
          <td><div>${esc(r.title)} ${shared}</div><div class="pf-muted pf-small"><code>${esc(r.id)}</code></div></td>
          <td>${r.terms
            .map((t, i) => {
              const v = e?.terms?.[i] ?? { months: t.offsetMonths, days: t.offsetDays };
              return `<div class="pf-row pf-small"><span class="pf-muted">${esc(t.anchor)} +</span><input type="number" class="pf-input pf-tiny" data-r="dl-months" data-id="${esc(r.id)}" data-i="${i}" value="${v.months}" aria-label="Months"/>m<input type="number" class="pf-input pf-tiny" data-r="dl-days" data-id="${esc(r.id)}" data-i="${i}" value="${v.days}" aria-label="Days"/>d</div>`;
            })
            .join("")}</td></tr>`;
        })
        .join("")}</tbody></table></div>`
        : `<p class="pf-muted pf-small">No office-specific deadline rules for ${esc(office)}; it uses the cross-office rules.</p>`
    }`;
  }
  const kindForTab: CSVKind = ui.tab === "fees" ? "fees" : ui.tab === "renewals" ? "renewals" : "grace";
  return `<div class="pf-rules">
    <div class="pf-row pf-between"><h3 class="pf-h2">Rules</h3><button type="button" class="pf-btn" data-r="close">Done</button></div>
    <p class="pf-muted pf-small">Change bundled values for your own scenarios. Edits stay in this browser, change numbers only, and are marked <span class="pf-pill custom">custom</span> wherever they're used. Data as of ${esc(prettyDate(ctx.cat.dataAsOf))}.</p>
    <div class="pf-row pf-wrap">${select}<div class="pf-seg" role="group">${tabs}</div></div>
    ${table}
    <div class="pf-row pf-between pf-small">
      <span class="pf-row"><button type="button" class="pf-linkbtn" data-r="import">Import CSV…</button><span class="pf-muted">·</span><button type="button" class="pf-linkbtn" data-r="export" data-v="${kindForTab}">Export ${ui.tab === "deadlines" ? "grace periods" : ui.tab === "fees" ? "official fees" : "renewals"} CSV</button></span>
      <span class="pf-row">${custom.includes(office) ? `<button type="button" class="pf-linkbtn" data-r="reset-office">Reset ${esc(office)}</button>` : ""}${edits ? `<span class="pf-muted">${edits} edit${edits === 1 ? "" : "s"} · ${custom.length} office${custom.length === 1 ? "" : "s"}</span><button type="button" class="pf-linkbtn" data-r="reset-all">Reset all</button>` : `<span class="pf-muted">No edits</span>`}</span>
    </div></div>`;
}

function importHTML(highlight?: CSVKind): string {
  const p = ui.plan;
  let preview = "";
  if (ui.importError) preview = `<div class="pf-callout error pf-small">${esc(ui.importError)}</div>`;
  else if (p) {
    const title = CSV_KINDS.find((k) => k.kind === p.kind)!.title;
    const stageSel =
      p.kind === "attorney" && ui.importText && /(^|[,;\t])\s*"?(fee|amount|attorney_fee|fees|cost)"?\s*([,;\t]|$)/im.test(ui.importText.split(/\r?\n/, 1)[0])
        ? `<label class="pf-row pf-small">The <code>fee</code> column is the <select class="pf-input pf-select-sm" data-r="stage">${ATTORNEY_STAGES.map(([k, l]) => `<option value="${k}"${k === ui.stage ? " selected" : ""}>${l}</option>`).join("")}</select> fee</label>`
        : "";
    const shown = p.changes.slice(0, 40);
    preview = `<div class="pf-panel pf-small">
      <div class="pf-row pf-between"><strong>${esc(title)}</strong><span class="pf-muted">${esc(ui.importName ?? "")} · ${p.rows} row${p.rows === 1 ? "" : "s"}</span></div>
      ${stageSel}
      ${p.changes.length ? `<div>${p.changes.length} change${p.changes.length === 1 ? "" : "s"}:</div><ul class="pf-list">${shown.map((c) => `<li>${esc(c)}</li>`).join("")}${p.changes.length > shown.length ? `<li class="pf-muted">…and ${p.changes.length - shown.length} more</li>` : ""}</ul>` : p.skipped.length > 0 ? `<div class="pf-warn">0 rows imported (${p.skipped.length} skipped).</div>` : `<div class="pf-muted">Nothing to change: the values already match.</div>`}
      ${p.adds?.length ? `<div class="pf-muted">Also adds ${esc(p.adds.join(", "))} to your selected offices${p.kind === "attorney" ? " and turns on attorney fees" : p.kind === "translation" ? " and turns on translation fees" : ""}.</div>` : ""}
      ${p.warnings.map((w) => `<div class="pf-warn">${esc(w)}</div>`).join("")}
      ${p.skipped.length ? `<details><summary class="pf-warn">${p.skipped.length} row${p.skipped.length === 1 ? "" : "s"} skipped</summary><ul class="pf-list">${p.skipped.slice(0, 60).map((x) => `<li>Line ${x.line}: ${esc(x.reason)}</li>`).join("")}</ul></details>` : ""}
    </div>`;
  }
  return `<div class="pf-rules">
    <div class="pf-row pf-between"><h3 class="pf-h2">Import CSV</h3><button type="button" class="pf-btn" data-r="back">${ui.returnTo === "editor" ? "Back" : "Cancel"}</button></div>
    <label class="pf-drop">
      <input type="file" accept=".csv,text/csv,text/plain" data-r="file" class="pf-visually-hidden" aria-label="Choose a CSV file"/>
      <span>${ui.importName ? `<strong>${esc(ui.importName)}</strong> · choose another` : "Choose a CSV file, or drop it here"}</span>
    </label>
    ${preview}
    <details class="pf-small"${p || ui.importError ? "" : " open"}><summary class="pf-muted">Layouts it recognizes from the column headers</summary>
      <table class="pf-table pf-layouts"><tbody>${CSV_KINDS.map(
        (k) => `<tr class="${k.kind === highlight ? "edited" : ""}"><td>${esc(k.title)}</td><td><code>${esc(k.columns)}</code></td><td><button type="button" class="pf-linkbtn" data-r="export" data-v="${k.kind}">Example</button></td></tr>`
      ).join("")}</tbody></table>
      <p class="pf-muted">Use office codes as in the sidebar, such as US, CA, or EP. Enter amounts in normal units, such as 2500 or 2500.50. Values may be comma, semicolon, or tab separated. "Example" downloads your current values in that layout.</p>
    </details>
    <div class="pf-row pf-end"><button type="button" class="pf-btn on" data-r="apply" ${p && p.changes.length ? "" : "disabled"}>${p?.changes.length ? `Apply ${p.changes.length} change${p.changes.length === 1 ? "" : "s"}` : "Apply"}</button></div>
  </div>`;
}

// ---- Events -------------------------------------------------------------------------

function importContext() {
  const ctx = host.ctx();
  return { data: host.base(), state: ctx.s, asOf: ctx.asOf, attorneyStage: ui.stage, attorneyDefaults: host.attorneyDefaults() };
}

function replan() {
  if (ui.importText === undefined) {
    ui.plan = undefined;
    ui.importError = undefined;
    return;
  }
  try {
    ui.plan = planImport(ui.importText, importContext());
    ui.importError = undefined;
  } catch (e) {
    ui.plan = undefined;
    ui.importError = e instanceof Error ? e.message : String(e);
  }
}

async function readFile(f: File) {
  ui.importName = f.name;
  ui.plan = undefined;
  ui.importError = undefined;
  if (f.size > 1_000_000) {
    ui.importError = "The file is larger than 1 MB.";
    ui.importText = undefined;
    return render();
  }
  ui.importText = await f.text();
  replan();
  render();
}

function onClick(e: Event) {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-r]");
  if (!el || el.tagName === "INPUT" || el.tagName === "SELECT") return;
  if (deferredDialogRender) {
    clearTimeout(deferredDialogRender);
    deferredDialogRender = undefined;
  }
  pendingDialogPointerDown = false;
  const r = el.dataset.r;
  const v = el.dataset.v ?? "";
  const base = host.base();
  const office = ui.office!;
  switch (r) {
    case "close":
      return dialog.close();
    case "tab":
      ui.tab = v as Tab;
      return render();
    case "import":
      return openImporter();
    case "export":
      return exportKind(v as CSVKind);
    case "back":
      if (ui.returnTo === "editor") {
        ui.view = "editor";
        return render();
      }
      return dialog.close();
    case "apply":
      if (!ui.plan) return;
      host.update((s) => ui.plan!.apply(s));
      if (ui.returnTo === "editor") {
        ui.view = "editor";
        return render();
      }
      return dialog.close();
    case "reset-item":
      host.update((s) => {
        const map = ui.tab === "fees" ? s.rules.fees : s.rules.renewals;
        delete map[office]?.[el.dataset.id!];
        if (map[office] && !Object.keys(map[office]).length) delete map[office];
        const dateMap = ui.tab === "fees" ? s.rules.feeRowDates : s.rules.renewalRowDates;
        if (dateMap?.[office]) {
          delete dateMap[office][el.dataset.id!];
          if (!Object.keys(dateMap[office]).length) delete dateMap[office];
        }
      });
      return render();
    case "reset-office":
      host.update((s) => resetOffice(s.rules, office, base));
      return render();
    case "reset-all":
      if (!confirm("Remove every rule edit saved in this browser?")) return;
      host.update((s) => {
        s.rules = { fees: {}, renewals: {}, grace: {}, deadlines: {} };
      });
      return render();
  }
}

function onChange(e: Event) {
  const el = e.target as HTMLInputElement;
  const r = el.dataset?.r;
  if (!r) return;
  const base = host.base();
  const office = ui.office!;
  const ctx = host.ctx();
  switch (r) {
    case "office":
      ui.office = el.value;
      return render();
    case "file":
      if (el.files?.[0]) void readFile(el.files[0]);
      return;
    case "stage":
      ui.stage = el.value as UI["stage"];
      replan();
      return render();
    case "amount": {
      const sched = ui.tab === "fees" ? base.feeSchedules[office] : base.renewalSchedules[office];
      const items = ui.tab === "fees" ? (sched as EngineData["feeSchedules"][string]).items : (sched as EngineData["renewalSchedules"][string]).stages;
      const item = items.find((x) => x.id === el.dataset.id)!;
      const eff = el.dataset.eff || undefined;
      const refDate = (ctx.s.base === "pct" && ctx.s.pctFiling.on ? ctx.s.pctFiling.value : ctx.s.directFiling.on ? ctx.s.directFiling.value : ctx.asOf) || ctx.asOf;
      const matchedRow = (eff ? item.rows.find((row) => row.effectiveFrom === eff) : undefined) ?? currentRow(item.rows, refDate);
      const bundled = matchedRow?.amounts[el.dataset.e!];
      const text = el.value.trim();
      const value = text === "" ? bundled : parseToMinor(text, sched.minorUnitsPerMajor);
      if (value === null) {
        el.setCustomValidity("Enter a valid non-negative amount (e.g. 2500 or 2500.50)");
        el.reportValidity();
        return;
      }
      el.setCustomValidity("");
      host.update((s) => {
        const map = ui.tab === "fees" ? s.rules.fees : s.rules.renewals;
        setAmount(map, office, item.id, el.dataset.e!, value, bundled);
        // T10: Scope multi-row fee edits to the active effectiveFrom row so future tariff rows stay intact.
        if (matchedRow?.effectiveFrom) {
          const dKey = ui.tab === "fees" ? "feeRowDates" : "renewalRowDates";
          if (map[office]?.[item.id]) {
            s.rules[dKey] ??= {};
            s.rules[dKey]![office] ??= {};
            s.rules[dKey]![office][item.id] = matchedRow.effectiveFrom;
          } else if (s.rules[dKey]?.[office]) {
            delete s.rules[dKey]![office][item.id];
            if (!Object.keys(s.rules[dKey]![office]).length) delete s.rules[dKey]![office];
          }
        }
      });
      return scheduleDialogRender();
    }
    case "grace": {
      const g = base.gracePeriods.rules.find((x) => x.office === office)!;
      const raw = el.value.trim();
      if (raw === "") {
        el.setCustomValidity("");
        host.update((s) => {
          delete s.rules.grace[office];
        });
        return scheduleDialogRender();
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 36) {
        el.setCustomValidity("Enter a whole number of months from 0 to 36 (or leave blank to restore bundled).");
        el.reportValidity();
        return;
      }
      el.setCustomValidity("");
      const n = Math.floor(parsed);
      host.update((s) => {
        if (n === g.months) delete s.rules.grace[office];
        else s.rules.grace[office] = n;
      });
      return scheduleDialogRender();
    }
    case "dl-enabled":
    case "dl-months":
    case "dl-days": {
      const rule = base.deadlineRules.rules.find((x) => x.id === el.dataset.id)!;
      if (r !== "dl-enabled" && el.value.trim() !== "") {
        const parsed = Number(el.value.trim());
        if (!Number.isFinite(parsed) || parsed < -1200 || parsed > 1200) {
          el.setCustomValidity("Enter a whole number from -1200 to 1200 (or leave blank to restore bundled).");
          el.reportValidity();
          return;
        }
        el.setCustomValidity("");
      } else if (r !== "dl-enabled") {
        el.setCustomValidity("");
      }
      host.update((s) => {
        const cur = { ...(s.rules.deadlines[rule.id] ?? {}) };
        if (r === "dl-enabled") {
          if (el.checked === rule.enabled) delete cur.enabled;
          else cur.enabled = el.checked;
        } else {
          const i = Number(el.dataset.i);
          const t = rule.terms[i];
          const terms = { ...(cur.terms ?? {}) };
          const prev = terms[i] ?? { months: t.offsetMonths, days: t.offsetDays };
          const raw = el.value.trim();
          const n = raw === "" ? (r === "dl-months" ? t.offsetMonths : t.offsetDays) : Math.max(-1200, Math.min(1200, Math.round(Number(raw))));
          const next = r === "dl-months" ? { ...prev, months: n } : { ...prev, days: n };
          if (next.months === t.offsetMonths && next.days === t.offsetDays) delete terms[i];
          else terms[i] = next;
          if (Object.keys(terms).length) cur.terms = terms;
          else delete cur.terms;
        }
        if (cur.enabled === undefined && !cur.terms) delete s.rules.deadlines[rule.id];
        else s.rules.deadlines[rule.id] = cur;
      });
      return scheduleDialogRender();
    }
  }
}

