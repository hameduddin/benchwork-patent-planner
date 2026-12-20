// Formats integer minor units without floats: 123456 (CAD, 100) -> "CAD 1,234.56".

import { ratio } from "../engine/fx.ts";

export function digitsFor(minorUnitsPerMajor: number): number {
  let d = 0;
  for (let n = minorUnitsPerMajor; n > 1; n = Math.floor(n / 10)) d++;
  return d;
}

export function formatMinor(amount: number | null | undefined, currency: string, minorUnitsPerMajor: number): string {
  if (amount === null || amount === undefined) return "-";
  const negative = amount < 0;
  const abs = BigInt(Math.abs(amount));
  const per = BigInt(Math.max(1, minorUnitsPerMajor));
  const major = (abs / per).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const digits = digitsFor(minorUnitsPerMajor);
  const minor = digits > 0 ? "." + (abs % per).toString().padStart(digits, "0") : "";
  return `${negative ? "−" : ""}${currency} ${major}${minor}`;
}

/**
 * Normalizes a user-typed non-negative decimal number, supporting both dot and European decimal commas
 * (`"1,52"` -> `"1.52"`, `"1.234,56"` -> `"1234.56"`, `"2,500.50"` -> `"2500.50"`).
 * In `"rate"` mode, any single comma (like `"1,385"` or `"0,28"`) is treated as a decimal separator.
 * In `"money"` mode, a single comma with non-3 trailing digits (`"1,52"`) or leading `"0"` (`"0,285"`) is
 * treated as a decimal separator, while `^\d{1,3},\d{3}$` (like `"2,500"`) is treated as thousands grouping.
 */
export function normalizeDecimalInput(text: string, mode: "money" | "rate"): string | null {
  const trimmed = text.trim().replace(/[\u00a0\u202f]/g, " ");
  if (trimmed.length === 0 || trimmed.startsWith("-") || trimmed.startsWith("+")) return null;
  if (!/^[0-9., ]+$/.test(trimmed)) return null;
  let s = trimmed;
  if (s.includes(" ")) {
    // Allow spaces only as clean thousands grouping (e.g. "2 500" or "2 500,50")
    const sepIdx = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
    const wholePart = sepIdx >= 0 ? s.slice(0, sepIdx) : s;
    const rest = sepIdx >= 0 ? s.slice(sepIdx) : "";
    if (!/^\d{1,3}( \d{3})+$/.test(wholePart) || rest.includes(" ")) return null;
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
      if (!/^\d{1,3}(\.\d{3})+$/.test(whole) || !/^\d+$/.test(frac)) return null;
      return `${whole.replaceAll(".", "")}.${frac}`;
    } else {
      const whole = s.slice(0, lastDot);
      const frac = s.slice(lastDot + 1);
      if (!/^\d{1,3}(,\d{3})+$/.test(whole) || !/^\d+$/.test(frac)) return null;
      return `${whole.replaceAll(",", "")}.${frac}`;
    }
  }

  if (hasComma) {
    const parts = s.split(",");
    if (parts.length > 2) {
      if (!/^\d{1,3}(,\d{3})+$/.test(s)) return null;
      return s.replaceAll(",", "");
    }
    const [a, b] = parts;
    if (!/^\d*$/.test(a) || !/^\d+$/.test(b)) return null;
    if (mode === "rate") {
      return `${a.length === 0 ? "0" : a}.${b}`;
    }
    if (b.length !== 3 || a === "" || a === "0") {
      return `${a.length === 0 ? "0" : a}.${b}`;
    }
    if (/^[1-9]\d{0,2}$/.test(a)) {
      return `${a}${b}`;
    }
    return null;
  }

  if (hasDot) {
    const parts = s.split(".");
    if (parts.length > 2) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(s)) return null;
      return s.replaceAll(".", "");
    }
    const [a, b] = parts;
    if (!/^\d*$/.test(a) || !/^\d+$/.test(b)) return null;
    return `${a.length === 0 ? "0" : a}.${b}`;
  }

  return /^\d+$/.test(s) ? s : null;
}

const MAX_FEE_MAJOR = 1_000_000_000n;
const MAX_FEE_MINOR = 1_000_000_000_000n;
const RATE_MIN_DEN = 1_000_000n; // >= 0.000001
const RATE_MAX_NUM = 1_000_000n; // <= 1,000,000

/** Parses a user-typed decimal ("2500", "0.28", "1,52", "1,385.5") into minor units; null when invalid or out of bounds (T6). */
export function parseToMinor(text: string, minorUnitsPerMajor: number): number | null {
  const mode = minorUnitsPerMajor > 100 ? "rate" : "money";
  const clean = normalizeDecimalInput(text, mode);
  if (!clean || !/^\d+(\.\d+)?$/.test(clean)) return null;
  const digits = digitsFor(minorUnitsPerMajor);
  const [whole, frac = ""] = clean.split(".");
  if (frac.length > digits) return null;
  const per = BigInt(Math.max(1, minorUnitsPerMajor));
  const value = BigInt(whole) * per + BigInt((frac + "0".repeat(digits)).slice(0, digits) || "0");
  const limit = MAX_FEE_MAJOR * per < MAX_FEE_MINOR ? MAX_FEE_MAJOR * per : MAX_FEE_MINOR;
  return value > limit ? null : Number(value);
}

/** A positive decimal rate typed by the user ("1.385", "1,52"), normalised as text ("1.385", "1.52"); null when invalid, >9 decimals, or out of sane range (T6). */
export function parseRate(text: string): string | null {
  const clean = normalizeDecimalInput(text, "rate");
  if (!clean) return null;
  const r = ratio(clean);
  if (r === undefined) return null;
  const [num, den] = r;
  if (num <= 0n || num * RATE_MIN_DEN < den || num > den * RATE_MAX_NUM) return null;
  return clean;
}
