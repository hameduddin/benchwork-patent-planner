// Pure civil-calendar arithmetic on `YYYY-MM-DD` strings.
// Ports FeeEngineImpl.isDate, RenewalsImpl.addMonths/monthEnd and ProjectDeadlinesCalendarImpl.swift.

/** Swift integer division (truncates toward zero). */
export function idiv(a: number, b: number): number {
  return Math.trunc(a / b);
}

/** Swift `%` (sign follows the dividend), normalised so -0 never leaks. */
export function imod(a: number, b: number): number {
  const r = a % b;
  return r === 0 ? 0 : r;
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysIn(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** `YYYY-MM-DD` naming a real day (leap years included). */
export function isDate(s: string): boolean {
  if (s.length !== 10 || s[4] !== "-" || s[7] !== "-") return false;
  for (let i = 0; i < 10; i++) {
    if (i === 4 || i === 7) continue;
    const c = s.charCodeAt(i);
    if (c < 0x30 || c > 0x39) return false;
  }
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysIn(year, month);
}

export function parseDate(s: string): [number, number, number] | undefined {
  if (!isDate(s)) return undefined;
  return [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))];
}

function pad(v: number, w: number): string {
  const s = String(v);
  return "0".repeat(Math.max(0, w - s.length)) + s;
}

export function formatDate(y: number, m: number, d: number): string {
  return pad(y, 4) + "-" + pad(m, 2) + "-" + pad(d, 2);
}

/** `date` + `months` (negative allowed), the day clamped to the month's length. */
export function addMonths(date: string, months: number): string | undefined {
  const p = parseDate(date);
  if (!p) return undefined;
  const [y, m, d] = p;
  const total = y * 12 + (m - 1) + months;
  if (total < 0) return undefined;
  const ny = idiv(total, 12);
  const nm = (total % 12) + 1;
  if (ny < 1 || ny > 9999) return undefined;
  return formatDate(ny, nm, Math.min(d, daysIn(ny, nm)));
}

export function monthEnd(date: string): string | undefined {
  const p = parseDate(date);
  if (!p) return undefined;
  return formatDate(p[0], p[1], daysIn(p[0], p[1]));
}

/** Howard Hinnant's civil-to-days algorithm (days since 1970-01-01). */
export function epochDays(y: number, m: number, d: number): number {
  const yr = m <= 2 ? y - 1 : y;
  const era = idiv(yr >= 0 ? yr : yr - 399, 400);
  const yoe = yr - era * 400;
  const doy = idiv(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - 1;
  const doe = yoe * 365 + idiv(yoe, 4) - idiv(yoe, 100) + doy;
  return era * 146097 + doe - 719468;
}

export function civilFromEpochDays(z: number): [number, number, number] {
  const zz = z + 719468;
  const era = idiv(zz >= 0 ? zz : zz - 146096, 146097);
  const doe = zz - era * 146097;
  const yoe = idiv(doe - idiv(doe, 1460) + idiv(doe, 36524) - idiv(doe, 146096), 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + idiv(yoe, 4) - idiv(yoe, 100));
  const mp = idiv(5 * doy + 2, 153);
  const d = doy - idiv(153 * mp + 2, 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [y + (m <= 2 ? 1 : 0), m, d];
}

/** Exact civil day difference `to - from`. */
export function daysBetween(from: string, to: string): number | undefined {
  const a = parseDate(from);
  const b = parseDate(to);
  if (!a || !b) return undefined;
  return epochDays(b[0], b[1], b[2]) - epochDays(a[0], a[1], a[2]);
}

export function subtractDays(date: string, days: number): string | undefined {
  const p = parseDate(date);
  if (!p) return undefined;
  const [ny, nm, nd] = civilFromEpochDays(epochDays(p[0], p[1], p[2]) - days);
  if (ny < 1 || ny > 9999) return undefined;
  return formatDate(ny, nm, nd);
}

export function addDays(date: string, days: number): string | undefined {
  return subtractDays(date, -days);
}

export function startOfNextMonth(date: string): string | undefined {
  const p = parseDate(date);
  if (!p) return undefined;
  const [y, m] = p;
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  if (ny < 1 || ny > 9999) return undefined;
  return formatDate(ny, nm, 1);
}

/** 1-based patent year (1...20) of `eventDate` counted from `filingDate`. */
export function patentYear(filingDate: string, eventDate: string): number {
  if (!isDate(filingDate) || !isDate(eventDate) || eventDate < filingDate) return 1;
  let year = 1;
  while (year < 20) {
    const next = addMonths(filingDate, year * 12);
    if (next === undefined) break;
    if (eventDate < next) return year;
    year += 1;
  }
  return 20;
}

export function minStr(a: string, b: string): string {
  return b < a ? b : a;
}

export function maxStr(a: string, b: string): string {
  return b > a ? b : a;
}

/** Today's local calendar date (the shell's default `asOf`). */
export function todayLocal(): string {
  const d = new Date();
  return formatDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
