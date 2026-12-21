// Declarative fee-rules evaluation and filing-route helpers.
// Port of PTFees Impl/FeeRuleEvaluatorImpl.swift and the parts of Impl/FilingRouteAdjusterImpl.swift the service
// path uses (normalizeISA, woISAVariables, closed/non-PCT office sets, deadlineRouteNotes). The legacy hard-coded
// per-office `adjustLines` is not ported: the service always supplies the fee-rules table, which replaces it.

import { FeeTrigger } from "./feeEngine.ts";
import type {
  FeeFilingRoute,
  FeeLifecycleStage,
  FeeLine,
  FeeRule,
  FeeRulesTable,
  OfficePresetDefinition,
  PCTReceivingOfficeOption,
  PresetsTable,
} from "./types.ts";

const _closedDirectPCTOffices: string[] = [];
const _nonPCTOffices: string[] = [];
const _officePresets: OfficePresetDefinition[] = [];
const _receivingOffices: PCTReceivingOfficeOption[] = [];
let _activePresets: PresetsTable | undefined;

/** EPC states closed to direct PCT national phase entry (hydrated from `tables/presets.json`). */
export const closedDirectPCTOffices: readonly string[] = _closedDirectPCTOffices;
/** Bundled offices that are not PCT Contracting States (hydrated from `tables/presets.json`). */
export const nonPCTOffices: readonly string[] = _nonPCTOffices;
/** Canonical office preset bundles (hydrated from `tables/presets.json`). */
export const officePresetsList: readonly OfficePresetDefinition[] = _officePresets;
/** Canonical PCT receiving office options (hydrated from `tables/presets.json`). */
export const receivingOfficesList: readonly PCTReceivingOfficeOption[] = _receivingOffices;

/** Hydrates canonical route sets, presets, and WIPO URLs from the exported `tables/presets.json` table. */
export function configureRouteSetsFromPresets(presets: PresetsTable): void {
  _activePresets = presets;
  _closedDirectPCTOffices.splice(
    0,
    _closedDirectPCTOffices.length,
    ...presets.closedDirectPCTOffices.map((o) => o.trim().toUpperCase()),
  );
  _nonPCTOffices.splice(0, _nonPCTOffices.length, ...presets.nonPCTOffices.map((o) => o.trim().toUpperCase()));
  _officePresets.splice(0, _officePresets.length, ...presets.officePresets);
  _receivingOffices.splice(0, _receivingOffices.length, ...presets.receivingOffices);
}

export function activePresetsTable(): PresetsTable | undefined {
  return _activePresets;
}

export function closedDirectPCTOfficesFrom(presets?: PresetsTable): readonly string[] {
  return presets ? presets.closedDirectPCTOffices : closedDirectPCTOffices;
}

export function nonPCTOfficesFrom(presets?: PresetsTable): readonly string[] {
  return presets ? presets.nonPCTOffices : nonPCTOffices;
}

/** True when `office` cannot enter a direct PCT national phase (closed direct PCT or non-PCT jurisdiction). */
export function isDirectOnlyOffice(office: string, presets?: PresetsTable): boolean {
  const code = office.trim().toUpperCase();
  return closedDirectPCTOfficesFrom(presets).includes(code) || nonPCTOfficesFrom(presets).includes(code);
}

/** True when `office` on `route` supports an optional § 43 PatG pre-examination search request (DE direct only). */
export function offersSearchRequestForRoute(office: string, route: FeeFilingRoute): boolean {
  return office.trim().toUpperCase() === "DE" && route === "direct";
}

/** Canonical WIPO PCT National Phase Time Limits URL from `tables/presets.json`. */
export function wipoPCTTimeLimitsURL(presets?: PresetsTable): string {
  return (presets ?? _activePresets)?.wipoPCTTimeLimitsURL ?? "";
}

/** Canonical WIPO PCT Applicant's Guide national-chapter URL for PCT contracting states from `tables/presets.json`. */
export function wipoNationalChapterURL(office: string, presets?: PresetsTable): string | undefined {
  const table = presets ?? _activePresets;
  const code = office.trim().toUpperCase();
  if (!table || code.length === 0 || code.startsWith("WO.") || code === "EP-UP") return undefined;
  if (nonPCTOfficesFrom(table).includes(code)) return undefined;
  const template = table.wipoNationalChapterURLTemplate;
  if (!template) return undefined;
  return template.replaceAll("{office}", code);
}

/** Parses a preset slug or display name (`"europe"`, `"north-america"`, `"North America"`, `"latam"`, `"non-pct"`). */
export function parseOfficePreset(raw: string, presets?: PresetsTable): OfficePresetDefinition | undefined {
  const table = presets ?? _activePresets;
  if (!table) return undefined;
  const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const needle = norm(raw);
  if (needle.length === 0) return undefined;
  return table.officePresets.find((p) => norm(p.id) === needle || norm(p.name) === needle);
}

export function officePresetMenuLabel(preset: OfficePresetDefinition): string {
  return preset.offices.length === 0 ? preset.name : `${preset.name} (${preset.offices.join(", ")})`;
}

const STAGES: readonly string[] = [
  "firstFiling",
  "nationalPhase",
  "examination",
  "grant",
  "maintenance",
  "postGrantRemedy",
];

export function asStage(raw: string | undefined): FeeLifecycleStage | undefined {
  return raw !== undefined && STAGES.includes(raw) ? (raw as FeeLifecycleStage) : undefined;
}

export function normalizeISA(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim().toUpperCase();
  if (t.length === 0 || t === "NONE" || t === "AUTO") return undefined;
  return t;
}

export interface WOISAResolution {
  variables: Record<string, number>;
  unpricedItemID?: string;
  note?: string;
}

/**
 * Resolves `isa*` flags for a PCT Receiving Office (`WO.*`) schedule.
 * Never silently misprices an unbundled ISA as another authority, and never silently charges
 * `ISA/EP` at `WO.IB` when no ISA was selected (H8).
 */
export function woISAResolution(office: string, pctISA: string | undefined): WOISAResolution {
  const isa = normalizeISA(pctISA);
  const none: Record<string, number> = {
    isaCA: 0,
    isaEP: 0,
    isaUS: 0,
    isaKR: 0,
    isaAU: 0,
    isaJP: 0,
    isaSG: 0,
  };
  const only = (key: string): Record<string, number> => ({ ...none, [key]: 1 });
  switch (office) {
    case "WO.CA":
      if (isa === undefined || isa === "CA") {
        return { variables: only("isaCA") };
      }
      return {
        variables: none,
        unpricedItemID: `wo.ca.search${isa}`,
        note: `WO.CA: Search fee for ISA/${isa} is not bundled in the WO.CA schedule (bundled search fee: CA); international search fee omitted.`,
      };
    case "WO.EP":
      if (isa === undefined || isa === "EP") {
        return { variables: only("isaEP") };
      }
      return {
        variables: none,
        unpricedItemID: `wo.ep.search${isa}`,
        note: `WO.EP: Search fee for ISA/${isa} is not bundled in the WO.EP schedule (bundled search fee: EP); international search fee omitted.`,
      };
    case "WO.US":
      switch (isa) {
        case undefined:
        case "US":
          return { variables: only("isaUS") };
        case "EP":
          return { variables: only("isaEP") };
        case "KR":
          return { variables: only("isaKR") };
        case "AU":
          return { variables: only("isaAU") };
        case "JP":
          return { variables: only("isaJP") };
        case "SG":
          return { variables: only("isaSG") };
        default:
          return {
            variables: none,
            unpricedItemID: `wo.us.search${isa}`,
            note: `WO.US: Search fee for ISA/${isa} is not bundled in the WO.US schedule (bundled search fees: US, EP, KR, AU, JP, SG); international search fee omitted.`,
          };
      }
    case "WO.IB":
      if (isa === "US") return { variables: only("isaUS") };
      if (isa === "CA") return { variables: only("isaCA") };
      if (isa === "EP") return { variables: only("isaEP") };
      if (isa !== undefined) {
        return {
          variables: none,
          unpricedItemID: `wo.ib.search${isa}`,
          note: `WO.IB: Search fee for ISA/${isa} is not bundled in the WO.IB schedule (bundled search fees: EP, US, CA); international search fee omitted.`,
        };
      }
      return {
        variables: none,
        unpricedItemID: "wo.ib.search",
        note: "WO.IB: No International Searching Authority selected; select an ISA with a bundled RO/IB search fee (EP, US, or CA) to include the search fee (competence depends on applicant's state of nationality/residence).",
      };
    default:
      return { variables: {} };
  }
}

/** `isa*` flags for a PCT receiving-office (`WO.*`) schedule. */
export function woISAVariables(office: string, pctISA: string | undefined): Record<string, number> {
  return woISAResolution(office, pctISA).variables;
}

/** Effective route for `office`, honoring case-insensitive `officeRoutes` overrides. */
export function resolveRoute(
  office: string,
  defaultRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
): FeeFilingRoute {
  const code = office.trim().toUpperCase();
  for (const k of Object.keys(officeRoutes)) {
    if (k.trim().toUpperCase() === code) return officeRoutes[k];
  }
  return defaultRoute;
}

export function normalizeRouteMap(raw: Record<string, FeeFilingRoute>): Record<string, FeeFilingRoute> {
  const out: Record<string, FeeFilingRoute> = {};
  for (const k of Object.keys(raw)) {
    const clean = k.trim().toUpperCase();
    if (clean.length > 0) out[clean] = raw[k];
  }
  return out;
}

function matchesOffice(rule: FeeRule, office: string): boolean {
  const code = office.toUpperCase();
  if (rule.excludeOffices.includes(code)) return false;
  return rule.offices.includes("ALL") || rule.offices.includes(code);
}

function matchesRoute(ruleRoute: string, route: FeeFilingRoute): boolean {
  switch (ruleRoute) {
    case "any":
      return true;
    case "direct":
      return route === "direct";
    case "pctNationalPhase":
      return route === "pctNationalPhase";
    default:
      return false;
  }
}

export function matchesISA(only: string[], exclude: string[], isa: string | undefined): boolean {
  if (only.length > 0 && (isa === undefined || !only.includes(isa))) return false;
  if (exclude.length > 0 && isa !== undefined && exclude.includes(isa)) return false;
  return true;
}

function matchesEffectiveDate(rule: FeeRule, date: string): boolean {
  if (rule.effectiveFrom !== undefined && date < rule.effectiveFrom) return false;
  if (rule.effectiveBefore !== undefined && date >= rule.effectiveBefore) return false;
  return true;
}

function resolveAmount(amounts: Record<string, number>, entity: string): number | undefined {
  const get = (k: string): number | undefined =>
    Object.prototype.hasOwnProperty.call(amounts, k) ? amounts[k] : undefined;
  const exact = get(entity);
  if (exact !== undefined) return exact;
  const all = get("all");
  if (all !== undefined) return all;
  if (entity === "large" && get("standard") !== undefined) return get("standard");
  if (entity === "standard" && get("large") !== undefined) return get("large");
  return undefined;
}

/** Case-insensitive `*` glob matcher. */
export function matchesItemID(pattern: string | undefined, target: string): boolean {
  if (pattern === undefined || pattern.length === 0) return false;
  if (pattern === "*") return true;
  const p = Array.from(pattern.toLowerCase());
  const t = Array.from(target.toLowerCase());
  let pi = 0;
  let ti = 0;
  let starIdx: number | undefined;
  let matchIdx = 0;
  while (ti < t.length) {
    if (pi < p.length && p[pi] === t[ti]) {
      pi += 1;
      ti += 1;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== undefined) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

export function isClosedDirectPCT(
  office: string,
  route: FeeFilingRoute,
  table: FeeRulesTable | undefined,
): boolean {
  if (route !== "pctNationalPhase") return false;
  if (!table) return closedDirectPCTOffices.includes(office.trim().toUpperCase());
  return table.rules.some(
    (r) => r.enabled && r.action === "closed_direct_pct" && matchesOffice(r, office) && matchesRoute(r.route, route),
  );
}

/** Closed-direct-PCT warnings driven by `closed_direct_pct` rules. */
export function closedPCTWarnings(
  offices: string[],
  defaultRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
  table: FeeRulesTable,
): string[] {
  const routeMap = normalizeRouteMap(officeRoutes);
  const closedRules = table.rules.filter((r) => r.enabled && r.action === "closed_direct_pct");
  if (closedRules.length === 0) return [];
  let matched = 0;
  const noteByGroup = new Map<string, string[]>();
  const noteOrder: string[] = [];
  for (const office of offices) {
    const effRoute = Object.prototype.hasOwnProperty.call(routeMap, office) ? routeMap[office] : defaultRoute;
    if (effRoute !== "pctNationalPhase") continue;
    const rule = closedRules.find((r) => matchesOffice(r, office) && matchesRoute(r.route, effRoute));
    if (!rule) continue;
    matched += 1;
    const body = rule.note ?? "Office does not offer direct PCT national phase entry.";
    const group = noteByGroup.get(body);
    if (group === undefined) {
      noteOrder.push(body);
      noteByGroup.set(body, [office]);
    } else {
      group.push(office);
    }
  }
  if (matched === 0) return [];
  return noteOrder.map((body) => {
    const tag = (noteByGroup.get(body) ?? []).join(", ");
    const suffix = body.toLowerCase().includes("omitted")
      ? ""
      : ` National-phase and renewal fees for ${tag} are omitted in PCT mode and require EP regional validation or a direct national filing.`;
    return body.startsWith("Closed direct PCT route")
      ? body + suffix
      : `Closed direct PCT route (${tag}): ${body}${suffix}`;
  });
}

export interface AddedLine {
  itemID: string;
  label: string;
  dueDate: string;
  amountMinor: number;
  currency: string;
  minorUnitsPerMajor: number;
  stage?: FeeLifecycleStage;
  citation: string;
  note?: string;
  sourceURL?: string;
  sourceLabel?: string;
}

export interface OfficeEvaluation {
  lines: FeeLine[];
  addedLines: AddedLine[];
  notes: string[];
}

/**
 * Applies override_amount, waive, add_item and route_note rules for one office.
 * `route_note` rules match `requestedRoute`, which differs from `route` when the plan asks for the PCT route at an
 * office outside the PCT. `filingEventDate` dates added lines: the filing date, or the computed entry deadline on the
 * PCT route.
 */
export function evaluateOfficeRules(
  office: string,
  entity: string,
  route: FeeFilingRoute,
  requestedRoute: FeeFilingRoute,
  pctISA: string | undefined,
  lines: FeeLine[],
  filingEventDate: string | undefined,
  asOf: string,
  scheduleCurrency: string,
  scheduleMinorUnits: number,
  table: FeeRulesTable,
): OfficeEvaluation {
  const applicable = table.rules.filter(
    (r) =>
      r.enabled &&
      matchesOffice(r, office) &&
      matchesRoute(r.route, r.action === "route_note" ? requestedRoute : route) &&
      matchesISA(r.onlyISA, r.excludeISA, pctISA),
  );
  const adjusted: FeeLine[] = [];
  for (const original of lines) {
    const line: FeeLine = { ...original };
    let dropped = false;
    for (const rule of applicable) {
      if (rule.action !== "override_amount" && rule.action !== "waive") continue;
      if (!matchesEffectiveDate(rule, line.eventDate) || !matchesItemID(rule.itemID, line.itemID)) continue;
      if (rule.action === "waive") {
        if (rule.label !== undefined && rule.label.length > 0) {
          line.label = rule.label;
          if (rule.citation !== undefined && rule.citation.length > 0) line.citation = rule.citation;
          if (rule.note !== undefined && rule.note.length > 0) line.note = rule.note;
          if (rule.effectiveFrom !== undefined) line.effectiveFrom = rule.effectiveFrom;
          line.unitAmount = 0;
          line.amount = 0;
        } else {
          dropped = true;
          break;
        }
      } else {
        if (Object.keys(rule.amounts).length > 0) {
          const unit = resolveAmount(rule.amounts, entity);
          if (unit !== undefined) {
            line.unitAmount = unit;
            line.amount = unit * line.units;
          }
        }
        if (rule.label !== undefined && rule.label.length > 0) line.label = rule.label;
        if (rule.citation !== undefined && rule.citation.length > 0) line.citation = rule.citation;
        if (rule.note !== undefined && rule.note.length > 0) line.note = rule.note;
        if (rule.effectiveFrom !== undefined) line.effectiveFrom = rule.effectiveFrom;
      }
    }
    if (!dropped) adjusted.push(line);
  }

  const baseDate = filingEventDate ?? asOf;
  const addedLines: AddedLine[] = [];
  for (const rule of applicable) {
    if (rule.action !== "add_item" || !matchesEffectiveDate(rule, baseDate)) continue;
    const amt = resolveAmount(rule.amounts, entity);
    if (amt === undefined) continue;
    const added: AddedLine = {
      itemID: rule.itemID ?? rule.id,
      label: rule.label ?? rule.id,
      dueDate: baseDate,
      amountMinor: amt,
      currency: rule.currency ?? scheduleCurrency,
      minorUnitsPerMajor: rule.minorUnitsPerMajor ?? scheduleMinorUnits,
      stage: asStage(rule.stage),
      citation: rule.citation ?? rule.manualSource ?? rule.id,
      note: rule.note,
      sourceURL: rule.sourceURL.length === 0 ? undefined : rule.sourceURL,
      sourceLabel: rule.sourceLabel,
    };
    addedLines.push(added);
  }

  const noteDate =
    adjusted.find((l) => l.itemID.toLowerCase().includes("exam"))?.eventDate ?? adjusted[0]?.eventDate ?? baseDate;
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const rule of applicable) {
    if (rule.action !== "route_note" || !matchesEffectiveDate(rule, noteDate)) continue;
    if (rule.note !== undefined && rule.note.length > 0 && !seen.has(rule.note)) {
      seen.add(rule.note);
      notes.push(rule.note);
    }
  }
  return { lines: adjusted, addedLines, notes };
}

/** Lifecycle stage of a fee item from `classify_stage` rules (with the Swift fallback). */
export function classifyStage(
  office: string,
  itemID: string,
  trigger: string | undefined,
  route: FeeFilingRoute,
  table: FeeRulesTable,
): FeeLifecycleStage {
  for (const rule of table.rules) {
    if (
      rule.enabled &&
      rule.action === "classify_stage" &&
      matchesOffice(rule, office) &&
      matchesRoute(rule.route, route) &&
      matchesItemID(rule.itemID, itemID)
    ) {
      const stage = asStage(rule.stage);
      if (stage !== undefined) return stage;
    }
  }
  if (
    office === "EP-UP" ||
    trigger === FeeTrigger.grant ||
    trigger === FeeTrigger.allowance ||
    trigger === FeeTrigger.finalFee
  ) {
    return "grant";
  }
  if (trigger === FeeTrigger.examinationRequest || trigger === FeeTrigger.amendment) return "examination";
  return "firstFiling";
}

/** Route advisories for the deadlines report (FilingRouteAdjusterImpl.deadlineRouteNotes). */
export function deadlineRouteNotes(
  offices: string[],
  route: FeeFilingRoute,
  pctISA: string | undefined,
  officeRoutes: Record<string, FeeFilingRoute>,
): string[] {
  const closed = offices.filter(
    (o) => closedDirectPCTOffices.includes(o) && resolveRoute(o, route, officeRoutes) === "pctNationalPhase",
  );
  const notes: string[] = [];
  if (closed.length > 0) {
    const tag = closed.join(", ");
    notes.push(
      `Closed direct PCT route (${tag}): ${tag} do not offer a direct PCT national phase; PCT applications must enter Europe via the EPO (EP) regional phase (31m). National-phase and renewal fees for ${tag} are omitted in PCT mode and require EP regional validation or a direct national filing.`,
    );
  }
  const isa = normalizeISA(pctISA);
  if (offices.includes("EP") && resolveRoute("EP", route, officeRoutes) === "pctNationalPhase") {
    notes.push(
      isa === "EP"
        ? "EP (Euro-PCT, ISA/EP): Supplementary European search fee waived (EUR 0); examination fee is EUR 2,240 standard / EUR 1,568 micro (Art. 2(1) RFees, OJ EPO 2026 A2)."
        : "EP (Euro-PCT, Rule 159 EPC): 31-month regional phase entry; Supplementary European search fee applies unless EPO served as ISA.",
    );
  }
  if (offices.includes("CA") && resolveRoute("CA", route, officeRoutes) === "pctNationalPhase") {
    notes.push(
      "CA (CIPO PCT NPE): 30-month national phase entry (42-month late entry available with late fee and unintentionality statement, Patent Rules s. 154(3)); reduced examination fee applies when CIPO served as ISA.",
    );
  }
  return notes;
}
