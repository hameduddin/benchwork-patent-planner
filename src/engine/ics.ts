// RFC 5545 iCalendar (`.ics`) exporter for patent project deadlines (Phase A3).
// Port of PTService ICSCalendarExporter.swift & ICSCalendarExporterImpl.swift.
// Pure deterministic: CRLF endings, UTF-8-safe 75-octet folding, SHA-256 UIDs, explicit DTSTAMP.

import { addDays, isDate, parseDate } from "./dates.ts";
import { sha256Hex, utf8ByteLength, utf8ByteLengthOfCodePoint } from "./sha256.ts";
import {
  formatFeeMoney,
  mapDeadlinesSnapshot,
  stripLeadingOfficePrefix,
  type DeadlinesSnapshot,
  type MilestoneItem,
} from "./summaries.ts";
import type { ProjectDeadlinesReport } from "./types.ts";

const CRLF = "\r\n";

export interface ICSExportOptions {
  planId?: string;
  calendarName?: string;
  calendarDescription?: string;
  eventNotice?: string;
  alarmDaysBefore?: number[];
  includePastDue?: boolean;
  includeHypothetical?: boolean;
  prodID?: string;
  includeDisclaimer?: boolean;
  grantDateForEstimateNote?: string;
}

const DEFAULT_PROD_ID = "-//Patent Toolbox//Plan Deadlines//EN";
const DEFAULT_CALENDAR_NAME = "Patent Plan Deadlines";
const DEFAULT_ALARMS = [30, 7];

function yyyymmdd(iso: string): string {
  return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10);
}

/** Derives a deterministic UTC `DTSTAMP` (`YYYYMMDDT000000Z`) from an ISO `YYYY-MM-DD` `asOf` date. */
export function defaultDTStampUTC(asOf: string): string {
  if (!isDate(asOf)) return "19700101T000000Z";
  return `${yyyymmdd(asOf)}T000000Z`;
}

/** Validates an explicit RFC 5545 UTC timestamp string (`YYYYMMDDTHHMMSSZ`). */
export function isValidDTStampUTC(raw: string): boolean {
  if (raw.length !== 16 || raw[8] !== "T" || raw[15] !== "Z") return false;
  if (!/^[0-9]{8}T[0-9]{6}Z$/.test(raw)) return false;
  const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (!parseDate(iso)) return false;
  const hour = Number(raw.slice(9, 11));
  const minute = Number(raw.slice(11, 13));
  const second = Number(raw.slice(13, 15));
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

/** Parses `--alarms` (`"30,7"`, `"60,14,1"`, or `"none"`) into deduped descending days in `0...365`. */
export function parseAlarmDays(raw: string): number[] | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.toLowerCase() === "none") return [];
  const values = new Set<number>();
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!/^[0-9]+$/.test(token)) return undefined;
    const days = Number(token);
    if (!Number.isSafeInteger(days) || days < 0 || days > 365) return undefined;
    values.add(days);
  }
  return [...values].sort((a, b) => b - a);
}

function normalizeAlarms(raw: number[]): number[] {
  const dedup = new Set<number>();
  for (const d of raw) {
    dedup.add(Math.min(365, Math.max(0, Math.trunc(d))));
  }
  return [...dedup].sort((a, b) => b - a);
}

function sanitizeSingleLine(value: string): string {
  let out = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) continue;
    out += ch;
  }
  return out.length === 0 ? DEFAULT_PROD_ID : out;
}

/** RFC 5545 §3.3.11 TEXT escaping, neutralizing CRLF injection and stripping unsafe control chars. */
export function escapeICSText(value: string): string {
  const normalized = value.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  let out = "";
  for (const ch of normalized) {
    if (ch === "\\") {
      out += "\\\\";
    } else if (ch === ";") {
      out += "\\;";
    } else if (ch === ",") {
      out += "\\,";
    } else if (ch === "\n") {
      out += "\\n";
    } else {
      const cp = ch.codePointAt(0)!;
      if (cp < 0x20 || cp === 0x7f) continue;
      out += ch;
    }
  }
  return out;
}

/** RFC 5545 §3.1 content-line folding at max 75 UTF-8 octets per line, never splitting a scalar. */
export function foldICSLine(line: string): string {
  if (utf8ByteLength(line) <= 75) return line;
  let out = "";
  let currentOctets = 0;
  for (const ch of line) {
    const scalarOctets = utf8ByteLengthOfCodePoint(ch.codePointAt(0)!);
    if (currentOctets > 0 && currentOctets + scalarOctets > 75) {
      out += CRLF + " ";
      currentOctets = 1;
    }
    out += ch;
    currentOctets += scalarOctets;
  }
  return out;
}

function isGrantDependent(m: MilestoneItem): boolean {
  if (m.triggerEventKey !== undefined) return false;
  return (
    m.categoryKey === "unitaryPatent" ||
    m.categoryKey === "grantValidation" ||
    m.categoryKey === "divisionalCutoff" ||
    m.id.startsWith("lifecycle.") ||
    m.id.startsWith("us.renewal") ||
    m.id.startsWith("us.maint") ||
    m.forkGroup !== undefined
  );
}

function buildDescription(m: MilestoneItem, includeDisclaimer: boolean): string {
  const parts: string[] = [];
  if (m.detail.length > 0) parts.push(m.detail);
  if (m.triggerEventKey && m.triggerEventKey.length > 0) {
    const evDatePart = m.windowStartDate ? ` (${m.windowStartDate})` : "";
    parts.push(`Triggered by prosecution event: ${m.triggerEventKey}${evDatePart}`);
  }
  if (m.stageLabel.length > 0) parts.push(`Stage: ${m.stageLabel}`);
  if (m.feeMinor !== undefined && m.currency !== undefined) {
    const formatted = formatFeeMoney(m.feeMinor, m.currency, m.minorUnitsPerMajor ?? 100);
    parts.push(`Estimated fee: ${formatted}`);
  }
  if (m.citation.length > 0) parts.push(`Citation: ${m.citation}`);
  if (m.holidayAdjustmentNote && m.holidayAdjustmentNote.length > 0) {
    parts.push(`Holiday adjustment: ${m.holidayAdjustmentNote}`);
  }
  if (m.isHypothetical) parts.push("Status: Hypothetical estimate");
  if (m.sourceURL && m.sourceURL.length > 0) parts.push(`Reference: ${m.sourceURL}`);
  if (includeDisclaimer) {
    parts.push(
      "Estimate only; not legal advice. Confirm all dates against official patent office schedules and rules before acting.",
    );
  }
  return parts.join("\n");
}

function compareMilestonesForICS(a: MilestoneItem, b: MilestoneItem): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.office !== b.office) return a.office < b.office ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
}

export function renderICS(
  milestones: MilestoneItem[],
  dtStampUTC: string,
  options: ICSExportOptions = {},
): string {
  const safeStamp = isValidDTStampUTC(dtStampUTC) ? dtStampUTC : "19700101T000000Z";
  const safeProdID = sanitizeSingleLine(options.prodID ?? DEFAULT_PROD_ID);
  const calendarName = options.calendarName ?? DEFAULT_CALENDAR_NAME;
  const alarms = normalizeAlarms(options.alarmDaysBefore ?? DEFAULT_ALARMS);
  const includePastDue = options.includePastDue ?? true;
  const includeHypothetical = options.includeHypothetical ?? true;
  const includeDisclaimer = options.includeDisclaimer ?? true;

  const filtered = milestones
    .filter((m) => {
      if (!includePastDue && m.isPastDue) return false;
      if (!includeHypothetical && m.isHypothetical) return false;
      return isDate(m.date);
    })
    .sort(compareMilestonesForICS);

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${safeProdID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeICSText(calendarName)}`,
  ];
  if (options.calendarDescription && options.calendarDescription.trim().length > 0) {
    lines.push(`X-WR-CALDESC:${escapeICSText(options.calendarDescription.trim())}`);
  }

  const seenUIDCounts = new Map<string, number>();
  const trimmedPlanId = options.planId?.trim() ?? "";
  const uidPrefix = trimmedPlanId.length > 0 ? `plan:${trimmedPlanId}|` : "";

  for (const m of filtered) {
    const endISO = addDays(m.date, 1);
    if (endISO === undefined) continue;
    // Exclude mutable `m.date` from UID hash so re-importing updated .ics files updates moved deadlines in place (T15).
    const hashInput = `${uidPrefix}${m.office}|${m.id}|${m.categoryKey}|${m.title}`;
    const hex16 = sha256Hex(hashInput).slice(0, 16);
    const baseUID = `${hex16}@patent-plan.local`;
    const seenCount = (seenUIDCounts.get(baseUID) ?? 0) + 1;
    seenUIDCounts.set(baseUID, seenCount);
    const uid = seenCount === 1 ? baseUID : `${hex16}-${seenCount}@patent-plan.local`;

    const cleanTitle = stripLeadingOfficePrefix(m.title, m.office);
    const baseSummary = m.office.length === 0 ? m.title : `[${m.office}] ${cleanTitle}`;
    const summaryRaw =
      options.grantDateForEstimateNote && options.grantDateForEstimateNote.length > 0 && isGrantDependent(m)
        ? `ESTIMATE: ${baseSummary} (if granted ${options.grantDateForEstimateNote})`
        : baseSummary;
    const baseDescription = buildDescription(m, includeDisclaimer);
    const descriptionRaw =
      options.eventNotice && options.eventNotice.trim().length > 0
        ? baseDescription.length > 0
          ? `${baseDescription}\n${options.eventNotice.trim()}`
          : options.eventNotice.trim()
        : baseDescription;

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${safeStamp}`);
    lines.push(`DTSTART;VALUE=DATE:${yyyymmdd(m.date)}`);
    lines.push(`DTEND;VALUE=DATE:${yyyymmdd(endISO)}`);
    lines.push(`SUMMARY:${escapeICSText(summaryRaw)}`);
    if (descriptionRaw.length > 0) {
      lines.push(`DESCRIPTION:${escapeICSText(descriptionRaw)}`);
    }
    if (m.categoryTitle.length > 0) {
      lines.push(`CATEGORIES:${escapeICSText(m.categoryTitle)}`);
    }
    lines.push("TRANSP:TRANSPARENT");

    for (const days of alarms) {
      const alarmDesc =
        days === 0 ? `Due today: ${summaryRaw}` : `Reminder (${days}d before): ${summaryRaw}`;
      lines.push("BEGIN:VALARM");
      lines.push("ACTION:DISPLAY");
      lines.push(`DESCRIPTION:${escapeICSText(alarmDesc)}`);
      lines.push(`TRIGGER:-P${days}D`);
      lines.push("END:VALARM");
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldICSLine).join(CRLF) + CRLF;
}

export function renderDeadlinesICS(
  deadlinesInput: DeadlinesSnapshot | ProjectDeadlinesReport,
  dtStampUTC?: string,
  options: ICSExportOptions = {},
): string {
  const snapshot =
    "filingRoute" in deadlinesInput ? mapDeadlinesSnapshot(deadlinesInput) : deadlinesInput;
  const stamp = dtStampUTC ?? defaultDTStampUTC(snapshot.asOf);
  const effectiveOptions: ICSExportOptions = { ...options };
  if (effectiveOptions.planId === undefined && snapshot.planId) {
    effectiveOptions.planId = snapshot.planId;
  }
  if (effectiveOptions.grantDateForEstimateNote === undefined && snapshot.epPostGrantFork?.grantDate) {
    effectiveOptions.grantDateForEstimateNote = snapshot.epPostGrantFork.grantDate;
  }
  return renderICS(snapshot.milestones, stamp, effectiveOptions);
}

export const ICSCalendarExporter = {
  defaultDTStampUTC,
  isValidDTStampUTC,
  parseAlarmDays,
  escapeText: escapeICSText,
  foldLine: foldICSLine,
  render: renderICS,
  renderDeadlines: renderDeadlinesICS,
};
