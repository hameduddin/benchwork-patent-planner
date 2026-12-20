// Pure, synchronous, data-driven statutory & tariff legal cliff detector (Phase B3).
// Port of PTService LegalCliffDetector.swift, LegalCliffDetectorImpl.swift,
// LegalCliffDetectorPriorityAndFeesImpl.swift, and FeeScheduleEffectiveStepsImpl.swift.
// All 10 LegalCliffKinds derive thresholds and citations strictly from `EngineData` (public/data/).

import { addMonths, isDate } from "./dates.ts";
import { PROJECT_DATE_LABELS, type ProjectDateKey } from "./dateSpec.ts";
import {
  UNITARY_EFFECT_IN_ROMANIA_FROM,
  UNITARY_PATENT_FROM,
  officialReferenceEntry,
} from "./epMembership.ts";
import { OfficialFeeReferences } from "./references.ts";
import type {
  EngineData,
  FeeFilingRoute,
  FeeSchedule,
  FeeSourceEntry,
  GracePeriodRule,
  PriorityRestorationFilingRoute,
  PriorityRestorationRoute,
  PriorityRestorationRule,
  RenewalSchedule,
  ResolvedPriorityRestoration,
} from "./types.ts";

export type LegalCliffKind =
  | "noveltyStrictBar"
  | "noveltyGraceCutoff"
  | "priorityWindowTwelveMonth"
  | "priorityRestorationWindow"
  | "priorityRestorationRuleChange"
  | "priorityNonRestorableRoute"
  | "upcLaunchDate"
  | "romaniaUPAccession"
  | "feeScheduleEffectiveStep"
  | "feeScheduleBeforeEarliest";

export const LEGAL_CLIFF_KINDS: readonly LegalCliffKind[] = [
  "noveltyStrictBar",
  "noveltyGraceCutoff",
  "priorityWindowTwelveMonth",
  "priorityRestorationWindow",
  "priorityRestorationRuleChange",
  "priorityNonRestorableRoute",
  "upcLaunchDate",
  "romaniaUPAccession",
  "feeScheduleEffectiveStep",
  "feeScheduleBeforeEarliest",
];

export type LegalCliffSeverity = "info" | "warning" | "critical";
export type LegalCliffDirection = "entered" | "exited" | "crossedForward" | "crossedBackward";

export interface LegalCliffCrossing {
  id: string;
  kind: LegalCliffKind;
  severity: LegalCliffSeverity;
  direction: LegalCliffDirection;
  office: string;
  dateKey: ProjectDateKey;
  cliffDate: string;
  fromDate: string;
  toDate: string;
  summary: string;
  citation: string;
  sourceURL?: string;
}

export interface FeeScheduleEffectiveStep {
  office: string;
  effectiveFrom: string;
  isEarliestRecorded: boolean;
  citation: string;
  sourceURL?: string;
}

const PRIORITY_STANDARD_DISPLAY: Record<string, string> = {
  unintentional: "Unintentional",
  dueCare: "Due Care",
  both: "Due Care / Unintentional",
  none: "None (Strict 12m)",
};

const GRACE_ANCHOR_LABELS: Record<string, string> = {
  filing: "Filing Date",
  effectiveFiling: "Effective Filing Date",
  priority: "Priority Date",
};

const GRACE_CATEGORY_LABELS: Record<string, string> = {
  broad: "Broad Grace Period",
  conditionalDeclaration: "Conditional / Declaration",
  narrowExceptions: "Narrow Exceptions Only",
};

// ---------------------------------------------------------------------------------------------------------------
// Fee Schedule Effective Steps Extraction (FeeScheduleEffectiveStepsImpl.swift)

function extractStepsForOffice(
  office: string,
  feeSchedule: FeeSchedule | undefined,
  renewalSchedule: RenewalSchedule | undefined,
  sourceEntry: FeeSourceEntry | undefined,
): FeeScheduleEffectiveStep[] {
  const citationsByDate = new Map<string, Set<string>>();

  const addRow = (effRaw: string, citationRaw: string) => {
    const eff = effRaw.trim();
    if (!isDate(eff)) return;
    let set = citationsByDate.get(eff);
    if (!set) {
      set = new Set<string>();
      citationsByDate.set(eff, set);
    }
    const cit = citationRaw.trim();
    if (cit.length > 0) set.add(cit);
  };

  if (feeSchedule) {
    for (const item of feeSchedule.items) {
      for (const row of item.rows) addRow(row.effectiveFrom, item.citation);
    }
  }
  if (renewalSchedule) {
    for (const stage of renewalSchedule.stages) {
      for (const row of stage.rows) addRow(row.effectiveFrom, stage.citation);
      if (stage.perUnit) {
        for (const row of stage.perUnit.rows) addRow(row.effectiveFrom, stage.citation);
      }
    }
    if (renewalSchedule.surcharge?.rows) {
      for (const row of renewalSchedule.surcharge.rows) {
        addRow(row.effectiveFrom, renewalSchedule.surcharge.citation);
      }
    }
  }

  const sortedDates = [...citationsByDate.keys()].sort();
  if (sortedDates.length === 0) return [];

  const primaryURL =
    feeSchedule?.sourceURL?.trim() ||
    renewalSchedule?.sourceURL?.trim() ||
    sourceEntry?.officialFeeURL?.trim() ||
    undefined;

  return sortedDates.map((eff, idx) => {
    const uniqueCitations = [...(citationsByDate.get(eff) ?? [])].sort();
    const citation =
      uniqueCitations.length === 0
        ? `${office} official fee schedule (effective ${eff})`
        : uniqueCitations.slice(0, 2).join("; ");
    const step: FeeScheduleEffectiveStep = {
      office,
      effectiveFrom: eff,
      isEarliestRecorded: idx === 0,
      citation,
    };
    if (primaryURL) step.sourceURL = primaryURL;
    return step;
  });
}

export function buildFeeScheduleEffectiveSteps(
  data: EngineData,
  offices?: string[],
): Record<string, FeeScheduleEffectiveStep[]> {
  let targetOffices: string[];
  if (offices && offices.length > 0) {
    targetOffices = normalizeOffices(offices);
  } else {
    targetOffices = [...new Set([...Object.keys(data.feeSchedules), ...Object.keys(data.renewalSchedules)])].sort();
  }
  const sourceByOffice = new Map(data.feeSources.sources.map((s) => [s.office.toUpperCase(), s]));
  const result: Record<string, FeeScheduleEffectiveStep[]> = {};
  for (const office of targetOffices) {
    const steps = extractStepsForOffice(
      office,
      data.feeSchedules[office],
      data.renewalSchedules[office],
      sourceByOffice.get(office),
    );
    if (steps.length > 0) result[office] = steps;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared Pure Helpers

function normalizeOffices(offices: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of offices) {
    const code = raw.trim().toUpperCase();
    if (code.length > 0 && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

function baseGraceLookupKey(office: string): string {
  if (office === "EP-UP") return "EP";
  if (office.startsWith("WO.")) return "WO";
  return office;
}

function effectiveRoute(
  office: string,
  defaultRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
): FeeFilingRoute {
  if (office.startsWith("WO.")) return "pctNationalPhase";
  return officeRoutes[office] ?? defaultRoute;
}

function effectiveFilingDate(
  office: string,
  route: FeeFilingRoute,
  dates: Partial<Record<ProjectDateKey, string>>,
): { key: ProjectDateKey; day: string } | undefined {
  if (route === "pctNationalPhase" || office.startsWith("WO.")) {
    if (dates.pctFiling && isDate(dates.pctFiling)) return { key: "pctFiling", day: dates.pctFiling };
    if (dates.filing && isDate(dates.filing)) return { key: "filing", day: dates.filing };
    return undefined;
  }
  if (dates.filing && isDate(dates.filing)) return { key: "filing", day: dates.filing };
  return undefined;
}

function graceAnchor(
  anchorKey: string,
  dates: Partial<Record<ProjectDateKey, string>>,
  office: string,
  route: FeeFilingRoute,
): { key: ProjectDateKey; day: string } | undefined {
  if (anchorKey === "priority") {
    if (dates.priority && isDate(dates.priority)) return { key: "priority", day: dates.priority };
    return effectiveFilingDate(office, route, dates);
  }
  if (anchorKey === "effectiveFiling") {
    const prio = dates.priority && isDate(dates.priority) ? dates.priority : undefined;
    const file = effectiveFilingDate(office, route, dates);
    if (prio && file) return prio <= file.day ? { key: "priority", day: prio } : file;
    if (prio) return { key: "priority", day: prio };
    return file;
  }
  return effectiveFilingDate(office, route, dates);
}

function makeCrossing(
  kind: LegalCliffKind,
  severity: LegalCliffSeverity,
  direction: LegalCliffDirection,
  office: string,
  dateKey: ProjectDateKey,
  cliffDate: string,
  fromDate: string,
  toDate: string,
  summary: string,
  citation: string,
  sourceURL?: string,
): LegalCliffCrossing {
  const c: LegalCliffCrossing = {
    id: `${kind}:${office}:${dateKey}:${cliffDate}`,
    kind,
    severity,
    direction,
    office,
    dateKey,
    cliffDate,
    fromDate,
    toDate,
    summary,
    citation,
  };
  if (sourceURL && sourceURL.length > 0) c.sourceURL = sourceURL;
  return c;
}

function severityRank(s: LegalCliffSeverity): number {
  return s === "critical" ? 0 : s === "warning" ? 1 : 2;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Novelty & Grace Period Cliffs

function detectNoveltyCliffs(
  baselineDates: Partial<Record<ProjectDateKey, string>>,
  candidateDates: Partial<Record<ProjectDateKey, string>>,
  offices: string[],
  filingRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
  graceByOffice: Map<string, GracePeriodRule>,
  fallbackSourceURL: string,
): LegalCliffCrossing[] {
  const baseDisc = baselineDates.disclosure;
  const candDisc = candidateDates.disclosure;
  if (!baseDisc || !candDisc || !isDate(baseDisc) || !isDate(candDisc)) return [];

  const out: LegalCliffCrossing[] = [];
  const seenRuleOffices = new Set<string>();

  for (const office of offices) {
    const lookupKey = baseGraceLookupKey(office);
    if (seenRuleOffices.has(lookupKey)) continue;
    seenRuleOffices.add(lookupKey);
    const rule = graceByOffice.get(lookupKey);
    if (!rule) continue;

    const route = effectiveRoute(office, filingRoute, officeRoutes);
    const baseAnchor = graceAnchor(rule.anchor, baselineDates, office, route);
    const candAnchor = graceAnchor(rule.anchor, candidateDates, office, route);
    if (!baseAnchor || !candAnchor) continue;

    const discMoved = baseDisc !== candDisc;
    const anchorMoved = baseAnchor.day !== candAnchor.day;
    if (!discMoved && !anchorMoved) continue;

    const attributedKey: ProjectDateKey = discMoved && !anchorMoved ? "disclosure" : candAnchor.key;
    const fromDay = discMoved && !anchorMoved ? baseDisc : baseAnchor.day;
    const toDay = discMoved && !anchorMoved ? candDisc : candAnchor.day;

    const sourceURL = rule.sourceURL || fallbackSourceURL || undefined;
    const anchorLabel = GRACE_ANCHOR_LABELS[rule.anchor] ?? "Filing Date";
    const categoryLabel = GRACE_CATEGORY_LABELS[rule.category] ?? rule.category;

    // 1a. Strict novelty bar (months === 0 or narrowExceptions)
    // Compare against effective filing date (earliest of priority and filing) so a disclosure AFTER
    // a valid priority date (`disclosure >= priority`) never falsely triggers a strict novelty bar (N14).
    if (rule.months === 0 || rule.category === "narrowExceptions") {
      const baseEff = graceAnchor("effectiveFiling", baselineDates, office, route) ?? baseAnchor;
      const candEff = graceAnchor("effectiveFiling", candidateDates, office, route) ?? candAnchor;
      const baseBarred = baseDisc < baseEff.day;
      const candBarred = candDisc < candEff.day;
      if (baseBarred !== candBarred) {
        const threshold = attributedKey === "disclosure" ? candEff.day : candDisc;
        const dir: LegalCliffDirection = candBarred ? "entered" : "exited";
        const sev: LegalCliffSeverity = candBarred ? "critical" : "info";
        const scopeNote =
          rule.months === 0
            ? "no standalone grace period"
            : `${rule.months}m narrow exceptions only; general self-disclosure is not protected`;
        const summary = candBarred
          ? `${rule.office}: Disclosure precedes effective filing date — strict novelty bar applies (${scopeNote}).`
          : `${rule.office}: Disclosure no longer precedes effective filing date — strict novelty bar cleared.`;
        out.push(
          makeCrossing(
            "noveltyStrictBar",
            sev,
            dir,
            rule.office,
            attributedKey,
            threshold,
            fromDay,
            toDay,
            summary,
            rule.citation,
            sourceURL,
          ),
        );
      }
    }

    // 1b. Grace cutoff (months > 0)
    if (rule.months > 0) {
      const baseDeadline = addMonths(baseDisc, rule.months);
      const candDeadline = addMonths(candDisc, rule.months);
      if (baseDeadline && candDeadline) {
        const baseExpired = baseAnchor.day > baseDeadline;
        const candExpired = candAnchor.day > candDeadline;
        if (baseExpired !== candExpired) {
          const thresholdDay =
            attributedKey === "disclosure"
              ? (addMonths(candAnchor.day, -rule.months) ?? candDeadline)
              : candDeadline;
          const dir: LegalCliffDirection = candExpired ? "exited" : "entered";
          const sev: LegalCliffSeverity = candExpired ? "critical" : "info";
          const summary = candExpired
            ? `${rule.office}: ${anchorLabel} exceeds the ${rule.months}-month ${categoryLabel.toLowerCase()} grace cutoff (deadline ${candDeadline}).`
            : `${rule.office}: ${anchorLabel} is now within the ${rule.months}-month ${categoryLabel.toLowerCase()} grace window (cutoff ${candDeadline}).`;
          out.push(
            makeCrossing(
              "noveltyGraceCutoff",
              sev,
              dir,
              rule.office,
              attributedKey,
              thresholdDay,
              fromDay,
              toDay,
              summary,
              rule.citation,
              sourceURL,
            ),
          );
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Priority Window, Restoration & Rule Change Cliffs

function priorityRuleBucket(
  info: FeeSourceEntry,
  route: PriorityRestorationFilingRoute,
): PriorityRestorationRule[] {
  const rules = info.priorityRestorationRules ?? [];
  if (rules.length === 0) return [];
  const target: PriorityRestorationRoute = route === "pctNationalPhase" ? "pctNationalPhase" : "direct";
  const exact = rules.filter((r) => r.route === target);
  return exact.length === 0 ? rules.filter((r) => r.route === "any") : exact;
}

function resolvePriorityForCliff(
  info: FeeSourceEntry,
  route: PriorityRestorationFilingRoute,
  filingDate: string,
): ResolvedPriorityRestoration {
  const bucket = priorityRuleBucket(info, route);
  if (bucket.length === 0) {
    return {
      months: info.priorityRestorationMonths,
      standard: info.priorityRestorationStandard,
      note: info.priorityRestorationNote,
      matchedRoute: "any",
    };
  }
  const baseline = bucket.find((r) => r.effectiveFrom === undefined);
  const dated = bucket
    .filter((r): r is PriorityRestorationRule & { effectiveFrom: string } => r.effectiveFrom !== undefined)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0));
  let activeDated: PriorityRestorationRule | undefined;
  for (const r of dated) {
    if (r.effectiveFrom <= filingDate) activeDated = r;
  }
  const chosen = activeDated ?? baseline ?? bucket[0];
  const nextEffectiveFrom = dated.find((r) => r.effectiveFrom > filingDate)?.effectiveFrom;
  return {
    months: chosen.months,
    standard: chosen.standard,
    note: chosen.note ?? info.priorityRestorationNote,
    matchedRoute: chosen.route,
    effectiveFrom: chosen.effectiveFrom,
    nextEffectiveFrom,
  };
}

function priorityCitation(preferredNote: string): string {
  const trimmed = preferredNote.trim();
  return trimmed.length > 0 ? trimmed : "Paris Convention Art. 4C(1); PCT Rules 26bis.3 / 49ter";
}

function detectPriorityCliffs(
  baselineDates: Partial<Record<ProjectDateKey, string>>,
  candidateDates: Partial<Record<ProjectDateKey, string>>,
  offices: string[],
  filingRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
  jurisdictionsByOffice: Map<string, FeeSourceEntry>,
): LegalCliffCrossing[] {
  const out: LegalCliffCrossing[] = [];
  const wipoURL = OfficialFeeReferences.wipoPriorityRestorationReservationsURL;

  for (const office of offices) {
    const info = jurisdictionsByOffice.get(office) ?? (office === "EP-UP" ? jurisdictionsByOffice.get("EP") : undefined);
    if (!info) continue;
    const route = effectiveRoute(office, filingRoute, officeRoutes);
    const prioRoute: PriorityRestorationFilingRoute = route === "pctNationalPhase" ? "pctNationalPhase" : "direct";

    const baseFile = effectiveFilingDate(office, route, baselineDates);
    const candFile = effectiveFilingDate(office, route, candidateDates);
    if (!baseFile || !candFile) continue;

    const baseResolved = resolvePriorityForCliff(info, prioRoute, baseFile.day);
    const candResolved = resolvePriorityForCliff(info, prioRoute, candFile.day);

    // 2a. Dated effectiveFrom transitions (e.g. MX 2026-04-04)
    const matchedBucket = priorityRuleBucket(info, prioRoute);
    const datedRules = matchedBucket
      .filter((r): r is PriorityRestorationRule & { effectiveFrom: string } =>
        r.effectiveFrom !== undefined && isDate(r.effectiveFrom),
      )
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0));

    const hasPriority =
      baselineDates.priority !== undefined &&
      isDate(baselineDates.priority) &&
      candidateDates.priority !== undefined &&
      isDate(candidateDates.priority);
    let crossedRuleEffectiveDay: string | undefined;

    if (baseFile.day !== candFile.day) {
      for (const rule of datedRules) {
        const effDay = rule.effectiveFrom;
        const forward = baseFile.day < effDay && candFile.day >= effDay;
        const backward = baseFile.day >= effDay && candFile.day < effDay;
        if (!forward && !backward) continue;
        crossedRuleEffectiveDay = effDay;
        const dir: LegalCliffDirection = forward ? "crossedForward" : "crossedBackward";
        const becameNonRestorable = backward && candResolved.standard === "none";
        const sev: LegalCliffSeverity = !hasPriority ? "info" : becameNonRestorable ? "critical" : "warning";
        const citationText = priorityCitation(rule.note ?? candResolved.note);
        const baseStd = PRIORITY_STANDARD_DISPLAY[baseResolved.standard] ?? baseResolved.standard;
        const candStd = PRIORITY_STANDARD_DISPLAY[candResolved.standard] ?? candResolved.standard;
        const summary =
          `${office}: ${PROJECT_DATE_LABELS[candFile.key]} date crosses priority restoration rule change effective ${effDay} ` +
          `(${baseResolved.months}m/${baseStd} -> ${candResolved.months}m/${candStd}).`;
        out.push(
          makeCrossing(
            "priorityRestorationRuleChange",
            sev,
            dir,
            office,
            candFile.key,
            effDay,
            baseFile.day,
            candFile.day,
            summary,
            citationText,
            wipoURL,
          ),
        );
      }
    }

    const basePrio = baselineDates.priority;
    const candPrio = candidateDates.priority;
    if (!basePrio || !candPrio || !isDate(basePrio) || !isDate(candPrio)) continue;
    if (basePrio === candPrio && baseFile.day === candFile.day) continue;

    const baseCutoff12 = addMonths(basePrio, 12);
    const baseCutoff14 = addMonths(basePrio, 14);
    const candCutoff12 = addMonths(candPrio, 12);
    const candCutoff14 = addMonths(candPrio, 14);
    if (!baseCutoff12 || !baseCutoff14 || !candCutoff12 || !candCutoff14) continue;

    const fileMoved = baseFile.day !== candFile.day;
    const attributedKey: ProjectDateKey = fileMoved ? candFile.key : "priority";
    const fromDay = fileMoved ? baseFile.day : basePrio;
    const toDay = fileMoved ? candFile.day : candPrio;

    const basePast12 = baseFile.day > baseCutoff12;
    const candPast12 = candFile.day > candCutoff12;
    const basePast14 = baseFile.day > baseCutoff14;
    const candPast14 = candFile.day > candCutoff14;

    const baseRestorable = baseResolved.months >= 14 && baseResolved.standard !== "none";
    const candRestorable = candResolved.months >= 14 && candResolved.standard !== "none";

    const cutoff12Threshold =
      attributedKey === "priority" ? (addMonths(candFile.day, -12) ?? candCutoff12) : candCutoff12;
    const cutoff14Threshold =
      attributedKey === "priority" ? (addMonths(candFile.day, -14) ?? candCutoff14) : candCutoff14;

    // 2b. 12-month Paris / PCT priority cutoff
    if (basePast12 !== candPast12) {
      const dir: LegalCliffDirection = candPast12 ? "crossedForward" : "crossedBackward";
      const sev: LegalCliffSeverity = candPast12 ? (candRestorable ? "warning" : "critical") : "info";
      const summary = candPast12
        ? `${office}: Filing exceeds the 12-month priority deadline (${candCutoff12}).`
        : `${office}: Filing is back within the 12-month priority deadline (${candCutoff12}).`;
      out.push(
        makeCrossing(
          "priorityWindowTwelveMonth",
          sev,
          dir,
          office,
          attributedKey,
          cutoff12Threshold,
          fromDay,
          toDay,
          summary,
          "Paris Convention Art. 4C(1); PCT Art. 8",
          wipoURL,
        ),
      );
    }

    // 2c. Non-restorable jurisdiction or route-specific bar
    const baseNonRestorableBar = basePast12 && !baseRestorable;
    const candNonRestorableBar = candPast12 && !candRestorable;
    if (baseNonRestorableBar !== candNonRestorableBar) {
      const dir: LegalCliffDirection = candNonRestorableBar ? "entered" : "exited";
      const sev: LegalCliffSeverity = candNonRestorableBar ? "critical" : "info";
      const routeDesc = prioRoute === "pctNationalPhase" ? "PCT route" : "direct route";
      const threshold =
        basePast12 && candPast12 ? (crossedRuleEffectiveDay ?? cutoff12Threshold) : cutoff12Threshold;
      const note = candNonRestorableBar ? candResolved.note : baseResolved.note;
      const summary = candNonRestorableBar
        ? `${office}: Filing exceeds 12-month priority on a non-restorable ${routeDesc}; standard 14-month priority restoration is unavailable.`
        : `${office}: Non-restorable 12-month priority bar no longer applies on the ${routeDesc}.`;
      out.push(
        makeCrossing(
          "priorityNonRestorableRoute",
          sev,
          dir,
          office,
          attributedKey,
          threshold,
          fromDay,
          toDay,
          summary,
          priorityCitation(note),
          wipoURL,
        ),
      );
    }

    // 2d. 12-14 month restoration window
    const baseInRestoration = basePast12 && !basePast14 && baseRestorable;
    const candInRestoration = candPast12 && !candPast14 && candRestorable;
    if (baseInRestoration !== candInRestoration) {
      const dir: LegalCliffDirection = candInRestoration ? "entered" : "exited";
      let sev: LegalCliffSeverity;
      let threshold: string;
      let summary: string;
      if (candInRestoration) {
        sev = "warning";
        if (basePast12 && !baseRestorable && crossedRuleEffectiveDay) threshold = crossedRuleEffectiveDay;
        else if (basePast14) threshold = cutoff14Threshold;
        else threshold = cutoff12Threshold;
        const candStd = PRIORITY_STANDARD_DISPLAY[candResolved.standard] ?? candResolved.standard;
        summary = `${office}: Filing enters the 12–14 month priority restoration window (cutoff ${candCutoff14}, standard: ${candStd}).`;
      } else if (candPast14) {
        sev = "critical";
        threshold = cutoff14Threshold;
        summary = `${office}: Filing exits the 14-month priority restoration window (past cutoff ${candCutoff14}); restoration is no longer available.`;
      } else if (candPast12 && !candRestorable) {
        sev = "critical";
        threshold = crossedRuleEffectiveDay ?? cutoff12Threshold;
        summary = `${office}: Filing exits priority restoration eligibility under the applicable effective-date rule.`;
      } else {
        sev = "info";
        threshold = cutoff12Threshold;
        summary = `${office}: Filing returns within the 12-month priority period — priority restoration no longer needed.`;
      }
      const note = candInRestoration ? candResolved.note : baseResolved.note;
      out.push(
        makeCrossing(
          "priorityRestorationWindow",
          sev,
          dir,
          office,
          attributedKey,
          threshold,
          fromDay,
          toDay,
          summary,
          priorityCitation(note),
          wipoURL,
        ),
      );
    } else if (baseRestorable && candRestorable && basePast14 !== candPast14) {
      const dir: LegalCliffDirection = candPast14 ? "exited" : "entered";
      const sev: LegalCliffSeverity = candPast14 ? "critical" : "info";
      const summary = candPast14
        ? `${office}: Filing exceeds the 14-month priority restoration cutoff (${candCutoff14}).`
        : `${office}: Filing moves back inside the 14-month priority window (${candCutoff14}).`;
      out.push(
        makeCrossing(
          "priorityRestorationWindow",
          sev,
          dir,
          office,
          attributedKey,
          cutoff14Threshold,
          fromDay,
          toDay,
          summary,
          priorityCitation(candResolved.note),
          wipoURL,
        ),
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 3. UPC Launch & Romania UP Accession Cliffs

function detectUnitaryPatentCliffs(
  baselineDates: Partial<Record<ProjectDateKey, string>>,
  candidateDates: Partial<Record<ProjectDateKey, string>>,
  offices: string[],
  data: EngineData,
): LegalCliffCrossing[] {
  const hasEP = offices.includes("EP") || offices.includes("EP-UP");
  const baseGrant = baselineDates.grant;
  const candGrant = candidateDates.grant;
  if (!hasEP || !baseGrant || !candGrant || !isDate(baseGrant) || !isDate(candGrant) || baseGrant === candGrant) {
    return [];
  }
  const epOffice = offices.includes("EP") ? "EP" : "EP-UP";
  const upRef = officialReferenceEntry(data.officialReferences, "unitary_patent_participation");
  const sourceURL = upRef?.url;
  const out: LegalCliffCrossing[] = [];

  if (isDate(UNITARY_PATENT_FROM)) {
    const baseAllows = baseGrant >= UNITARY_PATENT_FROM;
    const candAllows = candGrant >= UNITARY_PATENT_FROM;
    if (baseAllows !== candAllows) {
      const dir: LegalCliffDirection = candAllows ? "entered" : "exited";
      const sev: LegalCliffSeverity = candAllows ? "info" : "critical";
      const summary = candAllows
        ? `${epOffice}: Grant date reaches or passes ${UNITARY_PATENT_FROM} — Unitary Patent request becomes eligible.`
        : `${epOffice}: Grant date precedes ${UNITARY_PATENT_FROM} — Unitary Patent is unavailable (classic national validation only).`;
      out.push(
        makeCrossing(
          "upcLaunchDate",
          sev,
          dir,
          epOffice,
          "grant",
          UNITARY_PATENT_FROM,
          baseGrant,
          candGrant,
          summary,
          "Regulation (EU) No 1257/2012 Art. 18(2), (6)",
          sourceURL,
        ),
      );
    }
  }

  if (isDate(UNITARY_EFFECT_IN_ROMANIA_FROM)) {
    const baseCoversRO = baseGrant >= UNITARY_EFFECT_IN_ROMANIA_FROM;
    const candCoversRO = candGrant >= UNITARY_EFFECT_IN_ROMANIA_FROM;
    if (baseCoversRO !== candCoversRO) {
      const dir: LegalCliffDirection = candCoversRO ? "entered" : "exited";
      const sev: LegalCliffSeverity = candCoversRO ? "info" : "warning";
      const summary = candCoversRO
        ? `${epOffice}: Grant date reaches or passes ${UNITARY_EFFECT_IN_ROMANIA_FROM} — Unitary Patent extends to Romania (RO, 18 participating states).`
        : `${epOffice}: Grant date precedes ${UNITARY_EFFECT_IN_ROMANIA_FROM} — Unitary Patent covers 17 states (excludes Romania RO; separate validation needed for RO).`;
      out.push(
        makeCrossing(
          "romaniaUPAccession",
          sev,
          dir,
          epOffice,
          "grant",
          UNITARY_EFFECT_IN_ROMANIA_FROM,
          baseGrant,
          candGrant,
          summary,
          `Regulation (EU) No 1257/2012; Romania UP participation from ${UNITARY_EFFECT_IN_ROMANIA_FROM}`,
          sourceURL,
        ),
      );
    }
  }

  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Fee Schedule Effective-Date Steps & Pre-Earliest Coverage

function detectFeeScheduleCliffs(
  baselineDates: Partial<Record<ProjectDateKey, string>>,
  candidateDates: Partial<Record<ProjectDateKey, string>>,
  offices: string[],
  filingRoute: FeeFilingRoute,
  officeRoutes: Record<string, FeeFilingRoute>,
  stepsByOffice: Record<string, FeeScheduleEffectiveStep[]>,
): LegalCliffCrossing[] {
  const out: LegalCliffCrossing[] = [];
  for (const office of offices) {
    const rawSteps = stepsByOffice[office];
    if (!rawSteps || rawSteps.length === 0) continue;
    const steps = [...rawSteps].sort((a, b) =>
      a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
    );
    const route = effectiveRoute(office, filingRoute, officeRoutes);
    const checkedPairs: { key: ProjectDateKey; base: string; cand: string }[] = [];

    const baseFile = effectiveFilingDate(office, route, baselineDates);
    const candFile = effectiveFilingDate(office, route, candidateDates);
    if (baseFile && candFile && baseFile.day !== candFile.day) {
      checkedPairs.push({ key: candFile.key, base: baseFile.day, cand: candFile.day });
    }
    if (
      baselineDates.grant &&
      candidateDates.grant &&
      isDate(baselineDates.grant) &&
      isDate(candidateDates.grant) &&
      baselineDates.grant !== candidateDates.grant
    ) {
      checkedPairs.push({ key: "grant", base: baselineDates.grant, cand: candidateDates.grant });
    }

    for (const pair of checkedPairs) {
      const earliestStep = steps[0];
      if (earliestStep && isDate(earliestStep.effectiveFrom)) {
        const baseBefore = pair.base < earliestStep.effectiveFrom;
        const candBefore = pair.cand < earliestStep.effectiveFrom;
        if (baseBefore !== candBefore) {
          const dir: LegalCliffDirection = candBefore ? "entered" : "exited";
          const sev: LegalCliffSeverity = candBefore ? "warning" : "info";
          const label = PROJECT_DATE_LABELS[pair.key];
          const summary = candBefore
            ? `${office}: ${label} date (${pair.cand}) precedes earliest recorded fee schedule (${earliestStep.effectiveFrom}); fees may be unpriced.`
            : `${office}: ${label} date (${pair.cand}) enters recorded fee schedule coverage (from ${earliestStep.effectiveFrom}).`;
          out.push(
            makeCrossing(
              "feeScheduleBeforeEarliest",
              sev,
              dir,
              office,
              pair.key,
              earliestStep.effectiveFrom,
              pair.base,
              pair.cand,
              summary,
              earliestStep.citation,
              earliestStep.sourceURL,
            ),
          );
        }
      }

      if (steps.length >= 2) {
        for (let idx = 1; idx < steps.length; idx++) {
          const step = steps[idx];
          const prevStep = steps[idx - 1];
          if (!isDate(step.effectiveFrom)) continue;
          const forward = pair.base < step.effectiveFrom && pair.cand >= step.effectiveFrom;
          const backward = pair.base >= step.effectiveFrom && pair.cand < step.effectiveFrom;
          if (!forward && !backward) continue;
          const dir: LegalCliffDirection = forward ? "crossedForward" : "crossedBackward";
          const label = PROJECT_DATE_LABELS[pair.key];
          const summary = forward
            ? `${office}: ${label} date crosses tariff schedule effective ${step.effectiveFrom} (superseding ${prevStep.effectiveFrom} schedule).`
            : `${office}: ${label} date moves before tariff schedule effective ${step.effectiveFrom} (reverting to ${prevStep.effectiveFrom} schedule).`;
          out.push(
            makeCrossing(
              "feeScheduleEffectiveStep",
              "warning",
              dir,
              office,
              pair.key,
              step.effectiveFrom,
              pair.base,
              pair.cand,
              summary,
              step.citation,
              step.sourceURL,
            ),
          );
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Public Detector Entry Point

export interface DetectLegalCliffsParams {
  baselineDates: Partial<Record<ProjectDateKey, string>>;
  candidateDates: Partial<Record<ProjectDateKey, string>>;
  offices: string[];
  filingRoute?: FeeFilingRoute;
  officeRoutes?: Record<string, FeeFilingRoute>;
  officeFilingDates?: Record<string, string>;
  officePriorityDates?: Record<string, string>;
  data: EngineData;
  stepsByOffice?: Record<string, FeeScheduleEffectiveStep[]>;
}

function datesForOfficeOverride(
  office: string,
  route: FeeFilingRoute,
  dates: Partial<Record<ProjectDateKey, string>>,
  officeFilingDates: Record<string, string>,
  officePriorityDates: Record<string, string>,
): Partial<Record<ProjectDateKey, string>> {
  const ownFiling = route === "direct" ? officeFilingDates[office] : undefined;
  const ownPriority = officePriorityDates[office];
  if (!ownFiling && !ownPriority) return dates;
  const next: Partial<Record<ProjectDateKey, string>> = { ...dates };
  if (ownFiling && isDate(ownFiling)) next.filing = ownFiling;
  if (ownPriority && isDate(ownPriority)) next.priority = ownPriority;
  return next;
}

export function detectLegalCliffs(params: DetectLegalCliffsParams): LegalCliffCrossing[] {
  const normalizedOffices = normalizeOffices(params.offices);
  if (normalizedOffices.length === 0) return [];
  const filingRoute = params.filingRoute ?? "direct";
  const normalizedRoutes: Record<string, FeeFilingRoute> = {};
  for (const [office, route] of Object.entries(params.officeRoutes ?? {})) {
    const code = office.trim().toUpperCase();
    if (code.length > 0) normalizedRoutes[code] = route;
  }
  const normOfficeFiling: Record<string, string> = {};
  for (const [office, day] of Object.entries(params.officeFilingDates ?? {})) {
    const code = office.trim().toUpperCase();
    if (code.length > 0 && isDate(day)) normOfficeFiling[code] = day;
  }
  const normOfficePriority: Record<string, string> = {};
  for (const [office, day] of Object.entries(params.officePriorityDates ?? {})) {
    const code = office.trim().toUpperCase();
    if (code.length > 0 && isDate(day)) normOfficePriority[code] = day;
  }

  const jurisdictionsByOffice = new Map(
    params.data.feeSources.sources.map((s) => [s.office.toUpperCase(), s]),
  );
  const graceByOffice = new Map(
    params.data.gracePeriods.rules.map((r) => [r.office.toUpperCase(), r]),
  );
  const stepsByOffice =
    params.stepsByOffice ?? buildFeeScheduleEffectiveSteps(params.data, normalizedOffices);

  const hasOfficeDateOverrides =
    Object.keys(normOfficeFiling).length > 0 || Object.keys(normOfficePriority).length > 0;

  let crossings: LegalCliffCrossing[] = [];
  if (!hasOfficeDateOverrides) {
    crossings = [
      ...detectNoveltyCliffs(
        params.baselineDates,
        params.candidateDates,
        normalizedOffices,
        filingRoute,
        normalizedRoutes,
        graceByOffice,
        params.data.gracePeriods.sourceURL,
      ),
      ...detectPriorityCliffs(
        params.baselineDates,
        params.candidateDates,
        normalizedOffices,
        filingRoute,
        normalizedRoutes,
        jurisdictionsByOffice,
      ),
      ...detectUnitaryPatentCliffs(
        params.baselineDates,
        params.candidateDates,
        normalizedOffices,
        params.data,
      ),
      ...detectFeeScheduleCliffs(
        params.baselineDates,
        params.candidateDates,
        normalizedOffices,
        filingRoute,
        normalizedRoutes,
        stepsByOffice,
      ),
    ];
  } else {
    for (const office of normalizedOffices) {
      const route = effectiveRoute(office, filingRoute, normalizedRoutes);
      const baseD = datesForOfficeOverride(office, route, params.baselineDates, normOfficeFiling, normOfficePriority);
      const candD = datesForOfficeOverride(office, route, params.candidateDates, normOfficeFiling, normOfficePriority);
      crossings.push(
        ...detectNoveltyCliffs(baseD, candD, [office], filingRoute, normalizedRoutes, graceByOffice, params.data.gracePeriods.sourceURL),
        ...detectPriorityCliffs(baseD, candD, [office], filingRoute, normalizedRoutes, jurisdictionsByOffice),
        ...detectFeeScheduleCliffs(baseD, candD, [office], filingRoute, normalizedRoutes, stepsByOffice),
      );
    }
    crossings.push(
      ...detectUnitaryPatentCliffs(
        params.baselineDates,
        params.candidateDates,
        normalizedOffices,
        params.data,
      ),
    );
  }

  const seen = new Set<string>();
  const deduped: LegalCliffCrossing[] = [];
  for (const item of crossings) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  deduped.sort((a, b) => {
    const ls = severityRank(a.severity);
    const rs = severityRank(b.severity);
    if (ls !== rs) return ls - rs;
    if (a.cliffDate !== b.cliffDate) return a.cliffDate < b.cliffDate ? -1 : 1;
    if (a.office !== b.office) return a.office < b.office ? -1 : 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return deduped;
}

export const LegalCliffDetector = {
  detect: detectLegalCliffs,
  effectiveSteps: buildFeeScheduleEffectiveSteps,
} as const;
