import {
  parseProsecutionEventIntent,
  type ContextualSuggestion,
  type ParsedEventIntent,
  type ParsedIntent,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { EXAMPLE_PLANS } from "./examples.ts";
import { esc } from "./html.ts";
import {
  buildLiveContextualSuggestions,
  parsePaletteIntent,
  type IntentPreviewDelta,
} from "./intentBar.ts";
import { activeOffices, pctActive, type State } from "./state.ts";

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  detail?: string;
  badge?: string;
  deltaBadge?: IntentPreviewDelta;
  active?: boolean;
  keywords?: string;
  run: () => void;
}

export interface CommandPaletteActions {
  toggleOffice: (code: string) => void;
  toggleRoute: () => void;
  loadScenario: (id: string) => void;
  switchTab: (mode: State["mode"]) => void;
  switchFeeLens: (lens: "offices" | "years" | "compare" | "notes") => void;
  toggleMap: () => void;
  setSettingsLayout: (layout: "sidebar" | "full" | "off") => void;
  toggleAttorney: () => void;
  toggleTranslation: () => void;
  openNpeCompare: () => void;
  openSummary: () => void;
  openNotes: () => void;
  resetTips?: () => void;
  requestReset: () => void;
  runSuggestion?: (actionKey: ContextualSuggestion["actionKey"]) => void;
  runIntent?: (intent: ParsedIntent) => void;
  previewIntent?: (intent: ParsedIntent) => IntentPreviewDelta | undefined;
  logEvent?: (intent: ParsedEventIntent) => void;
}

export interface ShortcutCheckInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  hasOtherModalOpen: boolean;
}

export function isCommandPaletteShortcut(ev: Pick<ShortcutCheckInput, "key" | "metaKey" | "ctrlKey" | "altKey">): boolean {
  if (ev.altKey) return false;
  if (ev.metaKey === ev.ctrlKey) return false;
  return ev.key.toLowerCase() === "k";
}

/** Allows Cmd+K / Ctrl+K from anywhere (including inputs) unless another modal dialog is open. */
export function shouldHandleCommandPaletteShortcut(input: ShortcutCheckInput): boolean {
  if (!isCommandPaletteShortcut(input)) return false;
  return !input.hasOtherModalOpen;
}

function fuzzySubsequenceScore(needle: string, haystack: string): number {
  let ni = 0;
  let streak = 0;
  let bonus = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      streak++;
      if (hi === 0 || /[\s:(\-/]/.test(haystack[hi - 1]!)) bonus += 12;
      if (streak > 1) bonus += 8;
      ni++;
    } else {
      streak = 0;
    }
  }
  return ni === needle.length ? Math.max(1, 80 + bonus - Math.min(60, haystack.length - needle.length)) : 0;
}

export function scoreCommandMatch(query: string, item: CommandItem): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const label = item.label.toLowerCase();
  const detail = (item.detail ?? "").toLowerCase();
  const keywords = (item.keywords ?? "").toLowerCase();
  const hay = `${label} ${detail} ${keywords} ${item.group.toLowerCase()}`;

  if (label === q) return 1200;
  if (label.startsWith(q)) return 1000;
  if (label.includes(` ${q}`) || label.includes(`(${q}`)) return 850;
  if (label.includes(q)) return 700;

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 0 && tokens.every((t) => hay.includes(t))) {
    const labelHits = tokens.filter((t) => label.includes(t)).length;
    return 500 + labelHits * 40;
  }

  const compact = q.replace(/\s+/g, "");
  const labelFuzzy = fuzzySubsequenceScore(compact, label);
  if (labelFuzzy > 0) return 300 + labelFuzzy;
  const hayFuzzy = fuzzySubsequenceScore(compact, hay);
  if (hayFuzzy > 0) return 120 + hayFuzzy;
  return 0;
}

export function filterCommands(items: CommandItem[], query: string): CommandItem[] {
  if (!query.trim()) return items;
  return items
    .map((item, idx) => ({ item, idx, score: scoreCommandMatch(query, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((entry) => entry.item);
}

export function buildCommandItems(ctx: Ctx, actions: CommandPaletteActions): CommandItem[] {
  const { s, cat } = ctx;
  const pct = pctActive(s);
  const mapKey = s.mode === "deadlines" ? "map:timeline" : "map:fees";
  const mapOpen = Boolean(s.open[mapKey]);
  const layout = s.open.settingsLayout === "full" || s.open.settingsLayout === "off" ? s.open.settingsLayout : "sidebar";
  const lens = s.open.feeLens === "years" || s.open.feeLens === "compare" || s.open.feeLens === "notes" ? s.open.feeLens : "offices";

  const suggestedItems: CommandItem[] = actions.runSuggestion
    ? buildLiveContextualSuggestions(ctx).map((sug) => ({
        id: sug.id,
        group: "Suggested for this plan",
        label: sug.label,
        detail: sug.detail,
        badge: sug.badge,
        deltaBadge:
          sug.intent === "cliff" || sug.intent === "surcharge" || sug.intent === "savings"
            ? { text: sug.badge, tone: sug.intent }
            : undefined,
        keywords: `suggested next recommended ${sug.label} ${sug.detail} ${sug.badge}`,
        run: () => actions.runSuggestion?.(sug.actionKey),
      }))
    : [];

  const items: CommandItem[] = [
    ...suggestedItems,
    {
      id: "route-toggle",
      group: "Actions",
      label: pct ? "Switch filing route to Direct" : "Switch filing route to PCT",
      detail: pct ? "Currently PCT National Phase" : "Currently Direct Filing",
      badge: pct ? "PCT" : "Direct",
      keywords: "toggle pct direct filing route international national phase",
      run: () => actions.toggleRoute(),
    },
    {
      id: "npe-compare",
      group: "Actions",
      label: "Open NPE Compare",
      detail: "Compare Direct vs. PCT, filing tiers, and EP grant paths",
      keywords: "npe quick compare route tiers comparison ep national phase",
      run: () => actions.openNpeCompare(),
    },
    {
      id: "summary-open",
      group: "Actions",
      label: "Open Summary & email",
      detail: "Copy executive summary, stakeholder email draft, or calendar export",
      keywords: "summary email draft blurb export ics calendar copy share",
      run: () => actions.openSummary(),
    },
    {
      id: "notes-open",
      group: "Actions",
      label: "Open Notes",
      detail: "View, add, or export plan notes and review comments",
      keywords: "notes annotations comments review",
      run: () => actions.openNotes(),
    },
    {
      id: "reset-tips",
      group: "Actions",
      label: "Show tips again",
      detail: "Reset all 9 contextual quick tips without changing your plan",
      badge: "Tips",
      keywords: "show tips again quick tips onboarding guide help replay reset hints",
      run: () => actions.resetTips?.(),
    },
    {
      id: "reset-plan",
      group: "Actions",
      label: "Reset plan",
      detail: "Restore default settings (note-safe when saved work exists)",
      keywords: "reset clear defaults start fresh",
      run: () => actions.requestReset(),
    },
    {
      id: "tab-fees",
      group: "Views",
      label: "Switch to Fee Planner",
      detail: "Costs, spend gates, and office breakdown",
      badge: s.mode === "fees" ? "Active" : "Tab",
      active: s.mode === "fees",
      keywords: "tab fee planner costs budget",
      run: () => actions.switchTab("fees"),
    },
    {
      id: "tab-deadlines",
      group: "Views",
      label: "Switch to Project Deadlines",
      detail: "Interactive timeline, milestones, and grace periods",
      badge: s.mode === "deadlines" ? "Active" : "Tab",
      active: s.mode === "deadlines",
      keywords: "tab project deadlines timeline milestones grace",
      run: () => actions.switchTab("deadlines"),
    },
    {
      id: "lens-offices",
      group: "Views",
      label: "Fee lens: By Office",
      detail: "Itemized official, attorney, and translation fees per office",
      badge: s.mode === "fees" && lens === "offices" ? "Active" : "Lens",
      active: s.mode === "fees" && lens === "offices",
      keywords: "fee lens by office breakdown itemized",
      run: () => actions.switchFeeLens("offices"),
    },
    {
      id: "lens-years",
      group: "Views",
      label: "Fee lens: By Year",
      detail: "Annual budget forecast across filing and renewal years",
      badge: s.mode === "fees" && lens === "years" ? "Active" : "Lens",
      active: s.mode === "fees" && lens === "years",
      keywords: "fee lens by year annual forecast timeline cashflow",
      run: () => actions.switchFeeLens("years"),
    },
    {
      id: "lens-compare",
      group: "Views",
      label: "Fee lens: Full Comparison",
      detail: "Compare route options, tiers, and saved bundles side by side",
      badge: s.mode === "fees" && lens === "compare" ? "Active" : "Lens",
      active: s.mode === "fees" && lens === "compare",
      keywords: "fee lens full comparison scenarios bundles",
      run: () => actions.switchFeeLens("compare"),
    },
    {
      id: "lens-notes",
      group: "Views",
      label: "Fee lens: Notes & Sharing",
      detail: "View plan notes, copy share link, or export a review packet",
      badge: s.mode === "fees" && lens === "notes" ? "Active" : "Lens",
      active: s.mode === "fees" && lens === "notes",
      keywords: "fee lens notes sharing link packet",
      run: () => actions.switchFeeLens("notes"),
    },
    {
      id: "toggle-map",
      group: "Views",
      label: mapOpen ? "Hide World Map" : "Show World Map",
      detail: s.mode === "deadlines" ? "Toggle World Map on Project Deadlines" : "Toggle World Map on Fee Planner",
      badge: mapOpen ? "Visible" : "Hidden",
      active: mapOpen,
      keywords: "toggle world map coverage globe geography",
      run: () => actions.toggleMap(),
    },
    ...EXAMPLE_PLANS.map((ex) => ({
      id: `scenario:${ex.id}`,
      group: "Scenarios",
      label: `Load scenario: ${ex.shortLabel}`,
      detail: ex.description,
      badge: s.open.activeExample === ex.id ? "Active" : "Starter",
      active: s.open.activeExample === ex.id,
      keywords: `scenario starter example load ${ex.id} ${ex.label}`,
      run: () => actions.loadScenario(ex.id),
    })),
    {
      id: "settings-sidebar",
      group: "Settings",
      label: "Settings mode: Sidebar",
      detail: "Show settings in the left side column",
      badge: layout === "sidebar" ? "Active" : "Layout",
      active: layout === "sidebar",
      keywords: "settings mode layout sidebar column",
      run: () => actions.setSettingsLayout("sidebar"),
    },
    {
      id: "settings-full",
      group: "Settings",
      label: "Settings mode: Full",
      detail: "Expand settings across the full workspace",
      badge: layout === "full" ? "Active" : "Layout",
      active: layout === "full",
      keywords: "settings mode layout full screen expanded",
      run: () => actions.setSettingsLayout("full"),
    },
    {
      id: "settings-off",
      group: "Settings",
      label: "Settings mode: Off",
      detail: "Hide settings for full-width results",
      badge: layout === "off" ? "Active" : "Layout",
      active: layout === "off",
      keywords: "settings mode layout off hide results focus",
      run: () => actions.setSettingsLayout("off"),
    },
    {
      id: "toggle-attorney",
      group: "Settings",
      label: s.attorney ? "Hide Attorney estimates" : "Show Attorney estimates",
      detail: "Toggle estimated attorney fee lines across selected offices",
      badge: s.attorney ? "On" : "Off",
      active: s.attorney,
      keywords: "toggle attorney counsel legal fees estimates",
      run: () => actions.toggleAttorney(),
    },
    {
      id: "toggle-translation",
      group: "Settings",
      label: s.translation ? "Hide Translation estimates" : "Show Translation estimates",
      detail: "Toggle estimated translation fee lines for non-English offices",
      badge: s.translation ? "On" : "Off",
      active: s.translation,
      keywords: "toggle translation language fees estimates",
      run: () => actions.toggleTranslation(),
    },
  ];

  const offices = cat.feeOffices.filter((o) => !o.startsWith("WO.") && o !== "EP-UP").sort();
  for (const code of offices) {
    const on = s.offices.includes(code);
    const src = cat.sources[code];
    const name = src?.name ?? code;
    const region = src?.region ?? "";
    const cur = src?.currency ?? "";
    items.push({
      id: `office:${code}`,
      group: "Offices",
      label: `${on ? "Remove" : "Add"} ${code} (${name})`,
      detail: [region, cur].filter(Boolean).join(" · "),
      badge: on ? "Selected" : "Add",
      active: on,
      keywords: `${on ? "remove" : "add"} office jurisdiction country ${code} ${name} ${region} ${cur}`,
      run: () => actions.toggleOffice(code),
    });
  }

  return items;
}

export interface CommandPaletteController {
  open: (opener?: HTMLElement | null) => void;
  close: (restoreFocus?: boolean) => void;
  isOpen: () => boolean;
}

export function createCommandPalette(opts: {
  getCtx: () => Ctx;
  actions: CommandPaletteActions;
  onBeforeOpen?: () => void;
}): CommandPaletteController {
  const dlg = document.createElement("dialog");
  dlg.id = "pf-cmdk-dialog";
  dlg.className = "pf-cmdk-dialog";
  dlg.setAttribute("aria-label", "Command palette");
  dlg.innerHTML = `<div class="pf-cmdk-head">
      <svg class="pf-cmdk-icon" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="6"></circle><path d="m14 14 4 4"></path></svg>
      <input id="pf-cmdk-input" class="pf-cmdk-input" type="search" role="combobox" aria-expanded="true" aria-controls="pf-cmdk-list" aria-autocomplete="list" placeholder="Type a command or intent (e.g. add DE JP, shift filing +6m, EUR)…" autocomplete="off" spellcheck="false"/>
      <button type="button" class="pf-cmdk-close" id="pf-cmdk-close" aria-label="Close command palette" title="Close (Esc)">Esc</button>
    </div>
    <div id="pf-cmdk-list" class="pf-cmdk-list" role="listbox" aria-label="Commands"></div>
    <div class="pf-cmdk-foot">
      <span><kbd>↑↓</kbd> Navigate · <kbd>↵</kbd> Run · <kbd>Esc</kbd> Close</span>
      <span id="pf-cmdk-count" aria-live="polite"></span>
    </div>`;
  document.body.appendChild(dlg);

  const input = dlg.querySelector<HTMLInputElement>("#pf-cmdk-input")!;
  const closeBtn = dlg.querySelector<HTMLButtonElement>("#pf-cmdk-close")!;
  const listEl = dlg.querySelector<HTMLElement>("#pf-cmdk-list")!;
  const countEl = dlg.querySelector<HTMLElement>("#pf-cmdk-count")!;

  let allItems: CommandItem[] = [];
  let filtered: CommandItem[] = [];
  let activeIdx = 0;
  let openerEl: HTMLElement | null = null;

  const hasOtherModalOpen = () =>
    Array.from(document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])')).some(
      (el) => el !== dlg && !dlg.contains(el) && (el.tagName !== "DIALOG" || (el as HTMLDialogElement).open),
    );

  const updateActive = (next: number, scroll = true) => {
    if (!filtered.length) {
      activeIdx = 0;
      input.removeAttribute("aria-activedescendant");
      return;
    }
    activeIdx = (next + filtered.length) % filtered.length;
    const buttons = listEl.querySelectorAll<HTMLButtonElement>(".pf-cmdk-item");
    buttons.forEach((btn, i) => {
      const on = i === activeIdx;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
      if (on && scroll) btn.scrollIntoView({ block: "nearest" });
    });
    input.setAttribute("aria-activedescendant", `pf-cmdk-opt-${activeIdx}`);
  };

  const renderList = () => {
    const q = input.value.trim();
    const baseFiltered = filterCommands(allItems, q);
    const liveCtx = opts.getCtx();
    const parsedEvent =
      q && opts.actions.logEvent
        ? parseProsecutionEventIntent(q, liveCtx.cat.eventTypes ?? [], activeOffices(liveCtx.s), liveCtx.asOf)
        : undefined;
    const parsedIntent = q && opts.actions.runIntent && !parsedEvent ? parsePaletteIntent(liveCtx, q) : null;
    if (parsedEvent && opts.actions.logEvent) {
      const eventItem: CommandItem = {
        id: `event-intent:${parsedEvent.eventKey}`,
        group: "Prosecution Event",
        label: `Log ${parsedEvent.shortLabel} · ${parsedEvent.date}`,
        detail: `${parsedEvent.eventLabel} · ${parsedEvent.help}`,
        badge: "Log event",
        run: () => opts.actions.logEvent?.(parsedEvent),
      };
      filtered = [eventItem, ...baseFiltered];
    } else if (parsedIntent && opts.actions.runIntent) {
      const delta = opts.actions.previewIntent?.(parsedIntent);
      const intentItem: CommandItem = {
        id: `intent:${parsedIntent.kind}`,
        group: "Intent",
        label: parsedIntent.label,
        detail: parsedIntent.detail,
        badge: "Run intent",
        deltaBadge: delta,
        run: () => opts.actions.runIntent?.(parsedIntent),
      };
      filtered = [intentItem, ...baseFiltered];
    } else {
      filtered = baseFiltered;
    }
    activeIdx = 0;
    countEl.textContent = filtered.length === 1 ? "1 command" : `${filtered.length} commands`;
    if (!filtered.length) {
      listEl.innerHTML = `<p class="pf-cmdk-empty">No commands match "${esc(q)}".</p>`;
      input.removeAttribute("aria-activedescendant");
      return;
    }
    let lastGroup = "";
    const showGroups = !q;
    listEl.innerHTML = filtered
      .map((item, i) => {
        const hdr = showGroups && item.group !== lastGroup ? `<div class="pf-cmdk-group">${esc(item.group)}</div>` : "";
        lastGroup = item.group;
        const badgeText = item.badge ?? (q ? item.group : "");
        const deltaHtml = item.deltaBadge
          ? `<span class="pf-cmdk-delta ${esc(item.deltaBadge.tone)}">${esc(item.deltaBadge.text)}</span>`
          : "";
        return `${hdr}<button type="button" id="pf-cmdk-opt-${i}" role="option" aria-selected="${i === 0}" tabindex="-1" class="pf-cmdk-item${i === 0 ? " is-active" : ""}" data-cmdk-idx="${i}">
          <span class="pf-cmdk-main">
            <span class="pf-cmdk-label">${esc(item.label)}</span>
            ${item.detail ? `<span class="pf-cmdk-detail">${esc(item.detail)}</span>` : ""}
          </span>
          <span class="pf-row">${deltaHtml}${badgeText && !item.deltaBadge ? `<span class="pf-cmdk-badge${item.active ? " on" : ""}">${esc(badgeText)}</span>` : ""}</span>
        </button>`;
      })
      .join("");
    input.setAttribute("aria-activedescendant", "pf-cmdk-opt-0");
  };

  const close = (restoreFocus = true) => {
    if (!dlg.open) return;
    dlg.close();
    const target = openerEl;
    openerEl = null;
    if (restoreFocus && target?.isConnected) {
      target.focus({ preventScroll: true });
    }
  };

  const executeActive = () => {
    const item = filtered[activeIdx];
    if (!item) return;
    close(true);
    item.run();
  };

  const open = (opener?: HTMLElement | null) => {
    const ctx = opts.getCtx();
    if (!ctx.cat || hasOtherModalOpen()) return;
    if (dlg.open) {
      close(true);
      return;
    }
    openerEl = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    opts.onBeforeOpen?.();
    allItems = buildCommandItems(ctx, opts.actions);
    input.value = "";
    renderList();
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
    input.focus({ preventScroll: true });
  };

  input.addEventListener("input", () => renderList());
  closeBtn.addEventListener("click", () => close(true));
  listEl.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-cmdk-idx]");
    if (!btn) return;
    const idx = Number(btn.dataset.cmdkIdx);
    if (Number.isInteger(idx) && idx >= 0 && idx < filtered.length) {
      activeIdx = idx;
      executeActive();
    }
  });
  listEl.addEventListener("mousemove", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-cmdk-idx]");
    if (!btn) return;
    const idx = Number(btn.dataset.cmdkIdx);
    if (Number.isInteger(idx) && idx !== activeIdx) updateActive(idx, false);
  });

  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg) close(true);
  });
  dlg.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close(true);
  });
  dlg.addEventListener("keydown", (ev) => {
    if (!dlg.open) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close(true);
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      const nextEl = document.activeElement === input ? closeBtn : input;
      nextEl.focus();
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      updateActive(activeIdx + 1, true);
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      updateActive(activeIdx - 1, true);
      return;
    }
    if (ev.key === "Enter" && document.activeElement === input) {
      ev.preventDefault();
      executeActive();
    }
  });

  window.addEventListener(
    "keydown",
    (ev) => {
      if (!isCommandPaletteShortcut(ev)) return;
      const otherModalOpen = hasOtherModalOpen();
      if (!shouldHandleCommandPaletteShortcut({
        key: ev.key,
        metaKey: ev.metaKey,
        ctrlKey: ev.ctrlKey,
        altKey: ev.altKey,
        hasOtherModalOpen: otherModalOpen,
      })) {
        const bwSearchOpen = (document.getElementById("bw-search-dialog") as HTMLDialogElement | null)?.open === true;
        if (!bwSearchOpen) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
        return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (dlg.open) close(true);
      else open();
    },
    true,
  );

  return {
    open,
    close,
    isOpen: () => dlg.open,
  };
}
