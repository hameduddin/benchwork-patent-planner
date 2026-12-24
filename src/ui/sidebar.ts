// Settings sidebar, mirroring the desktop app's FeesSettingsSidebarView.

import {
  epDisabledReason,
  epGrantPathModeTitles,
  epGuidanceIsAllowed,
  unitaryPatentStates,
  wipoPCTTimeLimitsURL,
} from "../engine/index.ts";
import { officeName, type Ctx } from "./ctx.ts";
import { isDate, prettyDate } from "./dates.ts";
import { card, checkbox, esc, escUi, link, seg } from "./html.ts";
import { eligibleEventsForCtx, renderSidebarActiveEvents } from "./eventsPopover.ts";
import { formatMinor } from "./money.ts";
import { renderQuickTipIfActive } from "./tips.ts";
import {
  ATTORNEY_CURRENCIES,
  CLOSED_PCT,
  NON_PCT,
  PRESETS,
  RECEIVING_OFFICES,
  STAGES,
  TARGET_CURRENCIES,
  activeOffices,
  directFilingDate,
  epPathGuidanceFor,
  grantDate,
  hasPostGrant,
  hasPreGrant,
  nationalOffices,
  offersSearchRequest,
  pctActive,
  pctFilingDate,
  priorityDate,
  routeFor,
  wordsValid,
  type EPMode,
} from "./state.ts";

const EP_MODES: readonly EPMode[] = ["undecided", "up", "up_plus_validation", "classic"];

/** Open state of the date help notes; set from the page state before the sidebar renders. */
let helpState: Record<string, unknown> = {};

/** Cached official examination fee line IDs & formatted totals per office for Deadlines-tab parity. */
let examFeeHints: Record<string, { lineIds: string[]; amountLabel?: string; profAmountLabel?: string }> = {};

export function setSidebarExamFeeHints(
  hints: Record<string, { lineIds: string[]; amountLabel?: string; profAmountLabel?: string }>,
): void {
  examFeeHints = hints;
}

/** Renders a collapsible `<details>` card in Sidebar mode, or a non-collapsible `<section>` card in Fullscreen Settings mode. */
function settingsCard(id: string, title: string, badge: string, open: unknown, isFull: boolean, body: string): string {
  if (isFull) {
    return `<section class="pf-card pf-card-static" data-section="${esc(id)}">
      <div class="pf-card-static-head"><span>${esc(title)}</span><span class="pf-badge">${esc(badge)}</span></div>
      <div class="pf-card-body">${body}</div>
    </section>`;
  }
  return card(id, title, badge, open, body);
}

function dateRow(opts: {
  key: string;
  title: string;
  help: string;
  on: boolean;
  value: string;
  locked?: string;
  extra?: string;
  checkDemo?: string;
  inputDemo?: string;
}): string {
  const { key, title, help, on, value, locked, extra = "", checkDemo = "", inputDemo = "" } = opts;
  const helpOpen = !!helpState[`help:${key}`];
  if (locked) {
    return `<div class="pf-daterow locked"><div class="pf-daterow-top"><label class="pf-check"><input type="checkbox" checked disabled aria-label="${esc(title)} (${esc(locked)})"/> <span>${esc(title)}</span></label></div><div class="pf-muted">${esc(locked)}</div></div>`;
  }
  return `<div class="pf-daterow">
    <div class="pf-daterow-top">
      ${checkbox(`date-on`, on, esc(title), `data-k="${esc(key)}"${checkDemo ? ` data-demo="${esc(checkDemo)}"` : ""}`)}
      <button type="button" class="pf-help" data-act="toggle-open" data-v="help:${esc(key)}" aria-expanded="${helpOpen}" aria-label="About ${esc(title)}">?</button>
    </div>
    ${helpOpen ? `<p class="pf-muted pf-small">${esc(help)}</p>` : ""}
    ${on ? `<input type="date" class="pf-input" min="1900-01-01" max="2199-12-31" data-act="date-val" data-k="${esc(key)}"${inputDemo ? ` data-demo="${esc(inputDemo)}"` : ""} value="${esc(value)}" aria-label="${esc(title)}"/>` : `<div class="pf-muted">Not set (check to include)</div>`}
    ${extra}
  </div>`;
}

function epPostGrantPanel(ctx: Ctx): string {
  const { s, cat } = ctx;
  const active = activeOffices(s);
  const epActive =
    (active.includes("EP") || active.includes("EP-UP")) &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  if (!epActive) return "";
  const g = ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf);
  const liveUP = unitaryPatentStates(cat.epMembership, grantDate(s));
  const top = ["DE", "FR", "GB", "CH", "IT", "NL", "ES"];
  const all = s.open.epAll ? cat.epcStates : top.filter((c) => cat.epcStates.includes(c));
  const epHelpOpen = !!helpState["help:epPath"];
  const showOmission = s.epMode === "up" && g.upOnlyOmissionNote !== undefined;
  const isEarlyGrant = g.noUnitaryPatentNote !== undefined;
  const preservedNote =
    isEarlyGrant && (s.epMode === "up" || s.epMode === "up_plus_validation")
      ? ` Your ${epGrantPathModeTitles[s.epMode]} choice is preserved if you move the grant date to 2023-06-01 or later.`
      : "";
  const noteText = isEarlyGrant
    ? `${g.noUnitaryPatentNote}${preservedNote}`
    : showOmission
      ? g.upOnlyOmissionNote!
      : s.epMode === "undecided" && g.undecidedPlansUnitaryPatent
        ? "Listing EP-UP chooses the Unitary Patent directly (for grants on or after 2023-06-01; grants before 2023-06-01 rule it out). Choose UP + Validation to add non-UP states."
        : g.guidanceNote;
  const isWarnNote = isEarlyGrant || showOmission || (g.upStates.length === 0 && g.nonUPStates.length > 0);
  const canOfferRecommended =
    !isEarlyGrant &&
    g.recommendedMode !== "undecided" &&
    g.recommendedMode !== s.epMode &&
    epGuidanceIsAllowed(g, g.recommendedMode);
  return `<div class="pf-subpanel pf-ep-contextual" data-testid="ep-contextual-panel">
    <div class="pf-daterow-top">
      <div class="pf-row"><div class="pf-step">EPO Post-Grant Path</div><span class="pf-tag">EP</span></div>
      <div class="pf-row">
        ${s.mode === "fees" ? `<button type="button" class="pf-linkbtn pf-small nowrap" data-act="npe-open" data-v="ep">Compare &rarr;</button>` : ""}
        <button type="button" class="pf-help" data-act="toggle-open" data-v="help:epPath" aria-expanded="${epHelpOpen}" aria-label="About EPO Post-Grant Path">?</button>
      </div>
    </div>
    ${epHelpOpen ? `<div class="pf-muted pf-small">
      <div><strong>Unitary Patent:</strong> one central EUR renewal covering participating EU states, including RO from 2024-09-01.</div>
      <div><strong>UP + Validation:</strong> Unitary Patent for participating EU states plus classic validation for non-UP EPC states.</div>
      <div><strong>Classic Validation:</strong> separate national validations and renewals in all chosen EPC states.</div>
      <div><strong>Undecided:</strong> keeps pre-grant EP only when EP is listed alone; listing <code>EP-UP</code> chooses the Unitary Patent directly. Grants before 2023-06-01 rule out the Unitary Patent and plan classic validation instead.</div>
    </div>` : ""}
    <div class="pf-grid2">${EP_MODES.map((m) => {
      const allowed = epGuidanceIsAllowed(g, m);
      const disabledTip = epDisabledReason(m, g);
      const title = disabledTip ?? (allowed && g.recommendedMode === m && m !== "undecided" ? `${epGrantPathModeTitles[m]} (Covers all selected states)` : epGrantPathModeTitles[m]);
      const demoAttr = m === "up" ? ' data-demo="epo-path-up"' : "";
      return `<button type="button" class="pf-btn ${s.epMode === m ? "on" : ""}" aria-pressed="${s.epMode === m}" data-act="ep-mode" data-v="${esc(m)}"${demoAttr} title="${escUi(title)}" ${allowed ? "" : "disabled"}>${esc(epGrantPathModeTitles[m])}${allowed && g.recommendedMode === m && m !== "undecided" ? ' <span class="pf-dot" title="Covers all selected states (broadest coverage; may not be lowest cost)"></span>' : ""}</button>`;
    }).join("")}</div>
    <p class="${isWarnNote ? "pf-warn" : "pf-small"}">${escUi(noteText)}${canOfferRecommended ? ` <button type="button" class="pf-linkbtn" data-act="ep-mode" data-v="${esc(g.recommendedMode)}">Use: ${esc(epGrantPathModeTitles[g.recommendedMode])}</button>` : ""}</p>
    <p class="pf-muted pf-small">The highlighted option covers all selected European states, not necessarily the lowest cost.</p>
    <details class="pf-nested" data-section="epStates"${s.open.epStates ? " open" : ""}><summary>Target European states (${s.epStates.length}): ${esc(s.epStates.join(", "))}</summary>
      <div class="pf-grid3">${all
        .map((c) => {
          const isNat = active.includes(c);
          return checkbox(
            "ep-state",
            s.epStates.includes(c),
            `${esc(c)} <span class="pf-tag">${liveUP.has(c) ? "UP" : "Non-UP"}</span>`,
            `data-v="${esc(c)}"${isNat ? ` title="${esc(c)} is currently filed nationally; check to switch to Via EP"` : ""}`,
          );
        })
        .join("")}</div>
      ${s.open.epAll ? "" : `<button type="button" class="pf-linkbtn" data-act="ep-all">Show all ${cat.epcStates.length} EPC states…</button>`}
    </details></div>`;
}

function jurisdictions(ctx: Ctx, forceOpen = false): string {
  const { s, cat } = ctx;
  const pct = pctActive(s);
  const nat = nationalOffices(s);
  const active = nat.filter((o) => !s.muted.includes(o)).length;

  const presets = cat.presets?.officePresets ?? PRESETS;
  const ros = cat.presets?.receivingOffices ?? RECEIVING_OFFICES;
  const closedPct = cat.presets?.closedDirectPCTOffices ?? CLOSED_PCT;
  const nonPct = cat.presets?.nonPCTOffices ?? NON_PCT;
  const timeLimitsURL = wipoPCTTimeLimitsURL(cat.presets);

  // Unified Searchable Jurisdiction Combobox (replaces 3 stacked preset/add/clear rows!)
  const presetBtns = presets
    .map((p) => {
      const demoAttr = p.name.toLowerCase() === "europe" ? ' data-demo="preset-europe"' : "";
      return `<button type="button" class="pf-combo-preset" data-act="preset" data-v="${esc(p.name)}"${demoAttr} title="${esc(p.offices.join(", "))}">${esc(p.name)}</button>`;
    })
    .join("");
  const officeOpts = cat.regions
    .map((region) => {
      const items = cat.feeOffices
        .filter((o) => !o.startsWith("WO.") && o !== "EP-UP" && cat.sources[o]?.region === region)
        .sort();
      if (!items.length) return "";
      return `<div class="pf-combo-group" data-combo-group="${esc(region)}"><div class="pf-combo-group-lbl">${esc(region)}</div>${items
        .map((o) => {
          const on = s.offices.includes(o);
          const name = cat.sources[o]?.name ?? o;
          const cur = cat.sources[o]?.currency ?? "";
          const searchStr = `${o} ${name} ${cur} ${region}`.toLowerCase();
          return `<button type="button" role="option" aria-selected="${on}" class="pf-combo-item${on ? " on" : ""}" data-act="combo-office" data-v="${esc(o)}" data-search="${esc(searchStr)}"><span><span class="pf-combo-ck" aria-hidden="true">${on ? "✓" : ""}</span><strong>${esc(o)}</strong> <span class="pf-muted">${esc(name)}</span></span><span class="pf-muted pf-small">${esc(cur)}</span></button>`;
        })
        .join("")}</div>`;
    })
    .join("");

  let out = `<div class="pf-row pf-between pf-small pf-jur-meta-row">
    <span class="pf-muted">${active}/${nat.length} active</span>
    ${nat.length ? `<button type="button" class="pf-linkbtn" data-act="clear-offices">Clear</button>` : ""}
  </div>
  <div class="pf-jur-combo" id="pf-jur-combo-wrap">
    <input type="search" id="pf-jur-combo" class="pf-input pf-jur-combo-input" role="combobox" aria-autocomplete="list" placeholder="+ Add office or preset…" autocomplete="off" aria-label="Add patent office or preset" aria-expanded="false" aria-controls="pf-jur-combo-menu"/>
    <span class="pf-combo-kbd" aria-hidden="true">/</span>
    <div id="pf-jur-combo-menu" class="pf-jur-combo-menu" hidden>
      <div class="pf-combo-presets-wrap" data-combo-presets>
        <div class="pf-combo-group-lbl">Replace with preset</div>
        <div class="pf-combo-presets">${presetBtns}</div>
      </div>
      <div class="pf-combo-list" role="listbox" aria-label="Patent offices">${officeOpts}</div>
      <p class="pf-combo-empty pf-muted pf-small" data-combo-empty hidden>No matching offices found.</p>
    </div>
  </div>`;

  if (!nat.length) {
    out += `<p class="pf-muted pf-small">No offices selected. Type above to add an office or preset.</p>`;
  } else {
    out += renderQuickTipIfActive(ctx, "route-toggle", "pf-qt-sidebar pf-route-tip");
    out += `<div class="pf-chips">${nat
      .map((o) => {
        const muted = s.muted.includes(o);
        const route = routeFor(s, o);
        const locked = nonPct.includes(o) || closedPct.includes(o);
        const isPctRoute = route === "pctNationalPhase";
        const lockedTitle = nonPct.includes(o)
          ? `${o} is not a PCT state: direct filing only`
          : `${o} has no direct PCT national phase: enter via EP`;
        const unlockedTitle = `${o} via ${isPctRoute ? "PCT" : "Direct"}. Click to switch to ${isPctRoute ? "Direct" : "PCT"}.`;
        const routeTitle = locked ? lockedTitle : unlockedTitle;
        const routeDemo = o === "US" ? ' data-demo="route-badge-US"' : "";
        const routePill = pct
          ? `<button type="button" class="pf-route ${isPctRoute ? "pct" : "direct"}" data-act="toggle-route" data-v="${esc(o)}"${routeDemo} aria-label="${esc(routeTitle)}" title="${esc(routeTitle)}"${locked ? " disabled" : ""}>${isPctRoute ? "PCT" : "Direct"}${locked ? "" : ' <span class="pf-route-swap" aria-hidden="true">⇄</span>'}</button>`
          : "";
        return `<span class="pf-chip ${muted ? "muted" : ""}" title="${esc(officeName(cat, o))}">
          <button type="button" class="pf-chip-check" data-act="toggle-mute" data-v="${esc(o)}" aria-pressed="${!muted}" aria-label="Include ${esc(o)} in totals">${muted ? "○" : "●"}</button>
          <span class="pf-chip-code">${esc(o)}</span>${routePill}
          <button type="button" class="pf-chip-x" data-act="remove-office" data-v="${esc(o)}" aria-label="Remove ${esc(o)}">×</button>
        </span>`;
      })
      .join("")}</div>`;
  }

  // Filing Route & PCT controls: inline in Settings: Full, compact click-to-edit popover token in Sidebar!
  const roCode = s.ro.slice(3);
  const isas = cat.isas[roCode] ?? [];
  const pctSubPanel = pct
    ? `<div class="pf-subpanel">
        <div class="pf-step">1 · Receiving Office (RO)</div>
        ${seg("ro", ros.map((r) => [r.code, r.shortLabel] as [string, string]), s.ro)}
        <div class="pf-step">2 · Searching Authority (ISA)</div>
        <select class="pf-input" data-act="isa" aria-label="Searching Authority (ISA)">${isas
          .map((a) => `<option value="${esc(a.code)}"${a.code === s.isa ? " selected" : ""}>ISA/${esc(a.code)}: ${esc(a.name)}</option>`)
          .join("")}</select>
        <div class="pf-muted pf-small">Target Jurisdictions${timeLimitsURL ? ` · ${link(timeLimitsURL, "WIPO Time Limits")}` : ""}</div>
      </div>`
    : "";
  const routeControlsHtml = `${checkbox("base", s.base === "pct", "Include PCT application", 'data-demo="toggle-pct"')}${pctSubPanel}`;
  const routeTokLabel = pct ? `PCT · RO/${roCode}${s.isa ? ` · ISA/${s.isa}` : ""}` : "Direct filing";

  const epPanelHtml = epPostGrantPanel(ctx);
  if (forceOpen) {
    out += `<div class="pf-route-inline">${routeControlsHtml}</div>${epPanelHtml}`;
  } else {
    out += `<details class="pf-pop pf-tok-pop" data-section="popRoute"${s.open.popRoute ? " open" : ""}>
      <summary class="pf-tok-row"><span class="pf-tok-lbl">Filing route</span><span class="pf-tok-val">${esc(routeTokLabel)} <span class="pf-tok-chev" aria-hidden="true">▾</span></span></summary>
      <div class="pf-tok-body">${routeControlsHtml}</div>
    </details>`;
    if (epPanelHtml) {
      const epG = ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf);
      const baseTitle = epG.noUnitaryPatentNote
        ? "Classic (pre-UPC)"
        : (epGrantPathModeTitles[s.epMode] ?? "Undecided");
      const valSuffix =
        s.epMode !== "undecided" && s.epStates.length
          ? ` (${s.epStates.slice(0, 3).join(", ")}${s.epStates.length > 3 ? ` +${s.epStates.length - 3}` : ""})`
          : "";
      const epTokLabel = `${baseTitle}${valSuffix}`;
      out += `<details class="pf-pop pf-tok-pop" data-section="popEP"${s.open.popEP ? " open" : ""}>
        <summary class="pf-tok-row"><span class="pf-tok-lbl">EP post-grant</span><span class="pf-tok-val">${esc(epTokLabel)} <span class="pf-tok-chev" aria-hidden="true">▾</span></span></summary>
        <div class="pf-tok-body">${epPanelHtml}</div>
      </details>`;
    }
  }

  const hybrid = pct && Object.values(s.officeRoutes).includes("direct");
  const routeWord = !pct ? "Direct" : hybrid ? "Hybrid" : `PCT/${s.ro.slice(3)}`;
  const jurBadge = `${routeWord} · ${active} office${active === 1 ? "" : "s"}`;
  return settingsCard("jur", "Jurisdictions & Strategy", jurBadge, s.open.jur, forceOpen, out);
}

function phases(ctx: Ctx, forceOpen = false): string {
  const { s } = ctx;
  let out = `<div class="pf-row pf-wrap">${[
    ["all", "All"],
    ["pre", "Pre-Grant"],
    ["post", "Post-Grant"],
    ["filing", "Filing Only"],
  ]
    .map(([v, l]) => `<button type="button" class="pf-btn" data-act="stages-quick" data-v="${v}">${l}</button>`)
    .join("")}</div><div class="pf-grid2">`;
  out += STAGES.map((st) => {
    const label = st.key === "nationalPhase" ? "National/regional entry" : st.short;
    const demoAttr = st.key === "maintenance" ? ' data-demo="phase-maintenance"' : "";
    return checkbox("stage", s.stages.includes(st.key), esc(label), `data-v="${esc(st.key)}"${demoAttr} title="${esc(st.full)}"`);
  }).join("");
  out += `</div>`;
  if (!s.stages.length) out += `<p class="pf-warn">Select at least one lifecycle phase to include fee items.</p>`;
  else if (hasPostGrant(s) && !s.grant.on)
    out += `<p class="pf-warn">Enable Grant Date in Dates to calculate post-grant renewals, EPO strategy, and remedies.</p>`;
  const phaseBadge = s.stages.length === STAGES.length ? "All 6 stages" : `${s.stages.length}/6 stages`;
  return settingsCard("phases", "Phases", phaseBadge, s.open.phases, forceOpen, out);
}

function dates(ctx: Ctx, forceOpen = false): string {
  const { s, cat } = ctx;
  const pct = pctActive(s);
  let set = 0;
  let out = "";
  if (s.base === "direct") {
    if (s.directFiling.on) set++;
    out += dateRow({
      key: "directFiling",
      title: "Direct Filing Date",
      help: "Filing date of the first (or this) application filed directly at the offices.",
      on: s.directFiling.on,
      value: s.directFiling.value,
      extra: s.directFiling.on
        ? `${checkbox("sync-priority", s.syncPriority, "Also set as earliest priority date")}${s.syncPriority ? `<div class="pf-row"><button type="button" class="pf-linkbtn" data-act="provisional-start" title="Uncouple Priority Date and set it 12 months earlier to model an earlier provisional filing">Started with a provisional? Set earlier priority (-12m)</button></div>` : ""}`
        : "",
    });
  }
  if (pct) {
    if (s.pctFiling.on) set++;
    out += dateRow({
      key: "pctFiling",
      title: "PCT International Filing Date",
      help: "International filing date of the PCT application.",
      on: s.pctFiling.on,
      value: s.pctFiling.value,
    });
  }
  const focusedCompactDates = !forceOpen && s.open.sidebarDensity !== "all";
  const dateChips: string[] = [];

  if (hasPreGrant(s)) {
    const synced = s.base === "direct" && s.syncPriority && s.directFiling.on;
    if (synced || s.priority.on) set++;
    const effPrio = priorityDate(s);
    const effFil = pct ? pctFilingDate(s) : directFilingDate(s);
    const hasEarlierProvisional = !synced && Boolean(effPrio && effFil && effPrio < effFil);
    out += dateRow({
      key: "priority",
      title: "Priority Date",
      help: "Earliest provisional or convention priority claim (Paris Convention). Uncheck if this is a first filing with no priority claim.",
      on: s.priority.on,
      value: s.priority.value,
      locked: synced ? "Matches Direct Filing Date" : undefined,
      extra: hasEarlierProvisional
        ? `<p class="pf-muted pf-small" data-testid="provisional-term-note">Provisional / earlier priority active: 12m Paris, 16m priority docs, 18m publication, and 30m PCT deadlines count from Priority; 20-year statutory term counts from Non-Provisional / PCT Filing.</p>`
        : "",
    });
  }
  if (hasPostGrant(s)) {
    if (s.grant.on) set++;
    const grantSpec = s.dateSpecs?.grant;
    const grantLinkBadge =
      grantSpec?.mode === "Linked"
        ? ` <span class="pf-tag">Linked: ${esc(grantSpec.anchor === "pctFiling" ? "PCT filing" : grantSpec.anchor)} ${Number(grantSpec.offsetValue) >= 0 ? "+" : ""}${esc(String(grantSpec.offsetValue))}${esc(grantSpec.offsetUnit)}</span>`
        : "";
    if (focusedCompactDates && !s.grant.on && !s.open.dateGrantExpanded) {
      dateChips.push(
        `<button type="button" class="pf-date-chip" data-act="enable-grant" title="Enable an expected Grant Date (defaults to filing + 3 yr)">+ Grant date</button>`,
      );
    } else {
      out += dateRow({
        key: "grant",
        title: "Grant Date",
        help: "Expected or actual grant date; drives renewals, EPO validation and post-grant remedies. Defaults to 3 years after filing.",
        on: s.grant.on,
        value: s.grant.value,
        checkDemo: "toggle-grant-date",
        extra: `<div class="pf-row pf-wrap"><button type="button" class="pf-linkbtn" data-act="grant-default">Set to filing + 3 yr</button>${grantLinkBadge}</div>`,
      });
    }
  }
  if (focusedCompactDates && !s.disclosure.on && !s.open.popDatesExtra) {
    dateChips.push(
      `<button type="button" class="pf-date-chip" data-act="enable-disclosure" title="Add a prior disclosure or planned launch date to check grace periods">+ Prior disclosure</button>`,
    );
  }
  if (dateChips.length) {
    out += `<div class="pf-date-chips" role="group" aria-label="Quick date actions">${dateChips.join("")}</div>`;
  }
  const disclosureBlock = dateRow({
    key: "disclosure",
    title: "Public Disclosure / Launch Date",
    help: "A past public disclosure or a planned launch; checks grace periods office by office.",
    on: s.disclosure.on,
    value: s.disclosure.value,
    inputDemo: "input-disclosure-date",
    extra: s.disclosure.on ? seg("disclosure-kind", [["existing", "Past Disclosure"], ["planned", "Planned Launch"]], s.disclosure.kind) : "",
  });
  const publicationBlock = `${dateRow({
    key: "publication",
    title: "Earliest Publication Date",
    help: "Defaults to 18 months from priority unless an earlier publication date is entered.",
    on: s.publication.on,
    value: s.publication.value,
  })}${s.publication.on ? "" : `<p class="pf-muted pf-small">Using 18m default publication window.</p>`}`;

  if (s.disclosure.on) {
    set++;
    out += disclosureBlock;
  }
  if (s.publication.on) {
    set++;
    out += publicationBlock;
  }

  const cascadeBlock = `<details class="pf-nested" data-section="dateCascade"${s.open.dateCascade ? " open" : ""}>
    <summary>Relative Date Cascade (e.g. filed+3y)</summary>
    <div class="pf-row pf-wrap">
      <select class="pf-input pf-select-sm" id="pf-dc-key" aria-label="Target date">
        <option value="grant">Grant</option>
        <option value="pctFiling">PCT Filing</option>
        <option value="filing">Direct Filing</option>
        <option value="priority">Priority</option>
        <option value="disclosure">Disclosure</option>
      </select>
      <input type="text" class="pf-input pf-num" id="pf-dc-expr" placeholder="filed+3y" value="filed+3y" aria-label="Relative date expression"/>
      <button type="button" class="pf-btn" data-act="date-cascade">Apply</button>
    </div>
    <p class="pf-muted pf-small">Syntax: <code>filed+3y</code>, <code>priority+12m</code>, <code>priority-6m</code>, <code>today+6m</code>.</p>
  </details>`;

  // Per-office dates & direct DE search request
  const offices = nationalOffices(s).filter((o) => !s.muted.includes(o)).sort();
  const pctDate = pctFilingDate(s);
  const directDate = directFilingDate(s);
  const globalPrio = priorityDate(s);
  const deSearchActive = offices.some((o) => s.searchRequested && offersSearchRequest(s, o));
  const isDirectOwn = (o: string): boolean => {
    const src = ctx.filingSources?.[o];
    return src ? src.route === "direct" && !src.followsEP : routeFor(s, o) === "direct";
  };
  const promotedDirect = s.base === "pct" ? offices.filter(isDirectOwn) : [];
  const promotedSet = new Set(promotedDirect);
  if (promotedDirect.length) {
    out += `<div class="pf-subpanel pf-direct-dates">
      <div class="pf-step">Direct Filing Dates</div>
      ${promotedDirect
        .map((o) => {
          const fil = s.officeFiling[o];
          if (fil) set++;
          return `<div class="pf-officedates">
            ${checkbox("office-date-on", !!fil, `<strong title="${esc(officeName(cat, o))}">${esc(o)}</strong> Filing Date`, `data-k="filing" data-v="${esc(o)}"`)}
            ${fil ? `<input type="date" class="pf-input" min="1900-01-01" max="2199-12-31" data-act="office-date" data-k="filing" aria-label="Filing date for ${esc(o)}" data-v="${esc(o)}" value="${esc(fil)}"/>` : `<div class="pf-muted pf-small">Needed for a direct filing in ${esc(o)}</div>`}
          </div>`;
        })
        .join("")}
    </div>`;
  }
  const unusedDates = offices.filter((o) => !!ctx.filingSources?.[o]?.unusedDateNotice).length;
  const examReqSet = new Set((cat.examRequestOffices ?? []).map((c) => c.toUpperCase()));
  const overrides = offices.reduce((count, o) => {
    const ownFiling = !promotedSet.has(o) && !!s.officeFiling[o] && isDirectOwn(o);
    const ownPriority = !!s.officePriority[o];
    const ownExam = !!s.officeExamRequest?.[o];
    const search = s.searchRequested && offersSearchRequest(s, o);
    return count + (ownFiling ? 1 : 0) + (ownPriority ? 1 : 0) + (ownExam ? 1 : 0) + (search ? 1 : 0);
  }, 0);
  let officeDatesBlock = "";
  if (offices.length) {
    const summaryParts: string[] = [];
    if (overrides) summaryParts.push(`${overrides} override${overrides === 1 ? "" : "s"}${deSearchActive ? " · DE search" : ""}`);
    if (unusedDates) summaryParts.push(`${unusedDates} unused date${unusedDates === 1 ? "" : "s"}`);
    const summaryMeta = summaryParts.length ? summaryParts.join(" · ") : "optional";
    officeDatesBlock = `<details class="pf-nested" data-section="officeDates"${s.open.officeDates ? " open" : ""}>
      <summary>Jurisdiction-Specific Dates (${summaryMeta})</summary>
      ${offices
        .map((o) => {
          const fil = s.officeFiling[o];
          const pri = s.officePriority[o];
          const src = ctx.filingSources?.[o];
          const effectiveRoute = src?.route ?? routeFor(s, o);
          const isPCT = effectiveRoute === "pctNationalPhase";
          let filingRow = "";
          if (src?.unusedDateNotice) {
            filingRow = `<div class="pf-callout info pf-small"><div>${esc(src.unusedDateNotice)}</div>
              <div class="pf-row pf-wrap">${src.canSwitchToDirect ? `<button type="button" class="pf-linkbtn" data-act="toggle-route" data-v="${esc(o)}">File directly in ${esc(o)}</button>` : ""}<button type="button" class="pf-linkbtn" data-act="clear-office-filing" data-v="${esc(o)}">Clear date</button></div></div>`;
          } else if (isPCT) {
            const sharedText = pctDate
              ? `Filing date: ${pctDate} (PCT, shared by all PCT offices)`
              : "Add the PCT filing date (shared by all PCT offices)";
            filingRow = `<div class="pf-row pf-wrap"><span class="pf-muted pf-small">${esc(sharedText)}</span>${src?.canSwitchToDirect ? `<button type="button" class="pf-linkbtn" data-act="toggle-route" data-v="${esc(o)}">File directly in ${esc(o)} instead</button>` : ""}</div>`;
          } else if (src?.followsEP) {
            filingRow = `<div class="pf-row"><span class="pf-muted pf-small">Filing date: same as EP</span></div>`;
          } else if (!promotedSet.has(o)) {
            filingRow = `<div class="pf-row">${checkbox("office-date-on", !!fil, "Filing Date", `data-k="filing" data-v="${esc(o)}"`)}${fil ? `<input type="date" class="pf-input" min="1900-01-01" max="2199-12-31" data-act="office-date" data-k="filing" aria-label="Filing date for ${esc(o)}" data-v="${esc(o)}" value="${esc(fil)}"/>` : `<span class="pf-muted pf-small">${directDate ? "Uses Direct filing date" : "None: needed for a direct filing"}</span>`}</div>`;
          }
          const searchRow = offersSearchRequest(s, o)
            ? `<div class="pf-row">${checkbox("search-requested", s.searchRequested, "Search requested before examination (§ 43 PatG)", 'title="Adds the DE search fee and reduces the examination fee. Without it no search fee is due."')}</div>`
            : "";
          const examActual = s.officeExamRequest?.[o];
          const officeFil = s.officeFiling[o] ?? (isPCT ? pctDate : directDate) ?? src?.filingDate;
          const hasFilingDate = Boolean(officeFil && isDate(officeFil));
          const planOfficialExamLines = (ctx.plan?.lines ?? []).filter(
            (l) =>
              l.included &&
              l.office.toUpperCase() === o.toUpperCase() &&
              l.kind === "official" &&
              l.stage === "examination",
          );
          const planNonOfficialExamLines = (ctx.plan?.lines ?? []).filter(
            (l) =>
              l.included &&
              l.office.toUpperCase() === o.toUpperCase() &&
              l.kind !== "official" &&
              l.stage === "examination",
          );
          const hint = examFeeHints[o.toUpperCase()];
          const examLineIds =
            planOfficialExamLines.length > 0
              ? planOfficialExamLines.map((l) => l.id)
              : (hint?.lineIds ?? []);
          const fmtLineGroup = (list: typeof planOfficialExamLines) => {
            const byCur = new Map<string, { minor: number; mupm: number }>();
            for (const l of list) {
              const prev = byCur.get(l.currency);
              if (prev) prev.minor += l.amountMinor;
              else byCur.set(l.currency, { minor: l.amountMinor, mupm: l.minorUnitsPerMajor });
            }
            return [...byCur.entries()]
              .map(([c, info]) => formatMinor(info.minor, c, info.mupm))
              .join(" + ");
          };
          const examAmountLabel =
            planOfficialExamLines.length > 0 ? fmtLineGroup(planOfficialExamLines) : hint?.amountLabel;
          const profAmountLabel =
            planNonOfficialExamLines.length > 0 ? fmtLineGroup(planNonOfficialExamLines) : hint?.profAmountLabel;
          const paidSet = new Set(s.paidLines ?? []);
          const allExamPaid = examLineIds.length > 0 && examLineIds.every((id) => paidSet.has(id));
          const atFilingBtn = hasFilingDate
            ? `<button type="button" class="pf-linkbtn" data-act="exam-at-filing" data-v="${esc(o)}" title="Set actual examination request date to filing date (${esc(officeFil!)}), clear the timing notice, and mark only the official examination fee as paid">Requested at filing</button>`
            : `<button type="button" class="pf-linkbtn" data-act="exam-at-filing" data-v="${esc(o)}" disabled title="Enter a filing date first to record exam requested at filing">Requested at filing (enter filing date)</button>`;
          const examPaidRow =
            examLineIds.length > 0
              ? `<div class="pf-row pf-wrap">${checkbox("office-exam-paid", allExamPaid, `Mark official exam fee paid${examAmountLabel ? ` (${esc(examAmountLabel)})` : ""}`, `data-v="${esc(o)}" title="Marks only the official examination fee as paid, leaving estimated attorney and translation fees unpaid"`)}${profAmountLabel ? `<span class="pf-muted pf-small" data-testid="exam-prof-separate">Est. professional (${esc(profAmountLabel)}) tracked separately</span>` : ""}</div>`
              : "";
          const examRow = examReqSet.has(o.toUpperCase())
            ? `<div class="pf-row pf-wrap">${checkbox("office-exam-on", !!examActual, "Actual Exam Requested", `data-v="${esc(o)}" title="Records when examination was actually requested for this office. Replaces the outer statutory cutoff on the timeline, clears the examination-request timing notice, and marks only the official examination fee as paid."`)}${examActual ? `<input type="date" class="pf-input" min="1900-01-01" max="2199-12-31" data-act="office-exam-date" aria-label="Actual examination request date for ${esc(o)}" data-v="${esc(o)}" value="${esc(examActual)}"/>` : atFilingBtn}</div>${examPaidRow}`
            : "";
          const officeHasEvents = eligibleEventsForCtx(ctx, o).length > 0;
          const eventBtn = officeHasEvents
            ? `<button type="button" class="pf-linkbtn pf-small" data-act="event-open-office" data-v="${esc(o)}" title="Log an Office Action, Allowance, or search report for ${esc(o)}">+ Event</button>`
            : "";
          return `<div class="pf-officedates"><div class="pf-row pf-between"><span><strong>${esc(o)}</strong> <span class="pf-muted">${esc(officeName(cat, o))}</span>${isPCT ? ' <span class="pf-tag">PCT</span>' : ""}</span>${eventBtn}</div>
            ${filingRow}
            <div class="pf-row">${checkbox("office-date-on", !!pri, "Claimed Priority Date", `data-k="priority" data-v="${esc(o)}"`)}${pri ? `<input type="date" class="pf-input" min="1900-01-01" max="2199-12-31" data-act="office-date" data-k="priority" aria-label="Priority date for ${esc(o)}" data-v="${esc(o)}" value="${esc(pri)}"/>` : `<span class="pf-muted pf-small">${globalPrio ? `Same as plan priority: ${esc(prettyDate(globalPrio))}` : "None (no priority)"}</span>`}</div>
            ${examRow}
            ${searchRow}
          </div>`;
        })
        .join("")}
    </details>`;
  }

  const activeEventsHtml = renderSidebarActiveEvents(ctx);
  if (activeEventsHtml) {
    out += activeEventsHtml;
  }
  const logEventOption = `<div class="pf-row pf-wrap"><button type="button" class="pf-linkbtn" data-act="event-open" title="Log a prosecution event (Office Action, Notice of Allowance, ISR, R.71(3))">+ Log prosecution event (OA, Allowance, ISR…)</button></div>`;
  const holidayCheck = checkbox("holidays", s.adjustHolidays, "Adjust deadlines for weekends &amp; holidays");
  if (forceOpen) {
    if (!s.disclosure.on) out += disclosureBlock;
    if (!s.publication.on) out += publicationBlock;
    out += cascadeBlock + officeDatesBlock + logEventOption + holidayCheck;
  } else {
    const extraCount = (overrides > 0 ? overrides : 0) + (s.adjustHolidays ? 1 : 0);
    const extraMeta = extraCount > 0 ? ` (${extraCount} active)` : "";
    const extraInner = [
      !s.disclosure.on ? disclosureBlock : "",
      !s.publication.on ? publicationBlock : "",
      cascadeBlock,
      officeDatesBlock,
      logEventOption,
      holidayCheck,
    ].join("");
    const datesExtraOpen = s.open.popDatesExtra === true || (s.open.popDatesExtra === undefined && (overrides > 0 || unusedDates > 0));
    out += `<details class="pf-pop pf-tok-pop pf-dates-more" data-section="popDatesExtra"${datesExtraOpen ? " open" : ""}>
      <summary class="pf-linkbtn pf-dates-more-btn">+ Add date or option${esc(extraMeta)} &#9662;</summary>
      <div class="pf-tok-body">${extraInner}</div>
    </details>`;
  }

  const dateBadgeParts: string[] = [];
  if (s.disclosure.on) dateBadgeParts.push("Disclosure");
  if (s.adjustHolidays) dateBadgeParts.push("Holidays");
  const dateBadge = dateBadgeParts.length ? `${set} set · ${dateBadgeParts.join(" · ")}` : `${set} set`;
  return settingsCard("dates", "Key Dates", dateBadge, s.open.dates, forceOpen, out);
}

function years(ctx: Ctx, forceOpen = false): string {
  const { s } = ctx;
  const sel = new Set(s.years);
  const badge = sel.size === 20 ? "Y1–Y20" : sel.size === 0 ? "None" : (() => {
    const sorted = [...sel].sort((a, b) => a - b);
    const contiguous = sorted.every((y, i) => i === 0 || y === sorted[i - 1] + 1);
    return contiguous ? `Y${sorted[0]}–Y${sorted[sorted.length - 1]}` : `${sel.size} yrs`;
  })();
  const buckets = [
    [1, 5],
    [6, 10],
    [11, 15],
    [16, 20],
  ];
  let out = `<div class="pf-row pf-wrap">${buckets
    .map(([a, b]) => {
      const n = Array.from({ length: b - a + 1 }, (_, i) => a + i).filter((y) => sel.has(y)).length;
      const icon = n === b - a + 1 ? "✓" : n > 0 ? "−" : "○";
      const demoAttr = a === 6 && b === 10 ? ' data-demo="fee-years-6-10"' : "";
      return `<button type="button" class="pf-btn ${n === b - a + 1 ? "on" : ""}" aria-pressed="${n === b - a + 1 ? "true" : n > 0 ? "mixed" : "false"}" data-act="year-bucket" data-v="${a}-${b}"${demoAttr}>${icon} Y${a}–${b}</button>`;
    })
    .join("")}
    <button type="button" class="pf-btn" data-act="years-all">All</button><button type="button" class="pf-btn" data-act="years-none">None</button></div>`;
  out += `<button type="button" class="pf-linkbtn" data-act="toggle-open" data-v="yearsIndividual" aria-expanded="${!!s.open.yearsIndividual}">Individual Y1–Y20…</button>`;
  if (s.open.yearsIndividual) {
    out += `<div class="pf-chips">${Array.from({ length: 20 }, (_, i) => i + 1)
      .map((y) => `<button type="button" class="pf-btn pf-yr ${sel.has(y) ? "on" : ""}" aria-pressed="${sel.has(y)}" data-act="year" data-v="${y}">Y${y}</button>`)
      .join("")}</div>`;
  }
  if (s.excluded.length)
    out += `<div><button type="button" class="pf-linkbtn" data-act="recheck-all">Re-check All (${s.excluded.length} unchecked)</button></div>`;
  return settingsCard("years", "Fee years (Year 1 includes filing)", badge, s.open.years, forceOpen, out);
}

function entity(ctx: Ctx, forceOpen = false): string {
  const { s } = ctx;
  const safeClaims = Number.isFinite(Number(s.claims)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.claims)))) : 0;
  const safeIndep = Number.isFinite(Number(s.independent))
    ? Math.max(0, Math.min(safeClaims, Math.floor(Number(s.independent))))
    : 0;
  const safeMdc = Number.isFinite(Number(s.mdc)) ? Math.max(0, Math.min(10_000, Math.floor(Number(s.mdc)))) : 0;
  const pagesInvalid = s.pages.trim() !== "" && !wordsValid(s.pages);
  const sheetsInvalid = s.sheets.trim() !== "" && !wordsValid(s.sheets);
  const notices: string[] = [];
  if (ctx.inputNotices?.claims) notices.push(ctx.inputNotices.claims);
  if (ctx.inputNotices?.independent) notices.push(ctx.inputNotices.independent);
  if (ctx.inputNotices?.mdc) notices.push(ctx.inputNotices.mdc);
  if (pagesInvalid) notices.push(`Pages "${s.pages.trim()}" is not counted. Enter a whole number using digits only, such as 1200.`);
  if (sheetsInvalid) notices.push(`Sheets "${s.sheets.trim()}" is not counted. Enter a whole number using digits only, such as 120.`);
  const out = `<div class="pf-label">Entity Status</div>${seg("entity", [["standard", "Standard"], ["small", "Small / SME"], ["micro", "Micro"]], s.entity)}${entityByOffice(ctx)}
    <div class="pf-grid2 pf-gap">
      <label class="pf-field">Claims: <input type="number" min="0" max="10000" class="pf-input" data-act="claims" value="${esc(safeClaims)}"/></label>
      <label class="pf-field">Indep: <input type="number" min="0" max="${esc(safeClaims)}" class="pf-input" data-act="independent" value="${esc(safeIndep)}"/></label>
      <label class="pf-field">Multiple Dep.: <input type="number" min="0" max="10000" class="pf-input" data-act="mdc" value="${esc(safeMdc)}" title="Multiple dependent claims count"/></label>
      <label class="pf-field">Pages: <input type="text" inputmode="numeric" placeholder="0" class="pf-input${pagesInvalid ? " edited" : ""}" data-act="pages" value="${esc(s.pages)}"${pagesInvalid ? ' aria-invalid="true"' : ""}/></label>
      <label class="pf-field">Sheets: <input type="text" inputmode="numeric" placeholder="0" class="pf-input${sheetsInvalid ? " edited" : ""}" data-act="sheets" value="${esc(s.sheets)}"${sheetsInvalid ? ' aria-invalid="true"' : ""}/></label>
    </div>
    ${notices.map((msg) => `<p class="pf-warn" role="alert">${esc(msg)}</p>`).join("")}`;
  const label = { standard: "Standard", small: "Small / SME", micro: "Micro" }[s.entity];
  return settingsCard("entity", "Entity & Document Inputs", `${label} · ${safeClaims} clm`, s.open.entity, forceOpen, out);
}

/** Each active office's own fee tier, as the global status maps onto it, with a per-office override. */
function entityByOffice(ctx: Ctx): string {
  const { s, cat, plan } = ctx;
  const offices = activeOffices(s).filter((o) => (cat.entities[o] ?? []).length > 1);
  const fixed = activeOffices(s).filter((o) => !o.startsWith("WO.") && (cat.entities[o] ?? []).length <= 1);
  if (!offices.length) return `<p class="pf-muted pf-small">None of the selected offices has a reduced fee tier.</p>`;
  const overrides = offices.filter((o) => s.entityOverrides[o]).length;
  const rows = offices
    .map((o) => {
      const resolved = plan?.officeTotals.find((t) => t.office === o)?.resolvedEntity;
      const ov = s.entityOverrides[o];
      return `<label class="pf-entrow"><span>${esc(o)}</span><select class="pf-input pf-select-sm${ov ? " edited" : ""}" data-act="entity-override" data-v="${esc(o)}" aria-label="Entity status for ${esc(o)}">
        <option value="">${esc(resolved && !ov ? resolved : "Default")} (from global)</option>${(cat.entities[o] ?? []).map((e) => `<option value="${esc(e)}"${ov === e ? " selected" : ""}>${esc(e)}</option>`).join("")}</select></label>`;
    })
    .join("");
  return `<details class="pf-nested" data-section="entityByOffice"${s.open.entityByOffice ? " open" : ""}><summary>By office (${overrides ? `${overrides} override${overrides === 1 ? "" : "s"}` : "mapped automatically"})</summary>
    <p class="pf-muted pf-small">The status above maps to each office's own fee tiers, such as USPTO large, small, or micro and CIPO standard or small. Offices without a reduced tier use their standard fee. Eligibility rules differ by office; confirm before claiming a reduction.</p>
    <div class="pf-entgrid">${rows}</div>
    ${fixed.length ? `<p class="pf-muted pf-small">One fee tier only: ${esc(fixed.join(", "))}.</p>` : ""}
  </details>`;
}

function attorney(ctx: Ctx, forceOpen = false): string {
  const { s } = ctx;
  const overrides = new Set([...Object.keys(s.attorneyOverrides), ...Object.keys(s.translationOverrides)]).size;
  const baseBadge = s.attorney && s.translation ? "Attorney + Trans." : s.attorney ? "Attorney" : s.translation ? "Trans." : "Off";
  const badge = overrides ? `${baseBadge} · ${overrides} ovr` : baseBadge;
  let out = checkbox("attorney", s.attorney, "Include Est. Attorney / Associate Fees", 'data-demo="toggle-attorney"');
  if (s.attorney) {
    out += `<div class="pf-subpanel"><div class="pf-step">Quick-Apply to All Active Offices</div>
      <div class="pf-row pf-wrap">
        <select class="pf-input pf-select-sm" id="pf-qa-cur" aria-label="Attorney fee currency">${ATTORNEY_CURRENCIES.map((c) => `<option>${esc(c)}</option>`).join("")}</select>
        <select class="pf-input pf-select-sm" id="pf-qa-stage" aria-label="Attorney fee stage">
          <option value="firstFiling">Filing</option><option value="nationalPhase">National/regional entry</option><option value="examination">Exam</option><option value="grant">Grant</option><option value="maintenancePerYear">Maint./yr</option>
        </select>
        <input class="pf-input pf-num" id="pf-qa-amount" aria-label="Attorney fee amount" value="2500" inputmode="decimal"/>
        <button type="button" class="pf-btn" data-act="qa-attorney">Apply to All</button>
      </div></div>`;
  }
  out += checkbox("translation", s.translation, "Include Est. Translation Fees", 'data-demo="toggle-translation"');
  if (s.translation) {
    const specBad = !wordsValid(s.words);
    const claimsBad = !wordsValid(s.claimsWords);
    out += `<div class="pf-grid2 pf-gap">
      <label class="pf-field">Spec Words <input class="pf-input" data-act="words" inputmode="numeric" value="${esc(s.words)}"${specBad ? ' aria-invalid="true"' : ""}/></label>
      <label class="pf-field">Claims Words <input class="pf-input" data-act="claims-words" inputmode="numeric" placeholder="Auto (~15%)" value="${esc(s.claimsWords)}"${claimsBad ? ' aria-invalid="true"' : ""}/></label>
    </div>`;
    if (specBad || claimsBad) out += `<p class="pf-warn" role="alert">Enter a positive whole number; using default.</p>`;
    out += `<div class="pf-subpanel"><div class="pf-step">Quick-Set Per-Word Rate</div><div class="pf-row pf-wrap">
      <input class="pf-input pf-num" id="pf-qt-rate" aria-label="Translation rate per word" value="0.28" inputmode="decimal"/>
      <select class="pf-input pf-select-sm" id="pf-qt-cur" aria-label="Translation rate currency">${ATTORNEY_CURRENCIES.map((c) => `<option>${c}</option>`).join("")}</select>
      <button type="button" class="pf-btn" data-act="qt-translation">Apply to All</button></div></div>`;
  }
  if (s.attorney || s.translation) {
    const offices = nationalOffices(s).filter((o) => !s.muted.includes(o)).sort();
    const activeOverrides = offices.filter((o) => s.attorneyOverrides[o] || s.translationOverrides[o]).length;
    const rows = offices
      .map((o) => {
        const custom = !!(s.attorneyOverrides[o] || s.translationOverrides[o]);
        const status = custom ? `<span class="pf-tag">custom</span>` : `<span class="pf-muted pf-small">default</span>`;
        const demoAttr = o === "CH" ? ' data-demo="override-office-CH"' : "";
        return `<div class="pf-attrow"><span class="pf-attrow-name" title="${esc(officeName(ctx.cat, o))}"><strong>${esc(o)}</strong></span>${status}<button type="button" class="pf-linkbtn pf-right" data-act="edit-estimate" data-v="${esc(o)}"${demoAttr} aria-label="Edit estimates for ${esc(o)}">Edit…</button></div>`;
      })
      .join("");
    out += `<details class="pf-nested" data-section="attorneyByOffice"${s.open.attorneyByOffice ? " open" : ""}>
      <summary>By office (${activeOverrides ? `${activeOverrides} custom` : "using defaults"})</summary>
      ${offices.length ? `<div class="pf-attlist">${rows}</div>` : `<p class="pf-muted pf-small">Select an office above to edit estimates individually.</p>`}
    </details>`;
  }
  out += `<p class="pf-muted pf-small">${overrides ? `${overrides} office override${overrides === 1 ? "" : "s"} active` : "Using the bundled attorney &amp; translation estimates"}${overrides ? ` · <button type="button" class="pf-linkbtn" data-act="reset-overrides">Reset Overrides</button>` : ""}<br/>Optional estimates only, tracked separately from official government fees.</p>
    <p class="pf-small pf-quiet"><button type="button" class="pf-linkbtn" data-act="csv-import" data-v="attorney">Import CSV…</button> · <button type="button" class="pf-linkbtn" data-act="csv-export" data-v="attorney">Export CSV</button> · <button type="button" class="pf-linkbtn" data-act="csv-export" data-v="translation">Translation CSV</button></p>`;
  return settingsCard("attorney", "Attorney & Translation Fees", badge, s.open.attorney, forceOpen, out);
}

export function neededCurrencies(ctx: Ctx): string[] {
  const { s, cat, plan } = ctx;
  const set = new Set<string>();
  for (const o of activeOffices(s)) {
    const c = cat.sources[o]?.currency;
    if (c) set.add(c);
  }
  for (const t of plan?.officeTotals ?? []) set.add(t.currency);
  for (const l of plan?.lines ?? []) set.add(l.currency);
  for (const c of plan?.missingFXCurrencies ?? []) set.add(c);
  // The scenario comparison and the EP route totals can involve offices outside the selection.
  const tiersVisible =
    s.open.compare === true ||
    s.open.feeLens === "compare" ||
    (s.open.npeTab === "tiers" && s.open.npeExpanded === true);
  if (tiersVisible) for (const r of ctx.compare?.rows ?? []) for (const c of r.missingFX) set.add(c);
  for (const r of ctx.epRoutes ?? []) for (const c of r.missingFXCurrencies) set.add(c);
  set.delete(s.target);
  return [...set].sort();
}

export function fxStatus(ctx: Ctx): string {
  const { s, fx } = ctx;
  const needed = neededCurrencies(ctx);
  if (!needed.length) return `All selected offices already use ${s.target}.`;
  if (fx.loading) return "Looking up live exchange rates…";
  const parts: string[] = [];
  const missing: string[] = [];
  for (const c of needed) {
    if (s.manualRates[c]) parts.push(`Manual rate applied: 1 ${c} = ${s.manualRates[c]} ${s.target}`);
    else if (fx.fetched[c]) parts.push(`1 ${c} = ${fx.fetched[c].rate} ${s.target} (${fx.fetched[c].source}, ${fx.fetched[c].rateDate})`);
    else missing.push(c);
  }
  if (missing.length) {
    const errs = missing.map((c) => fx.errors[c]).filter(Boolean);
    parts.push(`FX missing for ${missing.join(", ")}${errs.length ? ` (${errs[0]})` : ""}`);
  }
  return parts.join(" · ");
}

function currency(ctx: Ctx, forceOpen = false): string {
  const { s, fx } = ctx;
  const needed = neededCurrencies(ctx);
  const sourcesOpen = !!helpState["help:fxSources"];
  const hasManual = needed.some((c) => !!s.manualRates[c]);
  const hasMissing = needed.some((c) => !s.manualRates[c] && !fx.fetched[c]);
  const fxTag = !needed.length ? "" : hasManual ? " · manual" : hasMissing ? " · FX needed" : " · live";
  let out = `<div class="pf-row pf-between" data-demo="fx-panel"><span class="pf-row"><span class="pf-label">Target:</span><select id="pf-side-target" class="pf-input pf-select-sm" data-act="target" aria-label="Target currency">${TARGET_CURRENCIES.map((c) => `<option value="${esc(c)}"${c === s.target ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
    <button type="button" class="pf-btn" data-act="fx-lookup" ${fx.loading ? "disabled" : ""} title="Fetch live rates and replace any rates you typed where a live rate arrives">${fx.loading ? "Looking up…" : "Look Up"}</button></span>
    <button type="button" class="pf-help" data-act="toggle-open" data-v="help:fxSources" aria-expanded="${sourcesOpen}" title="Exchange rate sources" aria-label="Exchange rate sources">?</button></div>`;
  out += needed
    .map((c) => {
      const live = fx.fetched[c];
      const manual = s.manualRates[c];
      const tag = manual
        ? `<span class="pf-fxtag typed">typed</span>${live ? `<button type="button" class="pf-linkbtn pf-small" data-act="fx-live" data-v="${esc(c)}" title="Use the live rate ${esc(live.rate)}">use live</button>` : ""}`
        : live
          ? `<span class="pf-fxtag live" title="${esc(live.source)}, ${esc(live.rateDate)}">live</span>`
          : `<span class="pf-fxtag need">${fx.loading ? "…" : "needed"}</span>`;
      return `<div class="pf-fxrow"><label class="pf-row"><span>1 ${esc(c)} =</span><input class="pf-input pf-num${manual ? " edited" : ""}" data-act="manual-rate" data-v="${esc(c)}" inputmode="decimal" placeholder="rate" value="${esc(manual ?? live?.rate ?? "")}" aria-label="Rate from ${esc(c)} to ${esc(s.target)}"/><span>${esc(s.target)}</span></label>${tag}</div>`;
    })
    .join("");
  out += `${fx.updated ? `<p class="pf-small pf-fxupdated" role="status">${esc(fx.updated)}</p>` : ""}<p class="pf-muted pf-small">${esc(fxStatus(ctx))}</p>`;
  if (sourcesOpen) {
    out += `<p class="pf-muted pf-small">Live rates: Bank of Canada, then ECB (Frankfurter), then Open ER-API. A rate you type overrides the live rate. Check: ${link("https://www.bankofcanada.ca/rates/exchange/currency-converter/", "Bank of Canada")} · ${link("https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html", "ECB Rates")}</p>`;
  }
  out += `<p class="pf-small pf-quiet"><button type="button" class="pf-linkbtn" data-act="csv-import" data-v="fx">Import CSV…</button> · <button type="button" class="pf-linkbtn" data-act="csv-export" data-v="fx">Export CSV</button></p>`;
  return settingsCard("fx", "Currency & FX", `${s.target}${fxTag}`, s.open.fx, forceOpen, out);
}

function renderFullscreenSettingsHeader(ctx: Ctx): string {
  const { s, plan } = ctx;
  const natCount = activeOffices(s).filter((o) => !o.startsWith("WO.")).length;
  const pct = pctActive(s);
  const hybrid = pct && Object.values(s.officeRoutes).includes("direct");
  const routeWord = !pct ? "Direct" : hybrid ? "Hybrid" : `PCT (RO/${s.ro.slice(3)})`;
  const totalText =
    plan && plan.grandTotalConvertedMinor !== undefined && !plan.missingFXCurrencies.length
      ? formatMinor(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)
      : plan?.missingFXCurrencies.length
        ? `FX needed (${plan.missingFXCurrencies.join(", ")})`
        : "";
  return `<div class="pf-fullset-bar" data-testid="fullscreen-settings-bar">
    <div class="pf-row pf-wrap">
      <span class="pf-fullset-kicker">Plan Settings</span>
      ${totalText ? `<strong class="pf-fullset-total">${esc(totalText)}</strong>` : ""}
      <span class="pf-pill">${esc(routeWord)} · ${natCount} office${natCount === 1 ? "" : "s"}</span>
    </div>
    <div class="pf-row pf-wrap">
      <button type="button" class="pf-btn" data-act="settings-layout" data-v="sidebar">Split Sidebar View</button>
      <button type="button" class="pf-btn on" data-act="settings-layout" data-v="off">View Full-Width Results &rarr;</button>
    </div>
  </div>`;
}

export function renderSidebar(ctx: Ctx): string {
  const { s } = ctx;
  helpState = s.open;
  const isFull = s.open.settingsLayout === "full";
  const secondaryKeys = s.mode === "fees" ? ["phases", "years", "entity", "attorney", "fx"] : ["phases", "years"];
  const allExpanded = secondaryKeys.every((k) => Boolean(s.open[k]));

  const header = isFull
    ? renderFullscreenSettingsHeader(ctx)
    : `<div class="pf-sidebar-head">
        <span class="pf-sidebar-title">Plan Settings</span>
        <div class="pf-seg pf-seg-xs" role="group" aria-label="Settings detail density">
          <button type="button" class="${!allExpanded ? "on" : ""}" aria-pressed="${!allExpanded}" data-act="sidebar-density" data-v="focused">Focused</button>
          <button type="button" class="${allExpanded ? "on" : ""}" aria-pressed="${allExpanded}" data-act="sidebar-density" data-v="all">All Controls</button>
        </div>
      </div>`;

  const col1 = `<div class="pf-set-col">
    <div class="pf-set-col-head">01 · Scope &amp; Strategy</div>
    ${jurisdictions(ctx, isFull)}
    ${phases(ctx, isFull)}
  </div>`;

  const col2 = `<div class="pf-set-col">
    <div class="pf-set-col-head">02 · Dates &amp; Horizon</div>
    ${dates(ctx, isFull)}
    ${years(ctx, isFull)}
  </div>`;

  const col3 =
    s.mode === "fees"
      ? `<div class="pf-set-col">
          <div class="pf-set-col-head">03 · Assumptions, Estimates &amp; FX</div>
          ${isFull ? `<div class="pf-set-substack">${entity(ctx, true)}${currency(ctx, true)}</div>${attorney(ctx, true)}` : `${entity(ctx, false)}${attorney(ctx, false)}${currency(ctx, false)}`}
        </div>`
      : "";

  return `${header}<div class="pf-set-grid${s.mode === "deadlines" ? " pf-set-grid-2" : ""}">${col1}${col2}${col3}</div>`;
}
