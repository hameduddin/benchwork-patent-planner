// Pure WorldMap country state resolver, regional coverage engine, and lon10/lat10 viewport math
// backed strictly by `tables/map-coverage.json` and `tables/official-references.json` (zero hardcoded member lists).
// Port of PTService Interface/WorldMap.swift, Impl/WorldMapCoverageServiceImpl.swift & Impl/WorldMapViewportMathImpl.swift.

import { allowsUnitaryPatent, unitaryPatentStates, type EPMembershipData } from "./epMembership.ts";
import { reconcileEPStatesWithOfficesList } from "./scenarios.ts";
import type { MapCoverageTable, RegionalOfficeCoverage, WorldMapRegionPreset } from "./types.ts";

export type WorldMapBBox = [number, number, number, number];

export interface WorldMapAtlasCountry {
  iso2: string;
  name: string;
  region: string;
  bbox: WorldMapBBox;
  labelPoint: [number, number];
  polygons: [number, number][][];
  isMicroMarker: boolean;
}

export interface WorldMapAtlas {
  attribution: string;
  countries: WorldMapAtlasCountry[];
  byISO2: Record<string, WorldMapAtlasCountry>;
}

export type WorldMapCountryState =
  | { kind: "included" }
  | { kind: "excluded" }
  | { kind: "regional"; offices: string[] }
  | { kind: "available" }
  | { kind: "unsupported" };

export interface FeesCoverageCountryEntry {
  iso2: string;
  name: string;
  region: string;
  coveredBy: string[];
}

export interface FeesCoverageReport {
  selectedOffices: string[];
  epStates: string[];
  grantDate?: string;
  coveredCount: number;
  countries: FeesCoverageCountryEntry[];
}

export interface WorldMapViewport {
  cLon: number;
  cLat: number;
  zoom: number;
}

export interface WorldMapSize {
  w: number;
  h: number;
}

export const WORLD_MAP_MIN_ZOOM = 1;
export const WORLD_MAP_MAX_ZOOM = 12;

let _activeMapCoverage: MapCoverageTable | undefined;

/** Hydrates active map coverage table from `tables/map-coverage.json` (called by `loadEngineData`). */
export function configureMapCoverageTable(table: MapCoverageTable): void {
  _activeMapCoverage = table;
}

export function activeMapCoverageTable(): MapCoverageTable | undefined {
  return _activeMapCoverage;
}

function requireMapCoverage(table?: MapCoverageTable): MapCoverageTable {
  const resolved = table ?? _activeMapCoverage;
  if (!resolved) {
    throw new Error("tables/map-coverage.json not loaded; call loadEngineData() or pass mapCoverage");
  }
  return resolved;
}

function normalize(raw: string): string {
  return raw.trim().toUpperCase();
}

export function regionalOfficeEntry(
  code: string,
  mapCoverage?: MapCoverageTable,
): RegionalOfficeCoverage | undefined {
  const table = requireMapCoverage(mapCoverage);
  const key = normalize(code);
  return table.regionalOffices.find((o) => normalize(o.code) === key);
}

export function formatRegionalCode(code: string, mapCoverage?: MapCoverageTable): string {
  const key = normalize(code);
  const table = mapCoverage ?? _activeMapCoverage;
  const entry = table?.regionalOffices.find((o) => normalize(o.code) === key);
  return entry?.displayCode ?? (key === "EP-UP" ? "EP (UP)" : key);
}

/** Member ISO-2 states for a regional office (`EP`, `EP-UP`, `EA`, `AP`, `OA`), date-aware for `EP-UP`. */
export function memberStatesForRegionalOffice(
  office: string,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): string[] {
  const code = normalize(office);
  const table = requireMapCoverage(mapCoverage);
  if (code === "EP") {
    if (epMembership.contractingStates.size > 0) {
      return [...epMembership.contractingStates].sort();
    }
    return [...(regionalOfficeEntry("EP", table)?.members ?? [])].sort();
  }
  if (code === "EP-UP") {
    return [...unitaryPatentStates(epMembership, epGrantDate)].sort();
  }
  return [...(regionalOfficeEntry(code, table)?.members ?? [])];
}

/** Regional offices (`["EP","EP-UP","EA","AP","OA"]` order from `map-coverage.json`) covering `iso2`. */
export function regionalOfficesCovering(
  iso2: string,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): string[] {
  const code = normalize(iso2);
  const table = requireMapCoverage(mapCoverage);
  const out: string[] = [];
  for (const reg of table.regionalFallbackOrder) {
    const r = normalize(reg);
    if (r === "EP") {
      if (epMembership.contractingStates.has(code)) out.push("EP");
    } else if (r === "EP-UP") {
      if (unitaryPatentStates(epMembership, epGrantDate).has(code)) out.push("EP-UP");
    } else {
      const members = regionalOfficeEntry(r, table)?.members ?? [];
      if (members.includes(code)) out.push(r);
    }
  }
  return out;
}

export interface RegionalCoverageInput {
  selectedOffices: readonly string[];
  excludedOffices?: ReadonlySet<string> | readonly string[];
  epIsUP?: boolean;
  epGrantDate?: string;
  epStates?: readonly string[];
  epMembership: EPMembershipData;
  mapCoverage?: MapCoverageTable;
}

/**
 * Computes ISO-2 -> covering regional offices map matching Swift `WorldMapCoverageServiceImpl.regionalCoveredCountries`.
 * - `EP` with `epIsUP && allowsUnitaryPatent(epGrantDate)` covers `EP-UP` states (date-aware: excludes RO pre-2024-09-01)
 *   plus any reconciled `epStates` under `EP`.
 * - `EP` without UP covers all 40 EPC states (incl. `MD`) when `epStates` is empty, or `epStates` when specified.
 * - `EP-UP` covers date-aware Unitary Patent participating states.
 * - `EA`, `AP`, `OA` cover their exported member lists from `tables/map-coverage.json`.
 */
export function regionalCoveredCountries(input: RegionalCoverageInput): Record<string, string[]> {
  const table = requireMapCoverage(input.mapCoverage);
  const excludedSet = new Set(
    (input.excludedOffices ? [...input.excludedOffices] : []).map(normalize).filter((o) => o.length > 0),
  );
  const activeSelected = input.selectedOffices
    .map(normalize)
    .filter((o) => o.length > 0 && !excludedSet.has(o));
  if (activeSelected.length === 0) return {};

  const activeSet = new Set(activeSelected);
  const normalizedEPStates = reconcileEPStatesWithOfficesList(activeSelected, input.epStates ?? []);
  const canonicalOrder = table.regionalFallbackOrder.map(normalize);

  const membersByActiveRegional: Record<string, string[]> = {};
  if (activeSet.has("EP")) {
    if (input.epIsUP && allowsUnitaryPatent(input.epGrantDate)) {
      membersByActiveRegional["EP-UP"] = [...unitaryPatentStates(input.epMembership, input.epGrantDate)].sort();
      if (normalizedEPStates.length > 0) {
        membersByActiveRegional["EP"] = normalizedEPStates;
      }
    } else {
      membersByActiveRegional["EP"] =
        normalizedEPStates.length === 0
          ? memberStatesForRegionalOffice("EP", input.epMembership, input.epGrantDate, table)
          : normalizedEPStates;
    }
  }
  if (activeSet.has("EP-UP")) {
    membersByActiveRegional["EP-UP"] = [...unitaryPatentStates(input.epMembership, input.epGrantDate)].sort();
  }
  for (const regional of canonicalOrder) {
    if (regional === "EP" || regional === "EP-UP" || !activeSet.has(regional)) continue;
    membersByActiveRegional[regional] = memberStatesForRegionalOffice(
      regional,
      input.epMembership,
      input.epGrantDate,
      table,
    );
  }

  const covered: Record<string, string[]> = {};
  for (const office of canonicalOrder) {
    const states = membersByActiveRegional[office];
    if (!states) continue;
    for (const st of states) {
      (covered[st] ??= []).push(office);
    }
  }
  return covered;
}

export interface ResolveCountryStateInput {
  iso2: string;
  selectedOffices: readonly string[];
  excludedOffices: ReadonlySet<string> | readonly string[];
  supportedOffices: ReadonlySet<string> | readonly string[];
  epIsUP: boolean;
  epGrantDate?: string;
  epStates?: readonly string[];
  epMembership: EPMembershipData;
  mapCoverage?: MapCoverageTable;
}

/** Resolves the display state of one country (`WorldMapCountryStateResolver.resolve`). */
export function resolveCountryState(input: ResolveCountryStateInput): WorldMapCountryState {
  const code = normalize(input.iso2);
  const selectedSet = new Set(input.selectedOffices.map(normalize).filter((o) => o.length > 0));
  const excludedSet = new Set([...input.excludedOffices].map(normalize).filter((o) => o.length > 0));
  const supportedSet = new Set([...input.supportedOffices].map(normalize).filter((o) => o.length > 0));

  if (selectedSet.has(code)) {
    return excludedSet.has(code) ? { kind: "excluded" } : { kind: "included" };
  }
  const regional = regionalCoveredCountries({
    selectedOffices: input.selectedOffices,
    excludedOffices: excludedSet,
    epIsUP: input.epIsUP,
    epGrantDate: input.epGrantDate,
    epStates: input.epStates,
    epMembership: input.epMembership,
    mapCoverage: input.mapCoverage,
  });
  if (regional[code]?.length) {
    return { kind: "regional", offices: regional[code] };
  }
  if (supportedSet.has(code)) {
    return { kind: "available" };
  }
  return { kind: "unsupported" };
}

/** Batch-resolves all countries in `atlas` (`WorldMapCountryStateResolver.resolveAll`). */
export function resolveAllCountryStates(
  atlas: WorldMapAtlas,
  input: Omit<ResolveCountryStateInput, "iso2">,
): Record<string, WorldMapCountryState> {
  const selectedSet = new Set(input.selectedOffices.map(normalize).filter((o) => o.length > 0));
  const excludedSet = new Set([...input.excludedOffices].map(normalize).filter((o) => o.length > 0));
  const supportedSet = new Set([...input.supportedOffices].map(normalize).filter((o) => o.length > 0));
  const regional = regionalCoveredCountries({
    selectedOffices: input.selectedOffices,
    excludedOffices: excludedSet,
    epIsUP: input.epIsUP,
    epGrantDate: input.epGrantDate,
    epStates: input.epStates,
    epMembership: input.epMembership,
    mapCoverage: input.mapCoverage,
  });

  const out: Record<string, WorldMapCountryState> = {};
  for (const c of atlas.countries) {
    const code = normalize(c.iso2);
    if (selectedSet.has(code)) {
      out[c.iso2] = excludedSet.has(code) ? { kind: "excluded" } : { kind: "included" };
    } else if (regional[code]?.length) {
      out[c.iso2] = { kind: "regional", offices: regional[code] };
    } else if (supportedSet.has(code)) {
      out[c.iso2] = { kind: "available" };
    } else {
      out[c.iso2] = { kind: "unsupported" };
    }
  }
  return out;
}

/**
 * Computes effective geographic coverage across direct national filings and regional offices (`EP`, `EP-UP`, `EA`, `AP`, `OA`).
 * Exact port of Swift `WorldMapCoverageServiceImpl.coverageReport` used by `pt fees coverage --json`.
 */
export function buildCoverageReport(options: {
  atlas: WorldMapAtlas;
  offices: readonly string[];
  epStates?: readonly string[];
  excludedOffices?: ReadonlySet<string> | readonly string[];
  epIsUP?: boolean;
  grantDate?: string;
  epMembership: EPMembershipData;
  mapCoverage?: MapCoverageTable;
}): FeesCoverageReport {
  const normalizedOffices = options.offices.map(normalize).filter((o) => o.length > 0);
  const normalizedEPStates = reconcileEPStatesWithOfficesList(normalizedOffices, options.epStates ?? []);
  const excludedSet = new Set(
    (options.excludedOffices ? [...options.excludedOffices] : []).map(normalize).filter((o) => o.length > 0),
  );
  const activeDirectSet = new Set(normalizedOffices.filter((o) => !excludedSet.has(o)));
  const regional = regionalCoveredCountries({
    selectedOffices: normalizedOffices,
    excludedOffices: excludedSet,
    epIsUP: options.epIsUP ?? false,
    epGrantDate: options.grantDate,
    epStates: normalizedEPStates,
    epMembership: options.epMembership,
    mapCoverage: options.mapCoverage,
  });

  const countries: FeesCoverageCountryEntry[] = [];
  for (const country of options.atlas.countries) {
    const iso = normalize(country.iso2);
    const sources: string[] = [];
    if (activeDirectSet.has(iso)) sources.push(iso);
    const regSources = regional[iso];
    if (regSources) {
      for (const reg of regSources) {
        if (!sources.includes(reg)) sources.push(reg);
      }
    }
    if (sources.length > 0) {
      countries.push({
        iso2: iso,
        name: country.name,
        region: country.region,
        coveredBy: sources,
      });
    }
  }
  countries.sort((a, b) => (a.iso2 < b.iso2 ? -1 : a.iso2 > b.iso2 ? 1 : 0));

  const report: FeesCoverageReport = {
    selectedOffices: normalizedOffices,
    epStates: normalizedEPStates,
    coveredCount: countries.length,
    countries,
  };
  if (options.grantDate !== undefined) report.grantDate = options.grantDate;
  return report;
}

/** Human-readable regional membership summary backed by `tables/map-coverage.json` labels + `epMembership`. */
export function regionalMembershipSummary(
  iso2: string,
  epMembership: EPMembershipData,
  epGrantDate?: string,
  mapCoverage?: MapCoverageTable,
): string | undefined {
  const table = requireMapCoverage(mapCoverage);
  const norm = normalize(iso2);
  const offices = regionalOfficesCovering(norm, epMembership, epGrantDate, table);
  const isExtVal = epMembership.extensionAndValidationStates.has(norm);
  if (offices.length === 0 && !isExtVal) return undefined;

  const labelFor = (code: string, fallback: string) => regionalOfficeEntry(code, table)?.memberLabel ?? fallback;
  const labels: string[] = [];
  const hasEP = offices.includes("EP");
  const hasUP = offices.includes("EP-UP");
  if (hasEP && hasUP) {
    labels.push(`${labelFor("EP", "EPO Member")} \u00B7 ${labelFor("EP-UP", "Unitary Patent Participating")}`);
  } else if (hasEP) {
    labels.push(labelFor("EP", "EPO Member"));
  } else if (hasUP) {
    labels.push(labelFor("EP-UP", "Unitary Patent Participating"));
  }
  if (isExtVal) labels.push("EPO Extension / Validation State");
  for (const code of table.regionalFallbackOrder) {
    const r = normalize(code);
    if (r === "EP" || r === "EP-UP" || !offices.includes(r)) continue;
    const lbl = regionalOfficeEntry(r, table)?.memberLabel;
    if (lbl) labels.push(lbl);
  }
  return labels.length > 0 ? labels.join(" \u00B7 ") : undefined;
}

// ---------------------------------------------------------------------------
// WorldMapViewportMath (equirectangular projection in integer lon10 / lat10)

export interface WorldBoundsMetrics {
  minLon10: number;
  minLat10: number;
  maxLon10: number;
  maxLat10: number;
  width10: number;
  height10: number;
  centerLon10: number;
  centerLat10: number;
}

export function worldBoundsMetrics(mapCoverage?: MapCoverageTable): WorldBoundsMetrics {
  const [minLon10, minLat10, maxLon10, maxLat10] = requireMapCoverage(mapCoverage).worldBounds;
  return {
    minLon10,
    minLat10,
    maxLon10,
    maxLat10,
    width10: maxLon10 - minLon10,
    height10: maxLat10 - minLat10,
    centerLon10: (minLon10 + maxLon10) / 2,
    centerLat10: (minLat10 + maxLat10) / 2,
  };
}

export function defaultWorldViewport(mapCoverage?: MapCoverageTable): WorldMapViewport {
  const b = worldBoundsMetrics(mapCoverage);
  return { cLon: b.centerLon10, cLat: b.centerLat10, zoom: 1 };
}

export function mapRegionPresets(mapCoverage?: MapCoverageTable): readonly WorldMapRegionPreset[] {
  return requireMapCoverage(mapCoverage).regionPresets;
}

const clampN = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function mapBaseScale(sz: WorldMapSize, mapCoverage?: MapCoverageTable): number {
  const b = worldBoundsMetrics(mapCoverage);
  return sz.w > 0 && sz.h > 0 ? Math.min(sz.w / b.width10, sz.h / b.height10) : 0.2;
}

export function mapScaleOf(v: WorldMapViewport, sz: WorldMapSize, mapCoverage?: MapCoverageTable): number {
  return mapBaseScale(sz, mapCoverage) * v.zoom;
}

export function projectLonLat10(
  v: WorldMapViewport,
  sz: WorldMapSize,
  lon10: number,
  lat10: number,
  mapCoverage?: MapCoverageTable,
): [number, number] {
  const s = mapScaleOf(v, sz, mapCoverage);
  return [sz.w / 2 + (lon10 - v.cLon) * s, sz.h / 2 - (lat10 - v.cLat) * s];
}

export function unprojectPoint(
  v: WorldMapViewport,
  sz: WorldMapSize,
  x: number,
  y: number,
  mapCoverage?: MapCoverageTable,
): [number, number] {
  const s = Math.max(1e-6, mapScaleOf(v, sz, mapCoverage));
  return [Math.round(v.cLon + (x - sz.w / 2) / s), Math.round(v.cLat - (y - sz.h / 2) / s)];
}

export function mapMicroRadius(v: WorldMapViewport): number {
  return Math.min(6.5, Math.max(3.6, 3.2 + Math.sqrt(Math.max(0, v.zoom)) * 0.95));
}

export function mapHitTolerance10(v: WorldMapViewport, sz: WorldMapSize, mapCoverage?: MapCoverageTable): number {
  const s = Math.max(1e-6, mapScaleOf(v, sz, mapCoverage));
  return clampN(Math.round((mapMicroRadius(v) + 2.5) / s), 5, 30);
}

export function clampMapViewport(
  v: WorldMapViewport,
  sz: WorldMapSize,
  mapCoverage?: MapCoverageTable,
): WorldMapViewport {
  const b = worldBoundsMetrics(mapCoverage);
  const z = clampN(v.zoom, WORLD_MAP_MIN_ZOOM, WORLD_MAP_MAX_ZOOM);
  if (!(sz.w > 0 && sz.h > 0)) {
    return {
      cLon: clampN(v.cLon, b.minLon10, b.maxLon10),
      cLat: clampN(v.cLat, b.minLat10, b.maxLat10),
      zoom: z,
    };
  }
  const s = mapBaseScale(sz, mapCoverage) * z;
  const hLon = sz.w / 2 / Math.max(1e-6, s);
  const hLat = sz.h / 2 / Math.max(1e-6, s);
  const cLon = hLon >= b.width10 / 2 ? b.centerLon10 : clampN(v.cLon, b.minLon10 + hLon, b.maxLon10 - hLon);
  const cLat = hLat >= b.height10 / 2 ? b.centerLat10 : clampN(v.cLat, b.minLat10 + hLat, b.maxLat10 - hLat);
  return { cLon, cLat, zoom: z };
}

export function zoomMapAt(
  v: WorldMapViewport,
  sz: WorldMapSize,
  x: number,
  y: number,
  zoom: number,
  mapCoverage?: MapCoverageTable,
): WorldMapViewport {
  const s1 = Math.max(1e-6, mapScaleOf(v, sz, mapCoverage));
  const lon = v.cLon + (x - sz.w / 2) / s1;
  const lat = v.cLat - (y - sz.h / 2) / s1;
  const next = { ...v, zoom: clampN(zoom, WORLD_MAP_MIN_ZOOM, WORLD_MAP_MAX_ZOOM) };
  const s2 = Math.max(1e-6, mapScaleOf(next, sz, mapCoverage));
  return clampMapViewport(
    { cLon: lon - (x - sz.w / 2) / s2, cLat: lat + (y - sz.h / 2) / s2, zoom: next.zoom },
    sz,
    mapCoverage,
  );
}

export function isDefaultWorldViewport(v: WorldMapViewport, mapCoverage?: MapCoverageTable): boolean {
  const b = worldBoundsMetrics(mapCoverage);
  return Math.abs(v.zoom - 1) < 0.01 && Math.abs(v.cLon - b.centerLon10) < 1 && Math.abs(v.cLat - b.centerLat10) < 1;
}

export function fitMapBBox(
  bbox: WorldMapBBox,
  sz: WorldMapSize,
  mapCoverage?: MapCoverageTable,
): WorldMapViewport {
  const b = worldBoundsMetrics(mapCoverage);
  if (bbox[2] - bbox[0] >= b.width10 && bbox[3] - bbox[1] >= b.height10) {
    return defaultWorldViewport(mapCoverage);
  }
  if (!(sz.w > 0 && sz.h > 0)) return defaultWorldViewport(mapCoverage);
  const spanW = Math.max(80, bbox[2] - bbox[0]);
  const spanH = Math.max(60, bbox[3] - bbox[1]);
  const target = Math.min(sz.w / spanW, sz.h / spanH) * 0.9;
  const z = clampN(target / Math.max(1e-6, mapBaseScale(sz, mapCoverage)), WORLD_MAP_MIN_ZOOM, WORLD_MAP_MAX_ZOOM);
  return clampMapViewport({ cLon: (bbox[0] + bbox[2]) / 2, cLat: (bbox[1] + bbox[3]) / 2, zoom: z }, sz, mapCoverage);
}

export function fitSelectedOffices(options: {
  offices: readonly string[];
  epIsUP: boolean;
  epGrantDate?: string;
  atlas: WorldMapAtlas;
  size: WorldMapSize;
  epMembership: EPMembershipData;
  mapCoverage?: MapCoverageTable;
}): WorldMapViewport {
  const table = requireMapCoverage(options.mapCoverage);
  const wb = worldBoundsMetrics(table);
  const codes = new Set<string>();
  for (const raw of options.offices) {
    const o = normalize(raw);
    if (options.atlas.byISO2[o]) codes.add(o);
  }
  const cov = regionalCoveredCountries({
    selectedOffices: options.offices,
    epIsUP: options.epIsUP,
    epGrantDate: options.epGrantDate,
    epMembership: options.epMembership,
    mapCoverage: table,
  });
  for (const iso of Object.keys(cov)) {
    if (options.atlas.byISO2[iso]) codes.add(iso);
  }
  if (codes.size === 0) return defaultWorldViewport(table);
  let bbox: WorldMapBBox | undefined;
  for (const c of codes) {
    const x = options.atlas.byISO2[c].bbox;
    bbox = bbox
      ? [Math.min(bbox[0], x[0]), Math.min(bbox[1], x[1]), Math.max(bbox[2], x[2]), Math.max(bbox[3], x[3])]
      : [x[0], x[1], x[2], x[3]];
  }
  const pad = 60;
  const padded: WorldMapBBox = [
    Math.max(wb.minLon10, bbox![0] - pad),
    Math.max(wb.minLat10, bbox![1] - pad),
    Math.min(wb.maxLon10, bbox![2] + pad),
    Math.min(wb.maxLat10, bbox![3] + pad),
  ];
  return fitMapBBox(padded, options.size, table);
}

/** Integer ray-cast point-in-ring test (no division, matches `WorldMapImpl.pointInRing`). */
export function pointInRing10(lon10: number, lat10: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat10 !== yj > lat10) {
      const lhs = (lon10 - xi) * (yj - yi);
      const rhs = (lat10 - yi) * (xj - xi);
      if (yj - yi > 0 ? lhs < rhs : lhs > rhs) inside = !inside;
    }
  }
  return inside;
}

/** Integer hit-testing with micro-markers checked first, then smallest-bbox polygon match. */
export function hitTestAtlas(
  atlas: WorldMapAtlas,
  lon10: number,
  lat10: number,
  tolerance10: number,
): WorldMapAtlasCountry | undefined {
  const tolSq = tolerance10 * tolerance10;
  let micro: WorldMapAtlasCountry | undefined;
  let best = tolSq + 1;
  for (const c of atlas.countries) {
    if (!c.isMicroMarker) continue;
    const dx = lon10 - c.labelPoint[0];
    const dy = lat10 - c.labelPoint[1];
    const d = dx * dx + dy * dy;
    if (d <= tolSq && d < best) {
      best = d;
      micro = c;
    }
  }
  if (micro) return micro;
  let match: WorldMapAtlasCountry | undefined;
  let area = Infinity;
  for (const c of atlas.countries) {
    const b = c.bbox;
    if (lon10 < b[0] || lon10 > b[2] || lat10 < b[1] || lat10 > b[3]) continue;
    if (c.polygons.some((r) => r.length >= 3 && pointInRing10(lon10, lat10, r))) {
      const a = (b[2] - b[0]) * (b[3] - b[1]);
      if (!match || a < area) {
        area = a;
        match = c;
      }
    }
  }
  return match;
}

export const WorldMapCountryStateResolver = {
  resolve: resolveCountryState,
  resolveAll: resolveAllCountryStates,
  regionalCoveredCountries,
  regionalOfficesCovering,
  coverageReport: buildCoverageReport,
  regionalMembershipSummary,
  formatRegionalCode,
} as const;

export const WorldMapViewportMath = {
  worldBoundsMetrics,
  defaultWorldViewport,
  regionPresets: mapRegionPresets,
  baseScale: mapBaseScale,
  scaleOf: mapScaleOf,
  project: projectLonLat10,
  unproject: unprojectPoint,
  microRadius: mapMicroRadius,
  hitTolerance10: mapHitTolerance10,
  clamp: clampMapViewport,
  zoomAt: zoomMapAt,
  isDefaultWorld: isDefaultWorldViewport,
  fitBBox: fitMapBBox,
  fitSelected: fitSelectedOffices,
  pointInRing: pointInRing10,
  hitTest: hitTestAtlas,
} as const;
