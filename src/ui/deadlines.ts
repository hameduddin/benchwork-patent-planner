// Project Deadlines tab, mirroring the desktop app's ProjectDeadlinesView:
// filters, banners, EPO fork summary and the Timeline / Compact / List views.

import { allowsUnitaryPatent, detectDateAnomalies, timelineMilestoneID, type ProjectDateKey } from "../engine/index.ts";
import { minorUnitsPerMajor } from "../engine/fx.ts";
import { officeLabel, type Ctx } from "./ctx.ts";
import { addMonths, isDate, prettyDate, relativeLabel } from "./dates.ts";
import { cleanUiText, esc, escUi, link, seg } from "./html.ts";
import { formatMinor } from "./money.ts";
import { DEADLINE_TYPES, activeOffices, directFilingDate, filingDate, grantDate, pctActive, pctFilingDate, priorityDate, type State } from "./state.ts";
import type { Milestone } from "./types.ts";
import {
  anchorForDeadlineItem,
  renderNoteBadge,
} from "./annotations.ts";
import { renderMapCard } from "./map.ts";
import { renderInteractiveTimeline } from "./timelineCanvas.ts";

export interface Item {
  id: string;
  office: string;
  category: string;
  title: string;
  date: string;
  windowStart?: string;
  end?: string;
  detail: string;
  fee?: string;
  sourceURL?: string;
  sourceLabel?: string;
  manualSource?: string;
  citation?: string;
  ambiguous?: string;
  holiday?: string;
  pastDue: boolean;
  color?: string;
  m?: Milestone;
}

/** Replaces legacy "patent counsel" phrasing at the UI presentation layer while preserving engine parity. */
export function roleNeutralDeadlinesText(text: string): string {
  return text
    .replace(/\b(?:a\s+)?qualified patent counsel\b/gi, "a qualified patent professional")
    .replace(/\b(with|from|of|by)\s+patent counsel\b/gi, "$1 a qualified patent professional")
    .replace(/\bpatent counsel\b/gi, "patent professionals");
}

function typeOf(category: string) {
  return DEADLINE_TYPES.find((t) => t.categories.includes(category));
}

function userDates(s: State): Item[] {
  const out: Item[] = [];
  const add = (id: string, title: string, date: string | undefined) => {
    if (date && isDate(date)) out.push({ id, office: "USER", category: "userDate", title, date, detail: "Date you entered", pastDue: false });
  };
  if (s.base === "direct") add(timelineMilestoneID("filing"), "Direct Filing Date", filingDate(s));
  if (pctActive(s) && s.pctFiling.on) add(timelineMilestoneID("pctFiling"), "PCT International Filing Date", s.pctFiling.value);
  const pr = priorityDate(s);
  if (pr && !(s.base === "direct" && s.syncPriority)) add(timelineMilestoneID("priority"), "Priority Date", pr);
  add(timelineMilestoneID("grant"), "Grant Date", grantDate(s));
  if (s.disclosure.on) add(timelineMilestoneID("disclosure"), s.disclosure.kind === "planned" ? "Planned Launch" : "Public Disclosure", s.disclosure.value);
  if (s.publication.on) add("user.date.publication", "Earliest Publication", s.publication.value);
  return out;
}

export function allItems(ctx: Ctx): Item[] {
  const { s, dl } = ctx;
  const items: Item[] = [];
  for (const m of dl?.milestones ?? []) {
    const fee =
      m.feeMinor !== undefined && m.currency
        ? formatMinor(m.feeMinor, m.currency, m.minorUnitsPerMajor ?? 100) +
          (m.convertedMinor !== undefined && m.convertedCurrency && m.convertedCurrency !== m.currency
            ? ` (≈ ${formatMinor(m.convertedMinor, m.convertedCurrency, minorUnitsPerMajor(m.convertedCurrency) ?? 100)})`
            : "")
        : undefined;
    const holidayParts: string[] = [];
    if (m.nominalDate) {
      holidayParts.push(`Rolled from ${prettyDate(m.nominalDate)}${m.holidayAdjustmentNote ? `: ${m.holidayAdjustmentNote}` : ""}`);
    } else if (m.holidayAdjustmentNote) {
      holidayParts.push(m.holidayAdjustmentNote);
    }
    if (m.calendarHorizon) {
      holidayParts.push(`Closures for ${m.calendarHorizon.office} confirmed through ${prettyDate(m.calendarHorizon.knownThrough)}`);
    }
    items.push({
      id: m.id,
      office: m.office,
      category: m.category,
      title: m.title,
      date: m.date,
      windowStart: m.windowStartDate && m.windowEndDate && m.windowStartDate !== m.windowEndDate ? m.windowStartDate : undefined,
      end: m.windowEndDate && m.windowEndDate !== m.date ? m.windowEndDate : undefined,
      detail: roleNeutralDeadlinesText(m.detail),
      fee,
      sourceURL: m.sourceURL,
      sourceLabel: m.sourceLabel,
      manualSource: m.manualSource,
      citation: m.citation,
      ambiguous: m.clarity === "conditionalOrAmbiguous" ? roleNeutralDeadlinesText(m.ambiguityNote ?? "Ambiguous / fact-dependent") : undefined,
      holiday: holidayParts.length ? holidayParts.join(" · ") : undefined,
      // A window that is still open (it ends today or later) isn't past due, even if it started earlier.
      pastDue: m.isPastDue && !(m.windowEndDate && m.windowEndDate >= ctx.asOf),
      m,
    });
  }
  // H12: Surface actionable forward disclosure grace-period deadlines in List, Compact, and Timeline views
  // with full span from disclosureDate -> deadlineDate (never ending early at Today).
  if (s.disclosure.on && isDate(s.disclosure.value) && dl?.graceAlerts?.length) {
    for (const a of dl.graceAlerts) {
      const cat = String(a.rule.category ?? "");
      const months = Number(a.rule.months ?? 0);
      if (!a.deadlineDate || !isDate(a.deadlineDate) || months <= 0 || cat === "narrowExceptions" || a.severity === "none") {
        continue;
      }
      const alreadyPresent = items.some(
        (it) => it.category === "gracePeriod" && it.office === a.office && it.date === a.deadlineDate,
      );
      if (alreadyPresent) continue;
      items.push({
        id: `grace.disclosure.${a.office.toLowerCase()}`,
        office: a.office,
        category: "gracePeriod",
        title: `${a.office} Grace Period Filing Cutoff (${months}m from disclosure)`,
        date: a.deadlineDate,
        windowStart: s.disclosure.value <= a.deadlineDate ? s.disclosure.value : undefined,
        end: s.disclosure.value < a.deadlineDate ? a.deadlineDate : undefined,
        detail: roleNeutralDeadlinesText(a.warning),
        pastDue: a.isExpired || a.deadlineDate < ctx.asOf,
      });
    }
  }
  // Section 7 #7: Synthesize 20-year statutory patent expiry estimate only if the engine didn't already emit native `termExpiry` milestones.
  const baseFiling = filingDate(s);
  if (baseFiling && isDate(baseFiling) && !items.some((it) => it.id === "expiry.20y" || it.category === "termExpiry")) {
    const expiryDate = addMonths(baseFiling, 240);
    items.push({
      id: "expiry.20y",
      office: "ALL",
      category: "renewal",
      title: "Estimated 20-year patent expiry (subject to PTA / SPC)",
      date: expiryDate,
      detail: `20 years from ${s.base === "pct" ? "PCT international" : "direct"} filing (${prettyDate(baseFiling)}). Actual expiry may vary by jurisdiction (e.g. US PTA/terminal disclaimer, EU SPC, or continuation filings).`,
      pastDue: expiryDate < ctx.asOf,
    });
  }
  items.push(...userDates(s));
  for (const n of s.notes) {
    items.push({ id: n.id, office: "NOTE", category: "customNote", title: n.title, date: n.start, end: n.end, detail: n.note, pastDue: false, color: n.color });
  }
  return items.sort((a, b) => (a.date === b.date ? a.office.localeCompare(b.office) : a.date < b.date ? -1 : 1));
}

export function visibleItems(ctx: Ctx): { items: Item[]; total: number } {
  const { s } = ctx;
  const all = allItems(ctx);
  const types = new Set(s.dlTypes);
  const years = new Set(s.years);
  const stages = new Set(s.stages);
  const items = all.filter((i) => {
    const t = typeOf(i.category);
    if (t && !types.has(t.id)) return false;
    if (s.dlHiddenOffices.includes(i.office === "USER" || i.office === "NOTE" ? "ALL" : i.office) && i.office !== "USER" && i.office !== "NOTE") return false;
    if (i.office === "ALL" && s.dlHiddenOffices.includes("ALL")) return false;
    if (i.m) {
      if (!stages.has(i.m.stage)) return false;
      if (i.m.yearNumber && !years.has(i.m.yearNumber)) return false;
    }
    return true;
  });
  return { items, total: all.length };
}

/** Fee text: the office amount, then the converted amount on its own line; a currency never splits from its amount. */
function feeHTML(fee: string | undefined): string {
  if (!fee) return "";
  const [native, converted] = fee.split(" (≈ ");
  const keep = (t: string) => `<span class="nowrap">${esc(t)}</span>`;
  return converted ? `${keep(native)}<br/><span class="pf-muted pf-small nowrap">≈ ${esc(converted.replace(/\)$/, ""))}</span>` : keep(native);
}

function filters(ctx: Ctx): string {
  const { s, dl } = ctx;
  const offices = [...new Set([...(dl?.milestones ?? []).map((m) => m.office), ...activeOffices(s)])].sort();
  const editing = ctx.editingMarkerId ? s.notes.find((n) => n.id === ctx.editingMarkerId) : undefined;
  const existingMarkersList = s.notes.length
    ? `<div class="pf-subpanel pf-small" data-testid="markers-manage-list">
        <div class="pf-strong">Custom markers (${s.notes.length})</div>
        ${s.notes
          .map(
            (n) => `<div class="pf-row pf-between pf-wrap" style="margin-top:0.25rem">
              <span><span class="pf-swatch" style="background:${esc(n.color)}"></span> <strong>${esc(n.title)}</strong> <span class="pf-muted">${esc(prettyDate(n.start))}${n.end ? ` – ${esc(prettyDate(n.end))}` : ""}</span></span>
              <span class="pf-row">
                <button type="button" class="pf-linkbtn" data-act="marker-edit" data-v="${esc(n.id)}">Edit</button>
                <button type="button" class="pf-linkbtn" data-act="marker-delete" data-v="${esc(n.id)}" aria-label="Delete ${esc(n.title)}">Delete</button>
              </span>
            </div>`,
          )
          .join("")}
      </div>`
    : "";
  return `<div class="pf-row pf-wrap pf-gap pf-dl-toolbar">
    <details class="pf-pop" data-section="dlTypes"${s.open.dlTypes ? " open" : ""}><summary>Types (${s.dlTypes.length}/${DEADLINE_TYPES.length}) ▾</summary><div class="pf-pop-body">
      <div class="pf-row"><button type="button" class="pf-btn" data-act="dl-types-all">All</button><button type="button" class="pf-btn" data-act="dl-types-key">Key Deadlines</button></div>
      ${DEADLINE_TYPES.map((t) => `<label class="pf-check"><input type="checkbox" data-act="dl-type" data-v="${t.id}"${s.dlTypes.includes(t.id) ? " checked" : ""}/> <span class="pf-swatch" style="background:${t.color}"></span><span>${esc(t.title)}</span></label>`).join("")}
    </div></details>
    <details class="pf-pop" data-section="dlOffices"${s.open.dlOffices ? " open" : ""}><summary>Offices (${offices.filter((o) => !s.dlHiddenOffices.includes(o)).length}/${offices.length}) ▾</summary><div class="pf-pop-body">
      <div class="pf-row"><button type="button" class="pf-btn" data-act="dl-offices-all">All</button><button type="button" class="pf-btn" data-act="dl-offices-none">None</button></div>
      ${offices.map((o) => `<label class="pf-check"><input type="checkbox" data-act="dl-office" data-v="${esc(o)}"${s.dlHiddenOffices.includes(o) ? "" : " checked"}/> <span>${o === "ALL" ? "Cross-Office (ALL)" : esc(officeLabel(o))}</span></label>`).join("")}
      <p class="pf-muted pf-small">Hides offices in Timeline, Compact, and List without removing them from Fee Planner.</p>
    </div></details>
    <details class="pf-pop" data-section="marker"${s.open.marker || editing ? " open" : ""}><summary>${editing ? "Edit Marker" : "+ Marker"}</summary><div class="pf-pop-body">
      <label class="pf-field">Title <input class="pf-input" id="pf-mk-title" placeholder="Team Review" value="${esc(editing?.title ?? "")}"/></label>
      <div class="pf-row pf-wrap">${["Team Review", "Product Launch", "Board Meeting"].map((p) => `<button type="button" class="pf-btn" data-act="marker-preset" data-v="${p}">${p}</button>`).join("")}</div>
      <label class="pf-field">Date <input type="date" class="pf-input" id="pf-mk-date" value="${esc(editing?.start ?? ctx.asOf)}"/></label>
      <label class="pf-field">End date (optional) <input type="date" class="pf-input" id="pf-mk-end" value="${esc(editing?.end ?? "")}"/></label>
      <label class="pf-field">Colour <select class="pf-input" id="pf-mk-color">${[["#6366f1", "Indigo"], ["#ec4899", "Pink"], ["#f97316", "Orange"], ["#14b8a6", "Teal"], ["#6b7280", "Grey"]].map(([v, l]) => `<option value="${v}"${editing?.color === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="pf-field">Note <input class="pf-input" id="pf-mk-note" value="${esc(editing?.note ?? "")}"/></label>
      <div class="pf-row pf-wrap">
        <button type="button" class="pf-btn on" data-act="marker-add">${editing ? "Save Marker" : "Add Marker"}</button>
        ${editing ? `<button type="button" class="pf-btn" data-act="marker-cancel-edit">Cancel</button>` : ""}
        ${s.notes.length && !editing ? `<button type="button" class="pf-btn" data-act="marker-clear">Clear markers (${s.notes.length})</button>` : ""}
      </div>
      ${existingMarkersList}
    </div></details>
    <span class="pf-right pf-row pf-wrap"><button type="button" class="pf-info-btn" data-act="grace-open" data-demo="btn-grace-periods" title="Reference: grace periods for disclosures made before filing, by office"><span aria-hidden="true">ⓘ</span> Grace periods</button><div class="pf-seg" role="group" aria-label="Deadline view">${([["timeline", "Timeline"], ["compact", "Compact"], ["list", "List"]] as const).map(([v, l]) => `<button type="button" data-act="dl-view" data-v="${v}"${v === "list" ? ' data-demo="view-list"' : ""} class="${v === s.dlView ? "on" : ""}" aria-pressed="${v === s.dlView}">${l}</button>`).join("")}</div></span>
  </div>`;
}

const WARN_NOTE_RE =
  /closed|not available|no direct|is not used|no fees for|overlap|cannot have unitary effect|before 2023-06-01|before 2024-09-01|no filing date is given|no international filing date/i;

function activeDateAnomalies(s: State): string[] {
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
  return detectDateAnomalies(dates);
}

function dedupeOfficePrefix(office: string, text: string): string {
  const trimmed = text.trim();
  const re = new RegExp(`^${office.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*`, "i");
  return trimmed.replace(re, "");
}

function renderDisclosureSummaryTop(ctx: Ctx): string {
  const { dl, s } = ctx;
  if (!s.disclosure.on || !dl?.graceAlerts?.length) return "";
  const usable = dl.graceAlerts.filter(
    (a) => a.deadlineDate && Number(a.rule.months ?? 0) > 0 && String(a.rule.category ?? "") !== "narrowExceptions" && a.severity !== "none",
  );
  const strict = dl.graceAlerts.filter(
    (a) => !usable.includes(a),
  );
  const headlineParts: string[] = [];
  if (usable.length) {
    const byDate = new Map<string, { offices: string[]; months: number; expired: boolean }>();
    for (const a of usable) {
      const key = `${a.deadlineDate}|${a.rule.months ?? ""}|${a.isExpired ? "1" : "0"}`;
      const entry = byDate.get(key) ?? { offices: [], months: Number(a.rule.months ?? 0), expired: a.isExpired };
      entry.offices.push(a.office);
      byDate.set(key, entry);
    }
    for (const [k, group] of byDate.entries()) {
      const d = k.split("|")[0];
      const officeSummary =
        group.offices.length > 6
          ? `${group.offices.slice(0, 5).join(", ")} + ${group.offices.length - 5} more`
          : group.offices.join(" & ");
      headlineParts.push(
        `${officeSummary}: ${group.expired ? "grace window expired on" : "file by"} ${prettyDate(d)} (${group.months}m grace)`,
      );
    }
  }
  const compact = dl.graceAlerts.length > 4;
  const strictSummary =
    strict.length > 6
      ? `${strict.slice(0, 5).map((a) => a.office).join(", ")} + ${strict.length - 5} more`
      : strict.map((a) => a.office).join(", ");
  if (strict.length) {
    headlineParts.push(
      `${strictSummary}: strict novelty / narrow exceptions only; likely unavailable for self-disclosure. Consult a qualified patent professional`,
    );
  }
  const pillsHtml = `<div class="pf-row pf-wrap">
      ${usable.map((a) => `<span class="pf-pill grace-${esc(a.severity)}" title="${escUi(roleNeutralDeadlinesText(a.warning))}">${esc(a.office)} · file by ${esc(prettyDate(a.deadlineDate))}${a.isExpired ? " (expired)" : ""}</span>`).join("")}
      ${strict.map((a) => `<span class="pf-pill grace-narrowExceptions" title="${escUi(roleNeutralDeadlinesText(a.warning))}">${esc(a.office)} · strict novelty (no general grace)</span>`).join("")}
    </div>`;
  const detailsList = `<ul class="pf-small">${dl.graceAlerts.map((a) => `<li><strong>${esc(a.office)}</strong>: ${escUi(dedupeOfficePrefix(a.office, roleNeutralDeadlinesText(a.warning)))}</li>`).join("")}</ul>`;
  // T7: Keep disclosure callout compact on phones even with 57+ offices by collapsing per-office details.
  const detailBlock = compact
    ? `<details class="pf-nested" data-section="disclosureDetails"${s.open.disclosureDetails ? " open" : ""}>
        <summary class="pf-small">Show office-by-office disclosure details (${dl.graceAlerts.length} offices: ${usable.length} with grace window, ${strict.length} strict novelty)</summary>
        ${pillsHtml}
        ${detailsList}
      </details>`
    : `${pillsHtml}${detailsList}`;
  return `<div class="pf-callout error" role="alert" data-testid="disclosure-answer-callout" data-demo="disclosure-banner">
    <div class="pf-strong">Public disclosure impact (${esc(prettyDate(s.disclosure.value))})</div>
    <p class="pf-small pf-gap">${escUi(headlineParts.join(". "))}.</p>
    ${detailBlock}
    <button type="button" class="pf-info-btn" data-act="grace-open"><span aria-hidden="true">ⓘ</span> Grace period details</button>
  </div>`;
}

const EXAM_CUTOFF_ANOMALY_RE =
  /^([A-Z]{2,3}(?:-[A-Z0-9]+)?):\s*Statutory examination request deadline \(([^)]+)\) falls after the grant date \(([^)]+)\)\..*$/i;

function formatExamCutoffNotice(raw: string): string | undefined {
  const m = EXAM_CUTOFF_ANOMALY_RE.exec(raw.trim());
  if (!m) return undefined;
  const [, office, examCutoff, grantDay] = m;
  return `${office}: Statutory examination request cutoff is ${prettyDate(examCutoff)} (${examCutoff}). Examination can be requested anytime up to that cutoff (often at filing); an expected grant on ${prettyDate(grantDay)} assumes examination is requested earlier.`;
}

function banners(ctx: Ctx, shown: number, total: number): string {
  const { dl, s } = ctx;
  if (!dl) return "";
  let out = "";
  const allAnomalies = [...new Set([...(dl.dateAnomalies ?? []), ...activeDateAnomalies(s)])];
  const examCutoffNotices: string[] = [];
  const anomalies: string[] = [];
  for (const w of allAnomalies) {
    const formatted = formatExamCutoffNotice(w);
    if (formatted) examCutoffNotices.push(formatted);
    else anomalies.push(w);
  }
  if (anomalies.length) {
    out += `<div class="pf-callout error" role="alert" data-testid="date-anomaly-banner"><div class="pf-strong">Date order issue detected</div>
      <ul class="pf-small">${anomalies.map((w) => `<li>${escUi(w)}</li>`).join("")}</ul>
      <div class="pf-small">Check your Filing, Priority, and Grant dates in the sidebar. Dates derived from an inverted order may be invalid.</div></div>`;
  }
  const pa = dl.priorityRestorationAlerts as unknown as { office: string; severity: string; message: string; cutoffDate: string; sourceURL: string; sourceLabel: string; standard: string }[];
  if (pa.length) {
    const expired = pa.some((a) => a.severity === "expired");
    out += `<div class="pf-callout ${expired ? "error" : "warn"}"${expired ? ' role="alert"' : ""}><div class="pf-strong">${expired ? "Priority Period Alert: Expired or Restoration Required" : "Priority Restoration Must Be Requested (12–14 Month Window)"}</div>
      <div class="pf-small pf-muted">Restoration of priority is not automatic: it must be formally requested, normally within 2 months of the 12-month deadline, and satisfy the office’s standard.</div>
      <ul class="pf-small">${pa.map((a) => `<li><strong>${esc(a.office)}</strong>: ${escUi(dedupeOfficePrefix(a.office, roleNeutralDeadlinesText(a.message)))} · Standard: ${esc(a.standard)} · Cutoff: ${esc(prettyDate(a.cutoffDate))} · ${link(a.sourceURL, a.sourceLabel)}</li>`).join("")}</ul></div>`;
  }

  // Fold non-critical informational banners into 1 compact Notices strip so the timeline sits cleanly above the fold.
  const upAllowed = allowsUnitaryPatent(grantDate(s));
  const unverified = [...new Set((dl.unverifiedScheduleWarnings ?? []).filter(
    (w) => !(!upAllowed && /^EP-UP\b/.test(w)),
  ))];
  const uniqueHol = [...new Set(dl.holidayNotices ?? [])];
  const uniqueRouteNotes = [...new Set(dl.routeNotes)];
  const infoSections: string[] = [];
  if (examCutoffNotices.length) {
    infoSections.push(`<div><strong>Examination request timing (${examCutoffNotices.length})</strong><ul>${examCutoffNotices.map((n) => `<li>${escUi(n)}</li>`).join("")}</ul></div>`);
  }
  if (unverified.length) {
    const offices = [...new Set(unverified.map((w) => w.split(" ")[0]))].sort();
    infoSections.push(`<div><strong>Unverified schedules (${offices.length}):</strong> ${esc(offices.join(", "))}. Bundled schedules are unverified by default; confirm against each office’s official schedule.<ul>${unverified.map((w) => `<li>${escUi(w)}</li>`).join("")}</ul></div>`);
  }
  if (uniqueHol.length) {
    infoSections.push(`<div><strong>Holiday calendar horizon</strong><ul>${uniqueHol.map((n) => `<li>${escUi(n)}</li>`).join("")}</ul></div>`);
  }
  if (uniqueRouteNotes.length) {
    const route = dl.filingRoute === "pctNationalPhase" ? "PCT National Phase" : "Direct Filing";
    infoSections.push(`<div><strong>${route}${dl.pctISA ? ` · ISA/${esc(dl.pctISA)}` : ""} route notes</strong><ul>${uniqueRouteNotes.map((n) => `<li${WARN_NOTE_RE.test(n) ? ' class="warn"' : ""}>${escUi(n)}</li>`).join("")}</ul></div>`);
  }
  if (dl.counselNotice) {
    infoSections.push(`<div class="pf-muted">${escUi(roleNeutralDeadlinesText(dl.counselNotice))}</div>`);
  }
  if (infoSections.length) {
    const hasWarn = unverified.length > 0 || uniqueHol.length > 0 || uniqueRouteNotes.some((n) => WARN_NOTE_RE.test(n));
    out += `<details class="pf-dl-notices" data-section="dlNotices"${s.open.dlNotices ? " open" : ""}>
      <summary class="pf-row pf-between pf-small">
        <span class="pf-muted">Informational projections: confirm every date with a qualified patent professional.</span>
        <span class="pf-notices-btn${hasWarn ? " warn" : ""}">${hasWarn ? "⚠ " : ""}${infoSections.length} notice${infoSections.length === 1 ? "" : "s"} &#9662;</span>
      </summary>
      <div class="pf-hero-drawer pf-notices-unified">${infoSections.join("")}</div>
    </details>`;
  }
  if (shown < total) out += `<div class="pf-muted pf-small">Showing ${shown} of ${total} items matching the active Types, Offices, Phases, and Years filters. <button type="button" class="pf-linkbtn" data-act="dl-show-all">Show All</button></div>`;
  return out;
}

function epFork(ctx: Ctx): string {
  const f = ctx.dl?.epPostGrantFork;
  if (!f || ctx.s.dlView === "timeline") return "";
  const t = f.targetCurrency;
  const conv = (v: number | undefined) => (v !== undefined && t ? ` (≈ ${formatMinor(v, t, 100)})` : "");
  const upSummary = f.unitaryRequestDeadline ? `UP 1m ${esc(prettyDate(f.unitaryRequestDeadline))} vs. ` : "No UP for this grant date vs. ";
  return `<details class="pf-nested pf-panel"><summary>EPO Post-Grant Fork: UP vs. Classic · ${upSummary}Classic ≥3m ${esc(prettyDate(f.classicValidationDeadline))}</summary>
    <div class="pf-grid2 pf-gap">
      <div><div class="pf-strong">Unitary Patent</div><div class="pf-small">${f.unitaryRequestDeadline ? `Request by ${esc(prettyDate(f.unitaryRequestDeadline))}` : "Not available for this grant date"}</div>
        <div class="pf-small">10-year renewals: ${f.upCumulative10YearEUR !== undefined ? formatMinor(f.upCumulative10YearEUR, "EUR", 100) : "-"}${conv(f.upCumulative10YearConverted)}</div>
        <div class="pf-small">20-year renewals: ${f.upCumulative20YearEUR !== undefined ? formatMinor(f.upCumulative20YearEUR, "EUR", 100) : "-"}${conv(f.upCumulative20YearConverted)}</div>
        ${f.participatingUPStates.length ? `<div class="pf-muted pf-small">Covers (${f.participatingUPStates.length}): ${esc(f.participatingUPStates.join(", "))}</div>` : ""}${f.unitaryGuideURL ? link(f.unitaryGuideURL, f.unitaryGuideLabel ?? "Unitary Patent guide") : ""}</div>
      <div><div class="pf-strong">Classic Validation</div><div class="pf-small">Validate by ${esc(prettyDate(f.classicValidationDeadline))}; 3-month EPC minimum, though some states allow longer</div>
        <div class="pf-small">10-year renewals: ${f.classicCumulative10YearEUR !== undefined ? formatMinor(f.classicCumulative10YearEUR, "EUR", 100) : "-"}${conv(f.classicCumulative10YearConverted)}</div>
        <div class="pf-small">20-year renewals: ${f.classicCumulative20YearEUR !== undefined ? formatMinor(f.classicCumulative20YearEUR, "EUR", 100) : "-"}${conv(f.classicCumulative20YearConverted)}</div>
        <div class="pf-muted pf-small">Selected: ${esc(f.selectedClassicStates.join(", ") || "-")}</div>${f.classicGuideURL ? link(f.classicGuideURL, f.classicGuideLabel ?? "National validation guide") : ""}</div>
    </div>
    ${f.notes.length ? `<ul class="pf-small">${f.notes.map((n) => `<li>${escUi(n)}</li>`).join("")}</ul>` : ""}
  </details>`;
}

/** "You" for your own dates, "Marker" for markers, else the office label. */
function officeText(office: string): string {
  return office === "USER" ? "You" : office === "NOTE" ? "Marker" : officeLabel(office);
}

function categoryPill(category: string, color?: string): string {
  const t = typeOf(category);
  return `<span class="pf-pill cat" style="--c:${color ?? t?.color ?? "#888"}">${esc(t?.title ?? category)}</span>`;
}

function sourceLine(i: Item): string {
  const parts: string[] = [];
  if (i.sourceURL) parts.push(link(i.sourceURL, cleanUiText(i.sourceLabel ?? "Source")));
  else if (i.citation) parts.push(escUi(i.citation));
  if (i.manualSource) parts.push(escUi(i.manualSource));
  return parts.join(" · ");
}

function renderNextDeadlineCard(ctx: Ctx, items: Item[]): string {
  const upcoming = items.filter((i) => !i.pastDue && i.date >= ctx.asOf && i.category !== "userDate" && i.category !== "customNote");
  const next = upcoming[0];
  if (!next) return "";
  return `<section class="pf-callout info pf-next-deadline" data-testid="next-deadline-card">
    <div class="pf-row pf-between pf-wrap">
      <span><span class="pf-tag">Next upcoming deadline</span> <strong>${esc(prettyDate(next.date))}</strong> <span class="pf-muted pf-small">(${esc(relativeLabel(next.date, ctx.asOf))})</span></span>
      <span class="pf-strong">${escUi(officeText(next.office))} · ${escUi(next.title)}</span>
      ${next.fee ? `<span class="pf-small pf-strong">${feeHTML(next.fee)}</span>` : ""}
    </div>
  </section>`;
}

function renderDeadlineTableRows(ctx: Ctx, list: Item[]): string {
  return list
    .map(
      (i) => `<tr class="${i.pastDue ? "past" : ""}"><td class="nowrap pf-dl-date" data-col="date">${esc(prettyDate(i.date))}${i.end && i.end !== i.date ? `<div class="pf-muted pf-small">to ${esc(prettyDate(i.end))}</div>` : ""}<div class="pf-muted pf-small">${esc(relativeLabel(i.date, ctx.asOf))}</div></td>
      <td class="pf-dl-office" data-col="office">${esc(officeText(i.office))}</td><td class="pf-dl-cat" data-col="category">${categoryPill(i.category, i.color)}</td>
      <td class="pf-dl-milestone" data-col="milestone"><div><strong>${escUi(i.title)}</strong>${i.ambiguous ? ` <span class="pf-pill warn" title="${escUi(i.ambiguous)}">Ambiguous / Fact-Dependent</span>` : ""} ${renderNoteBadge(ctx.s.annotations, anchorForDeadlineItem(i), cleanUiText(`${officeText(i.office)} · ${i.title}`), "pf-note-badge-sm")}${i.office === "NOTE" ? ` <button type="button" class="pf-linkbtn" data-act="marker-edit" data-v="${esc(i.id)}">Edit</button> <button type="button" class="pf-linkbtn" data-act="marker-delete" data-v="${esc(i.id)}">Delete</button>` : ""}</div>${i.detail ? `<div class="pf-muted pf-small">${escUi(i.detail)}</div>` : ""}<div class="pf-small">${sourceLine(i)}</div>${i.holiday ? `<div class="pf-hol">${escUi(i.holiday)}</div>` : ""}</td>
      <td class="r pf-fee pf-dl-fee" data-col="fee">${feeHTML(i.fee)}</td></tr>`
    )
    .join("");
}

function isPastItem(i: Item, asOf: string): boolean {
  if (i.pastDue) return true;
  const endOrDate = i.end ?? i.date;
  return endOrDate < asOf;
}

function listView(ctx: Ctx, items: Item[]): string {
  const remedies = ctx.dl?.lifecycleAdvisories ?? [];
  const upcoming = items.filter((i) => !isPastItem(i, ctx.asOf));
  const past = items.filter((i) => isPastItem(i, ctx.asOf));
  const tableHead = `<div class="pf-tablewrap pf-deadlines-wrap"><table class="pf-table pf-deadlines-table"><thead><tr><th>Date</th><th>Office</th><th>Category</th><th>Milestone</th><th class="r">Fee / Action</th></tr></thead><tbody>`;
  const upcomingBlock = upcoming.length
    ? `<div class="pf-strong pf-small">Upcoming Deadlines &amp; Dates (${upcoming.length})</div>${tableHead}${renderDeadlineTableRows(ctx, upcoming)}</tbody></table></div>`
    : `<p class="pf-muted pf-small">No upcoming deadlines match the current filters.</p>`;
  const pastBlock = past.length
    ? `<details class="pf-nested pf-panel" data-section="dlPast"${ctx.s.open.dlPast ? " open" : ""} data-testid="past-deadlines-section"><summary class="pf-strong pf-small">Past &amp; Historical Dates (${past.length})</summary>${tableHead}${renderDeadlineTableRows(ctx, past)}</tbody></table></div></details>`
    : "";
  return `${renderNextDeadlineCard(ctx, items)}${upcomingBlock}${pastBlock}
  ${remedies.length ? `<details class="pf-nested"><summary>Practice-Manual Remedies &amp; Post-Grant Procedures (${remedies.length})</summary><ul class="pf-small">${remedies
    .map((r) => {
      const x = r as unknown as { office: string; title: string; summary: string; clarity: string; manualSource: string; sourceURL: string; citation: string };
      return `<li><strong>${esc(x.office)}</strong> ${escUi(x.title)}${x.clarity === "conditionalOrAmbiguous" ? ' <span class="pf-pill warn">Professional Review Critical</span>' : ""}<div class="pf-muted">${escUi(roleNeutralDeadlinesText(x.summary))}</div><div>${link(x.sourceURL, cleanUiText(x.manualSource || x.citation))}</div></li>`;
    })
    .join("")}</ul></details>` : ""}`;
}

function compactView(ctx: Ctx, items: Item[]): string {
  const upcoming = items.filter((i) => !isPastItem(i, ctx.asOf));
  const past = items.filter((i) => isPastItem(i, ctx.asOf));
  const renderGroups = (list: Item[]) => {
    const byYear = new Map<string, Item[]>();
    for (const i of list) {
      const y = i.date.slice(0, 4);
      byYear.set(y, [...(byYear.get(y) ?? []), i]);
    }
    return [...byYear.entries()]
      .map(
        ([y, group]) => `<section class="pf-panel"><div class="pf-strong">${esc(y)} (${group.length} item${group.length === 1 ? "" : "s"})</div>
        ${group
          .map(
            (i) => `<div class="pf-compact ${i.pastDue ? "past" : ""}"><div class="pf-compact-date"><div class="nowrap">${esc(prettyDate(i.date))}</div><div class="pf-muted pf-small">${esc(relativeLabel(i.date, ctx.asOf))}</div></div><span class="pf-strong">${esc(officeText(i.office))}</span>${categoryPill(i.category, i.color)}<span>${escUi(i.title)}${i.ambiguous ? ` <span title="Ambiguous or fact-dependent" aria-label="Ambiguous or fact-dependent">⚠</span>` : ""} ${renderNoteBadge(ctx.s.annotations, anchorForDeadlineItem(i), cleanUiText(`${officeText(i.office)} · ${i.title}`), "pf-note-badge-sm")}${i.office === "NOTE" ? ` <button type="button" class="pf-linkbtn" data-act="marker-edit" data-v="${esc(i.id)}">Edit</button> <button type="button" class="pf-linkbtn" data-act="marker-delete" data-v="${esc(i.id)}">Delete</button>` : ""}</span><span class="pf-small">${sourceLine(i)}</span><span class="r pf-fee">${feeHTML(i.fee)}</span></div>`
          )
          .join("")}</section>`
      )
      .join("");
  };
  const pastBlock = past.length
    ? `<details class="pf-nested pf-panel" data-section="dlPast"${ctx.s.open.dlPast ? " open" : ""}><summary class="pf-strong pf-small">Past &amp; Historical Dates (${past.length})</summary>${renderGroups(past)}</details>`
    : "";
  return `${renderNextDeadlineCard(ctx, items)}${renderGroups(upcoming)}${pastBlock}`;
}

function timelineView(ctx: Ctx, items: Item[]): string {
  const rendered = renderInteractiveTimeline(ctx, items, ctx.whatIf);
  ctx.timelineLayout = rendered.layout;
  return rendered.html;
}

export function renderDeadlines(ctx: Ctx): string {
  const { dl, dlError, s } = ctx;
  const head = `<div class="pf-row pf-between pf-wrap"><h2 class="pf-h2">Project Deadlines</h2>${renderNoteBadge(s.annotations, "general:plan", "General Plan")}</div>`;
  const map = renderMapCard(ctx, "timeline");
  if (!activeOffices(s).length) return head + map + `<p class="pf-empty">Select at least one active jurisdiction in Plan Settings (or pick a starter scenario above).</p>`;
  if (dlError) return head + map + `<div class="pf-callout error" role="alert">${escUi(dlError)}</div>`;
  if (!dl) return head + map + `<p class="pf-empty">Calculating…</p>`;
  const { items, total } = visibleItems(ctx);
  const body = s.dlView === "timeline" ? timelineView(ctx, items) : s.dlView === "compact" ? compactView(ctx, items) : listView(ctx, items);
  return `${head}${renderDisclosureSummaryTop(ctx)}${filters(ctx)}${banners(ctx, items.length, total)}${epFork(ctx)}${body}${map}<p class="pf-muted pf-small">Calculated dates are planning estimates, not legal advice. Confirm every deadline with the patent office and with a qualified patent professional before relying on it.</p>`;
}

export function renderGrace(ctx: Ctx): string {
  const scopeAll = !!ctx.s.open.graceAll;
  const filter = String(ctx.s.open.graceFilter ?? "").toLowerCase();
  const offices = new Set(activeOffices(ctx.s));
  const rules = (ctx.cat.graceRules as unknown as Record<string, unknown>[]).filter((r) => {
    if (!scopeAll && !offices.has(String(r.office))) return false;
    return !filter || [r.office, r.name, r.summary, r.notes, r.citation, ...((r.coveredDisclosures as string[]) ?? []), ...((r.excludedOrRisks as string[]) ?? [])].join(" ").toLowerCase().includes(filter);
  });
  return `<div class="pf-row pf-between"><strong>Grace periods</strong><button type="button" class="pf-btn" data-act="grace-close">Close</button></div>
    <div class="pf-callout warn pf-small"><div class="pf-strong">Don't rely on a grace period if you can avoid it</div>
      <ul>
        <li>Most of the world, including Europe and China, requires absolute novelty: any public disclosure before filing can destroy the right to a patent there, whatever other countries allow.</li>
        <li>Where a grace period exists, its length, start date and scope differ by office. Some cover only the inventor's own disclosures, some only exhibitions or abuse, and some require a declaration or proof at filing.</li>
        <li>A grace period in one country doesn't protect the priority claim elsewhere. A disclosure before your first filing can still bar later filings abroad.</li>
        <li>The summaries below are a reference only, as of the date shown on each. The safest course is to file before any disclosure; if something has already been disclosed, get advice from a qualified patent professional promptly.</li>
      </ul></div>
    <div class="pf-row pf-wrap">${seg("grace-scope", [["sel", "Selected Offices"], ["all", `All Offices (${ctx.cat.graceRules.length})`]], scopeAll ? "all" : "sel")}
    <input class="pf-input" data-act="grace-filter" placeholder="Filter by office or text" aria-label="Filter grace periods" value="${esc(ctx.s.open.graceFilter ?? "")}"/></div>
    <div class="pf-row pf-small"><span class="pf-pill grace-broad">Broad</span><span class="pf-pill grace-conditionalDeclaration">Declaration Required</span><span class="pf-pill grace-narrowExceptions">Narrow Exceptions Only</span></div>
    ${rules
      .map((r) => {
        const list = (v: unknown) =>
          Array.isArray(v) && v.length
            ? `<ul>${v.map((x) => `<li>${escUi(roleNeutralDeadlinesText(String(x)))}</li>`).join("")}</ul>`
            : "";
        return `<section class="pf-panel pf-small"><div class="pf-row pf-between"><strong>${esc(r.office)} · ${escUi(r.name)}</strong><span class="pf-pill grace-${esc(r.category)}">${esc(r.months)} months from ${esc(r.anchor)}</span></div>
          <p>${escUi(roleNeutralDeadlinesText(String(r.summary ?? "")))}</p>${list(r.coveredDisclosures) ? `<div class="pf-strong">Covered Disclosure Types</div>${list(r.coveredDisclosures)}` : ""}
          ${list(r.excludedOrRisks) ? `<div class="pf-strong">Not Covered / Key Risks</div>${list(r.excludedOrRisks)}` : ""}
          <div>Declaration required: ${r.declarationRequired ? "Yes" : "No"}</div>${r.notes ? `<div class="pf-muted">${escUi(roleNeutralDeadlinesText(String(r.notes)))}</div>` : ""}
          <div>${link(String(r.sourceURL ?? ""), String(r.citation ?? "Source"))} · As of ${esc(prettyDate(String(r.asOf ?? "")))}</div></section>`;
      })
      .join("") || `<p class="pf-muted">No grace-period rules match.</p>`}`;
}
