// Multi-jurisdiction project deadlines. Port of PTFees Impl/ProjectDeadlinesImpl.swift (the deadline-rules-table path,
// which PTService always takes), Impl/ProjectDeadlinesAdvisoriesImpl.swift, Impl/EPPostGrantForkImpl.swift (fork +
// renewal milestones), and Impl/PriorityRestorationImpl.swift.

import { addDays, addMonths, daysBetween, epochDays, isDate, maxStr, minStr, parseDate } from "./dates.ts";
import { evaluateDeadlineRules } from "./deadlineRules.ts";
import { defaultStageForCategory, resolveEntity, yearNumberForStage } from "./entity.ts";
import {
  defaultClassicComparisonStates,
  EPCountryStrategy,
  EPCMembership,
  ineligibleExtensionValidationNotes,
  isEligibleEPState,
  validationStatesOf,
} from "./epCountryRoutes.ts";
import { buildEPMembership, type EPMembershipData } from "./epMembership.ts";
import { FeeError } from "./errors.ts";
import { FeeVariable } from "./feeEngine.ts";
import { closedDirectPCTOffices, deadlineRouteNotes, normalizeISA } from "./feeRules.ts";
import { convertAmount } from "./fx.ts";
import { adjustAcrossOffices, adjustDeadline, holidayNotices, isoWeekdayOfEpoch } from "./holidays.ts";
import { feeScheduleLabel, gracePeriodLabel, manualLabel, OfficialFeeReferences, renewalLabel } from "./references.ts";
import { renewalBaseOnlyNote, RenewalEvent, renewalTimeline } from "./renewals.ts";
import {
  type DeadlineRuleContext,
  deadlinesRoutedInput,
  SettledFilings,
  settleFilings,
} from "./settledFilings.ts";
import type {
  DeadlineEventType,
  DeadlineHolidaysTable,
  DeadlineRule,
  DeadlineRulesTable,
  DeadlineTimingNotice,
  DeadlineTimingNoticeGroup,
  DisclosureKind,
  EPGrantPath,
  EPPostGrantForkSummary,
  FeeFilingRoute,
  FeePhase,
  FeePlanSurface,
  FeeSchedule,
  FeeSourceEntry,
  FeeSourceRegistry,
  FXRate,
  GracePeriodEvaluation,
  GracePeriodTable,
  LifecycleRule,
  LifecycleRuleKind,
  LifecycleRulesTable,
  OfficialReferencesTable,
  PriorityRestorationAlert,
  PriorityRestorationFilingRoute,
  PriorityRestorationRule,
  PriorityRestorationStandard,
  ProjectDeadlinesReport,
  ProjectMilestone,
  ProjectMilestoneCategory,
  RenewalSchedule,
  ResolvedPriorityRestoration,
  UnifiedEntityTier,
} from "./types.ts";

export { defaultClassicComparisonStates };

/** ProjectDeadlinesInput (deadline-rules and lifecycle tables required, as in every service call). */
export interface DeadlinesInput {
  offices: string[];
  entityTier: UnifiedEntityTier;
  entityOverrides: Record<string, string>;
  filingRoute: FeeFilingRoute;
  pctISA?: string;
  disclosureDate?: string;
  disclosureKind: DisclosureKind;
  priorityDate?: string;
  filingDate?: string;
  grantDate?: string;
  epGrantPath: EPGrantPath;
  asOf: string;
  targetCurrency?: string;
  fxRates: Record<string, FXRate>;
  feeSchedules: Record<string, FeeSchedule>;
  renewalSchedules: Record<string, RenewalSchedule>;
  graceTable: GracePeriodTable;
  feeSources: FeeSourceRegistry;
  lifecycleRules: LifecycleRulesTable;
  adjustForHolidays: boolean;
  holidayTable?: DeadlineHolidaysTable;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  officeExamRequestDates?: Record<string, string>;
  pctFilingDate?: string;
  publicationDate?: string;
  eventDates: Record<string, string>;
  deadlineRules: DeadlineRulesTable;
  officeRoutes: Record<string, FeeFilingRoute>;
  officialReferences?: OfficialReferencesTable;
  surface?: FeePlanSurface;
  claimCount?: number;
}

function get<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

export function feeSourceFor(office: string, registry: FeeSourceRegistry): FeeSourceEntry | undefined {
  const code = office.trim().toUpperCase();
  return registry.sources.find((s) => s.office === code);
}

/** The UP / non-UP state lists EPPostGrantFork uses for a fee-sources registry (backed by `official-references.json`). */
export function epStateLists(
  registry: FeeSourceRegistry,
  officialReferences?: OfficialReferencesTable,
): { upStates: string[]; nonUPStates: string[] } {
  const epc = new EPCMembership(registry, buildEPMembership(officialReferences));
  return { upStates: epc.unitary, nonUPStates: epc.nonUnitary };
}

/** Resolves route- and effective-date-scoped priority restoration rules (`FeeSourcesImpl.resolvePriorityRestoration`). */
export function resolvePriorityRestoration(
  entry: FeeSourceEntry | undefined,
  route: PriorityRestorationFilingRoute,
  filingDate: string,
): ResolvedPriorityRestoration {
  if (!entry) {
    return { months: 14, standard: "dueCare", note: "", matchedRoute: "any" };
  }
  const rules = entry.priorityRestorationRules ?? [];
  if (rules.length === 0) {
    return {
      months: entry.priorityRestorationMonths,
      standard: entry.priorityRestorationStandard,
      note: entry.priorityRestorationNote,
      matchedRoute: "any",
    };
  }
  const target = route === "pctNationalPhase" ? "pctNationalPhase" : "direct";
  const exactBucket = rules.filter((r) => (r.route ?? "any") === target);
  const bucket = exactBucket.length === 0 ? rules.filter((r) => (r.route ?? "any") === "any") : exactBucket;
  if (bucket.length === 0) {
    return {
      months: entry.priorityRestorationMonths,
      standard: entry.priorityRestorationStandard,
      note: entry.priorityRestorationNote,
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
  const next = dated.find((r) => r.effectiveFrom > filingDate)?.effectiveFrom;
  return {
    months: chosen.months,
    standard: chosen.standard,
    note: chosen.note ?? entry.priorityRestorationNote,
    matchedRoute: chosen.route ?? "any",
    effectiveFrom: chosen.effectiveFrom,
    nextEffectiveFrom: next,
  };
}

function categoryOrder(c: ProjectMilestoneCategory): number {
  const order: Record<ProjectMilestoneCategory, number> = {
    gracePeriod: 0,
    priority: 1,
    pctNationalPhase: 2,
    prosecution: 3,
    divisionalCutoff: 4,
    unitaryPatent: 5,
    grantValidation: 6,
    postGrantChallenge: 7,
    postGrantRemedy: 8,
    renewal: 9,
    termExpiry: 10,
  };
  return order[c];
}

function milestoneCategoryFor(kind: LifecycleRuleKind): ProjectMilestoneCategory {
  switch (kind) {
    case "opposition":
    case "reexamination":
      return "postGrantChallenge";
    case "reissue":
    case "disclaimer":
    case "reinstatement":
      return "postGrantRemedy";
    case "divisionalCutoff":
      return "divisionalCutoff";
  }
}

function validateDates(input: DeadlinesInput): void {
  if (!isDate(input.asOf)) throw new FeeError("badDate", input.asOf);
  for (const d of [
    input.disclosureDate,
    input.priorityDate,
    input.filingDate,
    input.pctFilingDate,
    input.publicationDate,
    input.grantDate,
  ]) {
    if (d !== undefined && !isDate(d)) throw new FeeError("badDate", d);
  }
  for (const m of [
    input.officeFilingDates,
    input.officePriorityDates,
    input.officeExamRequestDates ?? {},
    input.eventDates,
  ]) {
    for (const d of Object.values(m)) if (!isDate(d)) throw new FeeError("badDate", d);
  }
  if (input.filingDate !== undefined && input.grantDate !== undefined && input.grantDate < input.filingDate) {
    throw new FeeError("inconsistentDates", `grantDate ${input.grantDate} is before filingDate ${input.filingDate}`);
  }
}

interface MilestoneArgs {
  id: string;
  office: string;
  category: ProjectMilestoneCategory;
  title: string;
  date: string;
  detail: string;
  citation: string;
  phase: FeePhase;
  yearNumber?: number;
  feeMinor?: number;
  currency?: string;
  minorUnitsPerMajor?: number;
  forkGroup?: string;
  isHypothetical: boolean;
  sourceURL?: string;
  sourceLabel?: string;
  movesForClosures?: boolean;
}

type MilestoneBuilder = (a: MilestoneArgs) => ProjectMilestone;

function milestoneBuilder(input: DeadlinesInput, offices: string[]): MilestoneBuilder {
  return (a) => {
    const isPlannedCutoff =
      a.id === "grace.planned.worldwide" ||
      (a.category === "gracePeriod" && input.disclosureKind === "planned" && a.date === input.disclosureDate);
    const rollBackward = a.category === "divisionalCutoff" || isPlannedCutoff;
    const movesForClosures = a.movesForClosures ?? true;
    let effectiveDate = a.date;
    const m: ProjectMilestone = {
      id: a.id,
      office: a.office,
      category: a.category,
      title: a.title,
      date: a.date,
      detail: a.detail,
      citation: a.citation,
      phase: a.phase,
      yearNumber: a.yearNumber,
      feeMinor: a.feeMinor,
      currency: a.currency,
      minorUnitsPerMajor: a.minorUnitsPerMajor,
      forkGroup: a.forkGroup,
      isHypothetical: a.isHypothetical,
      isPastDue: false,
      daysFromAsOf: 0,
      sourceURL: a.sourceURL,
      sourceLabel: a.sourceLabel,
      stage: defaultStageForCategory(a.category),
    };
    if (input.adjustForHolidays && movesForClosures && input.holidayTable) {
      const adj =
        a.office === "ALL"
          ? adjustAcrossOffices(a.date, offices, rollBackward, input.holidayTable)
          : adjustDeadline(a.date, a.office, a.category === "renewal", rollBackward, input.holidayTable);
      effectiveDate = adj.adjustedDate;
      if (adj.wasAdjusted) m.nominalDate = adj.nominalDate;
      if (adj.reason !== undefined) {
        m.holidayAdjustmentNote = adj.reason;
        m.holidaySourceURL = adj.sourceURL;
        m.holidaySourceLabel = adj.sourceLabel;
      }
      if (adj.calendarHorizon !== undefined) m.calendarHorizon = adj.calendarHorizon;
    }
    m.date = effectiveDate;
    m.isPastDue = effectiveDate < input.asOf;
    m.daysFromAsOf = daysBetween(input.asOf, effectiveDate) ?? 0;
    if (a.feeMinor !== undefined && a.currency !== undefined && input.targetCurrency !== undefined) {
      const converted = convertAmount(a.feeMinor, a.currency, input.targetCurrency, input.fxRates);
      if (converted !== undefined) {
        m.convertedMinor = converted;
        m.convertedCurrency = input.targetCurrency;
      }
    }
    return m;
  };
}

function computeRenewalMilestones(
  office: string,
  schedule: RenewalSchedule,
  filings: SettledFilings,
  input: DeadlinesInput,
  forceStartsAfterGrant: boolean,
  forkGroup: string | undefined,
  entryDeadline: string | undefined,
  make: MilestoneBuilder,
): ProjectMilestone[] {
  const s: RenewalSchedule = { ...schedule };
  if (forceStartsAfterGrant && !s.endsAtGrant) s.startsAfterGrant = true;
  const patentOffice = forceStartsAfterGrant ? "EP" : office;
  const officeFiling = filings.filing(patentOffice).filingDate;
  const grant = filings.grantDateFor(patentOffice);
  if (s.startsAfterGrant === true && grant === undefined) return [];
  if (s.basis === "filing" ? officeFiling === undefined : grant === undefined) return [];
  const entity = resolveEntity(input.entityTier, s.entities, get(input.entityOverrides, office));
  const timeline = renewalTimeline(s, {
    entity,
    filingDate: officeFiling,
    grantDate: grant,
    projectionDate: input.asOf,
    paid: [],
    eventDates: entryDeadline !== undefined ? { [RenewalEvent.pctEntry]: entryDeadline } : undefined,
    grantedByEPO: forceStartsAfterGrant,
    variables: input.claimCount !== undefined ? { [FeeVariable.claimCount]: input.claimCount } : undefined,
  });
  const stageByID = new Map(s.stages.map((st) => [st.id, st]));
  const label = renewalLabel(office, s.sourceURL);
  return timeline.lines.map((line) => {
    const st = stageByID.get(line.stageID);
    let phase: FeePhase;
    if (s.endsAtGrant) phase = "preGrant";
    else if (s.basis === "grant" || s.startsAfterGrant === true) phase = "postGrant";
    else if (grant !== undefined && line.dueDate < grant) phase = "preGrant";
    else phase = "postGrant";
    const baseOnly = renewalBaseOnlyNote(timeline, line.stageID);
    const detail = `${line.label} (${entity}); grace ends ${line.graceEnds}.${baseOnly !== undefined ? ` ${baseOnly}` : ""}`;
    return make({
      id: `${forkGroup !== undefined ? `${forkGroup}.` : ""}${line.stageID}`,
      office,
      category: "renewal",
      title: `${office} ${line.label}`,
      date: line.dueDate,
      detail,
      citation: line.citation,
      phase,
      yearNumber: st ? yearNumberForStage(st) : undefined,
      feeMinor: line.amount,
      currency: s.currency,
      minorUnitsPerMajor: s.minorUnitsPerMajor,
      forkGroup,
      isHypothetical: line.atLatestKnownRate,
      sourceURL: s.sourceURL,
      sourceLabel: label,
      movesForClosures: line.dueAtGrant !== true,
    });
  });
}

function computeEPPostGrantFork(
  grantDate: string,
  strategy: EPCountryStrategy,
  filings: SettledFilings,
  epMembership: EPMembershipData,
  input: DeadlinesInput,
  make: MilestoneBuilder,
): { summary: EPPostGrantForkSummary; milestones: ProjectMilestone[]; handled: Set<string> } {
  const upDeadline = addMonths(grantDate, 1);
  const classicDeadline = addMonths(grantDate, 3);
  if (upDeadline === undefined || classicDeadline === undefined) throw new FeeError("badDate", grantDate);
  const upStates = strategy.membership.unitary;
  const nonUPStates = strategy.membership.nonUnitary;
  const defaultClassic = strategy.defaultClassicStates;

  const epFilingDate = filings.filing("EP").filingDate;
  const path = filings.epPath.path;
  let rawSelectedClassic: string[];
  let rawAdditionalClassic: string[];
  if ("unitaryPatent" in path) {
    rawSelectedClassic = defaultClassic;
    rawAdditionalClassic = validationStatesOf(path);
  } else if ("classicValidation" in path) {
    const clean = validationStatesOf(path);
    rawSelectedClassic = clean.length === 0 ? defaultClassic : clean;
    rawAdditionalClassic = [];
  } else {
    rawSelectedClassic = defaultClassic;
    rawAdditionalClassic = [];
  }
  const ineligibleNotes = ineligibleExtensionValidationNotes(
    [...rawSelectedClassic, ...rawAdditionalClassic],
    epFilingDate,
    epMembership,
  );
  const selectedClassic = rawSelectedClassic.filter((s) => isEligibleEPState(s, epFilingDate, epMembership));
  const additionalClassic = rawAdditionalClassic.filter((s) => isEligibleEPState(s, epFilingDate, epMembership));

  const allowsUP = filings.epPath.allowsUnitaryPatent;
  let up10: number | undefined = allowsUP ? 0 : undefined;
  let up20: number | undefined = allowsUP ? 0 : undefined;
  let upLines: ProjectMilestone[] = [];
  const upSched = get(input.renewalSchedules, "EP-UP");
  if (allowsUP && upSched) {
    upLines = computeRenewalMilestones("EP-UP", upSched, filings, input, true, "ep-up", undefined, make);
    for (const m of upLines) {
      if (m.feeMinor === undefined || m.yearNumber === undefined) continue;
      if (m.yearNumber <= 10 && up10 !== undefined) up10 += m.feeMinor;
      if (m.yearNumber <= 20 && up20 !== undefined) up20 += m.feeMinor;
    }
  }

  const missingClassic = strategy.membership.withoutFees(selectedClassic);
  const start: number | undefined = missingClassic.length === selectedClassic.length ? undefined : 0;
  let classic10EUR: number | undefined = start;
  let classic20EUR: number | undefined = start;
  let classic10Conv: number | undefined = input.targetCurrency !== undefined ? start : undefined;
  let classic20Conv: number | undefined = input.targetCurrency !== undefined ? start : undefined;
  const stateTotals20: Record<string, number> = {};
  const stateCurrencies: Record<string, string> = {};
  const classicLinesByState = new Map<string, ProjectMilestone[]>();
  for (const state of selectedClassic) {
    const sched = get(input.renewalSchedules, state);
    if (!sched) continue;
    stateCurrencies[state] = sched.currency;
    const lines = computeRenewalMilestones(state, sched, filings, input, true, "ep-classic", undefined, make);
    classicLinesByState.set(state, lines);
    let s10 = 0;
    let s20 = 0;
    for (const m of lines) {
      if (m.feeMinor === undefined || m.yearNumber === undefined) continue;
      if (m.yearNumber <= 10) s10 += m.feeMinor;
      if (m.yearNumber <= 20) s20 += m.feeMinor;
    }
    stateTotals20[state] = s20;
    const eur10 = convertAmount(s10, sched.currency, "EUR", input.fxRates);
    const eur20 = convertAmount(s20, sched.currency, "EUR", input.fxRates);
    if (eur10 !== undefined && eur20 !== undefined && classic10EUR !== undefined && classic20EUR !== undefined) {
      classic10EUR += eur10;
      classic20EUR += eur20;
    } else {
      classic10EUR = undefined;
      classic20EUR = undefined;
    }
    if (input.targetCurrency !== undefined) {
      const c10 = convertAmount(s10, sched.currency, input.targetCurrency, input.fxRates);
      const c20 = convertAmount(s20, sched.currency, input.targetCurrency, input.fxRates);
      if (c10 !== undefined && c20 !== undefined && classic10Conv !== undefined && classic20Conv !== undefined) {
        classic10Conv += c10;
        classic20Conv += c20;
      } else {
        classic10Conv = undefined;
        classic20Conv = undefined;
      }
    }
  }

  const milestones: ProjectMilestone[] = [];
  const handled = new Set<string>(["EP-UP"]);
  const upGuideURL =
    get(input.renewalSchedules, "EP-UP")?.sourceURL ??
    get(input.feeSchedules, "EP-UP")?.sourceURL ??
    feeSourceFor("EP-UP", input.feeSources)?.officialFeeURL ??
    OfficialFeeReferences.epoUnitaryPatentURL;
  const classicGuideURL =
    input.lifecycleRules.rules.find((r) => r.office === "EP")?.sourceURL ?? OfficialFeeReferences.epoGuidelinesURL;

  // The service path never emits decision deadlines here (emitDecisionDeadlines: false): the deadline rules do.
  if ("unitaryPatent" in path) {
    milestones.push(...upLines);
    for (const state of additionalClassic) {
      const sched = get(input.renewalSchedules, state);
      if (sched) {
        milestones.push(...computeRenewalMilestones(state, sched, filings, input, true, "ep-up", undefined, make));
        handled.add(state);
      }
    }
  } else if ("classicValidation" in path) {
    if (filings.epPath.includesUnitaryPatent) {
      milestones.push(...upLines);
    }
    for (const state of selectedClassic) {
      const lines = classicLinesByState.get(state);
      if (lines) {
        milestones.push(...lines);
        handled.add(state);
      }
    }
  } else {
    if (allowsUP) milestones.push(...upLines);
    for (const state of selectedClassic) {
      const lines = classicLinesByState.get(state);
      if (lines) milestones.push(...lines);
    }
  }

  const notes: string[] = [];
  if (allowsUP) {
    notes.push(
      `Unitary Patent covers all participating EU Member States where the UPCA is in force at registration with a single renewal fee (True Top 4 level); non-UP EPC states (${nonUPStates.join(", ")}) always require separate national validation.`,
    );
  }
  notes.push(
    "Classic validation under Art. 65 EPC is generally due within at least 3 months of mention of grant (some EPC states allow a longer period or require no separate validation step); the London Agreement reduces or eliminates specification translation requirements in participating states.",
  );
  notes.push(...strategy.comparisonNotes);
  notes.push(...ineligibleNotes);
  for (const state of [...selectedClassic, ...additionalClassic]) {
    const note = feeSourceFor(state, input.feeSources)?.londonAgreementNote;
    if (note !== undefined) notes.push(`${state}: ${note}`);
  }

  const target = input.targetCurrency;
  const converted = (eurMinor: number | undefined): number | undefined =>
    eurMinor === undefined || target === undefined ? undefined : convertAmount(eurMinor, "EUR", target, input.fxRates);

  let effectiveUP = upDeadline;
  let effectiveClassic = classicDeadline;
  if (input.adjustForHolidays && input.holidayTable) {
    effectiveUP = adjustDeadline(upDeadline, "EP-UP", false, false, input.holidayTable).adjustedDate;
    effectiveClassic = adjustDeadline(classicDeadline, "EP", false, false, input.holidayTable).adjustedDate;
  }
  const summary: EPPostGrantForkSummary = {
    grantDate,
    unitaryRequestDeadline: allowsUP ? effectiveUP : undefined,
    classicValidationDeadline: effectiveClassic,
    participatingUPStates: upStates,
    nonUPEPCStates: nonUPStates,
    selectedClassicStates: selectedClassic,
    additionalClassicStates: additionalClassic,
    upCumulative10YearEUR: up10,
    upCumulative20YearEUR: up20,
    upCumulative10YearConverted: converted(up10),
    upCumulative20YearConverted: converted(up20),
    classicCumulative10YearEUR: classic10EUR,
    classicCumulative20YearEUR: classic20EUR,
    classicCumulative10YearConverted: classic10Conv,
    classicCumulative20YearConverted: classic20Conv,
    classicStateTotals20Year: stateTotals20,
    classicStateCurrencies: stateCurrencies,
    targetCurrency: target,
    notes,
    unitaryGuideURL: upGuideURL,
    unitaryGuideLabel: OfficialFeeReferences.epoUnitaryPatentLabel,
    classicGuideURL,
    classicGuideLabel: OfficialFeeReferences.epoGuidelinesLabel,
  };
  return { summary, milestones, handled };
}

function graceLookupKey(office: string): string {
  return office === "EP-UP" ? "EP" : office.startsWith("WO.") ? "WO" : office;
}

function evaluateGracePeriods(
  disclosure: string,
  offices: string[],
  filings: SettledFilings,
  input: DeadlinesInput,
  make: MilestoneBuilder,
): { alerts: GracePeriodEvaluation[]; milestones: ProjectMilestone[] } {
  const alerts: GracePeriodEvaluation[] = [];
  const milestones: ProjectMilestone[] = [];
  const isPlanned = input.disclosureKind === "planned";
  const graceTableURL =
    input.graceTable.sourceURL.length > 0 ? input.graceTable.sourceURL : OfficialFeeReferences.wipoGracePeriodURL;
  const seen = new Set<string>();
  for (const office of offices) {
    const key = graceLookupKey(office);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = key.trim().toUpperCase();
    const rule = input.graceTable.rules.find((r) => r.office === code);
    if (!rule) continue;
    const deadline = rule.months > 0 ? addMonths(disclosure, rule.months) : undefined;
    let anchorNote: string;
    switch (rule.anchor) {
      case "filing":
        anchorNote = `counted from actual filing date in ${rule.office} (not priority)`;
        break;
      case "effectiveFiling":
        anchorNote = "counted from effective filing date (including valid priority)";
        break;
      case "priority":
        anchorNote = "counted from priority date (or filing date if no priority)";
        break;
    }
    const filing = filings.filing(office);
    const qualifying = rule.anchor === "filing" ? filing.filingDate : filing.date("effectiveFiling");
    let expired: boolean;
    if (isPlanned) expired = false;
    else if (deadline !== undefined) expired = qualifying !== undefined ? qualifying > deadline : deadline < input.asOf;
    else expired = true;

    let expiredSuffix = "";
    if (expired && !isPlanned && rule.category !== "narrowExceptions") {
      expiredSuffix = deadline !== undefined ? ` EXPIRED: grace deadline (${deadline}) has passed.` : " EXPIRED.";
    }

    let warning: string;
    switch (rule.category) {
      case "narrowExceptions":
        if (rule.months === 0) {
          warning =
            rule.office === "WO"
              ? `${rule.office}: No standalone international grace period; national-phase novelty rules apply (${rule.citation}).`
              : `${rule.office}: No grace period: any earlier disclosure destroys novelty (${rule.citation}).`;
        } else {
          warning = `${rule.office}: Narrow exceptions only (${rule.months}m, ${anchorNote}): general self-disclosure is NOT protected (${rule.citation}).`;
        }
        break;
      case "conditionalDeclaration": {
        const decl = rule.declarationRequired ? " Mandatory declaration/proof required." : "";
        warning = `${rule.office}: Conditional ${rule.months}-month grace period (${anchorNote}).${decl} (${rule.citation}).${expiredSuffix}`;
        break;
      }
      case "broad":
        warning = `${rule.office}: Broad ${rule.months}-month self-disclosure grace period (${anchorNote}) (${rule.citation}).${expiredSuffix}`;
        break;
    }
    alerts.push({
      office: rule.office,
      disclosureDate: disclosure,
      deadlineDate: deadline,
      severity: rule.category,
      isPlannedDisclosure: isPlanned,
      isExpired: expired,
      warning,
      rule,
    });

    // Only emit an actionable grace filing deadline milestone for offices with a broad or conditional
    // self-disclosure grace period. Strict-novelty / narrow-exception offices (e.g. EP, CN, GB, DE, FR, WO)
    // remain in `graceAlerts` without creating a misleading self-disclosure deadline chip (H12/N4).
    if (rule.category === "narrowExceptions" || deadline === undefined) continue;
    const titlePrefix = isPlanned ? "Fallback grace filing deadline" : "Grace period filing deadline";
    const qualifier = rule.category === "conditionalDeclaration" ? ", declaration required" : "";
    const title = `${rule.office} ${titlePrefix} (${rule.months}m${qualifier})`;
    const ruleURL = rule.sourceURL.length > 0 ? rule.sourceURL : graceTableURL;
    const graceMS = make({
      id: `grace.${rule.office.toLowerCase()}`,
      office: rule.office,
      category: "gracePeriod",
      title,
      date: deadline,
      detail: warning,
      citation: rule.citation,
      phase: "preGrant",
      isHypothetical: isPlanned,
      sourceURL: ruleURL,
      sourceLabel: gracePeriodLabel(rule.office, ruleURL),
      movesForClosures: true,
    });
    graceMS.windowStartDate = minStr(disclosure, graceMS.date);
    graceMS.windowEndDate = maxStr(disclosure, graceMS.date);
    milestones.push(graceMS);
  }
  return { alerts, milestones };
}

function statutoryTermCitation(office: string): string {
  switch (office) {
    case "US":
      return "35 U.S.C. § 154(a)(2); TRIPS Art. 33";
    case "CA":
      return "Canada Patent Act s. 44(2); TRIPS Art. 33";
    case "EP":
    case "EP-UP":
      return "Art. 63(1) EPC; TRIPS Art. 33";
    case "GB":
      return "UK Patents Act 1977 s. 25(1); TRIPS Art. 33";
    case "DE":
      return "§ 16 PatG; TRIPS Art. 33";
    case "JP":
      return "JP Patent Act Art. 67(1); TRIPS Art. 33";
    case "CN":
      return "PRC Patent Law Art. 42; TRIPS Art. 33";
    case "KR":
      return "KR Patent Act Art. 88(1); TRIPS Art. 33";
    default:
      return "TRIPS Art. 33";
  }
}

function computeStatutoryTermExpiryMilestones(
  offices: string[],
  filings: SettledFilings,
  closedOnPCT: ReadonlySet<string>,
  dropsUnitaryPatent: boolean,
  feeSources: FeeSourceRegistry,
  make: MilestoneBuilder,
): ProjectMilestone[] {
  const out: ProjectMilestone[] = [];
  for (const office of offices) {
    if (office.startsWith("WO.") || closedOnPCT.has(office)) continue;
    if (office === "EP-UP" && dropsUnitaryPatent) continue;
    const filing = filings.filing(office);
    if (filing.route === "pctNationalPhase" && closedDirectPCTOffices.includes(office)) continue;
    const fDate = filing.filingDate;
    if (fDate === undefined) continue;
    const expiryDate = addMonths(fDate, 240);
    if (expiryDate === undefined) continue;
    const anchorDesc = filing.route === "pctNationalPhase" ? "PCT international filing date" : "filing date";
    const detail = `Estimated 20-year statutory patent term expiry from ${anchorDesc} (${fDate}). Actual expiry may differ due to patent term adjustment/extension (PTA/PTE/SPC), terminal disclaimers, or non-payment of maintenance fees.`;
    const entry = feeSourceFor(office, feeSources);
    const srcURL =
      entry?.officialFeeURL !== undefined && entry.officialFeeURL.startsWith("https://")
        ? entry.officialFeeURL
        : OfficialFeeReferences.wipoNationalLawsURL;
    const srcLabel = entry !== undefined ? feeScheduleLabel(office) : manualLabel(office);
    out.push(
      make({
        id: `${office.toLowerCase()}.term.expiry20y`,
        office,
        category: "termExpiry",
        title: `${office} Statutory 20-year term expiry (estimated)`,
        date: expiryDate,
        detail,
        citation: statutoryTermCitation(office),
        phase: "postGrant",
        isHypothetical: true,
        sourceURL: srcURL,
        sourceLabel: srcLabel,
        movesForClosures: false,
      }),
    );
  }
  return out;
}

export function officesWithExamRequestDeadline(table: DeadlineRulesTable): string[] {
  const out = new Set<string>();
  for (const rule of table.rules) {
    if (!rule.enabled || rule.timingNoticeGroup !== "exam_request") continue;
    for (const o of rule.offices) {
      if (o !== "ALL") out.add(o.toUpperCase());
    }
  }
  return [...out].sort();
}

function applyActualExamRequestOverrides(
  milestones: ProjectMilestone[],
  input: DeadlinesInput,
): Map<string, string> {
  const raw = input.officeExamRequestDates;
  const statutoryCutoffByOffice = new Map<string, string>();
  if (!raw || Object.keys(raw).length === 0) return statutoryCutoffByOffice;

  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) normalized.set(k.toUpperCase(), v);

  const rulesByID = new Map<string, DeadlineRule>();
  for (const rule of input.deadlineRules.rules) rulesByID.set(rule.id, rule);

  for (const ms of milestones) {
    const office = ms.office.toUpperCase();
    const actualDate = normalized.get(office);
    if (actualDate === undefined) continue;
    const rule = matchingDeadlineRule(ms, rulesByID);
    const isExamCutoff =
      rule !== undefined
        ? rule.timingNoticeGroup === "exam_request"
        : ms.id.toLowerCase().includes("examrequest");
    if (!isExamCutoff) continue;

    const cutoff = ms.date;
    if (!statutoryCutoffByOffice.has(office)) statutoryCutoffByOffice.set(office, cutoff);
    ms.date = actualDate;
    ms.title = `${ms.office} Examination requested (actual)`;
    ms.detail = `Actual examination request date recorded (${actualDate}; statutory cutoff was ${cutoff}).`;
    ms.isPastDue = actualDate < input.asOf;
    ms.daysFromAsOf = daysBetween(input.asOf, actualDate) ?? 0;
    delete ms.nominalDate;
    delete ms.holidayAdjustmentNote;
    delete ms.holidaySourceURL;
    delete ms.holidaySourceLabel;
    delete ms.calendarHorizon;
  }
  return statutoryCutoffByOffice;
}

function detectDateAnomaliesForDeadlines(
  filings: SettledFilings,
  input?: DeadlinesInput,
  examCutoffsByOffice?: Map<string, string>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (msg: string): void => {
    if (!seen.has(msg)) {
      seen.add(msg);
      out.push(msg);
    }
  };

  const family = filings.datesFor("ALL");
  const planPriority = family.date("priority");
  const planGrant = filings.grantDate;
  let planDirectFiling: string | undefined;
  for (const office of filings.offices) {
    const f = filings.filing(office);
    if (f.route === "direct" && !f.hasOwnFilingDate && f.filingDate !== undefined) {
      planDirectFiling = f.filingDate;
      break;
    }
  }
  const planPCTFiling = family.date("pctFiling");

  if (planPriority !== undefined) {
    if (planDirectFiling !== undefined && planDirectFiling < planPriority) {
      add(`Filing date (${planDirectFiling}) precedes priority date (${planPriority}).`);
    }
    if (planPCTFiling !== undefined && planPCTFiling < planPriority) {
      add(`PCT filing date (${planPCTFiling}) precedes priority date (${planPriority}).`);
    }
    if (planGrant !== undefined && planGrant < planPriority) {
      add(`Grant date (${planGrant}) precedes priority date (${planPriority}).`);
    }
  }
  if (planGrant !== undefined) {
    if (planDirectFiling !== undefined && planGrant < planDirectFiling) {
      add(`Grant date (${planGrant}) precedes filing date (${planDirectFiling}).`);
    }
    if (planPCTFiling !== undefined && planGrant < planPCTFiling) {
      add(`Grant date (${planGrant}) precedes PCT filing date (${planPCTFiling}).`);
    }
  }

  for (const office of filings.offices) {
    const f = filings.filing(office);
    if (f.filingDate !== undefined && f.priorityDate !== undefined && f.filingDate < f.priorityDate) {
      const isCoveredByGlobal =
        f.priorityDate === planPriority &&
        ((f.route === "direct" && !f.hasOwnFilingDate) || f.route === "pctNationalPhase");
      if (!isCoveredByGlobal) {
        add(`${office}: Filing date (${f.filingDate}) precedes priority date (${f.priorityDate}).`);
      }
    }
    if (planGrant !== undefined && f.filingDate !== undefined && planGrant < f.filingDate) {
      const isCoveredByGlobal =
        (f.route === "direct" && !f.hasOwnFilingDate && f.filingDate === planDirectFiling) ||
        (f.route === "pctNationalPhase" && f.filingDate === planPCTFiling);
      if (!isCoveredByGlobal) {
        add(`${office}: Grant date (${planGrant}) precedes filing date (${f.filingDate}).`);
      }
    }
    if (planGrant !== undefined && f.priorityDate !== undefined && planGrant < f.priorityDate && f.priorityDate !== planPriority) {
      add(`${office}: Grant date (${planGrant}) precedes priority date (${f.priorityDate}).`);
    }
  }

  const rawActual = input?.officeExamRequestDates;
  if (rawActual && Object.keys(rawActual).length > 0) {
    const normalized = new Map<string, string>();
    for (const [k, v] of Object.entries(rawActual)) normalized.set(k.toUpperCase(), v);
    for (const office of filings.offices) {
      const code = office.toUpperCase();
      const actual = normalized.get(code);
      if (actual === undefined) continue;
      const grant = filings.grantDateFor(office);
      if (grant !== undefined && actual > grant) {
        add(`${office}: Actual examination request date (${actual}) is after grant date (${grant}).`);
      }
      const cutoff = examCutoffsByOffice?.get(code);
      if (cutoff !== undefined && actual > cutoff) {
        add(`${office}: Actual examination request date (${actual}) is past the statutory cutoff (${cutoff}).`);
      }
    }
  }

  const rawEvents = input?.eventDates;
  if (rawEvents && Object.keys(rawEvents).length > 0) {
    const metaByKey = new Map<string, DeadlineEventType>();
    for (const et of input?.deadlineRules.eventTypes ?? []) metaByKey.set(et.key, et);
    const activeSet = new Set(filings.offices);
    for (const key of Object.keys(rawEvents).sort()) {
      const eventDate = rawEvents[key];
      if (!eventDate) continue;
      const meta = metaByKey.get(key);
      const prefix = (key.split(".")[0] ?? "").toUpperCase();
      const officeCode = (meta?.office ?? prefix).toUpperCase();
      const label = meta?.shortLabel ?? key;
      if (officeCode === "PCT" || officeCode === "ALL") {
        if (planPCTFiling !== undefined && eventDate < planPCTFiling) {
          add(`PCT: Event ${label} (${eventDate}) precedes PCT filing date (${planPCTFiling}).`);
        }
        if (planGrant !== undefined && eventDate > planGrant) {
          add(`PCT: Event ${label} (${eventDate}) is after grant date (${planGrant}).`);
        }
      } else if (activeSet.has(officeCode)) {
        const f = filings.filing(officeCode);
        if (f.filingDate !== undefined && eventDate < f.filingDate) {
          add(`${officeCode}: Event ${label} (${eventDate}) precedes filing date (${f.filingDate}).`);
        }
        const g = filings.grantDateFor(officeCode);
        if (g !== undefined && eventDate > g) {
          add(`${officeCode}: Event ${label} (${eventDate}) is after grant date (${g}).`);
        }
      }
    }
  }

  return out;
}

function priorityDocumentExclusionNotes(offices: string[], filings: SettledFilings): string[] {
  const invitationOnly = new Set(["AU", "NZ", "SG", "PK"]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const office of offices) {
    if (seen.has(office)) continue;
    seen.add(office);
    const f = filings.filing(office);
    if (f.route !== "direct" || f.priorityDate === undefined || f.filingDate === undefined || !(f.priorityDate < f.filingDate)) {
      continue;
    }
    if (invitationOnly.has(office)) {
      out.push(
        `${office}: Certified priority documents are only required upon examiner direction/request; no fixed calendar submission cutoff is projected.`,
      );
    } else if (office === "CL") {
      out.push(
        "CL: Certified priority document cutoff is 90 Chilean working days from filing (omitted from calendar-month projection; confirm exact working-day cutoff with local counsel).",
      );
    }
  }
  return out;
}

const TIMING_NOTICE_GROUP_ORDER: Record<DeadlineTimingNoticeGroup, number> = {
  exam_request: 0,
  priority_document: 1,
  priority_claim: 2,
  formalities: 3,
};

function matchingDeadlineRule(
  ms: ProjectMilestone,
  rulesByID: Map<string, DeadlineRule>,
): DeadlineRule | undefined {
  const exact = rulesByID.get(ms.id);
  if (exact) return exact;
  const prefix = `${ms.office.toLowerCase()}.`;
  if (ms.id.startsWith(prefix)) {
    const stripped = ms.id.slice(prefix.length);
    const rule = rulesByID.get(stripped);
    if (rule) return rule;
  }
  return undefined;
}

function resolveOuterCutoffAnchor(
  anchor: string,
  office: string,
  filings: SettledFilings,
  input: DeadlinesInput,
  milestoneDateByOfficeAndID: Map<string, string>,
): string | undefined {
  switch (anchor) {
    case "grant":
      return filings.grantDateFor(office);
    case "publication":
      return input.publicationDate;
    case "filing":
    case "officeFiling":
      return filings.filing(office).filingDate;
    case "pctFiling":
      return filings.datesFor(office).date("pctFiling");
    case "priority":
      return filings.filing(office).priorityDate;
    case "priorityOrFiling":
      return filings.datesFor(office).date("priorityOrFiling");
    case "effectiveFiling":
      return filings.datesFor(office).date("effectiveFiling");
    case "disclosure":
      return input.disclosureDate;
    default:
      if (anchor.startsWith("event:")) {
        return get(input.eventDates, anchor.slice("event:".length));
      }
      if (anchor.startsWith("rule:")) {
        const targetID = anchor.slice("rule:".length);
        return (
          milestoneDateByOfficeAndID.get(`${office}|${targetID}`) ??
          milestoneDateByOfficeAndID.get(`${office}|${office.toLowerCase()}.${targetID}`) ??
          milestoneDateByOfficeAndID.get(`ALL|${targetID}`)
        );
      }
      return undefined;
  }
}

function formatTimingNoticeMessage(
  group: DeadlineTimingNoticeGroup,
  office: string,
  cutoffDate: string,
  assumedBeforeAnchor: string,
  assumedBeforeDate: string,
): string {
  const anchorPhrase = (() => {
    switch (assumedBeforeAnchor) {
      case "grant":
        return "grant";
      case "publication":
        return "publication";
      case "filing":
      case "officeFiling":
        return "filing";
      case "pctFiling":
        return "PCT filing";
      case "priority":
        return "priority";
      default:
        return assumedBeforeAnchor;
    }
  })();
  switch (group) {
    case "exam_request":
      return `${office}: Statutory examination request cutoff is ${cutoffDate}. Examination can be requested anytime up to that cutoff (often at filing); an expected ${anchorPhrase} on ${assumedBeforeDate} assumes examination is requested earlier.`;
    case "priority_document":
      return `${office}: Statutory priority document submission cutoff is ${cutoffDate}. Certified priority documents (or a DAS access code) can be submitted anytime up to that cutoff (often at filing); an expected ${anchorPhrase} on ${assumedBeforeDate} assumes submission earlier.`;
    case "priority_claim":
      return `${office}: Statutory priority claim cutoff is ${cutoffDate}. Priority claims can be filed or corrected anytime up to that cutoff (often at filing); an expected ${anchorPhrase} on ${assumedBeforeDate} assumes action earlier.`;
    case "formalities":
      return `${office}: Statutory formalities cutoff is ${cutoffDate}. This requirement can be completed anytime up to that cutoff; an expected ${anchorPhrase} on ${assumedBeforeDate} assumes completion earlier.`;
  }
}

function detectTimingNoticesForDeadlines(
  filings: SettledFilings,
  input: DeadlinesInput,
  milestones: ProjectMilestone[],
): DeadlineTimingNotice[] {
  const rulesByID = new Map<string, DeadlineRule>();
  for (const rule of input.deadlineRules.rules) {
    rulesByID.set(rule.id, rule);
  }
  const actualExamOffices = new Set(
    Object.keys(input.officeExamRequestDates ?? {}).map((o) => o.toUpperCase()),
  );
  const milestoneDateByOfficeAndID = new Map<string, string>();
  for (const ms of milestones) {
    const key = `${ms.office}|${ms.id}`;
    if (!milestoneDateByOfficeAndID.has(key)) {
      milestoneDateByOfficeAndID.set(key, ms.date);
    }
  }

  const out: DeadlineTimingNotice[] = [];
  const seen = new Set<string>();
  for (const ms of milestones) {
    if (ms.office === "ALL") continue;
    let spec: { anchor: string; group: DeadlineTimingNoticeGroup } | undefined;
    const rule = matchingDeadlineRule(ms, rulesByID);
    if (rule?.outerCutoffBefore !== undefined && rule.timingNoticeGroup !== undefined) {
      spec = { anchor: rule.outerCutoffBefore, group: rule.timingNoticeGroup };
    } else if (input.deadlineRules.rules.length === 0 && ms.id.toLowerCase().includes("examrequest")) {
      spec = { anchor: "grant", group: "exam_request" };
    }
    if (!spec) continue;
    if (spec.group === "exam_request" && actualExamOffices.has(ms.office.toUpperCase())) continue;

    const beforeDate = resolveOuterCutoffAnchor(
      spec.anchor,
      ms.office,
      filings,
      input,
      milestoneDateByOfficeAndID,
    );
    if (beforeDate === undefined || !(ms.date > beforeDate)) continue;

    const dedupKey = `${spec.group}|${ms.office}|${spec.anchor}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const message = formatTimingNoticeMessage(
      spec.group,
      ms.office,
      ms.date,
      spec.anchor,
      beforeDate,
    );
    out.push({
      group: spec.group,
      office: ms.office,
      ruleID: ms.id,
      cutoffDate: ms.date,
      assumedBeforeAnchor: spec.anchor,
      assumedBeforeDate: beforeDate,
      message,
    });
  }

  out.sort((l, r) => {
    const lo = TIMING_NOTICE_GROUP_ORDER[l.group];
    const ro = TIMING_NOTICE_GROUP_ORDER[r.group];
    if (lo !== ro) return lo - ro;
    if (l.office !== r.office) return l.office < r.office ? -1 : 1;
    if (l.cutoffDate !== r.cutoffDate) return l.cutoffDate < r.cutoffDate ? -1 : 1;
    return l.ruleID < r.ruleID ? -1 : l.ruleID > r.ruleID ? 1 : 0;
  });
  return out;
}

function evaluateLifecycle(
  table: LifecycleRulesTable,
  offices: string[],
  filings: SettledFilings,
  input: DeadlinesInput,
): { advisories: LifecycleRule[]; milestones: ProjectMilestone[] } {
  const keys = new Set<string>();
  for (const office of offices) keys.add(graceLookupKey(office));
  const advisories: LifecycleRule[] = [];
  for (const key of [...keys].sort()) {
    const code = key.trim().toUpperCase();
    advisories.push(...table.rules.filter((r) => r.office === code));
  }
  advisories.sort((l, r) => {
    if (l.office !== r.office) return l.office < r.office ? -1 : 1;
    if (l.kind !== r.kind) return l.kind < r.kind ? -1 : 1;
    return l.id < r.id ? -1 : l.id > r.id ? 1 : 0;
  });
  const milestones: ProjectMilestone[] = [];
  for (const rule of advisories) {
    if (rule.anchor !== "grant" || rule.monthsFromAnchor === undefined) continue;
    const grant = filings.grantDateFor(rule.office);
    if (grant === undefined) continue;
    const dueDate = addMonths(grant, rule.monthsFromAnchor);
    if (dueDate === undefined) continue;
    let effectiveDate = dueDate;
    let detail = `${rule.summary} (${rule.manualSource}).`;
    if (rule.ambiguityNote !== undefined && rule.ambiguityNote.length > 0) detail += ` Note: ${rule.ambiguityNote}`;
    const m: ProjectMilestone = {
      id: `lifecycle.${rule.id}`,
      office: rule.office,
      category: milestoneCategoryFor(rule.kind),
      title: `${rule.office} ${rule.title}`,
      date: dueDate,
      detail,
      citation: rule.citation,
      phase: "postGrant",
      isHypothetical: false,
      isPastDue: false,
      daysFromAsOf: 0,
      manualSource: rule.manualSource,
      clarity: rule.clarity,
      ambiguityNote: rule.ambiguityNote,
      sourceURL: rule.sourceURL,
      sourceLabel: manualLabel(rule.office, rule.manualSource),
      stage: defaultStageForCategory(milestoneCategoryFor(rule.kind)),
    };
    if (input.adjustForHolidays && input.holidayTable) {
      const adj = adjustDeadline(dueDate, rule.office, false, rule.kind === "divisionalCutoff", input.holidayTable);
      effectiveDate = adj.adjustedDate;
      if (adj.wasAdjusted) m.nominalDate = adj.nominalDate;
      if (adj.reason !== undefined) {
        m.holidayAdjustmentNote = adj.reason;
        m.holidaySourceURL = adj.sourceURL;
        m.holidaySourceLabel = adj.sourceLabel;
      }
      if (adj.calendarHorizon !== undefined) m.calendarHorizon = adj.calendarHorizon;
    }
    m.date = effectiveDate;
    m.isPastDue = effectiveDate < input.asOf;
    m.daysFromAsOf = daysBetween(input.asOf, effectiveDate) ?? 0;
    m.windowStartDate = minStr(grant, effectiveDate);
    m.windowEndDate = maxStr(grant, effectiveDate);
    milestones.push(m);
  }
  return { advisories, milestones };
}

function collectScheduleWarnings(
  offices: string[],
  fork: EPPostGrantForkSummary | undefined,
  filings: SettledFilings,
  input: DeadlinesInput,
): { stale: string[]; unverified: string[] } {
  const stale: string[] = [];
  const unverified: string[] = [];
  const all = filings.epPath.allowsUnitaryPatent ? [...offices] : offices.filter((o) => o !== "EP-UP");
  if (fork) {
    if (filings.epPath.allowsUnitaryPatent) all.push("EP-UP");
    all.push(...fork.selectedClassicStates, ...fork.additionalClassicStates);
  }
  const seen = new Set<string>();
  for (const office of all) {
    if (seen.has(office)) continue;
    seen.add(office);
    const cadence = feeSourceFor(office, input.feeSources)?.reviewCadenceDays ?? 180;
    const fs = get(input.feeSchedules, office);
    if (fs) {
      const age = daysBetween(fs.asOf, input.asOf);
      if (age !== undefined && age > cadence) {
        stale.push(`${office} fee schedule asOf ${fs.asOf} exceeds ${cadence}-day review cadence (${age} days old).`);
      }
      if (fs.verifiedOn === "") {
        unverified.push(
          `${office} fee schedule (asOf ${fs.asOf}, ${fs.sourceURL}): Unverified; confirm against official schedule.`,
        );
      }
    }
    const rs = get(input.renewalSchedules, office);
    if (rs) {
      const age = daysBetween(rs.asOf, input.asOf);
      if (age !== undefined && age > cadence) {
        stale.push(`${office} renewal schedule asOf ${rs.asOf} exceeds ${cadence}-day review cadence (${age} days old).`);
      }
      if (rs.verifiedOn === "") {
        unverified.push(
          `${office} renewal schedule (asOf ${rs.asOf}, ${rs.sourceURL}): Unverified; confirm against official schedule.`,
        );
      }
    }
  }
  return { stale, unverified };
}

const STANDARD_DISPLAY: Record<PriorityRestorationStandard, string> = {
  unintentional: "Unintentional",
  dueCare: "Due Care",
  both: "Due Care / Unintentional",
  none: "None (Strict 12m)",
};

function adjustedPriorityCutoff(
  nominal: string,
  office: string,
  adjustForHolidays: boolean,
  holidayTable: DeadlineHolidaysTable | undefined,
): string {
  if (adjustForHolidays && holidayTable !== undefined) {
    return adjustDeadline(nominal, office, false, false, holidayTable).adjustedDate;
  }
  const p = parseDate(nominal);
  if (!p) return nominal;
  const wd = isoWeekdayOfEpoch(epochDays(p[0], p[1], p[2]));
  if (wd === 6) return addDays(nominal, 2) ?? nominal; // Saturday -> Monday
  if (wd === 7) return addDays(nominal, 1) ?? nominal; // Sunday -> Monday
  return nominal;
}

function evaluatePriorityRestoration(
  filings: SettledFilings,
  feeSources: FeeSourceRegistry,
  adjustForHolidays = false,
  holidayTable?: DeadlineHolidaysTable,
): PriorityRestorationAlert[] {
  const alerts: PriorityRestorationAlert[] = [];
  for (const office of filings.offices) {
    const f = filings.filing(office);
    const prio = f.priorityDate;
    const file = f.filingDate;
    if (prio === undefined || file === undefined || !(file > prio)) continue;
    const cutoff12 = addMonths(prio, 12);
    const cutoff14 = addMonths(prio, 14);
    if (cutoff12 === undefined || cutoff14 === undefined) continue;
    // Paris Convention Art. 4C(3): a 12-month priority deadline falling on a weekend or office closure extends
    // to the next working day; timely filing on that next working day does NOT require restoration of priority (N14).
    const effectiveCutoff12 = adjustedPriorityCutoff(cutoff12, office, adjustForHolidays, holidayTable);
    const effectiveCutoff14 = adjustForHolidays
      ? adjustedPriorityCutoff(cutoff14, office, true, holidayTable)
      : cutoff14;
    const displayCutoff12 = adjustForHolidays ? effectiveCutoff12 : cutoff12;
    if (!(file > effectiveCutoff12)) continue;
    const entry = feeSourceFor(office, feeSources);
    const filingRoute: PriorityRestorationFilingRoute =
      f.route === "pctNationalPhase" ? "pctNationalPhase" : "direct";
    const resolved = resolvePriorityRestoration(entry, filingRoute, file);
    const restorationMonths = resolved.months;
    const standard = resolved.standard;
    const note = resolved.note.trim();
    const suffix = note.length > 0 ? ` ${note}` : "";
    let severity: PriorityRestorationAlert["severity"];
    let cutoffDate: string;
    let message: string;
    if (restorationMonths >= 14 && file <= effectiveCutoff14) {
      severity = "restorationRequired";
      cutoffDate = effectiveCutoff14;
      message = `${office}: Filing date (${file}) is past the 12-month Paris priority deadline (${displayCutoff12}) from priority (${prio}) but within the 14-month restoration window (cutoff ${effectiveCutoff14}). Restoration of priority is required under the ${STANDARD_DISPLAY[standard]} standard; it must be requested (typically within 2 months of the missed 12-month deadline) and is not automatic.${suffix}`;
    } else if (restorationMonths < 14) {
      severity = "expired";
      cutoffDate = displayCutoff12;
      const scopeParts: string[] = [];
      if (resolved.matchedRoute === "pctNationalPhase") scopeParts.push("on the PCT route");
      else if (resolved.matchedRoute === "direct") scopeParts.push("on the direct route");
      if (resolved.nextEffectiveFrom !== undefined) scopeParts.push(`for filings before ${resolved.nextEffectiveFrom}`);
      const scopeQualifier = scopeParts.length === 0 ? "" : ` ${scopeParts.join(" ")}`;
      message = `${office}: Filing date (${file}) is more than 12 months after claimed priority (${prio}; cutoff ${displayCutoff12}). ${office} has no standard 14-month restoration of priority${scopeQualifier}.${suffix}`;
    } else {
      severity = "expired";
      cutoffDate = effectiveCutoff14;
      message = `${office}: Filing date (${file}) is more than 14 months after claimed priority (${prio}) — past even the 14-month restoration of priority cutoff (${effectiveCutoff14}).${suffix}`;
    }
    alerts.push({
      office,
      priorityDate: prio,
      filingDate: file,
      severity,
      restorationMonths,
      standard,
      cutoffDate,
      message,
      sourceURL: OfficialFeeReferences.wipoPriorityRestorationReservationsURL,
      sourceLabel: OfficialFeeReferences.wipoPriorityRestorationReservationsLabel,
    });
  }
  return alerts;
}

/** ProjectDeadlines.compute. */
export function computeProjectDeadlines(input: DeadlinesInput): ProjectDeadlinesReport {
  validateDates(input);
  const surface = input.surface ?? "cli";
  const epMembership = buildEPMembership(input.officialReferences);
  const filings = settleFilings(
    deadlinesRoutedInput({
      offices: input.offices,
      epGrantPath: input.epGrantPath,
      filingRoute: input.filingRoute,
      officeRoutes: input.officeRoutes,
      filingDate: input.filingDate,
      pctFilingDate: input.pctFilingDate,
      priorityDate: input.priorityDate,
      officeFilingDates: input.officeFilingDates,
      officePriorityDates: input.officePriorityDates,
      publicationDate: input.publicationDate,
      grantDate: input.grantDate,
      renewalSchedules: input.renewalSchedules,
      surface,
      epMembership,
    }),
  );

  const offices = filings.offices;
  const epStrategy = EPCountryStrategy.create({
    offices,
    epPath: filings.epPath,
    grantDate: filings.grantDate,
    epFilingDate: filings.filing("EP").filingDate,
    surface,
    registry: input.feeSources,
    epMembership,
    isClosedOnPCT: (office) =>
      filings.filing(office).route === "pctNationalPhase" && closedDirectPCTOffices.includes(office),
  });

  const make = milestoneBuilder(input, offices);
  const milestones: ProjectMilestone[] = [];
  let graceAlerts: GracePeriodEvaluation[] = [];
  let fork: EPPostGrantForkSummary | undefined;
  const handled = new Set<string>();

  // 1. Grace Period Alerts & Actionable Disclosure Filing Deadlines (always from WIPO graceTable).
  if (input.disclosureDate !== undefined) {
    const graceRes = evaluateGracePeriods(input.disclosureDate, offices, filings, input, make);
    graceAlerts = graceRes.alerts;
    milestones.push(...graceRes.milestones);
  }

  // 2-6. Rule-driven deadlines + EP post-grant fork.
  const ruleContext: DeadlineRuleContext = {
    filings,
    pctISA: input.pctISA,
    asOf: input.asOf,
    holidayTable: input.adjustForHolidays ? input.holidayTable : undefined,
    disclosureDate: input.disclosureDate,
    disclosureKind: input.disclosureKind,
    eventDates: input.eventDates,
  };
  milestones.push(...evaluateDeadlineRules(input.deadlineRules, offices, ruleContext));
  if (filings.grantDate !== undefined && epStrategy) {
    const r = computeEPPostGrantFork(filings.grantDate, epStrategy, filings, epMembership, input, make);
    fork = r.summary;
    milestones.push(...r.milestones);
    for (const o of r.handled) handled.add(o);
  }

  // Next to EP, a country without a direct PCT national phase is covered via EP only: no national renewals.
  if (epStrategy) {
    for (const o of epStrategy.closedOnPCT) handled.add(o);
  }

  // 7. Renewals. A stage deferred to the PCT entry (EPC R. 159(1)(g)) falls on the office's entry milestone above.
  for (const office of offices) {
    if (handled.has(office)) continue;
    const schedule = get(input.renewalSchedules, office);
    if (!schedule) continue;
    let entryDeadline: string | undefined;
    if (filings.filing(office).route === "pctNationalPhase") {
      for (const m of milestones) {
        if (m.office === office && m.category === "pctNationalPhase") {
          entryDeadline = entryDeadline === undefined ? m.date : minStr(entryDeadline, m.date);
        }
      }
    }
    milestones.push(...computeRenewalMilestones(office, schedule, filings, input, false, undefined, entryDeadline, make));
  }

  // 8. Lifecycle advisories & timed post-grant milestones.
  const lifecycle = evaluateLifecycle(input.lifecycleRules, offices, filings, input);
  milestones.push(...lifecycle.milestones);

  // 9. Estimated 20-year statutory patent term expiry milestones (filing + 20y / pctFiling + 20y).
  milestones.push(
    ...computeStatutoryTermExpiryMilestones(
      offices,
      filings,
      new Set(epStrategy?.closedOnPCT ?? []),
      filings.epPath.dropsUnitaryPatent,
      input.feeSources,
      make,
    ),
  );

  const examCutoffs = applyActualExamRequestOverrides(milestones, input);

  milestones.sort((l, r) => {
    if (l.date !== r.date) return l.date < r.date ? -1 : 1;
    const lc = categoryOrder(l.category);
    const rc = categoryOrder(r.category);
    if (lc !== rc) return lc - rc;
    if (l.office !== r.office) return l.office < r.office ? -1 : 1;
    return l.id < r.id ? -1 : l.id > r.id ? 1 : 0;
  });

  const warnings = collectScheduleWarnings(offices, fork, filings, input);
  let disclaimer =
    "Projection only, not an invoice or legal advice. Confirm all dates and official fees against the relevant patent office schedule and with qualified patent counsel.";
  if (graceAlerts.length > 0) {
    disclaimer +=
      " Novelty grace periods are non-uniform worldwide; narrow-exception offices (e.g. EP, CN) do not protect general self-disclosures.";
  }
  const normalizedISA = normalizeISA(input.pctISA);
  const routeNotes = [
    ...deadlineRouteNotes(offices, filings.defaultRoute, normalizedISA, filings.routes),
    ...filings.notices,
    ...filings.unusedGrantNotes,
    ...(epStrategy?.notes ?? []),
    ...priorityDocumentExclusionNotes(offices, filings),
  ];
  const hNotices = holidayNotices(milestones.map((m) => m.calendarHorizon));
  const anomalies = detectDateAnomaliesForDeadlines(filings, input, examCutoffs);
  const timingNotices = detectTimingNoticesForDeadlines(filings, input, milestones);
  const report: ProjectDeadlinesReport = {
    asOf: input.asOf,
    milestones,
    graceAlerts,
    priorityRestorationAlerts: evaluatePriorityRestoration(
      filings,
      input.feeSources,
      input.adjustForHolidays,
      input.holidayTable,
    ),
    epPostGrantFork: fork,
    staleScheduleWarnings: warnings.stale,
    unverifiedScheduleWarnings: warnings.unverified,
    lifecycleAdvisories: lifecycle.advisories,
    filingRoute: filings.defaultRoute,
    pctISA: normalizedISA,
    routeNotes,
    counselNotice: input.lifecycleRules.counselNotice,
    disclaimer,
  };
  if (hNotices !== undefined) report.holidayNotices = hNotices;
  if (anomalies.length > 0) report.dateAnomalies = anomalies;
  if (timingNotices.length > 0) report.timingNotices = timingNotices;
  return report;
}
