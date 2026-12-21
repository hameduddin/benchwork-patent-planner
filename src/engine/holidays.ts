// Weekend & holiday deadline rollover. Port of PTFees Impl/DeadlineHolidayAdjusterImpl.swift and the
// PTJurisdictions DeadlineHolidaysImpl helpers (canonicalOfficeCode, calendar(for:)).

import { civilFromEpochDays, daysIn, epochDays, formatDate, idiv, imod, maxStr, parseDate } from "./dates.ts";
import type { DeadlineHolidaysTable, HolidayCalendarHorizon, OfficeHolidayCalendar } from "./types.ts";

export interface HolidayAdjustmentResult {
  adjustedDate: string;
  nominalDate: string;
  wasAdjusted: boolean;
  reason?: string;
  sourceURL?: string;
  sourceLabel?: string;
  calendarHorizon?: HolidayCalendarHorizon;
}

const MAX_ROLL_STEPS = 30;

export function canonicalOfficeCode(office: string): string {
  const code = office.trim().toUpperCase();
  if (code === "EP-UP") return "EP";
  if (code === "WO" || code === "WO.IB") return "WO";
  if (code.startsWith("WO.")) {
    const ro = code.slice(3);
    return ro.length === 0 ? "WO" : ro;
  }
  return code;
}

export function holidayCalendarFor(office: string, table: DeadlineHolidaysTable): OfficeHolidayCalendar | undefined {
  const raw = office.trim().toUpperCase();
  const direct = table.calendars.find((c) => c.office === raw);
  if (direct) return direct;
  const canonical = canonicalOfficeCode(raw);
  const matched = table.calendars.find((c) => c.office === canonical);
  if (matched) return matched;
  if (raw.startsWith("WO.")) return table.calendars.find((c) => c.office === "WO");
  return undefined;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of an epoch day. */
export function isoWeekdayOfEpoch(z: number): number {
  const rem = imod(imod(z + 3, 7) + 7, 7);
  return rem + 1;
}

export function isoWeekday(date: string): number | undefined {
  const p = parseDate(date);
  if (!p) return undefined;
  return isoWeekdayOfEpoch(epochDays(p[0], p[1], p[2]));
}

export function easterSunday(year: number): [number, number, number] {
  const a = imod(year, 19);
  const b = idiv(year, 100);
  const c = imod(year, 100);
  const d = idiv(b, 4);
  const e = imod(b, 4);
  const f = idiv(b + 8, 25);
  const g = idiv(b - f + 1, 3);
  const h = imod(19 * a + b - d - g + 15, 30);
  const i = idiv(c, 4);
  const k = imod(c, 4);
  const l = imod(32 + 2 * e + 2 * i - h - k, 7);
  const m = idiv(a + 11 * h + 22 * l, 451);
  const month = idiv(h + l - 7 * m + 114, 31);
  const day = imod(h + l - 7 * m + 114, 31) + 1;
  return [year, month, day];
}

export function easterSundayDate(year: number): string {
  const [y, m, d] = easterSunday(year);
  return formatDate(y, m, d);
}

function weekdayName(iso: number): string {
  return (
    ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][iso - 1] ?? "Weekend"
  );
}

function holidaysByEpochDay(year: number, calendar: OfficeHolidayCalendar): Map<number, string> {
  const map = new Map<number, string>();
  const add = (epoch: number, name: string): void => {
    const existing = map.get(epoch);
    if (existing !== undefined) {
      if (!existing.includes(name)) map.set(epoch, `${existing} / ${name}`);
    } else {
      map.set(epoch, name);
    }
  };
  const lo = Math.max(1, year - 1);
  const hi = Math.min(9999, year + 1);
  for (let y = lo; y <= hi; y++) {
    for (const rule of calendar.recurring) {
      if (rule.everyYears !== undefined && rule.anchorYear !== undefined) {
        if (!(rule.everyYears > 0) || imod(y - rule.anchorYear, rule.everyYears) !== 0) continue;
        // An annual holiday starts in its anchor year; a longer cadence also runs back before it.
        if (rule.everyYears === 1 && y < rule.anchorYear) continue;
      }
      switch (rule.kind) {
        case "fixed": {
          const m = rule.month;
          const d = rule.day;
          if (m === undefined || d === undefined || m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) continue;
          const base = epochDays(y, m, d);
          const wd = isoWeekdayOfEpoch(base);
          add(base, rule.name);
          const observed = `${rule.name} (observed)`;
          switch (rule.weekendRoll ?? "none") {
            case "none":
              break;
            case "nextMonday":
              if (wd === 6) add(base + 2, observed);
              else if (wd === 7) add(base + 1, observed);
              break;
            case "sundayToMonday":
              if (wd === 7) add(base + 1, observed);
              break;
            case "usFederal":
              if (wd === 6) add(base - 1, observed);
              else if (wd === 7) add(base + 1, observed);
              break;
            case "caChristmasBoxing":
              if (m === 12 && d === 25) {
                if (wd === 6) add(base + 2, observed);
                else if (wd === 7) add(base + 1, observed);
              } else if (m === 12 && d === 26) {
                if (wd === 6) add(base + 2, observed);
                else if (wd === 7) add(base + 2, observed);
                else if (wd === 1) add(base + 1, observed);
              } else {
                if (wd === 6) add(base + 2, observed);
                else if (wd === 7) add(base + 1, observed);
              }
              break;
          }
          break;
        }
        case "nthWeekday": {
          const m = rule.month;
          const wd = rule.weekday;
          const n = rule.nth;
          if (m === undefined || m < 1 || m > 12 || wd === undefined || wd < 1 || wd > 7 || n === undefined) continue;
          if (n === -1) {
            const lastEpoch = epochDays(y, m, daysIn(y, m));
            const back = imod(isoWeekdayOfEpoch(lastEpoch) - wd + 7, 7);
            add(lastEpoch - back, rule.name);
          } else if (n >= 1 && n <= 4) {
            const firstEpoch = epochDays(y, m, 1);
            const forward = imod(wd - isoWeekdayOfEpoch(firstEpoch) + 7, 7);
            const target = firstEpoch + forward + (n - 1) * 7;
            if (civilFromEpochDays(target)[1] === m) add(target, rule.name);
          }
          break;
        }
        case "weekdayBefore": {
          const m = rule.month;
          const d = rule.day;
          const wd = rule.weekday;
          if (m === undefined || d === undefined || m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) continue;
          if (wd === undefined || wd < 1 || wd > 7) continue;
          const refEpoch = epochDays(y, m, d);
          const diff = imod(isoWeekdayOfEpoch(refEpoch) - wd + 7, 7);
          add(refEpoch - (diff === 0 ? 7 : diff), rule.name);
          break;
        }
        case "easterOffset": {
          if (rule.offsetDays === undefined) continue;
          const [ey, em, ed] = easterSunday(y);
          add(epochDays(ey, em, ed) + rule.offsetDays, rule.name);
          break;
        }
      }
    }
  }
  for (const item of calendar.datedHolidays) {
    const p = parseDate(item.date);
    if (!p || p[0] < lo || p[0] > hi) continue;
    add(epochDays(p[0], p[1], p[2]), item.name);
  }
  return map;
}

function unchanged(date: string): HolidayAdjustmentResult {
  return { adjustedDate: date, nominalDate: date, wasAdjusted: false };
}

/**
 * Returns the calendar's explicit `knownThrough`, or — when `knownThrough` is omitted on a calendar that lists
 * explicit `datedHolidays` — derives `YYYY-12-31` from the latest listed closure year so deadlines after that
 * year still emit the unconfirmed-closures notice (T12).
 */
function effectiveKnownThrough(cal: OfficeHolidayCalendar): string | undefined {
  if (cal.knownThrough !== undefined) return cal.knownThrough;
  if (!cal.datedHolidays || cal.datedHolidays.length === 0) return undefined;
  let maxYear: number | undefined;
  for (const item of cal.datedHolidays) {
    const p = parseDate(item.date);
    if (p) maxYear = maxYear === undefined ? p[0] : Math.max(maxYear, p[0]);
  }
  if (maxYear === undefined) return undefined;
  return formatDate(maxYear, 12, 31);
}

function horizonFor(
  calendars: OfficeHolidayCalendar[],
  nominal: string,
  adjusted: string,
): HolidayCalendarHorizon | undefined {
  let earliest: HolidayCalendarHorizon | undefined;
  for (const cal of calendars) {
    const kt = effectiveKnownThrough(cal);
    if (kt === undefined) continue;
    if (
      earliest === undefined ||
      kt < earliest.knownThrough ||
      (kt === earliest.knownThrough && cal.office < earliest.office)
    ) {
      earliest = { office: cal.office, knownThrough: kt };
    }
  }
  if (earliest === undefined) return undefined;
  return maxStr(nominal, adjusted) > earliest.knownThrough ? earliest : undefined;
}

/** One notice per calendar office, sorted by office; `undefined` without any. */
export function holidayNotices(horizons: (HolidayCalendarHorizon | undefined)[]): string[] | undefined {
  const byOffice = new Map<string, string>();
  for (const h of horizons) {
    if (h === undefined) continue;
    const prev = byOffice.get(h.office);
    if (prev === undefined || h.knownThrough < prev) byOffice.set(h.office, h.knownThrough);
  }
  if (byOffice.size === 0) return undefined;
  return [...byOffice.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(
      ([office, knownThrough]) =>
        `${office}: closures after ${knownThrough} are not confirmed from an official notice. Later dates may be off in either direction: a closure can be added or dropped, so a date may be shown too early or too late.`,
    );
}

/** DeadlineHolidayAdjuster.adjust. */
export function adjustDeadline(
  date: string,
  office: string,
  isRenewal: boolean,
  rollBackward: boolean,
  table: DeadlineHolidaysTable,
): HolidayAdjustmentResult {
  const p = parseDate(date);
  const calendar = holidayCalendarFor(office, table);
  if (!p || !calendar) return unchanged(date);
  const startEpoch = epochDays(p[0], p[1], p[2]);
  const weekendSet = new Set(calendar.weekendDays);
  const holidays = holidaysByEpochDay(p[0], calendar);
  const nonWorkingReason = (epoch: number): { reason: string; isHoliday: boolean } | undefined => {
    const name = holidays.get(epoch);
    if (name !== undefined) return { reason: name, isHoliday: true };
    const wd = isoWeekdayOfEpoch(epoch);
    if (weekendSet.has(wd)) return { reason: `${weekdayName(wd)} weekend`, isHoliday: false };
    return undefined;
  };
  // Respect offices whose excluded-day rollover does not apply to renewal fees (appliesToRenewals == false).
  if (isRenewal && !calendar.appliesToRenewals) {
    const closed = nonWorkingReason(startEpoch);
    if (!closed) return unchanged(date);
    return {
      adjustedDate: date,
      nominalDate: date,
      wasAdjusted: false,
      reason: `Not adjusted (${date} is ${closed.reason}): ${calendar.office} excluded-day rollover does not apply to renewal fees (online renewals operate 24/7).`,
      sourceURL: calendar.sourceURL,
      sourceLabel: calendar.sourceLabel,
    };
  }
  const initial = nonWorkingReason(startEpoch);
  if (!initial) {
    return {
      adjustedDate: date,
      nominalDate: date,
      wasAdjusted: false,
      calendarHorizon: horizonFor([calendar], date, date),
    };
  }
  const step = rollBackward ? -1 : 1;
  let cursor = startEpoch;
  const skippedHolidays: string[] = [];
  const skippedBaseNames = new Set<string>();
  let steps = 0;
  while (steps < MAX_ROLL_STEPS) {
    const info = nonWorkingReason(cursor);
    if (!info) break;
    if (info.isHoliday) {
      const baseName = info.reason.split(" (observed)").join("");
      if (!skippedBaseNames.has(baseName)) {
        skippedBaseNames.add(baseName);
        skippedHolidays.push(info.reason);
      }
    }
    cursor += step;
    steps += 1;
  }
  const [ay, am, ad] = civilFromEpochDays(cursor);
  const adjusted = formatDate(ay, am, ad);
  if (adjusted === date) {
    return {
      adjustedDate: date,
      nominalDate: date,
      wasAdjusted: false,
      calendarHorizon: horizonFor([calendar], date, date),
    };
  }
  const reasonBody = skippedHolidays.length > 0 ? skippedHolidays.join(", ") : initial.reason;
  let reason: string;
  if (rollBackward) {
    reason = `Adjusted backward from ${date} (${reasonBody}; pre-cutoff must precede non-working day)`;
  } else if (calendar.distinguishesFromOfficeClosure && skippedHolidays.length > 0) {
    reason = `Adjusted from ${date} (${reasonBody} — ${calendar.office} prescribed day)`;
  } else {
    reason = `Adjusted from ${date} (${reasonBody})`;
  }
  return {
    adjustedDate: adjusted,
    nominalDate: date,
    wasAdjusted: true,
    reason,
    sourceURL: calendar.sourceURL,
    sourceLabel: calendar.sourceLabel,
    calendarHorizon: horizonFor([calendar], date, adjusted),
  };
}

/** DeadlineHolidayAdjusterImpl.adjustAcrossOffices (an "ALL" milestone). */
export function adjustAcrossOffices(
  date: string,
  offices: string[],
  rollBackward: boolean,
  table: DeadlineHolidaysTable,
): HolidayAdjustmentResult {
  const uniqueCalendars: OfficeHolidayCalendar[] = [];
  const seen = new Set<string>();
  for (const o of offices) {
    const cal = holidayCalendarFor(o, table);
    if (cal && !seen.has(cal.office)) {
      seen.add(cal.office);
      uniqueCalendars.push(cal);
    }
  }
  if (uniqueCalendars.length === 0) return unchanged(date);
  if (uniqueCalendars.length === 1) return adjustDeadline(date, uniqueCalendars[0].office, false, rollBackward, table);
  const p = parseDate(date);
  if (!p) return unchanged(date);
  const startEpoch = epochDays(p[0], p[1], p[2]);
  const maps = uniqueCalendars.map((cal) => ({
    cal,
    weekends: new Set(cal.weekendDays),
    holidays: holidaysByEpochDay(p[0], cal),
  }));
  const closedReason = (entry: (typeof maps)[number], ep: number): string | undefined => {
    const h = entry.holidays.get(ep);
    if (h !== undefined) return h;
    const wd = isoWeekdayOfEpoch(ep);
    return entry.weekends.has(wd) ? `${weekdayName(wd)} weekend` : undefined;
  };
  const step = rollBackward ? -1 : 1;
  let cursor = startEpoch;
  let steps = 0;
  let firstTrigger: string | undefined;
  let firstCal: OfficeHolidayCalendar | undefined;
  while (steps < MAX_ROLL_STEPS) {
    const triggers: [OfficeHolidayCalendar, string][] = [];
    for (const entry of maps) {
      const r = closedReason(entry, cursor);
      if (r !== undefined) triggers.push([entry.cal, r]);
    }
    const shouldShift = rollBackward ? triggers.length > 0 : triggers.length === maps.length;
    if (!shouldShift) break;
    if (firstTrigger === undefined && triggers.length > 0) {
      const t = triggers[0];
      firstCal = t[0];
      firstTrigger = rollBackward ? `${t[0].office}: ${t[1]}` : t[1];
    }
    cursor += step;
    steps += 1;
  }
  const [ay, am, ad] = civilFromEpochDays(cursor);
  const adjusted = formatDate(ay, am, ad);
  const calendarHorizon = horizonFor(uniqueCalendars, date, adjusted);
  if (adjusted === date) {
    return { adjustedDate: date, nominalDate: date, wasAdjusted: false, calendarHorizon };
  }
  const detail = firstTrigger ?? "non-working day";
  const reason = rollBackward
    ? `Adjusted backward from ${date} (${detail}; pre-cutoff must precede non-working day)`
    : `Adjusted from ${date} (${detail})`;
  return {
    adjustedDate: adjusted,
    nominalDate: date,
    wasAdjusted: true,
    reason,
    sourceURL: firstCal?.sourceURL ?? table.sourceURL,
    sourceLabel: firstCal?.sourceLabel ?? "Patent Office Holiday Calendars",
    calendarHorizon,
  };
}
