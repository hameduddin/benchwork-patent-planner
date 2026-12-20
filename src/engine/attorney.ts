// Optional attorney / foreign-associate and per-word translation estimates, and stage/kind subtotals.
// Port of PTFees Impl/AttorneyTranslationFeeImpl.swift (+ AttorneyFeesTable.estimate, AttorneyFeesTOML.builtinDefault).

import { fallbackAttorneyEstimate } from "./attorneyMath.ts";
import { patentYear } from "./dates.ts";
import { FeeError } from "./errors.ts";
import { convertAmount, minorUnitsPerMajor } from "./fx.ts";
import type {
  AttorneyFeeEstimate,
  AttorneyFeesTable,
  FeeFilingRoute,
  FeeKindSubtotals,
  FeeLifecycleStage,
  FeePhase,
  FeePlannerLine,
  FeeStageSubtotals,
  HolidayCalendarHorizon,
  PresetsTable,
} from "./types.ts";
import type { PlannerInput } from "./planner.ts";

const DEFAULT_SPEC_WORD_COUNT = 8000;
const MIN_CLAIMS_WORD_COUNT = 500;

export function builtinAttorneyDefault(office: string, presets?: PresetsTable): AttorneyFeeEstimate {
  return fallbackAttorneyEstimate(office, presets);
}

/** AttorneyFeesTable.estimate(for:). */
export function attorneyEstimateFor(table: AttorneyFeesTable, office: string): AttorneyFeeEstimate {
  const code = office.trim().toUpperCase();
  const found = table.estimates.find((e) => e.office.toUpperCase() === code);
  if (found) return found;
  return { ...table.defaultEstimate, office: code };
}

function lookupOverride<T>(office: string, map: Record<string, T>): T | undefined {
  if (Object.prototype.hasOwnProperty.call(map, office)) return map[office];
  const code = office.trim().toUpperCase();
  for (const k of Object.keys(map)) if (k.trim().toUpperCase() === code) return map[k];
  return undefined;
}

export function formatGroupedInt(value: number): string {
  const digits = String(value);
  if (digits.length <= 3) return digits;
  let out = "";
  const count = digits.length;
  for (let idx = 0; idx < count; idx++) {
    if (idx > 0 && (count - idx) % 3 === 0) out += ",";
    out += digits[idx];
  }
  return out;
}

/** `ratePer1000` minor units per 1,000 words as "USD 0.32" / "JPY 32". */
export function formatRatePerWord(ratePer1000: number, currency: string, minorUnitsPerMajor: number): string {
  const scale = 1000 * minorUnitsPerMajor;
  const whole = Math.trunc(ratePer1000 / scale);
  const rem = ratePer1000 % scale;
  const fracDigits = minorUnitsPerMajor === 100 ? 5 : minorUnitsPerMajor === 1000 ? 6 : 3;
  const minFracDigits = minorUnitsPerMajor === 100 ? 2 : minorUnitsPerMajor === 1000 ? 3 : 0;
  if (rem === 0 && minFracDigits === 0) return `${currency} ${whole}`;
  let padded = String(rem);
  while (padded.length < fracDigits) padded = "0" + padded;
  const chars = Array.from(padded);
  while (chars.length > minFracDigits && chars[chars.length - 1] === "0") chars.pop();
  if (chars.length === 0) return `${currency} ${whole}`;
  return `${currency} ${whole}.${chars.join("")}`;
}

function stageAllowed(input: PlannerInput, stage: FeeLifecycleStage, phase: FeePhase): boolean {
  return input.includedStages ? input.includedStages.has(stage) : input.includedPhases.has(phase);
}

function yearAllowed(input: PlannerInput, year: number): boolean {
  return input.includedYears ? input.includedYears.has(year) : true;
}

export function optionalLines(args: {
  office: string;
  includeFeeSchedule: boolean;
  isClosedDirectPCT: boolean;
  effectiveRoute: FeeFilingRoute;
  officeFilingDate: string | undefined;
  filingEventDate: string | undefined;
  filingHorizon: HolidayCalendarHorizon | undefined;
  resolvedEntity: string;
  targetCurrency: string;
  existingOfficeLines: FeePlannerLine[];
  input: PlannerInput;
}): FeePlannerLine[] {
  const { office, input } = args;
  if (args.isClosedDirectPCT) return [];
  if (!input.includeAttorneyFees && !input.includeTranslationFees) return [];
  const baseEstimate = input.attorneyFeesTable
    ? attorneyEstimateFor(input.attorneyFeesTable, office)
    : builtinAttorneyDefault(office);
  const out: FeePlannerLine[] = [];
  if (input.includeAttorneyFees) out.push(...buildAttorneyLines(args, baseEstimate));
  if (input.includeTranslationFees && args.includeFeeSchedule) {
    const t = buildTranslationLine(args, baseEstimate);
    if (t) out.push(t);
  }
  return out;
}

function buildAttorneyLines(
  args: Parameters<typeof optionalLines>[0],
  baseEstimate: AttorneyFeeEstimate,
): FeePlannerLine[] {
  const { office, input, officeFilingDate, filingEventDate, filingHorizon, effectiveRoute, resolvedEntity, targetCurrency } = args;
  const override = lookupOverride(office, input.attorneyOverrides);
  const rawCurrency = (override?.currency ?? baseEstimate.currency).trim().toUpperCase();
  const minorUnits = minorUnitsPerMajor(rawCurrency);
  if (minorUnits === undefined) {
    throw new FeeError("badRate", `unknown attorney fee currency ${rawCurrency} for ${office}`);
  }
  const firstFiling = Math.max(0, override?.firstFiling ?? baseEstimate.firstFiling);
  const nationalPhase = Math.max(0, override?.nationalPhase ?? baseEstimate.nationalPhase);
  const examination = Math.max(0, override?.examination ?? baseEstimate.examination);
  const grant = Math.max(0, override?.grant ?? baseEstimate.grant);
  const maintenancePerYear = Math.max(0, override?.maintenancePerYear ?? baseEstimate.maintenancePerYear);
  const citation = override !== undefined ? "Estimate (per-office override)" : "Estimate (attorney-fees.toml)";
  const note = baseEstimate.notes.length === 0 ? undefined : baseEstimate.notes;
  const out: FeePlannerLine[] = [];

  const appendStageLine = (
    suffix: string,
    label: string,
    stage: FeeLifecycleStage,
    phase: FeePhase,
    dueDate: string | undefined,
    effectiveYear: number,
    amount: number,
    calendarHorizon?: HolidayCalendarHorizon,
  ): void => {
    if (!(amount > 0)) return;
    if (!stageAllowed(input, stage, phase)) return;
    const lineID = `${office}:attorney.${suffix}`;
    const included = yearAllowed(input, effectiveYear) && !input.excludedLineIDs.has(lineID);
    const line: FeePlannerLine = {
      id: lineID,
      office,
      label,
      phase,
      dueDate,
      amountMinor: amount,
      currency: rawCurrency,
      minorUnitsPerMajor: minorUnits,
      convertedMinor: convertAmount(amount, rawCurrency, targetCurrency, input.fxRates),
      included,
      citation,
      isUnverified: false,
      resolvedEntity,
      note,
      stage,
      kind: "attorney",
    };
    if (calendarHorizon !== undefined) line.calendarHorizon = calendarHorizon;
    out.push(line);
  };

  const grantYear =
    officeFilingDate !== undefined && input.grantDate !== undefined ? patentYear(officeFilingDate, input.grantDate) : 1;

  if (args.includeFeeSchedule) {
    if (office === "EP-UP") {
      appendStageLine(
        "grant",
        "Est. Attorney / Associate Fee (Unitary Patent Request)",
        "grant",
        "postGrant",
        input.grantDate,
        grantYear,
        grant,
      );
    } else {
      if (effectiveRoute === "pctNationalPhase" && !office.startsWith("WO.")) {
        appendStageLine(
          "nationalPhase",
          "Est. Attorney / Associate Fee (National Phase Entry)",
          "nationalPhase",
          "preGrant",
          filingEventDate,
          1,
          nationalPhase,
          filingHorizon,
        );
      } else {
        appendStageLine(
          "firstFiling",
          "Est. Attorney / Associate Fee (First Filing)",
          "firstFiling",
          "preGrant",
          filingEventDate,
          1,
          firstFiling,
          filingHorizon,
        );
      }
      if (!office.startsWith("WO.")) {
        appendStageLine(
          "examination",
          "Est. Attorney / Associate Fee (Examination & Prosecution)",
          "examination",
          "preGrant",
          undefined,
          1,
          examination,
        );
        appendStageLine(
          "grant",
          "Est. Attorney / Associate Fee (Grant / Issuance)",
          "grant",
          "preGrant",
          input.grantDate,
          grantYear,
          grant,
        );
      }
    }
  }

  if (maintenancePerYear > 0) {
    for (const rLine of args.existingOfficeLines) {
      if (rLine.kind !== "official" || rLine.stage !== "maintenance") continue;
      const sAllowed = input.includedStages ? input.includedStages.has("maintenance") : input.includedPhases.has(rLine.phase);
      const yAllowed = rLine.yearNumber === undefined ? true : yearAllowed(input, rLine.yearNumber);
      if (!(sAllowed && yAllowed)) continue;
      const colon = rLine.id.indexOf(":");
      const stageSuffix = colon >= 0 ? rLine.id.slice(colon + 1) : rLine.id;
      const lineID = `${office}:attorney.maintenance.${stageSuffix}`;
      const maintLine: FeePlannerLine = {
        id: lineID,
        office,
        label: `Est. Attorney / Associate Fee (Maintenance — ${rLine.label})`,
        phase: rLine.phase,
        yearNumber: rLine.yearNumber,
        dueDate: rLine.dueDate,
        amountMinor: maintenancePerYear,
        currency: rawCurrency,
        minorUnitsPerMajor: minorUnits,
        convertedMinor: convertAmount(maintenancePerYear, rawCurrency, targetCurrency, input.fxRates),
        included: !input.excludedLineIDs.has(lineID),
        citation,
        isUnverified: false,
        resolvedEntity,
        note,
        stage: "maintenance",
        kind: "attorney",
      };
      if (rLine.calendarHorizon !== undefined) maintLine.calendarHorizon = rLine.calendarHorizon;
      out.push(maintLine);
    }
  }
  return out;
}

function buildTranslationLine(
  args: Parameters<typeof optionalLines>[0],
  baseEstimate: AttorneyFeeEstimate,
): FeePlannerLine | undefined {
  const { office, input, officeFilingDate, filingEventDate, filingHorizon, effectiveRoute, resolvedEntity, targetCurrency } = args;
  const registry = input.feeSources;
  if (!registry) return undefined;
  const code = office.trim().toUpperCase();
  const source = registry.sources.find((s) => s.office === code);
  if (!source) return undefined;
  if (source.translationRequired !== "required" && source.translationRequired !== "conditional") return undefined;
  if (source.translationScope !== "claimsOnly" && source.translationScope !== "fullSpec") return undefined;

  let stage: FeeLifecycleStage;
  let phase: FeePhase;
  let dueDate: string | undefined;
  if (office === "EP-UP") {
    stage = "grant";
    phase = "postGrant";
    dueDate = input.grantDate;
  } else if (effectiveRoute === "pctNationalPhase" && !office.startsWith("WO.")) {
    stage = "nationalPhase";
    phase = "preGrant";
    dueDate = filingEventDate;
  } else {
    stage = "firstFiling";
    phase = "preGrant";
    dueDate = filingEventDate;
  }
  if (!stageAllowed(input, stage, phase)) return undefined;

  const baseWords = Math.max(0, input.wordCount ?? DEFAULT_SPEC_WORD_COUNT);
  let billableWords: number;
  let scopeLabel: string;
  if (source.translationScope === "claimsOnly") {
    billableWords = Math.max(
      0,
      input.claimsWordCount ?? Math.max(MIN_CLAIMS_WORD_COUNT, Math.trunc((baseWords * 15) / 100)),
    );
    scopeLabel = "Claims Only";
  } else {
    billableWords = baseWords;
    scopeLabel = "Full Spec";
  }
  if (!(billableWords > 0)) return undefined;

  const override = lookupOverride(office, input.translationRateOverrides);
  const transCurrency = (override?.currency ?? baseEstimate.translationCurrency).trim().toUpperCase();
  const minorUnits = minorUnitsPerMajor(transCurrency);
  if (minorUnits === undefined) {
    throw new FeeError("badRate", `unknown translation currency ${transCurrency} for ${office}`);
  }
  const ratePer1000 = Math.max(0, override?.ratePer1000Words ?? baseEstimate.translationRatePer1000Words);
  if (!(ratePer1000 > 0)) return undefined;
  const prod = BigInt(billableWords) * BigInt(ratePer1000) + 500n;
  if (prod > 9223372036854775807n) throw new FeeError("overflow", "translationFee");
  const amountMinor = Number(prod / 1000n);
  if (!(amountMinor > 0)) return undefined;

  const lang = source.translationLanguage.length === 0 ? office : source.translationLanguage;
  const label = `Est. Translation (${lang} — ${scopeLabel}, ${formatGroupedInt(billableWords)} words @ ${formatRatePerWord(
    ratePer1000,
    transCurrency,
    minorUnits,
  )}/word)`;
  const lineID = `${office}:translation`;
  const effectiveYear =
    office === "EP-UP" && officeFilingDate !== undefined && input.grantDate !== undefined
      ? patentYear(officeFilingDate, input.grantDate)
      : 1;
  const included = yearAllowed(input, effectiveYear) && !input.excludedLineIDs.has(lineID);
  const scope = `${source.translationRequired} — ${source.translationScope}`;
  const tLine: FeePlannerLine = {
    id: lineID,
    office,
    label,
    phase,
    dueDate,
    amountMinor,
    currency: transCurrency,
    minorUnitsPerMajor: minorUnits,
    convertedMinor: convertAmount(amountMinor, transCurrency, targetCurrency, input.fxRates),
    included,
    citation:
      override !== undefined ? `Estimate (per-office override; ${scope})` : `Estimate (attorney-fees.toml; ${scope})`,
    isUnverified: false,
    resolvedEntity,
    note: source.translationNote.length === 0 ? undefined : source.translationNote,
    stage,
    kind: "translation",
  };
  if (office !== "EP-UP" && filingHorizon !== undefined) tLine.calendarHorizon = filingHorizon;
  return tLine;
}

export function zeroStageSubtotals(): FeeStageSubtotals {
  return { firstFiling: 0, nationalPhase: 0, examination: 0, grant: 0, maintenance: 0 };
}

export function zeroKindSubtotals(): FeeKindSubtotals {
  return { official: 0, attorney: 0, translation: 0 };
}

/** Stage & kind subtotals over included lines (native currency subset when `nativeCurrency` is set, else converted). */
export function computeSubtotals(
  lines: FeePlannerLine[],
  nativeCurrency: string | undefined,
): { stage: FeeStageSubtotals; kind: FeeKindSubtotals } {
  const stage = zeroStageSubtotals();
  const kind = zeroKindSubtotals();
  for (const line of lines) {
    if (!line.included) continue;
    let value: number;
    if (nativeCurrency !== undefined) {
      if (line.currency !== nativeCurrency) continue;
      value = line.amountMinor;
    } else {
      if (line.convertedMinor === undefined) continue;
      value = line.convertedMinor;
    }
    if (line.stage !== "postGrantRemedy") stage[line.stage] += value;
    kind[line.kind] += value;
  }
  return { stage, kind };
}
