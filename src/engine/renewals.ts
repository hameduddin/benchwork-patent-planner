// Renewal / maintenance fee timelines. Port of PTFees Impl/RenewalsImpl.swift and Interface/Renewals.swift.

import { addMonths, formatDate, isDate, maxStr, monthEnd, parseDate } from "./dates.ts";
import { FeeError } from "./errors.ts";
import { checkExpr, evaluateExpr, FeeVariable, withFeeVariableDefaults } from "./feeEngine.ts";
import type {
  FeeNeed,
  FeeRow,
  RenewalInput,
  RenewalLine,
  RenewalSchedule,
  RenewalStage,
  RenewalStatus,
  RenewalTimeline,
} from "./types.ts";

export const RenewalEvent = {
  pctEntry: "pctEntry",
} as const;

const KNOWN_RENEWAL_EVENTS: ReadonlySet<string> = new Set(Object.values(RenewalEvent));

export function renewalScheduleProblems(s: RenewalSchedule): string[] {
  const out: string[] = [];
  if (!isDate(s.asOf)) out.push(`asOf ${s.asOf} is not a date`);
  if (s.verifiedOn.length > 0 && !isDate(s.verifiedOn)) out.push(`verifiedOn ${s.verifiedOn} is not a date`);
  if (s.sourceURL.length === 0) out.push("empty sourceURL");
  if (s.minorUnitsPerMajor <= 0) out.push("minorUnitsPerMajor must be positive");
  if (s.entities.length === 0 || new Set(s.entities).size !== s.entities.length) {
    out.push("empty or duplicate entities");
  }
  if (s.endsAtGrant && s.startsAfterGrant === true) out.push("endsAtGrant and startsAfterGrant cannot both be true");
  if (s.maxTermYearsFromFiling !== undefined && s.maxTermYearsFromFiling <= 0) {
    out.push("maxTermYearsFromFiling must be positive");
  }
  if (s.graceMonths < 0) out.push("negative graceMonths");
  if (s.earlyMonths !== undefined && s.earlyMonths < 0) out.push("negative earlyMonths");
  if (s.lateGrant) {
    const lg = s.lateGrant;
    if (lg.monthsAfterGrant <= 0) out.push("lateGrant.monthsAfterGrant must be positive");
    if (lg.citation.trim().length === 0) out.push("lateGrant: empty citation");
    if (!lg.sourceURL.startsWith("https://")) out.push("lateGrant: sourceURL must be https://");
    if (s.basis !== "filing" || s.startsAfterGrant !== true) {
      out.push("lateGrant needs basis filing and startsAfterGrant");
    }
  }
  if (s.grantYear) {
    const gy = s.grantYear;
    if (gy.citation.trim().length === 0) out.push("grantYear: empty citation");
    if (!gy.sourceURL.startsWith("https://")) out.push("grantYear: sourceURL must be https://");
    if (s.basis !== "filing" || s.startsAfterGrant !== true) {
      out.push("grantYear needs basis filing and startsAfterGrant");
    }
    if (s.lateGrant !== undefined) out.push("grantYear and lateGrant cannot both be set");
  }
  const entitySet = new Set(s.entities);
  const checkRows = (owner: string, rows: FeeRow[]): void => {
    if (rows.length === 0) out.push(`${owner}: no rows`);
    for (const row of rows) {
      if (!isDate(row.effectiveFrom)) out.push(`${owner}: bad date ${row.effectiveFrom}`);
      const keys = new Set(Object.keys(row.amounts));
      const same = keys.size === entitySet.size && [...keys].every((k) => entitySet.has(k));
      if (!same) out.push(`${owner}: row ${row.effectiveFrom} does not price exactly the schedule's entities`);
      if (Object.values(row.amounts).some((a) => a < 0)) out.push(`${owner}: negative amount`);
    }
    const dates = rows.map((r) => r.effectiveFrom);
    const sorted = [...dates].sort();
    if (dates.some((d, i) => d !== sorted[i]) || new Set(dates).size !== dates.length) {
      out.push(`${owner}: rows not in ascending effectiveFrom order, or duplicated`);
    }
  };
  if (s.stages.length === 0) out.push("no stages");
  const ids = new Set<string>();
  const minMonths = s.grantYear === undefined ? 1 : 0;
  for (const stage of s.stages) {
    if (ids.has(stage.id)) out.push(`duplicate stage id ${stage.id}`);
    ids.add(stage.id);
    if (stage.monthsFromBasis < minMonths) out.push(`${stage.id}: monthsFromBasis must be positive`);
    if (stage.earlyMonths !== undefined && stage.earlyMonths < 0) out.push(`${stage.id}: negative earlyMonths`);
    if (stage.deferredTo !== undefined && !KNOWN_RENEWAL_EVENTS.has(stage.deferredTo)) {
      out.push(`${stage.id}: unknown deferredTo '${stage.deferredTo}'`);
    }
    checkRows(stage.id, stage.rows);
    if (stage.perUnit) {
      const issues: string[] = [];
      checkExpr(stage.perUnit.units, issues);
      for (const e of issues) out.push(`${stage.id} per-unit part: ${e}`);
      checkRows(`${stage.id} per-unit part`, stage.perUnit.rows);
    }
  }
  const months = s.stages.map((st) => st.monthsFromBasis);
  const sortedMonths = [...months].sort((a, b) => a - b);
  if (months.some((m, i) => m !== sortedMonths[i]) || new Set(months).size !== months.length) {
    out.push("stages not in ascending monthsFromBasis order, or duplicated");
  }
  if (s.surcharge) {
    const sc = s.surcharge;
    if (sc.rows !== undefined && sc.percent === undefined) checkRows("surcharge", sc.rows);
    else if (sc.rows === undefined && sc.percent !== undefined) {
      if (sc.percent < 0 || sc.percent > 1000) out.push("surcharge percent out of range");
    } else out.push("surcharge needs exactly one of rows, percent");
  }
  return out;
}

function rowInForce(rows: FeeRow[], date: string): FeeRow | undefined {
  let best: FeeRow | undefined;
  for (const r of rows) if (r.effectiveFrom <= date && (best === undefined || best.effectiveFrom < r.effectiveFrom)) best = r;
  return best;
}

function amountFor(row: FeeRow | undefined, entity: string): number | undefined {
  if (!row || !Object.prototype.hasOwnProperty.call(row.amounts, entity)) return undefined;
  return row.amounts[entity];
}

function lateGrantRenewalDate(s: RenewalSchedule, basisDate: string, grantDate: string | undefined): string | undefined {
  if (!s.lateGrant || s.basis !== "filing" || grantDate === undefined || s.stages.length === 0) return undefined;
  const firstAnniversary = addMonths(basisDate, s.stages[0].monthsFromBasis);
  if (firstAnniversary === undefined) return undefined;
  const threshold = addMonths(firstAnniversary, -s.lateGrant.monthsAfterGrant);
  if (threshold === undefined || !(grantDate > threshold)) return undefined;
  return addMonths(grantDate, s.lateGrant.monthsAfterGrant);
}

function isGrantYear(
  s: RenewalSchedule,
  stage: RenewalStage,
  anniversary: string,
  basisDate: string,
  grantDate: string | undefined,
): boolean {
  if (s.grantYear === undefined || grantDate === undefined || !(anniversary <= grantDate)) return false;
  const next = addMonths(basisDate, stage.monthsFromBasis + 12);
  if (next === undefined) return false;
  return grantDate < next;
}

interface StageAmount {
  amount?: number;
  units?: number;
  unitAmount?: number;
  effectiveFrom?: string;
  isLatest: boolean;
  missing?: string;
}

function priceStage(
  stage: RenewalStage,
  entity: string,
  due: string,
  variables: Record<string, number>,
): StageAmount {
  const base = rowInForce(stage.rows, due);
  const baseAmount = amountFor(base, entity);
  if (!base || baseAmount === undefined) return { isLatest: false };
  const lastBase = stage.rows.length > 0 ? stage.rows[stage.rows.length - 1].effectiveFrom : undefined;
  const out: StageAmount = {
    amount: baseAmount,
    effectiveFrom: base.effectiveFrom,
    isLatest: base.effectiveFrom === lastBase,
  };
  if (!stage.perUnit) return out;
  const perUnit = stage.perUnit;
  let units: number;
  try {
    units = Math.max(0, evaluateExpr(perUnit.units, variables));
  } catch (e) {
    if (e instanceof FeeError && e.kind === "unknownVariable") {
      out.missing = String(e.detail);
      return out;
    }
    throw e;
  }
  const row = rowInForce(perUnit.rows, due);
  out.units = units;
  out.unitAmount = amountFor(row, entity);
  if (!(units > 0)) return out;
  if (!row || out.unitAmount === undefined) {
    return { units, isLatest: false };
  }
  const extra = out.unitAmount * units;
  const sum = baseAmount + extra;
  if (!Number.isSafeInteger(extra) || !Number.isSafeInteger(sum)) {
    throw new FeeError("overflow", stage.id);
  }
  const lastPerUnit = perUnit.rows.length > 0 ? perUnit.rows[perUnit.rows.length - 1].effectiveFrom : undefined;
  out.amount = sum;
  out.effectiveFrom = maxStr(base.effectiveFrom, row.effectiveFrom);
  out.isLatest = out.isLatest && row.effectiveFrom === lastPerUnit;
  return out;
}

/** RenewalTimeline.baseOnlyNote(for:). */
export function renewalBaseOnlyNote(timeline: RenewalTimeline, stageID: string): string | undefined {
  const need = timeline.needsInput?.find((n) => n.itemID === stageID);
  if (!need) return undefined;
  return need.variable === FeeVariable.claimCount
    ? "Base fee only: the per-claim part is not included, because the number of claims is missing."
    : `Base fee only: the per-unit part is not included, because ${need.variable} is missing.`;
}

/** RenewalEngine.timeline. */
export function renewalTimeline(s: RenewalSchedule, input: RenewalInput): RenewalTimeline {
  const issues = renewalScheduleProblems(s);
  if (issues.length > 0) throw new FeeError("invalidSchedule", issues);
  if (!s.entities.includes(input.entity)) throw new FeeError("unknownEntity", input.entity);
  if (!isDate(input.projectionDate)) throw new FeeError("badDate", input.projectionDate);
  for (const d of [input.filingDate, input.grantDate]) {
    if (d !== undefined && !isDate(d)) throw new FeeError("badDate", d);
  }
  if (input.filingDate !== undefined && input.grantDate !== undefined && input.grantDate < input.filingDate) {
    throw new FeeError("inconsistentDates", `grantDate ${input.grantDate} is before filingDate ${input.filingDate}`);
  }
  const known = new Set(s.stages.map((st) => st.id));
  const unknown = input.paid.find((p) => !known.has(p));
  if (unknown !== undefined) throw new FeeError("unknownStage", unknown);
  let basisDate: string;
  if (s.basis === "grant") {
    if (input.grantDate === undefined) throw new FeeError("missingDate", "grantDate");
    basisDate = input.grantDate;
  } else {
    if (input.filingDate === undefined) throw new FeeError("missingDate", "filingDate");
    basisDate = input.filingDate;
  }
  const today = input.projectionDate;
  const base = {
    office: s.office,
    currency: s.currency,
    minorUnitsPerMajor: s.minorUnitsPerMajor,
    scheduleAsOf: s.asOf,
    entity: input.entity,
    basis: s.basis,
    basisDate,
    projectionDate: today,
  };
  if (s.startsAfterGrant === true && input.grantDate === undefined) {
    return { ...base, lines: [], outstanding: 0, outstandingWithSurcharges: 0, unpriced: [], notes: s.notes };
  }
  let maxExpiry: string | undefined;
  let maxExpiryYears: number | undefined;
  if (s.basis === "grant" && input.filingDate !== undefined) {
    const maxY = s.maxTermYearsFromFiling ?? 20;
    maxExpiryYears = maxY;
    maxExpiry = addMonths(input.filingDate, maxY * 12);
  }
  const paid = new Set(input.paid);
  const lateDate = lateGrantRenewalDate(s, basisDate, input.grantDate);
  const grantedByEPO = input.grantedByEPO ?? false;
  const variables = withFeeVariableDefaults(input.variables ?? {});
  // A negative count is no count: it must not price as zero claims.
  if (
    Object.prototype.hasOwnProperty.call(variables, FeeVariable.claimCount) &&
    variables[FeeVariable.claimCount] < 0
  ) {
    delete variables[FeeVariable.claimCount];
  }
  const lines: RenewalLine[] = [];
  const unpriced: string[] = [];
  const needs: FeeNeed[] = [];
  const omittedAfterExpiry: string[] = [];
  let outstanding = 0;
  let graceSurchargeTotal = 0;
  for (const stage of s.stages) {
    const anniversary = addMonths(basisDate, stage.monthsFromBasis);
    if (anniversary === undefined) throw new FeeError("badDate", basisDate);
    if (s.endsAtGrant && input.grantDate !== undefined && anniversary >= input.grantDate) break;
    const isLate = lateDate !== undefined && anniversary <= lateDate;
    const owesEarlierYears = isLate && !grantedByEPO;
    const dueAtGrant = isGrantYear(s, stage, anniversary, basisDate, input.grantDate);
    if (
      s.startsAfterGrant === true &&
      !owesEarlierYears &&
      !dueAtGrant &&
      input.grantDate !== undefined &&
      anniversary < input.grantDate
    ) {
      continue;
    }
    let due: string;
    let saWindowOpens: string | undefined;
    let saGraceEnds: string | undefined;
    const basisParsed = parseDate(basisDate);
    if (s.office === "SA" && s.basis === "filing" && basisParsed !== undefined) {
      // Saudi Arabia (SAIP): annual fees are payable Jan 1–Mar 31 starting the calendar year after filing,
      // with a 3-month grace period Apr 1–Jun 30 (Saudi Patent Law Art. 19; documented in renewals-sa.toml) (N7).
      const yearOffset = Math.max(1, Math.trunc(stage.monthsFromBasis / 12));
      const dueYear = basisParsed[0] + yearOffset;
      saWindowOpens = formatDate(dueYear, 1, 1);
      due = formatDate(dueYear, 3, 31);
      saGraceEnds = formatDate(dueYear, 6, 30);
    } else if (s.office === "ID" && s.basis === "filing" && !isLate) {
      // Indonesia (Law 65/2024): annual fees fall due 1 month before each filing anniversary (N7).
      due = addMonths(anniversary, -1) ?? anniversary;
    } else {
      const renewalDate = isLate && lateDate !== undefined ? lateDate : anniversary;
      due = s.dueRule === "sameDay" ? renewalDate : (monthEnd(renewalDate) ?? renewalDate);
    }
    if (dueAtGrant && input.grantDate !== undefined) due = input.grantDate;
    const nominalDue = due;
    let deferred = false;
    if (
      stage.deferredTo !== undefined &&
      input.eventDates !== undefined &&
      Object.prototype.hasOwnProperty.call(input.eventDates, stage.deferredTo)
    ) {
      const d = input.eventDates[stage.deferredTo];
      if (isDate(d) && d > due) {
        due = d;
        deferred = true;
      }
    }
    // Grant-anchored schedules with a statutory filing-date term cap (e.g. US, JP, KR 20-year term from filing):
    // exclude stages whose due date / period starts on or after `filingDate + maxTermYearsFromFiling` (T11).
    if (maxExpiry !== undefined && (anniversary >= maxExpiry || due >= maxExpiry)) {
      omittedAfterExpiry.push(stage.label);
      continue;
    }
    const early = stage.earlyMonths ?? s.earlyMonths;
    let opens: string | undefined;
    let graceEnds: string;
    if (saWindowOpens !== undefined && saGraceEnds !== undefined) {
      opens = saWindowOpens;
      graceEnds = saGraceEnds;
    } else if (deferred) {
      opens = early === undefined ? undefined : addMonths(nominalDue, -early);
      graceEnds = addMonths(due, s.graceMonths) ?? due;
    } else if (s.countFromBasis) {
      opens = early === undefined ? undefined : addMonths(basisDate, stage.monthsFromBasis - early);
      graceEnds = addMonths(basisDate, stage.monthsFromBasis + s.graceMonths) ?? due;
    } else {
      opens = early === undefined ? undefined : addMonths(due, -early);
      const end = addMonths(due, s.graceMonths) ?? due;
      graceEnds = s.dueRule === "monthEnd" ? (monthEnd(end) ?? end) : end;
    }
    if (isLate && input.grantDate !== undefined) opens = input.grantDate;
    if (dueAtGrant) graceEnds = due;
    const settledAtGrant = dueAtGrant && input.grantDate !== undefined && input.grantDate <= today;
    let status: RenewalStatus;
    if (paid.has(stage.id) || settledAtGrant) status = "paid";
    else if (opens !== undefined && today < opens) status = "upcoming";
    else if (today <= due) status = "open";
    else if (today <= graceEnds) status = "grace";
    else status = "pastGrace";
    // Stages in `.grace` (`today > due`) must be priced at `max(due, today)` so fee revisions
    // taking effect during the grace window apply accurately to both base fee and surcharge.
    const pricingDate = status === "grace" ? maxStr(due, today) : due;
    const price = priceStage(stage, input.entity, pricingDate, variables);
    const amount = price.amount;
    if (price.missing !== undefined) needs.push({ itemID: stage.id, variable: price.missing });
    let surcharge: number | undefined;
    if (s.surcharge && !dueAtGrant) {
      const sc = s.surcharge;
      if (sc.percent !== undefined && amount !== undefined) {
        const v = amount * sc.percent;
        if (!Number.isSafeInteger(v)) throw new FeeError("overflow", stage.id);
        surcharge = Math.trunc(v / 100);
      } else if (sc.rows !== undefined) {
        surcharge = amountFor(rowInForce(sc.rows, pricingDate), input.entity);
      }
    }
    if (amount === undefined) unpriced.push(stage.id);
    if (amount !== undefined && (status === "upcoming" || status === "open" || status === "grace")) {
      outstanding += amount;
      if (!Number.isSafeInteger(outstanding)) throw new FeeError("overflow", "outstanding");
    }
    if (status === "grace" && surcharge !== undefined) {
      graceSurchargeTotal += surcharge;
      if (!Number.isSafeInteger(graceSurchargeTotal)) throw new FeeError("overflow", "outstandingWithSurcharges");
    }
    const line: RenewalLine = {
      stageID: stage.id,
      label: stage.label,
      citation: stage.citation,
      dueDate: due,
      graceEnds,
      atLatestKnownRate: pricingDate > today && price.isLatest,
      status,
    };
    if (opens !== undefined) line.windowOpens = opens;
    if (amount !== undefined) line.amount = amount;
    if (surcharge !== undefined) line.surcharge = surcharge;
    if (price.effectiveFrom !== undefined) line.effectiveFrom = price.effectiveFrom;
    if (price.units !== undefined) line.units = price.units;
    if (price.unitAmount !== undefined) line.unitAmount = price.unitAmount;
    if (dueAtGrant) line.dueAtGrant = true;
    lines.push(line);
  }
  const outstandingWithSurcharges = outstanding + graceSurchargeTotal;
  if (!Number.isSafeInteger(outstandingWithSurcharges)) {
    throw new FeeError("overflow", "outstandingWithSurcharges");
  }
  const notes = [...s.notes];
  if (omittedAfterExpiry.length > 0 && maxExpiry !== undefined && maxExpiryYears !== undefined && input.filingDate !== undefined) {
    notes.push(
      `${s.office}: Omitted post-expiry maintenance stage(s) (${omittedAfterExpiry.join(", ")}) falling on or after the estimated ${maxExpiryYears}-year statutory term expiry (${maxExpiry}) from filing (${input.filingDate}); patent term adjustment or extension may extend actual expiry.`,
    );
  }
  const timeline: RenewalTimeline = { ...base, lines, outstanding, outstandingWithSurcharges, unpriced, notes };
  if (needs.length > 0) timeline.needsInput = needs;
  return timeline;
}
