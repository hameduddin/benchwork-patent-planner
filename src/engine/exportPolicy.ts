// Centralized export-privacy policy & pure Share-Safe sanitization helpers.
// Re-exported from `src/engine/index.ts` so both browser UI and headless probes share one source of truth.
// Strictly role-neutral vocabulary ONLY.

import { computeSubtotals } from "./attorney.ts";
import type { FeesScenarioComparisonRow } from "./scenarios.ts";
import type {
  FeePlannerLine,
  FeePlannerOfficeTotal,
  FeePlannerReport,
  ProjectDeadlinesReport,
} from "./types.ts";

export type ExportMode = "shareSafe" | "fullBackup";

export interface OverrideSourceLike {
  attorneyOverrides?: Record<string, unknown>;
  translationOverrides?: Record<string, unknown>;
  translationRateOverrides?: Record<string, unknown>;
}

export function resolveExportMode(shareSafe: boolean): ExportMode {
  return shareSafe ? "shareSafe" : "fullBackup";
}

export function hasCustomQuoteOverrides(source?: OverrideSourceLike): boolean {
  if (!source) return false;
  return (
    Object.keys(source.attorneyOverrides ?? {}).length > 0 ||
    Object.keys(source.translationOverrides ?? {}).length > 0 ||
    Object.keys(source.translationRateOverrides ?? {}).length > 0
  );
}

/**
 * Returns a cloned state/input snapshot with custom attorney/translation overrides,
 * private annotations, and custom marker notes stripped for Share-Safe computation and export.
 */
export function sanitizeStateForShareSafe<T extends object>(state: T): T {
  const copy = structuredClone(state);
  const rec = copy as Record<string, unknown>;
  if ("attorneyOverrides" in rec) rec.attorneyOverrides = {};
  if ("translationOverrides" in rec) rec.translationOverrides = {};
  if ("translationRateOverrides" in rec) rec.translationRateOverrides = {};
  if (rec.inputs && typeof rec.inputs === "object" && !Array.isArray(rec.inputs)) {
    const inp = rec.inputs as Record<string, unknown>;
    if ("attorneyOverrides" in inp) inp.attorneyOverrides = {};
    if ("translationOverrides" in inp) inp.translationOverrides = {};
    if ("translationRateOverrides" in inp) inp.translationRateOverrides = {};
  }
  if (Array.isArray(rec.annotations)) {
    rec.annotations = (rec.annotations as Array<{ visibility?: string }>).filter(
      (a) => a.visibility !== "private",
    );
  }
  if (Array.isArray(rec.notes)) {
    rec.notes = (rec.notes as Array<Record<string, unknown>>).map((m) => ({ ...m, note: "" }));
  }
  if (Array.isArray(rec.customMarkers)) {
    rec.customMarkers = (rec.customMarkers as Array<Record<string, unknown>>).map((m) => ({ ...m, note: "" }));
  }
  return copy;
}

function isCustomOverrideLine(
  line: FeePlannerLine,
  attorneyOverrideOffices: ReadonlySet<string>,
  translationOverrideOffices: ReadonlySet<string>,
): boolean {
  const office = line.office.trim().toUpperCase();
  const isOverrideCitation = /per-office override/i.test(line.citation);
  if (line.kind === "attorney") {
    return attorneyOverrideOffices.has(office) || isOverrideCitation;
  }
  if (line.kind === "translation") {
    return translationOverrideOffices.has(office) || isOverrideCitation;
  }
  return false;
}

/**
 * Pure Share-Safe sanitization for an already-computed `FeePlannerReport` when full engine
 * recomputation is unavailable (for example, extracted handler environments). Strips custom-quote
 * override lines and recalculates office native/converted subtotals and grand totals deterministically.
 */
export function sanitizePlanReportForShareSafe(
  report: FeePlannerReport,
  overrides?: OverrideSourceLike,
): FeePlannerReport {
  const attorneyOffices = new Set(
    Object.keys(overrides?.attorneyOverrides ?? {}).map((k) => k.trim().toUpperCase()),
  );
  const translationOffices = new Set(
    [
      ...Object.keys(overrides?.translationOverrides ?? {}),
      ...Object.keys(overrides?.translationRateOverrides ?? {}),
    ].map((k) => k.trim().toUpperCase()),
  );

  const sanitizedLines: FeePlannerLine[] = report.lines
    .filter((l) => !isCustomOverrideLine(l, attorneyOffices, translationOffices))
    .map((l) => ({ ...l }));

  const targetCurrency = report.targetCurrency;
  const missingFX = new Set<string>();

  const officeTotals: FeePlannerOfficeTotal[] = report.officeTotals.map((ot) => {
    const officeLines = sanitizedLines.filter((l) => l.office === ot.office);
    let nativeSum = 0;
    let nativeIncludedCount = 0;
    const additionalCurrencySums: Record<string, number> = {};
    let convertedSum: number | undefined = 0;
    let includedCount = 0;

    for (const line of officeLines) {
      if (!line.included) continue;
      includedCount += 1;
      if (line.currency === ot.currency) {
        nativeIncludedCount += 1;
        nativeSum += line.amountMinor;
      } else {
        additionalCurrencySums[line.currency] = (additionalCurrencySums[line.currency] ?? 0) + line.amountMinor;
      }
      if (line.convertedMinor !== undefined) {
        if (convertedSum !== undefined) convertedSum += line.convertedMinor;
      } else if (line.currency === targetCurrency) {
        if (convertedSum !== undefined) convertedSum += line.amountMinor;
      } else {
        convertedSum = undefined;
        missingFX.add(line.currency);
      }
    }

    const nativeSubs = computeSubtotals(officeLines, ot.currency);
    const convSubs = convertedSum !== undefined ? computeSubtotals(officeLines, undefined) : undefined;
    const additionalKeys = Object.keys(additionalCurrencySums).sort();

    const nextOfficeTotal: FeePlannerOfficeTotal = {
      ...ot,
      nativeTotalMinor: nativeSum,
      convertedTotalMinor: convertedSum,
      includedLineCount: includedCount,
      stageSubtotalsNative: nativeSubs.stage,
      stageSubtotalsConverted: convSubs?.stage,
      kindSubtotalsNative: nativeSubs.kind,
      kindSubtotalsConverted: convSubs?.kind,
    };
    if (additionalKeys.length > 0) {
      nextOfficeTotal.additionalCurrencyTotals = Object.fromEntries(
        additionalKeys.map((k) => [k, additionalCurrencySums[k]]),
      );
      nextOfficeTotal.nativeIncludedLineCount = nativeIncludedCount;
      nextOfficeTotal.hasMixedCurrencies = true;
    } else {
      delete nextOfficeTotal.additionalCurrencyTotals;
      delete nextOfficeTotal.nativeIncludedLineCount;
      delete nextOfficeTotal.hasMixedCurrencies;
    }
    return nextOfficeTotal;
  });

  let grandTotal: number | undefined = missingFX.size === 0 ? 0 : undefined;
  if (missingFX.size === 0) {
    let acc = 0;
    for (const line of sanitizedLines) {
      if (!line.included) continue;
      if (line.convertedMinor !== undefined) {
        acc += line.convertedMinor;
      } else if (line.currency === targetCurrency) {
        acc += line.amountMinor;
      } else {
        missingFX.add(line.currency);
        grandTotal = undefined;
        break;
      }
    }
    if (missingFX.size === 0) grandTotal = acc;
  }

  const reportSubs = grandTotal !== undefined ? computeSubtotals(sanitizedLines, undefined) : undefined;

  return {
    ...report,
    lines: sanitizedLines,
    officeTotals,
    grandTotalConvertedMinor: grandTotal,
    missingFXCurrencies: [...missingFX].sort(),
    stageSubtotals: reportSubs?.stage,
    kindSubtotals: reportSubs?.kind,
  };
}

export function sanitizeCustomMarkersForShareSafe<T extends { note?: string }>(markers: readonly T[]): T[] {
  return markers.map((m) => ({ ...m, note: "" }));
}

export function sanitizeDeadlineRowsForShareSafe<
  T extends { category?: string; type?: string; detail?: string },
>(rows: readonly T[]): T[] {
  return rows.map((r) =>
    r.category === "customNote" || r.type === "Markers" ? { ...r, detail: "" } : { ...r },
  );
}

export function sanitizeDeadlinesForShareSafe(report: ProjectDeadlinesReport): ProjectDeadlinesReport {
  return {
    ...report,
    milestones: report.milestones.map((m) => ({ ...m })),
  };
}

/**
 * Removes override-tainted scenario comparison rows when `engine` recomputation is unavailable
 * under Share-Safe mode, preventing custom-quote totals from leaking into scenario summaries.
 */
export function sanitizeScenariosForShareSafe(
  rows: readonly FeesScenarioComparisonRow[],
  overrides?: OverrideSourceLike,
  forceTainted = false,
): FeesScenarioComparisonRow[] {
  if (forceTainted || hasCustomQuoteOverrides(overrides)) {
    return [];
  }
  return [...rows];
}
