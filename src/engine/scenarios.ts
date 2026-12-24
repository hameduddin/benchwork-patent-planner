// Multi-bundle NPE scenario comparison, EP preset reconciliation, and CSV / Markdown export.
// Port of PTService Interface/FeesPlanningExtras.swift & Impl/FeesPlanningExtrasImpl.swift.
// Strictly preserves pure UP (`additionalClassicStates: []`) vs UP+validation (Swift fix `2548758`).

import { evaluateEPPathGuidance } from "./epPathGuidance.ts";
import { InvalidParamsError } from "./errors.ts";
import { isDirectOnlyOffice } from "./feeRules.ts";
import { planFees } from "./service.ts";
import type {
  EngineData,
  EPGrantPath,
  EPGrantPathMode,
  FeeFilingRoute,
  UnifiedEntityTier,
  UnifiedFeePlanParams,
} from "./types.ts";

/** Default EPC states used when no explicit `--ep-states` are supplied (`EPCountrySelection.defaultStates`). */
export const DEFAULT_EP_STATES: readonly string[] = ["DE", "FR", "GB"] as const;

/**
 * Strips any office listed in `offices` from `epStates` so applying a preset such as `Europe = ["EP","GB","CH"]`
 * alongside default EP states (`["DE","FR","GB"]`) automatically removes `"GB"` from `epStates` and never triggers
 * `routeConflict` (`a907158` contract). Returns sorted, deduplicated uppercase codes.
 */
export function reconcileEPStatesWithOfficesList(offices: readonly string[], epStates: readonly string[]): string[] {
  const national = new Set(offices.map((o) => o.trim().toUpperCase()).filter((o) => o.length > 0));
  const out = new Set<string>();
  for (const raw of epStates) {
    const code = raw.trim().toUpperCase();
    if (code.length > 0 && !national.has(code)) out.add(code);
  }
  return [...out].sort();
}

export interface FeesScenarioBundleSpec {
  id: string;
  name: string;
  offices: string[];
  epStates?: string[];
  isCustom?: boolean;
  baseRoute?: FeeFilingRoute;
  ro?: string;
  isa?: string;
  entityTier?: UnifiedEntityTier;
  epMode?: EPGrantPathMode;
  officeRoutes?: Record<string, FeeFilingRoute>;
  includeAttorneyFees?: boolean;
  includeTranslationFees?: boolean;
  isLegacyIncomplete?: boolean;
}

export interface FeesScenarioComparisonRow {
  id: string;
  name: string;
  offices: string[];
  translationRequiredCount: number;
  targetCurrency: string;
  targetMinorUnitsPerMajor: number;
  officialMinor?: number;
  attorneyMinor?: number;
  translationMinor?: number;
  grandTotalMinor?: number;
  missingFXCurrencies: string[];
  isCustom: boolean;
}

export interface CompareScenariosOptions {
  bundles: FeesScenarioBundleSpec[];
  baseParams: UnifiedFeePlanParams;
  data: EngineData;
  defaultEPStates?: readonly string[];
  roPrefix?: readonly string[];
}

/**
 * Compares multiple NPE / filing jurisdiction bundles side-by-side against shared base parameters,
 * reconciling EP states per bundle (`reconcileEPStatesWithOfficesList`) and enforcing direct-only office routes.
 * Strictly preserves pure UP (`additionalClassicStates: []`) vs UP + validation.
 */
export function compareScenarios(options: CompareScenariosOptions): FeesScenarioComparisonRow[] {
  const { bundles, baseParams, data, defaultEPStates = DEFAULT_EP_STATES, roPrefix = [] } = options;
  if (bundles.length === 0) {
    throw new InvalidParamsError("at least one scenario bundle is required");
  }
  const transReqSet = new Set(
    data.feeSources.sources
      .filter((s) => s.translationRequired === "required" || s.translationRequired === "conditional")
      .map((s) => s.office.toUpperCase()),
  );

  return bundles.map((bundle) => {
    const normalizedOffices = bundle.offices.map((o) => o.trim().toUpperCase()).filter((o) => o.length > 0);
    const effectiveRoPrefix =
      bundle.baseRoute === "direct"
        ? []
        : bundle.ro
          ? [bundle.ro]
          : roPrefix;
    const fullOffices = [
      ...effectiveRoPrefix.filter((ro) => !normalizedOffices.includes(ro)),
      ...normalizedOffices,
    ];
    const rawEPStates = bundle.epStates ?? defaultEPStates;
    const reconciledEP = reconcileEPStatesWithOfficesList(fullOffices, rawEPStates);

    const hasPCTActive =
      bundle.baseRoute !== undefined
        ? bundle.baseRoute === "pctNationalPhase" ||
          effectiveRoPrefix.length > 0 ||
          fullOffices.some((o) => o.startsWith("WO.")) ||
          Object.values(bundle.officeRoutes ?? {}).includes("pctNationalPhase")
        : effectiveRoPrefix.length > 0 ||
          baseParams.filingRoute === "pctNationalPhase" ||
          fullOffices.some((o) => o.startsWith("WO.")) ||
          (baseParams.offices ?? []).some((o) => o.trim().toUpperCase().startsWith("WO.")) ||
          Object.values(baseParams.officeRoutes ?? {}).includes("pctNationalPhase");
    const officeRoutes: Record<string, FeeFilingRoute> = bundle.officeRoutes
      ? { ...bundle.officeRoutes }
      : { ...(baseParams.officeRoutes ?? {}) };
    for (const off of fullOffices) {
      if (isDirectOnlyOffice(off, data.presets)) {
        officeRoutes[off] = "direct";
      } else if (hasPCTActive && !off.startsWith("WO.") && !Object.prototype.hasOwnProperty.call(officeRoutes, off)) {
        officeRoutes[off] = "pctNationalPhase";
      }
    }

    let epGrantPath: EPGrantPath;
    if (bundle.epMode !== undefined) {
      if (bundle.epMode === "undecided") {
        epGrantPath = { undecided: {} };
      } else if (bundle.epMode === "up") {
        epGrantPath = { unitaryPatent: { additionalClassicStates: [] } };
      } else if (bundle.epMode === "up_plus_validation") {
        const guidance = evaluateEPPathGuidance({
          selectedStates: reconciledEP,
          nationalStates: fullOffices,
          grantDate: baseParams.grantDate,
          asOf: baseParams.asOf,
          officialReferences: data.officialReferences,
        });
        epGrantPath = { unitaryPatent: { additionalClassicStates: guidance.nonUPStates } };
      } else {
        epGrantPath = { classicValidation: { states: reconciledEP } };
      }
    } else {
      const baseEPPath: EPGrantPath = baseParams.epGrantPath ?? { undecided: {} };
      if ("undecided" in baseEPPath) {
        epGrantPath = { undecided: {} };
      } else if ("unitaryPatent" in baseEPPath) {
        const existingAdditional = baseEPPath.unitaryPatent.additionalClassicStates;
        if (existingAdditional.length === 0) {
          // Pure UP: never inject defaultEPStates into additionalClassicStates (Swift fix 2548758).
          epGrantPath = { unitaryPatent: { additionalClassicStates: [] } };
        } else {
          const baseAdditional = bundle.epStates ?? existingAdditional;
          const reconciledAdditional = reconcileEPStatesWithOfficesList(fullOffices, baseAdditional);
          const guidance = evaluateEPPathGuidance({
            selectedStates: reconciledAdditional,
            nationalStates: fullOffices,
            grantDate: baseParams.grantDate,
            asOf: baseParams.asOf,
            officialReferences: data.officialReferences,
          });
          epGrantPath = { unitaryPatent: { additionalClassicStates: guidance.nonUPStates } };
        }
      } else {
        epGrantPath = { classicValidation: { states: reconciledEP } };
      }
    }

    const params: UnifiedFeePlanParams = {
      ...baseParams,
      offices: fullOffices,
      officeRoutes,
      epGrantPath,
      ...(bundle.baseRoute !== undefined ? { filingRoute: bundle.baseRoute } : {}),
      ...(bundle.isa !== undefined ? { pctISA: bundle.isa || undefined } : {}),
      ...(bundle.entityTier !== undefined ? { entityTier: bundle.entityTier } : {}),
      ...(bundle.includeAttorneyFees !== undefined ? { includeAttorneyFees: bundle.includeAttorneyFees } : {}),
      ...(bundle.includeTranslationFees !== undefined ? { includeTranslationFees: bundle.includeTranslationFees } : {}),
    };

    const report = planFees(params, data);
    const transCount = normalizedOffices.filter((o) => transReqSet.has(o)).length;
    const row: FeesScenarioComparisonRow = {
      id: bundle.id,
      name: bundle.name,
      offices: normalizedOffices,
      translationRequiredCount: transCount,
      targetCurrency: report.targetCurrency,
      targetMinorUnitsPerMajor: report.targetMinorUnitsPerMajor,
      missingFXCurrencies: report.missingFXCurrencies,
      isCustom: bundle.isCustom ?? false,
    };
    if (report.kindSubtotals?.official !== undefined) row.officialMinor = report.kindSubtotals.official;
    if (report.kindSubtotals?.attorney !== undefined) row.attorneyMinor = report.kindSubtotals.attorney;
    if (report.kindSubtotals?.translation !== undefined) row.translationMinor = report.kindSubtotals.translation;
    if (report.grandTotalConvertedMinor !== undefined) row.grandTotalMinor = report.grandTotalConvertedMinor;
    return row;
  });
}

function formatFeeMoney(amountMinor: number, currency: string, minorUnitsPerMajor: number): string {
  const negative = amountMinor < 0;
  const abs = BigInt(Math.abs(Math.trunc(amountMinor)));
  const per = BigInt(Math.max(1, minorUnitsPerMajor));
  const major = (abs / per).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let digits = 0;
  for (let n = minorUnitsPerMajor; n > 1; n = Math.floor(n / 10)) digits += 1;
  const minor = digits > 0 ? "." + (abs % per).toString().padStart(digits, "0") : "";
  return `${negative ? "-" : ""}${currency} ${major}${minor}`;
}

export interface ScenarioExportOptions {
  title?: string;
  targetCurrency: string;
  showAttorney?: boolean;
  showTranslation?: boolean;
}

function fmtRowMinor(minor: number | undefined, row: FeesScenarioComparisonRow): string {
  if (minor === undefined) return "FX needed";
  return formatFeeMoney(minor, row.targetCurrency, row.targetMinorUnitsPerMajor);
}

/** Formats scenario comparison rows as CSV matching Swift `DocumentExport.scenarioComparison(..., format: .csv)`. */
export function formatScenarioComparisonCSV(
  rows: readonly FeesScenarioComparisonRow[],
  options: ScenarioExportOptions,
): string {
  const showAtt = Boolean(options.showAttorney) || rows.some((r) => (r.attorneyMinor ?? 0) > 0);
  const showTrans = Boolean(options.showTranslation) || rows.some((r) => (r.translationMinor ?? 0) > 0);
  const csvEsc = (s: string) => `"${s.replaceAll('"', '""')}"`;

  const header = ["Bundle", "Offices", "Office Count", "Translations Required", "Official Gov't"];
  if (showAtt) header.push("Est. Attorney");
  if (showTrans) header.push("Est. Translation");
  header.push("Combined Total");

  const lines: string[] = [header.map(csvEsc).join(",")];
  for (const r of rows) {
    const cols = [
      r.name,
      r.offices.join(" "),
      String(r.offices.length),
      String(r.translationRequiredCount),
      fmtRowMinor(r.officialMinor, r),
    ];
    if (showAtt) cols.push(fmtRowMinor(r.attorneyMinor, r));
    if (showTrans) cols.push(fmtRowMinor(r.translationMinor, r));
    cols.push(fmtRowMinor(r.grandTotalMinor, r));
    lines.push(cols.map(csvEsc).join(","));
  }
  return lines.join("\n") + "\n";
}

/** Formats scenario comparison rows as Markdown matching Swift `DocumentExport.scenarioComparison(..., format: .markdown)`. */
export function formatScenarioComparisonMarkdown(
  rows: readonly FeesScenarioComparisonRow[],
  options: ScenarioExportOptions,
): string {
  const title = options.title ?? "NPE Scenario Comparison";
  const showAtt = Boolean(options.showAttorney) || rows.some((r) => (r.attorneyMinor ?? 0) > 0);
  const showTrans = Boolean(options.showTranslation) || rows.some((r) => (r.translationMinor ?? 0) > 0);

  const cols = ["Bundle", "Offices", "Trans. Req.", "Official Gov't"];
  if (showAtt) cols.push("Est. Attorney");
  if (showTrans) cols.push("Est. Translation");
  cols.push("Combined Total");

  const lines: string[] = [
    `# ${title} (${options.targetCurrency})`,
    "",
    `| ${cols.join(" | ")} |`,
    `| ${cols.map(() => "---").join(" | ")} |`,
  ];
  for (const r of rows) {
    const vals = [
      `${r.name} (\`${r.offices.join(", ")}\`)`,
      String(r.offices.length),
      String(r.translationRequiredCount),
      fmtRowMinor(r.officialMinor, r),
    ];
    if (showAtt) vals.push(fmtRowMinor(r.attorneyMinor, r));
    if (showTrans) vals.push(fmtRowMinor(r.translationMinor, r));
    vals.push(`**${fmtRowMinor(r.grandTotalMinor, r)}**`);
    lines.push(`| ${vals.join(" | ")} |`);
  }
  return lines.join("\n") + "\n";
}
