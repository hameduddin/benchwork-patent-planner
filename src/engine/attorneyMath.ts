// Pure-integer currency math, per-word translation rate parsing/formatting, canonical fallback defaults,
// and CLI override parsers matching Swift PTFees AttorneyFeeMath & PTCLI FeesPlanningParityHelpers.
// Zero floats, zero I/O.

import { minorUnitsPerMajor as fxMinorUnitsPerMajor } from "./fx.ts";
import type {
  AttorneyFallbackDefaults,
  AttorneyFeeEstimate,
  AttorneyFeeOverride,
  PresetsTable,
  TranslationRateOverride,
} from "./types.ts";

/** Standard currency choices presented in attorney/translation override pickers. */
export const ATTORNEY_CURRENCIES: readonly string[] = ["USD", "CAD", "EUR", "GBP", "CHF", "AUD", "JPY"] as const;

/** Exact 9 zero-decimal ISO-4217 currencies where `1 minor unit = 1 major unit` (Swift AttorneyFeeMath.zeroDecimalCurrencies). */
export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "CLP",
  "COP",
  "HUF",
  "IDR",
  "ISK",
  "JPY",
  "KRW",
  "VND",
  "XAF",
]);

const INT64_MAX = 9223372036854775807n;

/** Minor units per major unit for attorney/translation input math (1 for zero-decimal currencies, 100 otherwise). */
export function attorneyMinorUnitsPerMajor(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.trim().toUpperCase()) ? 1 : 100;
}

function normalizeAttorneyDecimal(text: string, mode: "money" | "rate"): string | undefined {
  const trimmed = text.trim().replace(/[\u00a0\u202f]/g, " ");
  if (trimmed.length === 0 || trimmed.startsWith("-") || trimmed.startsWith("+")) return undefined;
  if (!/^[0-9., ]+$/.test(trimmed)) return undefined;
  let s = trimmed;
  if (s.includes(" ")) {
    const sepIdx = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
    const wholePart = sepIdx >= 0 ? s.slice(0, sepIdx) : s;
    const rest = sepIdx >= 0 ? s.slice(sepIdx) : "";
    if (!/^\d{1,3}( \d{3})+$/.test(wholePart) || rest.includes(" ")) return undefined;
    s = wholePart.replaceAll(" ", "") + rest;
  }
  const hasComma = s.includes(",");
  const hasDot = s.includes(".");
  if (hasComma && hasDot) {
    const lastComma = s.lastIndexOf(",");
    const lastDot = s.lastIndexOf(".");
    if (lastComma > lastDot) {
      const whole = s.slice(0, lastComma);
      const frac = s.slice(lastComma + 1);
      if (!/^\d{1,3}(\.\d{3})+$/.test(whole) || !/^\d+$/.test(frac)) return undefined;
      return `${whole.replaceAll(".", "")}.${frac}`;
    }
    const whole = s.slice(0, lastDot);
    const frac = s.slice(lastDot + 1);
    if (!/^\d{1,3}(,\d{3})+$/.test(whole) || !/^\d+$/.test(frac)) return undefined;
    return `${whole.replaceAll(",", "")}.${frac}`;
  }
  if (hasComma) {
    const parts = s.split(",");
    if (parts.length > 2) {
      if (!/^\d{1,3}(,\d{3})+$/.test(s)) return undefined;
      return s.replaceAll(",", "");
    }
    const [a, b] = parts;
    if (!/^\d*$/.test(a) || !/^\d+$/.test(b)) return undefined;
    if (mode === "rate") return `${a.length === 0 ? "0" : a}.${b}`;
    if (b.length !== 3 || a === "" || a === "0") return `${a.length === 0 ? "0" : a}.${b}`;
    if (/^[1-9]\d{0,2}$/.test(a)) return `${a}${b}`;
    return undefined;
  }
  return s;
}

/** Parses major-unit currency text (e.g. `"2500"`, `"2,500.50"`, `"1,52"`, `".50"`) into integer minor units with zero float drift. */
export function parseMajorToMinor(text: string, currency: string): number | undefined {
  const cleaned = normalizeAttorneyDecimal(text, "money");
  if (!cleaned) return undefined;
  const minorUnits = attorneyMinorUnitsPerMajor(currency);
  const maxFrac = minorUnits === 1 ? 0 : 2;
  const parts = cleaned.split(".");
  if (parts.length > 2) return undefined;
  const rawWhole = parts[0];
  const fracStr = parts.length === 2 ? parts[1] : "";
  if (rawWhole.length === 0 && fracStr.length === 0) return undefined;
  const wholeStr = rawWhole.length === 0 ? "0" : rawWhole;
  if (!/^[0-9]+$/.test(wholeStr) || !/^[0-9]*$/.test(fracStr)) return undefined;
  if (fracStr.length > maxFrac) return undefined;
  const whole = BigInt(wholeStr);
  const frac = maxFrac === 0 ? 0n : BigInt(fracStr.padEnd(maxFrac, "0"));
  const total = whole * BigInt(minorUnits) + frac;
  if (total < 0n || total > INT64_MAX || total > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(total);
}

/** Parses per-word rate text (e.g. `"0.28"`, `"0,28"` in USD -> `28000` minor units per 1,000 words) via pure integer parsing. */
export function parsePerWordRateToMinorPer1000(text: string, currency: string): number | undefined {
  const cleaned = normalizeAttorneyDecimal(text, "rate");
  if (!cleaned) return undefined;
  const minorUnits = attorneyMinorUnitsPerMajor(currency);
  const maxFrac = minorUnits === 1 ? 3 : 5;
  const scale = BigInt(minorUnits * 1000);
  const parts = cleaned.split(".");
  if (parts.length > 2) return undefined;
  const rawWhole = parts[0];
  const fracStr = parts.length === 2 ? parts[1] : "";
  if (rawWhole.length === 0 && fracStr.length === 0) return undefined;
  const wholeStr = rawWhole.length === 0 ? "0" : rawWhole;
  if (!/^[0-9]+$/.test(wholeStr) || !/^[0-9]*$/.test(fracStr)) return undefined;
  if (fracStr.length > maxFrac) return undefined;
  const whole = BigInt(wholeStr);
  const frac = BigInt(fracStr.padEnd(maxFrac, "0"));
  const total = whole * scale + frac;
  if (total < 0n || total > INT64_MAX || total > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(total);
}

/** Formats integer minor units as clean user-editable major-unit text (`250000` USD -> `"2500"`, `250050` -> `"2500.50"`). */
export function formatMajorInput(minor: number, currency: string): string {
  const m = Math.max(0, Math.trunc(minor));
  const units = attorneyMinorUnitsPerMajor(currency);
  if (units === 1) return String(m);
  const whole = Math.trunc(m / units);
  const frac = m % units;
  if (frac === 0) return String(whole);
  return `${whole}.${frac < 10 ? `0${frac}` : String(frac)}`;
}

/** Formats integer minor-units-per-1,000-words as clean per-word text (`28000` USD -> `"0.28"`, `32000` JPY -> `"32"`). */
export function formatPerWordInput(ratePer1000: number, currency: string): string {
  const r = Math.max(0, Math.trunc(ratePer1000));
  const units = attorneyMinorUnitsPerMajor(currency);
  const maxFrac = units === 1 ? 3 : 5;
  const scale = units * 1000;
  const whole = Math.trunc(r / scale);
  const rem = r % scale;
  if (rem === 0) {
    return units === 1 ? String(whole) : `${whole}.00`;
  }
  let frac = String(rem).padStart(maxFrac, "0");
  const minDigits = units === 1 ? 0 : 2;
  while (frac.length > minDigits && frac.endsWith("0")) {
    frac = frac.slice(0, -1);
  }
  return frac.length === 0 ? String(whole) : `${whole}.${frac}`;
}

let activeFallbackDefaults: AttorneyFallbackDefaults | undefined;

/** Hydrates fallback attorney defaults from the loaded `tables/presets.json` table. */
export function setAttorneyFallbackDefaults(fallback: AttorneyFallbackDefaults): void {
  activeFallbackDefaults = fallback;
}

/** Builds a fallback `AttorneyFeeEstimate` for `office` sourced from `tables/presets.json`. */
export function fallbackAttorneyEstimate(
  office: string,
  presets?: PresetsTable,
): AttorneyFeeEstimate {
  const fb = presets?.attorneyFallback ?? activeFallbackDefaults;
  if (!fb) {
    throw new Error("presets.json attorneyFallback not loaded; call loadEngineData() or pass presets");
  }
  return {
    office: office.trim().toUpperCase(),
    currency: fb.currency,
    firstFiling: fb.firstFiling,
    nationalPhase: fb.nationalPhase,
    examination: fb.examination,
    grant: fb.grant,
    maintenancePerYear: fb.maintenancePerYear,
    translationCurrency: fb.translationCurrency,
    translationRatePer1000Words: fb.translationRatePer1000Words,
    notes: "",
    associates: [],
  };
}

function splitCSV(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Parses repeatable `--attorney-override US:filing=4500,exam=2500:USD` into `Record<string, AttorneyFeeOverride>`.
 * Throws an Error with exact Swift `FeesPlanningParityHelpers.parseAttorneyOverrides` messages on invalid input.
 */
export function parseAttorneyOverrides(
  rawItems: string[],
  prefix: string,
  onError: (msg: string) => Error = (m) => new Error(m),
): Record<string, AttorneyFeeOverride> {
  const out: Record<string, AttorneyFeeOverride> = {};
  for (const raw of rawItems) {
    const trimmed = raw.trim();
    const segments = trimmed.split(":");
    if (segments.length < 2 || segments.length > 3) {
      throw onError(`${prefix}: invalid --attorney-override '${raw}' (use OFFICE:filing=4500,exam=2500[:USD])`);
    }
    const office = segments[0].trim().toUpperCase();
    const pairsRaw = segments[1].trim();
    const currency = (segments.length === 3 ? segments[2] : "USD").trim().toUpperCase();
    if (office.length === 0 || currency.length !== 3 || fxMinorUnitsPerMajor(currency) === undefined) {
      throw onError(`${prefix}: invalid office or currency in --attorney-override '${raw}'`);
    }
    const pairs = splitCSV(pairsRaw);
    if (pairs.length === 0) {
      throw onError(`${prefix}: --attorney-override '${raw}' requires at least one stage=amount pair`);
    }
    const ov: AttorneyFeeOverride = out[office] ? { ...out[office], currency } : { currency };
    for (const pair of pairs) {
      const eq = pair.indexOf("=");
      if (eq < 0) {
        throw onError(`${prefix}: invalid stage override '${pair}' in --attorney-override '${raw}'`);
      }
      const rawKey = pair.slice(0, eq);
      const stageKey = rawKey.trim().toLowerCase().replaceAll("-", "").replaceAll("_", "");
      const amountText = pair.slice(eq + 1).trim();
      const minor = parseMajorToMinor(amountText, currency);
      if (minor === undefined) {
        throw onError(`${prefix}: invalid amount '${amountText}' for ${currency} in --attorney-override '${raw}'`);
      }
      switch (stageKey) {
        case "filing":
        case "firstfiling":
          ov.firstFiling = minor;
          break;
        case "npe":
        case "nationalphase":
          ov.nationalPhase = minor;
          break;
        case "exam":
        case "examination":
          ov.examination = minor;
          break;
        case "grant":
          ov.grant = minor;
          break;
        case "maint":
        case "maintenance":
        case "maintenanceperyear":
        case "renewal":
        case "renewals":
          ov.maintenancePerYear = minor;
          break;
        default:
          throw onError(
            `${prefix}: unknown stage '${rawKey}' in --attorney-override (use filing, npe, exam, grant, maint)`,
          );
      }
    }
    out[office] = ov;
  }
  return out;
}

/**
 * Parses repeatable `--translation-rate JP=0.28:USD` (or `JP=0.28`) into `Record<string, TranslationRateOverride>`.
 * Throws an Error with exact Swift `FeesPlanningParityHelpers.parseTranslationRateOverrides` messages on invalid input.
 */
export function parseTranslationRateOverrides(
  rawItems: string[],
  prefix: string,
  onError: (msg: string) => Error = (m) => new Error(m),
): Record<string, TranslationRateOverride> {
  const out: Record<string, TranslationRateOverride> = {};
  for (const raw of rawItems) {
    for (const entry of splitCSV(raw)) {
      const eq = entry.indexOf("=");
      if (eq < 0) {
        throw onError(`${prefix}: invalid --translation-rate '${entry}' (use OFFICE=0.28[:USD])`);
      }
      const office = entry.slice(0, eq).trim().toUpperCase();
      const rhs = entry.slice(eq + 1);
      const colon = rhs.indexOf(":");
      const rateText = (colon < 0 ? rhs : rhs.slice(0, colon)).trim();
      const currency = (colon < 0 ? "USD" : rhs.slice(colon + 1)).trim().toUpperCase();
      if (office.length === 0 || currency.length !== 3 || fxMinorUnitsPerMajor(currency) === undefined) {
        throw onError(`${prefix}: invalid office or currency in --translation-rate '${entry}'`);
      }
      const per1000 = parsePerWordRateToMinorPer1000(rateText, currency);
      if (per1000 === undefined) {
        throw onError(`${prefix}: invalid per-word rate '${rateText}' for ${currency} in --translation-rate '${entry}'`);
      }
      out[office] = { currency, ratePer1000Words: per1000 };
    }
  }
  return out;
}

export const AttorneyFeeMath = {
  currencies: ATTORNEY_CURRENCIES,
  zeroDecimalCurrencies: ZERO_DECIMAL_CURRENCIES,
  minorUnitsPerMajor: attorneyMinorUnitsPerMajor,
  parseMajorToMinor,
  parsePerWordRateToMinorPer1000,
  formatMajorInput,
  formatPerWordInput,
  fallbackEstimate: fallbackAttorneyEstimate,
} as const;
