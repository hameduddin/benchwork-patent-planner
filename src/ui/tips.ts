// Centralized Contextual Quick Tips system (strict 1-at-a-time queue + Show tips again).
// Renders Option A Inverted Deep-Ink Quick Tip cards with directional carets and
// action-based auto-dismissal across Fee Planner, Project Deadlines, World Map, and Notes.

import type { Ctx } from "./ctx.ts";
import { CLOSED_PCT, NON_PCT, activeOffices, nationalOffices, pctActive, type State } from "./state.ts";

export const TIPS_STORAGE_KEY = "bw_pp_dismissed_tips_v1";

export type TipId =
  | "route-toggle"
  | "examples-collapsed"
  | "spend-gates"
  | "map-click"
  | "line-actions"
  | "timeline-drag"
  | "cmdk-palette"
  | "notes-annotation"
  | "summary-email";

export type TipCaret = "caret-down" | "caret-down-center" | "caret-up" | "caret-up-right" | "caret-none";

export interface QuickTipDef {
  id: TipId;
  num: string;
  title: string;
  copyHtml: string;
  caret: TipCaret;
}

export interface TipStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface TipsSessionState {
  dismissed: Set<TipId>;
  examplesJustCollapsed: boolean;
  mapEverOpened: boolean;
  officeEverExpanded: boolean;
  deadlinesVisited: boolean;
  settingsOffTriggered: boolean;
  notesOpened: boolean;
  notesModalOpen: boolean;
  planEditCount: number;
}

export const QUICK_TIPS: readonly QuickTipDef[] = [
  {
    id: "route-toggle",
    num: "01",
    title: "Hybrid Routes (PCT vs. Direct)",
    copyHtml:
      "Click <strong>PCT &#8644;</strong> or <strong>Direct &#8644;</strong> on any jurisdiction below to mix routes. Faded badges cannot be changed.",
    caret: "caret-down",
  },
  {
    id: "examples-collapsed",
    num: "02",
    title: "Where Starter Examples Went",
    copyHtml:
      "Starter scenarios now live under <strong>Examples &#9662;</strong> anytime you want to compare a different filing strategy.",
    caret: "caret-up",
  },
  {
    id: "spend-gates",
    num: "03",
    title: "Click-to-Filter Spend Gates",
    copyHtml:
      "Click any timing stage below to highlight and filter the fee breakdown to just those items. Click again to clear.",
    caret: "caret-down",
  },
  {
    id: "map-click",
    num: "04",
    title: "Direct Country Selection on Map",
    copyHtml:
      "Click any country on the map to add, include, or exclude it directly from your plan.",
    caret: "caret-down-center",
  },
  {
    id: "line-actions",
    num: "05",
    title: "Per-Line Rules, Paid Status & Notes",
    copyHtml:
      "Use the actions on any fee line to inspect the official <strong>Rule</strong> citation, mark it <strong>Paid</strong>, or attach a <strong>+ Note</strong>.",
    caret: "caret-down",
  },
  {
    id: "timeline-drag",
    num: "06",
    title: "Draggable What-If Timeline",
    copyHtml:
      "Drag any filing handle left or right to simulate What-If dates, cost shifts, and red statutory cliffs.",
    caret: "caret-down-center",
  },
  {
    id: "cmdk-palette",
    num: "07",
    title: "Keyboard Control with Settings Off",
    copyHtml:
      "Press <kbd>&#8984;K</kbd> (or <kbd>Ctrl+K</kbd>) anytime to add offices, switch routes, or change settings while the sidebar is hidden.",
    caret: "caret-none",
  },
  {
    id: "notes-annotation",
    num: "08",
    title: "Shared vs. Private Notes & Annotations",
    copyHtml:
      "Attach notes to the whole plan or individual fee lines. <strong>Shared</strong> notes travel in your share link; <strong>Private</strong> notes stay on this device only.",
    caret: "caret-down",
  },
  {
    id: "summary-email",
    num: "09",
    title: "Share-Ready Summary, Email & Calendar",
    copyHtml:
      "Ready to share? <strong>Summary &amp; email</strong> builds an executive summary, email draft, share link, and <strong>.ics</strong> deadline calendar.",
    caret: "caret-up-right",
  },
] as const;

export const ALL_TIP_IDS: readonly TipId[] = QUICK_TIPS.map((t) => t.id);

export const QUICK_TIPS_BY_ID: Record<TipId, QuickTipDef> = Object.fromEntries(
  QUICK_TIPS.map((t) => [t.id, t]),
) as Record<TipId, QuickTipDef>;

const VALID_TIP_IDS = new Set<string>(ALL_TIP_IDS);

function defaultStorage(): TipStorage | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function saveDismissedTips(dismissed: Iterable<TipId>, storage: TipStorage | undefined = defaultStorage()): void {
  if (!storage) return;
  const list = [...new Set([...dismissed].filter((id) => VALID_TIP_IDS.has(id)))];
  try {
    storage.setItem(TIPS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/**
 * Loads dismissed tip IDs from localStorage, migrating the legacy `s.open.pctRouteTipDismissed`
 * flag the first time `bw_pp_dismissed_tips_v1` is initialized so returning users stay dismissed.
 */
export function loadDismissedTips(
  legacyState?: Pick<State, "open">,
  storage: TipStorage | undefined = defaultStorage(),
): Set<TipId> {
  const out = new Set<TipId>();
  let raw: string | null = null;
  if (storage) {
    try {
      raw = storage.getItem(TIPS_STORAGE_KEY);
    } catch {
      raw = null;
    }
  }
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && VALID_TIP_IDS.has(item)) {
            out.add(item as TipId);
          }
        }
      }
    } catch {
      // Ignore malformed JSON and treat as empty.
    }
    return out;
  }
  if (legacyState?.open?.pctRouteTipDismissed === true) {
    out.add("route-toggle");
    saveDismissedTips(out, storage);
  }
  return out;
}

export function createTipsSessionState(
  legacyState?: Pick<State, "open"> & Partial<Pick<State, "mode">>,
  storage: TipStorage | undefined = defaultStorage(),
): TipsSessionState {
  return {
    dismissed: loadDismissedTips(legacyState, storage),
    examplesJustCollapsed: false,
    mapEverOpened: false,
    officeEverExpanded: false,
    deadlinesVisited: legacyState?.mode === "deadlines",
    settingsOffTriggered: false,
    notesOpened: false,
    notesModalOpen: false,
    planEditCount: 0,
  };
}

export function ensureTipsSession(ctx: Ctx, storage: TipStorage | undefined = defaultStorage()): TipsSessionState {
  if (!ctx.tips) {
    ctx.tips = createTipsSessionState(ctx.s, storage);
  }
  return ctx.tips;
}

/** Dismisses a tip ID, persists to localStorage, and returns true if state changed. */
export function dismissTip(
  ctx: Ctx,
  id: TipId,
  storage: TipStorage | undefined = defaultStorage(),
): boolean {
  const tips = ensureTipsSession(ctx, storage);
  const changed = !tips.dismissed.has(id);
  tips.dismissed.add(id);
  if (id === "route-toggle") {
    ctx.s.open.pctRouteTipDismissed = true;
  }
  if (id === "examples-collapsed") {
    tips.examplesJustCollapsed = false;
  }
  if (changed) {
    saveDismissedTips(tips.dismissed, storage);
  }
  return changed;
}

/** Clears all dismissed tips ("Show tips again") and re-seeds currently open contextual surfaces. */
export function resetAllTips(ctx: Ctx, storage: TipStorage | undefined = defaultStorage()): void {
  const tips = ensureTipsSession(ctx, storage);
  tips.dismissed.clear();
  saveDismissedTips(tips.dismissed, storage);
  ctx.s.open.pctRouteTipDismissed = false;
  const mapKey = ctx.s.mode === "deadlines" ? "map:timeline" : "map:fees";
  const rawLens = String(ctx.s.open.feeLens ?? "offices");
  const feeLens = rawLens === "years" || rawLens === "compare" || rawLens === "notes" ? rawLens : "offices";
  tips.examplesJustCollapsed = false;
  tips.deadlinesVisited = ctx.s.mode === "deadlines";
  tips.settingsOffTriggered = ctx.s.open.settingsLayout === "off";
  tips.mapEverOpened = Boolean(ctx.s.open[mapKey]);
  tips.notesOpened = ctx.s.mode === "fees" && feeLens === "notes";
  tips.officeEverExpanded = ctx.s.mode === "fees" && feeLens === "offices" && hasExpandedOfficeWithLines(ctx);
}

/** True when at least one expanded office card in By Office has at least one displayed fee line. */
export function hasExpandedOfficeWithLines(ctx: Ctx): boolean {
  const { s, plan } = ctx;
  if (!plan) return false;
  for (const t of plan.officeTotals) {
    if (!s.open[`office:${t.office}`]) continue;
    const hasLine = plan.lines.some((l) => l.office === t.office && (l.included || s.excluded.includes(l.id)));
    if (hasLine) return true;
  }
  return false;
}

/**
 * Strict 1-at-a-time resolver.
 * Never returns more than one TipId globally. Immediate contextual surfaces take precedence
 * over the ambient Fee Planner queue (`route-toggle` -> `spend-gates` -> `summary-email`).
 */
export function resolveActiveTip(ctx: Ctx): TipId | null {
  const { s } = ctx;
  const tips = ctx.tips;
  const isDismissed = (id: TipId): boolean => {
    if (tips) return tips.dismissed.has(id);
    if (id === "route-toggle") return Boolean(s.open.pctRouteTipDismissed);
    return false;
  };

  const layout =
    s.open.settingsLayout === "full" || s.open.settingsLayout === "off"
      ? s.open.settingsLayout
      : "sidebar";
  const inGrace = Boolean(s.open.grace);
  const inFees = s.mode === "fees" && !inGrace;
  const inDeadlines = s.mode === "deadlines" && !inGrace;
  const rawLens = String(s.open.feeLens ?? "offices");
  const feeLens =
    rawLens === "years" || rawLens === "compare" || rawLens === "notes" ? rawLens : "offices";
  const hasActiveOffices = activeOffices(s).length > 0;
  const closedPct = ctx.cat?.presets?.closedDirectPCTOffices ?? CLOSED_PCT;
  const nonPct = ctx.cat?.presets?.nonPCTOffices ?? NON_PCT;
  const hasUnlockedNatOffices = nationalOffices(s).some(
    (o) => !closedPct.includes(o) && !nonPct.includes(o),
  );
  const mapKey = s.mode === "deadlines" ? "map:timeline" : "map:fees";
  const mapOpen = Boolean(s.open[mapKey]);

  // 1. Immediate contextual surfaces

  // 08: Notes modal (highest focus when dialog is open)
  if (tips?.notesModalOpen && tips.notesOpened && !isDismissed("notes-annotation")) {
    return "notes-annotation";
  }

  // 06: Draggable What-If timeline on Project Deadlines tab
  if (
    inDeadlines &&
    layout !== "full" &&
    s.dlView === "timeline" &&
    hasActiveOffices &&
    Boolean(ctx.dl) &&
    Boolean(tips?.deadlinesVisited) &&
    !isDismissed("timeline-drag")
  ) {
    return "timeline-drag";
  }

  // 08: Notes & Sharing lens on Fee Planner
  if (
    inFees &&
    layout !== "full" &&
    feeLens === "notes" &&
    Boolean(ctx.plan) &&
    hasActiveOffices &&
    s.stages.length > 0 &&
    Boolean(tips?.notesOpened) &&
    !isDismissed("notes-annotation")
  ) {
    return "notes-annotation";
  }

  // 07: Keyboard palette hint after switching Settings to Off
  if (
    !inGrace &&
    layout === "off" &&
    Boolean(tips?.settingsOffTriggered) &&
    !isDismissed("cmdk-palette")
  ) {
    return "cmdk-palette";
  }

  // 04: Direct country selection inside expanded World Map
  if (
    !inGrace &&
    layout !== "full" &&
    mapOpen &&
    Boolean(tips?.mapEverOpened) &&
    !isDismissed("map-click")
  ) {
    return "map-click";
  }

  // 02: Where starter Examples went right after Examples strip collapses
  if (
    Boolean(s.open.scenariosHidden) &&
    Boolean(tips?.examplesJustCollapsed) &&
    !isDismissed("examples-collapsed")
  ) {
    return "examples-collapsed";
  }

  // 05: Per-line actions above first expanded office fee row in By Office
  if (
    inFees &&
    layout !== "full" &&
    feeLens === "offices" &&
    Boolean(ctx.plan) &&
    hasActiveOffices &&
    s.stages.length > 0 &&
    Boolean(tips?.officeEverExpanded) &&
    hasExpandedOfficeWithLines(ctx) &&
    !isDismissed("line-actions")
  ) {
    return "line-actions";
  }

  // 2. Ambient Fee Planner queue (route-toggle -> spend-gates -> summary-email)

  // 01: Hybrid Routes (PCT active, sidebar visible, and at least one toggleable national office)
  if (inFees && pctActive(s) && layout !== "off" && hasUnlockedNatOffices && !isDismissed("route-toggle")) {
    return "route-toggle";
  }

  // 03: Click-to-Filter Spend Gates (Budget by Timing strip)
  if (
    inFees &&
    layout !== "full" &&
    Boolean(ctx.plan) &&
    hasActiveOffices &&
    s.stages.length > 0 &&
    s.open.gateMode !== "stage" &&
    !isDismissed("spend-gates")
  ) {
    return "spend-gates";
  }

  // 09: Summary & email after 2+ plan edits once earlier Fee Planner tips are clear
  if (
    inFees &&
    layout !== "full" &&
    Boolean(ctx.plan) &&
    hasActiveOffices &&
    s.stages.length > 0 &&
    (tips?.planEditCount ?? 0) >= 2 &&
    !isDismissed("summary-email")
  ) {
    return "summary-email";
  }

  return null;
}

/** Renders an Option A Inverted Deep-Ink Quick Tip card with directional caret and Got it action. */
export function renderQuickTipCard(id: TipId, extraClass = ""): string {
  const tip = QUICK_TIPS_BY_ID[id];
  const cls = ["pf-qt", tip.caret, extraClass].filter(Boolean).join(" ");
  return `<div class="${cls}" role="status" data-tip-id="${tip.id}" data-testid="quick-tip-${tip.id}">
    <div class="pf-qt-body">
      <div class="pf-qt-eye"><span aria-hidden="true">&#10022;</span> Quick tip &middot; ${tip.num}/09</div>
      <p class="pf-qt-text">${tip.copyHtml}</p>
    </div>
    <button type="button" class="pf-qt-gotit nowrap" data-act="tip-dismiss" data-v="${tip.id}">Got it</button>
  </div>`;
}

/** Renders the Quick Tip card only when `id` is the single currently active tip globally. */
export function renderQuickTipIfActive(ctx: Ctx, id: TipId, extraClass = ""): string {
  return resolveActiveTip(ctx) === id ? renderQuickTipCard(id, extraClass) : "";
}
