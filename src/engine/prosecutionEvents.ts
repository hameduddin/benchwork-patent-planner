// Pure, deterministic prosecution event catalog, extension-ladder stepper builder,
// allowance-to-grant reconciliation nudge, and offline natural-language intent parser (Part B Option 2).
// Mirror of Swift `PTService/Interface/ProsecutionEventCatalog.swift`.

import { addDays, addMonths, daysBetween } from "./dates.ts";
import { adjustDeadline } from "./holidays.ts";
import type {
  DeadlineEventStageGroup,
  DeadlineEventType,
  DeadlineHolidaysTable,
  ProjectMilestone,
} from "./types.ts";

export interface ExtensionLadderStep {
  stepIndex: number;
  label: string;
  date: string;
  nominalDate?: string;
  holidayNote?: string;
  isBase: boolean;
  isHardWall: boolean;
}

export interface ExtensionLadderModel {
  id: string;
  ladderGroup: string;
  office: string;
  triggerEventKey: string;
  triggerEventDate: string;
  eventShortLabel: string;
  initialMilestoneID: string;
  maxMilestoneID: string;
  initialDate: string;
  maxDate: string;
  steps: ExtensionLadderStep[];
  caveat?: string;
}

export interface GrantReconcileNudge {
  eventKey: string;
  office: string;
  eventShortLabel: string;
  eventDate: string;
  currentGrantDate?: string;
  suggestedGrantDate: string;
  message: string;
}

export interface ParsedEventIntent {
  eventKey: string;
  office: string;
  eventLabel: string;
  shortLabel: string;
  stageGroup: DeadlineEventStageGroup;
  date: string;
  help: string;
}

export function eligibleProsecutionEvents(
  eventTypes: readonly DeadlineEventType[],
  activeOffices: readonly string[],
  filingRoute: string,
  officeRoutes: Record<string, string> = {},
): DeadlineEventType[] {
  const activeSet = new Set(activeOffices.map((o) => o.toUpperCase()));
  const hasPCT =
    filingRoute === "pctNationalPhase" ||
    activeOffices.some((o) => {
      const up = o.toUpperCase();
      return up.startsWith("WO.") || officeRoutes[up] === "pctNationalPhase";
    });
  const out: DeadlineEventType[] = [];
  for (const et of eventTypes) {
    const off = et.office.toUpperCase();
    if (et.scope === "family" || off === "PCT" || off === "ALL") {
      if (et.route === "pctNationalPhase" && !hasPCT) continue;
      if (et.route === "direct" && filingRoute !== "direct") continue;
    } else {
      if (!activeSet.has(off) && !(off === "EP" && activeSet.has("EP-UP"))) continue;
      const resolvedRoute = officeRoutes[off] ?? filingRoute;
      if (et.route === "pctNationalPhase" && resolvedRoute !== "pctNationalPhase") continue;
      if (et.route === "direct" && resolvedRoute !== "direct") continue;
    }
    out.push(et);
  }
  return out;
}

export function shortEventLabel(key: string, eventTypes: readonly DeadlineEventType[]): string {
  return eventTypes.find((e) => e.key === key)?.shortLabel ?? key;
}

export function allowanceGrantReconcileNudge(
  eventDates: Record<string, string>,
  eventTypes: readonly DeadlineEventType[],
  currentGrantDate?: string,
): GrantReconcileNudge | undefined {
  if (!currentGrantDate) return undefined;
  const byKey = new Map(eventTypes.map((e) => [e.key, e]));
  const allowanceKeys = Object.keys(eventDates)
    .sort()
    .filter((k) => {
      const meta = byKey.get(k);
      if (meta) return meta.stageGroup === "allowance";
      const low = k.toLowerCase();
      return (
        low.includes("allowance") ||
        low.includes("r71_3") ||
        low.includes("acceptance") ||
        low.includes("eligibility")
      );
    });
  for (const key of allowanceKeys) {
    const evDate = eventDates[key];
    if (!evDate) continue;
    const suggested = addMonths(evDate, 4);
    const threshold = addMonths(evDate, 2) ?? evDate;
    if (!suggested) continue;
    if (currentGrantDate <= threshold) {
      const meta = byKey.get(key);
      const office = meta?.office ?? (key.split(".")[0] ?? "").toUpperCase();
      const short = meta?.shortLabel ?? key;
      return {
        eventKey: key,
        office,
        eventShortLabel: short,
        eventDate: evDate,
        currentGrantDate,
        suggestedGrantDate: suggested,
        message: `${short} (${evDate}) is near or after Est. Grant (${currentGrantDate}). Adjust Est. Grant to ${suggested}?`,
      };
    }
  }
  return undefined;
}

export function buildExtensionLadders(
  milestones: readonly ProjectMilestone[],
  eventDates: Record<string, string>,
  eventTypes: readonly DeadlineEventType[],
  adjustForHolidays = false,
  holidayTable?: DeadlineHolidaysTable,
): ExtensionLadderModel[] {
  const grouped = new Map<string, { initial?: ProjectMilestone; max?: ProjectMilestone }>();
  for (const m of milestones) {
    if (!m.ladderGroup || !m.ladderTier) continue;
    const bucket = `${m.office}|${m.ladderGroup}`;
    const pair = grouped.get(bucket) ?? {};
    if (m.ladderTier === "initial") pair.initial = m;
    else if (m.ladderTier === "max") pair.max = m;
    grouped.set(bucket, pair);
  }
  const out: ExtensionLadderModel[] = [];
  for (const key of [...grouped.keys()].sort()) {
    const pair = grouped.get(key);
    if (!pair?.initial || !pair?.max) continue;
    const initMS = pair.initial;
    const maxMS = pair.max;
    const evKey = initMS.triggerEventKey ?? maxMS.triggerEventKey ?? "";
    const evDate = eventDates[evKey] ?? initMS.windowStartDate ?? maxMS.windowStartDate ?? initMS.date;
    const short = shortEventLabel(evKey, eventTypes);

    const steps: ExtensionLadderStep[] = [
      {
        stepIndex: 0,
        label: "Base",
        date: initMS.date,
        nominalDate: initMS.nominalDate,
        holidayNote: initMS.holidayAdjustmentNote,
        isBase: true,
        isHardWall: false,
      },
    ];
    const baseRef = initMS.nominalDate ?? initMS.date;
    const maxRef = maxMS.nominalDate ?? maxMS.date;
    const spanDays = daysBetween(baseRef, maxRef);
    if (spanDays !== undefined && spanDays > 45) {
      const totalExtMonths = Math.max(1, Math.round(spanDays / 30.4375));
      if (totalExtMonths > 1 && totalExtMonths <= 6) {
        for (let m = 1; m < totalExtMonths; m++) {
          const nom = addMonths(baseRef, m);
          if (!nom || !(nom < maxRef)) continue;
          let eff = nom;
          let nomRec: string | undefined;
          let note: string | undefined;
          if (adjustForHolidays && holidayTable) {
            const adj = adjustDeadline(nom, initMS.office, false, false, holidayTable);
            eff = adj.adjustedDate;
            if (adj.wasAdjusted) nomRec = adj.nominalDate;
            note = adj.reason;
          }
          steps.push({
            stepIndex: m,
            label: `+${m}m ext`,
            date: eff,
            nominalDate: nomRec,
            holidayNote: note,
            isBase: false,
            isHardWall: false,
          });
        }
      }
    }
    steps.push({
      stepIndex: steps.length,
      label: steps.length > 1 ? `+${steps.length}m Wall` : "Max Wall",
      date: maxMS.date,
      nominalDate: maxMS.nominalDate,
      holidayNote: maxMS.holidayAdjustmentNote,
      isBase: false,
      isHardWall: true,
    });

    out.push({
      id: `${initMS.office}|${initMS.ladderGroup}`,
      ladderGroup: initMS.ladderGroup ?? "",
      office: initMS.office,
      triggerEventKey: evKey,
      triggerEventDate: evDate,
      eventShortLabel: short,
      initialMilestoneID: initMS.id,
      maxMilestoneID: maxMS.id,
      initialDate: initMS.date,
      maxDate: maxMS.date,
      steps,
      caveat: initMS.ambiguityNote ?? maxMS.ambiguityNote,
    });
  }
  return out;
}

const EVENT_CUES = [
  "oa",
  "office action",
  "allowance",
  "noa",
  "r71",
  "r.71",
  "71(3)",
  "r161",
  "r.161",
  "161",
  "esr",
  "isr",
  "fer",
  "written opinion",
  "eligibility",
  "acceptance",
  "exam report",
  "mailed",
  "issued",
  "published",
];

function matchesWord(haystack: string, word: string): boolean {
  return haystack
    .split(/[^a-z0-9]+/)
    .some((tok) => tok === word);
}

function keywordScore(low: string, et: DeadlineEventType): number {
  switch (et.key) {
    case "pct.isrMailed":
      return low.includes("isr") ? 10 : 0;
    case "ep.searchReportPublished":
      return low.includes("esr") || low.includes("search report") ? 10 : 0;
    case "ep.r161Mailed":
      return low.includes("161") || low.includes("162") ? 10 : 0;
    case "ep.r71_3Mailed":
      return low.includes("71(3)") || low.includes("r71") || low.includes("r.71") || low.includes("allowance") ? 10 : 0;
    case "in.ferMailed":
      return low.includes("fer") || low.includes("exam") || low.includes("oa") ? 10 : 0;
    case "sg.woMailed":
      return low.includes("written opinion") || low.includes("wo") || low.includes("oa") ? 8 : 0;
    case "sg.eligibilityMailed":
      return low.includes("eligib") || low.includes("allowance") || low.includes("noa") ? 9 : 0;
    default:
      if (et.stageGroup === "allowance") {
        return low.includes("allowance") || low.includes("noa") || low.includes("accept") ? 9 : 0;
      }
      if (et.key.includes("firstExamReport")) {
        return low.includes("exam") || low.includes("report") || low.includes("oa") ? 8 : 0;
      }
      if (et.stageGroup === "examination") {
        return low.includes("oa") || low.includes("office action") || low.includes("examiner") ? 8 : 0;
      }
      return 0;
  }
}

const MONTH_NAMES: ReadonlyArray<[string, number]> = [
  ["january", 1],
  ["jan", 1],
  ["february", 2],
  ["feb", 2],
  ["march", 3],
  ["mar", 3],
  ["april", 4],
  ["apr", 4],
  ["may", 5],
  ["june", 6],
  ["jun", 6],
  ["july", 7],
  ["jul", 7],
  ["august", 8],
  ["aug", 8],
  ["september", 9],
  ["sep", 9],
  ["sept", 9],
  ["october", 10],
  ["oct", 10],
  ["november", 11],
  ["nov", 11],
  ["december", 12],
  ["dec", 12],
];

function daysInMonth(year: number, month: number): number {
  if ([1, 3, 5, 7, 8, 10, 12].includes(month)) return 31;
  if ([4, 6, 9, 11].includes(month)) return 30;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
}

function parseDateFromQuery(query: string, asOf: string): string | undefined {
  const low = query.toLowerCase();
  if (low.includes("today")) return asOf;
  if (low.includes("yesterday")) return addDays(asOf, -1);
  if (low.includes("-7d")) return addDays(asOf, -7);
  if (low.includes("-1m")) return addMonths(asOf, -1);

  const iso = query.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];

  const defaultYear = Number.parseInt(asOf.slice(0, 4), 10) || 2026;
  for (const [name, mNum] of MONTH_NAMES) {
    const re = new RegExp(`\\b${name}\\s+(\\d{1,2})(?:(?:,\\s*|\\s+)(\\d{4}))?\\b`, "i");
    const m = query.match(re);
    if (!m) continue;
    const day = Number.parseInt(m[1], 10);
    if (day < 1 || day > 31) continue;
    const year = m[2] ? Number.parseInt(m[2], 10) : defaultYear;
    const clampedDay = Math.min(day, daysInMonth(year, mNum));
    return `${String(year).padStart(4, "0")}-${String(mNum).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
  }
  return undefined;
}

export function parseProsecutionEventIntent(
  query: string,
  eventTypes: readonly DeadlineEventType[],
  activeOffices: readonly string[],
  asOf: string,
): ParsedEventIntent | undefined {
  const trimmed = query.trim();
  if (trimmed.length < 4) return undefined;
  const low = trimmed.toLowerCase();
  if (!EVENT_CUES.some((c) => low.includes(c))) return undefined;

  let best: { et: DeadlineEventType; score: number } | undefined;
  for (const et of eventTypes) {
    const offLow = et.office.toLowerCase();
    const hasOffice = matchesWord(low, offLow) || (offLow === "pct" && (low.includes("pct") || low.includes("isr")));
    if (!hasOffice) continue;
    const score = keywordScore(low, et);
    if (score <= 0) continue;
    const bonus = activeOffices.includes(et.office) ? 1 : 0;
    if (!best || score + bonus > best.score) best = { et, score: score + bonus };
  }
  if (!best) return undefined;
  const date = parseDateFromQuery(trimmed, asOf) ?? asOf;
  return {
    eventKey: best.et.key,
    office: best.et.office,
    eventLabel: best.et.label,
    shortLabel: best.et.shortLabel,
    stageGroup: best.et.stageGroup,
    date,
    help: best.et.help,
  };
}
