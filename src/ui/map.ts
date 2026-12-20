// Interactive world map, ported from the desktop app (app/WorldMap*.swift and
// PTJurisdictions WorldMap): equirectangular projection in tenths of a degree,
// 1x-12x zoom, drag to pan, pinch to zoom, integer ray-cast hit-testing with
// micro-markers first, regional office coverage, hover card and click actions.

import {
  activeMapCoverageTable,
  allowsUnitaryPatent,
  clampMapViewport,
  defaultWorldViewport,
  fitMapBBox,
  fitSelectedOffices,
  formatRegionalCode,
  hitTestAtlas,
  isDefaultWorldViewport,
  mapHitTolerance10,
  mapMicroRadius,
  mapRegionPresets,
  mapScaleOf,
  projectLonLat10,
  regionalCoveredCountries,
  regionalMembershipSummary,
  regionalOfficesCovering as engineRegionalOfficesCovering,
  resolveCountryState,
  unprojectPoint,
  WORLD_MAP_MAX_ZOOM,
  WORLD_MAP_MIN_ZOOM,
  worldBoundsMetrics,
  zoomMapAt,
  type EPMembershipData,
  type MapCoverageTable,
  type WorldMapAtlas,
  type WorldMapAtlasCountry,
  type WorldMapCountryState,
  type WorldMapSize,
  type WorldMapViewport,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { esc } from "./html.ts";
import { renderQuickTipIfActive } from "./tips.ts";
import { prettyDate } from "./dates.ts";
import { formatMinor } from "./money.ts";
import { CLOSED_PCT, NON_PCT, grantDate, nationalOffices } from "./state.ts";

export type MapMode = "fees" | "timeline";

type Country = WorldMapAtlasCountry;
export type Atlas = WorldMapAtlas;
export type CountryState = WorldMapCountryState;

// ---- Regional coverage (backed by tables/map-coverage.json via src/engine/mapCoverage.ts) ----

export function regionalOfficesCovering(
  iso2: string,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): string[] {
  return engineRegionalOfficesCovering(iso2, epMembership, epGrantDate, mapCoverage);
}

export function coveredCountries(
  selected: string[],
  epIsUP: boolean,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): Record<string, string[]> {
  return regionalCoveredCountries({
    selectedOffices: selected,
    epIsUP,
    epGrantDate,
    epMembership,
    mapCoverage,
  });
}

const fmtRegional = (c: string, mapCoverage?: MapCoverageTable) => formatRegionalCode(c, mapCoverage);

// ---- Model inputs (FeesPlannerModel) ----------------------------------------

function displayOffices(ctx: Ctx): string[] {
  return nationalOffices(ctx.s);
}
export function epIsUPForMap(ctx: Ctx): boolean {
  return (
    allowsUnitaryPatent(grantDate(ctx.s)) &&
    (ctx.s.epMode === "up" || ctx.s.epMode === "up_plus_validation" || ctx.s.offices.includes("EP-UP"))
  );
}
function supportedSet(ctx: Ctx): Set<string> {
  return new Set(ctx.cat.feeOffices.filter((o) => !o.startsWith("WO.")));
}

export function resolveState(ctx: Ctx, iso2: string): CountryState {
  return resolveCountryState({
    iso2,
    selectedOffices: displayOffices(ctx),
    excludedOffices: ctx.s.muted,
    supportedOffices: supportedSet(ctx),
    epIsUP: epIsUPForMap(ctx),
    epGrantDate: grantDate(ctx.s),
    epMembership: ctx.cat.epMembership,
    mapCoverage: ctx.cat.mapCoverage,
  });
}

// ---- Viewport (backed by tables/map-coverage.json via WorldMapViewportMath) ----

const MIN_ZOOM = WORLD_MAP_MIN_ZOOM;
const MAX_ZOOM = WORLD_MAP_MAX_ZOOM;
export const CANVAS_HEIGHT = 290;

type Viewport = WorldMapViewport;
type Size = WorldMapSize;
const clampN = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function worldViewport(mc?: MapCoverageTable): Viewport {
  return mc || activeMapCoverageTable() ? defaultWorldViewport(mc) : { cLon: 0, cLat: 125, zoom: 1 };
}

function fitSelected(ctx: Ctx, atlas: Atlas, sz: Size): Viewport {
  return fitSelectedOffices({
    offices: displayOffices(ctx),
    epIsUP: epIsUPForMap(ctx),
    epGrantDate: grantDate(ctx.s),
    atlas,
    size: sz,
    epMembership: ctx.cat.epMembership,
    mapCoverage: ctx.cat.mapCoverage,
  });
}

// ---- Loading --------------------------------------------------------------------

let atlasPromise: Promise<Atlas> | undefined;
let atlas: Atlas | undefined;
let atlasError: string | undefined;

export function loadAtlas(getJSON: (p: string) => Promise<unknown>, onReady: () => void, retry = false) {
  if (atlasPromise || (atlasError && !retry) || atlas) return;
  atlasError = undefined;
  atlasPromise = (getJSON("world-map.json") as Promise<{ attribution: string; countries: Country[] }>).then(
    (raw) => {
      const countries = raw.countries.map((c) => {
        const code = c.iso2.toUpperCase();
        // Low fixes: display Cyprus (not "N. Cyprus") and give small offices like Qatar & Cyprus clickable micro-marker pins at 1x-2x zoom.
        const name = code === "CY" ? "Cyprus" : c.name;
        const isMicroMarker = c.isMicroMarker || code === "QA" || code === "CY";
        return name !== c.name || isMicroMarker !== c.isMicroMarker ? { ...c, name, isMicroMarker } : c;
      });
      const byISO2: Record<string, Country> = {};
      for (const c of countries) byISO2[c.iso2.toUpperCase()] = c;
      atlas = { attribution: raw.attribution, countries, byISO2 };
      onReady();
      return atlas;
    },
    (e) => {
      atlasError = e instanceof Error ? e.message : String(e);
      atlasPromise = undefined; // allow a retry
      onReady();
      throw e;
    }
  );
  atlasPromise.catch(() => {});
}

// ---- View state (per page session; the open/closed state is saved per tab) ---

const view: Record<MapMode, { vp: Viewport; preset: string | null }> = {
  fees: { vp: worldViewport(), preset: "world" },
  timeline: { vp: worldViewport(), preset: "world" },
};
let lastSize: Size = { w: 720, h: CANVAS_HEIGHT };

// ---- Card markup (WorldMapSectionCard) -------------------------------------------

const SUBTITLE: Record<MapMode, string> = {
  fees: "Click countries to add, include, or exclude from cost estimate",
  timeline: "Click countries to add, include, or exclude from timeline",
};

export function excludedPill(ctx: Ctx): string {
  const n = ctx.s.muted.length;
  if (!n) return "";
  return `<button type="button" class="pf-excl-pill" data-act="include-all" title="Include all ${n} excluded jurisdiction${n === 1 ? "" : "s"} back in the estimate">⊜ ${n} excluded · Include All</button>`;
}

export function renderMapCard(ctx: Ctx, mode: MapMode, opts: { embedded?: boolean } = {}): string {
  const key = `map:${mode}`;
  const open = !!ctx.s.open[key];
  const v = view[mode];
  let body = "";
  if (open) {
    if (atlasError) body = `<p class="pf-muted pf-small">The world map couldn't load (${esc(atlasError)}). <button type="button" class="pf-linkbtn" data-act="map-retry">Retry</button></p>`;
    else if (!atlas) body = `<p class="pf-muted pf-small">Loading map…</p>`;
    else {
      const legend = [
        ["Included", "inc"],
        ["Excluded", "exc"],
        ["Regional", "reg"],
        ["Available", "ava"],
      ]
        .map(([l, c]) => `<span class="pf-legend"><span class="pf-legend-sw ${c}"></span>${l}</span>`)
        .join("");
      const presets = mapRegionPresets(ctx.cat.mapCoverage);
      const isDefaultVp = isDefaultWorldViewport(v.vp, ctx.cat.mapCoverage);
      body = `<div class="pf-map-canvas" data-map-mode="${mode}">
        <canvas aria-label="World map of patent offices. Use the office list in the sidebar for keyboard access." role="img"></canvas>
        <div class="pf-map-demo-anchor" data-demo="map-country-US" aria-hidden="true" hidden></div>
        <div class="pf-map-hud-tl">
          <select class="pf-hud-pill pf-hud-select" data-map="preset-select" aria-label="Zoom map to region">
            <option value="" hidden${!v.preset ? " selected" : ""}>Custom view</option>
            ${presets.map((p) => `<option value="${esc(p.id)}"${v.preset === p.id ? " selected" : ""}>${esc(p.displayName)}</option>`).join("")}
          </select>
          <button type="button" class="pf-hud-pill${v.preset === "europe" ? " on" : ""}" data-map="preset" data-v="europe" data-demo="map-zoom-europe" title="Zoom map to Europe">Europe</button>
          ${isDefaultVp ? "" : `<button type="button" class="pf-hud-pill" data-map="reset" data-demo="map-zoom-reset" title="Reset pan and zoom to World view">↺ Reset</button>`}
        </div>
        <div class="pf-map-hud-tr">${legend}</div>
        <div class="pf-map-hud-bl">
          <button type="button" class="pf-hud-zoom" data-map="zoom-out" title="Zoom out" aria-label="Zoom out" ${v.vp.zoom <= MIN_ZOOM + 0.01 ? "disabled" : ""}>−</button>
          <span class="pf-zoom-label" aria-live="polite">${v.vp.zoom.toFixed(1)}×</span>
          <button type="button" class="pf-hud-zoom" data-map="zoom-in" title="Zoom in" aria-label="Zoom in" ${v.vp.zoom >= MAX_ZOOM - 0.01 ? "disabled" : ""}>+</button>
        </div>
        <div class="pf-map-tip" hidden></div>
        <span class="pf-map-attr">Map: Natural Earth 110m</span>
      </div>`;
    }
    const mapTip = renderQuickTipIfActive(ctx, "map-click");
    if (mapTip) {
      body = `<div class="pf-qt-slot-map">${mapTip}</div>` + body;
    }
  }
  if (opts.embedded) {
    return `<div class="pf-map pf-map-embedded" data-map-card="${mode}">${body}</div>`;
  }
  return `<section class="pf-map" data-map-card="${mode}">
    <div class="pf-row pf-wrap pf-map-head">
      <button type="button" class="pf-map-toggle" data-act="toggle-open" data-v="${key}" aria-expanded="${open}" title="${open ? "Collapse" : "Expand"} interactive world map">
        <span class="pf-tri${open ? " open" : ""}" aria-hidden="true">▸</span> <span class="pf-globe">◍</span> <strong>World Map</strong></button>
      <span class="pf-sel-pill">${displayOffices(ctx).length} selected</span>
      ${excludedPill(ctx)}
      ${open ? "" : `<span class="pf-muted pf-small pf-right">${SUBTITLE[mode]}</span>`}
    </div>${body}</section>`;
}

// ---- Drawing (WorldMapCanvasView) -----------------------------------------------

function cssColor(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
function withAlpha(color: string, a: number): string {
  const m = color.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const m3 = color.match(/^#([0-9a-f]{3})$/i);
  if (m3) return withAlpha("#" + [...m3[1]].map((c) => c + c).join(""), a);
  return color;
}
const ORANGE = "#f97316", TEAL = "#14b8a6", BLUE = "#3b82f6";

function palette() {
  const accent = cssColor("--accent", "#0f6b6e");
  const muted = cssColor("--text-muted", "#526063");
  const text = cssColor("--text", "#1c2426");
  const bg = cssColor("--surface", "#ffffff");
  return { accent, muted, text, bg };
}

function fill(st: CountryState, p: ReturnType<typeof palette>) {
  switch (st.kind) {
    case "included": return withAlpha(p.accent, 0.76);
    case "excluded": return withAlpha(ORANGE, 0.24);
    case "regional": return withAlpha(TEAL, 0.28);
    case "available": return withAlpha(p.muted, 0.24);
    default: return withAlpha(p.muted, 0.09);
  }
}
function stroke(st: CountryState, p: ReturnType<typeof palette>): [string, number, number[]] {
  switch (st.kind) {
    case "included": return [p.accent, 0.9, []];
    case "excluded": return [withAlpha(ORANGE, 0.85), 1.0, [3.5, 2]];
    case "regional": return [withAlpha(TEAL, 0.78), 0.85, [3, 2]];
    case "available": return [withAlpha(p.muted, 0.45), 0.6, []];
    default: return [withAlpha(p.muted, 0.22), 0.45, []];
  }
}
function microFill(st: CountryState, p: ReturnType<typeof palette>) {
  switch (st.kind) {
    case "included": return p.accent;
    case "excluded": return withAlpha(ORANGE, 0.55);
    case "regional": return withAlpha(TEAL, 0.72);
    case "available": return withAlpha(BLUE, 0.52);
    default: return withAlpha(p.muted, 0.32);
  }
}
function microStroke(st: CountryState, p: ReturnType<typeof palette>) {
  switch (st.kind) {
    case "included": return p.accent;
    case "excluded": return ORANGE;
    case "regional": return TEAL;
    case "available": return withAlpha(BLUE, 0.85);
    default: return withAlpha(p.muted, 0.55);
  }
}

function tracePath(g: CanvasRenderingContext2D, c: Country, v: Viewport, sz: Size, mc?: MapCoverageTable) {
  g.beginPath();
  for (const ring of c.polygons) {
    if (ring.length < 3) continue;
    const [x0, y0] = projectLonLat10(v, sz, ring[0][0], ring[0][1], mc);
    g.moveTo(x0, y0);
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = projectLonLat10(v, sz, ring[i][0], ring[i][1], mc);
      g.lineTo(x, y);
    }
    g.closePath();
  }
}

function draw(
  canvas: HTMLCanvasElement,
  v: Viewport,
  sz: Size,
  hovered: Country | undefined,
  states: Record<string, CountryState>,
  mc?: MapCoverageTable,
) {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(sz.w * dpr) || canvas.height !== Math.round(sz.h * dpr)) {
    canvas.width = Math.round(sz.w * dpr);
    canvas.height = Math.round(sz.h * dpr);
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const p = palette();
  const wb = worldBoundsMetrics(mc);
  g.clearRect(0, 0, sz.w, sz.h);
  g.fillStyle = withAlpha(p.accent, 0.035);
  g.fillRect(0, 0, sz.w, sz.h);
  g.setLineDash([]);
  // Graticule
  for (const lat of [-300, 0, 300, 600]) {
    const [x1, y] = projectLonLat10(v, sz, wb.minLon10, lat, mc);
    const [x2] = projectLonLat10(v, sz, wb.maxLon10, lat, mc);
    g.strokeStyle = withAlpha(p.muted, lat === 0 ? 0.16 : 0.08);
    g.lineWidth = 0.6;
    g.beginPath(); g.moveTo(x1, y); g.lineTo(x2, y); g.stroke();
  }
  for (const lon of [-1200, -600, 0, 600, 1200]) {
    const [x, y1] = projectLonLat10(v, sz, lon, wb.maxLat10, mc);
    const [, y2] = projectLonLat10(v, sz, lon, wb.minLat10, mc);
    g.strokeStyle = withAlpha(p.muted, lon === 0 ? 0.14 : 0.07);
    g.lineWidth = 0.5;
    g.beginPath(); g.moveTo(x, y1); g.lineTo(x, y2); g.stroke();
  }
  // Countries
  g.lineJoin = "round";
  for (const c of atlas!.countries) {
    const st = states[c.iso2];
    tracePath(g, c, v, sz, mc);
    g.fillStyle = fill(st, p);
    g.fill("evenodd");
    const [col, w, dash] = stroke(st, p);
    g.strokeStyle = col;
    g.lineWidth = w;
    g.setLineDash(dash);
    g.stroke();
  }
  g.setLineDash([]);
  // Update projected US demo anchor so automated capture can locate the canvas US centroid cleanly.
  const usAnchor = canvas.parentElement?.querySelector<HTMLElement>('[data-demo="map-country-US"]');
  if (usAnchor) {
    const [ux, uy] = projectLonLat10(v, sz, -985, 395, mc);
    const visible = ux >= 0 && ux <= sz.w && uy >= 0 && uy <= sz.h;
    usAnchor.hidden = !visible;
    if (visible) {
      usAnchor.style.left = `${ux.toFixed(1)}px`;
      usAnchor.style.top = `${uy.toFixed(1)}px`;
    }
  }
  // Micro-markers
  const r = mapMicroRadius(v);
  for (const c of atlas!.countries) {
    if (!c.isMicroMarker) continue;
    const [x, y] = projectLonLat10(v, sz, c.labelPoint[0], c.labelPoint[1], mc);
    if (x < -12 || x > sz.w + 12 || y < -12 || y > sz.h + 12) continue;
    const st = states[c.iso2];
    g.fillStyle = withAlpha(p.bg, 0.88);
    g.beginPath(); g.arc(x, y, r + 1.2, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = microFill(st, p); g.fill();
    g.strokeStyle = microStroke(st, p); g.lineWidth = 1; g.stroke();
  }
  // Hover highlight
  if (hovered) {
    tracePath(g, hovered, v, sz, mc);
    g.fillStyle = withAlpha(p.text, 0.08);
    g.fill("evenodd");
    g.strokeStyle = withAlpha(p.text, 0.9);
    g.lineWidth = 2;
    g.lineCap = "round";
    g.stroke();
    if (hovered.isMicroMarker) {
      const [x, y] = projectLonLat10(v, sz, hovered.labelPoint[0], hovered.labelPoint[1], mc);
      g.beginPath(); g.arc(x, y, r + 2.5, 0, Math.PI * 2);
      g.strokeStyle = withAlpha(p.text, 0.92); g.lineWidth = 2; g.stroke();
    }
  }
}

// ---- Hover card (WorldMapTooltipCard) -----------------------------------------------

const CARD_H = 224;

function statusOf(st: CountryState, mc?: MapCoverageTable): [string, string] {
  switch (st.kind) {
    case "included": return ["Included", "inc"];
    case "excluded": return ["Excluded", "exc"];
    case "regional": return [`Covered by ${st.offices.map((o) => fmtRegional(o, mc)).join(" + ")}`, "reg"];
    case "available": return ["Available · Click to Add", "ava"];
    default: return ["Not Bundled", "uns"];
  }
}

export function membershipSummary(
  code: string,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): string | undefined {
  return regionalMembershipSummary(code, epMembership, epGrantDate, mapCoverage);
}

function translationSummary(ctx: Ctx, code: string): string {
  const info = ctx.cat.sources[code];
  const lang = (info.translationLanguage ?? "").trim() || "Local language";
  switch (info.translationRequired) {
    case "required": return `Translation required (${lang}, ${info.translationScope === "claimsOnly" ? "Claims" : "Full"})`;
    case "conditional": return `Conditional translation (${lang}, ${info.translationScope === "claimsOnly" ? "Claims" : "Conditional"})`;
    case "englishAccepted": return "No translation (English accepted)";
    default: return "No translation (English)";
  }
}

function attorneySummary(ctx: Ctx, code: string): string {
  const has = !!ctx.cat.attorneyDefaults[code];
  if (ctx.s.attorney || ctx.s.translation) return has ? "Attorney & translation defaults active" : "Using fallback attorney & translation rates";
  return has ? "Attorney & translation defaults available" : "Official schedule bundled (fallback attorney rates)";
}

const GRACE_LABEL: Record<string, string> = { broad: "Broad", conditionalDeclaration: "Declaration Required" };

function pctAndGrace(ctx: Ctx, code: string): string {
  const info = ctx.cat.sources[code] as unknown as { pctNationalPhaseMonths?: number };
  const pct = NON_PCT.includes(code)
    ? "Non-PCT (Direct / Paris)"
    : CLOSED_PCT.includes(code)
      ? "PCT via EP regional phase"
      : (info.pctNationalPhaseMonths ?? 0) > 0
        ? `PCT ${info.pctNationalPhaseMonths}m`
        : "Direct filing";
  const g = (ctx.cat.graceRules as { office?: string; months?: number; category?: string }[]).find((r) => r.office === code);
  if (!g) return pct;
  const label = GRACE_LABEL[g.category ?? ""] ?? "Narrow Exceptions Only";
  return `${pct} · ${(g.months ?? 0) > 0 ? `Grace Period ${g.months}m (${label})` : `Grace Period: ${label}`}`;
}

function hintText(mode: MapMode, st: CountryState, supported: boolean): [string, string] {
  const sym = { included: "⊖", excluded: "⊕", available: "⊕", regional: supported ? "⊕" : "ⓘ", unsupported: "ⓘ" }[st.kind];
  const fees: Record<string, string> = {
    included: "Click to exclude from total",
    excluded: "Click to include in total",
    available: "Click to add to estimate",
    regional: supported ? "Click to add national office to estimate" : "Covered via regional office",
    unsupported: "Not available in bundled fee schedules",
  };
  const tl: Record<string, string> = {
    included: "Click to exclude from timeline & total",
    excluded: "Click to include in timeline & total",
    available: "Click to add to project",
    regional: supported ? "Click to add national office to project" : "Covered via regional office",
    unsupported: "Not available in bundled deadline rules",
  };
  return [sym, (mode === "fees" ? fees : tl)[st.kind]];
}

function tipHTML(ctx: Ctx, mode: MapMode, c: Country, st: CountryState): string {
  const code = c.iso2.toUpperCase();
  const supported = !!ctx.cat.sources[code] && supportedSet(ctx).has(code);
  const [status, cls] = statusOf(st, ctx.cat.mapCoverage);
  const member = membershipSummary(code, ctx.cat.epMembership, grantDate(ctx.s), ctx.cat.mapCoverage);
  let details = "";
  if (mode === "fees") {
    const plan = ctx.plan;
    let summary = plan?.officeTotals.find((t) => t.office === code);
    if (!summary && plan && st.kind === "regional")
      for (const reg of st.offices) {
        const target = reg === "EP-UP" ? "EP" : reg;
        summary = plan.officeTotals.find((t) => t.office === target || t.office === reg);
        if (summary) break;
      }
    if (plan && summary) {
      const native = formatMinor(summary.nativeTotalMinor, summary.currency, summary.minorUnitsPerMajor);
      const amount =
        summary.currency !== plan.targetCurrency && summary.convertedTotalMinor !== undefined
          ? `${formatMinor(summary.convertedTotalMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)} (${native})`
          : native;
      details += `<div class="pf-tip-row"><span class="pf-tip-k">${summary.office !== code ? `${esc(summary.office)} estimate` : "Estimate"}:</span> <strong>${esc(amount)}</strong></div>`;
      const k = summary.kindSubtotalsNative;
      if (k.attorney > 0 || k.translation > 0)
        details += `<div class="pf-tip-sub">Official fees: ${esc(formatMinor(k.official, summary.currency, summary.minorUnitsPerMajor))} (incl. attorney/translation)</div>`;
    } else if (st.kind === "excluded") details += `<div class="pf-tip-exc">Excluded from current total</div>`;
    if (supported) details += `<div class="pf-tip-sub">文 ${esc(translationSummary(ctx, code))}</div><div class="pf-tip-sub">◫ ${esc(attorneySummary(ctx, code))}</div>`;
    else details += `<div class="pf-tip-sub">No bundled official fee schedule for ${esc(code)}.</div>`;
  } else {
    const ms = ctx.dl?.milestones ?? [];
    const targets = st.kind === "included" ? [code] : st.kind === "regional" ? st.offices.map((o) => (o === "EP-UP" ? "EP" : o)) : [];
    const matching = ms.filter((m) => targets.includes(m.office)).sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));
    const future = matching.filter((m) => !m.isPastDue);
    const upcoming = (future.length ? future : matching).slice(0, 2);
    if (upcoming.length) {
      const head = st.kind === "regional" ? `Next ${fmtRegional(st.offices[0], ctx.cat.mapCoverage)} deadline:` : "Next deadlines:";
      details += `<div class="pf-tip-k">${esc(head)}</div>${upcoming.map((m) => `<div class="pf-tip-sub"><strong>${esc(prettyDate(m.date))}</strong> ${esc(m.title)}</div>`).join("")}`;
    } else if (st.kind === "excluded") details += `<div class="pf-tip-exc">Excluded from estimate &amp; timeline</div>`;
    if (supported) details += `<div class="pf-tip-sub">◷ ${esc(pctAndGrace(ctx, code))}</div><div class="pf-tip-sub">文 ${esc(translationSummary(ctx, code))}</div>`;
    else details += `<div class="pf-tip-sub">No bundled deadline schedule for ${esc(code)}.</div>`;
  }
  const [sym, hint] = hintText(mode, st, supported);
  return `<div class="pf-tip-head"><strong>${esc(c.name)}</strong> <code>${esc(code)}</code></div>
    <span class="pf-tip-status ${cls}">${esc(status)}</span>
    ${member ? `<div class="pf-tip-member">${esc(member)}</div>` : ""}
    <hr/>${details}
    <div class="pf-tip-hint ${cls}"><span>${sym}</span> ${esc(hint)}</div>`;
}

function clampedOrigin(x: number, y: number, sz: Size): [number, number] {
  const pad = 8, gap = 14;
  const CARD_W = Math.min(276, sz.w - 16);
  const rawX = x + gap + CARD_W + pad <= sz.w ? x + gap : x - CARD_W - gap;
  const cx = Math.min(Math.max(pad, sz.w - CARD_W - pad), Math.max(pad, rawX));
  const rawY = y + 10 + CARD_H + pad <= sz.h ? y + 10 : y - CARD_H - 10;
  const cy = Math.min(Math.max(pad, sz.h - CARD_H - pad), Math.max(pad, rawY));
  return [cx, cy];
}

// ---- Mounting & interaction -----------------------------------------------------------

export interface MapActions {
  /** Applies a country click (FeesPlannerModel semantics) and re-renders. */
  countryClick(code: string, state: CountryState): void;
  /** Re-renders the page (controls changed). */
  rerender(): void;
}

const observers: { disconnect(): void }[] = [];

/** Wires up any rendered map card; call after every render. */
export function mountMaps(getCtx: () => Ctx, actions: MapActions) {
  while (observers.length) observers.pop()!.disconnect();
  if (!atlas) return;
  document.querySelectorAll<HTMLElement>(".pf-map-canvas").forEach((wrap) => {
    const mode = wrap.dataset.mapMode as MapMode;
    const canvas = wrap.querySelector("canvas")!;
    const tip = wrap.querySelector<HTMLElement>(".pf-map-tip")!;
    const state = view[mode];
    let size: Size = { w: wrap.clientWidth || lastSize.w, h: CANVAS_HEIGHT };
    let hovered: Country | undefined;
    let states: Record<string, CountryState> = {};
    const pointers = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; vp: Viewport } | undefined;
    let dragging = false;
    let pinch: { dist: number; zoom: number } | undefined;
    let armed: Country | undefined;
    const computeStates = () => {
      const ctx = getCtx();
      states = {};
      for (const c of atlas!.countries) states[c.iso2] = resolveState(ctx, c.iso2.toUpperCase());
    };
    computeStates();
    const mc = () => getCtx().cat.mapCoverage;
    const redraw = () => draw(canvas, state.vp, size, dragging ? undefined : hovered, states, mc());
    const afterReset = () => {
      tip.hidden = true;
      updateControls(wrap, mode, mc());
      redraw();
    };
    canvas.style.width = "100%";
    canvas.style.height = `${CANVAS_HEIGHT}px`;

    const setSize = () => {
      const w = wrap.clientWidth;
      if (!w || (w === size.w && canvas.width)) return;
      size = { w, h: CANVAS_HEIGHT };
      lastSize = size;
      state.vp = clampMapViewport(state.vp, size, mc());
      redraw();
    };
    const ro = new ResizeObserver(setSize);
    ro.observe(wrap);
    observers.push(ro);
    // Repaint (and resize if container width changed, e.g. fullscreen toggle) when theme or root class changes.
    const mo = new MutationObserver(() => {
      const w = wrap.clientWidth;
      if (w && w !== size.w) setSize();
      else redraw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    observers.push(mo);
    wrap.style.height = `${CANVAS_HEIGHT}px`;
    setSize();
    redraw();

    // Pointer: drag to pan (min 4px), click to toggle, two-finger pinch, trackpad pinch (ctrl+wheel).
    const local = (e: PointerEvent | WheelEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hideTip = () => {
      tip.hidden = true;
    };
    const showTip = (c: Country, x: number, y: number) => {
      tip.innerHTML = tipHTML(getCtx(), mode, c, states[c.iso2]);
      const [ox, oy] = clampedOrigin(x, y, size);
      tip.style.left = `${ox}px`;
      tip.style.top = `${oy}px`;
      tip.hidden = false;
    };
    const markManual = () => {
      if (state.preset !== null) {
        state.preset = null;
        updateControls(wrap, mode, mc(), afterReset);
      }
    };
    const hover = (x: number, y: number) => {
      const [lon, lat] = unprojectPoint(state.vp, size, x, y, mc());
      const c = hitTestAtlas(atlas!, lon, lat, mapHitTolerance10(state.vp, size, mc()));
      if (c !== hovered) {
        hovered = c;
        redraw();
      }
      if (c) showTip(c, x, y);
      else hideTip();
      canvas.style.cursor = dragging ? "grabbing" : "grab";
    };

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: state.vp.zoom };
        down = undefined;
        markManual();
        return;
      }
      down = { ...p, vp: { ...state.vp } };
      if (e.pointerType !== "mouse") hover(p.x, p.y);
    });
    canvas.addEventListener("pointermove", (e) => {
      const p = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch.dist > 0) {
          state.vp = zoomMapAt(state.vp, size, (a.x + b.x) / 2, (a.y + b.y) / 2, pinch.zoom * (d / pinch.dist), mc());
          updateControls(wrap, mode, mc(), afterReset);
          redraw();
        }
        return;
      }
      if (down) {
        const dx = p.x - down.x, dy = p.y - down.y;
        if (!dragging && Math.hypot(dx, dy) >= 4) {
          dragging = true;
          hovered = undefined;
          hideTip();
          canvas.style.cursor = "grabbing";
          markManual();
        }
        if (dragging) {
          const s = Math.max(1e-6, mapScaleOf(down.vp, size, mc()));
          state.vp = clampMapViewport({ cLon: down.vp.cLon - dx / s, cLat: down.vp.cLat + dy / s, zoom: down.vp.zoom }, size, mc());
          updateControls(wrap, mode, mc(), afterReset);
          redraw();
          return;
        }
      }
      if (e.pointerType === "mouse") hover(p.x, p.y);
    });
    const end = (e: PointerEvent) => {
      const wasPinch = !!pinch;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = undefined;
      if (e.type === "pointerup" && down && !dragging && !wasPinch) {
        const p = local(e);
        const [lon, lat] = unprojectPoint(state.vp, size, p.x, p.y, mc());
        const c = hitTestAtlas(atlas!, lon, lat, mapHitTolerance10(state.vp, size, mc()));
        if (c) {
          // On touch there is no hover: the first tap shows the card, a second tap on the same country acts.
          if (e.pointerType !== "mouse" && armed !== c) {
            armed = c;
            hovered = c;
            redraw();
            showTip(c, p.x, p.y);
            tip.insertAdjacentHTML("beforeend", `<div class="pf-tip-tap">Tap again to apply</div>`);
            down = undefined;
            return;
          }
          armed = undefined;
          down = undefined;
          const code = c.iso2.toUpperCase();
          actions.countryClick(code, states[c.iso2]);
          return;
        }
        armed = undefined;
        hideTip();
      }
      down = undefined;
      if (dragging) {
        dragging = false;
        canvas.style.cursor = "grab";
        redraw();
      }
    };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse" && !down) {
        hovered = undefined;
        hideTip();
        redraw();
      }
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        // Trackpad pinch arrives as ctrl+wheel; plain scrolling scrolls the page, as in the app.
        if (!e.ctrlKey) return;
        e.preventDefault();
        markManual();
        const p = local(e);
        state.vp = zoomMapAt(state.vp, size, p.x, p.y, state.vp.zoom * Math.exp(-e.deltaY * 0.01), mc());
        hideTip();
        updateControls(wrap, mode, mc(), afterReset);
        redraw();
      },
      { passive: false }
    );

    // Toolbar buttons
    const card = wrap.closest<HTMLElement>("[data-map-card]")!;
    card.querySelectorAll<HTMLSelectElement>('[data-map="preset-select"]').forEach((sel) =>
      sel.addEventListener("change", () => {
        const cov = mc();
        const id = sel.value;
        state.preset = id;
        const pr = mapRegionPresets(cov).find((p) => p.id === id);
        state.vp =
          id === "world"
            ? worldViewport(cov)
            : id === "selected"
              ? fitSelected(getCtx(), atlas!, size)
              : pr
                ? fitMapBBox(pr.bbox, size, cov)
                : worldViewport(cov);
        hideTip();
        updateControls(wrap, mode, cov, afterReset);
        redraw();
      }),
    );
    card.querySelectorAll<HTMLButtonElement>("button[data-map]").forEach((b) =>
      b.addEventListener("click", (ev) => {
        ev.preventDefault();
        const a = b.dataset.map;
        const cov = mc();
        if (a === "preset") {
          const id = b.dataset.v!;
          state.preset = id;
          const pr = mapRegionPresets(cov).find((p) => p.id === id);
          state.vp =
            id === "world"
              ? worldViewport(cov)
              : id === "selected"
                ? fitSelected(getCtx(), atlas!, size)
                : pr
                  ? fitMapBBox(pr.bbox, size, cov)
                  : worldViewport(cov);
        } else if (a === "zoom-in" || a === "zoom-out") {
          state.preset = null;
          state.vp = clampMapViewport(
            { ...state.vp, zoom: clampN(state.vp.zoom * (a === "zoom-in" ? 1.35 : 1 / 1.35), MIN_ZOOM, MAX_ZOOM) },
            size,
            cov,
          );
        } else if (a === "reset") {
          state.vp = worldViewport(cov);
          state.preset = "world";
        }
        hideTip();
        updateControls(wrap, mode, cov, afterReset);
        redraw();
      })
    );
  });
}

/** Refreshes the zoom label, button states, preset highlight and Reset View without re-rendering the canvas. */
function updateControls(wrap: HTMLElement, mode: MapMode, mc?: MapCoverageTable, onReset?: () => void) {
  const card = wrap.closest<HTMLElement>("[data-map-card]")!;
  const v = view[mode];
  card.querySelectorAll<HTMLButtonElement>('[data-map="preset"]').forEach((b) => b.classList.toggle("on", b.dataset.v === v.preset));
  const presetSel = card.querySelector<HTMLSelectElement>('[data-map="preset-select"]');
  if (presetSel) presetSel.value = v.preset ?? "";
  const label = card.querySelector(".pf-zoom-label");
  if (label) label.textContent = `${v.vp.zoom.toFixed(1)}×`;
  const zin = card.querySelector<HTMLButtonElement>('[data-map="zoom-in"]');
  const zout = card.querySelector<HTMLButtonElement>('[data-map="zoom-out"]');
  if (zin) zin.disabled = v.vp.zoom >= MAX_ZOOM - 0.01;
  if (zout) zout.disabled = v.vp.zoom <= MIN_ZOOM + 0.01;
  const controls = card.querySelector(".pf-map-hud-tl, .pf-map-controls");
  if (!controls) return;
  let reset = controls.querySelector<HTMLButtonElement>('[data-map="reset"]');
  if (isDefaultWorldViewport(v.vp, mc)) reset?.remove();
  else if (!reset) {
    reset = document.createElement("button");
    reset.type = "button";
    reset.className = controls.classList.contains("pf-map-hud-tl") ? "pf-hud-pill" : "pf-btn pf-right";
    reset.dataset.map = "reset";
    reset.dataset.demo = "map-zoom-reset";
    reset.title = "Reset pan and zoom to World view";
    reset.textContent = "↺ Reset";
    reset.addEventListener("click", () => {
      v.vp = worldViewport(mc);
      v.preset = "world";
      onReset?.();
    });
    controls.appendChild(reset);
  }
}

