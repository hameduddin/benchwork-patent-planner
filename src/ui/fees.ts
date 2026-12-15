// Fee Planner results: grand total banner,
// stage subtotals strip, scenario comparison and per-office breakdown cards.

import {
  allowsUnitaryPatent,
  detectDateAnomalies,
  epHeadlineLabel,
  formatUnpricedItemTag,
  type ProjectDateKey,
} from "../engine/index.ts";
import { officeLabel, officeName, type Ctx } from "./ctx.ts";
import { isDate, prettyDate } from "./dates.ts";
import { esc, link } from "./html.ts";
import { formatMinor } from "./money.ts";
import {
  TARGET_CURRENCIES,
  activeOffices,
  directFilingDate,
  epPathGuidanceFor,
  grantDate,
  hasPostGrant,
  pctActive,
  pctFilingDate,
  priorityDate,
  type State,
} from "./state.ts";
import {
  anchorForFeeLine,
  anchorForFeeOffice,
  renderAnnotationsBar,
  renderNoteBadge,
  summarizeAnnotationsForAnchor,
} from "./annotations.ts";
import { excludedPill, renderMapCard } from "./map.ts";
import { countEdits } from "./rules.ts";
import { computeCostByYear, renderSpendGateStrip } from "./summary.ts";
import type { PlanLine } from "./types.ts";

const STAGE_SHORT: Record<string, string> = {
  firstFiling: "Filing",
  nationalPhase: "Entering each country",
  examination: "Exam",
  grant: "Grant",
  maintenance: "Maintenance",
  postGrantRemedy: "Remedies",
};

const INPUT_VAR_LABELS: Record<string, string> = {
  sheetCount: "Sheet count",
  pageCount: "Page count",
  pages: "Page count",
  sheets: "Sheet count",
  claimCount: "Claim count",
  independentCount: "Independent claims",
  wordCount: "Specification word count",
  claimsWordCount: "Claims word count",
};

/** Formats internal missing-input keys like `US:us.applicationSize:sheetCount` into plain labels (`US: Sheet count`). */
export function formatMissingInputLabel(raw: string): string {
  const parts = raw.split(":");
  if (parts.length >= 3) {
    const office = parts[0].trim();
    const varKey = parts[parts.length - 1].trim();
    const friendly = INPUT_VAR_LABELS[varKey] ?? varKey.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    return `${office}: ${friendly}`;
  }
  return raw;
}

/** Formats internal citation references like `attorney-fees.toml` cleanly for the web UI. */
export function formatUICitation(citation: string): string {
  return citation.replace(/\battorney-fees\.toml\b/gi, "bundled estimate");
}

function dedupeOfficePrefix(office: string, text: string): string {
  const escaped = office.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.trim().replace(new RegExp(`^(${escaped}\\s*:\\s*)+`, "i"), `${office}: `);
}

function translationBadge(ctx: Ctx, office: string): string {
  const src = ctx.cat.sources[office];
  if (!src || office.startsWith("WO.")) return "";
  const lang = src.translationLanguage;
  let text = "English";
  switch (src.translationRequired) {
    case "required":
      text = src.translationScope === "claimsOnly" ? `Claims Trans: ${lang}` : `Translation: ${lang} (Full)`;
      break;
    case "conditional":
      text = `Cond. Trans: ${lang}`;
      break;
    case "englishAccepted":
      text = "EN Accepted";
      break;
    case "none":
      text = lang && lang.toLowerCase() !== "english" ? `No translation (${lang})` : "English";
      break;
    default:
      text = src.translationRequired ? `Translation: ${src.translationRequired}` : "English";
  }
  return `<span class="pf-pill" title="${esc(src.translationNote)}">${esc(text)}</span>`;
}

function stripCard(label: string, amount: number | undefined, cur: string, mupm: number): string {
  return `<div class="pf-stat"><div class="pf-stat-label">${esc(label)}</div><div class="pf-stat-val">${formatMinor(amount ?? 0, cur, mupm)}</div></div>`;
}

function renderPartialTotal(plan: NonNullable<Ctx["plan"]>): string {
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  const missing = plan.missingFXCurrencies;
  let convertedMinor = 0;
  let hasConverted = false;
  const unconvByCur = new Map<string, { minor: number; mupm: number }>();
  for (const l of plan.lines) {
    if (!l.included) continue;
    if (l.convertedMinor !== undefined) {
      convertedMinor += l.convertedMinor;
      hasConverted = true;
    } else if (l.currency === t) {
      convertedMinor += l.amountMinor;
      hasConverted = true;
    } else {
      const prev = unconvByCur.get(l.currency);
      if (prev) prev.minor += l.amountMinor;
      else unconvByCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
    }
  }
  const parts: string[] = [];
  if (hasConverted) parts.push(formatMinor(convertedMinor, t, m));
  for (const [cur, info] of [...unconvByCur.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    parts.push(formatMinor(info.minor, cur, info.mupm));
  }
  if (parts.length > 0) {
    return `<div class="pf-total" data-testid="partial-total">${esc(parts.join(" + "))}</div>
      <div class="pf-warn pf-small">${esc(missing.join(", "))} exchange rate needed for a single ${esc(t)} total.</div>
      <div class="pf-row"><button type="button" class="pf-btn" data-act="fx-lookup">Look Up FX</button><button type="button" class="pf-btn" data-act="focus-fx">Enter Rate…</button></div>`;
  }
  return `<div class="pf-total warn">FX rate needed for ${esc(missing.join(", "))}</div>
    <div class="pf-row"><button type="button" class="pf-btn" data-act="fx-lookup">Look Up FX</button><button type="button" class="pf-btn" data-act="focus-fx">Enter Rate…</button></div>`;
}

function renderScopeCallout(ctx: Ctx): string {
  const { s, cat } = ctx;
  const active = activeOffices(s);
  const includedParts: string[] = ["Official government fees"];
  if (s.attorney) includedParts.push("est. attorney fees");
  if (s.translation) includedParts.push("est. translation fees");

  const omitted: string[] = [];
  const actions: string[] = [];
  if (!s.attorney) {
    omitted.push("attorney fees");
    actions.push(`<button type="button" class="pf-btn" data-act="enable-attorney">+ Add Attorney Estimates</button>`);
  }
  const hasTranslationOffice = active.some((o) => {
    const req = cat.sources[o]?.translationRequired;
    return req === "required" || req === "conditional";
  });
  if (!s.translation && hasTranslationOffice) {
    omitted.push("translation fees");
    actions.push(`<button type="button" class="pf-btn" data-act="enable-translation">+ Add Translation Estimates</button>`);
  }
  const epUndecided =
    (active.includes("EP") || active.includes("EP-UP")) &&
    s.epMode === "undecided" &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  if (epUndecided) {
    omitted.push("Europe after grant");
    actions.push(`<button type="button" class="pf-btn" data-act="focus-ep-path">+ Choose EP Post-Grant Path</button>`);
  }
  const summary =
    omitted.length > 0
      ? `${s.attorney || s.translation ? `Includes: ${includedParts.join(", ")}.` : "Official fees only."} Not included: ${omitted.join(", ")}.`
      : `Includes: ${includedParts.join(", ")}.`;
  return `<div class="pf-scope-callout pf-small" data-testid="scope-callout">
    <span>${esc(summary)}</span>
    ${actions.length ? `<span class="pf-row pf-wrap">${actions.join("")}</span>` : ""}
  </div>`;
}

function banner(ctx: Ctx): string {
  const { s, plan, cat } = ctx;
  if (!plan) return "";
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  const missing = plan.missingFXCurrencies;
  const customRuleEdits = countEdits(s.rules);
  const customBadge =
    customRuleEdits > 0
      ? ` <button type="button" class="pf-pill custom" data-act="rules-open" data-testid="custom-rules-badge" title="Edited fee rules are active in this estimate">Custom fee rules active (${customRuleEdits})</button>`
      : "";

  const paidSet = new Set(s.paidLines ?? []);
  const pastDueLines = plan.lines.filter((l) => l.included && l.dueDate && l.dueDate < ctx.asOf);
  const unpaidPastCount = pastDueLines.filter((l) => !paidSet.has(l.id)).length;
  let paidMinor = 0;
  let paidCount = 0;
  let allPaidConverted = true;
  for (const l of plan.lines) {
    if (!l.included || !paidSet.has(l.id)) continue;
    paidCount++;
    if (l.convertedMinor !== undefined) paidMinor += l.convertedMinor;
    else if (l.currency === t) paidMinor += l.amountMinor;
    else allPaidConverted = false;
  }

  const total =
    missing.length || plan.grandTotalConvertedMinor === undefined
      ? `<div class="pf-total-head">${renderPartialTotal(plan)}${customBadge}</div>`
      : `<div class="pf-row pf-wrap pf-total-head"><div class="pf-total" data-testid="grand-total">${formatMinor(plan.grandTotalConvertedMinor, t, m)}</div>${customBadge}</div>`;

  const paidSummary =
    paidCount > 0 && allPaidConverted && plan.grandTotalConvertedMinor !== undefined
      ? `<div class="pf-row pf-wrap pf-small" data-testid="paid-summary">
          <span class="pf-pill grace-broad">Already paid (${paidCount}): ${esc(formatMinor(paidMinor, t, m))}</span>
          <span class="pf-pill pf-pill-accent">Remaining: ${esc(formatMinor(Math.max(0, plan.grandTotalConvertedMinor - paidMinor), t, m))}</span>
          <button type="button" class="pf-linkbtn" data-act="clear-paid">Clear paid marks</button>
        </div>`
      : unpaidPastCount > 0
        ? `<div class="pf-row pf-wrap pf-small">
            <span class="pf-muted">${unpaidPastCount} past-dated fee item${unpaidPastCount === 1 ? "" : "s"} included as unpaid.</span>
            <button type="button" class="pf-linkbtn" data-act="mark-past-paid">Mark past fees as already paid</button>
          </div>`
        : "";

  let strip = "";
  const k = plan.kindSubtotals;
  if (k && (s.attorney || s.translation || k.attorney || k.translation)) {
    strip += `<div class="pf-stats">${stripCard("Official fees", k.official, t, m)}${s.attorney || k.attorney ? stripCard("Est. Attorney", k.attorney, t, m) : ""}${s.translation || k.translation ? stripCard("Est. Translation", k.translation, t, m) : ""}</div>`;
  }
  const st = plan.stageSubtotals;
  if (st) {
    const pills = (["firstFiling", "nationalPhase", "examination", "grant", "maintenance"] as const)
      .filter((key) => st[key] > 0)
      .map((key) => `<span class="pf-pill">${esc(STAGE_SHORT[key])} ${formatMinor(st[key], t, m)}</span>`)
      .join("");
    if (pills) strip += `<div class="pf-row pf-wrap"><span class="pf-muted pf-small">By Lifecycle Stage</span>${pills}</div>`;
  }

  const route = plan.filingRoute;
  const hybrid = pctActive(s) && Object.values(s.officeRoutes).includes("direct");
  const routeLabel = hybrid ? "Hybrid (Direct + PCT)" : route === "pctNationalPhase" ? "PCT National Phase" : "Direct Filing";
  const included = plan.lines.filter((l) => l.included).length;
  const activeExcludedCount = plan.lines.filter((l) => !l.included && s.excluded.includes(l.id)).length;
  const natActive = activeOffices(s).filter((o) => !o.startsWith("WO."));
  const natActiveCount = natActive.length;
  const missingRenewalOffices =
    s.stages.includes("maintenance") && s.years.length > 0
      ? natActive.filter(
          (o) =>
            !plan.lines.some((l) => l.office === o && l.stage === "maintenance") &&
            plan.routeNotes.some(
              (n) => n.includes(`direct filing in ${o}`) || n.startsWith(`${o} is closed to direct PCT`),
            ),
        )
      : [];
  const omittedItemCount = plan.unpricedItems.length + missingRenewalOffices.length;
  const officeCountLabel = pctActive(s)
    ? `${natActiveCount} active office${natActiveCount === 1 ? "" : "s"} (+ PCT RO/${s.ro.slice(3)})`
    : `${natActiveCount} active office${natActiveCount === 1 ? "" : "s"}`;
  const itemsIncludedLabel =
    omittedItemCount > 0
      ? `${included} of ${plan.lines.length + omittedItemCount} fee items included (${omittedItemCount} omitted or unpriced)`
      : `${included} of ${plan.lines.length} fee items included`;
  const meta = [
    `${routeLabel}${plan.pctISA ? ` (ISA/${esc(plan.pctISA)})` : ""}`,
    officeCountLabel,
    itemsIncludedLabel,
    activeExcludedCount ? `${activeExcludedCount} unchecked` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  let ep = "";
  const active = activeOffices(s);
  if ((active.includes("EP") || active.includes("EP-UP")) && ctx.epRoutes?.length) {
    const g = ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf);
    const classic = ctx.epRoutes.find((r) => r.mode === "classic")?.grandTotalMinor;
    const headline = epHeadlineLabel(s.epMode, g, hasPostGrant(s));
    ep = `<details class="pf-nested pf-ep" data-section="epCompare"${s.open.epCompare ? " open" : ""}><summary>${esc(headline)} · EP Route</summary>
      <div class="pf-small pf-strong">EPO Post-Grant Route Comparison</div>
      <div class="pf-muted pf-small">“Covers all selected states” reflects broadest coverage for your selected European states — not necessarily the lowest cost.</div>
      ${g.noUnitaryPatentNote ? `<div class="pf-warn pf-small">${esc(g.noUnitaryPatentNote)}</div>` : ""}
      ${ctx.epRoutes
        .filter((r) => (r.isAllowed || r.statusNote) && r.mode !== "undecided")
        .map(
          (r) => `<div class="pf-row pf-between"><span><strong>${esc(r.title)}</strong>${r.statusNote ? ` <span class="pf-tag warn">${esc(r.statusNote)}</span>` : r.isRecommended ? ' <span class="pf-tag" title="Broadest coverage for your selected states — not necessarily lowest cost">Covers all selected states</span>' : ""}<div class="pf-muted pf-small">${esc(r.detail)}</div></span>
            <span>${r.statusNote ? `<span class="pf-muted pf-small">${esc(r.statusNote)}</span>` : `${r.grandTotalMinor !== undefined && !r.missingFXCurrencies.length ? formatMinor(r.grandTotalMinor, r.targetCurrency, r.targetMinorUnitsPerMajor) : `FX needed: ${esc(r.missingFXCurrencies.join(", "))}`}${classic !== undefined && r.grandTotalMinor !== undefined && !r.missingFXCurrencies.length && r.mode !== "classic" && classic > r.grandTotalMinor ? ` <span class="pf-good">saves ${formatMinor(classic - r.grandTotalMinor, r.targetCurrency, r.targetMinorUnitsPerMajor)} vs. Classic</span>` : ""}
            ${s.epMode === r.mode ? '<span class="pf-tag">Selected</span>' : `<button type="button" class="pf-linkbtn" data-act="ep-mode" data-v="${esc(r.mode)}">Select This Route</button>`}`}</span></div>`
        )
        .join("")}
      ${s.epMode !== "undecided" ? `<button type="button" class="pf-linkbtn" data-act="ep-mode" data-v="undecided">Set Undecided</button>` : ""}
    </details>`;
  }

  const unverified = [...new Set((plan.unverifiedOffices ?? []).filter(
    (o) => !(o === "EP-UP" && !allowsUnitaryPatent(grantDate(s))),
  ))];
  const unverifiedBanner = unverified.length
    ? `<div class="pf-callout warn pf-small"><strong>Unverified schedules (${unverified.length}):</strong> ${esc(unverified.join(", "))} — bundled schedules are unverified by default; confirm amounts against each office’s official schedule.</div>`
    : "";
  const unpriced = plan.unpricedItems.length
    ? `<div class="pf-callout warn">Unpriced items (excluded from total): ${esc([...new Set(plan.unpricedItems.map(formatUnpricedItemTag))].join("; "))}</div>`
    : "";
  const formattedMissingInputs = [...new Set(plan.missingInputs.map(formatMissingInputLabel))];
  const missingInputs = formattedMissingInputs.length
    ? `<div class="pf-muted pf-small">Optional size inputs not entered (excess-size fees omitted): ${esc(formattedMissingInputs.join(", "))}</div>`
    : "";
  const missingRenewalsNotice = missingRenewalOffices.length
    ? `<div class="pf-callout warn pf-small" data-testid="missing-renewals-notice">Maintenance/renewal fees are not included for ${esc(missingRenewalOffices.join(", "))} because no direct filing date is set (enter a jurisdiction-specific filing date to include renewals, or add EP to cover via European Patent).</div>`
    : "";
  const grantUnsetNotice =
    !grantDate(s) && hasPostGrant(s)
      ? `<div class="pf-muted pf-small" data-testid="grant-unset-notice">Grant date is not set — US maintenance fees and EPO post-grant validation or Unitary Patent fees depend on a grant date to schedule accurately.</div>`
      : "";

  return `<section class="pf-banner">
    <div class="pf-row pf-between"><span class="pf-muted">Combined Estimate in
      <select class="pf-input pf-select-sm" data-act="target" aria-label="Target currency">${TARGET_CURRENCIES.map((c) => `<option${c === t ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></span>
      ${renderNoteBadge(s.annotations, "general:plan", "General Plan")}</div>
    ${total}
    ${renderScopeCallout(ctx)}
    ${paidSummary}
    ${strip}
    ${renderSpendGateStrip(plan, paidSet)}
    ${ep}
    <div class="pf-muted pf-small">${meta}</div>
    ${unverifiedBanner}${missingRenewalsNotice}${unpriced}${grantUnsetNotice}${missingInputs}
  </section>`;
}

const WARN_NOTE_RE =
  /closed|not available|no direct|is not used|no fees for|overlap|cannot have unitary effect|before 2023-06-01|before 2024-09-01|no filing date is given|no international filing date/i;

function routeNotes(notes: string[]): string {
  const unique = [...new Set(notes.map((n) => dedupeOfficePrefix(n.split(":")[0] ?? "", n)))];
  if (!unique.length) return "";
  return `<section class="pf-callout info"><div class="pf-strong pf-small">Filing route notes</div><ul>${unique
    .map((n) => `<li${WARN_NOTE_RE.test(n) ? ' class="warn"' : ""}>${esc(n)}</li>`)
    .join("")}</ul></section>`;
}

function holidayNoticesBanner(notices: string[] | undefined): string {
  const unique = [...new Set(notices ?? [])];
  if (!unique.length) return "";
  return `<section class="pf-callout info pf-small"><div class="pf-strong">Holiday calendar horizon</div><ul>${unique
    .map((n) => `<li>${esc(n)}</li>`)
    .join("")}</ul></section>`;
}

function renderRouteCompare(ctx: Ctx): string {
  const rows = ctx.routeCompare;
  if (!rows || rows.length < 2) return "";
  const { s } = ctx;
  const open = s.open.routeCompare !== false;
  const fmt = (amt: number | undefined, r: NonNullable<Ctx["routeCompare"]>[number]) =>
    amt === undefined ? (r.missingFX.length ? `FX (${r.missingFX.join(", ")})` : "—") : formatMinor(amt, r.targetCurrency, r.targetMinorUnitsPerMajor);
  return `<details class="pf-panel pf-nested" data-section="routeCompare" data-testid="direct-vs-pct"${open ? " open" : ""}>
    <summary class="pf-strong">Direct vs. PCT Comparison</summary>
    <p class="pf-muted pf-small">Side-by-side comparison for your selected offices, entity status, and years.</p>
    <div class="pf-tablewrap"><table class="pf-table"><thead><tr><th>Route</th><th class="r">Due Now / Filing</th><th class="r">Due by Month 30</th><th class="r">Combined Total</th><th></th></tr></thead><tbody>
    ${rows
      .map((r) => {
        const isCurrent = s.base === r.route;
        return `<tr>
          <td><strong>${esc(r.label)}</strong>${isCurrent ? ' <span class="pf-tag">Current</span>' : ""}</td>
          <td class="r">${esc(fmt(r.dueNowMinor, r))}</td>
          <td class="r">${esc(fmt(r.dueBy30mMinor, r))}</td>
          <td class="r pf-strong">${esc(fmt(r.totalMinor, r))}</td>
          <td class="r">${isCurrent ? '<span class="pf-muted pf-small">Active</span>' : `<button type="button" class="pf-btn" data-act="use-route" data-v="${esc(r.route)}">Use this</button>`}</td>
        </tr>`;
      })
      .join("")}
    </tbody></table></div>
  </details>`;
}

function renderCostByYear(ctx: Ctx): string {
  const { plan, s } = ctx;
  if (!plan) return "";
  const paidSet = new Set(s.paidLines ?? []);
  const rows = computeCostByYear(plan, paidSet);
  if (rows.length === 0) return "";
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  const maxMinor = rows.reduce((mx, r) => (r.convertedMinor !== undefined && r.convertedMinor > mx ? r.convertedMinor : mx), 0);
  const open = Boolean(s.open.costByYear);
  return `<details class="pf-panel pf-nested" data-section="costByYear" data-testid="cost-by-year"${open ? " open" : ""}>
    <summary class="pf-strong">Cost by Year (${rows.length} year${rows.length === 1 ? "" : "s"}${paidSet.size > 0 ? " · remaining unpaid" : ""})</summary>
    <div class="pf-tablewrap"><table class="pf-table"><thead><tr><th>Year</th><th class="r">Items</th><th>Share</th><th class="r">Total</th></tr></thead><tbody>
    ${rows
      .map((r) => {
        const pct =
          maxMinor > 0 && r.convertedMinor !== undefined
            ? Math.max(2, Math.round((r.convertedMinor * 100) / maxMinor))
            : 0;
        const amtText =
          r.convertedMinor !== undefined
            ? formatMinor(r.convertedMinor, t, m)
            : r.nativeTotals.map((n) => formatMinor(n.amountMinor, n.currency, n.minorUnitsPerMajor)).join(" + ");
        return `<tr>
          <td class="nowrap pf-strong">${esc(r.year)}</td>
          <td class="r">${r.itemCount}</td>
          <td class="pf-cby-bar-cell">${pct > 0 ? `<div class="pf-cby-bar" style="width:${pct}%" aria-hidden="true"></div>` : '<span class="pf-muted pf-small">—</span>'}</td>
          <td class="r nowrap pf-strong">${esc(amtText)}</td>
        </tr>`;
      })
      .join("")}
    </tbody></table></div>
  </details>`;
}

function compare(ctx: Ctx): string {
  const { s, compare: c } = ctx;
  if (!s.open.compare) {
    return `<section class="pf-panel"><div class="pf-row pf-between pf-wrap"><span class="pf-muted pf-small">Compare country bundles (Core, IP5, saved bundles)</span><button type="button" class="pf-btn" data-act="compare-run">Quick Compare Tiers</button></div></section>`;
  }
  const t = ctx.plan?.targetCurrency ?? s.target;
  const m = ctx.plan?.targetMinorUnitsPerMajor ?? 100;
  const rows = c?.rows ?? [];
  const showA = rows.some((r) => r.attorney);
  const showT = rows.some((r) => r.translation);
  const missing = [...new Set(rows.flatMap((r) => r.missingFX))];
  return `<section class="pf-panel"><div class="pf-row pf-between pf-wrap"><span class="pf-strong">Compare Country Scenarios</span>
      <span class="pf-row pf-wrap"><button type="button" class="pf-btn" data-act="compare-save">Save Current Bundle</button><button type="button" class="pf-btn" data-act="compare-csv">Export CSV</button><button type="button" class="pf-btn" data-act="compare-md">Export MD</button><button type="button" class="pf-btn" data-act="compare-close">Close</button></span></div>
    ${missing.length ? `<p class="pf-warn">FX rate needed for ${esc(missing.join(", "))}. <button type="button" class="pf-linkbtn" data-act="fx-lookup">Look Up FX</button></p>` : ""}
    <div class="pf-tablewrap"><table class="pf-table"><thead><tr><th>Bundle</th><th>Route</th><th>Offices</th><th>Trans. Req.</th><th class="r">Official fees</th>${showA ? '<th class="r">Est. Attorney</th>' : ""}${showT ? '<th class="r">Est. Translation</th>' : ""}<th class="r">Combined Total</th><th></th></tr></thead><tbody>
    ${rows
      .map(
        (r, i) => `<tr><td>${esc(r.name)}${r.removable ? ` <button type="button" class="pf-linkbtn" data-act="compare-remove" data-v="${i}" aria-label="Remove ${esc(r.name)}">×</button>` : ""}</td><td><span class="pf-tag">${esc(r.routeLabel ?? (s.base === "pct" ? "PCT" : "Direct"))}</span></td><td>${esc(r.offices.map(officeLabel).join(", "))}</td><td>${esc(r.translationOffices.join(", ") || "—")}</td>
        <td class="r">${formatMinor(r.official, t, m)}</td>${showA ? `<td class="r">${formatMinor(r.attorney, t, m)}</td>` : ""}${showT ? `<td class="r">${formatMinor(r.translation, t, m)}</td>` : ""}<td class="r pf-strong">${r.total === undefined ? "FX needed" : formatMinor(r.total, t, m)}</td>
        <td class="r">${r.id === "selection.current" ? '<span class="pf-muted pf-small">Current</span>' : `<button type="button" class="pf-btn" data-act="compare-use" data-v="${i}">Use this</button>`}</td></tr>`
      )
      .join("")}</tbody></table></div></section>`;
}

function lineRow(ctx: Ctx, l: PlanLine): string {
  const excluded = ctx.s.excluded.includes(l.id);
  const paid = (ctx.s.paidLines ?? []).includes(l.id);
  const isPastDated = Boolean(l.dueDate && l.dueDate < ctx.asOf);
  const kind = l.kind === "attorney" ? '<span class="pf-pill kind">Est. Attorney</span>' : l.kind === "translation" ? '<span class="pf-pill kind">Est. Translation</span>' : "";
  const src = l.sourceURL ? link(l.sourceURL, l.sourceLabel ?? "Source") : esc(formatUICitation(l.citation));
  const holParts: string[] = [];
  if (l.nominalDate) {
    holParts.push(
      `Rolled from ${esc(prettyDate(l.nominalDate))}${l.holidayAdjustmentNote ? `: ${esc(l.holidayAdjustmentNote)}` : ""}${l.holidaySourceURL ? ` · ${link(l.holidaySourceURL, l.holidaySourceLabel ?? "Holiday calendar")}` : ""}`,
    );
  } else if (l.holidayAdjustmentNote) {
    holParts.push(esc(l.holidayAdjustmentNote));
  }
  if (l.calendarHorizon) {
    holParts.push(
      `Closures for ${esc(l.calendarHorizon.office)} confirmed through ${esc(prettyDate(l.calendarHorizon.knownThrough))}`,
    );
  }
  const hol = holParts.length ? `<div class="pf-hol">${holParts.join(" · ")}</div>` : "";
  const sameCur = l.currency === ctx.plan?.targetCurrency;
  const noteBtn = renderNoteBadge(
    ctx.s.annotations,
    anchorForFeeLine(l.office, l.id),
    `${officeLabel(l.office)} · ${l.label}`,
    "pf-note-badge-sm",
  );
  const paidToggle =
    !excluded && (isPastDated || paid)
      ? `<label class="pf-check pf-small pf-paid-toggle"><input type="checkbox" data-act="toggle-paid" data-v="${esc(l.id)}"${paid ? " checked" : ""}/> <span>Already paid</span></label>`
      : "";
  return `<div class="pf-line ${excluded ? "excluded" : ""}${paid ? " paid" : ""}">
    <input type="checkbox" data-act="line" data-v="${esc(l.id)}" ${excluded ? "" : "checked"} aria-label="Include ${esc(l.label)}${l.yearNumber ? `, year ${l.yearNumber}` : ""}${l.dueDate ? `, due ${esc(l.dueDate)}` : ""} (${esc(l.office)})"/>
    <div class="pf-line-main">
      <div class="pf-line-top"><span class="pf-line-label">${esc(l.label)}</span>${paid ? '<span class="pf-pill grace-broad">Paid</span>' : ""}${kind}<span class="pf-pill">${esc(STAGE_SHORT[l.stage] ?? l.stage)}</span>${l.yearNumber ? `<span class="pf-pill">Y${esc(l.yearNumber)}</span>` : ""}${l.dueDate ? `<span class="pf-muted">${esc(prettyDate(l.dueDate))}</span>` : ""}${noteBtn}${paidToggle}</div>
      <div class="pf-muted pf-small">${src}${l.note ? ` · ${esc(l.note)}` : ""}</div>${hol}
    </div>
    <div class="pf-line-amt">${formatMinor(l.amountMinor, l.currency, l.minorUnitsPerMajor)}${!sameCur && l.convertedMinor !== undefined && ctx.plan ? `<div class="pf-muted pf-small">≈ ${formatMinor(l.convertedMinor, ctx.plan.targetCurrency, ctx.plan.targetMinorUnitsPerMajor)}</div>` : ""}</div>
  </div>`;
}

function officeCards(ctx: Ctx): string {
  const { s, plan, cat } = ctx;
  if (!plan) return "";
  const selected = activeOffices(s);
  const derived = plan.officeTotals.map((t) => t.office).filter((o) => !selected.includes(o));
  const order = [...selected.filter((o) => plan.officeTotals.some((t) => t.office === o)), ...derived];
  const activeExcludedCount = plan.lines.filter((l) => !l.included && s.excluded.includes(l.id)).length;
  const header = `<div class="pf-row pf-between pf-wrap pf-gap"><h2 class="pf-h2">Cost Breakdown</h2>${excludedPill(ctx)}<span class="pf-row pf-wrap pf-right">${activeExcludedCount ? `<span class="pf-pill warn">${activeExcludedCount} line${activeExcludedCount === 1 ? "" : "s"} unchecked</span>` : ""}<button type="button" class="pf-linkbtn" data-act="expand-all">Expand All</button><button type="button" class="pf-linkbtn" data-act="collapse-all">Collapse All</button></span></div>`;
  const cards = order
    .map((office) => {
      const t = plan.officeTotals.find((x) => x.office === office)!;
      const lines = plan.lines.filter((l) => l.office === office && (l.included || s.excluded.includes(l.id)));
      const includedLines = lines.filter((l) => l.included);
      // Reconcile multi-currency office lines (e.g., official EUR + attorney/translation USD) so card matches grand total.
      const nativeByCur = new Map<string, { minor: number; mupm: number }>();
      for (const l of includedLines) {
        const prev = nativeByCur.get(l.currency);
        if (prev) prev.minor += l.amountMinor;
        else nativeByCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
      }
      const curEntries = [...nativeByCur.entries()];
      const primaryDisplay =
        curEntries.length > 1
          ? curEntries.map(([c, info]) => formatMinor(info.minor, c, info.mupm)).join(" + ")
          : formatMinor(t.nativeTotalMinor, t.currency, t.minorUnitsPerMajor);
      const showConverted =
        t.convertedTotalMinor !== undefined && (curEntries.length > 1 || t.currency !== plan.targetCurrency);
      const converted = showConverted
        ? `<div class="pf-muted pf-small">≈ ${formatMinor(t.convertedTotalMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}</div>`
        : "";
      const entities = cat.entities[office] ?? [];
      const ov = s.entityOverrides[office];
      const entityMenu =
        entities.length > 1
          ? `<select class="pf-input pf-select-sm" data-act="entity-override" data-v="${esc(office)}" aria-label="Entity for ${esc(office)}"><option value="">Default (${esc(t.resolvedEntity)})</option>${entities
              .map((e) => `<option value="${esc(e)}"${ov === e ? " selected" : ""}>${esc(e)}</option>`)
              .join("")}</select>`
          : `<span class="pf-muted pf-small">${esc(t.resolvedEntity)}</span>`;
      const hasOverride = !!(s.attorneyOverrides[office] || s.translationOverrides[office]);
      const editBtn = (s.attorney || s.translation) && !office.startsWith("WO.")
        ? `<button type="button" class="pf-linkbtn" data-act="edit-estimate" data-v="${esc(office)}">Edit estimates…</button>${hasOverride ? '<span class="pf-tag">custom estimate</span>' : ""}`
        : "";
      const open = s.open[`office:${office}`] ?? false;
      const officeAnchor = anchorForFeeOffice(office);
      const officeNoteCount = summarizeAnnotationsForAnchor(s.annotations, officeAnchor).total;
      const officeNoteBtn = renderNoteBadge(
        s.annotations,
        officeAnchor,
        `${officeLabel(office)} — ${officeName(cat, office)}`,
        "pf-note-badge-sm",
      );
      return `<details class="pf-office" data-section="office:${esc(office)}"${open ? " open" : ""}>
        <summary>
          <span class="pf-office-head"><span class="pf-tri" aria-hidden="true">▸</span><span class="pf-office-code">${esc(officeLabel(office))}</span><span class="pf-muted">${esc(officeName(cat, office))}</span>${derived.includes(office) ? '<span class="pf-pill">EP Post-Grant</span>' : ""}${ctx.custom?.includes(office) ? `<span class="pf-pill custom" title="Values for this office were edited in this browser">custom rules</span>` : ""}${officeNoteCount > 0 ? `<span class="pf-pill pf-pill-accent">${officeNoteCount} note${officeNoteCount === 1 ? "" : "s"}</span>` : ""}</span>
          <span class="pf-office-amt">${esc(primaryDisplay)}${converted}</span>
        </summary>
        <div class="pf-office-meta pf-row pf-wrap">${entityMenu}${translationBadge(ctx, office)}${officeNoteBtn}${editBtn}${ctx.custom?.includes(office) ? `<button type="button" class="pf-linkbtn" data-act="rules-open" data-v="${esc(office)}">Review custom rules…</button>` : ""}${derived.includes(office) ? "" : `<button type="button" class="pf-linkbtn" data-act="toggle-mute" data-v="${esc(office)}">Exclude office</button>`}</div>
        ${t.unpricedItems.length ? `<div class="pf-callout warn pf-small">Unpriced: ${esc(t.unpricedItems.join(", "))}</div>` : ""}
        ${lines.length ? lines.map((l) => lineRow(ctx, l)).join("") : `<p class="pf-muted pf-small">No fee lines match the active phase/year filters.</p>`}
        <div class="pf-muted pf-small pf-foot">${t.scheduleAsOf ? `Schedule as of ${esc(prettyDate(t.scheduleAsOf))}` : ""}${t.sourceURL ? ` · ${link(t.sourceURL, t.sourceLabel ?? "Official fee schedule")}` : ""}</div>
      </details>`;
    })
    .join("");
  return header + cards;
}

function feeDateAnomaliesBanner(s: State): string {
  const dates: Partial<Record<ProjectDateKey, string>> = {};
  const df = directFilingDate(s);
  const pf = pctFilingDate(s);
  const pr = priorityDate(s);
  const gr = grantDate(s);
  if (df) dates.filing = df;
  if (pf) dates.pctFiling = pf;
  if (pr) dates.priority = pr;
  if (gr) dates.grant = gr;
  if (s.disclosure.on && isDate(s.disclosure.value)) dates.disclosure = s.disclosure.value;
  const anomalies = detectDateAnomalies(dates);
  if (!anomalies.length) return "";
  return `<section class="pf-callout error" role="alert" data-testid="fee-date-anomalies-banner"><div class="pf-strong">Date order warning</div><ul>${anomalies.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></section>`;
}

export function renderFees(ctx: Ctx): string {
  const { s, plan, planError } = ctx;
  const notesBar = renderAnnotationsBar(s, ctx.shareSafeExport ?? true, ctx.notesBarFeedback);
  const map = renderMapCard(ctx, "fees");
  const anomalies = feeDateAnomaliesBanner(s);
  if (!activeOffices(s).length) return anomalies + notesBar + map + `<p class="pf-empty">Select at least one active jurisdiction in the Settings sidebar to calculate official fees.</p>`;
  if (!s.stages.length) return anomalies + notesBar + map + `<p class="pf-empty">Select at least one lifecycle phase in the Settings sidebar to include fee items.</p>`;
  if (planError) return anomalies + notesBar + map + `<div class="pf-callout error">${esc(planError)}</div>`;
  if (!plan) return anomalies + notesBar + `<p class="pf-empty">Calculating…</p>`;
  return [
    anomalies,
    banner(ctx),
    renderRouteCompare(ctx),
    renderCostByYear(ctx),
    officeCards(ctx),
    routeNotes(plan.routeNotes),
    holidayNoticesBanner(plan.holidayNotices),
    notesBar,
    compare(ctx),
    map,
    `<p class="pf-muted pf-small">These figures are planning estimates. Official fees are paid in each office's own currency, so converted totals depend on the exchange rates used. Check each fee against the office's current schedule before paying.</p>`,
  ].join("");
}

