// Fee Planner results: 3-layer above-the-fold Hero Estimate, contextual Route/NPE/EP
// Quick Compare slot, collapsible World Map, and 4-lens breakdown (By Office, By Year,
// Full Comparison, Notes & Sharing).

import {
  allowsUnitaryPatent,
  detectDateAnomalies,
  epHeadlineLabel,
  formatUnpricedItemTag,
  type ProjectDateKey,
} from "../engine/index.ts";
import { officeLabel, officeName, type Ctx } from "./ctx.ts";
import { isDate, prettyDate } from "./dates.ts";
import { cleanUiText, esc, escUi, link } from "./html.ts";
import { formatMinor } from "./money.ts";
import {
  TARGET_CURRENCIES,
  activeOffices,
  directFilingDate,
  epPathGuidanceFor,
  grantDate,
  hasPostGrant,
  isMeaningfullyCustomized,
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
import { renderQuickTipIfActive } from "./tips.ts";
import type { PlanLine } from "./types.ts";

const STAGE_SHORT: Record<string, string> = {
  firstFiling: "Filing",
  nationalPhase: "National/regional entry",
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
  return `<span class="pf-pill" title="${escUi(src.translationNote)}">${escUi(text)}</span>`;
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
      <div class="pf-row pf-wrap"><button type="button" class="pf-btn on" data-act="resolve-missing-fx" data-testid="resolve-missing-fx-btn">Resolve ${missing.length} missing rate${missing.length === 1 ? "" : "s"}</button><button type="button" class="pf-btn" data-act="fx-lookup">Look Up FX</button><button type="button" class="pf-btn" data-act="focus-fx">Enter Rate…</button></div>`;
  }
  return `<div class="pf-total warn">FX rate needed for ${esc(missing.join(", "))}</div>
    <div class="pf-row pf-wrap"><button type="button" class="pf-btn on" data-act="resolve-missing-fx" data-testid="resolve-missing-fx-btn">Resolve ${missing.length} missing rate${missing.length === 1 ? "" : "s"}</button><button type="button" class="pf-btn" data-act="fx-lookup">Look Up FX</button><button type="button" class="pf-btn" data-act="focus-fx">Enter Rate…</button></div>`;
}

function renderReactiveGuardrail(ctx: Ctx): string {
  const { s, cat, plan } = ctx;
  if (!plan) return "";
  const blocks: string[] = [];
  const active = activeOffices(s);
  const transOffices = active.filter((o) => {
    const req = cat.sources[o]?.translationRequired;
    return !o.startsWith("WO.") && (req === "required" || req === "conditional");
  });
  if (!s.translation && transOffices.length > 0) {
    const verb = transOffices.length === 1 ? "requires" : "require";
    blocks.push(`<div class="pf-guardrail" data-testid="translation-guardrail" role="note">
      <span><strong>Translation excluded:</strong> ${esc(transOffices.join(", "))} ${verb} local-language translation, currently left out of your total.</span>
      <button type="button" class="pf-btn" data-act="enable-translation">+ Enable Translation Estimates</button>
    </div>`);
  }
  const excessLines = plan.lines.filter(
    (l) => l.included && l.kind === "official" && l.isExcessSizeSurcharge === true,
  );
  if (excessLines.length > 0) {
    const t = plan.targetCurrency;
    const m = plan.targetMinorUnitsPerMajor;
    const allConv = excessLines.every((l) => l.convertedMinor !== undefined || l.currency === t);
    const sumMinor = excessLines.reduce((acc, l) => acc + (l.convertedMinor ?? (l.currency === t ? l.amountMinor : 0)), 0);
    const offices = [...new Set(excessLines.map((l) => l.office))].join(", ");
    const amtText = allConv && sumMinor > 0 ? ` (${formatMinor(sumMinor, t, m)})` : "";
    const hasEpClaimSurcharge = excessLines.some(
      (l) => l.office === "EP" && /claim/i.test(`${l.id} ${l.label}`),
    );
    const trimPreviewBtn =
      hasEpClaimSurcharge && s.claims > 15
        ? `<button type="button" class="pf-btn" data-act="preview-trim-claims">Preview 15 claims</button>`
        : "";
    blocks.push(`<div class="pf-guardrail pf-guardrail-info" data-testid="excess-size-guardrail" role="note">
      <span><strong>Threshold surcharge active (${esc(offices)}):</strong> ${excessLines.length} excess claim or size fee item${excessLines.length === 1 ? "" : "s"} triggered${esc(amtText)}.</span>
      <span class="pf-row pf-wrap">${trimPreviewBtn}<button type="button" class="pf-linkbtn" data-act="focus-entity">Review claims &amp; size</button></span>
    </div>`);
  }
  if (ctx.guardrailPreview) {
    const gp = ctx.guardrailPreview;
    blocks.push(`<div class="pf-guardrail-preview" data-testid="guardrail-preview" role="status">
      <span class="pf-row pf-wrap">
        <strong>Preview:</strong>
        <span>${esc(gp.title)}</span>
        <span class="pf-guardrail-delta${gp.isCostUp ? " cost-up" : ""}">${esc(gp.deltaText)}</span>
        <span class="pf-muted pf-small">${esc(gp.detail)}</span>
      </span>
      <span class="pf-row pf-wrap">
        <button type="button" class="pf-btn on" data-act="${esc(gp.applyAct)}"${gp.applyValue ? ` data-v="${esc(gp.applyValue)}"` : ""}>Apply</button>
        <button type="button" class="pf-btn" data-act="guardrail-dismiss">Dismiss</button>
      </span>
    </div>`);
  }
  return blocks.join("");
}

const WARN_NOTE_RE =
  /closed|not available|no direct|is not used|no fees for|overlap|cannot have unitary effect|before 2023-06-01|before 2024-09-01|no filing date is given|no international filing date/i;

function banner(ctx: Ctx): string {
  const { s, plan, cat } = ctx;
  if (!plan) return "";
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  const missing = plan.missingFXCurrencies;
  const customRuleEdits = countEdits(s.rules);
  const customBadge =
    customRuleEdits > 0
      ? ` <button type="button" class="pf-pill custom" data-act="rules-open" data-testid="custom-rules-badge" title="Edited fee rules are active in this estimate">Custom fee rules (${customRuleEdits})</button>`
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

  const route = plan.filingRoute;
  const hybrid = pctActive(s) && Object.values(s.officeRoutes).includes("direct");
  const routeLabel = hybrid ? "Hybrid (Direct + PCT)" : route === "pctNationalPhase" ? "PCT National Phase" : "Direct Filing";
  const natActive = activeOffices(s).filter((o) => !o.startsWith("WO."));
  const natActiveCount = natActive.length;
  const officeCountLabel = pctActive(s)
    ? `${natActiveCount} office${natActiveCount === 1 ? "" : "s"} + RO/${s.ro.slice(3)}`
    : `${natActiveCount} office${natActiveCount === 1 ? "" : "s"}`;
  const isDefaultAssumptions = !isMeaningfullyCustomized(s) && !s.open.activeExample;
  const firstDateVal = priorityDate(s) ?? directFilingDate(s) ?? pctFilingDate(s) ?? grantDate(s);
  const firstDateLabel = priorityDate(s)
    ? `Priority ${prettyDate(priorityDate(s)!)}`
    : directFilingDate(s)
      ? `Filed ${prettyDate(directFilingDate(s)!)}`
      : pctFilingDate(s)
        ? `PCT ${prettyDate(pctFilingDate(s)!)}`
        : firstDateVal
          ? prettyDate(firstDateVal)
          : "No dates set";
  const officesCompact =
    natActive.length > 4
      ? `${natActive.slice(0, 4).join(", ")} +${natActive.length - 4}`
      : natActive.join(", ") || "None";

  const currSelect = `<select id="pf-hero-target" class="pf-input pf-select-sm pf-hero-curr" data-act="target" aria-label="Target currency">${TARGET_CURRENCIES.map((c) => `<option value="${esc(c)}"${c === s.target ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>`;
  const noteBadge = renderNoteBadge(s.annotations, "general:plan", "General Plan");

  const totalBlock =
    missing.length || plan.grandTotalConvertedMinor === undefined
      ? `<div class="pf-total-head"><div class="pf-row pf-wrap">${currSelect}${noteBadge}${customBadge}</div>${renderPartialTotal(plan)}</div>`
      : `<div class="pf-row pf-wrap pf-total-head"><div class="pf-total" data-testid="grand-total">${formatMinor(plan.grandTotalConvertedMinor, t, m)}</div>${currSelect}${noteBadge}${customBadge}</div>`;

  // Borderless Typographic Cost-Split Columns (clickable to cross-filter breakdown below!)
  const k = plan.kindSubtotals;
  const activeKind = ctx.activeFeeFilter?.kind;
  const splitParts: string[] = [];
  if (k) {
    splitParts.push(
      `<button type="button" class="pf-split-col${activeKind === "official" ? " active" : ""}" data-act="fee-filter-kind" data-v="official" aria-pressed="${activeKind === "official"}" title="Click to filter breakdown to official fees"><span>Official fees</span><strong>${formatMinor(k.official, t, m)}</strong></button>`,
    );
    if (s.attorney || k.attorney) {
      splitParts.push(
        `<button type="button" class="pf-split-col${activeKind === "attorney" ? " active" : ""}" data-act="fee-filter-kind" data-v="attorney" aria-pressed="${activeKind === "attorney"}" title="Click to filter breakdown to estimated attorney fees"><span>Est. Attorney</span><strong>${formatMinor(k.attorney, t, m)}</strong></button>`,
      );
    }
    if (s.translation || k.translation) {
      splitParts.push(
        `<button type="button" class="pf-split-col${activeKind === "translation" ? " active" : ""}" data-act="fee-filter-kind" data-v="translation" aria-pressed="${activeKind === "translation"}" title="Click to filter breakdown to estimated translation fees"><span>Est. Translation</span><strong>${formatMinor(k.translation, t, m)}</strong></button>`,
      );
    }
  }
  if (!s.attorney) {
    splitParts.push(`<button type="button" class="pf-split-cta-btn" data-act="enable-attorney">+ Add Attorney Estimates</button>`);
  }

  const paidSummary =
    paidCount > 0 && allPaidConverted && plan.grandTotalConvertedMinor !== undefined
      ? `<div class="pf-row pf-wrap pf-small" data-testid="paid-summary">
          <span class="pf-pill grace-broad" title="Total of fee lines marked Paid (sunk costs tracked separately from remaining budget)">Already paid (${paidCount}): ${esc(formatMinor(paidMinor, t, m))}</span>
          <span class="pf-pill pf-pill-accent" title="Remaining unpaid budget (Combined Estimate minus items marked Paid)">Remaining: ${esc(formatMinor(Math.max(0, plan.grandTotalConvertedMinor - paidMinor), t, m))}</span>
          <button type="button" class="pf-linkbtn" data-act="clear-paid">Clear paid marks</button>
        </div>`
      : unpaidPastCount > 0
        ? `<div class="pf-row pf-wrap pf-small">
            <span class="pf-muted">${unpaidPastCount} past-dated fee item${unpaidPastCount === 1 ? "" : "s"} included as unpaid.</span>
            <button type="button" class="pf-linkbtn" data-act="mark-past-paid">Mark past fees as already paid</button>
          </div>`
        : "";

  // Layer 2: Unified Timing (Spend Gates) | Lifecycle Stage Toggle
  const gateMode = s.open.gateMode === "stage" ? "stage" : "timing";
  let layer2Content = "";
  if (gateMode === "stage" && plan.stageSubtotals) {
    const st = plan.stageSubtotals;
    const cards = (["firstFiling", "nationalPhase", "examination", "grant", "maintenance"] as const)
      .filter((key) => st[key] > 0)
      .map(
        (key) =>
          `<div class="pf-stat"><div class="pf-stat-label">${esc(STAGE_SHORT[key])}</div><div class="pf-stat-val">${formatMinor(st[key], t, m)}</div></div>`,
      )
      .join("");
    layer2Content = cards ? `<div class="pf-stats">${cards}</div>` : "";
  } else {
    layer2Content = renderSpendGateStrip(plan, paidSet, {
      hideHeading: true,
      npeHighlight: pctActive(s) || Boolean(s.open.npeExpanded),
      activeGate: ctx.activeFeeFilter?.gate,
    });
  }

  const gatesTip = gateMode === "timing" ? renderQuickTipIfActive(ctx, "spend-gates") : "";
  const layer2 = layer2Content
    ? `<div class="pf-gate-section">
        <div class="pf-row pf-between pf-wrap">
          <span class="pf-gate-kicker">${gateMode === "stage" ? "By Lifecycle Stage" : `Budget by Timing${paidSet.size > 0 ? " (remaining unpaid)" : ""}`}</span>
          <div class="pf-seg pf-seg-xs" role="group" aria-label="Breakdown grouping">
            <button type="button" class="${gateMode === "timing" ? "on" : ""}" aria-pressed="${gateMode === "timing"}" data-act="gate-mode" data-v="timing">Timing</button>
            <button type="button" class="${gateMode === "stage" ? "on" : ""}" aria-pressed="${gateMode === "stage"}" data-act="gate-mode" data-v="stage">Lifecycle Stage</button>
          </div>
        </div>
        ${gatesTip ? `<div class="pf-qt-slot-gates">${gatesTip}</div>` : ""}
        ${layer2Content}
      </div>`
    : "";

  // Layer 3: Consolidated Single-Line Status Strip + Inline Drawers
  const included = plan.lines.filter((l) => l.included).length;
  const activeExcludedCount = plan.lines.filter((l) => !l.included && s.excluded.includes(l.id)).length;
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
  const itemsIncludedLabel =
    omittedItemCount > 0
      ? `${included} of ${plan.lines.length + omittedItemCount} items (${omittedItemCount} omitted)`
      : `${included} of ${plan.lines.length} fee items`;

  const unverified = [
    ...new Set((plan.unverifiedOffices ?? []).filter((o) => !(o === "EP-UP" && !allowsUnitaryPatent(grantDate(s))))),
  ];
  const uniqueRouteNotes = [...new Set(plan.routeNotes.map((n) => dedupeOfficePrefix(n.split(":")[0] ?? "", n)))];
  const uniqueHolidayNotices = [...new Set(plan.holidayNotices ?? [])];
  const formattedMissingInputs = [...new Set(plan.missingInputs.map(formatMissingInputLabel))];
  const grantUnset = !grantDate(s) && hasPostGrant(s);

  const active = activeOffices(s);
  const hasEP =
    (active.includes("EP") || active.includes("EP-UP")) &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  const epHeadline = hasEP
    ? epHeadlineLabel(s.epMode, ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf), hasPostGrant(s))
    : "";

  const scopeText =
    s.attorney && s.translation
      ? "Official + Attorney + Trans."
      : s.attorney
        ? "Official + Est. Attorney"
        : s.translation
          ? "Official + Est. Translation"
          : "Official fees only";

  // Layer 3: Single Calm Footer Line + Unified Notices Drawer (replaces 5-6 competing status pills!)
  const drawerKey = ctx.activeHeroDrawer ?? "";
  const caveatCount =
    (plan.unpricedItems.length ? 1 : 0) +
    (grantUnset ? 1 : 0) +
    (formattedMissingInputs.length ? 1 : 0);
  const noticeSectionCount =
    (unverified.length ? 1 : 0) +
    (uniqueRouteNotes.length ? 1 : 0) +
    (uniqueHolidayNotices.length ? 1 : 0) +
    (caveatCount > 0 ? 1 : 0);
  const hasWarnNotice = unverified.length > 0 || plan.unpricedItems.length > 0 || uniqueRouteNotes.some((n) => WARN_NOTE_RE.test(n));
  const noticesOpen = drawerKey === "notices" || drawerKey === "schedules" || drawerKey === "routenotes" || drawerKey === "holiday" || drawerKey === "caveats";

  let activeDrawerHtml = "";
  if (noticesOpen && noticeSectionCount > 0) {
    const sections: string[] = [];
    if (unverified.length) {
      sections.push(`<div><strong>Unverified bundled schedules (${unverified.length}):</strong> ${esc(unverified.join(", "))}. Bundled schedules are planning estimates compiled from published official sources; confirm amounts against each office’s current schedule before paying.</div>`);
    }
    if (uniqueRouteNotes.length) {
      sections.push(`<div><strong>Filing route notes (${uniqueRouteNotes.length})</strong><ul>${uniqueRouteNotes
        .map((n) => `<li${WARN_NOTE_RE.test(n) ? ' class="warn"' : ""}>${escUi(n)}</li>`)
        .join("")}</ul></div>`);
    }
    if (uniqueHolidayNotices.length) {
      sections.push(`<div><strong>Holiday calendar horizon</strong><ul>${uniqueHolidayNotices
        .map((n) => `<li>${escUi(n)}</li>`)
        .join("")}</ul></div>`);
    }
    if (plan.unpricedItems.length) {
      sections.push(`<div class="pf-warn"><strong>Unpriced items (excluded from total):</strong> ${esc([...new Set(plan.unpricedItems.map(formatUnpricedItemTag))].join("; "))}</div>`);
    }
    if (grantUnset) {
      sections.push(`<div class="pf-muted" data-testid="grant-unset-notice">Grant date is not set. US maintenance fees and EPO post-grant validation or Unitary Patent fees depend on a grant date to schedule accurately.</div>`);
    }
    if (formattedMissingInputs.length) {
      sections.push(`<div class="pf-muted">Optional size inputs not entered (excess-size fees omitted): ${esc(formattedMissingInputs.join(", "))}. <button type="button" class="pf-linkbtn" data-act="focus-entity">Enter size inputs</button></div>`);
    }
    activeDrawerHtml = `<div id="pf-hero-notices-drawer" class="pf-hero-drawer pf-notices-unified">${sections.join("")}</div>`;
  }

  const footerActions: string[] = [];
  if (activeExcludedCount > 0) {
    footerActions.push(`<button type="button" class="pf-linkbtn" data-act="recheck-all">${activeExcludedCount} unchecked · Re-check</button>`);
  }
  if (hasEP && s.epMode === "undecided") {
    footerActions.push(`<button type="button" class="pf-linkbtn" data-act="npe-open" data-v="ep">Compare EP UP vs. Classic</button>`);
  }
  if (noticeSectionCount > 0) {
    footerActions.push(
      `<button type="button" class="pf-notices-btn${hasWarnNotice ? " warn" : ""}${noticesOpen ? " on" : ""}" data-act="hero-drawer" data-v="notices" aria-expanded="${noticesOpen}" aria-controls="pf-hero-notices-drawer">${hasWarnNotice ? "⚠ " : ""}${noticeSectionCount} notice${noticeSectionCount === 1 ? "" : "s"} ${noticesOpen ? "&#9652;" : "&#9662;"}</button>`,
    );
  }

  const missingRenewalsCallout = missingRenewalOffices.length
    ? `<div class="pf-guardrail" data-testid="missing-renewals-notice" role="note"><span>Maintenance/renewal fees are not included for ${esc(missingRenewalOffices.join(", "))} because no direct filing date is set (enter a jurisdiction-specific filing date to include renewals, or add EP to cover via European Patent).</span></div>`
    : "";

  const maxYear = s.years.length ? Math.max(...s.years) : 0;
  const horizonOptions = [5, 10, 15, 20];
  const sortedYears = [...s.years].sort((a, b) => a - b);
  const maintenanceOn = s.stages.includes("maintenance");
  const isContiguousPreset =
    maintenanceOn &&
    horizonOptions.includes(maxYear) &&
    sortedYears.length === maxYear &&
    sortedYears.every((y, i) => y === i + 1);
  const horizonLabel = !maintenanceOn
    ? "Renewals off"
    : sortedYears.length === 0
      ? "No renewals"
      : isContiguousPreset
        ? `${maxYear} yr horizon`
        : `${sortedYears.length} custom yr${sortedYears.length === 1 ? "" : "s"}`;
  const heroPills = `<div class="pf-hero-pills" role="group" aria-label="Quick plan controls">
    <button type="button" class="pf-hero-pill-btn" data-act="hero-toggle-route" title="Click to switch between Direct Filing and PCT National Phase">${esc(routeLabel)}${plan.pctISA ? ` (ISA/${esc(plan.pctISA)})` : ""} <span class="pf-pill-caret" aria-hidden="true">&#8644;</span></button>
    <select class="pf-hero-pill-select" data-act="hero-entity" aria-label="Quick entity tier">
      <option value="standard"${s.entity === "standard" ? " selected" : ""}>Standard entity</option>
      <option value="small"${s.entity === "small" ? " selected" : ""}>Small entity</option>
      <option value="micro"${s.entity === "micro" ? " selected" : ""}>Micro entity</option>
    </select>
    <select class="pf-hero-pill-select" data-act="hero-horizon" aria-label="Quick renewal horizon">
      ${!isContiguousPreset ? `<option value="" selected>${esc(horizonLabel)}</option>` : ""}
      ${horizonOptions.map((yr) => `<option value="${yr}"${isContiguousPreset && maxYear === yr ? " selected" : ""}>${yr} yr horizon</option>`).join("")}
    </select>
  </div>`;

  return `<section class="pf-banner pf-hero-v2" id="pf-hero-card">
    <div class="pf-hero-top">
      <div class="pf-hero-left">
        <div class="pf-hero-kicker">
          <h2 id="pf-results-heading" class="pf-hero-title" tabindex="-1">Combined Estimate</h2>
          <span>&middot;</span>
          <span>${esc(officeCountLabel)}</span>
          ${isDefaultAssumptions ? '<span class="pf-pill warn" data-testid="default-assumptions-pill">Default assumptions</span>' : ""}
          <button type="button" class="pf-linkbtn pf-back-to-settings" data-act="jump-settings" data-testid="back-to-settings-btn">Back to settings</button>
        </div>
        <div class="pf-small pf-muted pf-hero-context" data-testid="hero-decision-context">
          <span>${esc(routeLabel)}</span> &middot; <span>${esc(firstDateLabel)}</span> &middot; <span>${esc(officesCompact)}</span>
        </div>
        ${heroPills}
        ${totalBlock}
      </div>
      <div class="pf-hero-split">${splitParts.join("")}</div>
    </div>
    ${paidSummary}
    ${renderReactiveGuardrail(ctx)}
    ${missingRenewalsCallout}
    ${layer2}
    ${renderQuickCompareSlot(ctx)}
    <div class="pf-hero-foot">
      <span class="pf-status-meta"><span data-testid="scope-callout">${esc(scopeText)}</span> &middot; ${esc(itemsIncludedLabel)}${hasEP && s.epMode !== "undecided" ? ` &middot; EP: ${esc(epHeadline.replace(/^EP\s*:\s*/i, ""))}` : ""}</span>
      <span class="pf-row pf-wrap">${footerActions.join("")}</span>
    </div>
    ${activeDrawerHtml}
  </section>`;
}

function renderRouteCompareTable(ctx: Ctx): string {
  const rows = ctx.routeCompare;
  if (!rows || rows.length < 2) {
    return `<p class="pf-muted pf-small">Select at least one active jurisdiction and phase to compare Direct Filing vs. PCT Route.</p>`;
  }
  const { s } = ctx;
  const fmt = (amt: number | undefined, r: NonNullable<Ctx["routeCompare"]>[number]) =>
    amt === undefined ? (r.missingFX.length ? `FX (${r.missingFX.join(", ")})` : "-") : formatMinor(amt, r.targetCurrency, r.targetMinorUnitsPerMajor);

  // Plain-English cash-flow takeaway (Pulley-style delta framing)
  const dir = rows.find((r) => r.route === "direct");
  const pct = rows.find((r) => r.route === "pct");
  let takeaway = "";
  if (
    dir &&
    pct &&
    dir.totalMinor !== undefined &&
    pct.totalMinor !== undefined &&
    dir.dueNowMinor !== undefined &&
    pct.dueNowMinor !== undefined &&
    dir.dueBy30mMinor !== undefined &&
    pct.dueBy30mMinor !== undefined
  ) {
    const totalDiff = pct.totalMinor - dir.totalMinor;
    const nowDiff = dir.dueNowMinor - pct.dueNowMinor;
    const totalPhrase =
      totalDiff >= 0
        ? `adds <strong>${esc(formatMinor(totalDiff, pct.targetCurrency, pct.targetMinorUnitsPerMajor))}</strong> over the full lifecycle`
        : `saves <strong>${esc(formatMinor(-totalDiff, pct.targetCurrency, pct.targetMinorUnitsPerMajor))}</strong> over the full lifecycle`;
    const deferralPhrase =
      nowDiff > 0
        ? ` while reducing Day-1 filing spend by <strong>${esc(formatMinor(nowDiff, pct.targetCurrency, pct.targetMinorUnitsPerMajor))}</strong>`
        : ` while keeping international flexibility through Month 30`;
    takeaway = `<div class="pf-npe-takeaway">
      <span><strong>Cash-flow takeaway:</strong> PCT route ${totalPhrase}${deferralPhrase}.</span>
      <button type="button" class="pf-btn" data-act="npe-tab" data-v="tiers">Compare NPE Tiers &rarr;</button>
    </div>`;
  }

  return `${takeaway}<div class="pf-tablewrap" data-testid="direct-vs-pct" data-demo="direct-vs-pct"><table class="pf-table"><thead><tr><th>Route</th><th class="r">Due Now / Filing</th><th class="r">Due by Month 30 (NPE)</th><th class="r">Combined Total</th><th></th></tr></thead><tbody>
    ${rows
      .map((r) => {
        const isCurrent = s.base === r.route;
        return `<tr${isCurrent ? ' class="pf-row-active"' : ""}>
          <td><strong>${esc(r.label)}</strong>${isCurrent ? ' <span class="pf-tag">Current</span>' : ""}</td>
          <td class="r">${esc(fmt(r.dueNowMinor, r))}</td>
          <td class="r">${esc(fmt(r.dueBy30mMinor, r))}</td>
          <td class="r pf-strong">${esc(fmt(r.totalMinor, r))}</td>
          <td class="r">${isCurrent ? '<span class="pf-muted pf-small">Active</span>' : `<button type="button" class="pf-btn" data-act="use-route" data-v="${esc(r.route)}">Use this</button>`}</td>
        </tr>`;
      })
      .join("")}
    </tbody></table></div>`;
}

function renderTiersCompareTable(ctx: Ctx): string {
  const { s, compare: c } = ctx;
  const t = ctx.plan?.targetCurrency ?? s.target;
  const m = ctx.plan?.targetMinorUnitsPerMajor ?? 100;
  const rows = c?.rows ?? [];
  const showA = rows.some((r) => r.attorney);
  const showT = rows.some((r) => r.translation);
  const missing = [...new Set(rows.flatMap((r) => r.missingFX))];
  const tableHtml = rows.length
    ? `<div class="pf-tablewrap"><table class="pf-table"><thead><tr><th>NPE Country Bundle</th><th>Route</th><th>Offices</th><th>Trans. Req.</th><th class="r">Official fees</th>${showA ? '<th class="r">Est. Attorney</th>' : ""}${showT ? '<th class="r">Est. Translation</th>' : ""}<th class="r">Combined Total</th><th></th></tr></thead><tbody>
    ${rows
      .map(
        (r, i) => `<tr${r.id === "selection.current" ? ' class="pf-row-active"' : ""}><td><strong>${esc(r.name)}</strong>${r.removable ? ` <button type="button" class="pf-linkbtn" data-act="compare-remove" data-v="${i}" aria-label="Remove ${esc(r.name)}">×</button>` : ""}</td><td><span class="pf-tag">${esc(r.routeLabel ?? (s.base === "pct" ? "PCT" : "Direct"))}</span></td><td>${esc(r.offices.map(officeLabel).join(", "))}</td><td>${esc(r.translationOffices.join(", ") || "-")}</td>
        <td class="r">${formatMinor(r.official, t, m)}</td>${showA ? `<td class="r">${formatMinor(r.attorney, t, m)}</td>` : ""}${showT ? `<td class="r">${formatMinor(r.translation, t, m)}</td>` : ""}<td class="r pf-strong">${r.total === undefined ? "FX needed" : formatMinor(r.total, t, m)}</td>
        <td class="r">${r.id === "selection.current" ? '<span class="pf-muted pf-small">Current</span>' : `<button type="button" class="pf-btn" data-act="compare-use" data-v="${i}">Use this</button>`}</td></tr>`,
      )
      .join("")}</tbody></table></div>`
    : `<div class="pf-row pf-between pf-wrap"><span class="pf-muted pf-small">Compare Core (US, CA, EP), IP5, and custom saved NPE country bundles side by side.</span><button type="button" class="pf-btn on" data-act="compare-run">Run NPE Tier Comparison</button></div>`;
  return `<div data-demo="compare-scenarios">
    ${missing.length ? `<p class="pf-warn">FX rate needed for ${esc(missing.join(", "))}. <button type="button" class="pf-linkbtn" data-act="fx-lookup">Look Up FX</button></p>` : ""}
    ${tableHtml}
    <div class="pf-row pf-between pf-wrap pf-gap">
      <button type="button" class="pf-btn" data-act="compare-save">+ Save Current Bundle</button>
      <span class="pf-row pf-wrap">
        <button type="button" class="pf-btn" data-act="compare-csv">Export CSV</button>
        <button type="button" class="pf-btn" data-act="compare-md">Export MD</button>
      </span>
    </div>
  </div>`;
}

function renderEPCompareTable(ctx: Ctx): string {
  const { s, cat } = ctx;
  const routes = ctx.epRoutes ?? [];
  if (!routes.length) return `<p class="pf-muted pf-small">Add EP and enable Grant or Maintenance phases to compare EPO post-grant routes.</p>`;
  const g = ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf);
  const classic = routes.find((r) => r.mode === "classic")?.grandTotalMinor;
  const rows = routes.filter((r) => (r.isAllowed || r.statusNote) && r.mode !== "undecided");
  return `<div>
    <p class="pf-muted pf-small">“Covers all selected states” reflects broadest coverage for your selected European states (${esc(s.epStates.join(", "))}), not necessarily the lowest cost.</p>
    ${g.noUnitaryPatentNote ? `<div class="pf-warn pf-small">${escUi(g.noUnitaryPatentNote)}</div>` : ""}
    <div class="pf-tablewrap"><table class="pf-table"><thead><tr><th>EPO Post-Grant Path</th><th class="r">Combined Total</th><th class="r">vs. Classic</th><th></th></tr></thead><tbody>
    ${rows
      .map((r) => {
        const isSel = s.epMode === r.mode;
        const totalText = r.statusNote
          ? r.statusNote
          : r.grandTotalMinor !== undefined && !r.missingFXCurrencies.length
            ? formatMinor(r.grandTotalMinor, r.targetCurrency, r.targetMinorUnitsPerMajor)
            : `FX needed: ${r.missingFXCurrencies.join(", ")}`;
        const savings =
          !r.statusNote &&
          classic !== undefined &&
          r.grandTotalMinor !== undefined &&
          !r.missingFXCurrencies.length &&
          r.mode !== "classic" &&
          classic > r.grandTotalMinor
            ? `<span class="pf-good">Saves ${formatMinor(classic - r.grandTotalMinor, r.targetCurrency, r.targetMinorUnitsPerMajor)}</span>`
            : r.mode === "classic"
              ? `<span class="pf-muted pf-small">Baseline</span>`
              : `<span class="pf-muted pf-small">-</span>`;
        return `<tr${isSel ? ' class="pf-row-active"' : ""}>
          <td><strong>${escUi(r.title)}</strong>${r.statusNote ? ` <span class="pf-tag warn">${escUi(r.statusNote)}</span>` : r.isRecommended ? ' <span class="pf-tag" title="Broadest coverage for your selected states">Covers all selected states</span>' : ""}<div class="pf-muted pf-small">${escUi(r.detail)}</div></td>
          <td class="r pf-strong">${escUi(totalText)}</td>
          <td class="r">${savings}</td>
          <td class="r">${r.statusNote ? "" : isSel ? '<span class="pf-tag">Selected</span>' : `<button type="button" class="pf-btn" data-act="ep-mode" data-v="${esc(r.mode)}">Select Route</button>`}</td>
        </tr>`;
      })
      .join("")}
    </tbody></table></div>
    ${s.epMode !== "undecided" ? `<div class="pf-gap"><button type="button" class="pf-linkbtn" data-act="ep-mode" data-v="undecided">Set EP Post-Grant Undecided</button></div>` : ""}
  </div>`;
}

function renderQuickCompareSlot(ctx: Ctx): string {
  const { s } = ctx;
  const active = activeOffices(s);
  const hasEP =
    (active.includes("EP") || active.includes("EP-UP")) &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  const pct = pctActive(s);
  const lensIsCompare = s.open.feeLens === "compare";
  // Calm default: stay as a crisp 1-line insight bar until user clicks to expand (or Full Comparison is open).
  const expanded = !lensIsCompare && s.open.npeExpanded === true;

  if (!expanded) {
    let summaryHtml = `<strong>Quick Compare:</strong> <span class="pf-muted">${lensIsCompare ? "Showing full comparison below." : `Compare Direct vs. PCT cash-flow deferral, NPE country tiers${hasEP ? ", or EPO Unitary Patent savings" : ""}.`}</span>`;
    if (!lensIsCompare && ctx.routeCompare && ctx.routeCompare.length === 2) {
      const direct = ctx.routeCompare.find((r) => r.route === "direct");
      const pctRow = ctx.routeCompare.find((r) => r.route === "pct");
      if (
        direct &&
        pctRow &&
        direct.totalMinor !== undefined &&
        pctRow.totalMinor !== undefined &&
        direct.dueNowMinor !== undefined &&
        pctRow.dueNowMinor !== undefined
      ) {
        const diff = pctRow.totalMinor - direct.totalMinor;
        const deferral = direct.dueNowMinor - pctRow.dueNowMinor;
        const t = direct.targetCurrency;
        const m = direct.targetMinorUnitsPerMajor;
        const diffWord = diff >= 0 ? `adds <strong>${formatMinor(diff, t, m)}</strong>` : `saves <strong>${formatMinor(Math.abs(diff), t, m)}</strong>`;
        const defPart = deferral > 0 ? `defers <strong>${formatMinor(deferral, t, m)}</strong> from Day 1 while it ` : "";
        summaryHtml = `<span><strong>${pct ? "PCT cash-flow takeaway:" : "Route takeaway:"}</strong> PCT ${defPart}${diffWord} over the lifecycle.</span>`;
      }
    }
    return `<div class="pf-insight-bar" data-testid="npe-compare-slot">
      ${summaryHtml}
      ${lensIsCompare ? "" : `<button type="button" class="pf-linkbtn nowrap" data-act="npe-open" data-v="route">Compare routes &amp; NPE tiers &#9662;</button>`}
    </div>`;
  }

  let tab = String(s.open.npeTab ?? "route");
  if (tab === "ep" && !hasEP) tab = "route";
  if (tab !== "route" && tab !== "tiers" && tab !== "ep") tab = "route";

  const body =
    tab === "tiers"
      ? renderTiersCompareTable(ctx)
      : tab === "ep"
        ? renderEPCompareTable(ctx)
        : renderRouteCompareTable(ctx);

  return `<section class="pf-npe-slot pf-npe-inline-drawer" data-testid="npe-compare-slot">
    <div class="pf-npe-head">
      <div class="pf-seg pf-seg-xs" role="tablist" aria-label="Quick compare view">
        <button type="button" id="pf-npe-tab-route" role="tab" class="${tab === "route" ? "on" : ""}" aria-selected="${tab === "route"}" aria-controls="pf-npe-panel" tabindex="${tab === "route" ? 0 : -1}" data-act="npe-tab" data-v="route">Direct vs. PCT</button>
        <button type="button" id="pf-npe-tab-tiers" role="tab" class="${tab === "tiers" ? "on" : ""}" aria-selected="${tab === "tiers"}" aria-controls="pf-npe-panel" tabindex="${tab === "tiers" ? 0 : -1}" data-act="npe-tab" data-v="tiers">NPE Country Tiers</button>
        ${hasEP ? `<button type="button" id="pf-npe-tab-ep" role="tab" class="${tab === "ep" ? "on" : ""}" aria-selected="${tab === "ep"}" aria-controls="pf-npe-panel" tabindex="${tab === "ep" ? 0 : -1}" data-act="npe-tab" data-v="ep">EP Post-Grant</button>` : ""}
      </div>
      <button type="button" class="pf-linkbtn" data-act="npe-minimize">Collapse</button>
    </div>
    <div id="pf-npe-panel" class="pf-npe-body" role="tabpanel" aria-labelledby="pf-npe-tab-${esc(tab)}">${body}</div>
  </section>`;
}

function renderCostByYearContent(ctx: Ctx): string {
  const { plan, s } = ctx;
  if (!plan) return "";
  const paidSet = new Set(s.paidLines ?? []);
  const effectivePlan = ctx.activeFeeFilter
    ? { ...plan, lines: plan.lines.filter((l) => lineMatchesFeeFilter(l, ctx)) }
    : plan;
  const rows = computeCostByYear(effectivePlan, paidSet);
  if (rows.length === 0) {
    return ctx.activeFeeFilter
      ? `<p class="pf-muted pf-small">No scheduled fee items match <strong>${esc(ctx.activeFeeFilter.label)}</strong>. <button type="button" class="pf-linkbtn" data-act="fee-filter-clear">Clear filter</button></p>`
      : `<p class="pf-muted pf-small">No scheduled fee items to group by year.</p>`;
  }
  const t = plan.targetCurrency;
  const m = plan.targetMinorUnitsPerMajor;
  const maxMinor = rows.reduce((mx, r) => (r.convertedMinor !== undefined && r.convertedMinor > mx ? r.convertedMinor : mx), 0);
  return `<div data-testid="cost-by-year">
    <p class="pf-muted pf-small">Projected annual cash outlay across ${rows.length} year${rows.length === 1 ? "" : "s"}${paidSet.size > 0 ? " (remaining unpaid)" : ""}.</p>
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
          <td class="pf-cby-bar-cell">${pct > 0 ? `<div class="pf-cby-bar" style="width:${pct}%" aria-hidden="true"></div>` : '<span class="pf-muted pf-small">-</span>'}</td>
          <td class="r nowrap pf-strong">${esc(amtText)}</td>
        </tr>`;
      })
      .join("")}
    </tbody></table></div>
  </div>`;
}

export function lineGateKey(l: PlanLine, asOf: string): string {
  const cutoff = (() => {
    if (!isDate(asOf)) return undefined;
    const d = new Date(`${asOf}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 30);
    return d.toISOString().slice(0, 10);
  })();
  switch (l.stage) {
    case "firstFiling":
      if (!l.dueDate || !isDate(l.dueDate) || !cutoff) return "now";
      return l.dueDate <= cutoff ? "now" : "year1";
    case "nationalPhase":
      return "npe30m";
    case "examination":
      if (l.dueDate && isDate(l.dueDate) && cutoff && l.dueDate <= cutoff) return "now";
      return "prosecution";
    case "grant":
      return "grant";
    case "maintenance":
      return l.phase === "preGrant" ? "prosecution" : "postGrant";
    case "postGrantRemedy":
      return "postGrant";
    default:
      return l.phase === "preGrant" ? "prosecution" : "postGrant";
  }
}

export function lineMatchesFeeFilter(l: PlanLine, ctx: Ctx): boolean {
  const f = ctx.activeFeeFilter;
  if (!f) return true;
  if (f.kind && l.kind !== f.kind) return false;
  if (f.gate) {
    if ((ctx.s.paidLines ?? []).includes(l.id)) return false;
    if (lineGateKey(l, ctx.plan?.asOf ?? ctx.asOf) !== f.gate) return false;
  }
  return true;
}

function lineRow(ctx: Ctx, l: PlanLine): string {
  const excluded = ctx.s.excluded.includes(l.id);
  const paid = (ctx.s.paidLines ?? []).includes(l.id);
  const isPastDated = Boolean(l.dueDate && l.dueDate < ctx.asOf);
  const matchesFilter = lineMatchesFeeFilter(l, ctx);
  const kind = l.kind === "attorney" ? '<span class="pf-pill kind">Est. Attorney</span>' : l.kind === "translation" ? '<span class="pf-pill kind">Est. Translation</span>' : "";
  const src = l.sourceURL ? link(l.sourceURL, cleanUiText(l.sourceLabel ?? "Source")) : escUi(formatUICitation(l.citation));
  const holParts: string[] = [];
  if (l.nominalDate) {
    holParts.push(
      `Rolled from ${esc(prettyDate(l.nominalDate))}${l.holidayAdjustmentNote ? `: ${escUi(l.holidayAdjustmentNote)}` : ""}${l.holidaySourceURL ? ` · ${link(l.holidaySourceURL, l.holidaySourceLabel ?? "Holiday calendar")}` : ""}`,
    );
  } else if (l.holidayAdjustmentNote) {
    holParts.push(escUi(l.holidayAdjustmentNote));
  }
  if (l.calendarHorizon) {
    holParts.push(
      `Closures for ${esc(l.calendarHorizon.office)} confirmed through ${esc(prettyDate(l.calendarHorizon.knownThrough))}`,
    );
  }
  const hol = holParts.length ? `<div class="pf-hol">${holParts.join(" · ")}</div>` : "";
  const formulaOpen = Boolean(ctx.s.open[`formula:${l.id}`]);
  const hasRuleDetail = Boolean(l.note || l.citation || l.sourceURL || hol);
  const formulaTrigger = hasRuleDetail
    ? `<button type="button" class="pf-linkbtn pf-line-rule-btn${formulaOpen ? " on" : ""}" data-act="toggle-open" data-v="formula:${esc(l.id)}" aria-expanded="${formulaOpen}" title="Inspect statutory citation and calculation notes">${formulaOpen ? "Hide rule" : "Rule"}</button>`
    : "";
  const formulaBox =
    formulaOpen && hasRuleDetail
      ? `<div class="pf-formula-box">${src}${l.note ? ` · ${escUi(l.note)}` : ""}${hol}</div>`
      : "";

  const sameCur = l.currency === ctx.plan?.targetCurrency;
  const lineAnchor = anchorForFeeLine(l.office, l.id);
  const hasNotes = summarizeAnnotationsForAnchor(ctx.s.annotations, lineAnchor).total > 0;
  const noteBtn = renderNoteBadge(
    ctx.s.annotations,
    lineAnchor,
    `${officeLabel(l.office)} · ${cleanUiText(l.label)}`,
    "pf-note-badge-sm",
  );
  const paidToggle = !excluded
    ? `<label class="pf-check pf-small pf-paid-toggle" title="Mark as already paid to track sunk costs separately. Updates Remaining total, Budget by Timing, and By Year without removing this item from your plan."><input type="checkbox" data-act="toggle-paid" data-v="${esc(l.id)}"${paid ? " checked" : ""}/> <span>${isPastDated || paid ? "Already paid" : "Paid"}</span></label>`
    : "";
  const isRecordedEvent = Boolean(
    (l.stage === "examination" && ctx.s.officeExamRequest?.[l.office]) ||
      isPastDated,
  );
  const statusKindBadge = paid
    ? '<span class="pf-pill grace-broad">Paid</span>'
    : ctx.whatIf?.session.isWhatIfActive
      ? '<span class="pf-pill warn">What-If</span>'
      : isRecordedEvent
        ? '<span class="pf-pill">Recorded</span>'
        : '<span class="pf-pill">Projected</span>';
  const driverLabel = (() => {
    if (l.stage === "examination" && ctx.s.officeExamRequest?.[l.office]) {
      return `Driver: ${l.office} exam request (${prettyDate(ctx.s.officeExamRequest[l.office])})`;
    }
    if (l.stage === "grant" || l.stage === "postGrantRemedy" || (l.stage === "maintenance" && l.phase === "postGrant")) {
      return `Driver: ${grantDate(ctx.s) ? `Grant (${prettyDate(grantDate(ctx.s)!)})` : "Filing / Priority"}`;
    }
    if (ctx.s.officeFiling[l.office]) return `Driver: ${l.office} filing (${prettyDate(ctx.s.officeFiling[l.office])})`;
    return `Driver: ${pctActive(ctx.s) ? "PCT / Priority" : "Filing / Priority"}`;
  })();
  const holidayLabel = l.dueDate
    ? l.nominalDate
      ? `Holiday adj: rolled from ${prettyDate(l.nominalDate)}`
      : ctx.s.adjustHolidays
        ? "Holiday adj: checked"
        : "Holiday adj: off"
    : "";
  const metaParts = [esc(STAGE_SHORT[l.stage] ?? l.stage)];
  if (l.yearNumber) metaParts.push(`Y${esc(l.yearNumber)}`);
  if (l.dueDate) metaParts.push(esc(prettyDate(l.dueDate)));
  metaParts.push(esc(driverLabel));
  if (holidayLabel) metaParts.push(esc(holidayLabel));
  const labelHtml = hasRuleDetail
    ? `<button type="button" class="pf-line-label-btn" data-act="toggle-open" data-v="formula:${esc(l.id)}" aria-expanded="${formulaOpen}">${escUi(l.label)}</button>`
    : `<span class="pf-line-label">${escUi(l.label)}</span>`;
  return `<div class="pf-line ${excluded ? "excluded" : ""}${paid ? " paid" : ""}${!matchesFilter ? " dimmed" : ""}">
    <input type="checkbox" data-act="line" data-v="${esc(l.id)}" ${excluded ? "" : "checked"} aria-label="Include ${escUi(l.label)}${l.yearNumber ? `, year ${l.yearNumber}` : ""}${l.dueDate ? `, due ${esc(l.dueDate)}` : ""} (${esc(l.office)})"/>
    <div class="pf-line-main">
      <div class="pf-line-top">${labelHtml}${statusKindBadge}${kind}${hasNotes ? noteBtn : ""}<span class="pf-line-hover-acts${formulaOpen ? " always" : ""}">${formulaTrigger}${hasNotes ? "" : noteBtn}${paidToggle}</span></div>
      <div class="pf-line-meta">${metaParts.join(" &middot; ")}</div>
      ${formulaBox}
    </div>
    <div class="pf-line-amt">${formatMinor(l.amountMinor, l.currency, l.minorUnitsPerMajor)}${!sameCur && l.convertedMinor !== undefined && ctx.plan ? `<div class="pf-muted pf-small">≈ ${formatMinor(l.convertedMinor, ctx.plan.targetCurrency, ctx.plan.targetMinorUnitsPerMajor)}</div>` : ""}</div>
  </div>`;
}

function officeCardsContent(ctx: Ctx): string {
  const { s, plan, cat } = ctx;
  if (!plan) return "";
  const selected = activeOffices(s);
  const derived = plan.officeTotals.map((t) => t.office).filter((o) => !selected.includes(o));
  const order = [...selected.filter((o) => plan.officeTotals.some((t) => t.office === o)), ...derived];
  const lineActionsTipHtml = renderQuickTipIfActive(ctx, "line-actions");
  let placedLineActionsTip = false;
  const cards = order
    .map((office) => {
      const t = plan.officeTotals.find((x) => x.office === office)!;
      const lines = plan.lines.filter((l) => l.office === office && (l.included || s.excluded.includes(l.id)));
      if (ctx.activeFeeFilter && !lines.some((l) => lineMatchesFeeFilter(l, ctx))) return "";
      const includedLines = lines.filter((l) => l.included);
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
      const editBtn =
        (s.attorney || s.translation) && !office.startsWith("WO.")
          ? `<button type="button" class="pf-linkbtn" data-act="edit-estimate" data-v="${esc(office)}">Edit estimates…</button>${hasOverride ? '<span class="pf-tag">custom estimate</span>' : ""}`
          : "";
      const open = s.open[`office:${office}`] ?? false;
      const officeAnchor = anchorForFeeOffice(office);
      const officeNoteCount = summarizeAnnotationsForAnchor(s.annotations, officeAnchor).total;
      const officeNoteBtn = renderNoteBadge(
        s.annotations,
        officeAnchor,
        `${officeLabel(office)} · ${officeName(cat, office)}`,
        "pf-note-badge-sm",
      );
      return `<details class="pf-office" data-section="office:${esc(office)}"${open ? " open" : ""}>
        <summary>
          <span class="pf-office-head"><span class="pf-tri" aria-hidden="true">▸</span><span class="pf-office-code">${esc(officeLabel(office))}</span><span class="pf-muted">${esc(officeName(cat, office))}</span>${derived.includes(office) ? '<span class="pf-pill">EP Post-Grant</span>' : ""}${ctx.custom?.includes(office) ? `<span class="pf-pill custom" title="Values for this office were edited in this browser">custom rules</span>` : ""}${officeNoteCount > 0 ? `<span class="pf-pill pf-pill-accent">${officeNoteCount} note${officeNoteCount === 1 ? "" : "s"}</span>` : ""}</span>
          <span class="pf-office-amt">${esc(primaryDisplay)}${converted}</span>
        </summary>
        <div class="pf-office-meta pf-row pf-wrap">${entityMenu}${translationBadge(ctx, office)}${officeNoteBtn}${editBtn}${ctx.custom?.includes(office) ? `<button type="button" class="pf-linkbtn" data-act="rules-open" data-v="${esc(office)}">Review custom rules…</button>` : ""}${derived.includes(office) ? "" : `<button type="button" class="pf-linkbtn" data-act="toggle-mute" data-v="${esc(office)}">Exclude office</button>`}</div>
        ${t.unpricedItems.length ? `<div class="pf-callout warn pf-small">Unpriced: ${esc([...new Set(t.unpricedItems.map(formatUnpricedItemTag))].join("; "))}</div>` : ""}
        ${(() => {
          if (open && lines.length && lineActionsTipHtml && !placedLineActionsTip) {
            placedLineActionsTip = true;
            return `<div class="pf-qt-slot-line">${lineActionsTipHtml}</div>`;
          }
          return "";
        })()}
        ${lines.length ? lines.map((l) => lineRow(ctx, l)).join("") : `<p class="pf-muted pf-small">No fee lines match the active phase/year filters.</p>`}
        <div class="pf-muted pf-small pf-foot">${t.scheduleAsOf ? `Schedule as of ${esc(prettyDate(t.scheduleAsOf))}` : ""}${t.sourceURL ? ` · ${link(t.sourceURL, t.sourceLabel ?? "Official fee schedule")}` : ""}</div>
      </details>`;
    })
    .join("");
  if (!cards && ctx.activeFeeFilter) {
    return `<div class="pf-callout info pf-small">No fee items match <strong>${esc(ctx.activeFeeFilter.label)}</strong> in the current selection. <button type="button" class="pf-linkbtn" data-act="fee-filter-clear">Clear filter</button></div>`;
  }
  return `<div class="pf-office-stack">${cards}</div>`;
}

function renderLensWorkspace(ctx: Ctx): string {
  const { s, plan } = ctx;
  if (!plan) return "";
  const rawLens = String(s.open.feeLens ?? "offices");
  const lens = rawLens === "years" || rawLens === "compare" || rawLens === "notes" ? rawLens : "offices";
  const officeCount = plan.officeTotals.length;
  const mapOfficeCount = activeOffices(s).filter((o) => !o.startsWith("WO.")).length;
  const noteCount = (s.annotations ?? []).length;
  const paidSet = new Set(s.paidLines ?? []);
  const yearPlan = ctx.activeFeeFilter
    ? { ...plan, lines: plan.lines.filter((l) => lineMatchesFeeFilter(l, ctx)) }
    : plan;
  const yearCount = computeCostByYear(yearPlan, paidSet).length;

  const active = activeOffices(s);
  const hasEP =
    (active.includes("EP") || active.includes("EP-UP")) &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  let body = "";
  if (lens === "years") {
    body = renderCostByYearContent(ctx);
  } else if (lens === "compare") {
    body = `<div class="pf-full-compare-lens">
      <div class="pf-strong pf-small pf-gap">Country Scenario Bundles</div>
      ${renderTiersCompareTable(ctx)}
      <div class="pf-strong pf-small pf-gap">Direct vs. PCT Comparison</div>
      ${renderRouteCompareTable(ctx)}
      ${hasEP ? `<div class="pf-strong pf-small pf-gap">EPO Post-Grant Path Comparison</div>${renderEPCompareTable(ctx)}` : ""}
    </div>`;
  } else if (lens === "notes") {
    const notesLensTip = !ctx.tips?.notesModalOpen ? renderQuickTipIfActive(ctx, "notes-annotation") : "";
    body = `${notesLensTip ? `<div class="pf-qt-slot-notes">${notesLensTip}</div>` : ""}<div data-demo="share-bar">${renderAnnotationsBar(s, ctx.shareSafeExport ?? true, ctx.notesBarFeedback, { inline: true })}</div>`;
  } else {
    body = officeCardsContent(ctx);
  }

  const activeExcludedCount = plan.lines.filter((l) => !l.included && s.excluded.includes(l.id)).length;
  const mapOpen = !!s.open["map:fees"];
  const mapToggleBtn = `<button type="button" class="pf-map-pill-btn${mapOpen ? " on" : ""}" data-act="toggle-open" data-v="map:fees" aria-expanded="${mapOpen}" title="${mapOpen ? "Hide" : "Show"} interactive world map">◍ Map (${mapOfficeCount}) ${mapOpen ? "▴" : "▾"}</button>`;
  const rightTools =
    lens === "offices"
      ? `<span class="pf-row pf-wrap">${excludedPill(ctx)}${activeExcludedCount ? `<span class="pf-pill warn">${activeExcludedCount} unchecked</span>` : ""}<button type="button" class="pf-linkbtn" data-act="expand-all">Expand All</button><button type="button" class="pf-linkbtn" data-act="collapse-all">Collapse All</button>${mapToggleBtn}</span>`
      : `<span class="pf-row pf-wrap">${mapToggleBtn}</span>`;
  const lensTitleMap: Record<string, string> = {
    offices: `Fee Breakdown by Office (${officeCount})`,
    years: `Projected Spend by Year (${yearCount})`,
    compare: "Full Scenario & Route Comparison",
    notes: `Notes & Sharing (${noteCount})`,
  };

  const filterBanner =
    ctx.activeFeeFilter && (lens === "offices" || lens === "years")
      ? `<div class="pf-filter-banner" role="status">
          <span>Filtered by <strong>${esc(ctx.activeFeeFilter.label)}</strong> (${lens === "years" ? "showing matching items by year" : "non-matching items dimmed below"})</span>
          <button type="button" class="pf-linkbtn" data-act="fee-filter-clear">Clear filter &times;</button>
        </div>`
      : "";

  return `<section class="pf-lens-card" data-testid="fee-lens-workspace">
    <div class="pf-lens-tabs">
      <div class="pf-lens-tab-list" role="tablist" aria-label="Fee breakdown views">
        <button type="button" id="pf-lens-tab-offices" class="pf-lens-tab${lens === "offices" ? " on" : ""}" role="tab" aria-selected="${lens === "offices"}" aria-controls="pf-lens-panel" tabindex="${lens === "offices" ? 0 : -1}" data-act="fee-lens" data-v="offices">By Office <span class="pf-tab-count">${officeCount}</span></button>
        <button type="button" id="pf-lens-tab-years" class="pf-lens-tab${lens === "years" ? " on" : ""}" role="tab" aria-selected="${lens === "years"}" aria-controls="pf-lens-panel" tabindex="${lens === "years" ? 0 : -1}" data-act="fee-lens" data-v="years">By Year${yearCount ? ` <span class="pf-tab-count">${yearCount}</span>` : ""}</button>
        <button type="button" id="pf-lens-tab-compare" class="pf-lens-tab${lens === "compare" ? " on" : ""}" role="tab" aria-selected="${lens === "compare"}" aria-controls="pf-lens-panel" tabindex="${lens === "compare" ? 0 : -1}" data-act="fee-lens" data-v="compare">Full Comparison</button>
        <button type="button" id="pf-lens-tab-notes" class="pf-lens-tab${lens === "notes" ? " on" : ""}" role="tab" aria-selected="${lens === "notes"}" aria-controls="pf-lens-panel" tabindex="${lens === "notes" ? 0 : -1}" data-act="fee-lens" data-v="notes">Notes &amp; Sharing${noteCount ? ` <span class="pf-tab-count">${noteCount}</span>` : ""}</button>
      </div>
      ${rightTools}
    </div>
    ${mapOpen ? renderMapCard(ctx, "fees", { embedded: true }) : ""}
    ${filterBanner}
    <div class="pf-print-lens">${esc(lensTitleMap[lens] ?? "Fee Breakdown")}</div>
    <div id="pf-lens-panel" class="pf-lens-body" role="tabpanel" aria-labelledby="pf-lens-tab-${esc(lens)}">${body}</div>
  </section>`;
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
  return `<section class="pf-callout error" role="alert" data-testid="fee-date-anomalies-banner"><div class="pf-strong">Date order warning</div><ul>${anomalies.map((a) => `<li>${escUi(a)}</li>`).join("")}</ul></section>`;
}

export function renderFees(ctx: Ctx): string {
  const { s, plan, planError } = ctx;
  const map = renderMapCard(ctx, "fees");
  const anomalies = feeDateAnomaliesBanner(s);
  if (!activeOffices(s).length) return anomalies + map + `<p class="pf-empty">Select at least one active jurisdiction in Plan Settings (or pick a starter scenario above) to calculate official fees.</p>`;
  if (!s.stages.length) return anomalies + map + `<p class="pf-empty">Select at least one lifecycle phase in Plan Settings to include fee items.</p>`;
  if (planError) return anomalies + map + `<div class="pf-callout error" role="alert">${escUi(planError)}</div>`;
  if (!plan) return anomalies + map + `<p class="pf-empty">Calculating…</p>`;
  return [
    anomalies,
    banner(ctx),
    renderLensWorkspace(ctx),
    `<p class="pf-muted pf-small">These figures are planning estimates. Official fees are paid in each office's own currency, so converted totals depend on the exchange rates used. Check each fee against the office's current schedule before paying.</p>`,
  ].join("");
}
