// Offline standalone Review Packet (`.html`) builder (Phase C3).
// Port of PTService ReviewPacketHTML.swift, ReviewPacketHTMLImpl.swift, and ReviewPacketHTMLTemplate.swift.
// Zero external requests/CDNs, strict CSP, JSON Unicode escaping (`\u003c`/`\u003e`/`\u0026`/`\u2028`/`\u2029`),
// `textContent`-only inline DOM rendering (zero `innerHTML`), Share-Safe default, role-neutral copy.

import { ANNOTATION_STATUS_LABELS, type PlanAnnotation } from "./annotations.ts";
import { defaultUnverifiedNotice, type PlanBundleEnvelope } from "./planBundle.ts";
import {
  escapeSummaryHTML,
  formatFeeMoney,
  formatOfficeNativeTotals,
  formattedDisclosureGraceLines,
  formatUnpricedItemTag,
  groupTimingNotices,
  mapDeadlinesSnapshot,
  mapPlanSnapshot,
  milestoneTimingLabel,
  type DeadlinesSnapshot,
  type FeePlanSnapshot,
} from "./summaries.ts";
import type { FeePlannerReport, ProjectDeadlinesReport } from "./types.ts";

/** Generous safety cap for HTML tables; if ever exceeded, an explicit prominent notice is rendered (H11). */
export const MAX_REVIEW_PACKET_TABLE_ROWS = 2_000;

export interface ReviewPacketOptions {
  title?: string;
  includePrivate?: boolean;
  packetRevision?: number;
  generatedAt?: string;
}

/**
 * Escapes `<`, `>`, `&`, `\u2028`, and `\u2029` using JSON Unicode escapes so embedded
 * `<script type="application/json">` payloads never break out of `</script>` or `<!--`
 * while remaining valid `JSON.parse()` input.
 */
export function escapeJSONForScriptTag(json: string): string {
  return json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function canonicalizeCompact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeCompact);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonicalizeCompact(v);
    }
    return out;
  }
  return value;
}

const REVIEW_PACKET_STYLESHEET = `:root { color-scheme: light; --bg: #f6f7f9; --card: #ffffff; --ink: #182026; --muted: #5c6b7a; --line: #d9e1e8; --accent: #1d4ed8; --warn-bg: #fff8e6; --warn-ink: #8a5300; --safe-bg: #e7f6ec; --safe-ink: #166534; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.45; }
.container { max-width: 980px; margin: 0 auto; padding: 24px 16px 48px; }
.packet-header, .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 18px 20px; margin-bottom: 16px; }
.header-top, .section-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
h1 { margin: 0; font-size: 1.45rem; }
h2 { margin: 0 0 12px; font-size: 1.15rem; }
h3 { margin: 0 0 10px; font-size: 1rem; }
.badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; }
.badge-safe { background: var(--safe-bg); color: var(--safe-ink); }
.badge-warn { background: var(--warn-bg); color: var(--warn-ink); }
.badge-muted { background: #eef2f6; color: var(--muted); }
.meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 14px 0 0; }
.meta-grid dt { font-size: 0.74rem; text-transform: uppercase; color: var(--muted); }
.meta-grid dd { margin: 2px 0 0; font-weight: 600; word-break: break-word; }
.notice-banner { margin-top: 14px; padding: 10px 12px; background: var(--warn-bg); color: var(--warn-ink); border-radius: 6px; font-size: 0.9rem; }
.truncation-notice { margin: 8px 0 12px; font-weight: 600; }
.summary-line { margin: 0 0 12px; }
table { width: 100%; border-collapse: collapse; font-size: 0.9rem; margin-bottom: 10px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { background: #f8fafc; font-weight: 600; color: var(--muted); }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
button { cursor: pointer; border-radius: 6px; padding: 6px 12px; font-size: 0.88rem; border: 1px solid var(--line); background: #fff; color: var(--ink); }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.btn-secondary { background: #eef2f6; font-weight: 600; }
.btn-danger { color: #b91c1c; border-color: #fecaca; }
.note-card { border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; background: #fbfcfe; }
.note-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.note-anchor { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.82rem; background: #eef2f6; padding: 2px 6px; border-radius: 4px; }
.note-meta { font-size: 0.8rem; color: var(--muted); }
.note-body { margin: 6px 0; white-space: pre-wrap; }
.replies { margin: 8px 0 0 16px; padding-left: 10px; border-left: 2px solid var(--line); }
.reply-item { font-size: 0.88rem; margin-bottom: 6px; }
.reply-form { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.reply-form input { flex: 1 1 180px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 5px; }
.note-form { border-top: 1px solid var(--line); margin-top: 16px; padding-top: 14px; }
.form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 10px; }
label { display: flex; flex-direction: column; font-size: 0.84rem; color: var(--muted); gap: 4px; }
input, select, textarea { font: inherit; color: var(--ink); padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
.full-width { margin-bottom: 10px; }
.form-actions { display: flex; align-items: center; gap: 10px; }
.form-error { color: #b91c1c; font-size: 0.84rem; }
.packet-footer { text-align: center; font-size: 0.82rem; color: var(--muted); padding-top: 8px; }`;

// Strictly textContent-only DOM builder (zero innerHTML).
const REVIEW_PACKET_INLINE_SCRIPT = `(function () {
  "use strict";
  var STATUSES = ["open", "question", "decision", "approved", "resolved"];
  var dataEl = document.getElementById("pt-packet-data");
  if (!dataEl) { return; }
  var packet = JSON.parse(dataEl.textContent || "{}");
  var state = {
    planId: packet.planId || "plan",
    packetRevision: packet.packetRevision || 1,
    shareSafe: packet.shareSafe !== false,
    annotations: Array.isArray(packet.annotations) ? packet.annotations.slice() : [],
    deletedIds: Array.isArray(packet.deletedIds) ? packet.deletedIds.slice() : []
  };
  var baselineById = Object.create(null);
  state.annotations.forEach(function (a) {
    baselineById[a.id] = {
      anchor: a.anchor,
      status: a.status,
      body: a.body,
      baseRevision: a.baseRevision || 0,
      revision: a.revision || 1
    };
  });

  function nowISO() {
    return new Date().toISOString().replace(/\\.\\d{3}Z$/, "Z");
  }

  function makeId(prefix) {
    return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  var VALID_DATE_KEYS = ["disclosure", "priority", "filing", "pctFiling", "grant"];
  var OFFICE_RE = /^[A-Z0-9._-]{1,16}$/;

  function validAnchor(raw) {
    var trimmed = (raw || "").trim();
    if (!trimmed || trimmed.length > 256 || /[\\x00-\\x1F\\x7F\\s]/.test(trimmed)) { return false; }
    var colon = trimmed.indexOf(":");
    if (colon <= 0 || colon === trimmed.length - 1) { return false; }
    var kind = trimmed.slice(0, colon);
    var rest = trimmed.slice(colon + 1);
    if (kind === "fee") {
      var fp = rest.indexOf(":");
      if (fp === -1) { return OFFICE_RE.test(rest); }
      return OFFICE_RE.test(rest.slice(0, fp)) && rest.slice(fp + 1).length > 0;
    }
    if (kind === "deadline") {
      var dp = rest.indexOf(":");
      return dp > 0 && OFFICE_RE.test(rest.slice(0, dp)) && rest.slice(dp + 1).length > 0;
    }
    if (kind === "date") {
      return VALID_DATE_KEYS.indexOf(rest) !== -1;
    }
    if (kind === "issue") {
      var ip = rest.indexOf(":");
      return ip > 0 && OFFICE_RE.test(rest.slice(ip + 1));
    }
    if (kind === "marker" || kind === "scenario" || kind === "general") {
      return rest.length > 0;
    }
    return false;
  }

  function syncRevision(ann) {
    var base = baselineById[ann.id];
    if (!base) { return; }
    var changed = (ann.anchor !== base.anchor || ann.status !== base.status || ann.body !== base.body);
    if (changed) {
      ann.baseRevision = base.revision;
      ann.revision = base.revision + 1;
      ann.updatedAt = nowISO();
    } else {
      ann.baseRevision = base.baseRevision;
      ann.revision = base.revision;
    }
  }

  var listEl = document.getElementById("pt-notes-list");
  var filterEl = document.getElementById("pt-status-filter");

  function renderNotes() {
    while (listEl.firstChild) { listEl.removeChild(listEl.firstChild); }
    var wanted = filterEl ? filterEl.value : "all";
    var items = state.annotations.filter(function (a) {
      return wanted === "all" || a.status === wanted;
    });
    if (items.length === 0) {
      var empty = document.createElement("p");
      empty.className = "note-meta";
      empty.textContent = "No notes matching this filter.";
      listEl.appendChild(empty);
      return;
    }
    items.forEach(function (ann) {
      var card = document.createElement("article");
      card.className = "note-card";

      var head = document.createElement("div");
      head.className = "note-head";

      var left = document.createElement("div");
      var anchorSpan = document.createElement("span");
      anchorSpan.className = "note-anchor";
      anchorSpan.textContent = ann.anchor;
      left.appendChild(anchorSpan);

      var meta = document.createElement("span");
      meta.className = "note-meta";
      var authorPart = ann.author ? (" · " + ann.author) : "";
      meta.textContent = "  rev " + ann.revision + authorPart + " · " + (ann.updatedAt || ann.createdAt || "");
      left.appendChild(meta);
      head.appendChild(left);

      var controls = document.createElement("div");
      controls.className = "toolbar";

      var sel = document.createElement("select");
      STATUSES.forEach(function (st) {
        var opt = document.createElement("option");
        opt.value = st;
        opt.textContent = st;
        if (st === ann.status) { opt.selected = true; }
        sel.appendChild(opt);
      });
      sel.addEventListener("change", function () {
        ann.status = sel.value;
        syncRevision(ann);
        renderNotes();
      });
      controls.appendChild(sel);

      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-danger";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", function () {
        var base = baselineById[ann.id];
        if (base) {
          state.deletedIds.push({ id: ann.id, baseRevision: base.revision, deletedAt: nowISO() });
        }
        state.annotations = state.annotations.filter(function (x) { return x.id !== ann.id; });
        renderNotes();
      });
      controls.appendChild(delBtn);

      head.appendChild(controls);
      card.appendChild(head);

      var bodyP = document.createElement("p");
      bodyP.className = "note-body";
      bodyP.textContent = ann.body;
      card.appendChild(bodyP);

      if (Array.isArray(ann.replies) && ann.replies.length > 0) {
        var repBox = document.createElement("div");
        repBox.className = "replies";
        ann.replies.forEach(function (rep) {
          var rDiv = document.createElement("div");
          rDiv.className = "reply-item";
          var rHead = document.createElement("strong");
          rHead.textContent = (rep.author || "Reviewer") + " (" + (rep.createdAt || "") + "): ";
          var rText = document.createElement("span");
          rText.textContent = rep.body;
          rDiv.appendChild(rHead);
          rDiv.appendChild(rText);
          repBox.appendChild(rDiv);
        });
        card.appendChild(repBox);
      }

      var rForm = document.createElement("form");
      rForm.className = "reply-form";
      var rAuthor = document.createElement("input");
      rAuthor.type = "text";
      rAuthor.placeholder = "Author (optional)";
      var rBody = document.createElement("input");
      rBody.type = "text";
      rBody.placeholder = "Add a reply...";
      rBody.required = true;
      var rBtn = document.createElement("button");
      rBtn.type = "submit";
      rBtn.className = "btn-secondary";
      rBtn.textContent = "Reply";
      rForm.appendChild(rAuthor);
      rForm.appendChild(rBody);
      rForm.appendChild(rBtn);
      rForm.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var text = rBody.value.trim();
        if (!text) { return; }
        var ts = nowISO();
        if (!Array.isArray(ann.replies)) { ann.replies = []; }
        ann.replies.push({
          id: makeId("rep"),
          author: rAuthor.value.trim() || null,
          body: text,
          createdAt: ts
        });
        ann.updatedAt = ts;
        renderNotes();
      });
      card.appendChild(rForm);
      listEl.appendChild(card);
    });
  }

  if (filterEl) { filterEl.addEventListener("change", renderNotes); }

  var addForm = document.getElementById("pt-add-note-form");
  var errEl = document.getElementById("pt-form-error");
  if (addForm) {
    addForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var anchorVal = document.getElementById("pt-new-anchor").value.trim();
      var statusVal = document.getElementById("pt-new-status").value;
      var authorVal = document.getElementById("pt-new-author").value.trim();
      var bodyVal = document.getElementById("pt-new-body").value.trim();
      if (!validAnchor(anchorVal)) {
        errEl.textContent = "Anchor must begin with fee:, deadline:, date:, marker:, scenario:, issue:, or general:.";
        return;
      }
      if (!bodyVal) {
        errEl.textContent = "Note body is required.";
        return;
      }
      errEl.textContent = "";
      var ts = nowISO();
      state.annotations.push({
        id: makeId("ann"),
        anchor: anchorVal,
        author: authorVal || null,
        visibility: "shared",
        status: statusVal,
        body: bodyVal,
        createdAt: ts,
        updatedAt: ts,
        baseRevision: 0,
        revision: 1,
        replies: []
      });
      document.getElementById("pt-new-body").value = "";
      renderNotes();
    });
  }

  var dlBtn = document.getElementById("pt-download-notes");
  if (dlBtn) {
    dlBtn.addEventListener("click", function () {
      var payload = {
        schemaVersion: 1,
        kind: "ptnotes",
        planId: state.planId,
        exportedAt: nowISO(),
        sourcePacketRevision: state.packetRevision,
        shareSafe: state.shareSafe,
        annotations: state.annotations,
        deletedIds: state.deletedIds
      };
      var json = JSON.stringify(payload, null, 2) + "\\n";
      var blob = new Blob([json], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = (state.planId.replace(/[^A-Za-z0-9._-]/g, "_") || "plan") + ".ptnotes.json";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
  }

  renderNotes();
})();`;

function renderHeader(
  title: string,
  bundle: PlanBundleEnvelope,
  generatedAt: string,
  isShareSafe: boolean,
  strippedPrivateCount: number,
  unverifiedNotice?: string,
): string {
  const esc = escapeSummaryHTML;
  const officesText =
    bundle.inputs.offices.length === 0 ? "None specified" : bundle.inputs.offices.join(", ");
  const modeBadge = isShareSafe
    ? '<span class="badge badge-safe">Share-Safe Mode</span>'
    : '<span class="badge badge-warn">Full Backup (Includes Private Items)</span>';
  // Privacy (Round 2 §1): never reveal existence/count of stripped private notes in Share-Safe rendered HTML.
  const strippedBadge = "";
  void strippedPrivateCount;
  const noticeBlock = unverifiedNotice
    ? `<div class="notice-banner">${esc(unverifiedNotice)}</div>\n`
    : "";
  const evs = bundle.inputs.eventDates;
  const eventsCell =
    evs && Object.keys(evs).length > 0
      ? `\n    <div><dt>Prosecution Events</dt><dd>${esc(
          Object.keys(evs)
            .sort()
            .map((k) => `${k}=${evs[k]}`)
            .join(", "),
        )}</dd></div>`
      : "";
  return `<header class="packet-header">
  <div class="header-top">
    <h1>${esc(title)}</h1>
    <div class="badges">${modeBadge}${strippedBadge}</div>
  </div>
  <dl class="meta-grid">
    <div><dt>Plan ID</dt><dd>${esc(bundle.planId)}</dd></div>
    <div><dt>Offices</dt><dd>${esc(officesText)}</dd></div>
    <div><dt>Route</dt><dd>${esc(bundle.inputs.filingRoute)}</dd></div>
    <div><dt>Entity</dt><dd>${esc(bundle.inputs.entityTier)}</dd></div>
    <div><dt>Currency</dt><dd>${esc(bundle.inputs.targetCurrency)}</dd></div>
    <div><dt>Generated</dt><dd>${esc(generatedAt)}</dd></div>${eventsCell}
  </dl>
  ${noticeBlock}
</header>`;
}

function renderFeePlanSection(plan: FeePlanSnapshot): string {
  const esc = escapeSummaryHTML;
  const grandText =
    plan.grandTotalConvertedMinor !== undefined
      ? formatFeeMoney(
          plan.grandTotalConvertedMinor,
          plan.targetCurrency,
          plan.targetMinorUnitsPerMajor,
        )
      : `Unavailable (missing FX: ${plan.missingFXCurrencies.join(", ")})`;
  let officeRows = "";
  for (const ot of plan.officeTotals) {
    const native = formatOfficeNativeTotals(ot);
    const converted =
      ot.convertedTotalMinor !== undefined
        ? formatFeeMoney(ot.convertedTotalMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)
        : "-";
    const badge = ot.isUnverified ? " [Unverified]" : "";
    officeRows += `<tr><td>${esc(ot.office)}${esc(badge)}</td><td>${esc(ot.resolvedEntity)}</td><td class="num">${esc(native)}</td><td class="num">${esc(converted)}</td></tr>\n`;
  }
  const includedLines = plan.lines.filter((l) => l.included);
  const displayedLines = includedLines.slice(0, MAX_REVIEW_PACKET_TABLE_ROWS);
  let lineRows = "";
  for (const line of displayedLines) {
    const native = formatFeeMoney(line.amountMinor, line.currency, line.minorUnitsPerMajor);
    const due = line.dueDate ?? "-";
    lineRows += `<tr><td>${esc(line.office)}</td><td>${esc(line.stageLabel)}</td><td>${esc(line.label)}</td><td>${esc(due)}</td><td class="num">${esc(native)}</td></tr>\n`;
  }
  const lineTruncationNotice =
    includedLines.length > MAX_REVIEW_PACKET_TABLE_ROWS
      ? `<div class="notice-banner truncation-notice">Showing ${displayedLines.length} of ${includedLines.length} rows (capped at ${MAX_REVIEW_PACKET_TABLE_ROWS} rows for HTML readability).</div>\n`
      : "";
  const unpricedNotice =
    plan.unpricedItems.length > 0
      ? `<div class="notice-banner"><strong>Unpriced fee items (${plan.unpricedItems.length}, omitted from totals):</strong> ${esc(plan.unpricedItems.map(formatUnpricedItemTag).join("; "))}</div>\n`
      : "";
  return `<section class="card">
  <h2>Fee Plan Summary (as of ${esc(plan.asOf)})</h2>
  <p class="summary-line"><strong>Grand Total:</strong> ${esc(grandText)} · <strong>Route:</strong> ${esc(plan.filingRouteLabel)}</p>
  ${unpricedNotice}<table>
    <thead><tr><th>Office</th><th>Entity</th><th class="num">Native Total</th><th class="num">Converted (${esc(plan.targetCurrency)})</th></tr></thead>
    <tbody>${officeRows}</tbody>
  </table>
  <details>
    <summary>Included Fee Lines (${includedLines.length})</summary>
    ${lineTruncationNotice}<table>
      <thead><tr><th>Office</th><th>Stage</th><th>Item</th><th>Due Date</th><th class="num">Amount</th></tr></thead>
      <tbody>${lineRows}</tbody>
    </table>
  </details>
</section>`;
}

function renderDeadlinesSection(deadlines: DeadlinesSnapshot): string {
  const esc = escapeSummaryHTML;
  const displayedMilestones = deadlines.milestones.slice(0, MAX_REVIEW_PACKET_TABLE_ROWS);
  let rows = "";
  for (const ms of displayedMilestones) {
    const statusText = milestoneTimingLabel(ms.isPastDue, ms.daysFromAsOf);
    rows += `<tr><td>${esc(ms.date)}</td><td>${esc(ms.office)}</td><td>${esc(ms.categoryTitle)}</td><td>${esc(ms.title)}</td><td>${esc(statusText)}</td></tr>\n`;
  }
  const anomalyNotice =
    (deadlines.dateAnomalies?.length ?? 0) > 0
      ? `<div class="notice-banner"><strong>Date-Order Warnings:</strong><ul>${deadlines.dateAnomalies!.map((a) => `<li>${esc(a)}</li>`).join("\n")}</ul></div>\n`
      : "";
  const timingNoticeHTML = groupTimingNotices(deadlines.timingNotices)
    .map(
      (g) =>
        `<div class="notice-banner"><strong>${esc(g.titledHeading)}:</strong><ul>${g.items.map((i) => `<li>${esc(i.message)}</li>`).join("\n")}</ul></div>\n`,
    )
    .join("");
  const graceNotice =
    deadlines.graceAlerts.length > 0
      ? `<div class="notice-banner"><strong>Disclosure &amp; Grace Period Deadlines:</strong><ul>${formattedDisclosureGraceLines(deadlines.graceAlerts).map((g) => `<li>${esc(g)}</li>`).join("\n")}</ul></div>\n`
      : "";
  const truncationNotice =
    deadlines.milestones.length > MAX_REVIEW_PACKET_TABLE_ROWS
      ? `<div class="notice-banner truncation-notice">Showing ${displayedMilestones.length} of ${deadlines.milestones.length} rows (capped at ${MAX_REVIEW_PACKET_TABLE_ROWS} rows for HTML readability).</div>\n`
      : "";
  return `<section class="card">
  <h2>Project Deadlines (as of ${esc(deadlines.asOf)})</h2>
  ${anomalyNotice}${timingNoticeHTML}${graceNotice}${truncationNotice}<table>
    <thead><tr><th>Date</th><th>Office</th><th>Category</th><th>Milestone</th><th>Timing</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</section>`;
}

function renderInteractiveNotesSection(visibleAnnotations: PlanAnnotation[]): string {
  const esc = escapeSummaryHTML;
  let fallbackItems = "";
  for (const ann of visibleAnnotations) {
    const authorLabel = ann.author !== undefined ? ` · ${ann.author}` : "";
    const statusLabel = ANNOTATION_STATUS_LABELS[ann.status] ?? ann.status;
    fallbackItems += `<li><strong>[${esc(statusLabel)}]</strong> <code>${esc(ann.anchor)}</code>${esc(authorLabel)}: ${esc(ann.body)}</li>\n`;
  }
  const fallbackHTML =
    fallbackItems.length === 0 ? "<p>No shared review notes yet.</p>" : `<ul>${fallbackItems}</ul>`;

  return `<section class="card" id="notes-section">
  <div class="section-bar">
    <h2>Open Questions &amp; Decisions</h2>
    <div class="toolbar">
      <label for="pt-status-filter">Status:</label>
      <select id="pt-status-filter">
        <option value="all">All</option>
        <option value="open">Open</option>
        <option value="question">Question</option>
        <option value="decision">Decision</option>
        <option value="approved">Approved</option>
        <option value="resolved">Resolved</option>
      </select>
      <button type="button" id="pt-download-notes" class="btn-primary">Download Notes (.ptnotes.json)</button>
    </div>
  </div>
  <div id="pt-notes-list"></div>
  <noscript>${fallbackHTML}</noscript>
  <form id="pt-add-note-form" class="note-form">
    <h3>Add Review Note</h3>
    <div class="form-row">
      <label>Anchor <input type="text" id="pt-new-anchor" value="general:plan" required></label>
      <label>Status
        <select id="pt-new-status">
          <option value="question">Question</option>
          <option value="open">Open</option>
          <option value="decision">Decision</option>
          <option value="approved">Approved</option>
          <option value="resolved">Resolved</option>
        </select>
      </label>
      <label>Author (optional) <input type="text" id="pt-new-author" placeholder="Name or team"></label>
    </div>
    <label class="full-width">Note <textarea id="pt-new-body" rows="3" required></textarea></label>
    <div class="form-actions">
      <button type="submit" class="btn-secondary">Add Note</button>
      <span id="pt-form-error" class="form-error" role="alert"></span>
    </div>
  </form>
</section>`;
}

export function buildReviewPacketHTML(
  bundle: PlanBundleEnvelope,
  planInput?: FeePlanSnapshot | FeePlannerReport,
  deadlinesInput?: DeadlinesSnapshot | ProjectDeadlinesReport,
  options: ReviewPacketOptions = {},
): string {
  const plan =
    planInput === undefined
      ? undefined
      : "filingRoute" in planInput
        ? mapPlanSnapshot(planInput)
        : planInput;
  const deadlines =
    deadlinesInput === undefined
      ? undefined
      : "filingRoute" in deadlinesInput
        ? mapDeadlinesSnapshot(deadlinesInput)
        : deadlinesInput;

  const includePrivate = options.includePrivate ?? false;
  const visibleAnnotations = includePrivate
    ? bundle.annotations
    : bundle.annotations.filter((a) => a.visibility !== "private");
  const strippedPrivateCount = bundle.annotations.length - visibleAnnotations.length;
  const hasPrivateAnnotations = visibleAnnotations.some((a) => a.visibility === "private");
  const hasAttorneyOverrides = Object.keys(bundle.inputs.attorneyOverrides ?? {}).length > 0;
  const hasTranslationOverrides = Object.keys(bundle.inputs.translationRateOverrides ?? {}).length > 0;
  const hasMarkerNotes = bundle.customMarkers.some((m) => m.note.trim().length > 0);
  const isShareSafe = includePrivate
    ? bundle.shareSafe &&
      !hasPrivateAnnotations &&
      !hasAttorneyOverrides &&
      !hasTranslationOverrides &&
      !hasMarkerNotes
    : !hasAttorneyOverrides && !hasTranslationOverrides && !hasMarkerNotes;

  const optTitle = (options.title ?? "Patent Plan Review Packet").trim();
  const bundleTitle = bundle.title.trim();
  const resolvedTitle =
    bundleTitle.length > 0 && optTitle === "Patent Plan Review Packet"
      ? bundleTitle
      : optTitle.length === 0
        ? "Patent Plan Review Packet"
        : optTitle;

  const generatedAt = options.generatedAt ?? bundle.exportedAt;
  const unverifiedOffices = plan?.unverifiedOffices ?? [];
  const hasUnverifiedWarnings = (deadlines?.unverifiedScheduleWarnings.length ?? 0) > 0;
  let effectiveNotice: string | undefined;
  if (bundle.unverifiedNotice && bundle.unverifiedNotice.trim().length > 0) {
    effectiveNotice = bundle.unverifiedNotice.trim();
  } else if (bundle.verified === 0 || unverifiedOffices.length > 0 || hasUnverifiedWarnings) {
    effectiveNotice = defaultUnverifiedNotice(unverifiedOffices);
  }

  const packetData: Record<string, unknown> = {
    schemaVersion: 1,
    kind: "ptplan",
    planId: bundle.planId,
    title: resolvedTitle,
    generatedAt,
    packetRevision: Math.max(1, options.packetRevision ?? 1),
    verified: bundle.verified,
    shareSafe: isShareSafe,
    offices: bundle.inputs.offices,
    targetCurrency: bundle.inputs.targetCurrency,
    filingRoute: bundle.inputs.filingRoute,
    asOf: bundle.inputs.asOf,
    annotations: visibleAnnotations,
    deletedIds: bundle.deletedIds,
  };
  if (effectiveNotice !== undefined) packetData.unverifiedNotice = effectiveNotice;

  const rawJSON = JSON.stringify(canonicalizeCompact(packetData));
  const safeJSON = escapeJSONForScriptTag(rawJSON);

  let body = renderHeader(
    resolvedTitle,
    bundle,
    generatedAt,
    isShareSafe,
    strippedPrivateCount,
    effectiveNotice,
  );
  if (plan) body += renderFeePlanSection(plan);
  if (deadlines) body += renderDeadlinesSection(deadlines);
  body += renderInteractiveNotesSection(visibleAnnotations);
  const extra = effectiveNotice ? ` · ${escapeSummaryHTML(effectiveNotice)}` : "";
  body += `<footer class="packet-footer">\n  Generated offline. Estimate only.${extra}\n</footer>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeSummaryHTML(resolvedTitle)}</title>
<style>
${REVIEW_PACKET_STYLESHEET}
</style>
</head>
<body>
<main class="container">
${body}
</main>
<script type="application/json" id="pt-packet-data">${safeJSON}</script>
<script>
${REVIEW_PACKET_INLINE_SCRIPT}
</script>
</body>
</html>`;
}

export const ReviewPacketHTMLBuilder = {
  escapeJSONForScriptTag,
  build: buildReviewPacketHTML,
} as const;
