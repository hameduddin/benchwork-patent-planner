// Unified multi-jurisdiction fee planner. Port of PTFees Impl/UnifiedFeePlannerImpl.swift and
// Impl/PlannerOfficeSpecsImpl.swift (the fee-rules-table path, which PTService always takes).

import { computeSubtotals, optionalLines } from "./attorney.ts";
import { isDate, patentYear } from "./dates.ts";
import { resolveEntity, yearNumberForStage } from "./entity.ts";
import {
  EPCountryStrategy,
  extensionValidationVariable,
  isEligibleEPState,
  plansEP,
  validationStatesOf,
} from "./epCountryRoutes.ts";
import { buildEPMembership, type EPMembershipData } from "./epMembership.ts";
import { FeeError } from "./errors.ts";
import { claimCountVariables, FeeTrigger, FeeVariable, isExcessSizeSurcharge, projectFees } from "./feeEngine.ts";
import {
  classifyStage,
  closedPCTWarnings,
  evaluateOfficeRules,
  isClosedDirectPCT,
  nonPCTOffices,
  normalizeISA,
  woISAResolution,
  woISAVariables,
} from "./feeRules.ts";
import { convertAmount, minorUnitsPerMajor } from "./fx.ts";
import { adjustDeadline, holidayNotices } from "./holidays.ts";
import { computePlannerMilestoneDates, plannerOfficeEventDates } from "./plannerMilestoneDates.ts";
import { feeScheduleLabel, renewalLabel } from "./references.ts";
import { renewalBaseOnlyNote, RenewalEvent, renewalTimeline } from "./renewals.ts";
import {
  type DeadlineRuleContext,
  plannerRoutedInput,
  SettledFilings,
  settleFilings,
} from "./settledFilings.ts";
import type {
  AttorneyFeeOverride,
  AttorneyFeesTable,
  DeadlineHolidaysTable,
  DeadlineRulesTable,
  EPGrantPath,
  FeeClaimCounts,
  FeeFilingRoute,
  FeeLifecycleStage,
  FeeLine,
  FeePhase,
  FeePlannerLine,
  FeePlannerOfficeTotal,
  FeePlannerReport,
  FeePlanSurface,
  FeeRulesTable,
  FeeSchedule,
  FeeSourceRegistry,
  FXRate,
  OfficeFilingDateSource,
  OfficialReferencesTable,
  RenewalSchedule,
  TranslationRateOverride,
  UnifiedEntityTier,
} from "./types.ts";

/** FeePlannerInput (sets as Set; the fee-rules table is required, as in every service call). */
export interface PlannerInput {
  offices: string[];
  entityTier: UnifiedEntityTier;
  entityOverrides: Record<string, string>;
  filingRoute: FeeFilingRoute;
  pctISA?: string;
  claimCountsByOffice: Record<string, FeeClaimCounts>;
  pages?: number;
  sheets?: number;
  filingDate?: string;
  grantDate?: string;
  epGrantPath: EPGrantPath;
  includedPhases: Set<FeePhase>;
  includedYears?: Set<number>;
  excludedLineIDs: Set<string>;
  targetCurrency?: string;
  fxRates: Record<string, FXRate>;
  asOf: string;
  feeSchedules: Record<string, FeeSchedule>;
  renewalSchedules: Record<string, RenewalSchedule>;
  variablesOverride: Record<string, number>;
  adjustForHolidays: boolean;
  holidayTable?: DeadlineHolidaysTable;
  includedStages?: Set<FeeLifecycleStage>;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  pctFilingDate?: string;
  officeRoutes: Record<string, FeeFilingRoute>;
  feeRules: FeeRulesTable;
  includeAttorneyFees: boolean;
  includeTranslationFees: boolean;
  wordCount?: number;
  claimsWordCount?: number;
  attorneyOverrides: Record<string, AttorneyFeeOverride>;
  translationRateOverrides: Record<string, TranslationRateOverride>;
  attorneyFeesTable?: AttorneyFeesTable;
  feeSources?: FeeSourceRegistry;
  priorityDate?: string;
  publicationDate?: string;
  deadlineRules?: DeadlineRulesTable;
  officialReferences?: OfficialReferencesTable;
  surface?: FeePlanSurface;
}

interface OfficePlanSpec {
  office: string;
  includeFeeSchedule: boolean;
  addedByEPGrantPath: boolean;
}

const DISCLAIMER =
  "Projection only, not an invoice. Official fees are payable in each patent office's local currency. Converted totals are estimates based on supplied exchange rates; confirm unverified schedules against official office publications.";

function get<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function validateDates(input: PlannerInput): void {
  if (!isDate(input.asOf)) throw new FeeError("badDate", input.asOf);
  for (const d of [input.filingDate, input.pctFilingDate, input.priorityDate, input.publicationDate, input.grantDate]) {
    if (d !== undefined && !isDate(d)) throw new FeeError("badDate", d);
  }
  for (const d of Object.values(input.officeFilingDates)) if (!isDate(d)) throw new FeeError("badDate", d);
  for (const d of Object.values(input.officePriorityDates)) if (!isDate(d)) throw new FeeError("badDate", d);
  if (input.filingDate !== undefined && input.grantDate !== undefined && input.grantDate < input.filingDate) {
    throw new FeeError("inconsistentDates", `grantDate ${input.grantDate} is before filingDate ${input.filingDate}`);
  }
}

function buildOfficeSpecs(filings: SettledFilings, epMembership: EPMembershipData): OfficePlanSpec[] {
  const baseOffices = filings.offices;
  const specs: OfficePlanSpec[] = [];
  const seen = new Set<string>(filings.epPath.dropsUnitaryPatent ? ["EP-UP"] : []);
  const push = (office: string, includeFeeSchedule: boolean, addedByEPGrantPath: boolean): void => {
    if (seen.has(office)) return;
    seen.add(office);
    specs.push({ office, includeFeeSchedule, addedByEPGrantPath });
  };
  for (const office of baseOffices) push(office, true, false);
  if (!plansEP(baseOffices) || filings.grantDate === undefined) return specs;
  const path = filings.epPath.path;
  if ("unitaryPatent" in path) {
    push("EP-UP", true, true);
  }
  const epFilingDate = filings.filing("EP").filingDate;
  for (const state of validationStatesOf(path)) {
    if (isEligibleEPState(state, epFilingDate, epMembership)) {
      push(state, false, true);
    }
  }
  return specs;
}

function buildVariables(
  office: string,
  route: FeeFilingRoute,
  filings: SettledFilings,
  epMembership: EPMembershipData,
  input: PlannerInput,
): Record<string, number> {
  const vars: Record<string, number> = {
    [FeeVariable.filingPaid]: 0,
    [FeeVariable.examinationPaid]: 0,
    [FeeVariable.paperFiling]: 0,
    [FeeVariable.nonDocx]: 0,
    [FeeVariable.paidClaimCount]: 0,
    [FeeVariable.paidIndependentCount]: 0,
    [FeeVariable.paidMultipleDependent]: 0,
    [FeeVariable.pctNationalPhase]: route === "pctNationalPhase" ? 1 : 0,
  };
  const counts = get(input.claimCountsByOffice, office);
  if (counts) Object.assign(vars, claimCountVariables(counts));
  if (input.pages !== undefined) vars[FeeVariable.pageCount] = input.pages;
  const sheets = input.sheets ?? input.pages;
  if (sheets !== undefined) vars[FeeVariable.sheetCount] = sheets;
  if (office.startsWith("WO.")) Object.assign(vars, woISAVariables(office, input.pctISA));
  if (office === "EP") {
    const epFilingDate = filings.filing("EP").filingDate;
    for (const state of validationStatesOf(filings.epPath.path)) {
      const varName = extensionValidationVariable(state);
      if (varName !== undefined && isEligibleEPState(state, epFilingDate, epMembership)) {
        vars[varName] = 1;
      }
    }
  }
  Object.assign(vars, input.variablesOverride);
  return vars;
}

function canRunRenewals(s: RenewalSchedule, officeFilingDate: string | undefined, grantDate: string | undefined): boolean {
  if (s.startsAfterGrant === true && grantDate === undefined) return false;
  return s.basis === "filing" ? officeFilingDate !== undefined : grantDate !== undefined;
}

function renewalPhase(s: RenewalSchedule, dueDate: string, grantDate: string | undefined): FeePhase {
  if (s.endsAtGrant) return "preGrant";
  if (s.basis === "grant" || s.startsAfterGrant === true) return "postGrant";
  if (grantDate !== undefined && dueDate < grantDate) return "preGrant";
  return "postGrant";
}

function effectiveFeeYear(
  line: FeeLine,
  office: string,
  officeFilingDate: string | undefined,
  grantDate: string | undefined,
): number {
  if (
    office === "EP-UP" ||
    line.trigger === FeeTrigger.grant ||
    line.trigger === FeeTrigger.allowance ||
    line.trigger === FeeTrigger.finalFee
  ) {
    if (officeFilingDate !== undefined && grantDate !== undefined) return patentYear(officeFilingDate, grantDate);
    return 1;
  }
  if (line.trigger === FeeTrigger.examinationRequest && officeFilingDate !== undefined) {
    return patentYear(officeFilingDate, line.eventDate);
  }
  return 1;
}

/** UnifiedFeePlanner.filingDateSources. */
export function filingDateSources(input: PlannerInput): Record<string, OfficeFilingDateSource> {
  const epMembership = buildEPMembership(input.officialReferences);
  const settled = new SettledFilings(
    plannerRoutedInput({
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
      surface: input.surface ?? "cli",
      asOf: input.asOf,
      feeRules: input.feeRules,
      epMembership,
    }),
  );
  return settled.sources;
}

/** UnifiedFeePlanner.plan. */
export function planUnified(input: PlannerInput): FeePlannerReport {
  validateDates(input);
  const surface = input.surface ?? "cli";
  const epMembership = buildEPMembership(input.officialReferences);
  const filings = settleFilings(
    plannerRoutedInput({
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
      asOf: input.asOf,
      feeRules: input.feeRules,
      epMembership,
    }),
  );

  const targetCurrency = (input.targetCurrency ?? "CAD").trim().toUpperCase();
  const targetMinor = minorUnitsPerMajor(targetCurrency);
  if (targetMinor === undefined) throw new FeeError("badRate", `unknown target currency ${targetCurrency}`);

  const specs = buildOfficeSpecs(filings, epMembership);
  const allLines: FeePlannerLine[] = [];
  const officeTotals: FeePlannerOfficeTotal[] = [];
  const missingFX = new Set<string>();
  const unverifiedOffices = new Set<string>();
  const allUnpriced: string[] = [];
  const allUnpricedSeen = new Set<string>();
  const allMissing: string[] = [];
  const allMissingSeen = new Set<string>();

  const directEntryOffices = specs.filter((s) => !s.addedByEPGrantPath).map((s) => s.office);
  const routeNotes = closedPCTWarnings(directEntryOffices, filings.defaultRoute, filings.routes, input.feeRules);
  routeNotes.push(...filings.notices);
  const nonPCTInPCTPlan = directEntryOffices.filter(
    (o) => nonPCTOffices.includes(o) && filings.filing(o).requestedRoute === "pctNationalPhase",
  );
  if (nonPCTInPCTPlan.length > 0) {
    const tag = nonPCTInPCTPlan.join(", ");
    routeNotes.push(
      `Non-PCT jurisdiction (${tag}): ${tag} is not a PCT Contracting State (or uses re-registration); fees and renewals are planned via direct national routing rather than PCT national phase entry.`,
    );
  }

  const isClosedOnPCT = (office: string): boolean =>
    isClosedDirectPCT(office, filings.filing(office).route, input.feeRules);

  const normalizedISA = normalizeISA(input.pctISA);
  const ruleContext: DeadlineRuleContext = {
    filings,
    pctISA: input.pctISA,
    asOf: input.asOf,
    holidayTable: input.adjustForHolidays ? input.holidayTable : undefined,
    disclosureKind: "existing",
    eventDates: {},
  };
  const milestoneDates = computePlannerMilestoneDates(
    input.deadlineRules,
    specs.filter((s) => s.includeFeeSchedule).map((s) => s.office),
    ruleContext,
  );

  const inStages = (stage: FeeLifecycleStage, phase: FeePhase): boolean =>
    input.includedStages ? input.includedStages.has(stage) : input.includedPhases.has(phase);
  const inYears = (year: number): boolean => (input.includedYears ? input.includedYears.has(year) : true);

  for (const spec of specs) {
    const office = spec.office;
    const feeSchedule = spec.includeFeeSchedule ? get(input.feeSchedules, office) : undefined;
    const renewalSchedule = get(input.renewalSchedules, office);
    if (!feeSchedule && !renewalSchedule) continue;

    const currency = feeSchedule?.currency ?? renewalSchedule?.currency ?? targetCurrency;
    const minorUnits = feeSchedule?.minorUnitsPerMajor ?? renewalSchedule?.minorUnitsPerMajor ?? 100;
    const entities = feeSchedule?.entities ?? renewalSchedule?.entities ?? ["standard"];
    const override = get(input.entityOverrides, office);
    const resolvedEntity = resolveEntity(input.entityTier, entities, override);
    const isUnverified = feeSchedule?.verifiedOn === "" || renewalSchedule?.verifiedOn === "";
    if (isUnverified) unverifiedOffices.add(office);

    const officeLines: FeePlannerLine[] = [];
    const officeUnpriced: string[] = [];
    const officeUnpricedSeen = new Set<string>();
    const officeMissing: string[] = [];
    const officeMissingSeen = new Set<string>();
    const recordUnpriced = (id: string): void => {
      const tag = `${office}:${id}`;
      if (!officeUnpricedSeen.has(tag)) {
        officeUnpricedSeen.add(tag);
        officeUnpriced.push(tag);
      }
      if (!allUnpricedSeen.has(tag)) {
        allUnpricedSeen.add(tag);
        allUnpriced.push(tag);
      }
    };
    const recordMissing = (itemID: string, variable: string): void => {
      const tag = `${office}:${itemID}:${variable}`;
      if (!officeMissingSeen.has(tag)) {
        officeMissingSeen.add(tag);
        officeMissing.push(tag);
      }
      if (!allMissingSeen.has(tag)) {
        allMissingSeen.add(tag);
        allMissing.push(tag);
      }
    };

    // 1. Fee schedule items
    const filing = filings.filing(office);
    const effectiveRoute = filing.route;
    const closedDirect = !spec.addedByEPGrantPath && isClosedOnPCT(office);
    const officeFiling = filing.filingDate;
    const events = plannerOfficeEventDates({
      route: effectiveRoute,
      officeFilingDate: officeFiling,
      milestones: get(milestoneDates, office),
      grantDate: filings.grantDate,
      hasDeadlineRules: input.deadlineRules !== undefined,
    });
    const filingEvent = events.filing;

    if (!closedDirect && feeSchedule) {
      const fs = feeSchedule;
      const fsEntity = resolveEntity(input.entityTier, fs.entities, override);
      if (
        office.startsWith("WO.") &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaUS) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaEP) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaCA) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaKR) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaAU) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaJP) &&
        !Object.prototype.hasOwnProperty.call(input.variablesOverride, FeeVariable.isaSG)
      ) {
        const woRes = woISAResolution(office, input.pctISA);
        if (woRes.unpricedItemID !== undefined) recordUnpriced(woRes.unpricedItemID);
        if (woRes.note !== undefined) routeNotes.push(woRes.note);
      }
      const proj = projectFees(fs, {
        entity: fsEntity,
        variables: buildVariables(office, effectiveRoute, filings, epMembership, input),
        eventDates: events.byTrigger,
        projectionDate: input.asOf,
      });
      for (const id of proj.unpriced) recordUnpriced(id);
      for (const need of proj.needsInput) recordMissing(need.itemID, need.variable);
      const evaluation = evaluateOfficeRules(
        office,
        fsEntity,
        effectiveRoute,
        filing.requestedRoute,
        normalizedISA,
        proj.lines,
        filingEvent,
        input.asOf,
        fs.currency,
        fs.minorUnitsPerMajor,
        input.feeRules,
      );
      routeNotes.push(...evaluation.notes);
      const fsLabel = feeScheduleLabel(office);
      const itemByID = new Map(fs.items.map((it) => [it.id, it]));
      for (const line of evaluation.lines) {
        const lineID = `${office}:${line.itemID}`;
        const phase: FeePhase = office === "EP-UP" ? "postGrant" : "preGrant";
        const stage = classifyStage(office, line.itemID, line.trigger, effectiveRoute, input.feeRules);
        const year = effectiveFeeYear(line, office, officeFiling, filings.grantDate);
        const included = inStages(stage, phase) && inYears(year) && !input.excludedLineIDs.has(lineID);
        const item = itemByID.get(line.itemID);
        const isSurcharge = item !== undefined && isExcessSizeSurcharge(item);
        const pl: FeePlannerLine = {
          id: lineID,
          office,
          label: line.label,
          phase,
          dueDate: line.eventDate,
          amountMinor: line.amount,
          currency: fs.currency,
          minorUnitsPerMajor: fs.minorUnitsPerMajor,
          convertedMinor:
            line.amount === 0 ? 0 : convertAmount(line.amount, fs.currency, targetCurrency, input.fxRates),
          included,
          citation: line.citation,
          isUnverified: fs.verifiedOn === "",
          resolvedEntity: fsEntity,
          note: line.note,
          sourceURL: fs.sourceURL,
          sourceLabel: fsLabel,
          stage,
          kind: "official",
        };
        const h = get(events.horizons, line.trigger);
        if (h !== undefined) pl.calendarHorizon = h;
        if (isSurcharge) pl.isExcessSizeSurcharge = true;
        officeLines.push(pl);
      }
      for (const added of evaluation.addedLines) {
        const lineID = `${office}:${added.itemID}`;
        const stage = added.stage ?? classifyStage(office, added.itemID, undefined, effectiveRoute, input.feeRules);
        const phase: FeePhase =
          stage === "firstFiling" || stage === "nationalPhase" || stage === "examination" ? "preGrant" : "postGrant";
        const included = inStages(stage, phase) && inYears(1) && !input.excludedLineIDs.has(lineID);
        const pl: FeePlannerLine = {
          id: lineID,
          office,
          label: added.label,
          phase,
          dueDate: added.dueDate,
          amountMinor: added.amountMinor,
          currency: added.currency,
          minorUnitsPerMajor: added.minorUnitsPerMajor,
          convertedMinor:
            added.amountMinor === 0
              ? 0
              : convertAmount(added.amountMinor, added.currency, targetCurrency, input.fxRates),
          included,
          citation: added.citation,
          isUnverified: false,
          resolvedEntity: fsEntity,
          note: added.note,
          sourceURL: added.sourceURL ?? fs.sourceURL,
          sourceLabel: added.sourceLabel ?? fsLabel,
          stage,
          kind: "official",
        };
        const h = get(events.horizons, FeeTrigger.filing);
        if (h !== undefined) pl.calendarHorizon = h;
        officeLines.push(pl);
      }
    }

    // 2. Renewal stages
    if (!closedDirect && renewalSchedule) {
      const rs: RenewalSchedule = { ...renewalSchedule };
      if (spec.addedByEPGrantPath && filings.grantDate !== undefined && !rs.endsAtGrant) rs.startsAfterGrant = true;
      if (canRunRenewals(rs, officeFiling, filings.grantDate)) {
        const rsEntity = resolveEntity(input.entityTier, rs.entities, override);
        const timeline = renewalTimeline(rs, {
          entity: rsEntity,
          filingDate: officeFiling,
          grantDate: filings.grantDate,
          projectionDate: input.asOf,
          paid: [],
          eventDates:
            events.nationalPhaseEntry !== undefined ? { [RenewalEvent.pctEntry]: events.nationalPhaseEntry } : undefined,
          grantedByEPO: spec.addedByEPGrantPath,
          variables: buildVariables(office, effectiveRoute, filings, epMembership, input),
        });
        for (const id of timeline.unpriced) recordUnpriced(id);
        for (const need of timeline.needsInput ?? []) recordMissing(need.itemID, need.variable);
        for (const note of timeline.notes) {
          if (note.startsWith(`${office}: Omitted post-expiry`) && !routeNotes.includes(note)) {
            routeNotes.push(note);
          }
        }
        const stageByID = new Map(rs.stages.map((st) => [st.id, st]));
        const rsLabel = renewalLabel(office, rs.sourceURL);
        for (const line of timeline.lines) {
          if (line.amount === undefined) continue;
          const amount = line.amount;
          const st = stageByID.get(line.stageID);
          const year = st ? yearNumberForStage(st) : undefined;
          const phase = renewalPhase(rs, line.dueDate, filings.grantDate);
          const lineID = `${office}:${line.stageID}`;
          const yAllowed = year === undefined ? true : inYears(year);
          const sAllowed = input.includedStages ? input.includedStages.has("maintenance") : input.includedPhases.has(phase);
          const included = sAllowed && yAllowed && !input.excludedLineIDs.has(lineID);
          const noteParts = [
            renewalBaseOnlyNote(timeline, line.stageID),
            line.atLatestKnownRate ? "Projected at latest known schedule rate." : undefined,
          ].filter((x): x is string => x !== undefined);
          const pl: FeePlannerLine = {
            id: lineID,
            office,
            label: line.label,
            phase,
            yearNumber: year,
            dueDate: line.dueDate,
            amountMinor: amount,
            currency: rs.currency,
            minorUnitsPerMajor: rs.minorUnitsPerMajor,
            convertedMinor: convertAmount(amount, rs.currency, targetCurrency, input.fxRates),
            included,
            citation: line.citation,
            isUnverified: rs.verifiedOn === "",
            resolvedEntity: rsEntity,
            note: noteParts.length === 0 ? undefined : noteParts.join(" "),
            sourceURL: rs.sourceURL,
            sourceLabel: rsLabel,
            stage: "maintenance",
            kind: "official",
          };
          if (input.adjustForHolidays && line.dueAtGrant !== true && input.holidayTable) {
            const adj = adjustDeadline(line.dueDate, office, true, false, input.holidayTable);
            pl.dueDate = adj.adjustedDate;
            if (adj.wasAdjusted) pl.nominalDate = adj.nominalDate;
            if (adj.reason !== undefined) {
              pl.holidayAdjustmentNote = adj.reason;
              pl.holidaySourceURL = adj.sourceURL;
              pl.holidaySourceLabel = adj.sourceLabel;
            }
            if (adj.calendarHorizon !== undefined) pl.calendarHorizon = adj.calendarHorizon;
          }
          officeLines.push(pl);
        }
      }
    }

    // 2b. Attorney / translation estimates
    officeLines.push(
      ...optionalLines({
        office,
        includeFeeSchedule: spec.includeFeeSchedule,
        isClosedDirectPCT: closedDirect,
        effectiveRoute,
        officeFilingDate: officeFiling,
        filingEventDate: filingEvent,
        filingHorizon: get(events.horizons, FeeTrigger.filing),
        resolvedEntity,
        targetCurrency,
        existingOfficeLines: officeLines,
        input,
      }),
    );

    // 3. Office totals
    let nativeSum = 0;
    let nativeIncludedCount = 0;
    const additionalCurrencySums: Record<string, number> = {};
    let convertedSum: number | undefined = 0;
    let includedCount = 0;
    for (const line of officeLines) {
      if (!line.included) continue;
      includedCount += 1;
      if (line.currency === currency) {
        nativeIncludedCount += 1;
        nativeSum += line.amountMinor;
        if (!Number.isSafeInteger(nativeSum)) throw new FeeError("overflow", "officeNativeTotal");
      } else {
        const nextOther = (additionalCurrencySums[line.currency] ?? 0) + line.amountMinor;
        if (!Number.isSafeInteger(nextOther)) throw new FeeError("overflow", "officeAdditionalCurrencyTotal");
        additionalCurrencySums[line.currency] = nextOther;
      }
      if (line.convertedMinor !== undefined) {
        if (convertedSum !== undefined) convertedSum += line.convertedMinor;
      } else {
        convertedSum = undefined;
        if (line.currency !== targetCurrency) missingFX.add(line.currency);
      }
    }
    const nativeSubs = computeSubtotals(officeLines, currency);
    const convSubs = convertedSum !== undefined ? computeSubtotals(officeLines, undefined) : undefined;
    allLines.push(...officeLines);
    const additionalKeys = Object.keys(additionalCurrencySums).sort();
    const officeTotal: FeePlannerOfficeTotal = {
      office,
      resolvedEntity,
      currency,
      minorUnitsPerMajor: minorUnits,
      nativeTotalMinor: nativeSum,
      convertedTotalMinor: convertedSum,
      includedLineCount: includedCount,
      isUnverified,
      scheduleAsOf: feeSchedule?.asOf ?? renewalSchedule?.asOf,
      sourceURL: feeSchedule?.sourceURL ?? renewalSchedule?.sourceURL,
      sourceLabel: feeSchedule ? feeScheduleLabel(office) : renewalLabel(office, renewalSchedule?.sourceURL),
      unpricedItems: officeUnpriced,
      missingInputs: officeMissing,
      stageSubtotalsNative: nativeSubs.stage,
      stageSubtotalsConverted: convSubs?.stage,
      kindSubtotalsNative: nativeSubs.kind,
      kindSubtotalsConverted: convSubs?.kind,
    };
    if (additionalKeys.length > 0) {
      officeTotal.additionalCurrencyTotals = Object.fromEntries(
        additionalKeys.map((k) => [k, additionalCurrencySums[k]]),
      );
      officeTotal.nativeIncludedLineCount = nativeIncludedCount;
      officeTotal.hasMixedCurrencies = true;
    }
    officeTotals.push(officeTotal);
  }

  const epStrategy = EPCountryStrategy.create({
    offices: filings.offices,
    epPath: filings.epPath,
    grantDate: filings.grantDate,
    epFilingDate: filings.filing("EP").filingDate,
    surface,
    registry: input.feeSources,
    epMembership,
    isClosedOnPCT,
  });
  if (epStrategy) routeNotes.push(...epStrategy.notes);

  // 4. Grand total
  let grandTotal: number | undefined = missingFX.size === 0 ? 0 : undefined;
  if (missingFX.size === 0) {
    let acc = 0;
    for (const line of allLines) {
      if (!line.included) continue;
      if (line.convertedMinor === undefined) {
        missingFX.add(line.currency);
        grandTotal = undefined;
        break;
      }
      acc += line.convertedMinor;
    }
    if (missingFX.size === 0) grandTotal = acc;
  }
  const reportSubs = grandTotal !== undefined ? computeSubtotals(allLines, undefined) : undefined;
  const hNotices = holidayNotices(allLines.filter((l) => l.included).map((l) => l.calendarHorizon));

  const report: FeePlannerReport = {
    asOf: input.asOf,
    targetCurrency,
    targetMinorUnitsPerMajor: targetMinor,
    lines: allLines,
    officeTotals,
    grandTotalConvertedMinor: grandTotal,
    missingFXCurrencies: [...missingFX].sort(),
    unverifiedOffices: [...unverifiedOffices].sort(),
    filingRoute: filings.defaultRoute,
    pctISA: normalizedISA,
    routeNotes,
    unpricedItems: allUnpriced,
    missingInputs: allMissing,
    stageSubtotals: reportSubs?.stage,
    kindSubtotals: reportSubs?.kind,
    disclaimer: DISCLAIMER,
  };
  if (hNotices !== undefined) report.holidayNotices = hNotices;
  return report;
}
