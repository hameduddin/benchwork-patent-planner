// Exact integer FX conversion. Port of PTFees Interface/FX.swift + Impl/FXImpl.swift (BigInt in place of the
// 128-bit / arbitrary-width limb arithmetic; same rounding: half up, away from zero for negatives).

import { isDate } from "./dates.ts";
import { FeeError } from "./errors.ts";
import type { FXRate } from "./types.ts";

const MINOR_UNITS: Record<string, number> = {
  AED: 100, ARS: 100, AUD: 100, BGN: 100, BRL: 100, CAD: 100, CHF: 100, CLP: 1, CNY: 100,
  COP: 1, CZK: 100, DKK: 100, EGP: 100, EUR: 100, GBP: 100, HKD: 100, HUF: 1, IDR: 1,
  ILS: 100, INR: 100, ISK: 1, JPY: 1, KRW: 1, MAD: 100, MXN: 100, MYR: 100, NGN: 100,
  NOK: 100, NZD: 100, PEN: 100, PHP: 100, PKR: 100, PLN: 100, QAR: 100, RON: 100, RUB: 100,
  SAR: 100, SEK: 100, SGD: 100, THB: 100, TRY: 100, TWD: 100, UAH: 100, USD: 100, VND: 1,
  XAF: 1, ZAR: 100,
};

/** Target currencies supported for unified reporting (FXConverter.supportedTargetCurrencies). */
export const supportedTargetCurrencies: readonly string[] = ["CAD", "USD", "EUR", "GBP", "CNY", "AUD", "CHF"];

/** ISO 4217 minor units per major unit for every known currency; undefined for any other code. */
export function minorUnitsPerMajor(currency: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(MINOR_UNITS, currency) ? MINOR_UNITS[currency] : undefined;
}

/** All currencies the engine knows (sorted). */
export function knownCurrencies(): string[] {
  return Object.keys(MINOR_UNITS).sort();
}

const DIGITS = /^[0-9]*$/;

/** "1.3742" → [13742n, 10000n]; undefined unless digits with at most one ".", ≤ 9 fraction digits, > 0. */
export function ratio(text: string): [bigint, bigint] | undefined {
  const parts = text.split(".");
  if (parts.length < 1 || parts.length > 2 || parts[0].length === 0 || parts[0].length > 9) return undefined;
  if (!parts.every((p) => DIGITS.test(p))) return undefined;
  const fraction = parts.length === 2 ? parts[1] : "";
  if (!(parts.length === 1 || fraction.length > 0) || fraction.length > 9) return undefined;
  const scale = 10n ** BigInt(fraction.length);
  const numerator = BigInt(parts[0]) * scale + (fraction.length === 0 ? 0n : BigInt(fraction));
  return numerator > 0n ? [numerator, scale] : undefined;
}

/** Problems with a rate (empty = usable). */
export function fxProblems(r: FXRate): string[] {
  const out: string[] = [];
  if (ratio(r.rate) === undefined) out.push(`rate ${r.rate} is not a positive decimal (at most 9 fraction digits)`);
  if (minorUnitsPerMajor(r.base) === undefined) out.push(`unknown currency ${r.base}`);
  if (minorUnitsPerMajor(r.quote) === undefined) out.push(`unknown currency ${r.quote}`);
  if (r.base === r.quote) out.push(`the rate converts ${r.base} to itself`);
  if (!isDate(r.rateDate)) out.push(`rateDate ${r.rateDate} is not a date`);
  if (r.source.length === 0) out.push("empty source");
  if (r.kind !== "manual" && r.kind !== "fetched") out.push("kind must be manual or fetched");
  return out;
}

/** Exact reciprocal of a positive decimal rate text, rounded half up to `maxFractionDigits` (0...9). */
export function fxInvert(text: string, maxFractionDigits = 6): string | undefined {
  const r = ratio(text);
  if (maxFractionDigits < 0 || maxFractionDigits > 9 || !Number.isInteger(maxFractionDigits) || !r) return undefined;
  const [n, scale] = r;
  let whole = scale / n;
  let rem = scale % n;
  const digits: number[] = [];
  for (let i = 0; i < maxFractionDigits; i++) {
    const t = rem * 10n;
    digits.push(Number(t / n));
    rem = t % n;
  }
  if (rem * 2n >= n) {
    let carry = 1;
    for (let i = digits.length - 1; i >= 0 && carry > 0; i--) {
      const sum = digits[i] + carry;
      if (sum === 10) {
        digits[i] = 0;
      } else {
        digits[i] = sum;
        carry = 0;
      }
    }
    if (carry > 0) whole += 1n;
  }
  if (whole > 999_999_999n) return undefined;
  while (digits.length > 0 && digits[digits.length - 1] === 0) digits.pop();
  if (whole === 0n && digits.length === 0) return undefined;
  if (digits.length === 0) return whole.toString();
  return `${whole}.${digits.join("")}`;
}

const INT64_MAX = 9223372036854775807n;

function roundedQuotient(amount: number, num: bigint, den: bigint): number {
  const a = BigInt(Math.abs(amount));
  const n = a * num;
  let q = n / den;
  const rem = n % den;
  if (rem * 2n >= den) q += 1n;
  if (q > INT64_MAX) throw new FeeError("overflow", "fx");
  const v = Number(q);
  return amount < 0 ? -v : v;
}

/** `amount` minor units of `rate.base` in minor units of `rate.quote`, rounded half up. */
export function fxConvert(amount: number, r: FXRate): number {
  const issues = fxProblems(r);
  const rr = ratio(r.rate);
  const fromMinor = minorUnitsPerMajor(r.base);
  const toMinor = minorUnitsPerMajor(r.quote);
  if (issues.length > 0 || !rr || fromMinor === undefined || toMinor === undefined) {
    throw new FeeError("badRate", issues.join("; "));
  }
  if (amount === 0) return 0;
  const [num, scale] = rr;
  return roundedQuotient(amount, num * BigInt(toMinor), scale * BigInt(fromMinor));
}

function findDirectRate(from: string, to: string, rates: Record<string, FXRate>): FXRate | undefined {
  const ok = (r: FXRate | undefined): r is FXRate =>
    r !== undefined && r.base === from && r.quote === to && fxProblems(r).length === 0;
  for (const key of [`${from}/${to}`, `${from}->${to}`, `${from}_${to}`, `${from}-${to}`, from]) {
    const r = Object.prototype.hasOwnProperty.call(rates, key) ? rates[key] : undefined;
    if (ok(r)) return r;
  }
  for (const key of Object.keys(rates).sort()) {
    const r = rates[key];
    if (ok(r)) return r;
  }
  return undefined;
}

function findRationalLeg(from: string, to: string, rates: Record<string, FXRate>): [bigint, bigint] | undefined {
  const direct = findDirectRate(from, to, rates);
  if (direct) {
    const r = ratio(direct.rate);
    if (r) return r;
  }
  const rev = findDirectRate(to, from, rates);
  if (rev) {
    const r = ratio(rev.rate);
    if (r) return [r[1], r[0]];
  }
  return undefined;
}

/**
 * Converts across a map of rates: direct, exact inverse, or exact 2-hop composition via CAD then USD, with a single
 * rounding. Undefined when no path exists (FXImpl.convertAmount).
 */
export function convertAmount(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, FXRate>,
): number | undefined {
  if (from === to) return amount;
  const fromMinor = minorUnitsPerMajor(from);
  const toMinor = minorUnitsPerMajor(to);
  if (fromMinor === undefined || toMinor === undefined) return undefined;
  const attempt = (num: bigint, den: bigint): number | undefined => {
    if (amount === 0) return 0;
    try {
      return roundedQuotient(amount, num, den);
    } catch {
      return undefined;
    }
  };
  const leg = findRationalLeg(from, to, rates);
  if (leg) return attempt(leg[0] * BigInt(toMinor), leg[1] * BigInt(fromMinor));
  for (const pivot of ["CAD", "USD"]) {
    if (pivot === from || pivot === to) continue;
    const l1 = findRationalLeg(from, pivot, rates);
    const l2 = l1 && findRationalLeg(pivot, to, rates);
    if (l1 && l2) return attempt(l1[0] * l2[0] * BigInt(toMinor), l1[1] * l2[1] * BigInt(fromMinor));
  }
  return undefined;
}

export function canConvert(from: string, to: string, rates: Record<string, FXRate>): boolean {
  if (from === to) return true;
  return convertAmount(100, from, to, rates) !== undefined;
}
