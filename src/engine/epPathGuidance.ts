// Pure EPO Post-Grant Path guidance evaluator, mode reconciliation, display wording, and side-by-side route
// cost comparison. Port of PTService Interface/EPPathGuidance.swift and Impl/EPPathGuidanceImpl.swift.

import { addMonths, isDate } from "./dates.ts";
import { noUnitaryPatentNote } from "./epCountryRoutes.ts";
import {
  buildEPMembership,
  type EPMembershipData,
  unitaryPatentStatesForGrantDate,
} from "./epMembership.ts";
import type {
  EngineData,
  EPGrantPathMode,
  EPPathGuidanceResult,
  EPRouteOptionEstimate,
  FeePlannerReport,
  OfficialReferencesTable,
  UnifiedFeePlanParams,
} from "./types.ts";

const ALL_MODES: readonly EPGrantPathMode[] = ["undecided", "up", "up_plus_validation", "classic"];

export const epGrantPathModeTitles: Record<EPGrantPathMode, string> = {
  undecided: "Undecided",
  up: "Unitary Patent (UP)",
  up_plus_validation: "UP + Validation",
  classic: "Classic Validation",
};

export function parseEPGrantPathMode(raw: string): EPGrantPathMode {
  return (ALL_MODES as readonly string[]).includes(raw) ? (raw as EPGrantPathMode) : "undecided";
}

export function epGuidanceIsAllowed(guidance: EPPathGuidanceResult, mode: EPGrantPathMode): boolean {
  return guidance.allowedModes.includes(mode);
}

/** What a chosen path plans: a grant too early for the unitary patent leaves only validation of a unitary path. */
export function epPlannedMode(guidance: EPPathGuidanceResult, chosen: EPGrantPathMode): EPGrantPathMode {
  return guidance.noUnitaryPatentNote === undefined || chosen === "undecided" ? chosen : "classic";
}

export function epPlansUnitaryPatent(guidance: EPPathGuidanceResult, chosen: EPGrantPathMode): boolean {
  switch (epPlannedMode(guidance, chosen)) {
    case "up":
    case "up_plus_validation":
      return true;
    case "undecided":
      return guidance.undecidedPlansUnitaryPatent;
    case "classic":
      return false;
  }
}

export function epAllSelectedStates(guidance: EPPathGuidanceResult): string[] {
  return [...guidance.upStates, ...guidance.nonUPStates].sort();
}

function evaluateStates(
  selectedStates: Iterable<string>,
  normalizedUP: ReadonlySet<string>,
  nationalStates: ReadonlySet<string>,
): EPPathGuidanceResult {
  const cleaned = new Set<string>();
  for (const raw of selectedStates) {
    const code = raw.trim().toUpperCase();
    if (code.length > 0 && code !== "EP" && code !== "EP-UP") cleaned.add(code);
  }
  const upStates = [...cleaned].filter((s) => normalizedUP.has(s)).sort();
  const nonUPStates = [...cleaned].filter((s) => !normalizedUP.has(s)).sort();

  if (upStates.length === 0 && nonUPStates.length === 0) {
    return {
      upStates: [],
      nonUPStates: [],
      allowedModes: ["undecided", "up"],
      recommendedMode: "undecided",
      guidanceNote:
        "No country is covered via EP. Set one to Via EP to get Unitary Patent vs. Classic validation guidance.",
      undecidedPlansUnitaryPatent: false,
    };
  }

  if (upStates.length === 0) {
    const list = nonUPStates.join(", ");
    const nationalUP = [...nationalStates]
      .filter((s) => normalizedUP.has(s))
      .sort()
      .join(", ");
    const overlap = nationalUP.length === 0 ? "" : ` ${nationalUP} filed nationally; a Unitary Patent would overlap there.`;
    const out: EPPathGuidanceResult = {
      upStates: [],
      nonUPStates,
      allowedModes: nationalUP.length === 0 ? ["undecided", "classic"] : [...ALL_MODES],
      recommendedMode: "classic",
      guidanceNote: `Unitary Patent doesn\u2019t cover ${list} \u2014 use Classic Validation.${overlap}`,
      undecidedPlansUnitaryPatent: false,
    };
    if (nationalUP.length > 0) {
      out.upOnlyOmissionNote = `Unitary Patent alone omits ${list} \u2014 choose UP + Validation to cover all selected states.`;
    }
    return out;
  }

  if (nonUPStates.length === 0) {
    const list = upStates.join(", ");
    const recommended: EPGrantPathMode = upStates.length >= 4 ? "up" : "classic";
    return {
      upStates,
      nonUPStates: [],
      allowedModes: ["undecided", "up", "classic"],
      recommendedMode: recommended,
      guidanceNote: `All selected states (${list}) participate in the Unitary Patent \u2014 UP + Validation add-on is not needed.`,
      undecidedPlansUnitaryPatent: false,
    };
  }

  const upList = upStates.join(", ");
  const nonUPList = nonUPStates.join(", ");
  return {
    upStates,
    nonUPStates,
    allowedModes: ["undecided", "up", "up_plus_validation", "classic"],
    recommendedMode: "up_plus_validation",
    guidanceNote: `UP covers ${upList} + Classic validation for ${nonUPList}.`,
    upOnlyOmissionNote: `Unitary Patent alone omits ${nonUPList} \u2014 choose UP + Validation to cover all selected states.`,
    undecidedPlansUnitaryPatent: false,
  };
}

function applyPassedDeadlineGuards(
  result: EPPathGuidanceResult,
  grantDate: string | undefined,
  asOf: string | undefined,
): void {
  if (!grantDate || !asOf || !isDate(grantDate) || !isDate(asOf)) return;
  if (result.noUnitaryPatentNote === undefined) {
    const upDeadline = addMonths(grantDate, 1);
    if (upDeadline !== undefined && asOf > upDeadline) {
      result.unitaryDeadlinePassed = upDeadline;
      if (result.recommendedMode === "up" || result.recommendedMode === "up_plus_validation") {
        result.recommendedMode = epGuidanceIsAllowed(result, "classic") ? "classic" : "undecided";
      }
    }
  }
  const classicDeadline = addMonths(grantDate, 3);
  if (classicDeadline !== undefined && asOf > classicDeadline) {
    result.classicValidationDeadlinePassed = classicDeadline;
    if (result.recommendedMode === "classic") {
      result.recommendedMode = "undecided";
    }
  }
}

/** Evaluates the states covered via EP against date-aware Unitary Patent membership. */
export function evaluateEPPathGuidance(args: {
  selectedStates: Iterable<string>;
  upParticipatingStates?: Iterable<string>;
  nationalStates?: Iterable<string>;
  grantDate?: string;
  asOf?: string;
  epMembership?: EPMembershipData;
  officialReferences?: OfficialReferencesTable;
}): EPPathGuidanceResult {
  const note = noUnitaryPatentNote(args.grantDate);
  let result: EPPathGuidanceResult;
  if (note !== undefined) {
    result = evaluateStates(args.selectedStates, new Set(), new Set());
    result.allowedModes = result.allowedModes.filter((m) => m !== "up");
    result.guidanceNote = note;
    result.noUnitaryPatentNote = note;
  } else {
    const membership = args.epMembership ?? buildEPMembership(args.officialReferences);
    const dateAwareUP = unitaryPatentStatesForGrantDate(membership, args.grantDate);
    let effectiveUP: Set<string>;
    if (args.upParticipatingStates !== undefined) {
      effectiveUP = new Set();
      for (const raw of args.upParticipatingStates) {
        const code = raw.trim().toUpperCase();
        if (dateAwareUP.has(code)) effectiveUP.add(code);
      }
    } else {
      effectiveUP = dateAwareUP;
    }
    const nationalSet = new Set<string>();
    if (args.nationalStates !== undefined) {
      for (const s of args.nationalStates) nationalSet.add(s.trim().toUpperCase());
    }
    result = evaluateStates(args.selectedStates, effectiveUP, nationalSet);
    result.undecidedPlansUnitaryPatent = nationalSet.has("EP-UP");
  }
  applyPassedDeadlineGuards(result, args.grantDate, args.asOf);
  return result;
}

/**
 * Passes through grants on or after `2023-06-01` (so e.g. RO stays non-UP pre-`2024-09-01`), while treating
 * pre-`2023-06-01` dates as `undefined` so an intermediate early grant date never alters the user's chosen path.
 */
export function effectiveCountryGuidanceDate(grantDate?: string): string | undefined {
  if (grantDate === undefined) return undefined;
  return noUnitaryPatentNote(grantDate) === undefined ? grantDate : undefined;
}

/** Reconciles an active mode after selected European states change so disabled modes never remain stuck. */
export function reconcileEPGrantPathMode(
  current: EPGrantPathMode,
  guidance: EPPathGuidanceResult,
): EPGrantPathMode {
  if (epGuidanceIsAllowed(guidance, current)) return current;
  if (current === "up_plus_validation" && epGuidanceIsAllowed(guidance, "up")) return "up";
  return guidance.recommendedMode;
}

function compactList(codes: readonly string[], maxShown: number): string {
  if (codes.length <= maxShown) return codes.join(", ");
  return `${codes.slice(0, maxShown).join(", ")} +${codes.length - maxShown}`;
}

export function epHeadlineLabel(
  mode: EPGrantPathMode,
  guidance: EPPathGuidanceResult,
  includesPostGrant: boolean,
): string {
  switch (epPlannedMode(guidance, mode)) {
    case "up":
      return "EP: Unitary Patent";
    case "up_plus_validation":
      return guidance.nonUPStates.length > 0
        ? `EP: UP + Validation (+${compactList(guidance.nonUPStates, 3)})`
        : "EP: Unitary Patent";
    case "classic": {
      const all = epAllSelectedStates(guidance);
      return all.length > 0 ? `EP: Classic Validation (${compactList(all, 4)})` : "EP: Classic Validation";
    }
    case "undecided":
      if (guidance.undecidedPlansUnitaryPatent) return "EP: Unitary Patent (EP-UP selected)";
      return includesPostGrant ? "EP: Undecided (pre-grant only)" : "EP: Undecided";
  }
}

export function epDisabledReason(
  mode: EPGrantPathMode,
  guidance: EPPathGuidanceResult,
): string | undefined {
  if (epGuidanceIsAllowed(guidance, mode)) return undefined;
  switch (mode) {
    case "up":
    case "up_plus_validation":
      if (guidance.noUnitaryPatentNote !== undefined) return guidance.noUnitaryPatentNote;
      if (guidance.upStates.length === 0 && guidance.nonUPStates.length > 0) {
        return `None of your selected states (${guidance.nonUPStates.join(", ")}) participate in the Unitary Patent.`;
      }
      if (mode === "up_plus_validation" && guidance.nonUPStates.length === 0) {
        return "All selected states participate in the Unitary Patent \u2014 no separate classic validation add-on is needed.";
      }
      return undefined;
    case "classic":
      return "No country is covered via EP, so there is nothing to validate.";
    case "undecided":
      return undefined;
  }
}

export function epRouteDetail(mode: EPGrantPathMode, guidance: EPPathGuidanceResult): string {
  const allowed = epGuidanceIsAllowed(guidance, mode);
  switch (mode) {
    case "up": {
      const upList = guidance.upStates.length === 0 ? "Participating EU states" : guidance.upStates.join(", ");
      if (guidance.upOnlyOmissionNote !== undefined && allowed) {
        return `UP (${upList}) \u00B7 omits ${guidance.nonUPStates.join(", ")}`;
      }
      return allowed ? `Covers ${upList}` : (epDisabledReason(mode, guidance) ?? "");
    }
    case "up_plus_validation": {
      if (allowed) {
        const upList = guidance.upStates.length === 0 ? "participating EU states" : guidance.upStates.join(", ");
        return `UP (${upList}) + Classic (${guidance.nonUPStates.join(", ")})`;
      }
      return epDisabledReason(mode, guidance) ?? "";
    }
    case "classic": {
      const all = epAllSelectedStates(guidance);
      if (!allowed) return epDisabledReason(mode, guidance) ?? "";
      return all.length === 0 ? "National validations" : `Validates ${all.join(", ")}`;
    }
    case "undecided":
      return guidance.undecidedPlansUnitaryPatent ? "Unitary Patent, because EP-UP is selected" : "Pre-grant EP only";
  }
}

export function epFallbackRouteEstimates(
  guidance: EPPathGuidanceResult,
  targetCurrency: string,
): EPRouteOptionEstimate[] {
  const modes: EPGrantPathMode[] = ["up", "up_plus_validation", "classic"];
  return modes.map((mode) => {
    const passedDate =
      mode === "up" || mode === "up_plus_validation"
        ? guidance.unitaryDeadlinePassed
        : mode === "classic"
          ? guidance.classicValidationDeadlinePassed
          : undefined;
    const passedNote = passedDate !== undefined ? `Passed (deadline was ${passedDate})` : undefined;
    const allowed = epGuidanceIsAllowed(guidance, mode) && passedNote === undefined;
    const est: EPRouteOptionEstimate = {
      mode,
      title: epGrantPathModeTitles[mode],
      detail: passedNote ?? epRouteDetail(mode, guidance),
      targetCurrency,
      targetMinorUnitsPerMajor: 100,
      missingFXCurrencies: [],
      isAllowed: allowed,
      isRecommended: allowed && guidance.recommendedMode === mode,
    };
    if (passedNote !== undefined) est.statusNote = passedNote;
    return est;
  });
}

export function computeEPRouteEstimates(
  planFn: (params: UnifiedFeePlanParams, data: EngineData) => FeePlannerReport,
  baseParams: UnifiedFeePlanParams,
  guidance: EPPathGuidanceResult,
  data: EngineData,
): EPRouteOptionEstimate[] {
  const effectiveGuidance: EPPathGuidanceResult = {
    ...guidance,
    upStates: [...guidance.upStates],
    nonUPStates: [...guidance.nonUPStates],
    allowedModes: [...guidance.allowedModes],
  };
  applyPassedDeadlineGuards(effectiveGuidance, baseParams.grantDate, baseParams.asOf);
  return epFallbackRouteEstimates(effectiveGuidance, baseParams.targetCurrency ?? "CAD").map((base) => {
    if (!base.isAllowed) return base;
    const params: UnifiedFeePlanParams = { ...baseParams };
    switch (base.mode) {
      case "up":
        params.epGrantPath = { unitaryPatent: { additionalClassicStates: [] } };
        break;
      case "up_plus_validation":
        params.epGrantPath = { unitaryPatent: { additionalClassicStates: effectiveGuidance.nonUPStates } };
        break;
      case "classic":
        params.epGrantPath = { classicValidation: { states: epAllSelectedStates(effectiveGuidance) } };
        break;
      case "undecided":
        params.epGrantPath = { undecided: {} };
        break;
    }
    try {
      const report = planFn(params, data);
      return {
        ...base,
        grandTotalMinor: report.grandTotalConvertedMinor,
        targetCurrency: report.targetCurrency,
        targetMinorUnitsPerMajor: report.targetMinorUnitsPerMajor,
        missingFXCurrencies: report.missingFXCurrencies,
      };
    } catch {
      return base;
    }
  });
}
