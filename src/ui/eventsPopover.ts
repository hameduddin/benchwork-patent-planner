// Part B Option 2: Prosecution Event Popover, Allowance->Grant Reconciliation Nudge,
// Read-Only Extension Ladder Stepper (Timeline Inspector), and 0-px Default Sidebar Active Chips.

import {
  allowanceGrantReconcileNudge,
  buildExtensionLadders,
  eligibleProsecutionEvents,
  shortEventLabel,
  type DeadlineEventStageGroup,
  type DeadlineEventType,
  type ExtensionLadderModel,
  type ProjectMilestone,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { isDate, prettyDate } from "./dates.ts";
import type { Item } from "./deadlines.ts";
import { esc, escUi } from "./html.ts";
import { activeOffices, grantDate, pctActive, routeFor } from "./state.ts";

const STAGE_GROUP_TITLES: ReadonlyArray<[DeadlineEventStageGroup, string]> = [
  ["search", "Search & Publication"],
  ["examination", "Examination & Office Actions"],
  ["allowance", "Allowance & Grant"],
];

function effectiveOfficeRoutes(ctx: Ctx): Record<string, string> {
  const { s } = ctx;
  const out: Record<string, string> = {};
  for (const o of activeOffices(s)) {
    out[o.toUpperCase()] = routeFor(s, o);
  }
  return out;
}

export function eligibleEventsForCtx(ctx: Ctx, officeFilter?: string): DeadlineEventType[] {
  const { s, cat } = ctx;
  const all = eligibleProsecutionEvents(
    cat.eventTypes ?? [],
    activeOffices(s),
    pctActive(s) && s.base === "pct" ? "pctNationalPhase" : "direct",
    effectiveOfficeRoutes(ctx),
  );
  if (!officeFilter) return all;
  const target = officeFilter.trim().toUpperCase();
  return all.filter((e) => e.office.toUpperCase() === target);
}

/**
 * Toolbar `+ Event` popover for logging prosecution events (OA, Allowance, ISR, R.71(3), etc.).
 * Responsive: becomes a full-width bottom sheet on mobile (`<= 640px`) via `.pf-event-pop-body`.
 */
export function renderEventPopoverButton(ctx: Ctx): string {
  const { s, cat } = ctx;
  const allEligible = eligibleEventsForCtx(ctx);
  const filtered = ctx.eventFilterOffice ? eligibleEventsForCtx(ctx, ctx.eventFilterOffice) : allEligible;
  const choices = filtered.length > 0 ? filtered : allEligible;
  const loggedEntries = Object.entries(s.eventDates ?? {})
    .filter(([, d]) => isDate(d))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const loggedCount = loggedEntries.length;

  const selectedKey =
    (ctx.eventDraftKey && choices.some((c) => c.key === ctx.eventDraftKey) ? ctx.eventDraftKey : undefined) ??
    choices[0]?.key ??
    "";
  const selectedMeta = choices.find((c) => c.key === selectedKey);
  const existingDate = selectedKey ? s.eventDates?.[selectedKey] : undefined;
  const draftDate =
    ctx.eventDraftDate && isDate(ctx.eventDraftDate)
      ? ctx.eventDraftDate
      : existingDate && isDate(existingDate)
        ? existingDate
        : ctx.asOf;

  const groupedOptions = STAGE_GROUP_TITLES.map(([grp, label]) => {
    const items = choices.filter((c) => c.stageGroup === grp);
    if (!items.length) return "";
    return `<optgroup label="${esc(label)}">${items
      .map((et) => {
        const has = Boolean(s.eventDates?.[et.key]);
        return `<option value="${esc(et.key)}"${et.key === selectedKey ? " selected" : ""}>${esc(et.office)} · ${esc(et.label)}${has ? " ✓" : ""}</option>`;
      })
      .join("")}</optgroup>`;
  })
    .filter(Boolean)
    .join("");

  const activeListHtml = loggedCount
    ? `<div class="pf-ev-active-list" data-testid="event-popover-active-list">
        <div class="pf-row pf-between pf-small">
          <strong>Logged events (${loggedCount})</strong>
          <button type="button" class="pf-linkbtn" data-act="event-clear">Clear all</button>
        </div>
        ${loggedEntries
          .map(([k, d]) => {
            const label = shortEventLabel(k, cat.eventTypes ?? []);
            return `<div class="pf-row pf-between pf-ev-active-row">
              <button type="button" class="pf-linkbtn" data-act="event-edit" data-v="${esc(k)}" title="Edit ${esc(label)}"><strong>${esc(label)}</strong> · ${esc(prettyDate(d))}</button>
              <button type="button" class="pf-linkbtn pf-ev-del" data-act="event-remove" data-v="${esc(k)}" aria-label="Remove ${esc(label)}">×</button>
            </div>`;
          })
          .join("")}
      </div>`
    : "";

  const formBody =
    choices.length === 0
      ? `<p class="pf-muted pf-small">Add PCT or a supported jurisdiction (US, EP, CA, GB, DE, JP, KR, CN, AU, NZ, IN, SG, BR, MX) to log prosecution events such as Office Actions, Search Reports, or Notices of Allowance.</p>`
      : `<div class="pf-ev-head pf-row pf-between">
          <strong>${ctx.eventFilterOffice ? `Log ${esc(ctx.eventFilterOffice)} Event` : "Log Prosecution Event"}</strong>
          ${ctx.eventFilterOffice ? `<button type="button" class="pf-linkbtn pf-small" data-act="event-open">All offices</button>` : `<button type="button" class="pf-linkbtn pf-small" data-act="event-close" aria-label="Close event dialog">Close</button>`}
        </div>
        <label class="pf-field">Event
          <select class="pf-input" id="pf-ev-key" data-act="event-select-change" aria-label="Prosecution event type">${groupedOptions}</select>
        </label>
        <label class="pf-field">Mailing / Event Date
          <input type="date" class="pf-input" id="pf-ev-date" min="1900-01-01" max="2199-12-31" value="${esc(draftDate)}" aria-label="Prosecution event date"/>
        </label>
        <div class="pf-row pf-wrap pf-ev-quick-chips" role="group" aria-label="Quick event dates">
          <button type="button" class="pf-btn pf-btn-xs" data-act="event-quick-date" data-v="0">Today</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="event-quick-date" data-v="-1">Yest</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="event-quick-date" data-v="-7">-7d</button>
          <button type="button" class="pf-btn pf-btn-xs" data-act="event-quick-date" data-v="-1m">-1m</button>
        </div>
        ${
          selectedMeta
            ? `<div class="pf-ev-help pf-small">
                <div>${escUi(selectedMeta.help)}</div>
              </div>`
            : ""
        }
        <div class="pf-row pf-wrap">
          <button type="button" class="pf-btn on" data-act="event-save">${existingDate ? "Update Event" : "Log Event"}</button>
          ${existingDate ? `<button type="button" class="pf-btn" data-act="event-remove" data-v="${esc(selectedKey)}">Remove</button>` : ""}
          <button type="button" class="pf-btn" data-act="event-close">Cancel</button>
        </div>
        ${activeListHtml}
        <p class="pf-muted pf-small pf-ev-honesty">Models one active round per office (latest mailed action). Confirm exact statutory periods and extensions with a qualified patent professional.</p>`;

  const summaryLabel = loggedCount > 0 ? `+ Event (${loggedCount}) ▾` : "+ Event ▾";
  return `<details class="pf-pop pf-event-pop" data-section="eventLog" data-testid="event-popover"${s.open.eventLog ? " open" : ""}>
    <summary${loggedCount > 0 ? ' class="pf-event-has-active"' : ""}>${esc(summaryLabel)}</summary>
    <div class="pf-pop-body pf-event-pop-body" role="dialog" aria-label="Log prosecution event">
      ${formBody}
    </div>
  </details>`;
}

/**
 * 1-click Allowance -> Grant reconciliation nudge when a logged Allowance / R.71(3) / Acceptance
 * event falls near or after the current Estimated Grant Date.
 */
export function renderAllowanceGrantNudge(ctx: Ctx): string {
  const { s, cat } = ctx;
  const nudge = allowanceGrantReconcileNudge(s.eventDates ?? {}, cat.eventTypes ?? [], grantDate(s));
  if (!nudge) return "";
  return `<div class="pf-callout info pf-grant-nudge" data-testid="allowance-grant-nudge">
    <div class="pf-row pf-between pf-wrap pf-gap">
      <div class="pf-small">
        <strong>Allowance &amp; Grant timing</strong>: ${escUi(nudge.message)}
      </div>
      <button type="button" class="pf-btn on pf-btn-xs" data-act="apply-grant-nudge" data-v="${esc(nudge.suggestedGrantDate)}">Adjust Est. Grant → ${esc(prettyDate(nudge.suggestedGrantDate))}</button>
    </div>
  </div>`;
}

/** Finds the paired Extension Ladder model for a milestone item (if it belongs to a ladder pair). */
export function extensionLadderForItem(ctx: Ctx, item: Item): ExtensionLadderModel | undefined {
  const group = item.m?.ladderGroup;
  if (!group || !ctx.dl?.milestones?.length) return undefined;
  const ladders = buildExtensionLadders(
    ctx.dl.milestones as unknown as ProjectMilestone[],
    ctx.s.eventDates ?? {},
    ctx.cat.eventTypes ?? [],
    ctx.s.adjustHolidays,
    ctx.cat.holidayTable,
  );
  return ladders.find((l) => l.office === item.office && l.ladderGroup === group);
}

/**
 * Read-only Interactive Extension Ladder Stepper rendered inside the Timeline Inspector
 * for paired `(initial, max)` event-driven response deadlines.
 */
export function renderExtensionLadderStepper(ctx: Ctx, item: Item): string {
  const ladder = extensionLadderForItem(ctx, item);
  if (!ladder) return "";
  const isMaxActive = item.m?.ladderTier === "max";
  return `<div class="pf-ladder-stepper" data-testid="extension-ladder-stepper">
    <div class="pf-row pf-between pf-wrap pf-small">
      <strong>Extension Ladder · ${esc(ladder.office)} ${esc(ladder.eventShortLabel)}</strong>
      <span class="pf-muted">Event: ${esc(prettyDate(ladder.triggerEventDate))}</span>
    </div>
    <ol class="pf-ladder-steps" aria-label="Statutory response extension steps">
      ${ladder.steps
        .map((step) => {
          const active = (step.isBase && !isMaxActive) || (step.isHardWall && isMaxActive);
          const cls = [
            "pf-ladder-step",
            step.isBase ? "is-base" : "",
            step.isHardWall ? "is-wall" : "",
            active ? "is-active" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const targetId = step.isBase ? ladder.initialMilestoneID : step.isHardWall ? ladder.maxMilestoneID : "";
          const inner = `<span class="pf-ladder-step-lbl">${esc(step.label)}</span>
            <span class="pf-ladder-step-date">${esc(prettyDate(step.date))}</span>
            ${step.holidayNote ? `<span class="pf-ladder-step-note" title="${escUi(step.holidayNote)}">Holiday adj.</span>` : ""}`;
          return `<li class="${cls}">${
            targetId
              ? `<button type="button" class="pf-ladder-step-btn" data-act="tl-pin" data-v="${esc(targetId)}">${inner}</button>`
              : `<div class="pf-ladder-step-box">${inner}</div>`
          }</li>`;
        })
        .join("")}
    </ol>
    ${ladder.caveat ? `<div class="pf-muted pf-small pf-ladder-caveat">${escUi(ladder.caveat)}</div>` : ""}
  </div>`;
}

/**
 * 0-px default sidebar section: renders nothing when no prosecution events are logged;
 * shows compact removable chips when >= 1 event is active.
 */
export function renderSidebarActiveEvents(ctx: Ctx): string {
  const { s, cat } = ctx;
  const entries = Object.entries(s.eventDates ?? {})
    .filter(([, d]) => isDate(d))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return "";
  return `<details class="pf-nested pf-sidebar-events" data-testid="sidebar-active-events" open>
    <summary>Prosecution Events (${entries.length})</summary>
    <div class="pf-chips pf-ev-chips">
      ${entries
        .map(([k, d]) => {
          const label = shortEventLabel(k, cat.eventTypes ?? []);
          return `<span class="pf-ev-chip">
            <button type="button" class="pf-linkbtn" data-act="event-edit" data-v="${esc(k)}" title="Edit ${esc(label)}">⚑ ${esc(label)} · ${esc(prettyDate(d))}</button>
            <button type="button" class="pf-ev-chip-x" data-act="event-remove" data-v="${esc(k)}" aria-label="Remove ${esc(label)}">×</button>
          </span>`;
        })
        .join("")}
    </div>
  </details>`;
}
