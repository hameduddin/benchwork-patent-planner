// Phase C3 UI: Role-neutral Annotations drawer/popover/bar, contextual note badges,
// 3-way `.ptnotes.json` / `.ptplan.json` merge preview & conflict resolution,
// offline Review Packet `.html` export, and web-only `#plan=` share link.
// Role-neutral vocabulary ONLY (zero legal-role assumptions).

import {
  ANNOTATION_STATUSES,
  ANNOTATION_STATUS_LABELS,
  AnnotationAnchor,
  PLAN_BUNDLE_LIMITS,
  fromTimelineMilestoneID,
  isValidAnnotationAnchor,
  type AnnotationDeletionRef,
  type AnnotationMergePreview,
  type AnnotationMergeResolution,
  type AnnotationStatus,
  type AnnotationVisibility,
  type NotesFileEnvelope,
  type PlanAnnotation,
  type PlanBundleEnvelope,
} from "../engine/index.ts";
import { esc } from "./html.ts";
import type { State } from "./state.ts";

export interface DeletedAnnotationUndoRecord {
  annotation: PlanAnnotation;
  originalIndex: number;
  recordedTombstone: boolean;
  previousTombstone?: AnnotationDeletionRef;
}

export interface AnnotationsDialogState {
  statusFilter: "all" | AnnotationStatus;
  shareSafeExport: boolean;
  feedback: string;
  error: string;
  /** When set alongside `viewMode === "anchor"`, focuses the drawer on a single item anchor. */
  focusAnchor?: string;
  focusLabel?: string;
  viewMode?: "all" | "anchor";
  /** Annotation currently being edited inline. */
  editingId?: string;
  /** Preserved unsaved draft fields when modal closes, filters change, or anchor fails validation (N20). */
  draftAnchor?: string;
  draftBody?: string;
  draftAuthor?: string;
  draftVisibility?: AnnotationVisibility;
  draftStatus?: AnnotationStatus;
  /** Most recently deleted annotation available for 1-click Undo (restoring note & reverting tombstone). */
  lastDeleted?: DeletedAnnotationUndoRecord;
  pendingImport?: {
    kind: "ptplan" | "ptnotes";
    fileName: string;
    bundle?: PlanBundleEnvelope;
    notes?: NotesFileEnvelope;
    preview: AnnotationMergePreview;
    resolutions: Record<string, AnnotationMergeResolution>;
  };
}

export function defaultAnnotationsDialogState(): AnnotationsDialogState {
  return {
    statusFilter: "all",
    shareSafeExport: true,
    feedback: "",
    error: "",
    viewMode: "all",
  };
}

function sanitizeToken(raw: string): string {
  return raw.trim().replace(/\s+/g, "_").replace(/[\u0000-\u001f\u007f]/g, "");
}

/** Builds a validated semantic anchor for an office fee card (`fee:<OFFICE>`). */
export function anchorForFeeOffice(office: string): string {
  const code = office.trim().toUpperCase();
  const parsed = AnnotationAnchor.fee(code);
  return parsed ? parsed.rawValue : "general:plan";
}

/** Builds a validated semantic anchor for an individual fee line (`fee:<OFFICE>:<LINE_ID>`). */
export function anchorForFeeLine(office: string, lineId: string): string {
  const code = office.trim().toUpperCase();
  const cleanId = sanitizeToken(lineId);
  if (cleanId) {
    const parsed = AnnotationAnchor.fee(code, cleanId);
    if (parsed) return parsed.rawValue;
  }
  return anchorForFeeOffice(code);
}

/** Builds a validated semantic anchor for a deadline, user date, or custom marker item. */
export function anchorForDeadlineItem(item: {
  id: string;
  office: string;
  category: string;
}): string {
  if (item.category === "userDate") {
    const key = fromTimelineMilestoneID(item.id);
    if (key) return AnnotationAnchor.date(key).rawValue;
    return "general:publication";
  }
  if (item.category === "customNote") {
    const clean = sanitizeToken(item.id);
    const parsed = clean ? AnnotationAnchor.marker(clean) : undefined;
    return parsed ? parsed.rawValue : "general:markers";
  }
  const office = item.office.trim().toUpperCase();
  const cleanId = sanitizeToken(item.id);
  const parsed = cleanId ? AnnotationAnchor.deadline(office, cleanId) : undefined;
  return parsed ? parsed.rawValue : "general:plan";
}

export interface AnchorNoteSummary {
  total: number;
  shared: number;
  privateCount: number;
  openCount: number;
  preview?: string;
}

export function summarizeAnnotationsForAnchor(
  annotations: readonly PlanAnnotation[] | undefined,
  anchor: string,
): AnchorNoteSummary {
  const list = (annotations ?? []).filter((a) => a.anchor === anchor);
  let shared = 0;
  let privateCount = 0;
  let openCount = 0;
  for (const a of list) {
    if (a.visibility === "private") privateCount += 1;
    else shared += 1;
    if (a.status !== "resolved" && a.status !== "approved") openCount += 1;
  }
  return {
    total: list.length,
    shared,
    privateCount,
    openCount,
    preview: list[0]?.body.slice(0, 80),
  };
}

/**
 * Renders a compact clickable note badge (`+ Note` or `Notes (N)`) bound to a validated anchor.
 * Clicking opens the focused anchor notes popover/drawer for that exact row/date/marker.
 */
export function renderNoteBadge(
  annotations: readonly PlanAnnotation[] | undefined,
  anchor: string,
  label: string,
  extraClass = "",
): string {
  const safeAnchor = isValidAnnotationAnchor(anchor) ? anchor : "general:plan";
  const summary = summarizeAnnotationsForAnchor(annotations, safeAnchor);
  const cls = `pf-note-badge${summary.total > 0 ? " has-notes" : ""}${summary.privateCount > 0 ? " has-private" : ""}${extraClass ? ` ${extraClass}` : ""}`;
  const text = summary.total > 0 ? `Notes (${summary.total})` : "+ Note";
  const tip =
    summary.total > 0
      ? `${summary.total} note${summary.total === 1 ? "" : "s"}, ${summary.shared} shared and ${summary.privateCount} private, on ${label}${summary.preview ? `: ${summary.preview}` : ""}`
      : `Add a review note on ${label}`;
  return `<button type="button" class="${cls}" data-act="ann-popover" data-anchor="${esc(safeAnchor)}" data-label="${esc(label)}" title="${esc(tip)}" aria-label="${esc(tip)}">${esc(text)}</button>`;
}

/** Converts a machine anchor (`general:plan`, `fee:US`, `date:grant`, etc.) into a human-friendly label. */
export function formatAnchorDisplay(anchor: string): string {
  if (anchor === "general:plan") return "General plan";
  if (anchor === "general:publication") return "Publication date";
  if (anchor === "general:markers") return "Custom markers";
  const idx = anchor.indexOf(":");
  if (idx < 0) return anchor;
  const kind = anchor.slice(0, idx);
  const rest = anchor.slice(idx + 1);
  if (kind === "fee") {
    const parts = rest.split(":");
    return parts.length > 1 ? `${parts[0]} fee item` : `${parts[0]} fees`;
  }
  if (kind === "deadline") {
    const parts = rest.split(":");
    return parts.length > 1 ? `${parts[0]} deadline` : `${rest} deadline`;
  }
  if (kind === "date") {
    const map: Record<string, string> = {
      filing: "Direct filing date",
      pctFiling: "PCT filing date",
      priority: "Priority date",
      grant: "Grant date",
      disclosure: "Public disclosure date",
    };
    return map[rest] ?? `${rest} date`;
  }
  if (kind === "marker") return "Timeline marker";
  if (kind === "scenario") return `Scenario (${rest})`;
  if (kind === "issue") return `Alert (${rest.replace(/:/g, " · ")})`;
  if (kind === "general") return `Plan (${rest})`;
  return anchor;
}

/**
 * Renders the compact collapsible Plan Notes & Sharing bar inside the main results workspace
 * so totals appear first while Notes count, + Plan Note, and Share Link stay one click away.
 */
export function renderAnnotationsBar(
  s: State,
  shareSafe: boolean,
  feedback = "",
  opts: { inline?: boolean } = {},
): string {
  const all = s.annotations ?? [];
  const privateCount = all.filter((a) => a.visibility === "private").length;
  const sharedCount = all.length - privateCount;
  const countDetail =
    all.length === 0
      ? "0 notes"
      : `${all.length} note${all.length === 1 ? "" : "s"} (${sharedCount} shared${privateCount > 0 ? `, ${privateCount} private` : ""})`;
  const actionsBody = `<div class="pf-row pf-between pf-wrap pf-gap pf-notes-bar-body">
          <span class="pf-row pf-wrap">
            <button type="button" class="pf-btn" data-act="ann-open-all">Manage Notes</button>
            <label class="pf-check pf-small" title="Leave out private notes and custom attorney/translation quotes from exports and share links">
              <input type="checkbox" data-act="ann-sharesafe-bar"${shareSafe ? " checked" : ""}/>
              Leave out private notes &amp; custom quotes (Share-Safe)
            </label>
          </span>
          <span class="pf-row pf-wrap">
            <button type="button" class="pf-btn" data-act="ann-export-sharesafe-bar" title="Download Share-Safe .ptplan.json (private notes and custom quotes removed)">Prepare Share-Safe copy</button>
            <button type="button" class="pf-btn" data-act="ann-export-backup-bar" title="Download complete .ptplan.json backup including private notes and custom quotes">Save full backup</button>
            <button type="button" class="pf-btn" data-act="ann-export-notes-bar" title="Download .ptnotes.json">Save notes</button>
            <button type="button" class="pf-btn" data-act="ann-export-packet-bar">Review Packet (.html)</button>
            <label class="pf-btn" title="Import a saved plan or notes file with 3-way merge preview">Import…
              <input type="file" accept=".json,.ptplan.json,.ptnotes.json" data-act="ann-import-file" class="pf-visually-hidden" aria-label="Import plan or notes JSON"/>
            </label>
          </span>
        </div>
        ${feedback ? `<div class="pf-good pf-small" role="status">${esc(feedback)}</div>` : ""}`;

  if (opts.inline) {
    const inlineNotesHtml =
      all.length > 0
        ? `<div class="pf-notes-inline-list">${all
            .slice(0, 6)
            .map((a) => {
              const visLabel = a.visibility === "private" ? "Private" : "Shared";
              const stLabel = ANNOTATION_STATUS_LABELS[a.status] ?? a.status;
              return `<div class="pf-notes-inline-item pf-small">
                <div class="pf-row pf-between pf-wrap">
                  <span><strong>${esc(formatAnchorDisplay(a.anchor))}</strong> <span class="pf-pill${a.visibility === "private" ? " warn" : ""}">${visLabel}</span> <span class="pf-pill">${esc(stLabel)}</span></span>
                  <button type="button" class="pf-linkbtn pf-small" data-act="ann-popover" data-anchor="${esc(a.anchor)}" data-label="${esc(formatAnchorDisplay(a.anchor))}">Open</button>
                </div>
                <p class="pf-notes-inline-body">${esc(a.body)}</p>
              </div>`;
            })
            .join("")}${all.length > 6 ? `<p class="pf-muted pf-small">Showing 6 of ${all.length} notes. <button type="button" class="pf-linkbtn" data-act="ann-open-all">View all notes</button></p>` : ""}</div>`
        : `<p class="pf-muted pf-small pf-notes-inline-empty">No plan notes yet. Attach a general note or click <strong>+ Note</strong> on any office or fee line.</p>`;

    return `<div class="pf-notes-bar-wrap pf-notes-inline-wrap" data-testid="annotations-bar-wrap">
      <div class="pf-notes-bar-top" data-testid="annotations-bar" aria-label="Review notes and plan sharing">
        <div class="pf-row pf-wrap">
          <strong class="pf-small">Plan Notes &amp; Sharing</strong>
          <span class="pf-pill${all.length > 0 ? " pf-pill-accent" : ""}" data-testid="annotations-count-pill">${esc(countDetail)}</span>
        </div>
        <span class="pf-notes-bar-actions">
          <button type="button" class="pf-btn on" data-act="ann-popover" data-anchor="general:plan" data-label="General Plan">+ Plan Note</button>
          <button type="button" class="pf-btn" data-act="ann-share-url-bar">Copy share link</button>
        </span>
      </div>
      ${actionsBody}
      ${inlineNotesHtml}
    </div>`;
  }

  const open = Boolean(s.open.notesBar) || Boolean(feedback);
  return `<div class="pf-notes-bar-wrap" data-testid="annotations-bar-wrap">
    <div class="pf-notes-bar-top">
      <details class="pf-notes-bar" data-section="notesBar" data-testid="annotations-bar" aria-label="Review notes and plan sharing"${open ? " open" : ""}>
        <summary class="pf-notes-bar-summary">
          <span class="pf-row pf-wrap">
            <span class="pf-tri" aria-hidden="true">▸</span>
            <strong class="pf-small">Notes &amp; Sharing</strong>
            <span class="pf-pill${all.length > 0 ? " pf-pill-accent" : ""}" data-testid="annotations-count-pill">${esc(countDetail)}</span>
          </span>
        </summary>
        ${actionsBody}
      </details>
      <span class="pf-notes-bar-actions">
        <button type="button" class="pf-btn on" data-act="ann-popover" data-anchor="general:plan" data-label="General Plan">+ Plan Note</button>
        <button type="button" class="pf-btn" data-act="ann-share-url-bar">Copy share link</button>
      </span>
    </div>
  </div>`;
}

function renderMergePreviewPanel(dlg: AnnotationsDialogState, currentPlanId?: string): string {
  const pending = dlg.pendingImport;
  if (!pending) return "";
  const p = pending.preview;
  const incomingPlanId = pending.bundle?.planId ?? pending.notes?.planId ?? "";
  const localPlanId = currentPlanId?.trim() || "(none)";
  const hasPlanIdMismatch = Boolean(incomingPlanId && localPlanId !== "(none)" && incomingPlanId !== localPlanId);
  const conflictRows = p.conflicts
    .map((c) => {
      const current =
        pending.resolutions[c.id] ?? (c.kind === "deleteVsEdit" ? "keepLocal" : "keepBoth");
      const conflictKindLabel =
        c.kind === "deleteVsEdit" ? "Deleted vs. edited" : c.kind === "editConflict" ? "Both edited" : c.kind;
      const localStatus = ANNOTATION_STATUS_LABELS[c.local.status] ?? c.local.status;
      const incomingStatus = c.incoming ? (ANNOTATION_STATUS_LABELS[c.incoming.status] ?? c.incoming.status) : "";
      return `<div class="pf-panel pf-small" data-conflict-id="${esc(c.id)}">
        <div class="pf-row pf-between pf-wrap">
          <strong>Conflict (${esc(conflictKindLabel)}): ${esc(formatAnchorDisplay(c.anchor))}</strong>
          <select class="pf-input pf-select-sm" data-act="ann-resolve" data-v="${esc(c.id)}" aria-label="Resolution for ${esc(c.id)}">
            <option value="keepLocal"${current === "keepLocal" ? " selected" : ""}>Keep Local</option>
            <option value="takeIncoming"${current === "takeIncoming" ? " selected" : ""}>Take Incoming</option>
            ${c.kind === "editConflict" ? `<option value="keepBoth"${current === "keepBoth" ? " selected" : ""}>Keep both</option>` : ""}
          </select>
        </div>
        <div><strong>Local (rev ${c.local.revision}):</strong> [${esc(localStatus)}] ${esc(c.local.body)}</div>
        ${c.incoming ? `<div><strong>Incoming (rev ${c.incoming.revision}):</strong> [${esc(incomingStatus)}] ${esc(c.incoming.body)}</div>` : `<div class="pf-warn">Incoming file requested deletion (baseRevision ${c.local.revision}).</div>`}
      </div>`;
    })
    .join("");

  const planIdentityHtml = incomingPlanId
    ? `<div class="pf-small" data-testid="merge-plan-id-compare">
        Current plan ID: <code>${esc(localPlanId)}</code> &middot; Incoming plan ID: <code>${esc(incomingPlanId)}</code>
        ${hasPlanIdMismatch ? `<span class="pf-pill warn">Different plan ID</span>` : `<span class="pf-pill">Same plan ID</span>`}
      </div>`
    : "";

  const mismatchWarningHtml = hasPlanIdMismatch
    ? `<div class="pf-callout warn pf-small" role="alert" data-testid="merge-plan-id-mismatch">
        <strong>Different plan detected:</strong> This file belongs to plan <code>${esc(incomingPlanId)}</code>, while your open plan is <code>${esc(localPlanId)}</code>. Open as a separate plan to keep notes and settings isolated, or explicitly choose a merge option below to combine notes across plans.
      </div>`
    : "";

  const actionRow =
    pending.kind === "ptplan"
      ? `<div class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="ann-import-open-separate">Open as separate plan</button>
          <button type="button" class="pf-btn" data-act="ann-import-apply">Merge review notes (Notes Only)</button>
          <button type="button" class="pf-btn" data-act="ann-import-replace-plan">Load Full Plan + Merge Notes</button>
        </div>
        <div class="pf-muted pf-small">Open as separate plan replaces your workspace cleanly and saves your previous plan for recovery. Merge options combine notes from both plans.</div>`
      : `<div class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="ann-import-apply">Apply Merge</button>
        </div>`;

  return `<section class="pf-callout info pf-merge-preview" data-testid="merge-preview">
    <div class="pf-row pf-between pf-wrap">
      <strong>3-Way Merge Preview: ${esc(pending.fileName)}</strong>
      <button type="button" class="pf-linkbtn" data-act="ann-import-cancel">Cancel</button>
    </div>
    ${planIdentityHtml}
    ${mismatchWarningHtml}
    <div class="pf-small">
      Added: <strong>${p.added.length}</strong> · Updated: <strong>${p.updated.length}</strong> · Deleted: <strong>${p.deletedIds.length}</strong> · Replies appended: <strong>${p.repliesAppended}</strong> · Private preserved: <strong>${p.preservedPrivateCount}</strong> · Conflicts: <strong>${p.conflicts.length}</strong>
    </div>
    ${p.warnings.length ? `<ul class="pf-small pf-warn">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
    ${conflictRows}
    ${actionRow}
  </section>`;
}

function renderAnnotationCard(ann: PlanAnnotation, editingId: string | undefined): string {
  const isEditing = editingId === ann.id;
  const visLabel = ann.visibility === "private" ? "Private" : "Shared";
  const visToggleTitle =
    ann.visibility === "private"
      ? "Switch visibility to Shared (included in Share-Safe exports)"
      : "Switch visibility to Private (stays local only)";
  const replies = ann.replies
    .map(
      (r) =>
        `<div class="pf-ann-reply pf-small"><strong>${esc(r.author || "Reviewer")}</strong> <span class="pf-muted">${esc(r.createdAt)}</span>: ${esc(r.body)}</div>`,
    )
    .join("");

  const bodySection = isEditing
    ? `<div class="pf-ann-edit-form">
        <textarea class="pf-input" id="pf-ann-edit-body-${esc(ann.id)}" rows="3" aria-label="Edit note body">${esc(ann.body)}</textarea>
        <div class="pf-row pf-wrap pf-gap">
          <button type="button" class="pf-btn on" data-act="ann-edit-save" data-v="${esc(ann.id)}" title="Save edit (Cmd/Ctrl+Enter)">Save</button>
          <button type="button" class="pf-btn" data-act="ann-edit-cancel" title="Cancel edit (Escape)">Cancel</button>
          <span class="pf-muted pf-small">Cmd/Ctrl+Enter to save · Esc to cancel</span>
        </div>
      </div>`
    : `<p class="pf-ann-body">${esc(ann.body)}</p>`;

  return `<article class="pf-panel pf-ann-card" data-ann-id="${esc(ann.id)}">
    <div class="pf-row pf-between pf-wrap">
      <span>
        <span class="pf-strong pf-small" title="${esc(ann.anchor)}">${esc(formatAnchorDisplay(ann.anchor))}</span>
        <button type="button" class="pf-pill pf-vis-toggle${ann.visibility === "private" ? " warn" : ""}" data-act="ann-toggle-vis" data-v="${esc(ann.id)}" title="${esc(visToggleTitle)}">${visLabel}</button>
        <span class="pf-muted pf-small">rev ${ann.revision}${ann.author ? ` · ${esc(ann.author)}` : ""}</span>
      </span>
      <span class="pf-row pf-wrap">
        <select class="pf-input pf-select-sm" data-act="ann-status" data-v="${esc(ann.id)}" aria-label="Status for ${esc(ann.id)}">
          ${ANNOTATION_STATUSES.map((st) => `<option value="${esc(st)}"${st === ann.status ? " selected" : ""}>${esc(ANNOTATION_STATUS_LABELS[st])}</option>`).join("")}
        </select>
        ${isEditing ? "" : `<button type="button" class="pf-btn" data-act="ann-edit-start" data-v="${esc(ann.id)}">Edit</button>`}
        <button type="button" class="pf-btn" data-act="ann-delete" data-v="${esc(ann.id)}">Delete</button>
      </span>
    </div>
    ${bodySection}
    ${replies ? `<div class="pf-ann-replies">${replies}</div>` : ""}
    <div class="pf-row pf-wrap pf-ann-reply-row">
      <input class="pf-input" id="pf-rep-author-${esc(ann.id)}" placeholder="Author (optional)" aria-label="Reply author"/>
      <input class="pf-input" id="pf-rep-body-${esc(ann.id)}" placeholder="Add a reply… (Cmd/Ctrl+Enter)" aria-label="Reply text"/>
      <button type="button" class="pf-btn" data-act="ann-reply" data-v="${esc(ann.id)}" title="Add reply (Cmd/Ctrl+Enter)">Reply</button>
    </div>
  </article>`;
}

export function renderAnnotationsDialog(s: State, dlg: AnnotationsDialogState, tipHtml = ""): string {
  const all = s.annotations ?? [];
  const isAnchorView = dlg.viewMode === "anchor" && Boolean(dlg.focusAnchor);
  const scoped = isAnchorView
    ? all.filter((a) => a.anchor === dlg.focusAnchor)
    : all;
  const filtered = scoped.filter((a) => dlg.statusFilter === "all" || a.status === dlg.statusFilter);
  const privateCount = all.filter((a) => a.visibility === "private").length;
  const defaultAnchor = dlg.focusAnchor && isValidAnnotationAnchor(dlg.focusAnchor)
    ? dlg.focusAnchor
    : "general:plan";

  const listHTML =
    filtered.length === 0
      ? `<p class="pf-muted pf-small">${isAnchorView ? "No notes on this item yet. Add one below." : "No review notes matching this filter yet."}</p>`
      : filtered.map((ann) => renderAnnotationCard(ann, dlg.editingId)).join("");

  const headerTitle = isAnchorView
    ? `Notes: ${dlg.focusLabel || dlg.focusAnchor}`
    : "Review Notes, Bundles & Share Link";

  const topActions = isAnchorView
    ? `<div class="pf-row pf-between pf-wrap pf-gap">
        <span class="pf-small pf-muted">Item: <strong>${esc(dlg.focusLabel || formatAnchorDisplay(defaultAnchor))}</strong> · ${scoped.length} note${scoped.length === 1 ? "" : "s"} here</span>
        <span class="pf-row pf-wrap">
          <button type="button" class="pf-btn" data-act="ann-view-all">All Notes &amp; Bundles (${all.length})</button>
        </span>
      </div>`
    : `<div class="pf-row pf-between pf-wrap pf-gap">
        <label class="pf-check pf-small">
          <input type="checkbox" data-act="ann-sharesafe"${dlg.shareSafeExport ? " checked" : ""}/>
          Leave out private notes &amp; custom quotes${privateCount > 0 ? ` (${privateCount} private)` : ""}
        </label>
        <span class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="ann-share-url">Copy share link</button>
          <button type="button" class="pf-btn" data-act="ann-export-sharesafe" title="Download Share-Safe .ptplan.json (private notes and custom quotes removed)">Prepare Share-Safe copy</button>
          <button type="button" class="pf-btn" data-act="ann-export-backup" title="Download complete .ptplan.json backup including private notes and custom quotes">Save full backup</button>
          <button type="button" class="pf-btn" data-act="ann-export-notes" title="Download .ptnotes.json">Save notes</button>
          <button type="button" class="pf-btn" data-act="ann-export-packet">Review Packet (.html)</button>
        </span>
      </div>
      <div class="pf-row pf-between pf-wrap pf-gap">
        <label class="pf-small">Filter status:
          <select class="pf-input pf-select-sm" data-act="ann-filter" aria-label="Filter notes by status">
            <option value="all"${dlg.statusFilter === "all" ? " selected" : ""}>All (${all.length})</option>
            ${ANNOTATION_STATUSES.map((st) => `<option value="${esc(st)}"${dlg.statusFilter === st ? " selected" : ""}>${esc(ANNOTATION_STATUS_LABELS[st])}</option>`).join("")}
          </select>
        </label>
        <label class="pf-btn">Import saved plan or notes
          <input type="file" accept=".json,.ptplan.json,.ptnotes.json" data-act="ann-import-file" class="pf-visually-hidden" aria-label="Import plan or notes JSON"/>
        </label>
      </div>`;

  const undoToast = dlg.lastDeleted
    ? `<div class="pf-callout info pf-ann-undo-toast pf-row pf-between pf-wrap" role="status" data-testid="ann-undo-toast">
        <span class="pf-small">Deleted ${dlg.lastDeleted.annotation.visibility === "shared" ? "shared" : "private"} note on <strong>${esc(formatAnchorDisplay(dlg.lastDeleted.annotation.anchor))}</strong>.</span>
        <span class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="ann-undo-delete">Undo Delete</button>
          <button type="button" class="pf-linkbtn" data-act="ann-undo-dismiss">Dismiss</button>
        </span>
      </div>`
    : "";

  return `<div class="pf-form pf-ann-modal" data-testid="${isAnchorView ? "annotation-popover" : "annotations-modal"}">
    <div class="pf-row pf-between pf-wrap">
      <h3 class="pf-h2" id="pf-dialog-title">${esc(headerTitle)}</h3>
      <button type="button" class="pf-btn" data-act="dialog-close">Close</button>
    </div>
    ${tipHtml ? `<div class="pf-qt-slot-notes">${tipHtml}</div>` : ""}
    ${topActions}
    ${undoToast}
    ${dlg.feedback ? `<p class="pf-good pf-small" role="status">${esc(dlg.feedback)}</p>` : ""}
    ${dlg.error ? `<p class="pf-warn pf-small" role="alert">${esc(dlg.error)}</p>` : ""}
    ${renderMergePreviewPanel(dlg, s.planId)}
    <div class="pf-ann-list">${listHTML}</div>
    <fieldset class="pf-ann-add">
      <legend>Add Review Note</legend>
      <div class="pf-row pf-wrap pf-gap">
        <label class="pf-field">Topic / Item <input class="pf-input" id="pf-ann-anchor" value="${esc(dlg.draftAnchor ?? defaultAnchor)}" placeholder="e.g. fee:EP or date:grant" aria-label="Note anchor"/></label>
        <label class="pf-field">Visibility
          <select class="pf-input" id="pf-ann-vis">
            <option value="shared"${(dlg.draftVisibility ?? "shared") === "shared" ? " selected" : ""}>Shared</option>
            <option value="private"${dlg.draftVisibility === "private" ? " selected" : ""}>Private (stays local)</option>
          </select>
        </label>
        <label class="pf-field">Status
          <select class="pf-input" id="pf-ann-status">
            ${ANNOTATION_STATUSES.map((st) => `<option value="${esc(st)}"${st === (dlg.draftStatus ?? "question") ? " selected" : ""}>${esc(ANNOTATION_STATUS_LABELS[st])}</option>`).join("")}
          </select>
        </label>
        <label class="pf-field">Author (optional) <input class="pf-input" id="pf-ann-author" value="${esc(dlg.draftAuthor ?? "")}" placeholder="Name or team"/></label>
      </div>
      <label class="pf-field">Note <textarea class="pf-input" id="pf-ann-body" rows="2" placeholder="Record a question, decision, or assumption… (Cmd/Ctrl+Enter to submit)">${esc(dlg.draftBody ?? "")}</textarea></label>
      <div class="pf-row pf-wrap"><button type="button" class="pf-btn on" data-act="ann-add" title="Add Note (Cmd/Ctrl+Enter)">Add Note</button><span class="pf-muted pf-small">Cmd/Ctrl+Enter to submit</span></div>
    </fieldset>
  </div>`;
}

export function createAnnotationRecord(params: {
  id: string;
  anchor: string;
  body: string;
  author?: string;
  visibility: AnnotationVisibility;
  status: AnnotationStatus;
  nowISO: string;
}): PlanAnnotation {
  const out: PlanAnnotation = {
    id: params.id,
    anchor: params.anchor.trim(),
    visibility: params.visibility,
    status: params.status,
    body: params.body.trim(),
    createdAt: params.nowISO,
    updatedAt: params.nowISO,
    baseRevision: 0,
    revision: 1,
    replies: [],
  };
  if (params.author && params.author.trim().length > 0) out.author = params.author.trim();
  return out;
}

/** Updates an annotation's body in-place (advancing `baseRevision`/`revision`). */
export function updateAnnotationBody(
  annotations: PlanAnnotation[],
  id: string,
  nextBody: string,
  nowISO: string,
): { updated?: PlanAnnotation; annotations: PlanAnnotation[] } {
  const trimmed = nextBody.trim();
  if (!trimmed) return { annotations: [...annotations] };
  let updated: PlanAnnotation | undefined;
  const next = annotations.map((a) => {
    if (a.id !== id) return a;
    if (a.body === trimmed) {
      updated = a;
      return a;
    }
    updated = {
      ...a,
      body: trimmed,
      baseRevision: a.revision,
      revision: a.revision + 1,
      updatedAt: nowISO,
    };
    return updated;
  });
  return { updated, annotations: next };
}

/** Toggles an annotation's visibility between `shared` and `private` (advancing `revision`). */
export function toggleAnnotationVisibility(
  annotations: PlanAnnotation[],
  id: string,
  nowISO: string,
): { updated?: PlanAnnotation; annotations: PlanAnnotation[] } {
  let updated: PlanAnnotation | undefined;
  const next = annotations.map((a) => {
    if (a.id !== id) return a;
    const nextVis: AnnotationVisibility = a.visibility === "private" ? "shared" : "private";
    updated = {
      ...a,
      visibility: nextVis,
      baseRevision: a.revision,
      revision: a.revision + 1,
      updatedAt: nowISO,
    };
    return updated;
  });
  return { updated, annotations: next };
}

/**
 * Deletes an annotation by `id`, recording a `deletedIds` merge tombstone ONLY when
 * `removed.visibility === "shared"` so deleted private note IDs/timestamps never leak
 * into Share-Safe `.ptplan.json` / `.ptnotes.json` exports.
 */
export function deleteAnnotationWithTombstone(
  annotations: PlanAnnotation[],
  deletedIds: AnnotationDeletionRef[],
  id: string,
  nowISO: string,
): {
  removed?: PlanAnnotation;
  annotations: PlanAnnotation[];
  deletedIds: AnnotationDeletionRef[];
  recordedTombstone: boolean;
  undo?: DeletedAnnotationUndoRecord;
} {
  const idx = annotations.findIndex((x) => x.id === id);
  if (idx < 0) {
    return { annotations: [...annotations], deletedIds: [...deletedIds], recordedTombstone: false };
  }
  const nextAnns = [...annotations];
  const [removed] = nextAnns.splice(idx, 1);
  if (removed.visibility === "shared") {
    const previousTombstone = deletedIds.find((d) => d.id === removed.id);
    const nextDeleted = [
      ...deletedIds.filter((d) => d.id !== removed.id),
      { id: removed.id, baseRevision: removed.revision, deletedAt: nowISO },
    ];
    return {
      removed,
      annotations: nextAnns,
      deletedIds: nextDeleted,
      recordedTombstone: true,
      undo: {
        annotation: removed,
        originalIndex: idx,
        recordedTombstone: true,
        previousTombstone,
      },
    };
  }
  return {
    removed,
    annotations: nextAnns,
    deletedIds: [...deletedIds],
    recordedTombstone: false,
    undo: {
      annotation: removed,
      originalIndex: idx,
      recordedTombstone: false,
    },
  };
}

/**
 * Restores a recently deleted annotation at its original list position and reverts any
 * `deletedIds` tombstone that was added by the delete action.
 */
export function restoreDeletedAnnotation(
  annotations: PlanAnnotation[],
  deletedIds: AnnotationDeletionRef[],
  undo: DeletedAnnotationUndoRecord,
): { annotations: PlanAnnotation[]; deletedIds: AnnotationDeletionRef[] } {
  const nextAnns = [...annotations];
  if (!nextAnns.some((a) => a.id === undo.annotation.id)) {
    const insertAt = Math.max(0, Math.min(undo.originalIndex, nextAnns.length));
    nextAnns.splice(insertAt, 0, undo.annotation);
  }
  let nextDeleted = [...deletedIds];
  if (undo.recordedTombstone) {
    nextDeleted = nextDeleted.filter((d) => d.id !== undo.annotation.id);
    if (undo.previousTombstone) {
      nextDeleted.push(undo.previousTombstone);
    }
  }
  return { annotations: nextAnns, deletedIds: nextDeleted };
}

/**
 * Pre-read file-size guard for `.ptplan.json` / `.ptnotes.json` imports so oversized files
 * are rejected before `file.text()` buffers them into browser memory.
 */
export function checkImportFileByteLimit(fileSizeBytes: number): string | undefined {
  if (fileSizeBytes > PLAN_BUNDLE_LIMITS.maxFileBytes) {
    return `File size (${fileSizeBytes} bytes) exceeds the ${PLAN_BUNDLE_LIMITS.maxFileBytes}-byte (2 MB) safety limit.`;
  }
  return undefined;
}
