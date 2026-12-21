// One route per EPC country: the conflict check, settled EP post-grant path, and the notes both reports
// carry when EPC countries are filed nationally next to EP.
// Port of PTFees Interface/EPCountryRoutes.swift and Impl/EPCountryRoutesImpl.swift.

import {
  allowsUnitaryPatent,
  type EPMembershipData,
  EXTENSION_VALIDATION_AGREEMENT_START_DATES,
  isExtensionOrValidationEligible,
  UNITARY_EFFECT_IN_ROMANIA_FROM,
  UNITARY_PATENT_FROM,
  unitaryPatentStatesForGrantDate,
} from "./epMembership.ts";
import { FeeError } from "./errors.ts";
import { FeeVariable } from "./feeEngine.ts";
import { closedDirectPCTOffices, resolveRoute } from "./feeRules.ts";
import { normalizeOffices } from "./offices.ts";
import type { EPGrantPath, FeeFilingRoute, FeePlanSurface, FeeSourceRegistry } from "./types.ts";

/** Default classic validation states used for undecided comparison when no explicit states are selected, aligned with `DE, FR, GB` (M2). */
export const defaultClassicComparisonStates: readonly string[] = ["DE", "FR", "GB"];

/** EP or its unitary effect is planned, so EPC countries have the choice between EP and a national filing. */
export function plansEP(offices: readonly string[]): boolean {
  return offices.includes("EP") || offices.includes("EP-UP");
}

/** Normalized state codes without the European patent itself. */
export function cleanEPStates(raw: readonly string[]): string[] {
  return normalizeOffices([...raw]).filter((s) => s !== "EP" && s !== "EP-UP");
}

/** States in which `path` validates the European patent nationally (empty when undecided). */
export function validationStatesOf(path: EPGrantPath): string[] {
  if ("unitaryPatent" in path) return cleanEPStates(path.unitaryPatent.additionalClassicStates);
  if ("classicValidation" in path) return cleanEPStates(path.classicValidation.states);
  return [];
}

/** Maps an EPO extension/validation state code to its `FeeVariable` flag in `fees/EP.json`. */
export function extensionValidationVariable(state: string): string | undefined {
  switch (state) {
    case "BA":
      return FeeVariable.epExtBA;
    case "GE":
      return FeeVariable.epValGE;
    case "KH":
      return FeeVariable.epValKH;
    case "LA":
      return FeeVariable.epValLA;
    case "MA":
      return FeeVariable.epValMA;
    case "TN":
      return FeeVariable.epValTN;
    default:
      return undefined;
  }
}

/**
 * Returns `true` unless `state` is an EPO extension/validation state whose bilateral agreement entered into force
 * strictly after `filingDate`.
 */
export function isEligibleEPState(
  state: string,
  filingDate: string | undefined,
  epMembership: EPMembershipData,
): boolean {
  if (!epMembership.extensionAndValidationStates.has(state)) return true;
  return isExtensionOrValidationEligible(state, filingDate);
}

/** Plain-language advisory notes for any extension/validation states in `states` ineligible for `filingDate`. */
export function ineligibleExtensionValidationNotes(
  states: readonly string[],
  filingDate: string | undefined,
  epMembership: EPMembershipData,
): string[] {
  if (filingDate === undefined || filingDate.length === 0) return [];
  const out: string[] = [];
  for (const state of states) {
    if (!epMembership.extensionAndValidationStates.has(state)) continue;
    if (isExtensionOrValidationEligible(state, filingDate)) continue;
    const startDate = Object.prototype.hasOwnProperty.call(EXTENSION_VALIDATION_AGREEMENT_START_DATES, state)
      ? EXTENSION_VALIDATION_AGREEMENT_START_DATES[state]
      : undefined;
    if (startDate === undefined) continue;
    const kind = state === "BA" ? "extension" : "validation";
    out.push(
      `EP ${kind} in ${state} is unavailable for filing date ${filingDate}: the EPO-${state} ${kind} agreement entered into force on ${startDate} (the European or PCT filing date must be on or after ${startDate}).`,
    );
  }
  return out;
}

/** The classic side of the comparison on `path` uses the default states, not states the user chose. */
export function usesDefaultClassicStates(path: EPGrantPath): boolean {
  if (!("classicValidation" in path)) return true;
  return validationStatesOf(path).length === 0;
}

/** "DE", "DE and FR", "DE, FR and IT". */
export function epList(codes: readonly string[]): string {
  if (codes.length <= 1) return codes[0] ?? "";
  return `${codes.slice(0, -1).join(", ")} and ${codes[codes.length - 1]}`;
}

/** Why there is no unitary patent; `undefined` when it is possible. */
export function noUnitaryPatentNote(grantDate: string | undefined): string | undefined {
  if (grantDate === undefined || allowsUnitaryPatent(grantDate)) return undefined;
  return `There is no unitary patent in this plan: the grant date ${grantDate} is before ${UNITARY_PATENT_FROM}, and unitary effect can be requested only for a European patent granted on or after that date (Reg. (EU) No 1257/2012 Art. 18(6)). Only validation state by state is possible.`;
}

function epStatesControl(surface: FeePlanSurface): string {
  switch (surface) {
    case "cli":
      return "--ep-states";
    case "mcp":
      return "epStates";
    case "app":
      return "Via EP";
  }
}

function decidePathControl(surface: FeePlanSurface): string {
  switch (surface) {
    case "cli":
      return "Set --ep-path to classic or up to plan them.";
    case "mcp":
      return "Set epGrantPath to classic or up to plan them.";
    case "app":
      return "Choose an EPO Post-Grant Path to plan them.";
  }
}

function addStatesToUnitaryPatentControl(surface: FeePlanSurface): string {
  const start = "EP-UP is listed, so the unitary patent is planned; ";
  switch (surface) {
    case "cli":
      return `${start}set --ep-path to up to add states outside it.`;
    case "mcp":
      return `${start}set epGrantPath to up to add states outside it.`;
    case "app":
      return `${start}choose UP + Validation to add states outside it.`;
  }
}

function classicPathHint(surface: FeePlanSurface): string {
  switch (surface) {
    case "cli":
      return ", with --ep-path classic";
    case "mcp":
      return ", with epGrantPath classic";
    case "app":
      return ", with Classic Validation";
  }
}

function moveToEP(surface: FeePlanSurface, office: string): string {
  switch (surface) {
    case "cli":
      return `remove ${office} from --offices and add it to --ep-states`;
    case "mcp":
      return `remove ${office} from offices and add it to epStates`;
    case "app":
      return `set ${office} to Via EP under EPO Post-Grant Path`;
  }
}

function conflictText(surface: FeePlanSurface, office: string, closedOnPCT: boolean): string {
  if (surface === "app") {
    return `${office} is both a national filing and validated via EP. Choose one under EPO Post-Grant Path: National filing or Via EP.`;
  }
  const [offices, states, direct] =
    surface === "cli"
      ? ["--offices", "--ep-states", `--office-route ${office}=direct`]
      : ["offices", "epStates", `officeRoutes {"${office}": "direct"}`];
  const start = `${office} is both a national filing (${offices}) and validated via EP (${states}). Choose one: `;
  if (closedOnPCT) {
    return `${start}remove ${office} from ${offices} to cover it via EP, or, to file nationally, remove it from ${states} and file directly (${direct}), because ${office} has no direct PCT national phase.`;
  }
  return `${start}remove ${office} from ${states} to file nationally, or from ${offices} to cover it via EP.`;
}

/** Countries listed both as an office (national filing) and as a state covered via EP, in office order. */
export function epConflicts(offices: readonly string[], epStates: readonly string[]): string[] {
  const norm = normalizeOffices([...offices]);
  if (!plansEP(norm)) return [];
  const viaEP = new Set(cleanEPStates(epStates));
  return norm.filter((o) => viaEP.has(o));
}

export function epConflictMessage(
  conflicts: readonly string[],
  closedOnPCT: ReadonlySet<string>,
  surface: FeePlanSurface,
): string {
  return conflicts.map((office) => conflictText(surface, office, closedOnPCT.has(office))).join(" ");
}

/**
 * Throws `FeeError("routeConflict", ...)` for a country in both lists, and for an `epStates` code that is not an EPC
 * contracting, extension or validation state. Does nothing unless EP or EP-UP is listed.
 */
export function checkEPCountryRoutes(args: {
  offices: readonly string[];
  epStates: readonly string[];
  filingRoute: FeeFilingRoute;
  officeRoutes: Record<string, FeeFilingRoute>;
  surface: FeePlanSurface;
  epMembership: EPMembershipData;
}): void {
  const norm = normalizeOffices([...args.offices]);
  if (!plansEP(norm)) return;
  const states = cleanEPStates(args.epStates);
  const unknown = states.filter(
    (s) => !args.epMembership.contractingStates.has(s) && !args.epMembership.extensionAndValidationStates.has(s),
  );
  if (unknown.length > 0) {
    const isOne = unknown.length === 1;
    const hint = unknown.includes("UK") ? " The code of the United Kingdom is GB." : "";
    throw new FeeError(
      "routeConflict",
      `${epList(unknown)} (${epStatesControl(args.surface)}) ${
        isOne
          ? "is not an EPC contracting, extension or validation state"
          : "are not EPC contracting, extension or validation states"
      }, so ${isOne ? "it" : "they"} cannot be validated via EP.${hint}`,
    );
  }
  const both = epConflicts(args.offices, args.epStates);
  if (both.length > 0) {
    const closed = new Set(
      both.filter(
        (office) =>
          closedDirectPCTOffices.includes(office) &&
          resolveRoute(office, args.filingRoute, args.officeRoutes) === "pctNationalPhase",
      ),
    );
    throw new FeeError("routeConflict", epConflictMessage(both, closed, args.surface));
  }
}

/** Says that `epStates` are not used because the post-grant path is undecided; `undefined` without any or without EP. */
export function unusedEPStatesNote(args: {
  offices: readonly string[];
  epStates: readonly string[];
  grantDate?: string;
  surface: FeePlanSurface;
}): string | undefined {
  const unused = cleanEPStates(args.epStates);
  const norm = normalizeOffices([...args.offices]);
  if (unused.length === 0 || !plansEP(norm)) return undefined;
  const plansUnitaryPatent = norm.includes("EP-UP") && allowsUnitaryPatent(args.grantDate);
  return `The EP states ${unused.join(", ")} (${epStatesControl(args.surface)}) have no effect while the post-grant path is undecided. ${
    plansUnitaryPatent ? addStatesToUnitaryPatentControl(args.surface) : decidePathControl(args.surface)
  }`;
}

/** EPC states of the fee-source registry, split by participation in the Unitary Patent. */
export class EPCMembership {
  readonly unitary: string[];
  readonly nonUnitary: string[];
  private readonly officesWithFees?: Set<string>;

  constructor(registry: FeeSourceRegistry | undefined, epMembership: EPMembershipData) {
    const states = (registry?.sources ?? []).filter((s) => s.office !== "EP" && s.office !== "EP-UP");
    const up = states
      .filter((s) => s.upParticipating)
      .map((s) => s.office)
      .sort();
    const other = states
      .filter((s) => s.epMember && !s.upParticipating)
      .map((s) => s.office)
      .sort();
    const fallbackUP = [...epMembership.unitaryPatentStates].sort();
    const fallbackNonUP = [...epMembership.contractingStates]
      .filter((s) => !epMembership.unitaryPatentStates.has(s))
      .sort();
    this.unitary = up.length === 0 ? fallbackUP : up;
    this.nonUnitary = other.length === 0 ? fallbackNonUP : other;
    this.officesWithFees = registry ? new Set(registry.sources.map((s) => s.office)) : undefined;
  }

  withoutFees(states: readonly string[]): string[] {
    if (!this.officesWithFees) return [];
    return states.filter((s) => !this.officesWithFees!.has(s));
  }

  contains(office: string): boolean {
    return this.unitary.includes(office) || this.nonUnitary.includes(office);
  }

  get defaultClassicStates(): string[] {
    const defaults = defaultClassicComparisonStates.filter((s) => this.contains(s));
    return defaults.length === 0 ? this.unitary : defaults;
  }
}

/**
 * The post-grant path as both engines plan it: the Unitary Patent covers its participating states, so a state given for
 * validation beside it is planned only when it stays outside. A patent granted before `UNITARY_PATENT_FROM` has no
 * unitary effect, so all its states are validated.
 */
export class EPSettledPath {
  readonly path: EPGrantPath;
  readonly includesUnitaryPatent: boolean;
  readonly allowsUnitaryPatent: boolean;
  readonly dropsUnitaryPatent: boolean;
  readonly coveredByUnitaryPatent: string[];
  readonly keepsRomania: boolean;

  constructor(
    given: EPGrantPath,
    offices: readonly string[],
    grantDate: string | undefined,
    epMembership: EPMembershipData,
  ) {
    const states = validationStatesOf(given);
    const activeUP = unitaryPatentStatesForGrantDate(epMembership, grantDate);
    const covered = states.filter((s) => activeUP.has(s));
    const others = states.filter((s) => !covered.includes(s));
    const isListed = offices.includes("EP-UP");
    this.allowsUnitaryPatent = allowsUnitaryPatent(grantDate);
    if (!this.allowsUnitaryPatent) {
      let isChosenOrOpen = true;
      if ("unitaryPatent" in given) {
        this.path = { classicValidation: { states } };
      } else if ("undecided" in given) {
        this.path = { undecided: {} };
      } else {
        this.path = given;
        isChosenOrOpen = isListed;
      }
      this.dropsUnitaryPatent = isChosenOrOpen;
      this.includesUnitaryPatent = false;
      this.coveredByUnitaryPatent = [];
      this.keepsRomania = false;
      return;
    }
    this.dropsUnitaryPatent = false;
    if ("unitaryPatent" in given) {
      this.includesUnitaryPatent = true;
      this.path = { unitaryPatent: { additionalClassicStates: others } };
    } else if ("undecided" in given && isListed) {
      this.includesUnitaryPatent = true;
      this.path = { unitaryPatent: { additionalClassicStates: [] } };
    } else if ("classicValidation" in given && isListed) {
      this.includesUnitaryPatent = true;
      this.path =
        others.length === 0
          ? { unitaryPatent: { additionalClassicStates: [] } }
          : { classicValidation: { states: others } };
    } else {
      this.path = given;
      this.includesUnitaryPatent = false;
      this.coveredByUnitaryPatent = [];
      this.keepsRomania = false;
      return;
    }
    this.coveredByUnitaryPatent = covered;
    this.keepsRomania = others.includes("RO");
  }

  /** The `ep_grant_path` values of the deadline rules that apply. */
  get deadlineRulePaths(): Set<string> {
    if ("undecided" in this.path) {
      return new Set([this.allowsUnitaryPatent ? "undecided" : "classic"]);
    }
    if ("unitaryPatent" in this.path) {
      return this.path.unitaryPatent.additionalClassicStates.length === 0
        ? new Set(["up"])
        : new Set(["up", "classic"]);
    }
    return this.includesUnitaryPatent ? new Set(["up", "classic"]) : new Set(["classic"]);
  }
}

/** The EPC countries listed as offices next to EP, and what the reports say about them. */
export class EPCountryStrategy {
  readonly membership: EPCMembership;
  readonly nationalFilings: string[];
  readonly closedOnPCT: string[];
  private readonly settled: EPSettledPath;
  private readonly grantDate?: string;
  private readonly epFilingDate?: string;
  private readonly surface: FeePlanSurface;
  private readonly epMembership: EPMembershipData;

  private constructor(
    membership: EPCMembership,
    nationalFilings: string[],
    closedOnPCT: string[],
    settled: EPSettledPath,
    grantDate: string | undefined,
    epFilingDate: string | undefined,
    surface: FeePlanSurface,
    epMembership: EPMembershipData,
  ) {
    this.membership = membership;
    this.nationalFilings = nationalFilings;
    this.closedOnPCT = closedOnPCT;
    this.settled = settled;
    this.grantDate = grantDate;
    this.epFilingDate = epFilingDate;
    this.surface = surface;
    this.epMembership = epMembership;
  }

  static create(args: {
    offices: readonly string[];
    epPath: EPSettledPath;
    grantDate?: string;
    epFilingDate?: string;
    surface: FeePlanSurface;
    registry?: FeeSourceRegistry;
    epMembership: EPMembershipData;
    isClosedOnPCT: (office: string) => boolean;
  }): EPCountryStrategy | undefined {
    if (!plansEP(args.offices)) return undefined;
    const epc = new EPCMembership(args.registry, args.epMembership);
    const countries = args.offices.filter((o) => epc.contains(o));
    return new EPCountryStrategy(
      epc,
      countries.filter((o) => !args.isClosedOnPCT(o)),
      countries.filter((o) => args.isClosedOnPCT(o)),
      args.epPath,
      args.grantDate,
      args.epFilingDate,
      args.surface,
      args.epMembership,
    );
  }

  private get path(): EPGrantPath {
    return this.settled.path;
  }

  private get includesUnitaryPatent(): boolean {
    return this.settled.includesUnitaryPatent;
  }

  get defaultClassicStates(): string[] {
    return this.membership.defaultClassicStates.filter((s) => !this.nationalFilings.includes(s));
  }

  get notes(): string[] {
    const notes: string[] = [];
    if (this.nationalFilings.length > 0) {
      notes.push(`${this.europeanPatent}. National filings alongside EP: ${this.nationalFilings.join(", ")}.`);
      const activeUP = unitaryPatentStatesForGrantDate(this.epMembership, this.grantDate);
      const overlap = this.nationalFilings.filter((o) => activeUP.has(o));
      if (this.includesUnitaryPatent && overlap.length > 0) {
        const list = epList(overlap);
        notes.push(
          `The unitary patent also covers ${list}, where this plan has ${
            overlap.length === 1 ? "a national filing" : "national filings"
          }. Coverage overlaps in ${list}.`,
        );
      }
      if (this.grantDate !== undefined) {
        const list = epList(this.nationalFilings);
        notes.push(
          `The one grant date ${this.grantDate} is used for EP and for the national filings in ${list}. A national patent has its own grant date, so dates and fees in ${list} that depend on the grant can differ.`,
        );
      }
    }
    notes.push(...this.unitaryPatentStatesNotes);
    const missing = this.statesWithoutFeesNote;
    if (missing !== undefined) notes.push(missing);
    const assumed = this.assumedStatesNote;
    if (assumed !== undefined) notes.push(assumed);
    notes.push(
      ...ineligibleExtensionValidationNotes(validationStatesOf(this.path), this.epFilingDate, this.epMembership),
    );
    for (const office of this.closedOnPCT) notes.push(this.closedRouteNote(office));
    return notes;
  }

  get comparisonNotes(): string[] {
    if (!usesDefaultClassicStates(this.path)) {
      const missing = this.membership.withoutFees(validationStatesOf(this.path));
      if (missing.length === 0) return [];
      return [`The classic validation total leaves out ${epList(missing)}, for which pt has no fees.`];
    }
    const all = this.membership.defaultClassicStates;
    const left = all.filter((s) => this.nationalFilings.includes(s));
    if (left.length === 0) return [];
    if (left.length === all.length) {
      return [
        `There is no classic validation total: the states compared by default (${all.join(", ")}) are all national filings in this plan.`,
      ];
    }
    const list = epList(left);
    const activeUP = unitaryPatentStatesForGrantDate(this.epMembership, this.grantDate);
    const upLeft = left.filter((s) => activeUP.has(s));
    const unitary =
      this.settled.allowsUnitaryPatent && upLeft.length > 0
        ? ` The unitary patent total still covers ${epList(upLeft)}.`
        : "";
    return [`The classic validation total leaves out ${list}, filed nationally in this plan.${unitary}`];
  }

  private get europeanPatent(): string {
    const states = validationStatesOf(this.path);
    if (this.includesUnitaryPatent) return `EP: ${["unitary patent", ...states].join(", ")}`;
    if ("undecided" in this.path) {
      return this.settled.allowsUnitaryPatent
        ? "EP patent after grant: unitary patent or country-by-country validation not chosen yet"
        : "EP patent after grant: validation states not chosen yet";
    }
    if (states.length > 0) return `EP: ${states.join(", ")}`;
    const assumed = this.defaultClassicStates;
    return `EP: states not chosen${assumed.length === 0 ? "" : ` (${assumed.join(", ")} assumed)`}`;
  }

  private get unitaryPatentStatesNotes(): string[] {
    if (this.settled.dropsUnitaryPatent) {
      const note = noUnitaryPatentNote(this.grantDate);
      return note !== undefined ? [note] : [];
    }
    const notes: string[] = [];
    const covered = this.settled.coveredByUnitaryPatent;
    if (covered.length > 0) {
      notes.push(
        `The unitary patent covers ${epList(covered)}; no separate validation or renewal fees are planned there.`,
      );
    }
    if (this.settled.keepsRomania && this.grantDate !== undefined) {
      notes.push(
        `The unitary patent covers RO only when unitary effect is registered on or after ${UNITARY_EFFECT_IN_ROMANIA_FROM}. The grant date ${this.grantDate} is earlier, so RO is planned as a separate validation. If registration was on or after that date, remove RO (${epStatesControl(this.surface)}).`,
      );
    }
    return notes;
  }

  private get statesWithoutFeesNote(): string | undefined {
    if (this.grantDate === undefined) return undefined;
    const missing = this.membership.withoutFees(validationStatesOf(this.path));
    if (missing.length === 0) return undefined;
    return `pt has no fees for ${epList(missing)}; ${missing.length === 1 ? "its" : "their"} validation and renewal fees and renewal dates are missing from this plan.`;
  }

  private get assumedStatesNote(): string | undefined {
    if (this.grantDate === undefined || !("classicValidation" in this.path) || !usesDefaultClassicStates(this.path)) {
      return undefined;
    }
    const start = `No EP validation states are given (${epStatesControl(this.surface)}). `;
    const assumed = this.defaultClassicStates;
    if (assumed.length === 0) {
      return `${start}The states assumed by default (${this.membership.defaultClassicStates.join(", ")}) are all national filings in this plan, so no state is planned via EP.`;
    }
    return `${start}The deadlines assume ${assumed.join(", ")}; the fee plan has no fees for them until you give the states.`;
  }

  private closedRouteNote(office: string): string {
    if (
      this.includesUnitaryPatent &&
      unitaryPatentStatesForGrantDate(this.epMembership, this.grantDate).has(office)
    ) {
      return `${office} has no direct PCT national phase; the unitary patent covers ${office}.`;
    }
    const pathHint = "undecided" in this.path ? classicPathHint(this.surface) : "";
    return `To cover ${office}, use via EP: ${moveToEP(this.surface, office)}${pathHint}.`;
  }
}
