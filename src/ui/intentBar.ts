// Bridges the deterministic `engine/intentParser.ts` into the Cmd+K Command Palette / Intent Bar.
// Computes live contextual suggestions for the active plan and previews cost/cliff deltas
// for natural-language intent queries before the user commits.

import {
  computeContextualSuggestions,
  parseIntentQuery,
  planFees,
  type ContextualSuggestion,
  type EngineData,
  type ParsedIntent,
  type UnifiedFeePlanParams,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { formatMinor } from "./money.ts";
import {
  TARGET_CURRENCIES,
  activeOffices,
  epPathGuidanceFor,
  planParams,
  reconcileEPStatesWithOffices,
  syncLinkedDates,
  type State,
} from "./state.ts";
import type { FXRate } from "./types.ts";

export interface IntentPreviewDelta {
  text: string;
  tone: "savings" | "surcharge" | "cliff";
}

/** Extracts live plan signals to rank the top contextual suggestions for empty-query Cmd+K. */
export function buildLiveContextualSuggestions(ctx: Ctx): ContextualSuggestion[] {
  const { s, cat, plan } = ctx;
  const active = activeOffices(s);
  const transOffices = active.filter((o) => {
    const req = cat.sources[o]?.translationRequired;
    return !o.startsWith("WO.") && (req === "required" || req === "conditional");
  });
  const excessLines = (plan?.lines ?? []).filter(
    (l) => l.included && l.kind === "official" && l.isExcessSizeSurcharge === true,
  );
  const excessOffices = [...new Set(excessLines.map((l) => l.office))];
  const hasEPPostGrant =
    (active.includes("EP") || active.includes("EP-UP")) &&
    (s.stages.includes("grant") || s.stages.includes("maintenance"));
  const epGuidance = hasEPPostGrant
    ? (ctx.epGuidance ?? epPathGuidanceFor(s, cat.epMembership, undefined, ctx.asOf))
    : undefined;
  const paidSet = new Set(s.paidLines ?? []);
  const unpaidPastDueCount = (plan?.lines ?? []).filter(
    (l) => l.included && l.dueDate && l.dueDate < ctx.asOf && !paidSet.has(l.id),
  ).length;

  return computeContextualSuggestions({
    activeOffices: active,
    translationOfficesNeedingEstimates: transOffices,
    translationEnabled: s.translation,
    attorneyEnabled: s.attorney,
    excessSurchargeCount: excessLines.length,
    excessSurchargeOffices: excessOffices,
    missingFXCurrencies: plan?.missingFXCurrencies ?? [],
    hasEPPostGrant,
    epMode: s.epMode,
    recommendedEPMode: epGuidance?.recommendedMode,
    whatIfCliffCount: ctx.whatIf?.cliffs.length ?? 0,
    unpaidPastDueCount,
    hasPriorDisclosure: s.disclosure.on,
    mode: s.mode,
  });
}

/** Parses a Cmd+K query against the catalog's known offices and supported currencies. */
export function parsePaletteIntent(ctx: Ctx, query: string): ParsedIntent | null {
  const known = new Set(ctx.cat.feeOffices.filter((o) => !o.startsWith("WO.") && o !== "EP-UP"));
  return parseIntentQuery(query, known, TARGET_CURRENCIES);
}

function computeNativeCurrencyDelta(
  prevLines: readonly { included: boolean; currency: string; amountMinor: number; minorUnitsPerMajor: number }[],
  nextLines: readonly { included: boolean; currency: string; amountMinor: number; minorUnitsPerMajor: number }[],
): IntentPreviewDelta | undefined {
  const byCur = new Map<string, { diff: number; mupm: number }>();
  for (const l of prevLines) {
    if (!l.included) continue;
    const prev = byCur.get(l.currency);
    if (prev) prev.diff -= l.amountMinor;
    else byCur.set(l.currency, { diff: -l.amountMinor, mupm: l.minorUnitsPerMajor });
  }
  for (const l of nextLines) {
    if (!l.included) continue;
    const prev = byCur.get(l.currency);
    if (prev) prev.diff += l.amountMinor;
    else byCur.set(l.currency, { diff: l.amountMinor, mupm: l.minorUnitsPerMajor });
  }
  const nonZero = [...byCur.entries()]
    .filter(([, v]) => v.diff !== 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (nonZero.length === 0) return { text: "No cost change", tone: "savings" };
  const allNegative = nonZero.every(([, v]) => v.diff < 0);
  const allPositive = nonZero.every(([, v]) => v.diff > 0);
  if (allNegative) {
    const parts = nonZero.slice(0, 2).map(([c, v]) => formatMinor(Math.abs(v.diff), c, v.mupm));
    const more = nonZero.length > 2 ? ` +${nonZero.length - 2}` : "";
    return { text: `Saves ${parts.join(" + ")}${more}`, tone: "savings" };
  }
  if (allPositive) {
    const parts = nonZero.slice(0, 2).map(([c, v]) => formatMinor(v.diff, c, v.mupm));
    const more = nonZero.length > 2 ? ` +${nonZero.length - 2}` : "";
    return { text: `+${parts.join(" + ")}${more}`, tone: "surcharge" };
  }
  const parts = nonZero
    .slice(0, 2)
    .map(([c, v]) => `${v.diff > 0 ? "+" : "-"}${formatMinor(Math.abs(v.diff), c, v.mupm)}`);
  const more = nonZero.length > 2 ? ` (${nonZero.length - 2} more)` : "";
  return { text: `${parts.join(", ")}${more}`, tone: "surcharge" };
}

/**
 * Computes a side-effect-free live cost delta preview for a parsed intent so users see
 * the exact financial impact right inside the Cmd+K row before pressing Enter.
 */
export function previewIntentDelta(
  ctx: Ctx,
  intent: ParsedIntent,
  engineData: EngineData | undefined,
  rates: Record<string, FXRate>,
): IntentPreviewDelta | undefined {
  if (!engineData || !ctx.plan) return undefined;
  if (intent.kind === "openCompare" || intent.kind === "shiftDate") {
    return intent.kind === "shiftDate" ? { text: "What-If preview", tone: "surcharge" } : undefined;
  }

  const clone: State = structuredClone(ctx.s);
  switch (intent.kind) {
    case "addOffices": {
      const next = [...clone.offices];
      for (const o of intent.offices) {
        if (!next.includes(o)) next.push(o);
      }
      clone.offices = next;
      clone.muted = clone.muted.filter((o) => !intent.offices.includes(o));
      reconcileEPStatesWithOffices(clone);
      break;
    }
    case "removeOffices": {
      clone.offices = clone.offices.filter((o) => !intent.offices.includes(o));
      reconcileEPStatesWithOffices(clone);
      break;
    }
    case "setCurrency":
      clone.target = intent.currency;
      break;
    case "setEntity":
      clone.entity = intent.entity;
      break;
    case "setHorizonYears":
      clone.years = Array.from({ length: intent.years }, (_, i) => i + 1);
      if (!clone.stages.includes("maintenance")) clone.stages = [...clone.stages, "maintenance"];
      break;
    case "setRoute":
      clone.base = intent.route;
      syncLinkedDates(clone);
      break;
    case "setEpMode":
      clone.epMode = intent.mode;
      break;
    case "toggleEstimate":
      if (intent.target === "attorney") clone.attorney = intent.enable;
      else clone.translation = intent.enable;
      break;
  }

  try {
    const params = planParams(clone, ctx.asOf, rates, ctx.cat.epMembership);
    const nextReport = planFees(params as unknown as UnifiedFeePlanParams, engineData);
    if (intent.kind === "setCurrency") {
      if (nextReport.grandTotalConvertedMinor !== undefined) {
        return {
          text: formatMinor(nextReport.grandTotalConvertedMinor, nextReport.targetCurrency, nextReport.targetMinorUnitsPerMajor),
          tone: "savings",
        };
      }
      if (nextReport.missingFXCurrencies.length) {
        return { text: `FX needed (${nextReport.missingFXCurrencies.join(", ")})`, tone: "surcharge" };
      }
      return undefined;
    }
    if (
      ctx.plan.grandTotalConvertedMinor !== undefined &&
      nextReport.grandTotalConvertedMinor !== undefined
    ) {
      const diff = nextReport.grandTotalConvertedMinor - ctx.plan.grandTotalConvertedMinor;
      const t = nextReport.targetCurrency;
      const m = nextReport.targetMinorUnitsPerMajor;
      if (diff === 0) return { text: "No cost change", tone: "savings" };
      if (diff < 0) return { text: `Saves ${formatMinor(Math.abs(diff), t, m)}`, tone: "savings" };
      return { text: `+${formatMinor(diff, t, m)}`, tone: "surcharge" };
    }
    // Fallback when FX rates are unavailable: compute exact per-currency native delta.
    return computeNativeCurrencyDelta(ctx.plan.lines, nextReport.lines);
  } catch {
    return undefined;
  }
}
