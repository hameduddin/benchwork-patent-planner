// Fee expression evaluation, schedule checks and projection.
// Port of PTFees Impl/FeeEngineImpl.swift and Interface/FeeCounting.swift (FeeVariable, FeeClaimCounts.variables).

import { isDate } from "./dates.ts";
import { FeeError } from "./errors.ts";
import type {
  FeeClaimCounts,
  FeeExpr,
  FeeItem,
  FeeLine,
  FeeNeed,
  FeePredicate,
  FeeProjection,
  FeeProjectionInput,
  FeeSchedule,
  FeeTotal,
} from "./types.ts";

export const FeeVariable = {
  claimCount: "claimCount",
  independentCount: "independentCount",
  hasMultipleDependent: "hasMultipleDependent",
  pageCount: "pageCount",
  sheetCount: "sheetCount",
  paidClaimCount: "paidClaimCount",
  paidIndependentCount: "paidIndependentCount",
  paidMultipleDependent: "paidMultipleDependent",
  filingPaid: "filingPaid",
  examinationPaid: "examinationPaid",
  paperFiling: "paperFiling",
  nonDocx: "nonDocx",
  isaUS: "isaUS",
  isaEP: "isaEP",
  isaCA: "isaCA",
  isaKR: "isaKR",
  isaAU: "isaAU",
  isaJP: "isaJP",
  isaSG: "isaSG",
  pctNationalPhase: "pctNationalPhase",
  searchRequested: "searchRequested",
  idsCitationCount: "idsCitationCount",
  continuingAgeYears: "continuingAgeYears",
  rceCount: "rceCount",
  eotMonths: "eotMonths",
  epExtBA: "epExtBA",
  epValGE: "epValGE",
  epValKH: "epValKH",
  epValLA: "epValLA",
  epValMA: "epValMA",
  epValTN: "epValTN",
} as const;

export const allFeeVariables: ReadonlySet<string> = new Set(Object.values(FeeVariable));

const SIZE_THRESHOLD_VARIABLES: ReadonlySet<string> = new Set([
  FeeVariable.claimCount,
  FeeVariable.independentCount,
  FeeVariable.pageCount,
  FeeVariable.sheetCount,
]);

const SIZE_PREDICATE_VARIABLES: ReadonlySet<string> = new Set([
  ...SIZE_THRESHOLD_VARIABLES,
  FeeVariable.hasMultipleDependent,
]);

function exprReferences(expr: FeeExpr, variables: ReadonlySet<string>): boolean {
  if ("const" in expr) return false;
  if ("var" in expr) return variables.has(expr.var);
  return expr.args.some((arg) => exprReferences(arg, variables));
}

function exprHasSizeThreshold(expr: FeeExpr): boolean {
  if ("const" in expr || "var" in expr) return false;
  if (expr.op === "sub") {
    const [lhs, rhs] = expr.args;
    if (lhs !== undefined && exprReferences(lhs, SIZE_THRESHOLD_VARIABLES)) return true;
    return (lhs !== undefined && exprHasSizeThreshold(lhs)) || (rhs !== undefined && exprHasSizeThreshold(rhs));
  }
  return expr.args.some((arg) => exprHasSizeThreshold(arg));
}

function predicateTestsSizeThreshold(predicate: FeePredicate): boolean {
  switch (predicate.op) {
    case "and":
    case "or":
      return predicate.args.some((arg) => predicateTestsSizeThreshold(arg));
    case "not":
      return predicateTestsSizeThreshold(predicate.arg);
    default:
      return (
        exprReferences(predicate.lhs, SIZE_PREDICATE_VARIABLES) ||
        exprReferences(predicate.rhs, SIZE_PREDICATE_VARIABLES)
      );
  }
}

/**
 * Structurally classifies whether a schedule item is a claim-count, page/sheet-size, or
 * multiple-dependent threshold surcharge directly from its typed `units`/`predicate` AST.
 */
export function isExcessSizeSurcharge(item: FeeItem): boolean {
  if (item.units !== undefined && exprHasSizeThreshold(item.units)) return true;
  if (item.predicate !== undefined && predicateTestsSizeThreshold(item.predicate)) return true;
  return false;
}

export const FeeTrigger = {
  filing: "filing",
  amendment: "amendment",
  examinationRequest: "examinationRequest",
  allowance: "allowance",
  finalFee: "finalFee",
  grant: "grant",
} as const;

export const feeTriggerOrder: readonly string[] = [
  "filing",
  "amendment",
  "examinationRequest",
  "allowance",
  "finalFee",
  "grant",
];

/** FeeClaimCounts.variables. */
export function claimCountVariables(c: FeeClaimCounts): Record<string, number> {
  return {
    claimCount: c.claimCount,
    independentCount: c.independentCount,
    hasMultipleDependent: c.multipleDependentClaims > 0 ? 1 : 0,
  };
}

function has(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

const I64_MAX = 9223372036854775807n;
const I64_MIN = -9223372036854775808n;

function checked(v: bigint): number {
  if (v > I64_MAX || v < I64_MIN) throw new FeeError("overflow", "expression");
  return Number(v);
}

export function evaluateExpr(expr: FeeExpr, v: Record<string, number>): number {
  if ("const" in expr) return expr.const;
  if ("var" in expr) {
    if (!has(v, expr.var)) throw new FeeError("unknownVariable", expr.var);
    return v[expr.var];
  }
  const args = expr.args;
  switch (expr.op) {
    case "add": {
      let acc = 0n;
      for (const a of args) acc = BigInt(checked(acc + BigInt(evaluateExpr(a, v))));
      return Number(acc);
    }
    case "mul": {
      let acc = 1n;
      for (const a of args) acc = BigInt(checked(acc * BigInt(evaluateExpr(a, v))));
      return Number(acc);
    }
    case "sub": {
      const l = evaluateExpr(args[0], v);
      const r = evaluateExpr(args[1], v);
      return checked(BigInt(l) - BigInt(r));
    }
    case "ceilDiv": {
      const a = evaluateExpr(args[0], v);
      const b = evaluateExpr(args[1], v);
      if (!(b > 0)) throw new FeeError("badDivisor", b);
      if (!(a > 0)) return 0;
      return Math.trunc((a - 1) / b) + 1;
    }
    case "max": {
      const values = args.map((a) => evaluateExpr(a, v));
      return values.length === 0 ? 0 : Math.max(...values);
    }
    case "min": {
      const values = args.map((a) => evaluateExpr(a, v));
      return values.length === 0 ? 0 : Math.min(...values);
    }
  }
}

export function evaluatePredicate(p: FeePredicate, v: Record<string, number>): boolean {
  switch (p.op) {
    case "and":
      for (const q of p.args) if (!evaluatePredicate(q, v)) return false;
      return true;
    case "or":
      for (const q of p.args) if (evaluatePredicate(q, v)) return true;
      return false;
    case "not":
      return !evaluatePredicate(p.arg, v);
    default: {
      const a = evaluateExpr(p.lhs, v);
      const b = evaluateExpr(p.rhs, v);
      switch (p.op) {
        case "gt":
          return a > b;
        case "gte":
          return a >= b;
        case "lt":
          return a < b;
        case "lte":
          return a <= b;
        case "eq":
          return a === b;
      }
    }
  }
}

export function checkExpr(e: FeeExpr, out: string[]): void {
  if ("const" in e) return;
  if ("var" in e) {
    if (!allFeeVariables.has(e.var)) out.push(`unknown variable ${e.var}`);
    return;
  }
  switch (e.op) {
    case "add":
    case "mul":
    case "max":
    case "min":
      if (e.args.length === 0) out.push("an operation with no args");
      for (const x of e.args) checkExpr(x, out);
      return;
    case "sub":
      checkExpr(e.args[0], out);
      checkExpr(e.args[1], out);
      return;
    case "ceilDiv": {
      checkExpr(e.args[0], out);
      checkExpr(e.args[1], out);
      const r = e.args[1];
      if ("const" in r && r.const <= 0) out.push(`ceilDiv by ${r.const}`);
      return;
    }
  }
}

function checkPredicate(p: FeePredicate, out: string[]): void {
  switch (p.op) {
    case "and":
    case "or":
      if (p.args.length === 0) out.push("an operation with no args");
      for (const x of p.args) checkPredicate(x, out);
      return;
    case "not":
      checkPredicate(p.arg, out);
      return;
    default:
      checkExpr(p.lhs, out);
      checkExpr(p.rhs, out);
  }
}

/** Problems in a schedule (empty = valid). */
export function feeScheduleProblems(s: FeeSchedule): string[] {
  const out: string[] = [];
  if (!isDate(s.asOf)) out.push(`asOf ${s.asOf} is not a date`);
  if (s.verifiedOn.length > 0 && !isDate(s.verifiedOn)) out.push(`verifiedOn ${s.verifiedOn} is not a date`);
  if (s.sourceURL.length === 0) out.push("empty sourceURL");
  if (s.minorUnitsPerMajor <= 0) out.push("minorUnitsPerMajor must be positive");
  if (s.entities.length === 0) out.push("no entities");
  if (new Set(s.entities).size !== s.entities.length) out.push("duplicate entities");
  const uniqueEntities = [...new Set(s.entities)];
  const ids = new Set<string>();
  for (const item of s.items) {
    if (ids.has(item.id)) out.push(`${item.id}: duplicate id`);
    ids.add(item.id);
    if (!feeTriggerOrder.includes(item.trigger)) out.push(`${item.id}: unknown trigger ${item.trigger}`);
    if (item.citation.length === 0) out.push(`${item.id}: empty citation`);
    if (item.rows.length === 0) out.push(`${item.id}: no rows`);
    const exprIssues: string[] = [];
    if (item.predicate) checkPredicate(item.predicate, exprIssues);
    if (item.units) checkExpr(item.units, exprIssues);
    for (const e of exprIssues) out.push(`${item.id}: ${e}`);
    let previous = "";
    for (const row of item.rows) {
      if (!isDate(row.effectiveFrom)) out.push(`${item.id}: bad date ${row.effectiveFrom}`);
      if (row.effectiveFrom <= previous) out.push(`${item.id}: rows not ascending at ${row.effectiveFrom}`);
      previous = row.effectiveFrom;
      for (const entity of uniqueEntities) {
        if (!has(row.amounts, entity)) out.push(`${item.id} ${row.effectiveFrom}: no amount for ${entity}`);
      }
      const keys = Object.keys(row.amounts).sort();
      for (const entity of keys) {
        if (row.amounts[entity] < 0) out.push(`${item.id} ${row.effectiveFrom}: negative amount for ${entity}`);
      }
      for (const entity of keys) {
        if (!s.entities.includes(entity)) out.push(`${item.id} ${row.effectiveFrom}: unknown entity ${entity}`);
      }
    }
  }
  return out;
}

/** Opt-in variables that mean "none/no" (`0`) when the caller does not give them. */
const OPT_IN_ZERO_VARIABLES: readonly string[] = [
  FeeVariable.pctNationalPhase,
  FeeVariable.searchRequested,
  FeeVariable.isaKR,
  FeeVariable.isaAU,
  FeeVariable.isaJP,
  FeeVariable.isaSG,
  FeeVariable.idsCitationCount,
  FeeVariable.continuingAgeYears,
  FeeVariable.rceCount,
  FeeVariable.eotMonths,
  FeeVariable.epExtBA,
  FeeVariable.epValGE,
  FeeVariable.epValKH,
  FeeVariable.epValLA,
  FeeVariable.epValMA,
  FeeVariable.epValTN,
];

export function withFeeVariableDefaults(variables: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = { ...variables };
  for (const key of OPT_IN_ZERO_VARIABLES) {
    if (!has(out, key)) out[key] = 0;
  }
  return out;
}

/** Prices every applicable item of `s` for `input` (FeeEngine.project). */
export function projectFees(s: FeeSchedule, input: FeeProjectionInput): FeeProjection {
  const issues = feeScheduleProblems(s);
  if (issues.length > 0) throw new FeeError("invalidSchedule", issues);
  if (!s.entities.includes(input.entity)) throw new FeeError("unknownEntity", input.entity);
  if (!isDate(input.projectionDate)) throw new FeeError("badDate", input.projectionDate);
  for (const trigger of Object.keys(input.eventDates).sort()) {
    const d = input.eventDates[trigger];
    if (!feeTriggerOrder.includes(trigger)) throw new FeeError("unknownTrigger", trigger);
    if (!isDate(d)) throw new FeeError("badDate", d);
  }
  const variables = withFeeVariableDefaults(input.variables);
  const lines: FeeLine[] = [];
  const unpriced: string[] = [];
  const needs: FeeNeed[] = [];
  for (const item of s.items) {
    let applies: boolean;
    let units: number;
    try {
      applies = item.predicate ? evaluatePredicate(item.predicate, variables) : true;
      units = applies ? Math.max(0, item.units ? evaluateExpr(item.units, variables) : 1) : 0;
    } catch (e) {
      if (e instanceof FeeError && e.kind === "unknownVariable") {
        needs.push({ itemID: item.id, variable: String(e.detail) });
        continue;
      }
      throw e;
    }
    if (!applies || !(units > 0)) continue;
    const eventDate = has(input.eventDates, item.trigger) ? input.eventDates[item.trigger] : input.projectionDate;
    let row: (typeof item.rows)[number] | undefined;
    for (const r of item.rows) {
      if (r.effectiveFrom <= eventDate && (row === undefined || row.effectiveFrom < r.effectiveFrom)) row = r;
    }
    if (!row || !has(row.amounts, input.entity)) {
      unpriced.push(item.id);
      continue;
    }
    const unit = row.amounts[input.entity];
    const amount = unit * units;
    if (!Number.isSafeInteger(amount)) throw new FeeError("overflow", item.id);
    const line: FeeLine = {
      itemID: item.id,
      label: item.label,
      trigger: item.trigger,
      citation: item.citation,
      eventDate,
      effectiveFrom: row.effectiveFrom,
      units,
      unitAmount: unit,
      amount,
    };
    if (item.note !== undefined) line.note = item.note;
    lines.push(line);
  }
  const byTrigger = new Map<string, number>();
  for (const line of lines) byTrigger.set(line.trigger, (byTrigger.get(line.trigger) ?? 0) + line.amount);
  const totals: FeeTotal[] = feeTriggerOrder
    .filter((t) => byTrigger.has(t))
    .map((t) => ({ trigger: t, amount: byTrigger.get(t) ?? 0 }));
  let total = 0;
  for (const t of totals) total += t.amount;
  return {
    office: s.office,
    currency: s.currency,
    minorUnitsPerMajor: s.minorUnitsPerMajor,
    scheduleAsOf: s.asOf,
    entity: input.entity,
    projectionDate: input.projectionDate,
    lines,
    totals,
    total,
    unpriced,
    needsInput: needs,
  };
}
