// Custom rules: value edits layered over the bundled data, kept in this browser.
// Edits never change formulas or conditions; they replace numbers only.

import type { DeadlineRule, EngineData, FeeSchedule, RenewalSchedule } from "../engine/types.ts";

/** Amounts are integer minor units, keyed by entity tier. */
export type EntityAmounts = Record<string, number>;

export interface RuleEdits {
  /** office -> fee item id -> entity -> amount */
  fees: Record<string, Record<string, EntityAmounts>>;
  /** office -> renewal stage id -> entity -> amount */
  renewals: Record<string, Record<string, EntityAmounts>>;
  /** office -> grace period months */
  grace: Record<string, number>;
  /** deadline rule id -> enabled flag and/or term offsets (by term index) */
  deadlines: Record<string, { enabled?: boolean; terms?: Record<number, { months: number; days: number }> }>;
  /** Optional effective-date scope for fee edits: office -> item id -> effectiveFrom (T10). */
  feeRowDates?: Record<string, Record<string, string>>;
  /** Optional effective-date scope for renewal edits: office -> stage id -> effectiveFrom (T10). */
  renewalRowDates?: Record<string, Record<string, string>>;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function emptyRuleEdits(): RuleEdits {
  return { fees: {}, renewals: {}, grace: {}, deadlines: {} };
}

export function countEdits(r: RuleEdits | null | undefined): number {
  if (!isObj(r)) return 0;
  let n = 0;
  if (isObj(r.fees)) {
    for (const o of Object.values(r.fees)) if (isObj(o)) for (const e of Object.values(o)) if (isObj(e)) n += Object.keys(e).length;
  }
  if (isObj(r.renewals)) {
    for (const o of Object.values(r.renewals)) if (isObj(o)) for (const e of Object.values(o)) if (isObj(e)) n += Object.keys(e).length;
  }
  if (isObj(r.grace)) n += Object.keys(r.grace).length;
  if (isObj(r.deadlines)) {
    for (const d of Object.values(r.deadlines)) if (isObj(d)) n += (d.enabled === undefined ? 0 : 1) + (isObj(d.terms) ? Object.keys(d.terms).length : 0);
  }
  return n;
}

/** Offices whose fee, renewal, grace or office-specific deadline rules were edited. */
export function customOffices(r: RuleEdits | null | undefined, base: EngineData): string[] {
  if (!isObj(r)) return [];
  const set = new Set<string>();
  if (isObj(r.fees)) {
    for (const [o, items] of Object.entries(r.fees)) if (isObj(items) && Object.values(items).some((e) => isObj(e) && Object.keys(e).length)) set.add(o);
  }
  if (isObj(r.renewals)) {
    for (const [o, items] of Object.entries(r.renewals)) if (isObj(items) && Object.values(items).some((e) => isObj(e) && Object.keys(e).length)) set.add(o);
  }
  if (isObj(r.grace)) {
    for (const o of Object.keys(r.grace)) set.add(o);
  }
  if (isObj(r.deadlines)) {
    for (const id of Object.keys(r.deadlines)) {
      const rule = base.deadlineRules.rules.find((x) => x.id === id);
      for (const o of rule?.offices ?? []) set.add(o);
    }
  }
  return [...set].sort();
}

// ---- Applying edits ----------------------------------------------------------

let cache: { key: string; base: EngineData; data: EngineData } | undefined;

function patchRows(rows: { effectiveFrom?: string; amounts: EntityAmounts }[], edits: EntityAmounts, onlyEffectiveFrom?: string) {
  for (const row of rows) {
    if (onlyEffectiveFrom && row.effectiveFrom && row.effectiveFrom !== onlyEffectiveFrom) continue;
    for (const [entity, amount] of Object.entries(edits)) row.amounts = { ...row.amounts, [entity]: amount };
  }
}

/** Returns the bundled data with the edits applied (the bundled objects are never mutated). */
export function applyRuleEdits(base: EngineData, r: RuleEdits | null | undefined): EngineData {
  if (!isObj(r)) return base;
  const feesMap = isObj(r.fees) ? r.fees : {};
  const renewalsMap = isObj(r.renewals) ? r.renewals : {};
  const graceMap = isObj(r.grace) ? r.grace : {};
  const deadlinesMap = isObj(r.deadlines) ? r.deadlines : {};
  const feeRowDates = isObj(r.feeRowDates) ? r.feeRowDates : {};
  const renewalRowDates = isObj(r.renewalRowDates) ? r.renewalRowDates : {};
  const key = JSON.stringify(r);
  if (cache && cache.base === base && cache.key === key) return cache.data;
  if (!countEdits(r)) {
    cache = { key, base, data: base };
    return base;
  }
  const feeSchedules: Record<string, FeeSchedule> = { ...base.feeSchedules };
  for (const [office, items] of Object.entries(feesMap)) {
    const sched = base.feeSchedules[office];
    if (!sched || !isObj(items)) continue;
    const copy = structuredClone(sched);
    for (const item of copy.items) {
      if (isObj(items[item.id])) {
        const scopedDate = isObj(feeRowDates[office]) ? feeRowDates[office][item.id] : undefined;
        patchRows(item.rows, items[item.id], typeof scopedDate === "string" ? scopedDate : undefined);
      }
    }
    feeSchedules[office] = copy;
  }
  const renewalSchedules: Record<string, RenewalSchedule> = { ...base.renewalSchedules };
  for (const [office, stages] of Object.entries(renewalsMap)) {
    const sched = base.renewalSchedules[office];
    if (!sched || !isObj(stages)) continue;
    const copy = structuredClone(sched);
    for (const st of copy.stages) {
      if (isObj(stages[st.id])) {
        const scopedDate = isObj(renewalRowDates[office]) ? renewalRowDates[office][st.id] : undefined;
        patchRows(st.rows, stages[st.id], typeof scopedDate === "string" ? scopedDate : undefined);
      }
    }
    renewalSchedules[office] = copy;
  }
  const gracePeriods = Object.keys(graceMap).length
    ? { ...base.gracePeriods, rules: base.gracePeriods.rules.map((g) => (graceMap[g.office] === undefined ? g : { ...g, months: graceMap[g.office] })) }
    : base.gracePeriods;
  const deadlineRules = Object.keys(deadlinesMap).length
    ? {
        ...base.deadlineRules,
        rules: base.deadlineRules.rules.map((rule): DeadlineRule => {
          const e = deadlinesMap[rule.id];
          if (!isObj(e)) return rule;
          return {
            ...rule,
            enabled: e.enabled ?? rule.enabled,
            terms: rule.terms.map((t, i) => (e.terms?.[i] ? { ...t, offsetMonths: e.terms[i].months, offsetDays: e.terms[i].days } : t)),
          };
        }),
      }
    : base.deadlineRules;
  const data: EngineData = { ...base, feeSchedules, renewalSchedules, gracePeriods, deadlineRules };
  cache = { key, base, data };
  return data;
}

// ---- Editing helpers -----------------------------------------------------------

export function setAmount(map: Record<string, Record<string, EntityAmounts>>, office: string, id: string, entity: string, value: number | undefined, bundled: number | undefined) {
  const o = (map[office] ??= {});
  const e = (o[id] ??= {});
  if (value === undefined || value === bundled) delete e[entity];
  else e[entity] = value;
  if (!Object.keys(e).length) delete o[id];
  if (!Object.keys(o).length) delete map[office];
}

/** The amount shown for an item: the row in effect on `asOf` (latest row not after it), else the first row. */
export function currentRow<T extends { effectiveFrom: string }>(rows: T[], asOf: string): T | undefined {
  const sorted = [...rows].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
  let pick = sorted[0];
  for (const r of sorted) if (r.effectiveFrom <= asOf) pick = r;
  return pick;
}

export function resetOffice(r: RuleEdits, office: string, base: EngineData) {
  delete r.fees[office];
  delete r.renewals[office];
  delete r.grace[office];
  if (r.feeRowDates) delete r.feeRowDates[office];
  if (r.renewalRowDates) delete r.renewalRowDates[office];
  for (const id of Object.keys(r.deadlines)) {
    const rule = base.deadlineRules.rules.find((x) => x.id === id);
    if (rule && rule.offices.length === 1 && rule.offices[0] === office) delete r.deadlines[id];
  }
}

/** Deadline rules listed under an office in the editor: rules naming it directly (not "ALL"). */
export function rulesForOffice(base: EngineData, office: string): DeadlineRule[] {
  return base.deadlineRules.rules.filter((r) => r.offices.includes(office));
}
