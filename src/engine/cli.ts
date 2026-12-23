// `pt fees deadlines` / `pt fees plan` / `pt fees dates resolve` / `pt fees compare` / `pt fees coverage`
// argument parsing & execution. Port of PTCLI FeesPlanningCommand.swift, FeesPlanningHelpers.swift,
// FeesPlanningParityCommands.swift, FeesPlanningParityHelpers.swift, and FeesPlanningParityInfoCommands.swift.

import {
  buildEmailBlurb,
  parseBlurbLength,
  parseBlurbTemplate,
  type BlurbLength,
  type BlurbTemplate,
  type GeneratedBlurb,
} from "./blurbs.ts";
import { parseAttorneyOverrides, parseTranslationRateOverrides } from "./attorneyMath.ts";
import { isDate, todayLocal } from "./dates.ts";
import {
  DateSpecParseError,
  parseDateExpression,
  resolveDateExpressions,
  type DateSpec,
  type ProjectDateKey,
} from "./dateSpec.ts";
import { checkEPCountryRoutes, unusedEPStatesNote } from "./epCountryRoutes.ts";
import { buildEPMembership } from "./epMembership.ts";
import {
  computeEPRouteEstimates,
  epFallbackRouteEstimates,
  evaluateEPPathGuidance,
} from "./epPathGuidance.ts";
import { FeeError } from "./errors.ts";
import { FeeVariable } from "./feeEngine.ts";
import { officePresetMenuLabel, parseOfficePreset } from "./feeRules.ts";
import { fxProblems } from "./fx.ts";
import { defaultDTStampUTC, isValidDTStampUTC, parseAlarmDays, renderDeadlinesICS } from "./ics.ts";
import { detectLegalCliffs } from "./legalCliffs.ts";
import { buildCoverageReport, type FeesCoverageReport, type WorldMapAtlas } from "./mapCoverage.ts";
import {
  compareScenarios,
  DEFAULT_EP_STATES,
  reconcileEPStatesWithOfficesList,
  type FeesScenarioBundleSpec,
  type FeesScenarioComparisonRow,
} from "./scenarios.ts";
import { computeDeadlines, planFees } from "./service.ts";
import {
  buildSummary,
  parseOpenItemsJSON,
  parseSummaryFormat,
  parseSummaryTopic,
  SUMMARY_TOPICS,
  type SummaryFormat,
  type SummaryOpenItem,
  type SummaryOutput,
  type SummaryTopic,
} from "./summaries.ts";
import {
  applyWhatIfShift,
  buildWhatIfDiff,
  formatWhatIfDiffMarkdown,
  parseTimelineDragSnap,
  parseWhatIfShift,
  TimelineScrubSession,
  type TimelineDragSnap,
  type WhatIfDateShift,
  type WhatIfDiff,
} from "./timelineScrub.ts";
import type {
  DisclosureKind,
  EngineData,
  EPGrantPath,
  EPRouteOptionEstimate,
  FeeFilingRoute,
  FeeLifecycleStage,
  FeePhase,
  FeePlannerReport,
  FXRate,
  PresetsTable,
  ProjectDeadlinesParams,
  ProjectDeadlinesReport,
  UnifiedEntityTier,
  UnifiedFeePlanParams,
} from "./types.ts";

export type CLIKind = "deadlines" | "plan";

/** Thrown for anything the Swift CLI rejects with exit code 2 before calling the service. */
export class CLIUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CLIUsageError";
  }
}

/** The CanonicalJSON `VersionedEnvelope` the CLI prints with `--json`. */
export interface VersionedEnvelope<T> {
  schema: { major: number; minor: number };
  payload: T;
}

export const DEADLINES_USAGE =
  "usage: pt fees deadlines (--offices US,CA,EP | --preset SLUG) [--entity standard|small|micro] " +
  "[--entity-override OFFICE=ENTITY[,...]] [--route direct|pct-npe] [--office-route US=direct,EP=pct-npe] " +
  "[--isa US|EP|CA|JP] [--disclosure EXPR] [--disclosure-kind existing|planned] [--priority EXPR] " +
  "[--office-priority CA=YYYY-MM-DD[,...]] [--filed EXPR] [--office-filing CA=YYYY-MM-DD[,...]] [--pct-filed EXPR] " +
  "[--published YYYY-MM-DD] [--granted EXPR] [--ep-path undecided|up|classic] [--ep-states DE,FR,GB] " +
  "[--claims N] [--fx-to CAD] [--fx-rate USD=1.38,EUR=1.50] [--as-of YYYY-MM-DD] [--adjust-holidays] [--json]";

export const PLAN_USAGE =
  "usage: pt fees plan (--offices US,CA,EP | --preset SLUG) [--entity standard|small|micro] " +
  "[--entity-override OFFICE=ENTITY[,...]] [--route direct|pct-npe] [--office-route US=direct,EP=pct-npe] " +
  "[--isa US|EP|CA|JP] [--claims N] [--independent N] [--mdc [N]] [--paper] [--non-docx] [--search-requested] " +
  "[--pages N] [--sheets N] [--priority EXPR] [--filed EXPR] [--office-filing CA=YYYY-MM-DD[,...]] " +
  "[--office-priority CA=YYYY-MM-DD[,...]] [--pct-filed EXPR] [--granted EXPR] [--ep-path undecided|up|classic] " +
  "[--ep-states DE,FR,GB] [--phases preGrant,postGrant] " +
  "[--stages firstFiling,nationalPhase,examination,grant,maintenance] [--years 1-5|2,3,4] [--exclude ID,...] " +
  "[--include-attorney] [--include-translation] [--attorney-override US:filing=4500,exam=2500:USD] " +
  "[--translation-rate JP=0.28:USD] [--words N] [--claims-words N] " +
  "[--fx-to CAD] [--fx-rate USD=1.38,...] [--as-of YYYY-MM-DD] [--adjust-holidays] [--json]";

export const DATES_RESOLVE_USAGE =
  "usage: pt fees dates resolve [--disclosure EXPR] [--priority EXPR] [--filed EXPR] [--pct-filed EXPR] " +
  "[--granted EXPR] [--as-of YYYY-MM-DD] [--json]";

export const COMPARE_USAGE =
  'usage: pt fees compare [--bundle "Name=US,CA,EP"]... [--presets north-america,ip5,europe] [--preset SLUG]... ' +
  "[--entity standard|small|micro] [--route direct|pct-npe] [--isa US|EP|CA|JP] " +
  "[--claims N] [--independent N] [--priority EXPR] [--filed EXPR] [--pct-filed EXPR] [--granted EXPR] " +
  "[--ep-path undecided|up|classic] [--ep-states DE,FR,GB] [--stages ...] [--years 1-5] " +
  "[--include-attorney] [--include-translation] [--attorney-override US:filing=4500,exam=2500:USD] " +
  "[--translation-rate JP=0.28:USD] [--words N] [--claims-words N] " +
  "[--fx-to CAD] [--fx-rate USD=1.38,...] [--as-of YYYY-MM-DD] [--adjust-holidays] [--json]";

export const COVERAGE_USAGE =
  "usage: pt fees coverage (--offices US,EP,EP-UP,EA | --preset SLUG) [--ep-states DE,FR,GB] " +
  "[--granted YYYY-MM-DD] [--json]";

interface ParsedArgs {
  positional: string[];
  values: Record<string, string>;
  repeated: Record<string, string[]>;
  optionalInts: Record<string, number>;
  flags: Set<string>;
}

/** Swift `Int(String)`: optional sign then ASCII digits only. */
function swiftInt(raw: string): number | undefined {
  if (!/^[+-]?[0-9]+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

function parsePlanningArgs(
  args: string[],
  valueOptions: Set<string>,
  repeatable: Set<string>,
  optionalInt: Set<string>,
  flagOptions: Set<string>,
): ParsedArgs | undefined {
  const parsed: ParsedArgs = { positional: [], values: {}, repeated: {}, optionalInts: {}, flags: new Set() };
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg.startsWith("-") && arg !== "-") {
      if (flagOptions.has(arg)) {
        parsed.flags.add(arg);
        i += 1;
      } else if (optionalInt.has(arg)) {
        if (i + 1 < args.length) {
          const next = args[i + 1];
          const n = swiftInt(next);
          if (n !== undefined) {
            if (n < 0) return undefined;
            parsed.optionalInts[arg] = n;
            i += 2;
          } else if (!next.startsWith("-")) {
            return undefined;
          } else {
            parsed.optionalInts[arg] = 1;
            i += 1;
          }
        } else {
          parsed.optionalInts[arg] = 1;
          i += 1;
        }
      } else if (repeatable.has(arg)) {
        if (i + 1 >= args.length) return undefined;
        (parsed.repeated[arg] ??= []).push(args[i + 1]);
        i += 2;
      } else if (valueOptions.has(arg)) {
        if (i + 1 >= args.length) return undefined;
        parsed.values[arg] = args[i + 1];
        i += 2;
      } else {
        return undefined;
      }
    } else {
      parsed.positional.push(arg);
      i += 1;
    }
  }
  return parsed;
}

export function splitCSV(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function splitKV(item: string): [string, string] | undefined {
  const idx = item.indexOf("=");
  if (idx < 0) return undefined;
  return [item.slice(0, idx), item.slice(idx + 1)];
}

function parseKeyed<T>(
  rawItems: string[],
  flag: string,
  usage: string,
  prefix: string,
  value: (raw: string) => T | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const raw of rawItems) {
    const entries = splitCSV(raw);
    if (entries.length === 0) throw new CLIUsageError(`${prefix}: invalid ${flag} '${raw}' (use ${usage}[,...])`);
    for (const item of entries) {
      const kv = splitKV(item);
      const office = kv?.[0].trim().toUpperCase() ?? "";
      const v = kv === undefined ? undefined : value(kv[1].trim());
      if (kv === undefined || office.length === 0 || v === undefined) {
        throw new CLIUsageError(`${prefix}: invalid ${flag} '${item}' (use ${usage})`);
      }
      out[office] = v;
    }
  }
  return out;
}

export function parseTier(raw: string): UnifiedEntityTier | undefined {
  const t = raw.trim().toLowerCase();
  return t === "standard" || t === "small" || t === "micro" ? t : undefined;
}

export function parseFilingRoute(raw: string | undefined): FeeFilingRoute | undefined {
  if (raw === undefined) return "direct";
  switch (raw.trim().toLowerCase()) {
    case "":
    case "direct":
      return "direct";
    case "pct-npe":
    case "pct_npe":
    case "pctnpe":
    case "pctnationalphase":
    case "pct-national-phase":
    case "pct":
      return "pctNationalPhase";
    default:
      return undefined;
  }
}

export function parseISA(raw: string | undefined): string | undefined {
  const t = raw?.trim().toUpperCase();
  return t === undefined || t.length === 0 ? undefined : t;
}

export function parseDisclosureKind(raw: string): DisclosureKind | undefined {
  const t = raw.trim().toLowerCase();
  return t === "existing" || t === "planned" ? t : undefined;
}

export function parseEPPath(raw: string | undefined, statesRaw: string | undefined): EPGrantPath | undefined {
  const states = statesRaw === undefined ? [] : splitCSV(statesRaw);
  switch ((raw ?? "undecided").trim().toLowerCase()) {
    case "undecided":
      return { undecided: {} };
    case "up":
    case "unitary":
    case "unitarypatent":
      return { unitaryPatent: { additionalClassicStates: states } };
    case "classic":
    case "classicvalidation":
      return { classicValidation: { states } };
    default:
      return undefined;
  }
}

export function parsePhases(raw: string | undefined): FeePhase[] | undefined {
  if (raw === undefined) return ["preGrant", "postGrant"];
  const out: FeePhase[] = [];
  for (const token of splitCSV(raw)) {
    switch (token.toLowerCase()) {
      case "pregrant":
      case "pre-grant":
      case "pre":
        out.push("preGrant");
        break;
      case "postgrant":
      case "post-grant":
      case "post":
        out.push("postGrant");
        break;
      default:
        return undefined;
    }
  }
  return out.length === 0 ? undefined : out;
}

const STAGE_RAW: readonly FeeLifecycleStage[] = [
  "firstFiling",
  "nationalPhase",
  "examination",
  "grant",
  "maintenance",
  "postGrantRemedy",
];

export function parseStageToken(raw: string): FeeLifecycleStage | undefined {
  const clean = raw.trim();
  if ((STAGE_RAW as readonly string[]).includes(clean)) return clean as FeeLifecycleStage;
  switch (clean.toLowerCase().replaceAll("-", "").replaceAll("_", "")) {
    case "firstfiling":
      return "firstFiling";
    case "nationalphase":
      return "nationalPhase";
    case "examination":
    case "exam":
      return "examination";
    case "grant":
      return "grant";
    case "maintenance":
    case "renewals":
    case "renewal":
      return "maintenance";
    case "postgrantremedy":
      return "postGrantRemedy";
    default:
      return undefined;
  }
}

/** `null` = invalid; `undefined` = not given. */
function parseStages(raw: string | undefined): FeeLifecycleStage[] | undefined | null {
  if (raw === undefined) return undefined;
  const tokens = splitCSV(raw);
  if (tokens.length === 0) return null;
  const out: FeeLifecycleStage[] = [];
  for (const token of tokens) {
    const stage = parseStageToken(token);
    if (stage === undefined) return null;
    if (!out.includes(stage)) out.push(stage);
  }
  return out;
}

/** `null` = invalid; `undefined` = not given. */
function parseYears(raw: string | undefined): number[] | undefined | null {
  if (raw === undefined) return undefined;
  const years: number[] = [];
  for (const token of splitCSV(raw)) {
    const bounds = token.split("-");
    if (bounds.length === 2) {
      const lo = swiftInt(bounds[0]);
      const hi = swiftInt(bounds[1]);
      if (lo !== undefined && hi !== undefined && lo >= 1 && lo <= 25 && hi >= lo && hi <= 25) {
        for (let y = lo; y <= hi; y++) years.push(y);
        continue;
      }
      return null;
    }
    const y = bounds.length === 1 ? swiftInt(token) : undefined;
    if (y !== undefined && y >= 1 && y <= 25) years.push(y);
    else return null;
  }
  return years.length === 0 ? null : years;
}

function resolveFXRates(
  rawRateList: string | undefined,
  targetCurrency: string,
  asOf: string,
  prefix: string,
): Record<string, FXRate> {
  const rates: Record<string, FXRate> = {};
  if (rawRateList === undefined) return rates;
  for (const item of splitCSV(rawRateList)) {
    const kv = splitKV(item);
    if (kv === undefined) throw new CLIUsageError(`${prefix}: invalid --fx-rate '${item}' (use USD=1.38 or USD/CAD=1.38)`);
    const pairText = kv[0].trim().toUpperCase();
    const slash = pairText.indexOf("/");
    const base = slash < 0 ? pairText : pairText.slice(0, slash);
    const quote = slash < 0 ? targetCurrency : pairText.slice(slash + 1);
    const fx: FXRate = { source: "manual", base, quote, rate: kv[1].trim(), rateDate: asOf, kind: "manual" };
    const probs = fxProblems(fx);
    if (probs.length > 0) throw new CLIUsageError(`${prefix}: invalid FX rate '${item}': ${probs.join("; ")}`);
    rates[`${base}/${quote}`] = fx;
  }
  return rates;
}

function resolveOfficesFromArgs(
  rawOffices: string | undefined,
  rawPresets: string[],
  presets: PresetsTable | undefined,
  prefix: string,
): { offices: string[]; usedPreset: boolean } {
  const offices: string[] = [];
  const seen = new Set<string>();
  const append = (code: string) => {
    const clean = code.trim().toUpperCase();
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      offices.push(clean);
    }
  };
  let usedPreset = false;
  for (const rawPreset of rawPresets) {
    for (const token of splitCSV(rawPreset)) {
      const preset = parseOfficePreset(token, presets);
      if (!preset) {
        const valid = (presets?.officePresets ?? []).map((p) => p.id).join(", ");
        throw new CLIUsageError(`${prefix}: unknown --preset '${token}' (supported: ${valid})`);
      }
      usedPreset = true;
      for (const off of preset.offices) append(off);
    }
  }
  if (rawOffices !== undefined) {
    for (const off of splitCSV(rawOffices)) append(off);
  }
  if (offices.length === 0) {
    throw new CLIUsageError(`${prefix}: at least one office code is required (provide --offices or --preset)`);
  }
  return { offices, usedPreset };
}

function resolveCLIDates(
  raw: { disclosure?: string; priority?: string; filed?: string; pctFiled?: string; granted?: string },
  asOf: string,
  prefix: string,
): { disclosure?: string; priority?: string; filed?: string; pctFiled?: string; granted?: string } {
  if (!isDate(asOf)) {
    throw new CLIUsageError(`${prefix}: --as-of '${asOf}' must be YYYY-MM-DD`);
  }
  const exprs: Partial<Record<ProjectDateKey, string>> = {};
  if (raw.disclosure !== undefined) exprs.disclosure = raw.disclosure;
  if (raw.priority !== undefined) exprs.priority = raw.priority;
  if (raw.filed !== undefined) exprs.filing = raw.filed;
  if (raw.pctFiled !== undefined) exprs.pctFiling = raw.pctFiled;
  if (raw.granted !== undefined) exprs.grant = raw.granted;
  if (Object.keys(exprs).length === 0) return {};
  try {
    const resolved = resolveDateExpressions(exprs, asOf);
    return {
      disclosure: resolved.disclosure,
      priority: resolved.priority,
      filed: resolved.filing,
      pctFiled: resolved.pctFiling,
      granted: resolved.grant,
    };
  } catch (err) {
    if (err instanceof DateSpecParseError) {
      throw new CLIUsageError(`${prefix}: ${err.message}`);
    }
    throw new CLIUsageError(`${prefix}: invalid date expression`);
  }
}

const COMMON_VALUE_OPTS = [
  "--offices",
  "--entity",
  "--route",
  "--isa",
  "--priority",
  "--filed",
  "--pct-filed",
  "--granted",
  "--ep-path",
  "--ep-states",
  "--claims",
  "--fx-to",
  "--fx-rate",
  "--as-of",
];
const COMMON_REPEATABLE = ["--preset", "--entity-override", "--office-filing", "--office-priority", "--office-route"];

function commonMaps(parsed: ParsedArgs, prefix: string) {
  const entityOverrides = parseKeyed(parsed.repeated["--entity-override"] ?? [], "--entity-override", "OFFICE=ENTITY", prefix, (v) =>
    v.length === 0 ? undefined : v.toLowerCase(),
  );
  const officeFilingDates = parseKeyed(parsed.repeated["--office-filing"] ?? [], "--office-filing", "OFFICE=YYYY-MM-DD", prefix, (v) =>
    v.length === 0 ? undefined : v,
  );
  const officePriorityDates = parseKeyed(parsed.repeated["--office-priority"] ?? [], "--office-priority", "OFFICE=YYYY-MM-DD", prefix, (v) =>
    v.length === 0 ? undefined : v,
  );
  const officeRoutes = parseKeyed(parsed.repeated["--office-route"] ?? [], "--office-route", "OFFICE=direct|pct-npe", prefix, (v) =>
    v.length === 0 ? undefined : parseFilingRoute(v),
  );
  return { entityOverrides, officeFilingDates, officePriorityDates, officeRoutes };
}

function parseCLIInternal(
  kind: CLIKind,
  args: string[],
  today: string | undefined,
  data: EngineData | undefined,
): { params: ProjectDeadlinesParams | UnifiedFeePlanParams; unusedEPStates: string[] } {
  const prefix = `pt fees ${kind}`;
  const usage = kind === "plan" ? PLAN_USAGE : DEADLINES_USAGE;
  const valueOpts = new Set(
    kind === "plan"
      ? [...COMMON_VALUE_OPTS, "--independent", "--pages", "--sheets", "--phases", "--stages", "--years", "--exclude", "--words", "--claims-words", "--published", "--export-out"]
      : [...COMMON_VALUE_OPTS, "--disclosure", "--disclosure-kind", "--published", "--export-out", "--export-ics", "--alarms", "--dtstamp"],
  );
  const repeatable = new Set(
    kind === "plan"
      ? [...COMMON_REPEATABLE, "--attorney-override", "--translation-rate"]
      : [...COMMON_REPEATABLE, "--event"],
  );
  const flags = new Set(
    kind === "plan"
      ? [
          "--fx-cached",
          "--fx-live",
          "--paper",
          "--non-docx",
          "--search-requested",
          "--adjust-holidays",
          "--include-attorney",
          "--include-translation",
          "--json",
        ]
      : ["--fx-cached", "--fx-live", "--adjust-holidays", "--json"],
  );
  const parsed = parsePlanningArgs(args, valueOpts, repeatable, new Set(kind === "plan" ? ["--mdc"] : []), flags);
  const rawOffices = parsed?.values["--offices"];
  const rawPresets = parsed?.repeated["--preset"] ?? [];
  if (!parsed || parsed.positional.length > 0 || (rawOffices === undefined && rawPresets.length === 0)) {
    throw new CLIUsageError(usage);
  }
  const { offices, usedPreset } = resolveOfficesFromArgs(rawOffices, rawPresets, data?.presets, prefix);
  const tier = parseTier(parsed.values["--entity"] ?? "standard");
  if (tier === undefined) throw new CLIUsageError(`${prefix}: --entity must be standard, small, or micro`);
  const maps = commonMaps(parsed, prefix);
  const route = parseFilingRoute(parsed.values["--route"]);
  if (route === undefined) throw new CLIUsageError(`${prefix}: --route must be direct or pct-npe`);
  const pctISA = parseISA(parsed.values["--isa"]);
  const v = parsed.values;
  const defaultAsOf = today ?? todayLocal();
  const asOf = v["--as-of"] ?? defaultAsOf;
  const dates = resolveCLIDates(
    {
      disclosure: kind === "deadlines" ? v["--disclosure"] : undefined,
      priority: v["--priority"],
      filed: v["--filed"],
      pctFiled: v["--pct-filed"],
      granted: v["--granted"],
    },
    asOf,
    prefix,
  );

  // Reconcile --ep-states against preset offices so presets like Europe (["EP","GB","CH"]) never trigger routeConflict.
  let epStatesRaw = v["--ep-states"];
  if (usedPreset && epStatesRaw !== undefined) {
    epStatesRaw = reconcileEPStatesWithOfficesList(offices, splitCSV(epStatesRaw)).join(",");
  }
  const rawEPStates = epStatesRaw === undefined ? [] : splitCSV(epStatesRaw);

  const checkUndecidedEPStates = (epPath: EPGrantPath): string[] => {
    if (!("undecided" in epPath) || !data) return [];
    try {
      checkEPCountryRoutes({
        offices,
        epStates: rawEPStates,
        filingRoute: route,
        officeRoutes: maps.officeRoutes,
        surface: "cli",
        epMembership: buildEPMembership(data.officialReferences),
      });
    } catch (err) {
      if (err instanceof FeeError && err.kind === "routeConflict") {
        throw new CLIUsageError(`${prefix}: ${err.serviceMessage()}`);
      }
      throw new CLIUsageError(`${prefix}: the EP states cannot be used`);
    }
    const note = unusedEPStatesNote({ offices, epStates: rawEPStates, grantDate: dates.granted, surface: "cli" });
    return note === undefined ? [] : [note];
  };

  if (kind === "deadlines") {
    const discKind = parseDisclosureKind(v["--disclosure-kind"] ?? "existing");
    if (discKind === undefined) throw new CLIUsageError(`${prefix}: --disclosure-kind must be existing or planned`);
    const epPath = parseEPPath(v["--ep-path"], epStatesRaw);
    if (epPath === undefined) throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
    const unusedEPStates = checkUndecidedEPStates(epPath);
    let claims: number | undefined;
    if (v["--claims"] !== undefined) {
      const n = swiftInt(v["--claims"]);
      if (n === undefined || n < 0) {
        throw new CLIUsageError(`${prefix}: --claims must be a non-negative integer`);
      }
      claims = n;
    }
    const fxTo = v["--fx-to"]?.toUpperCase();
    const fxRates = resolveFXRates(v["--fx-rate"], fxTo ?? "CAD", asOf, prefix);
    const eventDates: Record<string, string> = {};
    for (const raw of parsed.repeated["--event"] ?? []) {
      for (const item of splitCSV(raw)) {
        const eq = item.indexOf("=");
        if (eq <= 0 || eq === item.length - 1) {
          throw new CLIUsageError(`${prefix}: invalid --event '${item}' (use KEY=YYYY-MM-DD)`);
        }
        const k = item.slice(0, eq).trim();
        const val = item.slice(eq + 1).trim();
        if (!k || !val) throw new CLIUsageError(`${prefix}: invalid --event '${item}' (use KEY=YYYY-MM-DD)`);
        eventDates[k] = val;
      }
    }
    return {
      params: {
        offices,
        entityTier: tier,
        entityOverrides: maps.entityOverrides,
        filingRoute: route,
        pctISA,
        disclosureDate: dates.disclosure,
        disclosureKind: discKind,
        priorityDate: dates.priority,
        filingDate: dates.filed,
        grantDate: dates.granted,
        epGrantPath: epPath,
        asOf,
        targetCurrency: fxTo,
        eventDates: Object.keys(eventDates).length > 0 ? eventDates : undefined,
        fxRates,
        adjustForHolidays: parsed.flags.has("--adjust-holidays"),
        officeFilingDates: maps.officeFilingDates,
        officePriorityDates: maps.officePriorityDates,
        pctFilingDate: dates.pctFiled,
        publicationDate: v["--published"],
        officeRoutes: maps.officeRoutes,
        claimCount: claims,
      },
      unusedEPStates,
    };
  }

  const attorneyOverrides = parseAttorneyOverrides(
    parsed.repeated["--attorney-override"] ?? [],
    prefix,
    (m) => new CLIUsageError(m),
  );
  const translationRateOverrides = parseTranslationRateOverrides(
    parsed.repeated["--translation-rate"] ?? [],
    prefix,
    (m) => new CLIUsageError(m),
  );
  const epPath = parseEPPath(v["--ep-path"], epStatesRaw);
  if (epPath === undefined) throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
  const unusedEPStates = checkUndecidedEPStates(epPath);
  const nonNeg = (key: string): number | undefined => {
    const raw = v[key];
    if (raw === undefined) return undefined;
    const n = swiftInt(raw);
    if (n === undefined || n < 0) {
      throw new CLIUsageError(
        `${prefix}: --claims, --independent, --pages, --sheets, --words, and --claims-words must be non-negative integers`,
      );
    }
    return n;
  };
  const claims = nonNeg("--claims");
  const indep = nonNeg("--independent");
  const pages = nonNeg("--pages");
  const sheets = nonNeg("--sheets");
  const words = nonNeg("--words");
  const claimsWords = nonNeg("--claims-words");
  const phases = parsePhases(v["--phases"]);
  if (phases === undefined) {
    throw new CLIUsageError(`${prefix}: --phases must be a comma-separated list of preGrant, postGrant`);
  }
  const stages = parseStages(v["--stages"]);
  if (stages === null) {
    throw new CLIUsageError(
      `${prefix}: --stages must be a comma-separated list of firstFiling, nationalPhase, examination, grant, maintenance, postGrantRemedy`,
    );
  }
  const years = parseYears(v["--years"]);
  if (years === null) throw new CLIUsageError(`${prefix}: --years must be integers or ranges like 1-5 or 2,3,4`);
  const fxTo = v["--fx-to"]?.toUpperCase() ?? "CAD";
  const fxRates = resolveFXRates(v["--fx-rate"], fxTo, asOf, prefix);
  const variablesOverride: Record<string, number> = {};
  if (parsed.flags.has("--paper")) variablesOverride[FeeVariable.paperFiling] = 1;
  if (parsed.flags.has("--non-docx")) variablesOverride[FeeVariable.nonDocx] = 1;
  if (parsed.flags.has("--search-requested")) variablesOverride[FeeVariable.searchRequested] = 1;
  return {
    params: {
      offices,
      entityTier: tier,
      entityOverrides: maps.entityOverrides,
      filingRoute: route,
      pctISA,
      claimCount: claims,
      independentCount: indep,
      multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
      pages,
      sheets,
      filingDate: dates.filed,
      grantDate: dates.granted,
      epGrantPath: epPath,
      includedPhases: phases,
      includedYears: years,
      excludedLineIDs: v["--exclude"] === undefined ? [] : splitCSV(v["--exclude"]),
      targetCurrency: fxTo,
      fxRates,
      asOf,
      variablesOverride,
      adjustForHolidays: parsed.flags.has("--adjust-holidays"),
      officeFilingDates: maps.officeFilingDates,
      officePriorityDates: maps.officePriorityDates,
      pctFilingDate: dates.pctFiled,
      includedStages: stages,
      officeRoutes: maps.officeRoutes,
      includeAttorneyFees: parsed.flags.has("--include-attorney") || Object.keys(attorneyOverrides).length > 0,
      includeTranslationFees: parsed.flags.has("--include-translation") || Object.keys(translationRateOverrides).length > 0,
      wordCount: words,
      claimsWordCount: claimsWords,
      attorneyOverrides,
      translationRateOverrides,
      priorityDate: dates.priority,
      publicationDate: v["--published"],
    },
    unusedEPStates,
  };
}

/**
 * Parses `pt fees deadlines|plan` arguments into service params, as the Swift CLI does. `today` replaces
 * FeesCommand.today() when `--as-of` is absent. Throws CLIUsageError with the CLI's stderr text.
 */
export function parseCLIArgs(kind: "deadlines", args: string[], today?: string): ProjectDeadlinesParams;
export function parseCLIArgs(kind: "plan", args: string[], today?: string): UnifiedFeePlanParams;
export function parseCLIArgs(
  kind: CLIKind,
  args: string[],
  today?: string,
): ProjectDeadlinesParams | UnifiedFeePlanParams;
export function parseCLIArgs(
  kind: CLIKind,
  args: string[],
  today?: string,
): ProjectDeadlinesParams | UnifiedFeePlanParams {
  return parseCLIInternal(kind, args, today, undefined).params;
}

/** Runs a CLI invocation end to end and returns what `--json` prints (the VersionedEnvelope, schema 1.1). */
export function runCLI(kind: "deadlines", args: string[], data: EngineData): VersionedEnvelope<ProjectDeadlinesReport>;
export function runCLI(kind: "plan", args: string[], data: EngineData): VersionedEnvelope<FeePlannerReport>;
export function runCLI(
  kind: CLIKind,
  args: string[],
  data: EngineData,
): VersionedEnvelope<ProjectDeadlinesReport | FeePlannerReport>;
export function runCLI(
  kind: CLIKind,
  args: string[],
  data: EngineData,
): VersionedEnvelope<ProjectDeadlinesReport | FeePlannerReport> {
  const { params, unusedEPStates } = parseCLIInternal(kind, args, undefined, data);
  const payload =
    kind === "plan"
      ? planFees(params as UnifiedFeePlanParams, data)
      : computeDeadlines(params as ProjectDeadlinesParams, data);
  if (unusedEPStates.length > 0) payload.routeNotes.push(...unusedEPStates);
  return { schema: { major: 1, minor: 1 }, payload };
}

/** Runs `pt fees dates resolve ... --json` and returns the canonical VersionedEnvelope. */
export function runDatesResolveCLI(
  args: string[],
  today?: string,
): VersionedEnvelope<{ asOf: string; resolved: Record<string, string> }> {
  if (args[0] !== "resolve") throw new CLIUsageError(DATES_RESOLVE_USAGE);
  const parsed = parsePlanningArgs(
    args.slice(1),
    new Set(["--disclosure", "--priority", "--filed", "--pct-filed", "--granted", "--as-of"]),
    new Set(),
    new Set(),
    new Set(["--json"]),
  );
  if (!parsed || parsed.positional.length > 0) throw new CLIUsageError(DATES_RESOLVE_USAGE);
  const asOf = parsed.values["--as-of"] ?? today ?? todayLocal();
  const resolved = resolveCLIDates(
    {
      disclosure: parsed.values["--disclosure"],
      priority: parsed.values["--priority"],
      filed: parsed.values["--filed"],
      pctFiled: parsed.values["--pct-filed"],
      granted: parsed.values["--granted"],
    },
    asOf,
    "pt fees dates resolve",
  );
  const map: Record<string, string> = {};
  if (resolved.disclosure !== undefined) map.disclosure = resolved.disclosure;
  if (resolved.priority !== undefined) map.priority = resolved.priority;
  if (resolved.filed !== undefined) map.filing = resolved.filed;
  if (resolved.pctFiled !== undefined) map.pctFiling = resolved.pctFiled;
  if (resolved.granted !== undefined) map.grant = resolved.granted;
  if (Object.keys(map).length === 0) {
    throw new CLIUsageError(
      "pt fees dates resolve: provide at least one date flag (--disclosure, --priority, --filed, --pct-filed, --granted)",
    );
  }
  return { schema: { major: 1, minor: 1 }, payload: { asOf, resolved: map } };
}

/** Runs `pt fees compare ... --json` and returns the canonical VersionedEnvelope. */
export function runCompareCLI(
  args: string[],
  data: EngineData,
  today?: string,
): VersionedEnvelope<FeesScenarioComparisonRow[]> {
  const prefix = "pt fees compare";
  const parsed = parsePlanningArgs(
    args,
    new Set([
      "--presets",
      "--entity",
      "--route",
      "--isa",
      "--claims",
      "--independent",
      "--pages",
      "--sheets",
      "--priority",
      "--filed",
      "--pct-filed",
      "--granted",
      "--ep-path",
      "--ep-states",
      "--phases",
      "--stages",
      "--years",
      "--exclude",
      "--words",
      "--claims-words",
      "--fx-to",
      "--fx-rate",
      "--as-of",
      "--export-out",
    ]),
    new Set([
      "--bundle",
      "--preset",
      "--entity-override",
      "--office-filing",
      "--office-priority",
      "--office-route",
      "--attorney-override",
      "--translation-rate",
    ]),
    new Set(["--mdc"]),
    new Set([
      "--fx-cached",
      "--fx-live",
      "--paper",
      "--non-docx",
      "--search-requested",
      "--adjust-holidays",
      "--include-attorney",
      "--include-translation",
      "--json",
    ]),
  );
  if (!parsed || parsed.positional.length > 0) throw new CLIUsageError(COMPARE_USAGE);
  const tier = parseTier(parsed.values["--entity"] ?? "standard");
  if (tier === undefined) throw new CLIUsageError(`${prefix}: --entity must be standard, small, or micro`);
  const maps = commonMaps(parsed, prefix);
  const attorneyOverrides = parseAttorneyOverrides(
    parsed.repeated["--attorney-override"] ?? [],
    prefix,
    (m) => new CLIUsageError(m),
  );
  const translationRateOverrides = parseTranslationRateOverrides(
    parsed.repeated["--translation-rate"] ?? [],
    prefix,
    (m) => new CLIUsageError(m),
  );
  const route = parseFilingRoute(parsed.values["--route"]);
  if (route === undefined) throw new CLIUsageError(`${prefix}: --route must be direct or pct-npe`);

  const v = parsed.values;
  const asOf = v["--as-of"] ?? today ?? todayLocal();
  const dates = resolveCLIDates(
    {
      priority: v["--priority"],
      filed: v["--filed"],
      pctFiled: v["--pct-filed"],
      granted: v["--granted"],
    },
    asOf,
    prefix,
  );
  const phases = parsePhases(v["--phases"]);
  const stages = parseStages(v["--stages"]);
  const years = parseYears(v["--years"]);
  if (phases === undefined || stages === null || years === null) {
    throw new CLIUsageError(`${prefix}: invalid --phases, --stages, or --years`);
  }

  const bundles: FeesScenarioBundleSpec[] = [];
  let bundleIdx = 1;
  for (const rawBundle of parsed.repeated["--bundle"] ?? []) {
    const trimmed = rawBundle.trim();
    const eq = trimmed.indexOf("=");
    let name: string;
    let officesList: string[];
    if (eq >= 0) {
      name = trimmed.slice(0, eq).trim();
      officesList = splitCSV(trimmed.slice(eq + 1)).map((o) => o.toUpperCase());
    } else {
      officesList = splitCSV(trimmed).map((o) => o.toUpperCase());
      name = `Bundle ${bundleIdx} (${officesList.join(", ")})`;
    }
    if (name.length === 0 || officesList.length === 0) {
      throw new CLIUsageError(`${prefix}: invalid --bundle '${rawBundle}' (use "Name=US,CA,EP")`);
    }
    bundles.push({ id: `bundle.${bundleIdx}`, name, offices: officesList, isCustom: true });
    bundleIdx += 1;
  }

  const presetTokens: string[] = [];
  if (v["--presets"] !== undefined) presetTokens.push(...splitCSV(v["--presets"]));
  for (const item of parsed.repeated["--preset"] ?? []) presetTokens.push(...splitCSV(item));
  for (const token of presetTokens) {
    const preset = parseOfficePreset(token, data.presets);
    if (!preset) {
      const valid = data.presets.officePresets.map((p) => p.id).join(", ");
      throw new CLIUsageError(`${prefix}: unknown preset '${token}' (supported: ${valid})`);
    }
    bundles.push({
      id: `preset.${preset.id}`,
      name: officePresetMenuLabel(preset),
      offices: [...preset.offices],
      isCustom: false,
    });
  }

  if (bundles.length === 0) {
    bundles.push(
      { id: "tier.core", name: "Core (US, CA, EP)", offices: ["US", "CA", "EP"], isCustom: false },
      { id: "tier.ip5", name: "IP5 (US, EP, JP, CN, KR)", offices: ["US", "EP", "JP", "CN", "KR"], isCustom: false },
    );
  }

  const explicitEPStates = v["--ep-states"] === undefined ? undefined : splitCSV(v["--ep-states"]).map((s) => s.toUpperCase());
  const defaultEPStates = explicitEPStates ?? [...DEFAULT_EP_STATES];
  const rawEPPath = (v["--ep-path"] ?? "undecided").trim().toLowerCase();
  let epGrantPath: EPGrantPath;
  switch (rawEPPath) {
    case "undecided":
      epGrantPath = { undecided: {} };
      break;
    case "up":
    case "unitary":
    case "unitarypatent":
      epGrantPath = { unitaryPatent: { additionalClassicStates: explicitEPStates ?? [] } };
      break;
    case "classic":
    case "classicvalidation":
      epGrantPath = { classicValidation: { states: [...new Set(defaultEPStates)].sort() } };
      break;
    default:
      throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
  }

  const fxTo = v["--fx-to"]?.toUpperCase() ?? "CAD";
  const fxRates = resolveFXRates(v["--fx-rate"], fxTo, asOf, prefix);
  const allOffices = [...new Set(bundles.flatMap((b) => b.offices))].sort();

  const variablesOverride: Record<string, number> = {};
  if (parsed.flags.has("--paper")) variablesOverride[FeeVariable.paperFiling] = 1;
  if (parsed.flags.has("--non-docx")) variablesOverride[FeeVariable.nonDocx] = 1;
  if (parsed.flags.has("--search-requested")) variablesOverride[FeeVariable.searchRequested] = 1;

  const optInt = (key: string): number | undefined => {
    if (v[key] === undefined) return undefined;
    const n = swiftInt(v[key]);
    if (n === undefined || n < 0) {
      throw new CLIUsageError(`${prefix}: ${key} must be a non-negative integer`);
    }
    return n;
  };

  const baseParams: UnifiedFeePlanParams = {
    offices: allOffices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA: parseISA(v["--isa"]),
    claimCount: optInt("--claims"),
    independentCount: optInt("--independent"),
    multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
    pages: optInt("--pages"),
    sheets: optInt("--sheets"),
    filingDate: dates.filed,
    grantDate: dates.granted,
    epGrantPath,
    includedPhases: phases,
    includedYears: years,
    excludedLineIDs: v["--exclude"] === undefined ? [] : splitCSV(v["--exclude"]),
    targetCurrency: fxTo,
    fxRates,
    asOf,
    variablesOverride,
    adjustForHolidays: parsed.flags.has("--adjust-holidays"),
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiled,
    includedStages: stages,
    officeRoutes: maps.officeRoutes,
    includeAttorneyFees: parsed.flags.has("--include-attorney") || Object.keys(attorneyOverrides).length > 0,
    includeTranslationFees: parsed.flags.has("--include-translation") || Object.keys(translationRateOverrides).length > 0,
    wordCount: optInt("--words"),
    claimsWordCount: optInt("--claims-words"),
    attorneyOverrides,
    translationRateOverrides,
    priorityDate: dates.priority,
  };

  const rows = compareScenarios({ bundles, baseParams, data, defaultEPStates });
  return { schema: { major: 1, minor: 1 }, payload: rows };
}

/** Runs `pt fees coverage ... --json` and returns the canonical VersionedEnvelope. */
export function runCoverageCLI(
  args: string[],
  data: EngineData,
  atlas: WorldMapAtlas,
): VersionedEnvelope<FeesCoverageReport> {
  const prefix = "pt fees coverage";
  const parsed = parsePlanningArgs(
    args,
    new Set(["--offices", "--ep-states", "--granted"]),
    new Set(["--preset"]),
    new Set(),
    new Set(["--json"]),
  );
  if (!parsed || parsed.positional.length > 0) throw new CLIUsageError(COVERAGE_USAGE);
  const { offices } = resolveOfficesFromArgs(
    parsed.values["--offices"],
    parsed.repeated["--preset"] ?? [],
    data.presets,
    prefix,
  );
  const epStates = parsed.values["--ep-states"] === undefined ? [] : splitCSV(parsed.values["--ep-states"]);
  const report = buildCoverageReport({
    atlas,
    offices,
    epStates,
    grantDate: parsed.values["--granted"],
    epMembership: buildEPMembership(data.officialReferences),
    mapCoverage: data.mapCoverage,
  });
  return { schema: { major: 1, minor: 1 }, payload: report };
}

// ---------------------------------------------------------------------------------------------------------------
// Phase A3 CLI helpers: `pt fees deadlines --export-ics`, `pt fees summary`, `pt fees blurb`

export interface DeadlinesICSSpec {
  path: string;
  alarms: number[];
  dtStamp: string;
}

export interface DeadlinesCLIExecution {
  envelope: VersionedEnvelope<ProjectDeadlinesReport>;
  ics?: { path: string; content: string };
}

export function validateDeadlinesICSArgs(
  icsPath: string | undefined,
  rawAlarms: string | undefined,
  rawDTStamp: string | undefined,
  asOf: string,
  prefix = "pt fees deadlines",
): DeadlinesICSSpec | undefined {
  if (icsPath === undefined) {
    if (rawAlarms !== undefined || rawDTStamp !== undefined) {
      throw new CLIUsageError(`${prefix}: --alarms and --dtstamp require --export-ics <path>`);
    }
    return undefined;
  }
  const trimmedPath = icsPath.trim();
  if (trimmedPath.length === 0) {
    throw new CLIUsageError(`${prefix}: --export-ics requires a non-empty file path`);
  }
  let alarms: number[];
  if (rawAlarms !== undefined) {
    const parsed = parseAlarmDays(rawAlarms);
    if (parsed === undefined) {
      throw new CLIUsageError(`${prefix}: --alarms must be 'none' or comma-separated days in 0...365 (e.g. 30,7)`);
    }
    alarms = parsed;
  } else {
    alarms = [30, 7];
  }
  let dtStamp: string;
  if (rawDTStamp !== undefined) {
    if (!isValidDTStampUTC(rawDTStamp)) {
      throw new CLIUsageError(`${prefix}: --dtstamp must be UTC format YYYYMMDDTHHMMSSZ (e.g. 20260315T000000Z)`);
    }
    dtStamp = rawDTStamp;
  } else {
    dtStamp = defaultDTStampUTC(asOf);
  }
  return { path: trimmedPath, alarms, dtStamp };
}

/** Runs `pt fees deadlines` including optional `--export-ics` rendering without writing to disk itself. */
export function runDeadlinesCLIWithICS(args: string[], data: EngineData): DeadlinesCLIExecution {
  const prefix = "pt fees deadlines";
  const valueOpts = new Set([
    ...COMMON_VALUE_OPTS,
    "--disclosure",
    "--disclosure-kind",
    "--published",
    "--export-out",
    "--export-ics",
    "--alarms",
    "--dtstamp",
  ]);
  const parsed = parsePlanningArgs(
    args,
    valueOpts,
    new Set(COMMON_REPEATABLE),
    new Set(),
    new Set(["--fx-cached", "--fx-live", "--adjust-holidays", "--json"]),
  );
  if (!parsed || parsed.positional.length > 0) throw new CLIUsageError(DEADLINES_USAGE);
  const asOf = parsed.values["--as-of"] ?? todayLocal();
  const icsSpec = validateDeadlinesICSArgs(
    parsed.values["--export-ics"],
    parsed.values["--alarms"],
    parsed.values["--dtstamp"],
    asOf,
    prefix,
  );
  const envelope = runCLI("deadlines", args, data);
  if (!icsSpec) return { envelope };
  const content = renderDeadlinesICS(envelope.payload, icsSpec.dtStamp, {
    alarmDaysBefore: icsSpec.alarms,
  });
  return { envelope, ics: { path: icsSpec.path, content } };
}

function computeEPRoutesIfRelevant(
  offices: string[],
  epStates: string[],
  grantDate: string | undefined,
  baseParams: UnifiedFeePlanParams,
  targetCurrency: string,
  data: EngineData,
  force: boolean,
): EPRouteOptionEstimate[] {
  if (!force && !offices.includes("EP")) return [];
  const rawStates = epStates.length === 0 ? [...DEFAULT_EP_STATES] : epStates;
  const states = reconcileEPStatesWithOfficesList(offices, rawStates);
  const guidance = evaluateEPPathGuidance({
    selectedStates: states,
    nationalStates: offices,
    grantDate,
    asOf: baseParams.asOf,
    officialReferences: data.officialReferences,
  });
  if (grantDate !== undefined) {
    const epParams: UnifiedFeePlanParams = {
      ...baseParams,
      offices: baseParams.offices.includes("EP") ? baseParams.offices : ["EP", ...baseParams.offices],
    };
    return computeEPRouteEstimates(planFees, epParams, guidance, data);
  }
  return epFallbackRouteEstimates(guidance, targetCurrency);
}

function parseSummaryScenarioBundles(
  rawSpecs: string[],
  currentOffices: string[],
  prefix: string,
): FeesScenarioBundleSpec[] {
  if (rawSpecs.length === 0) {
    const defaults: FeesScenarioBundleSpec[] = [
      { id: "tier.core", name: "Core (US, CA, EP)", offices: ["US", "CA", "EP"], isCustom: false },
      { id: "tier.ip5", name: "IP5 (US, EP, JP, CN, KR)", offices: ["US", "EP", "JP", "CN", "KR"], isCustom: false },
    ];
    const currentSet = new Set(currentOffices);
    const sameSet = (arr: string[]) => arr.length === currentSet.size && arr.every((o) => currentSet.has(o));
    if (currentOffices.length > 0 && !defaults.some((b) => sameSet(b.offices))) {
      defaults.unshift({
        id: "tier.current",
        name: `Current (${currentOffices.join(", ")})`,
        offices: currentOffices,
        isCustom: true,
      });
    }
    return defaults;
  }
  const bundles: FeesScenarioBundleSpec[] = [];
  for (let idx = 0; idx < rawSpecs.length; idx++) {
    const raw = rawSpecs[idx];
    const trimmed = raw.trim();
    const eq = trimmed.indexOf("=");
    let name: string;
    let offices: string[];
    if (eq >= 0) {
      name = trimmed.slice(0, eq).trim();
      offices = splitCSV(trimmed.slice(eq + 1)).map((o) => o.toUpperCase());
    } else {
      offices = splitCSV(trimmed).map((o) => o.toUpperCase());
      name = `Scenario ${idx + 1} (${offices.join(", ")})`;
    }
    if (name.length === 0 || offices.length === 0) {
      throw new CLIUsageError(`${prefix}: invalid --bundle/--scenario '${raw}' (use "Name=US,CA,EP")`);
    }
    bundles.push({ id: `scenario.${idx + 1}`, name, offices, isCustom: true });
  }
  return bundles;
}

export interface SummaryCLIOptions {
  readFileText?: (path: string) => string;
  today?: string;
}

export interface SummaryCLIResult {
  envelope: VersionedEnvelope<SummaryOutput>;
  asJSON: boolean;
  renderedText: string;
}

/** Runs `pt fees summary --topic ...` (Phase A3 topic mode). */
export function runSummaryCLI(
  args: string[],
  data: EngineData,
  opts: SummaryCLIOptions = {},
): SummaryCLIResult {
  const prefix = "pt fees summary";
  const valueOpts = new Set([
    ...COMMON_VALUE_OPTS,
    "--matter",
    "--independent",
    "--pages",
    "--sheets",
    "--disclosure",
    "--disclosure-kind",
    "--published",
    "--phases",
    "--stages",
    "--years",
    "--exclude",
    "--words",
    "--claims-words",
    "--topic",
    "--format",
    "--notes",
  ]);
  const repeatable = new Set([
    ...COMMON_REPEATABLE,
    "--attorney-override",
    "--translation-rate",
    "--bundle",
    "--scenario",
  ]);
  const flags = new Set([
    "--fx-cached",
    "--fx-live",
    "--paper",
    "--non-docx",
    "--search-requested",
    "--adjust-holidays",
    "--include-attorney",
    "--include-translation",
    "--include-private",
    "--show-text",
    "--json",
  ]);
  const parsed = parsePlanningArgs(args, valueOpts, repeatable, new Set(["--mdc"]), flags);
  if (!parsed || parsed.positional.length > 0) {
    throw new CLIUsageError("usage: pt fees summary (--offices US,CA,EP | --preset SLUG) [--topic ...] [--format md|html|text|json] [--json]");
  }
  const v = parsed.values;
  let topic: SummaryTopic = "executive";
  if (v["--topic"] !== undefined) {
    const t = parseSummaryTopic(v["--topic"]);
    if (!t) {
      throw new CLIUsageError(`${prefix}: unknown --topic '${v["--topic"]}' (use: ${SUMMARY_TOPICS.join(", ")})`);
    }
    topic = t;
  }
  let format: SummaryFormat = "md";
  if (v["--format"] !== undefined) {
    const f = parseSummaryFormat(v["--format"]);
    if (!f) throw new CLIUsageError(`${prefix}: --format must be md, html, text, or json`);
    format = f;
  }

  let openItems: SummaryOpenItem[] = [];
  if (v["--notes"] !== undefined) {
    if (!opts.readFileText) throw new CLIUsageError(`${prefix}: --notes requires a file reader`);
    try {
      openItems = parseOpenItemsJSON(opts.readFileText(v["--notes"]));
    } catch (err) {
      throw new CLIUsageError(`${prefix}: --notes: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const { offices, usedPreset } = resolveOfficesFromArgs(
    v["--offices"],
    parsed.repeated["--preset"] ?? [],
    data.presets,
    prefix,
  );
  const tier = parseTier(v["--entity"] ?? "standard");
  if (!tier) throw new CLIUsageError(`${prefix}: --entity must be standard, small, or micro`);
  const maps = commonMaps(parsed, prefix);
  const attorneyOverrides = parseAttorneyOverrides(parsed.repeated["--attorney-override"] ?? [], prefix, (m) => new CLIUsageError(m));
  const translationRateOverrides = parseTranslationRateOverrides(parsed.repeated["--translation-rate"] ?? [], prefix, (m) => new CLIUsageError(m));
  const route = parseFilingRoute(v["--route"]);
  if (!route) throw new CLIUsageError(`${prefix}: --route must be direct or pct-npe`);
  const discKind = parseDisclosureKind(v["--disclosure-kind"] ?? "existing");
  if (!discKind) throw new CLIUsageError(`${prefix}: --disclosure-kind must be existing or planned`);

  const asOf = v["--as-of"] ?? opts.today ?? todayLocal();
  const dates = resolveCLIDates(
    {
      disclosure: v["--disclosure"],
      priority: v["--priority"],
      filed: v["--filed"],
      pctFiled: v["--pct-filed"],
      granted: v["--granted"],
    },
    asOf,
    prefix,
  );

  let epStatesRaw = v["--ep-states"];
  if (usedPreset && epStatesRaw !== undefined) {
    epStatesRaw = reconcileEPStatesWithOfficesList(offices, splitCSV(epStatesRaw)).join(",");
  }
  const epStates = epStatesRaw === undefined ? [] : splitCSV(epStatesRaw).map((s) => s.toUpperCase());
  const epPath = parseEPPath(v["--ep-path"], epStatesRaw);
  if (!epPath) throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
  if ("undecided" in epPath) {
    try {
      checkEPCountryRoutes({
        offices,
        epStates,
        filingRoute: route,
        officeRoutes: maps.officeRoutes,
        surface: "cli",
        epMembership: buildEPMembership(data.officialReferences),
      });
    } catch (err) {
      if (err instanceof FeeError && err.kind === "routeConflict") {
        throw new CLIUsageError(`${prefix}: ${err.serviceMessage()}`);
      }
      throw new CLIUsageError(`${prefix}: the EP states cannot be used`);
    }
  }

  const phases = parsePhases(v["--phases"]);
  const stages = parseStages(v["--stages"]);
  const years = parseYears(v["--years"]);
  if (phases === undefined || stages === null || years === null) {
    throw new CLIUsageError(`${prefix}: invalid --phases, --stages, or --years`);
  }

  const fxTo = v["--fx-to"]?.toUpperCase() ?? "CAD";
  const fxRates = resolveFXRates(v["--fx-rate"], fxTo, asOf, prefix);
  const optInt = (key: string): number | undefined => {
    if (v[key] === undefined) return undefined;
    const n = swiftInt(v[key]);
    if (n === undefined || n < 0) {
      throw new CLIUsageError(`${prefix}: ${key} must be a non-negative integer`);
    }
    return n;
  };
  const claims = optInt("--claims") ?? 20;
  const indep = optInt("--independent") ?? 3;
  const isa = parseISA(v["--isa"]);

  const planParams: UnifiedFeePlanParams = {
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA: isa,
    claimCount: claims,
    independentCount: indep,
    multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
    pages: optInt("--pages"),
    sheets: optInt("--sheets"),
    filingDate: dates.filed,
    grantDate: dates.granted,
    epGrantPath: epPath,
    includedPhases: phases,
    includedYears: years,
    excludedLineIDs: v["--exclude"] === undefined ? [] : splitCSV(v["--exclude"]),
    targetCurrency: fxTo,
    fxRates,
    asOf,
    adjustForHolidays: parsed.flags.has("--adjust-holidays"),
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiled,
    includedStages: stages,
    officeRoutes: maps.officeRoutes,
    includeAttorneyFees: parsed.flags.has("--include-attorney") || Object.keys(attorneyOverrides).length > 0,
    includeTranslationFees: parsed.flags.has("--include-translation") || Object.keys(translationRateOverrides).length > 0,
    wordCount: optInt("--words"),
    claimsWordCount: optInt("--claims-words"),
    attorneyOverrides,
    translationRateOverrides,
    priorityDate: dates.priority,
  };
  const deadlinesParams: ProjectDeadlinesParams = {
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA: isa,
    disclosureDate: dates.disclosure,
    disclosureKind: discKind,
    priorityDate: dates.priority,
    filingDate: dates.filed,
    grantDate: dates.granted,
    epGrantPath: epPath,
    asOf,
    targetCurrency: fxTo,
    fxRates,
    adjustForHolidays: parsed.flags.has("--adjust-holidays"),
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiled,
    publicationDate: v["--published"],
    officeRoutes: maps.officeRoutes,
    claimCount: claims,
  };

  const plan = planFees(planParams, data);
  const deadlines = computeDeadlines(deadlinesParams, data);

  const rawBundles = [...(parsed.repeated["--bundle"] ?? []), ...(parsed.repeated["--scenario"] ?? [])];
  let scenarios: FeesScenarioComparisonRow[] = [];
  if (topic === "scenarios" || rawBundles.length > 0) {
    const bundles = parseSummaryScenarioBundles(rawBundles, offices, prefix);
    const defaultEPStates = epStates.length === 0 ? [...DEFAULT_EP_STATES] : epStates;
    scenarios = compareScenarios({ bundles, baseParams: planParams, data, defaultEPStates });
  }
  const epRoutes =
    topic === "strategy"
      ? computeEPRoutesIfRelevant(offices, epStates, dates.granted, planParams, fxTo, data, false)
      : [];

  const output = buildSummary({
    topic,
    format,
    plan,
    deadlines,
    scenarios,
    openItems,
    epRoutes,
    includePrivate: parsed.flags.has("--include-private"),
    redactNoteText: !parsed.flags.has("--show-text"),
  });
  return {
    envelope: { schema: { major: 1, minor: 1 }, payload: output },
    asJSON: format === "json" || parsed.flags.has("--json"),
    renderedText: output.rendered,
  };
}

export interface BlurbCLIResult {
  envelope: VersionedEnvelope<GeneratedBlurb>;
  asJSON: boolean;
  renderedText: string;
}

/** Runs `pt fees blurb` (Phase A3). */
export function runBlurbCLI(
  args: string[],
  data: EngineData,
  opts: SummaryCLIOptions = {},
): BlurbCLIResult {
  const prefix = "pt fees blurb";
  const valueOpts = new Set([
    ...COMMON_VALUE_OPTS,
    "--matter",
    "--independent",
    "--pages",
    "--sheets",
    "--disclosure",
    "--disclosure-kind",
    "--published",
    "--phases",
    "--stages",
    "--years",
    "--exclude",
    "--words",
    "--claims-words",
    "--template",
    "--length",
    "--notes",
    "--subject-prefix",
    "--format",
  ]);
  const repeatable = new Set([
    ...COMMON_REPEATABLE,
    "--attorney-override",
    "--translation-rate",
  ]);
  const flags = new Set([
    "--fx-cached",
    "--fx-live",
    "--paper",
    "--non-docx",
    "--search-requested",
    "--adjust-holidays",
    "--include-attorney",
    "--include-translation",
    "--include-cost-table",
    "--no-cost-table",
    "--include-deadlines",
    "--no-deadlines",
    "--include-open-items",
    "--include-private",
    "--show-text",
    "--json",
  ]);
  const parsed = parsePlanningArgs(args, valueOpts, repeatable, new Set(["--mdc"]), flags);
  if (!parsed || parsed.positional.length > 0) {
    throw new CLIUsageError(
      "usage: pt fees blurb (--offices US,CA,EP | --preset SLUG) [--template ...] [--length short|standard|detailed] [--json]",
    );
  }
  const v = parsed.values;
  let template: BlurbTemplate = "budget-overview";
  if (v["--template"] !== undefined) {
    const t = parseBlurbTemplate(v["--template"]);
    if (!t) throw new CLIUsageError(`${prefix}: unknown --template '${v["--template"]}'`);
    template = t;
  }
  let length: BlurbLength = "standard";
  if (v["--length"] !== undefined) {
    const l = parseBlurbLength(v["--length"]);
    if (!l) throw new CLIUsageError(`${prefix}: --length must be short, standard, or detailed`);
    length = l;
  }
  let outputFormat: SummaryFormat = "text";
  if (v["--format"] !== undefined) {
    const f = parseSummaryFormat(v["--format"]);
    if (!f || f === "json") {
      throw new CLIUsageError(`${prefix}: --format must be text, md, or html (use --json for JSON)`);
    }
    outputFormat = f;
  }

  let openItems: SummaryOpenItem[] = [];
  if (v["--notes"] !== undefined) {
    if (!opts.readFileText) throw new CLIUsageError(`${prefix}: --notes requires a file reader`);
    try {
      openItems = parseOpenItemsJSON(opts.readFileText(v["--notes"]));
    } catch (err) {
      throw new CLIUsageError(`${prefix}: --notes: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const { offices, usedPreset } = resolveOfficesFromArgs(
    v["--offices"],
    parsed.repeated["--preset"] ?? [],
    data.presets,
    prefix,
  );
  const tier = parseTier(v["--entity"] ?? "standard");
  if (!tier) throw new CLIUsageError(`${prefix}: --entity must be standard, small, or micro`);
  const maps = commonMaps(parsed, prefix);
  const attorneyOverrides = parseAttorneyOverrides(parsed.repeated["--attorney-override"] ?? [], prefix, (m) => new CLIUsageError(m));
  const translationRateOverrides = parseTranslationRateOverrides(parsed.repeated["--translation-rate"] ?? [], prefix, (m) => new CLIUsageError(m));
  const route = parseFilingRoute(v["--route"]);
  if (!route) throw new CLIUsageError(`${prefix}: --route must be direct or pct-npe`);
  const discKind = parseDisclosureKind(v["--disclosure-kind"] ?? "existing");
  if (!discKind) throw new CLIUsageError(`${prefix}: --disclosure-kind must be existing or planned`);

  const asOf = v["--as-of"] ?? opts.today ?? todayLocal();
  const dates = resolveCLIDates(
    {
      disclosure: v["--disclosure"],
      priority: v["--priority"],
      filed: v["--filed"],
      pctFiled: v["--pct-filed"],
      granted: v["--granted"],
    },
    asOf,
    prefix,
  );

  let epStatesRaw = v["--ep-states"];
  if (usedPreset && epStatesRaw !== undefined) {
    epStatesRaw = reconcileEPStatesWithOfficesList(offices, splitCSV(epStatesRaw)).join(",");
  }
  const epStates = epStatesRaw === undefined ? [] : splitCSV(epStatesRaw).map((s) => s.toUpperCase());
  const epPath = parseEPPath(v["--ep-path"], epStatesRaw);
  if (!epPath) throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
  if ("undecided" in epPath) {
    try {
      checkEPCountryRoutes({
        offices,
        epStates,
        filingRoute: route,
        officeRoutes: maps.officeRoutes,
        surface: "cli",
        epMembership: buildEPMembership(data.officialReferences),
      });
    } catch (err) {
      if (err instanceof FeeError && err.kind === "routeConflict") {
        throw new CLIUsageError(`${prefix}: ${err.serviceMessage()}`);
      }
      throw new CLIUsageError(`${prefix}: the EP states cannot be used`);
    }
  }

  const phases = parsePhases(v["--phases"]);
  const stages = parseStages(v["--stages"]);
  const years = parseYears(v["--years"]);
  if (phases === undefined || stages === null || years === null) {
    throw new CLIUsageError(`${prefix}: invalid --phases, --stages, or --years`);
  }

  const nonNeg = (key: string): number | undefined => {
    const raw = v[key];
    if (raw === undefined) return undefined;
    const n = swiftInt(raw);
    if (n === undefined || n < 0) {
      throw new CLIUsageError(
        `${prefix}: --claims, --independent, --pages, --sheets, --words, and --claims-words must be non-negative integers`,
      );
    }
    return n;
  };
  const claims = nonNeg("--claims") ?? 20;
  const indep = nonNeg("--independent") ?? 3;
  const pages = nonNeg("--pages");
  const sheets = nonNeg("--sheets");
  const words = nonNeg("--words");
  const claimsWords = nonNeg("--claims-words");
  const isa = parseISA(v["--isa"]);

  const fxTo = v["--fx-to"]?.toUpperCase() ?? "CAD";
  const fxRates = resolveFXRates(v["--fx-rate"], fxTo, asOf, prefix);

  const variablesOverride: Record<string, number> = {};
  if (parsed.flags.has("--paper")) variablesOverride[FeeVariable.paperFiling] = 1;
  if (parsed.flags.has("--non-docx")) variablesOverride[FeeVariable.nonDocx] = 1;
  if (parsed.flags.has("--search-requested")) variablesOverride[FeeVariable.searchRequested] = 1;

  const planParams: UnifiedFeePlanParams = {
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA: isa,
    claimCount: claims,
    independentCount: indep,
    multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
    pages,
    sheets,
    filingDate: dates.filed,
    grantDate: dates.granted,
    epGrantPath: epPath,
    includedPhases: phases,
    includedYears: years,
    excludedLineIDs: v["--exclude"] === undefined ? [] : splitCSV(v["--exclude"]),
    targetCurrency: fxTo,
    fxRates,
    asOf,
    variablesOverride,
    adjustForHolidays: parsed.flags.has("--adjust-holidays"),
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiled,
    includedStages: stages,
    officeRoutes: maps.officeRoutes,
    includeAttorneyFees: parsed.flags.has("--include-attorney") || Object.keys(attorneyOverrides).length > 0,
    includeTranslationFees: parsed.flags.has("--include-translation") || Object.keys(translationRateOverrides).length > 0,
    wordCount: words,
    claimsWordCount: claimsWords,
    attorneyOverrides,
    translationRateOverrides,
    priorityDate: dates.priority,
  };
  const deadlinesParams: ProjectDeadlinesParams = {
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA: isa,
    disclosureDate: dates.disclosure,
    disclosureKind: discKind,
    priorityDate: dates.priority,
    filingDate: dates.filed,
    grantDate: dates.granted,
    epGrantPath: epPath,
    asOf,
    targetCurrency: fxTo,
    fxRates,
    adjustForHolidays: parsed.flags.has("--adjust-holidays"),
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiled,
    publicationDate: v["--published"],
    officeRoutes: maps.officeRoutes,
    claimCount: claims,
  };

  const plan = planFees(planParams, data);
  const deadlines = computeDeadlines(deadlinesParams, data);
  const epRoutes = computeEPRoutesIfRelevant(
    offices,
    epStates,
    dates.granted,
    planParams,
    fxTo,
    data,
    template === "ep-post-grant",
  );

  const blurb = buildEmailBlurb({
    options: {
      template,
      length,
      includeCostTable: !parsed.flags.has("--no-cost-table"),
      includeDeadlines: !parsed.flags.has("--no-deadlines"),
      includeOpenItems: parsed.flags.has("--include-open-items") || openItems.length > 0,
      shareSafe: !parsed.flags.has("--include-private"),
      redactNoteText: !parsed.flags.has("--show-text"),
      subjectPrefix: v["--subject-prefix"],
    },
    plan,
    deadlines,
    epRoutes,
    openItems,
  });

  const renderedText =
    outputFormat === "html"
      ? blurb.html
      : outputFormat === "md"
        ? blurb.markdown
        : `Subject: ${blurb.subject}\n\n${blurb.plainText}`;

  return {
    envelope: { schema: { major: 1, minor: 1 }, payload: blurb },
    asJSON: parsed.flags.has("--json"),
    renderedText,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Phase B3 CLI helper: `pt fees what-if`

export interface WhatIfCLIResult {
  envelope: VersionedEnvelope<WhatIfDiff>;
  asJSON: boolean;
  renderedText: string;
}

export function runWhatIfCLI(
  args: string[],
  data: EngineData,
  today?: string,
): WhatIfCLIResult {
  const prefix = "pt fees what-if";
  const valueOpts = new Set([
    ...COMMON_VALUE_OPTS,
    "--matter",
    "--disclosure",
    "--disclosure-kind",
    "--published",
    "--phases",
    "--stages",
    "--years",
    "--exclude",
    "--independent",
    "--pages",
    "--sheets",
    "--words",
    "--claims-words",
    "--snap",
  ]);
  const repeatable = new Set([
    ...COMMON_REPEATABLE,
    "--shift",
    "--attorney-override",
    "--translation-rate",
  ]);
  const flags = new Set([
    "--fx-cached",
    "--fx-live",
    "--paper",
    "--non-docx",
    "--search-requested",
    "--adjust-holidays",
    "--include-attorney",
    "--include-translation",
    "--json",
  ]);
  const parsed = parsePlanningArgs(args, valueOpts, repeatable, new Set(["--mdc"]), flags);
  if (
    !parsed ||
    parsed.positional.length > 0 ||
    (parsed.values["--offices"] === undefined && (parsed.repeated["--preset"] ?? []).length === 0)
  ) {
    throw new CLIUsageError(
      "usage: pt fees what-if (--offices US,CA,EP | --preset SLUG) --shift KEY=±Nd|±Nw|±Nm|±Ny|YYYY-MM-DD [--shift ...] [--snap day|week|month] [--json]",
    );
  }

  const rawShifts = parsed.repeated["--shift"] ?? [];
  if (rawShifts.length === 0) {
    throw new CLIUsageError(`${prefix}: at least one --shift KEY=OFFSET is required`);
  }
  const v = parsed.values;
  let snap: TimelineDragSnap = "day";
  if (v["--snap"] !== undefined) {
    const s = parseTimelineDragSnap(v["--snap"]);
    if (!s) throw new CLIUsageError(`${prefix}: --snap must be day, week, or month`);
    snap = s;
  }

  const shifts: WhatIfDateShift[] = rawShifts.map((raw) => {
    try {
      return parseWhatIfShift(raw);
    } catch (err) {
      throw new CLIUsageError(`${prefix}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  const { offices, usedPreset } = resolveOfficesFromArgs(
    v["--offices"],
    parsed.repeated["--preset"] ?? [],
    data.presets,
    prefix,
  );
  const tier = parseTier(v["--entity"] ?? "standard");
  if (!tier) throw new CLIUsageError(`${prefix}: --entity must be standard, small, or micro`);
  const maps = commonMaps(parsed, prefix);
  const attorneyOverrides = parseAttorneyOverrides(parsed.repeated["--attorney-override"] ?? [], prefix, (m) => new CLIUsageError(m));
  const translationRateOverrides = parseTranslationRateOverrides(parsed.repeated["--translation-rate"] ?? [], prefix, (m) => new CLIUsageError(m));
  const route = parseFilingRoute(v["--route"]);
  if (!route) throw new CLIUsageError(`${prefix}: --route must be direct or pct-npe`);
  const discKind = parseDisclosureKind(v["--disclosure-kind"] ?? "existing");
  if (!discKind) throw new CLIUsageError(`${prefix}: --disclosure-kind must be existing or planned`);
  const phases = parsePhases(v["--phases"]);
  const stages = parseStages(v["--stages"]);
  const years = parseYears(v["--years"]);
  if (phases === undefined || stages === null || years === null) {
    throw new CLIUsageError(`${prefix}: invalid --phases, --stages, or --years`);
  }

  const asOf = v["--as-of"] ?? today ?? todayLocal();
  if (!isDate(asOf)) throw new CLIUsageError(`${prefix}: --as-of '${asOf}' must be YYYY-MM-DD`);

  // Build baseline & candidate dates via TimelineScrubSession (exact port of FeesWhatIfCommand.swift).
  const rawExprs: Partial<Record<ProjectDateKey, string>> = {};
  if (v["--disclosure"] !== undefined) rawExprs.disclosure = v["--disclosure"];
  if (v["--priority"] !== undefined) rawExprs.priority = v["--priority"];
  if (v["--filed"] !== undefined) rawExprs.filing = v["--filed"];
  if (v["--pct-filed"] !== undefined) rawExprs.pctFiling = v["--pct-filed"];
  if (v["--granted"] !== undefined) rawExprs.grant = v["--granted"];

  const baselineSpecs: Partial<Record<ProjectDateKey, DateSpec>> = {};
  if (Object.keys(rawExprs).length > 0) {
    try {
      resolveDateExpressions(rawExprs, asOf);
      for (const [k, expr] of Object.entries(rawExprs)) {
        if (expr !== undefined) {
          baselineSpecs[k as ProjectDateKey] = parseDateExpression(expr, asOf);
        }
      }
    } catch (err) {
      if (err instanceof DateSpecParseError) throw new CLIUsageError(`${prefix}: ${err.message}`);
      throw new CLIUsageError(`${prefix}: invalid baseline date expression`);
    }
  }

  const session = new TimelineScrubSession(baselineSpecs, snap, false, route === "pctNationalPhase");
  const baselineDates = session.resolveBaselineDates();
  for (const shift of shifts) {
    const currentResolved = session.resolveCurrentDates();
    let targetDay: string;
    try {
      targetDay = applyWhatIfShift(shift, currentResolved[shift.key], snap);
    } catch (err) {
      throw new CLIUsageError(`${prefix}: ${err instanceof Error ? err.message : String(err)}`);
    }
    session.beginScrub(shift.key);
    session.updateScrub(shift.key, targetDay);
    session.endScrub();
  }
  const candidateDates = session.resolveCurrentDates();

  let epStatesRaw = v["--ep-states"];
  if (usedPreset && epStatesRaw !== undefined) {
    epStatesRaw = reconcileEPStatesWithOfficesList(offices, splitCSV(epStatesRaw)).join(",");
  }
  const epStates = epStatesRaw === undefined ? [] : splitCSV(epStatesRaw).map((s) => s.toUpperCase());
  const epPath = parseEPPath(v["--ep-path"], epStatesRaw);
  if (!epPath) throw new CLIUsageError(`${prefix}: --ep-path must be undecided, up, or classic`);
  if ("undecided" in epPath) {
    try {
      checkEPCountryRoutes({
        offices,
        epStates,
        filingRoute: route,
        officeRoutes: maps.officeRoutes,
        surface: "cli",
        epMembership: buildEPMembership(data.officialReferences),
      });
    } catch (err) {
      if (err instanceof FeeError && err.kind === "routeConflict") {
        throw new CLIUsageError(`${prefix}: ${err.serviceMessage()}`);
      }
      throw new CLIUsageError(`${prefix}: the EP states cannot be used`);
    }
  }

  const nonNeg = (key: string): number | undefined => {
    const raw = v[key];
    if (raw === undefined) return undefined;
    const n = swiftInt(raw);
    if (n === undefined || n < 0) throw new CLIUsageError(`${prefix}: ${key} must be a non-negative integer`);
    return n;
  };
  const claims = nonNeg("--claims");
  const indep = nonNeg("--independent");
  const pages = nonNeg("--pages");
  const sheets = nonNeg("--sheets");
  const words = nonNeg("--words");
  const claimsWords = nonNeg("--claims-words");
  const fxTo = v["--fx-to"]?.toUpperCase() ?? "CAD";
  const fxRates = resolveFXRates(v["--fx-rate"], fxTo, asOf, prefix);

  const variablesOverride: Record<string, number> = {};
  if (parsed.flags.has("--paper")) variablesOverride[FeeVariable.paperFiling] = 1;
  if (parsed.flags.has("--non-docx")) variablesOverride[FeeVariable.nonDocx] = 1;
  if (parsed.flags.has("--search-requested")) variablesOverride[FeeVariable.searchRequested] = 1;

  const pctISA = parseISA(v["--isa"]);
  const excludeIDs = v["--exclude"] === undefined ? [] : splitCSV(v["--exclude"]);
  const includeAttorney = parsed.flags.has("--include-attorney") || Object.keys(attorneyOverrides).length > 0;
  const includeTranslation = parsed.flags.has("--include-translation") || Object.keys(translationRateOverrides).length > 0;
  const adjustHolidays = parsed.flags.has("--adjust-holidays");
  const published = v["--published"];

  const makePlanParams = (dates: Partial<Record<ProjectDateKey, string>>): UnifiedFeePlanParams => ({
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA,
    claimCount: claims,
    independentCount: indep,
    multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
    pages,
    sheets,
    filingDate: dates.filing,
    grantDate: dates.grant,
    epGrantPath: epPath,
    includedPhases: phases,
    includedYears: years,
    excludedLineIDs: excludeIDs,
    targetCurrency: fxTo,
    fxRates,
    asOf,
    variablesOverride,
    adjustForHolidays: adjustHolidays,
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiling,
    includedStages: stages,
    officeRoutes: maps.officeRoutes,
    includeAttorneyFees: includeAttorney,
    includeTranslationFees: includeTranslation,
    wordCount: words,
    claimsWordCount: claimsWords,
    attorneyOverrides,
    translationRateOverrides,
    priorityDate: dates.priority,
  });

  const makeDeadlineParams = (dates: Partial<Record<ProjectDateKey, string>>): ProjectDeadlinesParams => ({
    offices,
    entityTier: tier,
    entityOverrides: maps.entityOverrides,
    filingRoute: route,
    pctISA,
    disclosureDate: dates.disclosure,
    disclosureKind: discKind,
    priorityDate: dates.priority,
    filingDate: dates.filing,
    grantDate: dates.grant,
    epGrantPath: epPath,
    asOf,
    targetCurrency: fxTo,
    fxRates,
    adjustForHolidays: adjustHolidays,
    officeFilingDates: maps.officeFilingDates,
    officePriorityDates: maps.officePriorityDates,
    pctFilingDate: dates.pctFiling,
    publicationDate: published,
    officeRoutes: maps.officeRoutes,
    claimCount: claims,
  });

  const basePlan = planFees(makePlanParams(baselineDates), data);
  const candPlan = planFees(makePlanParams(candidateDates), data);
  const baseDeadlines = computeDeadlines(makeDeadlineParams(baselineDates), data);
  const candDeadlines = computeDeadlines(makeDeadlineParams(candidateDates), data);

  const cliffCrossings = detectLegalCliffs({
    baselineDates,
    candidateDates,
    offices,
    filingRoute: route,
    officeRoutes: maps.officeRoutes,
    data,
  });

  const diff = buildWhatIfDiff({
    baselineDates,
    candidateDates,
    baselinePlan: basePlan,
    candidatePlan: candPlan,
    baselineDeadlines: baseDeadlines,
    candidateDeadlines: candDeadlines,
    cliffCrossings,
  });

  return {
    envelope: { schema: { major: 1, minor: 1 }, payload: diff },
    asJSON: parsed.flags.has("--json"),
    renderedText: formatWhatIfDiffMarkdown(diff),
  };
}
