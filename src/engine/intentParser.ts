// Deterministic, zero-dependency intent parser and contextual suggestion ranker
// for the Command Palette / Intent Bar and WebMCP surface.
// Zero floats, zero em dashes, strictly role-neutral vocabulary.

export type IntentDateKey = "filing" | "priority" | "grant";
export type IntentShiftUnit = "d" | "w" | "m" | "y";
export type IntentEntity = "standard" | "small" | "micro";
export type IntentEPMode = "up" | "up_plus_validation" | "classic";

export type ParsedIntent =
  | { kind: "addOffices"; offices: string[]; label: string; detail: string }
  | { kind: "removeOffices"; offices: string[]; label: string; detail: string }
  | { kind: "setCurrency"; currency: string; label: string; detail: string }
  | { kind: "setEntity"; entity: IntentEntity; label: string; detail: string }
  | { kind: "setHorizonYears"; years: number; label: string; detail: string }
  | {
      kind: "shiftDate";
      dateKey: IntentDateKey;
      amount: number;
      unit: IntentShiftUnit;
      label: string;
      detail: string;
    }
  | { kind: "setRoute"; route: "pct" | "direct"; label: string; detail: string }
  | { kind: "setEpMode"; mode: IntentEPMode; label: string; detail: string }
  | { kind: "toggleEstimate"; target: "attorney" | "translation"; enable: boolean; label: string; detail: string }
  | { kind: "openCompare"; tab: "route" | "tiers" | "ep"; label: string; detail: string };

export interface ContextualSuggestionInput {
  activeOffices: readonly string[];
  translationOfficesNeedingEstimates: readonly string[];
  translationEnabled: boolean;
  attorneyEnabled: boolean;
  excessSurchargeCount: number;
  excessSurchargeOffices: readonly string[];
  missingFXCurrencies: readonly string[];
  hasEPPostGrant: boolean;
  epMode: "undecided" | "up" | "up_plus_validation" | "classic";
  recommendedEPMode?: "undecided" | "up" | "up_plus_validation" | "classic";
  whatIfCliffCount: number;
  unpaidPastDueCount: number;
  hasPriorDisclosure: boolean;
  mode: "fees" | "deadlines";
}

export interface ContextualSuggestion {
  id: string;
  label: string;
  detail: string;
  badge: string;
  intent: "cliff" | "surcharge" | "savings" | "verified" | "advisory";
  actionKey:
    | "enable-translation"
    | "review-excess-size"
    | "lookup-fx"
    | "apply-ep-recommended"
    | "compare-ep"
    | "inspect-cliffs"
    | "mark-past-paid"
    | "inspect-grace-timeline";
}

const ENTITY_ALIASES: Record<string, IntentEntity> = {
  standard: "standard",
  large: "standard",
  small: "small",
  micro: "micro",
};

const UNIT_MAP: Record<string, IntentShiftUnit> = {
  d: "d",
  day: "d",
  days: "d",
  w: "w",
  wk: "w",
  wks: "w",
  week: "w",
  weeks: "w",
  m: "m",
  mo: "m",
  mos: "m",
  month: "m",
  months: "m",
  y: "y",
  yr: "y",
  yrs: "y",
  year: "y",
  years: "y",
};

const UNIT_LABEL: Record<IntentShiftUnit, [string, string]> = {
  d: ["day", "days"],
  w: ["week", "weeks"],
  m: ["month", "months"],
  y: ["year", "years"],
};

const DATE_KEY_LABEL: Record<IntentDateKey, string> = {
  filing: "filing date",
  priority: "priority date",
  grant: "grant date",
};

const AMBIGUOUS_LOWERCASE_STOPWORDS = new Set([
  "in",
  "it",
  "my",
  "no",
  "at",
  "be",
  "id",
  "do",
  "is",
  "by",
  "or",
  "so",
  "am",
  "an",
  "as",
  "go",
  "he",
  "me",
  "we",
]);

function parseOfficeTokens(
  raw: string,
  knownOffices: ReadonlySet<string>,
  explicitSignPrefix: boolean,
): string[] {
  const rawParts = raw
    .split(/[\s,;+/]+/)
    .map((tok) => tok.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return [];
  const out: string[] = [];
  for (const rawTok of rawParts) {
    const code = rawTok.toUpperCase();
    // Fail closed if ANY token is not a valid known office code (prevents prose like "add note in plan" from matching IN).
    if (!knownOffices.has(code)) return [];
    // Guard single ambiguous lowercase 2-letter English stopwords (e.g. "drop it", "add in", "remove my")
    // unless explicitly prefixed with +/- or typed in uppercase.
    if (
      rawParts.length === 1 &&
      !explicitSignPrefix &&
      rawTok === rawTok.toLowerCase() &&
      AMBIGUOUS_LOWERCASE_STOPWORDS.has(rawTok)
    ) {
      return [];
    }
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Parses short natural-language or shorthand planner intents into a deterministic command.
 * Returns `null` when the query should fall back to standard command search.
 */
export function parseIntentQuery(
  rawQuery: string,
  knownOffices: ReadonlySet<string>,
  targetCurrencies: readonly string[],
): ParsedIntent | null {
  const trimmed = rawQuery.trim();
  if (!trimmed || trimmed.length > 120) return null;
  const lower = trimmed.toLowerCase();
  const currencySet = new Set(targetCurrencies.map((c) => c.toUpperCase()));

  // 1. Add offices: "add DE JP KR", "+DE +JP", "include AU SG"
  const addMatch = /^(add|include|\+)\s*([a-z0-9,\s+/]+)$/i.exec(trimmed);
  if (addMatch) {
    const verb = addMatch[1]!;
    const rest = addMatch[2]!.trim();
    const restLower = rest.toLowerCase();
    if (/^(?:attorney|counsel|lawyer|agent)\b/.test(restLower)) {
      return {
        kind: "toggleEstimate",
        target: "attorney",
        enable: true,
        label: "Enable attorney fee estimates",
        detail: "Include bundled attorney fee estimates in totals",
      };
    }
    if (/^translat/.test(restLower)) {
      return {
        kind: "toggleEstimate",
        target: "translation",
        enable: true,
        label: "Enable translation estimates",
        detail: "Include local-language translation estimates in totals",
      };
    }
    const offices = parseOfficeTokens(rest, knownOffices, verb === "+");
    if (offices.length > 0) {
      return {
        kind: "addOffices",
        offices,
        label: `Add office${offices.length === 1 ? "" : "s"}: ${offices.join(", ")}`,
        detail: "Update plan jurisdictions with live total preview",
      };
    }
  }

  // 2. Remove offices: "remove EP", "drop CN JP", "-DE"
  const removeMatch = /^(remove|drop|exclude|delete|-)\s*([a-z0-9,\s-]+)$/i.exec(trimmed);
  if (removeMatch) {
    const verb = removeMatch[1]!;
    const rest = removeMatch[2]!.trim();
    const restLower = rest.toLowerCase();
    if (/^(?:attorney|counsel|lawyer|agent)\b/.test(restLower)) {
      return {
        kind: "toggleEstimate",
        target: "attorney",
        enable: false,
        label: "Hide attorney fee estimates",
        detail: "Exclude attorney fee estimates from totals",
      };
    }
    if (/^translat/.test(restLower)) {
      return {
        kind: "toggleEstimate",
        target: "translation",
        enable: false,
        label: "Hide translation estimates",
        detail: "Exclude translation estimates from totals",
      };
    }
    const offices = parseOfficeTokens(rest.replace(/-/g, " "), knownOffices, verb === "-");
    if (offices.length > 0) {
      return {
        kind: "removeOffices",
        offices,
        label: `Remove office${offices.length === 1 ? "" : "s"}: ${offices.join(", ")}`,
        detail: "Remove selected jurisdictions from the active plan",
      };
    }
  }

  // 3. Shift dates: "shift filing +6m", "delay filing 3 months", "move priority -2m", "push grant +1y"
  const shiftMatch =
    /^(?:shift|move|delay|push|advance|earlier)\s+(?:the\s+)?(filing|priority|grant)(?:\s+date)?\s+(?:by\s+)?([+-]?\d{1,3})\s*(d|days?|w|wks?|weeks?|m|mos?|months?|y|yrs?|years?)\b/i.exec(
      trimmed,
    );
  if (shiftMatch) {
    const verb = trimmed.split(/\s+/)[0]!.toLowerCase();
    const dateKey = shiftMatch[1]!.toLowerCase() as IntentDateKey;
    const rawNum = Number.parseInt(shiftMatch[2]!, 10);
    const unit = UNIT_MAP[shiftMatch[3]!.toLowerCase()];
    const directionalBadSign =
      ((verb === "delay" || verb === "push") && rawNum < 0) ||
      ((verb === "advance" || verb === "earlier") && rawNum < 0);
    if (!directionalBadSign && Number.isInteger(rawNum) && rawNum !== 0 && Math.abs(rawNum) <= 240 && unit) {
      const signed = verb === "advance" || verb === "earlier" ? -Math.abs(rawNum) : rawNum;
      const absVal = Math.abs(signed);
      const unitWord = absVal === 1 ? UNIT_LABEL[unit][0] : UNIT_LABEL[unit][1];
      const dirWord = signed > 0 ? `+${signed}` : `${signed}`;
      return {
        kind: "shiftDate",
        dateKey,
        amount: signed,
        unit,
        label: `Stage What-If: shift ${DATE_KEY_LABEL[dateKey]} ${dirWord} ${unitWord}`,
        detail: "Preview cost delta and legal cliffs before applying",
      };
    }
  }

  // 4. Currency switch: "currency EUR", "budget in GBP", "convert to USD", or bare 3-letter currency code
  const currMatch =
    /^(?:(?:currency|budget\s+in|convert\s+to|in|use|set\s+currency(?:\s+to)?)\s+)?([a-z]{3})$/i.exec(trimmed);
  if (currMatch) {
    const code = currMatch[1]!.toUpperCase();
    if (currencySet.has(code)) {
      return {
        kind: "setCurrency",
        currency: code,
        label: `Switch target currency to ${code}`,
        detail: `Convert combined estimates and subtotals into ${code}`,
      };
    }
  }

  // 5. Entity tier: "small entity", "micro entity", "standard entity", "large entity"
  const entityMatch = /^(?:set\s+)?(standard|large|small|micro)(?:\s+entity(?:\s+tier)?)?$/i.exec(trimmed);
  if (entityMatch) {
    const entity = ENTITY_ALIASES[entityMatch[1]!.toLowerCase()];
    if (entity) {
      const display = entity === "standard" ? "Standard (Large)" : entity === "small" ? "Small" : "Micro";
      return {
        kind: "setEntity",
        entity,
        label: `Set entity tier to ${display}`,
        detail: "Recalculate office fee discounts for this entity size",
      };
    }
  }

  // 6. Horizon years: "5 years", "10 yrs", "15y", "20 year horizon"
  const yearsMatch =
    /^(?:(?:set\s+|horizon\s+|budget\s+|for\s+)?(\d{1,2})\s*(?:y|yr|yrs|year|years)(?:\s+horizon)?)$/i.exec(trimmed);
  if (yearsMatch) {
    const yrs = Number.parseInt(yearsMatch[1]!, 10);
    if (yrs >= 1 && yrs <= 20) {
      return {
        kind: "setHorizonYears",
        years: yrs,
        label: `Set fee horizon to Years 1-${yrs}`,
        detail: `Include filing and renewals through Year ${yrs}`,
      };
    }
  }

  // 7. Route / Strategy / Estimates / Comparisons
  if (/^(?:compare\s+)?(?:direct\s+vs\.?\s+pct|pct\s+vs\.?\s+direct|compare\s+routes?)$/.test(lower)) {
    return {
      kind: "openCompare",
      tab: "route",
      label: "Compare Direct vs. PCT filing routes",
      detail: "Open side-by-side cash-flow deferral and lifecycle delta",
    };
  }
  if (/^(?:compare\s+ep|up\s+vs\.?\s+classic|unitary\s+vs\.?\s+classic)$/.test(lower)) {
    return {
      kind: "openCompare",
      tab: "ep",
      label: "Compare EP Unitary Patent vs. Classic Validation",
      detail: "Inspect post-grant European coverage and total savings",
    };
  }
  if (/^(?:compare\s+npe|npe\s+tiers?)$/.test(lower)) {
    return {
      kind: "openCompare",
      tab: "tiers",
      label: "Compare NPE country tiers",
      detail: "Inspect incremental cost by jurisdiction tier",
    };
  }
  if (/^(?:switch\s+to\s+pct|use\s+pct|pct\s+route|enable\s+pct)$/.test(lower)) {
    return {
      kind: "setRoute",
      route: "pct",
      label: "Switch filing route to PCT National Phase",
      detail: "Defer national phase filings to 30/31 months",
    };
  }
  if (/^(?:switch\s+to\s+direct|use\s+direct|direct\s+filing|direct\s+route)$/.test(lower)) {
    return {
      kind: "setRoute",
      route: "direct",
      label: "Switch filing route to Direct Filing",
      detail: "File directly in target offices without PCT",
    };
  }
  if (/^(?:unitary\s+patent|ep\s+up|use\s+up)$/.test(lower)) {
    return {
      kind: "setEpMode",
      mode: "up",
      label: "Set EP post-grant path to Unitary Patent",
      detail: "Single EUR renewal covering participating UP states",
    };
  }
  if (/^(?:up\s*\+\s*validation|up\s+plus\s+validation)$/.test(lower)) {
    return {
      kind: "setEpMode",
      mode: "up_plus_validation",
      label: "Set EP post-grant path to UP + Validation",
      detail: "Combine Unitary Patent with non-UP EPC validations",
    };
  }
  if (/^(?:classic\s+validation|ep\s+classic)$/.test(lower)) {
    return {
      kind: "setEpMode",
      mode: "classic",
      label: "Set EP post-grant path to Classic Validation",
      detail: "Separate national validations across target EPC states",
    };
  }
  if (/^(?:enable|show|turn\s+on)\s+translat/.test(lower)) {
    return {
      kind: "toggleEstimate",
      target: "translation",
      enable: true,
      label: "Enable translation estimates",
      detail: "Include local-language translation estimates in totals",
    };
  }
  if (/^(?:disable|hide|turn\s+off)\s+translat/.test(lower)) {
    return {
      kind: "toggleEstimate",
      target: "translation",
      enable: false,
      label: "Hide translation estimates",
      detail: "Exclude translation estimates from totals",
    };
  }
  if (/^(?:enable|show|turn\s+on)\s+(?:attorney|counsel|lawyer|agent)/.test(lower)) {
    return {
      kind: "toggleEstimate",
      target: "attorney",
      enable: true,
      label: "Enable attorney fee estimates",
      detail: "Include bundled attorney fee estimates in totals",
    };
  }
  if (/^(?:disable|hide|turn\s+off)\s+(?:attorney|counsel|lawyer|agent)/.test(lower)) {
    return {
      kind: "toggleEstimate",
      target: "attorney",
      enable: false,
      label: "Hide attorney fee estimates",
      detail: "Exclude attorney fee estimates from totals",
    };
  }

  return null;
}

/**
 * Ranks top deterministic next actions from live plan state (max 4 suggestions)
 * so empty-query Cmd+K surfaces high-value contextual actions first.
 */
export function computeContextualSuggestions(input: ContextualSuggestionInput): ContextualSuggestion[] {
  const out: ContextualSuggestion[] = [];

  if (input.whatIfCliffCount > 0) {
    out.push({
      id: "suggest:inspect-cliffs",
      label: `Inspect ${input.whatIfCliffCount} active legal cliff${input.whatIfCliffCount === 1 ? "" : "s"}`,
      detail: "Open Project Deadlines timeline to review statutory cliff alerts",
      badge: "Cliff",
      intent: "cliff",
      actionKey: "inspect-cliffs",
    });
  }

  if (input.missingFXCurrencies.length > 0) {
    out.push({
      id: "suggest:lookup-fx",
      label: `Fetch live FX rates (${input.missingFXCurrencies.join(", ")})`,
      detail: "Convert missing currencies into a single combined total",
      badge: "FX",
      intent: "surcharge",
      actionKey: "lookup-fx",
    });
  }

  if (!input.translationEnabled && input.translationOfficesNeedingEstimates.length > 0) {
    const list = input.translationOfficesNeedingEstimates.slice(0, 4).join(", ");
    out.push({
      id: "suggest:enable-translation",
      label: `Enable translation estimates (${list})`,
      detail: "Active jurisdictions require or conditionally require local translation",
      badge: "Missing cost",
      intent: "surcharge",
      actionKey: "enable-translation",
    });
  }

  if (input.excessSurchargeCount > 0) {
    const list = input.excessSurchargeOffices.slice(0, 4).join(", ");
    out.push({
      id: "suggest:review-excess-size",
      label: `Review excess claim/size surcharge (${list})`,
      detail: `${input.excessSurchargeCount} surcharge item${input.excessSurchargeCount === 1 ? "" : "s"} active in current estimate`,
      badge: "Surcharge",
      intent: "surcharge",
      actionKey: "review-excess-size",
    });
  }

  if (input.hasEPPostGrant && input.epMode === "undecided") {
    if (input.recommendedEPMode && input.recommendedEPMode !== "undecided") {
      const modeName =
        input.recommendedEPMode === "up"
          ? "Unitary Patent"
          : input.recommendedEPMode === "up_plus_validation"
            ? "UP + Validation"
            : "Classic Validation";
      out.push({
        id: "suggest:apply-ep-recommended",
        label: `Apply EP post-grant path: ${modeName}`,
        detail: "Covers all selected European states for grant and renewals",
        badge: "EP Path",
        intent: "savings",
        actionKey: "apply-ep-recommended",
      });
    } else {
      out.push({
        id: "suggest:compare-ep",
        label: "Compare EP Unitary Patent vs. Classic",
        detail: "Choose a post-grant European validation strategy",
        badge: "EP Path",
        intent: "savings",
        actionKey: "compare-ep",
      });
    }
  }

  if (input.unpaidPastDueCount > 0) {
    out.push({
      id: "suggest:mark-past-paid",
      label: `Mark ${input.unpaidPastDueCount} past-dated fee${input.unpaidPastDueCount === 1 ? "" : "s"} as paid`,
      detail: "Isolate remaining future budget from already-incurred fees",
      badge: "Budget",
      intent: "verified",
      actionKey: "mark-past-paid",
    });
  }

  if (input.hasPriorDisclosure && input.mode === "fees") {
    out.push({
      id: "suggest:inspect-grace-timeline",
      label: "Inspect prior-disclosure grace windows on Timeline",
      detail: "Check US/CA grace periods vs. strict novelty jurisdictions",
      badge: "Grace",
      intent: "cliff",
      actionKey: "inspect-grace-timeline",
    });
  }

  return out.slice(0, 4);
}
