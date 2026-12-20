// Fee-line event dates taken from the deadline engine's milestones, so `planUnified` and `computeProjectDeadlines`
// agree. Port of PTFees Impl/PlannerMilestoneDatesImpl.swift.

import { evaluateDeadlineRules } from "./deadlineRules.ts";
import { FeeTrigger } from "./feeEngine.ts";
import type { DeadlineRuleContext } from "./settledFilings.ts";
import type {
  DeadlineRulesTable,
  FeeFilingRoute,
  HolidayCalendarHorizon,
  ProjectMilestone,
} from "./types.ts";

export interface PlannerMilestoneDate {
  date: string;
  calendarHorizon?: HolidayCalendarHorizon;
}

export interface PlannerMilestoneDates {
  nationalPhaseEntry?: PlannerMilestoneDate;
  examinationRequest?: PlannerMilestoneDate;
}

export interface PlannerOfficeEventDates {
  filing?: string;
  nationalPhaseEntry?: string;
  byTrigger: Record<string, string>;
  horizons: Record<string, HolidayCalendarHorizon>;
}

function earlier(a: PlannerMilestoneDate | undefined, m: ProjectMilestone): PlannerMilestoneDate {
  const b: PlannerMilestoneDate = { date: m.date, calendarHorizon: m.calendarHorizon };
  if (!a) return b;
  if (a.date === b.date) return a.calendarHorizon !== undefined ? a : b;
  return a.date < b.date ? a : b;
}

/** The earliest entry and examination-request milestone of each office. */
export function selectPlannerMilestoneDates(milestones: readonly ProjectMilestone[]): Record<string, PlannerMilestoneDates> {
  const out: Record<string, PlannerMilestoneDates> = {};
  for (const m of milestones) {
    if (m.office === "ALL") continue;
    const isEntry = m.category === "pctNationalPhase";
    const isExam = !isEntry && m.id.toLowerCase().includes("examrequest");
    if (!isEntry && !isExam) continue;
    const dates = out[m.office] ?? {};
    if (isEntry) dates.nationalPhaseEntry = earlier(dates.nationalPhaseEntry, m);
    else dates.examinationRequest = earlier(dates.examinationRequest, m);
    out[m.office] = dates;
  }
  return out;
}

/** Runs `evaluateDeadlineRules` and keeps the entry and examination-request dates per office. */
export function computePlannerMilestoneDates(
  deadlineRules: DeadlineRulesTable | undefined,
  offices: string[],
  ctx: DeadlineRuleContext,
): Record<string, PlannerMilestoneDates> {
  if (!deadlineRules) return {};
  return selectPlannerMilestoneDates(evaluateDeadlineRules(deadlineRules, offices, ctx));
}

/** Event dates for one office. The PCT-route `filing` event is the national-phase entry milestone, when computed. */
export function plannerOfficeEventDates(args: {
  route: FeeFilingRoute;
  officeFilingDate?: string;
  milestones?: PlannerMilestoneDates;
  grantDate?: string;
  hasDeadlineRules?: boolean;
}): PlannerOfficeEventDates {
  const entry = args.route === "pctNationalPhase" ? args.milestones?.nationalPhaseEntry : undefined;
  const filing = entry?.date ?? args.officeFilingDate;
  const byTrigger: Record<string, string> = {};
  const horizons: Record<string, HolidayCalendarHorizon> = {};
  if (filing !== undefined) byTrigger[FeeTrigger.filing] = filing;
  if (entry?.calendarHorizon !== undefined) horizons[FeeTrigger.filing] = entry.calendarHorizon;
  if (args.milestones?.examinationRequest !== undefined) {
    byTrigger[FeeTrigger.examinationRequest] = args.milestones.examinationRequest.date;
    if (args.milestones.examinationRequest.calendarHorizon !== undefined) {
      horizons[FeeTrigger.examinationRequest] = args.milestones.examinationRequest.calendarHorizon;
    }
  } else if (entry !== undefined) {
    // PCT offices without a separate delayed examination-request rule anchor examination fees to PCT NPE
    // rather than silently falling back to `asOf` (today) (N8).
    byTrigger[FeeTrigger.examinationRequest] = entry.date;
    if (entry.calendarHorizon !== undefined) {
      horizons[FeeTrigger.examinationRequest] = entry.calendarHorizon;
    }
  } else if (args.hasDeadlineRules && filing !== undefined) {
    // Direct offices evaluated with deadline rules that lack a delayed exam-request rule anchor to filing date (N8).
    byTrigger[FeeTrigger.examinationRequest] = filing;
  }
  if (args.grantDate !== undefined) {
    byTrigger[FeeTrigger.grant] = args.grantDate;
    byTrigger[FeeTrigger.allowance] = args.grantDate;
    byTrigger[FeeTrigger.finalFee] = args.grantDate;
  }
  return {
    filing,
    nationalPhaseEntry: entry?.date,
    byTrigger,
    horizons,
  };
}
