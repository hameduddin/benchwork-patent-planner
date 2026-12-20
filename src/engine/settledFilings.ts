// Single place where per-office dates meet the filing route, for both `planUnified` and `computeProjectDeadlines`.
// Port of PTFees Impl/SettledFilings.swift, Impl/SettledFilingNotices.swift, and Impl/SettledPlans.swift.

import { minStr } from "./dates.ts";
import {
  checkEPCountryRoutes,
  epList,
  EPSettledPath,
  plansEP,
  validationStatesOf,
} from "./epCountryRoutes.ts";
import type { EPMembershipData } from "./epMembership.ts";
import { FeeError } from "./errors.ts";
import {
  closedDirectPCTOffices,
  isClosedDirectPCT,
  nonPCTOffices,
  normalizeRouteMap,
} from "./feeRules.ts";
import { normalizeOffices } from "./offices.ts";
import type {
  DeadlineHolidaysTable,
  DisclosureKind,
  EPGrantPath,
  FeeFilingRoute,
  FeePlanSurface,
  FeeRulesTable,
  OfficeFilingDateSource,
  RenewalSchedule,
} from "./types.ts";

export interface RoutedFilingDatesInput {
  offices: string[];
  epGrantPath: EPGrantPath;
  filingRoute: FeeFilingRoute;
  officeRoutes: Record<string, FeeFilingRoute>;
  filingDate?: string;
  pctFilingDate?: string;
  priorityDate?: string;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  publicationDate?: string;
  grantDate?: string;
  renewalSchedules: Record<string, RenewalSchedule>;
  surface: FeePlanSurface;
  /** Date that fees without a date of their own are priced on (`asOf` in planner, `undefined` in deadlines). */
  undatedFeesPricedOn?: string;
  isPlannedWithoutGrantOnPCT: (office: string) => boolean;
  isClosedOnPCT: (office: string, among: readonly string[]) => boolean;
  epMembership: EPMembershipData;
}

export interface ApplicationDates {
  date(key: string): string | undefined;
}

export class OfficeFiling implements ApplicationDates {
  readonly route: FeeFilingRoute;
  readonly requestedRoute: FeeFilingRoute;
  readonly filingDate?: string;
  readonly hasOwnFilingDate: boolean;
  readonly priorityDate?: string;

  constructor(args: {
    route: FeeFilingRoute;
    requestedRoute: FeeFilingRoute;
    filingDate?: string;
    hasOwnFilingDate: boolean;
    priorityDate?: string;
  }) {
    this.route = args.route;
    this.requestedRoute = args.requestedRoute;
    this.filingDate = args.filingDate;
    this.hasOwnFilingDate = args.hasOwnFilingDate;
    this.priorityDate = args.priorityDate;
  }

  date(key: string): string | undefined {
    switch (key) {
      case "priority":
        return this.priorityDate;
      case "filing":
      case "officeFiling":
        return this.filingDate;
      case "pctFiling":
        return this.route === "pctNationalPhase" ? this.filingDate : undefined;
      case "priorityOrFiling":
        return this.priorityDate ?? this.filingDate;
      case "effectiveFiling": {
        const xs = [this.priorityDate, this.filingDate].filter((x): x is string => x !== undefined);
        return xs.length === 0 ? undefined : xs.reduce((a, b) => minStr(a, b));
      }
      default:
        return undefined;
    }
  }
}

class FamilyDates implements ApplicationDates {
  readonly priority?: string;
  readonly earliestFiling?: string;
  readonly internationalFiling?: string;
  readonly publicationAnchor?: string;

  constructor(args: {
    priority?: string;
    earliestFiling?: string;
    internationalFiling?: string;
    publicationAnchor?: string;
  }) {
    this.priority = args.priority;
    this.earliestFiling = args.earliestFiling;
    this.internationalFiling = args.internationalFiling;
    this.publicationAnchor = args.publicationAnchor;
  }

  date(key: string): string | undefined {
    switch (key) {
      case "priority":
        return this.priority;
      case "filing":
      case "officeFiling":
        return this.earliestFiling;
      case "pctFiling":
        return this.internationalFiling;
      case "priorityOrFiling":
        return this.publicationAnchor;
      case "effectiveFiling": {
        const xs = [this.publicationAnchor, this.earliestFiling].filter((x): x is string => x !== undefined);
        return xs.length === 0 ? undefined : xs.reduce((a, b) => minStr(a, b));
      }
      default:
        return undefined;
    }
  }
}

export interface UnusedFilingDateNotice {
  office: string;
  text: string;
}

function get<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function normalizedKeys(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(map)) {
    const clean = k.trim().toUpperCase();
    if (clean.length === 0) continue;
    const prev = get(out, clean);
    out[clean] = prev === undefined ? map[k] : minStr(prev, map[k]);
  }
  return out;
}

function pctFilingDateControl(surface: FeePlanSurface): string {
  switch (surface) {
    case "cli":
      return "--pct-filed";
    case "mcp":
      return "pctFilingDate";
    case "app":
      return "the PCT Filing date";
  }
}

function directFilingDateControl(surface: FeePlanSurface, office: string): string {
  switch (surface) {
    case "cli":
      return `--filed, or --office-filing ${office}=YYYY-MM-DD`;
    case "mcp":
      return `filingDate, or officeFilingDates {"${office}": "YYYY-MM-DD"}`;
    case "app":
      return "Filing Date under Jurisdiction-Specific Dates";
  }
}

function directRouteControl(surface: FeePlanSurface, office: string): string {
  switch (surface) {
    case "cli":
      return `--office-route ${office}=direct`;
    case "mcp":
      return `officeRoutes {"${office}": "direct"}`;
    case "app":
      return `click the PCT badge next to ${office} in the office list`;
  }
}

export function canBeFiledDirectly(office: string): boolean {
  return !office.startsWith("WO.") && office !== "EP-UP";
}

function buildNotices(args: {
  input: RoutedFilingDatesInput;
  filings: Record<string, OfficeFiling>;
  offices: string[];
  followingEP: string[];
  ownFilings: Record<string, string>;
  ownPriorities: Record<string, string>;
  coveredByUnitaryPatent: string[];
}): { unusedFilingDates: UnusedFilingDateNotice[]; notices: string[] } {
  const { input, filings, offices, followingEP, ownFilings, ownPriorities, coveredByUnitaryPatent } = args;
  const surface = input.surface;
  const direct = offices.filter((o) => filings[o]?.route === "direct");
  const datedDirect = direct.filter((o) => filings[o]?.filingDate !== undefined);
  const onPCT = offices.filter((o) => filings[o]?.route === "pctNationalPhase");
  const undatedOnPCT = onPCT.filter(
    (o) => filings[o]?.filingDate === undefined && !input.isClosedOnPCT(o, offices),
  );
  const asksForPCTDate = undatedOnPCT.length > 0 && datedDirect.length > 0;
  const knownPCTDate = input.pctFilingDate !== undefined ? ` (${input.pctFilingDate})` : "";

  const missingPCTFilingDateHint = (): string => {
    if (input.pctFilingDate !== undefined || asksForPCTDate) return "";
    if (input.filingDate !== undefined && direct.length === 0) {
      return ` No international filing date is given, so the filing date ${input.filingDate} is taken as it; give the international filing date instead (${pctFilingDateControl(surface)}).`;
    }
    return ` No international filing date is given, so dates that count from it are missing; give it instead (${pctFilingDateControl(surface)}).`;
  };

  const viaEP = (office: string): string => {
    if (office === "EP-UP") return "is the European patent with unitary effect";
    return coveredByUnitaryPatent.includes(office) ? "is covered by the unitary patent" : "is validated through EP";
  };

  const pctDateNotice = (office: string, date: string): string => {
    let text = `${office} is on the PCT route, so its own filing date ${date} is not used. Dates for ${office} count from the priority date or the international filing date${knownPCTDate}, which is the same for every PCT office.`;
    if (!input.isClosedOnPCT(office, offices)) text += missingPCTFilingDateHint();
    if (canBeFiledDirectly(office)) {
      text += ` If you want a direct ${office} filing instead, set the ${office} route to direct (${directRouteControl(surface, office)}).`;
    }
    return text;
  };

  const viaEPDateNotice = (office: string, date: string): string => {
    const text = `${office} ${viaEP(office)}, so its own filing date ${date} is not used. Dates for ${office} count from `;
    const european = filings["EP"];
    if (!european || european.route !== "direct") {
      return `${text}the international filing date${knownPCTDate}, as for EP.${missingPCTFilingDateHint()}`;
    }
    if (european.filingDate === undefined) {
      return `${text}the EP filing date, which is not given, so dates that count from it are missing.`;
    }
    return `${text}the EP filing date (${european.filingDate}).`;
  };

  const unusedFilingDates: UnusedFilingDateNotice[] = [];
  for (const office of normalizeOffices([...offices, ...followingEP])) {
    const date = get(ownFilings, office);
    if (date === undefined) continue;
    if (followingEP.includes(office)) {
      unusedFilingDates.push({ office, text: viaEPDateNotice(office, date) });
    } else if (filings[office]?.route === "pctNationalPhase") {
      unusedFilingDates.push({ office, text: pctDateNotice(office, date) });
    }
  }

  const unusedPriorityDates: string[] = [];
  for (const office of followingEP) {
    const date = get(ownPriorities, office);
    if (date === undefined) continue;
    const epPrio = filings["EP"]?.priorityDate;
    const european = epPrio !== undefined ? `${office} has the priority date of EP (${epPrio})` : "EP has no priority date";
    unusedPriorityDates.push(`${office} ${viaEP(office)}, so its own claimed priority date ${date} is not used. ${european}.`);
  }

  const directDatesScope = (dated: string[]): string => {
    const isOneDate = new Set(dated.map((o) => filings[o]?.filingDate)).size === 1;
    return `The filing ${isOneDate ? "date counts" : "dates count"} only for the direct ${
      dated.length === 1 ? "filing" : "filings"
    } in ${epList(dated)}.`;
  };

  const giveDirectFilingDate = (office: string): string => {
    if (!followingEP.includes(office)) {
      return `Give the filing date (${directFilingDateControl(surface, office)}).`;
    }
    return `Give the filing date of EP (${directFilingDateControl(surface, "EP")}).`;
  };

  const renewalsPastTheTerm = (): string => {
    const capped = undatedOnPCT.filter((office) => {
      const sched = get(input.renewalSchedules, office);
      return sched !== undefined && sched.basis === "grant" && sched.maxTermYearsFromFiling !== undefined;
    });
    if (input.grantDate === undefined || capped.length === 0) return "";
    return ` Until then, renewals for ${epList(capped)} may be listed past the end of the patent term, which counts from it.`;
  };

  const isWithoutEffect = (filing: string): boolean => {
    if (filing === input.priorityDate || filing === input.pctFilingDate) return false;
    return direct.length === 0
      ? input.pctFilingDate !== undefined
      : direct.every((o) => filings[o]?.hasOwnFilingDate === true);
  };

  const planDates: string[] = [];
  const undated = direct.filter((o) => filings[o]?.filingDate === undefined);
  if (undated.length > 0 && (input.pctFilingDate !== undefined || datedDirect.length > 0)) {
    const isOne = undated.length === 1;
    const given =
      input.pctFilingDate !== undefined
        ? `The international filing date (${input.pctFilingDate}) counts only for offices on the PCT route.`
        : directDatesScope(datedDirect);
    planDates.push(
      `No filing date is given for the direct ${isOne ? "filing" : "filings"} in ${epList(undated)}, so dates that count from ${
        isOne ? "it" : "them"
      } are missing. ${given} ${giveDirectFilingDate(undated[0])}`,
    );
  } else if (input.pctFilingDate !== undefined && onPCT.length === 0) {
    planDates.push(`The international filing date ${input.pctFilingDate} has no effect: no planned office is on the PCT route.`);
  }

  if (asksForPCTDate) {
    planDates.push(
      `No international filing date is given, so dates for ${epList(undatedOnPCT)} that count from it are missing. ${directDatesScope(datedDirect)} Give the international filing date (${pctFilingDateControl(surface)}).${renewalsPastTheTerm()}`,
    );
    if (input.undatedFeesPricedOn !== undefined) {
      const hasReceivingOffice = undatedOnPCT.some((o) => o.startsWith("WO."));
      planDates.push(
        `${hasReceivingOffice ? "Filing, entry" : "Entry"} and examination fees for ${epList(undatedOnPCT)} that count from the international filing date are priced as of today (${input.undatedFeesPricedOn}), because that date is missing.`,
      );
    }
  }

  if (input.filingDate !== undefined && isWithoutEffect(input.filingDate)) {
    planDates.push(
      `The filing date ${input.filingDate} has no effect: ${
        direct.length === 0 ? "no planned office is a direct filing" : "every direct filing has its own filing date"
      }.`,
    );
  }

  return {
    unusedFilingDates,
    notices: [...unusedFilingDates.map((n) => n.text), ...unusedPriorityDates, ...planDates],
  };
}

export class SettledFilings {
  readonly offices: string[];
  readonly defaultRoute: FeeFilingRoute;
  readonly followingEP: string[];
  readonly publicationDate?: string;
  readonly grantDate?: string;
  readonly epPath: EPSettledPath;
  readonly unusedFilingDates: UnusedFilingDateNotice[];
  readonly notices: string[];
  private readonly filings: Record<string, OfficeFiling>;
  private readonly family: FamilyDates;

  constructor(input: RoutedFilingDatesInput) {
    const planned = normalizeOffices(input.offices);
    const routes = normalizeRouteMap(input.officeRoutes);
    const ownFilings = normalizedKeys(input.officeFilingDates);
    const ownPriorities = normalizedKeys(input.officePriorityDates);

    const hasEPEntry =
      planned.includes("EP") ||
      get(routes, "EP") !== undefined ||
      get(ownFilings, "EP") !== undefined ||
      get(ownPriorities, "EP") !== undefined;
    const europeanEntry = hasEPEntry ? "EP" : "EP-UP";
    const european = plansEP(planned) ? ["EP", "EP-UP", ...validationStatesOf(input.epGrantPath)] : [];
    const followers = european.filter((o) => o !== europeanEntry);
    const entry = (office: string): string => (followers.includes(office) ? europeanEntry : office);
    const requestedRoute = (office: string): FeeFilingRoute => get(routes, entry(office)) ?? input.filingRoute;
    const route = (office: string): FeeFilingRoute => {
      if (nonPCTOffices.includes(office)) return "direct";
      return office.startsWith("WO.") ? "pctNationalPhase" : requestedRoute(office);
    };
    const hasDirectFiling = planned.some((o) => route(o) === "direct");
    const international = input.pctFilingDate ?? (hasDirectFiling ? undefined : input.filingDate);

    const filings: Record<string, OfficeFiling> = {};
    for (const office of [...planned, ...european]) {
      const r = route(office);
      const ownFiling = r === "direct" ? get(ownFilings, entry(office)) : undefined;
      filings[office] = new OfficeFiling({
        route: r,
        requestedRoute: nonPCTOffices.includes(office) ? requestedRoute(office) : r,
        filingDate: r === "pctNationalPhase" ? international : (ownFiling ?? input.filingDate),
        hasOwnFilingDate: ownFiling !== undefined,
        priorityDate: get(ownPriorities, entry(office)) ?? input.priorityDate,
      });
    }

    const plannedFilings = planned.map((o) => filings[o]).filter((f): f is OfficeFiling => f !== undefined);
    const allFilingDates = plannedFilings.map((f) => f.filingDate).filter((d): d is string => d !== undefined);
    const pubAnchors = [
      input.priorityDate,
      ...plannedFilings.map((f) => f.priorityDate ?? f.filingDate),
    ].filter((d): d is string => d !== undefined);

    this.family = new FamilyDates({
      priority: input.priorityDate,
      earliestFiling: allFilingDates.length === 0 ? undefined : allFilingDates.reduce((a, b) => minStr(a, b)),
      internationalFiling: plannedFilings.some((f) => f.route === "pctNationalPhase") ? international : undefined,
      publicationAnchor: pubAnchors.length === 0 ? undefined : pubAnchors.reduce((a, b) => minStr(a, b)),
    });
    this.offices = planned;
    this.defaultRoute = input.filingRoute;
    this.followingEP = followers;
    this.publicationDate = input.publicationDate;
    this.grantDate = input.grantDate;
    this.epPath = new EPSettledPath(input.epGrantPath, planned, input.grantDate, input.epMembership);
    this.filings = filings;

    const wording = buildNotices({
      input,
      filings,
      offices: planned,
      followingEP: followers,
      ownFilings,
      ownPriorities,
      coveredByUnitaryPatent: this.epPath.coveredByUnitaryPatent,
    });
    this.unusedFilingDates = wording.unusedFilingDates;
    this.notices = wording.notices;
  }

  filing(office: string): OfficeFiling {
    return (
      get(this.filings, office) ??
      new OfficeFiling({
        route: this.defaultRoute,
        requestedRoute: this.defaultRoute,
        filingDate: undefined,
        hasOwnFilingDate: false,
        priorityDate: undefined,
      })
    );
  }

  /**
   * The grant date as far as it can be that of `office`: `undefined` on the PCT route when the PCT application was
   * filed after it, because it is then the grant of another filing.
   */
  grantDateFor(office: string): string | undefined {
    const f = this.filing(office);
    if (
      this.grantDate !== undefined &&
      f.route === "pctNationalPhase" &&
      f.filingDate !== undefined &&
      this.grantDate < f.filingDate
    ) {
      return undefined;
    }
    return this.grantDate;
  }

  datesFor(target: string): ApplicationDates {
    return target === "ALL" ? this.family : this.filing(target);
  }

  get routes(): Record<string, FeeFilingRoute> {
    const out: Record<string, FeeFilingRoute> = {};
    for (const k of Object.keys(this.filings)) out[k] = this.filings[k].route;
    return out;
  }

  get unusedGrantNotes(): string[] {
    if (this.grantDate === undefined) return [];
    const affected = this.offices.filter((o) => !o.startsWith("WO.") && this.grantDateFor(o) === undefined);
    const filed = affected.length > 0 ? this.filing(affected[0]).filingDate : undefined;
    if (filed === undefined) return [];
    const list = epList(affected);
    return [
      `The grant date ${this.grantDate} is before the international filing date ${filed}, so it is not used for ${list}. Dates for ${list} that depend on a grant are not shown.`,
    ];
  }

  get sources(): Record<string, OfficeFilingDateSource> {
    const out: Record<string, OfficeFilingDateSource> = {};
    for (const office of this.offices) {
      const f = this.filing(office);
      const followsEP = this.followingEP.includes(office);
      const unused = this.unusedFilingDates.find((n) => n.office === office)?.text;
      const src: OfficeFilingDateSource = {
        route: f.route,
        followsEP,
        hasOwnFilingDate: f.hasOwnFilingDate,
        canSwitchToDirect: f.route === "pctNationalPhase" && !followsEP && canBeFiledDirectly(office),
      };
      if (f.filingDate !== undefined) src.filingDate = f.filingDate;
      if (unused !== undefined) src.unusedDateNotice = unused;
      out[office] = src;
    }
    return out;
  }
}

/** Validates EP country routes and grant vs pctFilingDate consistency, then settles all filings. */
export function settleFilings(input: RoutedFilingDatesInput): SettledFilings {
  checkEPCountryRoutes({
    offices: input.offices,
    epStates: validationStatesOf(input.epGrantPath),
    filingRoute: input.filingRoute,
    officeRoutes: input.officeRoutes,
    surface: input.surface,
    epMembership: input.epMembership,
  });
  const settled = new SettledFilings(input);
  const hasDirectFiling = settled.offices.some((o) => settled.filing(o).route === "direct");
  if (
    input.pctFilingDate !== undefined &&
    input.grantDate !== undefined &&
    input.grantDate < input.pctFilingDate &&
    settled.offices.some(
      (o) =>
        settled.filing(o).route === "pctNationalPhase" &&
        !o.startsWith("WO.") &&
        !input.isClosedOnPCT(o, settled.offices) &&
        !(hasDirectFiling && input.isPlannedWithoutGrantOnPCT(o)),
    )
  ) {
    throw new FeeError("inconsistentDates", `grantDate ${input.grantDate} is before pctFilingDate ${input.pctFilingDate}`);
  }
  return settled;
}

/** Helper builders for planner vs deadlines RoutedFilingDatesInput adapters. */
export function plannerRoutedInput(args: {
  offices: string[];
  epGrantPath: EPGrantPath;
  filingRoute: FeeFilingRoute;
  officeRoutes: Record<string, FeeFilingRoute>;
  filingDate?: string;
  pctFilingDate?: string;
  priorityDate?: string;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  publicationDate?: string;
  grantDate?: string;
  renewalSchedules: Record<string, RenewalSchedule>;
  surface: FeePlanSurface;
  asOf: string;
  feeRules?: FeeRulesTable;
  epMembership: EPMembershipData;
}): RoutedFilingDatesInput {
  return {
    offices: args.offices,
    epGrantPath: args.epGrantPath,
    filingRoute: args.filingRoute,
    officeRoutes: args.officeRoutes,
    filingDate: args.filingDate,
    pctFilingDate: args.pctFilingDate,
    priorityDate: args.priorityDate,
    officeFilingDates: args.officeFilingDates,
    officePriorityDates: args.officePriorityDates,
    publicationDate: args.publicationDate,
    grantDate: args.grantDate,
    renewalSchedules: args.renewalSchedules,
    surface: args.surface,
    undatedFeesPricedOn: args.asOf,
    isPlannedWithoutGrantOnPCT: () => false,
    isClosedOnPCT: (office) => isClosedDirectPCT(office, "pctNationalPhase", args.feeRules),
    epMembership: args.epMembership,
  };
}

export function deadlinesRoutedInput(args: {
  offices: string[];
  epGrantPath: EPGrantPath;
  filingRoute: FeeFilingRoute;
  officeRoutes: Record<string, FeeFilingRoute>;
  filingDate?: string;
  pctFilingDate?: string;
  priorityDate?: string;
  officeFilingDates: Record<string, string>;
  officePriorityDates: Record<string, string>;
  publicationDate?: string;
  grantDate?: string;
  renewalSchedules: Record<string, RenewalSchedule>;
  surface: FeePlanSurface;
  epMembership: EPMembershipData;
}): RoutedFilingDatesInput {
  return {
    offices: args.offices,
    epGrantPath: args.epGrantPath,
    filingRoute: args.filingRoute,
    officeRoutes: args.officeRoutes,
    filingDate: args.filingDate,
    pctFilingDate: args.pctFilingDate,
    priorityDate: args.priorityDate,
    officeFilingDates: args.officeFilingDates,
    officePriorityDates: args.officePriorityDates,
    publicationDate: args.publicationDate,
    grantDate: args.grantDate,
    renewalSchedules: args.renewalSchedules,
    surface: args.surface,
    undatedFeesPricedOn: undefined,
    isPlannedWithoutGrantOnPCT: (office) => closedDirectPCTOffices.includes(office),
    isClosedOnPCT: (office, among) => plansEP(among) && closedDirectPCTOffices.includes(office),
    epMembership: args.epMembership,
  };
}

/** What `evaluateDeadlineRules` evaluates rules against, the same for both engines. */
export interface DeadlineRuleContext {
  filings: SettledFilings;
  pctISA?: string;
  asOf: string;
  /** `undefined`: no weekend and holiday adjustment. */
  holidayTable?: DeadlineHolidaysTable;
  disclosureDate?: string;
  disclosureKind: DisclosureKind;
  eventDates: Record<string, string>;
}
