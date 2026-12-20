// Pure civil-day relative/linked project dates (`DateSpec`) and cycle-safe cascade resolver
// built exclusively over `src/engine/dates.ts` (zero JS `Date` timezone drift).
// Port of PTService Interface/DateSpec.swift.

import { addMonths, isDate } from "./dates.ts";

export type ProjectDateKey = "disclosure" | "priority" | "filing" | "pctFiling" | "grant";

export const PROJECT_DATE_KEYS: readonly ProjectDateKey[] = [
  "disclosure",
  "priority",
  "filing",
  "pctFiling",
  "grant",
] as const;

export const PROJECT_DATE_LABELS: Record<ProjectDateKey, string> = {
  disclosure: "Disclosure",
  priority: "Priority",
  filing: "Filing",
  pctFiling: "PCT Filing",
  grant: "Grant",
};

/** Canonical timeline milestone identifier for a project date (`"user.date.<key>"`). */
export function timelineMilestoneID(key: ProjectDateKey): string {
  return `user.date.${key}`;
}

/** Inverse lookup from `"user.date.<key>"` to `ProjectDateKey`. */
export function fromTimelineMilestoneID(id: string): ProjectDateKey | undefined {
  if (!id.startsWith("user.date.")) return undefined;
  const raw = id.slice("user.date.".length);
  return (PROJECT_DATE_KEYS as readonly string[]).includes(raw) ? (raw as ProjectDateKey) : undefined;
}

export type DateSpecMode = "Fixed" | "Linked";
export type DateOffsetUnit = "mo" | "yr";

export interface DateSpec {
  enabled: boolean;
  mode: DateSpecMode;
  fixedDay: string;
  anchor: ProjectDateKey;
  offsetValue: number;
  offsetUnit: DateOffsetUnit;
}

export type DateSpecParseErrorKind = "invalidExpression" | "missingAnchor" | "cycleDetected" | "outOfRange";

export class DateSpecParseError extends Error {
  readonly kind: DateSpecParseErrorKind;
  constructor(kind: DateSpecParseErrorKind, message: string) {
    super(message);
    this.name = "DateSpecParseError";
    this.kind = kind;
  }

  static invalidExpression(raw: string): DateSpecParseError {
    return new DateSpecParseError(
      "invalidExpression",
      `invalid date expression '${raw}' (use YYYY-MM-DD or relative syntax like filed+3y, priority+12m, priority-6m, today+6m)`,
    );
  }

  static missingAnchor(key: ProjectDateKey, anchor: ProjectDateKey): DateSpecParseError {
    return new DateSpecParseError(
      "missingAnchor",
      `date '${key}' references anchor '${anchor}' which was not provided`,
    );
  }

  static cycleDetected(keys: ProjectDateKey[]): DateSpecParseError {
    return new DateSpecParseError("cycleDetected", `circular date dependency involving ${keys.join(" -> ")}`);
  }

  static outOfRange(detail: string): DateSpecParseError {
    return new DateSpecParseError("outOfRange", `date offset out of range: ${detail}`);
  }
}

export function totalMonthsForOffset(value: number, unit: DateOffsetUnit): number {
  return unit === "yr" ? value * 12 : value;
}

export function dateSpecLinkSummary(spec: DateSpec, anchorLabel?: string): string {
  const name = anchorLabel ?? PROJECT_DATE_LABELS[spec.anchor];
  if (spec.offsetValue === 0) return `${name} + 0 ${spec.offsetUnit}`;
  const sign = spec.offsetValue > 0 ? "+" : "\u2212";
  return `${name} ${sign} ${Math.abs(spec.offsetValue)} ${spec.offsetUnit}`;
}

/** Parses CLI/expression anchor tokens (`disclosure`, `priority`, `filed`/`filing`, `pct-filed`/`pctFiling`, `granted`/`grant`). */
export function parseAnchorToken(raw: string): ProjectDateKey | undefined {
  const cleaned = raw.trim().toLowerCase().replaceAll("_", "").replaceAll("-", "");
  switch (cleaned) {
    case "disclosure":
    case "disc":
      return "disclosure";
    case "priority":
    case "prio":
      return "priority";
    case "filing":
    case "filed":
    case "direct":
    case "directfiling":
      return "filing";
    case "pctfiling":
    case "pctfiled":
    case "pct":
      return "pctFiling";
    case "grant":
    case "granted":
      return "grant";
    default:
      return undefined;
  }
}

export function defaultDateSpecs(today: string): Record<ProjectDateKey, DateSpec> {
  const grantDefault = addMonths(today, 36) ?? today;
  const priorityDefault = addMonths(today, -12) ?? today;
  return {
    disclosure: {
      enabled: false,
      mode: "Fixed",
      fixedDay: today,
      anchor: "filing",
      offsetValue: -6,
      offsetUnit: "mo",
    },
    priority: {
      enabled: false,
      mode: "Fixed",
      fixedDay: priorityDefault,
      anchor: "filing",
      offsetValue: -12,
      offsetUnit: "mo",
    },
    filing: {
      enabled: true,
      mode: "Fixed",
      fixedDay: today,
      anchor: "priority",
      offsetValue: 12,
      offsetUnit: "mo",
    },
    pctFiling: {
      enabled: true,
      mode: "Fixed",
      fixedDay: today,
      anchor: "filing",
      offsetValue: 12,
      offsetUnit: "mo",
    },
    grant: {
      enabled: true,
      mode: "Linked",
      fixedDay: grantDefault,
      anchor: "filing",
      offsetValue: 3,
      offsetUnit: "yr",
    },
  };
}

export function defaultLinkSettings(
  key: ProjectDateKey,
  available: readonly ProjectDateKey[],
): { anchor: ProjectDateKey; value: number; unit: DateOffsetUnit } | undefined {
  const first = available[0];
  switch (key) {
    case "disclosure":
      if (available.includes("priority")) return { anchor: "priority", value: -6, unit: "mo" };
      if (available.includes("filing")) return { anchor: "filing", value: -6, unit: "mo" };
      return first ? { anchor: first, value: -6, unit: "mo" } : undefined;
    case "priority":
      if (available.includes("filing")) return { anchor: "filing", value: -12, unit: "mo" };
      if (available.includes("pctFiling")) return { anchor: "pctFiling", value: -12, unit: "mo" };
      return first ? { anchor: first, value: -12, unit: "mo" } : undefined;
    case "filing":
      if (available.includes("priority")) return { anchor: "priority", value: 12, unit: "mo" };
      if (available.includes("disclosure")) return { anchor: "disclosure", value: 6, unit: "mo" };
      return first ? { anchor: first, value: 12, unit: "mo" } : undefined;
    case "pctFiling":
      if (available.includes("priority")) return { anchor: "priority", value: 12, unit: "mo" };
      if (available.includes("filing")) return { anchor: "filing", value: 12, unit: "mo" };
      return first ? { anchor: first, value: 12, unit: "mo" } : undefined;
    case "grant":
      if (available.includes("filing")) return { anchor: "filing", value: 3, unit: "yr" };
      if (available.includes("pctFiling")) return { anchor: "pctFiling", value: 3, unit: "yr" };
      if (available.includes("priority")) return { anchor: "priority", value: 4, unit: "yr" };
      return first ? { anchor: first, value: 3, unit: "yr" } : undefined;
  }
}

function transitivelyDepends(
  node: ProjectDateKey,
  target: ProjectDateKey,
  specs: Partial<Record<ProjectDateKey, DateSpec>>,
): boolean {
  let current = node;
  const visited = new Set<ProjectDateKey>([node]);
  while (true) {
    const spec = specs[current];
    if (!spec || !spec.enabled || spec.mode !== "Linked") break;
    const next = spec.anchor;
    if (next === target) return true;
    if (visited.has(next)) break;
    visited.add(next);
    current = next;
  }
  return false;
}

/** Returns enabled anchor keys that `key` may link to without creating a self-loop or transitive cycle. */
export function availableAnchors(
  key: ProjectDateKey,
  specs: Partial<Record<ProjectDateKey, DateSpec>>,
  allowedKeys?: ReadonlySet<ProjectDateKey>,
): ProjectDateKey[] {
  return PROJECT_DATE_KEYS.filter((candidate) => {
    if (allowedKeys && !allowedKeys.has(candidate)) return false;
    if (candidate === key || !specs[candidate]?.enabled) return false;
    return !transitivelyDepends(candidate, key, specs);
  });
}

/** Clamps an offset value to the UI stepper bounds (`-10...20` years, `-120...240` months). */
export function clampDateOffset(value: number, unit: DateOffsetUnit): number {
  const lo = unit === "yr" ? -10 : -120;
  const hi = unit === "yr" ? 20 : 240;
  return Math.max(lo, Math.min(hi, Math.trunc(value)));
}

/** Pure integer unit conversion when toggling between months and years (half-up rounding, zero floats). */
export function convertDateOffset(value: number, from: DateOffsetUnit, to: DateOffsetUnit): number {
  if (from === to) return clampDateOffset(value, to);
  if (from === "mo" && to === "yr") {
    if (value === 0) return 0;
    const sign = value < 0 ? -1 : 1;
    const absVal = Math.abs(Math.trunc(value));
    const years = Math.max(1, Math.trunc((absVal + 6) / 12)) * sign;
    return clampDateOffset(years, "yr");
  }
  return clampDateOffset(Math.trunc(value) * 12, "mo");
}

/** Resolves every enabled date deterministically using pure civil-day arithmetic with cycle protection. */
export function resolveAllDateSpecs(
  specs: Partial<Record<ProjectDateKey, DateSpec>>,
  today?: string,
): Partial<Record<ProjectDateKey, string>> {
  const cache: Partial<Record<ProjectDateKey, string>> = {};
  const resolve = (key: ProjectDateKey, visiting: Set<ProjectDateKey>): string | undefined => {
    const hit = cache[key];
    if (hit !== undefined) return hit;
    const spec = specs[key];
    if (!spec || !spec.enabled) return undefined;
    if (spec.mode === "Fixed" || visiting.has(key)) {
      cache[key] = spec.fixedDay;
      return spec.fixedDay;
    }
    const nextVisiting = new Set(visiting);
    nextVisiting.add(key);
    const anchorDay = resolve(spec.anchor, nextVisiting);
    if (anchorDay !== undefined) {
      const shifted = addMonths(anchorDay, totalMonthsForOffset(spec.offsetValue, spec.offsetUnit)) ?? spec.fixedDay;
      cache[key] = shifted;
      return shifted;
    }
    const fallback = today ?? spec.fixedDay;
    cache[key] = fallback;
    return fallback;
  };
  for (const key of PROJECT_DATE_KEYS) {
    resolve(key, new Set());
  }
  return cache;
}

/** Resolves specs taking into account the "direct filing is earliest priority" synchronization rule. */
export function resolveEffectiveDateSpecs(
  specs: Partial<Record<ProjectDateKey, DateSpec>>,
  filingIsEarliestPriority: boolean,
  baseFilingIsPCT: boolean,
): Partial<Record<ProjectDateKey, string>> {
  const effective: Partial<Record<ProjectDateKey, DateSpec>> = { ...specs };
  const filingSpec = effective.filing;
  if (!baseFilingIsPCT && filingIsEarliestPriority && filingSpec?.enabled) {
    if (filingSpec.mode === "Linked" && filingSpec.anchor === "priority") {
      effective.filing = { ...filingSpec, mode: "Fixed" };
    }
    effective.priority = {
      enabled: true,
      mode: "Linked",
      fixedDay: filingSpec.fixedDay,
      anchor: "filing",
      offsetValue: 0,
      offsetUnit: "mo",
    };
  }
  return resolveAllDateSpecs(effective);
}

/**
 * Parses an absolute ISO date (`"2026-03-15"`) or relative expression (`"filed+3y"`, `"priority+12m"`,
 * `"priority-6m"`, `"pct-filed+18m"`, `"today+6m"`, `"today"`) into a `DateSpec`.
 */
export function parseDateExpression(raw: string, today: string): DateSpec {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw DateSpecParseError.invalidExpression(raw);
  if (isDate(trimmed)) {
    return {
      enabled: true,
      mode: "Fixed",
      fixedDay: trimmed,
      anchor: "filing",
      offsetValue: 0,
      offsetUnit: "mo",
    };
  }

  const compact = trimmed.replace(/\s+/g, "");
  const lower = compact.toLowerCase();

  let splitIndex = -1;
  for (let i = 1; i < lower.length - 1; i++) {
    const ch = lower[i];
    const nextCode = lower.charCodeAt(i + 1);
    if ((ch === "+" || ch === "-") && nextCode >= 0x30 && nextCode <= 0x39) {
      splitIndex = i;
    }
  }

  let anchorPart: string;
  let offsetValue: number;
  let offsetUnit: DateOffsetUnit;

  if (splitIndex >= 0) {
    anchorPart = lower.slice(0, splitIndex);
    const sign = lower[splitIndex] === "-" ? -1 : 1;
    const remainder = lower.slice(splitIndex + 1);
    let numDigits = "";
    let unitPart = "";
    for (let i = 0; i < remainder.length; i++) {
      const ch = remainder[i];
      const code = remainder.charCodeAt(i);
      if (unitPart.length === 0 && code >= 0x30 && code <= 0x39) {
        numDigits += ch;
      } else {
        unitPart += ch;
      }
    }
    if (numDigits.length === 0) throw DateSpecParseError.invalidExpression(raw);
    const magnitude = Number(numDigits);
    if (!Number.isSafeInteger(magnitude)) throw DateSpecParseError.outOfRange(raw);
    switch (unitPart) {
      case "m":
      case "mo":
      case "mon":
      case "month":
      case "months":
        offsetUnit = "mo";
        if (magnitude > 240) throw DateSpecParseError.outOfRange(raw);
        offsetValue = sign * magnitude;
        break;
      case "y":
      case "yr":
      case "yrs":
      case "year":
      case "years":
        offsetUnit = "yr";
        if (magnitude > 25) throw DateSpecParseError.outOfRange(raw);
        offsetValue = sign * magnitude;
        break;
      default:
        throw DateSpecParseError.invalidExpression(raw);
    }
  } else {
    anchorPart = lower;
    offsetValue = 0;
    offsetUnit = "mo";
  }

  if (anchorPart === "today" || anchorPart === "asof" || anchorPart === "as-of") {
    const resolved = addMonths(today, totalMonthsForOffset(offsetValue, offsetUnit));
    if (resolved === undefined) throw DateSpecParseError.outOfRange(raw);
    return {
      enabled: true,
      mode: "Fixed",
      fixedDay: resolved,
      anchor: "filing",
      offsetValue: 0,
      offsetUnit: "mo",
    };
  }

  const anchor = parseAnchorToken(anchorPart);
  if (anchor === undefined) throw DateSpecParseError.invalidExpression(raw);
  return {
    enabled: true,
    mode: "Linked",
    fixedDay: today,
    anchor,
    offsetValue,
    offsetUnit,
  };
}

/**
 * Strict CLI expression resolver: parses every supplied expression, rejects missing anchors and cycles,
 * and returns deterministic `YYYY-MM-DD` civil-day results.
 */
export function resolveDateExpressions(
  expressions: Partial<Record<ProjectDateKey, string>>,
  today: string,
): Partial<Record<ProjectDateKey, string>> {
  if (!isDate(today)) {
    throw DateSpecParseError.invalidExpression(today);
  }
  const specs: Partial<Record<ProjectDateKey, DateSpec>> = {};
  for (const key of PROJECT_DATE_KEYS) {
    const expr = expressions[key];
    if (expr !== undefined) {
      specs[key] = parseDateExpression(expr, today);
    }
  }
  const cache: Partial<Record<ProjectDateKey, string>> = {};
  const resolve = (key: ProjectDateKey, path: ProjectDateKey[]): string => {
    const hit = cache[key];
    if (hit !== undefined) return hit;
    const spec = specs[key];
    if (!spec) {
      throw DateSpecParseError.missingAnchor(path[path.length - 1] ?? key, key);
    }
    if (spec.mode === "Fixed") {
      cache[key] = spec.fixedDay;
      return spec.fixedDay;
    }
    if (path.includes(key)) {
      throw DateSpecParseError.cycleDetected([...path, key]);
    }
    if (!specs[spec.anchor]) {
      throw DateSpecParseError.missingAnchor(key, spec.anchor);
    }
    const anchorDay = resolve(spec.anchor, [...path, key]);
    const shifted = addMonths(anchorDay, totalMonthsForOffset(spec.offsetValue, spec.offsetUnit));
    if (shifted === undefined) {
      throw DateSpecParseError.outOfRange(`${key}=${dateSpecLinkSummary(spec)}`);
    }
    cache[key] = shifted;
    return shifted;
  };
  for (const key of PROJECT_DATE_KEYS) {
    if (specs[key] !== undefined) {
      resolve(key, []);
    }
  }
  return cache;
}

export const DateSpecResolver = {
  defaultSpecs: defaultDateSpecs,
  defaultLinkSettings,
  availableAnchors,
  clampOffset: clampDateOffset,
  convertOffset: convertDateOffset,
  resolveAll: resolveAllDateSpecs,
  resolveEffective: resolveEffectiveDateSpecs,
  parseExpression: parseDateExpression,
  resolveExpressions: resolveDateExpressions,
} as const;
