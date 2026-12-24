// Phase A3 UI: Spend-Gate breakdown strip, Copy Summary (dual HTML + plain text clipboard
// with writeText fallback), role-neutral Email Blurb builder (5 templates × 3 lengths),
// Share-Safe toggle, and RFC 5545 `.ics` calendar export helper.

import {
  BLURB_LENGTHS,
  BLURB_LENGTH_DISPLAY_NAMES,
  BLURB_TEMPLATES,
  BLURB_TEMPLATE_DISPLAY_NAMES,
  SUMMARY_TOPICS,
  SUMMARY_TOPIC_DISPLAY_NAMES,
  buildEmailBlurb,
  buildSummary,
  defaultDTStampUTC,
  formatFeeMoney,
  renderDeadlinesICS,
  sanitizeScenariosForShareSafe,
  spendGateBreakdown,
  type BlurbLength,
  type BlurbTemplate,
  type ExportMode,
  type FeePlannerReport,
  type FeesScenarioComparisonRow,
  type GeneratedBlurb,
  type OverrideSourceLike,
  type ProjectDeadlinesReport,
  type SummaryOpenItem,
  type SummaryOutput,
  type SummaryTopic,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { prettyDate } from "./dates.ts";
import { cleanUiText, esc, escUi } from "./html.ts";
import type { PlanReport } from "./types.ts";

export type { ExportMode };

export interface SummaryDialogState {
  tab: "summary" | "blurb";
  topic: SummaryTopic;
  template: BlurbTemplate;
  length: BlurbLength;
  shareSafe: boolean;
  includeCostTable: boolean;
  includeDeadlines: boolean;
  includeOpenItems: boolean;
  includePastDueICS: boolean;
  onlyFilteredICS: boolean;
  icsAlarmDays: number[];
  subjectPrefix: string;
}

export function defaultSummaryDialogState(): SummaryDialogState {
  return {
    tab: "summary",
    topic: "executive",
    template: "budget-overview",
    length: "standard",
    shareSafe: true,
    includeCostTable: true,
    includeDeadlines: true,
    includeOpenItems: false,
    includePastDueICS: false,
    onlyFilteredICS: true,
    icsAlarmDays: [30, 7],
    subjectPrefix: "",
  };
}

/**
 * Replaces CLI-only hints/internal IDs and strips private-item omission counts from Share-Safe
 * rendered text/HTML/emails so exported prose never leaks the existence of private notes.
 */
export function sanitizeSummaryTextForUI(text: string): string {
  return cleanUiText(
    text
      .replace(
        /No scenarios evaluated\. Supply --bundle specs or default presets to compare\./g,
        "No scenarios compared yet. Open Quick Compare in the Fee Planner to compare bundles.",
      )
      .replace(/\battorney-fees\.toml\b/gi, "bundled estimate")
      .replace(/\b([A-Z]{2,3}):[a-zA-Z0-9._-]+:sheetCount\b/g, "$1: Sheet count")
      .replace(/\b([A-Z]{2,3}):[a-zA-Z0-9._-]+:pageCount\b/g, "$1: Page count")
      .replace(/<p>Share-Safe Mode omitted \d+ private item\(s\)\.<\/p>\n?/gi, "")
      .replace(/^\s*Share-Safe Mode omitted \d+ private item\(s\)\.\s*\n?/gim, "")
      .replace(/\s*\(\d+\s+private omitted\)/gi, "")
      .replace(/\s*<span[^>]*>\d+\s+private note\(s\)\s+omitted<\/span>/gi, ""),
  );
}

/**
 * Copies rich HTML + plain text to the system clipboard using `ClipboardItem` when supported,
 * gracefully falling back to `navigator.clipboard.writeText(plainText)`.
 */
export async function copyRichSummary(
  html: string,
  plainText: string,
): Promise<"rich" | "plain" | "error"> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const clip = nav?.clipboard;
  if (!clip) return "error";
  if (typeof ClipboardItem !== "undefined" && typeof clip.write === "function") {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      });
      await clip.write([item]);
      return "rich";
    } catch {
      // Fall through to plain-text copy if rich clipboard write is blocked.
    }
  }
  if (typeof clip.writeText === "function") {
    try {
      await clip.writeText(plainText);
      return "plain";
    } catch {
      return "error";
    }
  }
  return "error";
}

export interface CostByYearRow {
  year: string;
  itemCount: number;
  convertedMinor?: number;
  nativeTotals: { currency: string; amountMinor: number; minorUnitsPerMajor: number }[];
  missingFX: string[];
}

/**
 * Pure integer-only grouping of included fee lines by calendar year (`YYYY` or `"Filing / Undated"`).
 * Zero floats; excludes optional `paidSet` IDs when computing remaining cash flow if passed.
 */
export function computeCostByYear(
  plan: PlanReport | FeePlannerReport,
  paidSet?: ReadonlySet<string>,
): CostByYearRow[] {
  const byYear = new Map<
    string,
    {
      itemCount: number;
      convertedMinor: number;
      allConverted: boolean;
      nativeByCur: Map<string, { amountMinor: number; minorUnitsPerMajor: number }>;
      missingFX: Set<string>;
    }
  >();
  const target = plan.targetCurrency;
  for (const l of plan.lines) {
    if (!l.included) continue;
    if (paidSet?.has(l.id)) continue;
    const yearKey = l.dueDate && /^\d{4}-/.test(l.dueDate) ? l.dueDate.slice(0, 4) : "Filing / Undated";
    let bucket = byYear.get(yearKey);
    if (!bucket) {
      bucket = {
        itemCount: 0,
        convertedMinor: 0,
        allConverted: true,
        nativeByCur: new Map(),
        missingFX: new Set(),
      };
      byYear.set(yearKey, bucket);
    }
    bucket.itemCount += 1;
    const prevNat = bucket.nativeByCur.get(l.currency);
    if (prevNat) prevNat.amountMinor += l.amountMinor;
    else bucket.nativeByCur.set(l.currency, { amountMinor: l.amountMinor, minorUnitsPerMajor: l.minorUnitsPerMajor });
    if (l.convertedMinor !== undefined) {
      bucket.convertedMinor += l.convertedMinor;
    } else if (l.currency === target) {
      bucket.convertedMinor += l.amountMinor;
    } else {
      bucket.allConverted = false;
      bucket.missingFX.add(l.currency);
    }
  }
  return [...byYear.entries()]
    .sort(([a], [b]) => {
      if (a === "Filing / Undated") return -1;
      if (b === "Filing / Undated") return 1;
      return a < b ? -1 : a > b ? 1 : 0;
    })
    .map(([year, b]) => ({
      year,
      itemCount: b.itemCount,
      convertedMinor: b.allConverted ? b.convertedMinor : undefined,
      nativeTotals: [...b.nativeByCur.entries()]
        .sort(([a], [b2]) => (a < b2 ? -1 : 1))
        .map(([currency, info]) => ({ currency, ...info })),
      missingFX: [...b.missingFX].sort(),
    }));
}

/** Renders the connected hairline Spend-Gate bar inside the Fee Planner hero, with click-to-filter support. */
export function renderSpendGateStrip(
  plan: PlanReport,
  paidSet?: ReadonlySet<string>,
  opts: { hideHeading?: boolean; npeHighlight?: boolean; activeGate?: string } = {},
): string {
  const effectivePlan =
    paidSet && paidSet.size > 0
      ? ({
          ...plan,
          lines: plan.lines.map((l) => (paidSet.has(l.id) ? { ...l, included: false } : l)),
        } as unknown as FeePlannerReport)
      : (plan as unknown as FeePlannerReport);
  const breakdown = spendGateBreakdown(effectivePlan, plan.asOf);
  const active = breakdown.buckets.filter((b) => b.itemCount > 0);
  if (active.length === 0) return "";
  const totalMinor = active.reduce((sum, b) => sum + (b.totalConvertedMinor ?? 0), 0);
  const cards = active
    .map((b) => {
      const amt =
        b.totalConvertedMinor !== undefined
          ? formatFeeMoney(
              b.totalConvertedMinor,
              breakdown.targetCurrency,
              breakdown.targetMinorUnitsPerMajor,
            )
          : `FX needed (${b.missingFXCurrencies.join(", ")})`;
      const plainLabel = b.label.replace(/National Phase Entry/g, "National/regional entry");
      const pct = totalMinor > 0 && b.totalConvertedMinor !== undefined
        ? Math.max(2, Math.round((b.totalConvertedMinor / totalMinor) * 100))
        : 0;
      const pctText = totalMinor > 0 && b.totalConvertedMinor !== undefined ? `${Math.round((b.totalConvertedMinor / totalMinor) * 100)}%` : "";
      const isSelected = opts.activeGate === b.gateKey;
      const isNpeGate = b.gateKey === "npe30m";
      const cueHtml = isNpeGate
        ? `<button type="button" class="pf-stat-cue pf-gate-npe-btn" data-act="npe-open" data-v="tiers" title="Compare National Phase Entry country tiers &amp; Direct vs. PCT">Compare NPE &rarr;</button>`
        : `<span>${esc(pctText)}</span>`;
      return `<div class="pf-stat pf-gate-seg${isSelected ? " active" : ""}${isNpeGate && opts.npeHighlight ? " pf-stat-npe-hi" : ""}" data-gate="${esc(b.gateKey)}">
        <button type="button" class="pf-stat-btn pf-gate-filter-btn" data-act="fee-filter-gate" data-v="${esc(b.gateKey)}" data-label="${esc(plainLabel)}" aria-pressed="${isSelected}" title="Click to filter fee breakdown to ${esc(plainLabel)}">
          <div class="pf-stat-label">${esc(plainLabel)}</div>
          <div class="pf-stat-val">${esc(amt)}</div>
          <div class="pf-gate-meta"><span>${b.itemCount} item${b.itemCount === 1 ? "" : "s"}</span>${isNpeGate ? `<span>${esc(pctText)}</span>` : ""}</div>
        </button>
        <div class="pf-gate-foot">${cueHtml}</div>
        ${pct > 0 ? `<span class="pf-gate-bar-track" aria-hidden="true"><span class="pf-gate-bar-fill" style="width:${pct}%"></span></span>` : ""}
      </div>`;
    })
    .join("");
  const heading = opts.hideHeading
    ? ""
    : `<div class="pf-muted pf-small">Cost by stage${paidSet && paidSet.size > 0 ? " (remaining unpaid)" : ""}</div>`;
  return `<div class="pf-spend-gates">${heading}<div class="pf-stats pf-gate-strip" style="--gate-cols:${active.length}">${cards}</div></div>`;
}

export interface SummaryBuildContext {
  planId?: string;
  planTitle?: string;
  activeOffices?: string[];
  excludedCounts?: { privateNotes: number; quoteOverrides: number; markerNotes: number };
  plan?: FeePlannerReport;
  deadlines?: ProjectDeadlinesReport;
  /** Filtered deadline milestones matching active UI Types / Offices / Phases / Years filters. */
  filteredDeadlines?: ProjectDeadlinesReport;
  scenarios?: FeesScenarioComparisonRow[];
  hasCustomQuotes?: boolean;
  quoteOverrides?: OverrideSourceLike;
  epRoutes?: Ctx["epRoutes"];
  openItems?: SummaryOpenItem[];
}

function appendCostByYearToSummary(
  out: SummaryOutput,
  plan: FeePlannerReport | undefined,
): SummaryOutput {
  if (!plan) return out;
  const rows = computeCostByYear(plan);
  if (rows.length === 0) return out;
  const cur = plan.targetCurrency;
  const mupm = plan.targetMinorUnitsPerMajor;
  const fmtRow = (r: CostByYearRow) =>
    r.convertedMinor !== undefined
      ? formatFeeMoney(r.convertedMinor, cur, mupm)
      : r.nativeTotals.map((n) => formatFeeMoney(n.amountMinor, n.currency, n.minorUnitsPerMajor)).join(" + ");

  const mdLines = [
    "",
    "## Cost by Year",
    "",
    `| Year | Items | Total (${cur}) |`,
    "| --- | ---: | ---: |",
    ...rows.map((r) => `| ${r.year} | ${r.itemCount} | ${fmtRow(r)} |`),
  ].join("\n");

  const plainLines = [
    "",
    "Cost by Year",
    "------------",
    "Year | Items | Total",
    ...rows.map((r) => `${r.year} | ${r.itemCount} | ${fmtRow(r)}`),
  ].join("\n");

  const htmlTable =
    `<h3>Cost by Year</h3><table><thead><tr><th>Year</th><th>Items</th><th>Total (${esc(cur)})</th></tr></thead><tbody>` +
    rows
      .map((r) => `<tr><td>${esc(r.year)}</td><td>${r.itemCount}</td><td>${esc(fmtRow(r))}</td></tr>`)
      .join("") +
    `</tbody></table>`;

  return {
    ...out,
    markdown: out.markdown + "\n" + mdLines,
    plainText: out.plainText + "\n" + plainLines,
    html: out.html + "\n" + htmlTable,
  };
}

export function buildSummaryOutputForState(
  dlg: SummaryDialogState,
  input: SummaryBuildContext,
): SummaryOutput {
  const effectiveScenarios =
    dlg.shareSafe && input.scenarios?.length && (input.hasCustomQuotes || input.quoteOverrides)
      ? sanitizeScenariosForShareSafe(input.scenarios, input.quoteOverrides, Boolean(input.hasCustomQuotes))
      : (input.scenarios ?? []);
  const raw = buildSummary({
    topic: dlg.topic,
    format: "md",
    plan: input.plan,
    deadlines: input.deadlines,
    scenarios: effectiveScenarios,
    epRoutes: input.epRoutes ?? [],
    openItems: input.openItems ?? [],
    includePrivate: !dlg.shareSafe,
    redactNoteText: false,
  });
  const sanitized: SummaryOutput = {
    ...raw,
    markdown: sanitizeSummaryTextForUI(raw.markdown),
    plainText: sanitizeSummaryTextForUI(raw.plainText),
    html: sanitizeSummaryTextForUI(raw.html),
  };
  if (dlg.topic === "executive" || dlg.topic === "cost") {
    return appendCostByYearToSummary(sanitized, input.plan);
  }
  return sanitized;
}

export function buildBlurbOutputForState(
  dlg: SummaryDialogState,
  input: SummaryBuildContext,
): GeneratedBlurb {
  const raw = buildEmailBlurb({
    options: {
      template: dlg.template,
      length: dlg.length,
      includeCostTable: dlg.includeCostTable,
      includeDeadlines: dlg.includeDeadlines,
      includeOpenItems: dlg.includeOpenItems,
      shareSafe: dlg.shareSafe,
      redactNoteText: false,
      subjectPrefix: dlg.subjectPrefix.trim() || undefined,
    },
    plan: input.plan,
    deadlines: input.deadlines,
    epRoutes: input.epRoutes ?? [],
    openItems: input.openItems ?? [],
  });
  return {
    ...raw,
    plainText: sanitizeSummaryTextForUI(raw.plainText),
    markdown: sanitizeSummaryTextForUI(raw.markdown),
    html: sanitizeSummaryTextForUI(raw.html),
  };
}

/** Renders the modal dialog for Copy Summary (7 topics), Email Blurb (5 templates × 3 lengths), Share-Safe toggle, and `.ics` download. */
export function renderSummaryDialog(
  dlg: SummaryDialogState,
  input: SummaryBuildContext,
  asOf: string,
  feedback = "",
): string {
  const isSummary = dlg.tab === "summary";
  const summaryOut = isSummary ? buildSummaryOutputForState(dlg, input) : undefined;
  const blurbOut = !isSummary ? buildBlurbOutputForState(dlg, input) : undefined;

  const controls = isSummary
    ? `<div class="pf-row pf-wrap pf-gap">
        <label class="pf-field">Topic
          <select class="pf-input" data-act="sum-topic" aria-label="Summary topic">
            ${SUMMARY_TOPICS.map((t) => `<option value="${esc(t)}"${t === dlg.topic ? " selected" : ""}>${esc(SUMMARY_TOPIC_DISPLAY_NAMES[t])}</option>`).join("")}
          </select>
        </label>
        <label class="pf-check"><input type="checkbox" data-act="sum-sharesafe"${dlg.shareSafe ? " checked" : ""}/> Leave out private notes &amp; custom quotes; include estimate notice</label>
      </div>`
    : `<div class="pf-row pf-wrap pf-gap">
        <label class="pf-field">Template
          <select class="pf-input" data-act="blurb-template" aria-label="Email blurb template">
            ${BLURB_TEMPLATES.map((t) => `<option value="${esc(t)}"${t === dlg.template ? " selected" : ""}>${esc(BLURB_TEMPLATE_DISPLAY_NAMES[t])}</option>`).join("")}
          </select>
        </label>
        <label class="pf-field">Length
          <select class="pf-input" data-act="blurb-length" aria-label="Email blurb length">
            ${BLURB_LENGTHS.map((l) => `<option value="${esc(l)}"${l === dlg.length ? " selected" : ""}>${esc(BLURB_LENGTH_DISPLAY_NAMES[l])}</option>`).join("")}
          </select>
        </label>
        <label class="pf-field">Subject Prefix
          <input class="pf-input" id="pf-blurb-prefix" data-act="blurb-prefix" value="${esc(dlg.subjectPrefix)}" placeholder="Optional prefix"/>
        </label>
      </div>
      <div class="pf-row pf-wrap pf-gap pf-small">
        <label class="pf-check"><input type="checkbox" data-act="sum-sharesafe"${dlg.shareSafe ? " checked" : ""}/> Leave out private notes &amp; custom quotes</label>
        <label class="pf-check"><input type="checkbox" data-act="blurb-cost"${dlg.includeCostTable ? " checked" : ""}/> Cost table</label>
        <label class="pf-check"><input type="checkbox" data-act="blurb-deadlines"${dlg.includeDeadlines ? " checked" : ""}/> Key deadlines</label>
        <label class="pf-check"><input type="checkbox" data-act="blurb-openitems"${dlg.includeOpenItems ? " checked" : ""}/> Open items</label>
      </div>`;

  const previewTitle = blurbOut ? `<div class="pf-small"><strong>Subject:</strong> ${escUi(blurbOut.subject)}</div>` : "";
  const previewText = summaryOut ? summaryOut.plainText : blurbOut!.plainText;
  const notice = summaryOut?.unverifiedNotice ?? blurbOut?.unverifiedNotice;
  const activeAlarms = new Set(dlg.icsAlarmDays ?? [30, 7]);

  const totalDlCount = input.deadlines?.milestones.length ?? 0;
  const filteredDl = input.filteredDeadlines ?? input.deadlines;
  const filteredDlCount = filteredDl?.milestones.length ?? totalDlCount;
  const hasActiveDlFilter = filteredDlCount < totalDlCount;
  const activeICSReport = dlg.onlyFilteredICS && hasActiveDlFilter ? filteredDl : input.deadlines;
  const pastDueCount = (activeICSReport?.milestones ?? []).filter((m) => m.isPastDue).length;
  const exportCount = (activeICSReport?.milestones ?? []).filter((m) => dlg.includePastDueICS || !m.isPastDue).length;

  const planIdText = input.planId?.trim() || "Scratch plan";
  const planTitleText = input.planTitle?.trim() || "Untitled patent plan";
  const officeText = input.activeOffices?.length ? input.activeOffices.join(", ") : "None";
  const ex = input.excludedCounts ?? { privateNotes: 0, quoteOverrides: 0, markerNotes: 0 };
  const totalExcluded = ex.privateNotes + ex.quoteOverrides + ex.markerNotes;
  const scopePolicyText = dlg.shareSafe
    ? totalExcluded > 0
      ? `Share-Safe copy (excludes ${ex.privateNotes} private note${ex.privateNotes === 1 ? "" : "s"}, ${ex.quoteOverrides} custom quote office${ex.quoteOverrides === 1 ? "" : "s"}, ${ex.markerNotes} marker note${ex.markerNotes === 1 ? "" : "s"})`
      : "Share-Safe copy (no private notes or custom quotes present)"
    : "Full backup (includes all private notes, custom quotes, and marker notes)";

  return `<div class="pf-form pf-summary-modal">
    <div class="pf-row pf-between">
      <h3 class="pf-h2" id="pf-dialog-title">Summary &amp; email</h3>
      <button type="button" class="pf-btn" data-act="dialog-close">Close</button>
    </div>
    <div class="pf-seg" role="group" aria-label="Summary or Email">
      <button type="button" data-act="sum-tab" data-v="summary" class="${isSummary ? "on" : ""}" aria-pressed="${isSummary}">Topic Summary</button>
      <button type="button" data-act="sum-tab" data-v="blurb" data-demo="summary-tab-email" class="${!isSummary ? "on" : ""}" aria-pressed="${!isSummary}">Email draft</button>
    </div>
    ${controls}
    ${notice ? `<div class="pf-callout warn pf-small">${escUi(notice)}</div>` : ""}
    ${previewTitle}
    <pre class="pf-summary-preview" aria-label="Rendered preview">${escUi(previewText)}</pre>
    ${feedback ? `<p class="pf-good pf-small" role="status">${esc(feedback)}</p>` : ""}
    <div class="pf-row pf-between pf-wrap pf-gap">
      <span class="pf-row pf-wrap">
        <button type="button" class="pf-btn on" data-act="sum-copy-rich">Copy Formatted (HTML + Text)</button>
        <button type="button" class="pf-btn" data-act="sum-copy-md">Copy Markdown</button>
      </span>
      <span class="pf-row pf-wrap">
        <span class="pf-small pf-muted">Reminders:</span>
        ${[90, 60, 30, 7]
          .map(
            (d) =>
              `<label class="pf-check pf-small"><input type="checkbox" data-act="sum-ics-alarm" data-v="${d}"${activeAlarms.has(d) ? " checked" : ""}/> ${d}d</label>`,
          )
          .join("")}
        ${hasActiveDlFilter ? `<label class="pf-check pf-small" title="Export only deadlines matching your active office and type filters">
          <input type="checkbox" data-act="sum-ics-filtered"${dlg.onlyFilteredICS ? " checked" : ""}/>
          Active filters only (${filteredDlCount} of ${totalDlCount})
        </label>` : ""}
        <label class="pf-check pf-small" title="Include past-due deadlines such as backward grace cutoffs in the .ics calendar export">
          <input type="checkbox" data-act="sum-ics-pastdue"${dlg.includePastDueICS ? " checked" : ""}/>
          Include past-due deadlines${pastDueCount > 0 ? ` (${pastDueCount})` : ""}
        </label>
        <button type="button" class="pf-btn" data-act="sum-download-ics" ${input.deadlines ? "" : "disabled"} title="Download RFC 5545 calendar (${esc(asOf)})">Download Calendar (.ics)${exportCount > 0 ? ` (${exportCount})` : ""}</button>
      </span>
    </div>
    <p class="pf-muted pf-small" data-testid="ics-uid-note">Calendar event UIDs are scoped to this plan. Re-importing an updated .ics for the same plan updates dates in place; if replacing an older export or switching to a copy, remove earlier calendar events or use a fresh calendar.</p>
    <div class="pf-summary-exports" role="group" aria-label="Export plan formats">
      <div class="pf-summary-exports-head">Share &amp; Export Files &middot; <span class="pf-pill">${dlg.shareSafe ? "Prepare Share-Safe copy" : "Save full backup"}</span></div>
      <div class="pf-callout info pf-small" data-testid="export-scope-summary">
        <strong>${escUi(planTitleText)}</strong> (<code>${esc(planIdText)}</code>) &middot; <strong>Offices:</strong> ${esc(officeText)} &middot; <strong>Exported dates:</strong> ${exportCount} &middot; <strong>Policy:</strong> ${esc(scopePolicyText)}
      </div>
      <div class="pf-row pf-wrap">
        <button type="button" class="pf-btn" data-act="sum-copy-link">Copy share link (#plan=)</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="csv">CSV</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="md">Markdown</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="packet">Review Packet (.html)</button>
        <button type="button" class="pf-btn" data-act="sum-export-sharesafe" title="Export a Share-Safe .ptplan.json copy with private notes and custom quotes removed">Prepare Share-Safe copy (.ptplan.json)</button>
        <button type="button" class="pf-btn" data-act="sum-export-backup" title="Download a complete backup including private notes and custom quotes">Save full backup (.ptplan.json)</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="ptnotes">Save notes (.ptnotes.json)</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="json">JSON</button>
        <button type="button" class="pf-btn" data-act="sum-export" data-v="print">Print / PDF</button>
      </div>
    </div>
  </div>`;
}

export const ICS_ESTIMATE_DISCLAIMER =
  "Estimate only. Schedules are unverified, and this is not legal advice or a docketing system. Confirm every date with the patent office and a qualified patent professional.";

export function buildCalendarICS(
  deadlines: ProjectDeadlinesReport,
  asOf: string,
  options: { includePastDue?: boolean; includeDisclaimer?: boolean; alarmDays?: number[]; grantDate?: string; planId?: string } = {},
): string {
  const includeDisclaimer = options.includeDisclaimer ?? true;
  const grantLabel = (() => {
    if (!options.grantDate || !/^\d{4}-\d{2}-\d{2}$/.test(options.grantDate)) return undefined;
    const [y, m, d] = options.grantDate.split("-").map(Number);
    const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
    return mon ? `${d} ${mon} ${y}` : prettyDate(options.grantDate);
  })();
  return renderDeadlinesICS(deadlines, defaultDTStampUTC(asOf), {
    planId: options.planId ?? (deadlines as { planId?: string }).planId,
    includePastDue: options.includePastDue ?? true,
    alarmDaysBefore: options.alarmDays ?? [30, 7],
    includeDisclaimer,
    calendarDescription: includeDisclaimer ? ICS_ESTIMATE_DISCLAIMER : undefined,
    grantDateForEstimateNote: grantLabel ?? "",
  });
}
