// Declarative deadline-rules evaluation. Port of PTFees Impl/DeadlineRuleEvaluatorImpl.swift.

import { addDays, addMonths, daysBetween, maxStr, minStr, monthEnd, startOfNextMonth } from "./dates.ts";
import { defaultStageForCategory, legacyPhase, lifecycleStages, milestoneCategories } from "./entity.ts";
import type { EPSettledPath } from "./epCountryRoutes.ts";
import { matchesISA, normalizeISA } from "./feeRules.ts";
import { adjustAcrossOffices, adjustDeadline, type HolidayAdjustmentResult } from "./holidays.ts";
import type { DeadlineRuleContext, SettledFilings } from "./settledFilings.ts";
import type {
  DeadlineRule,
  DeadlineRuleTerm,
  DeadlineRulesTable,
  FeeFilingRoute,
  FeeLifecycleStage,
  ProjectMilestone,
  ProjectMilestoneCategory,
} from "./types.ts";

interface ComputedDate {
  nominal: string;
  adjusted: string;
}

function get<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function topologicalSort(rules: DeadlineRule[]): DeadlineRule[] {
  const indexByID = new Map<string, number>();
  rules.forEach((r, i) => indexByID.set(r.id, i));
  const inDegree = rules.map(() => 0);
  const dependents: number[][] = rules.map(() => []);
  rules.forEach((rule, idx) => {
    const seenDeps = new Set<number>();
    for (const term of rule.terms) {
      if (!term.anchor.startsWith("rule:")) continue;
      const depIdx = indexByID.get(term.anchor.slice("rule:".length));
      if (depIdx !== undefined && !seenDeps.has(depIdx)) {
        seenDeps.add(depIdx);
        dependents[depIdx].push(idx);
        inDegree[idx] += 1;
      }
    }
  });
  const order = rules.map((_, i) => i).filter((i) => inDegree[i] === 0);
  let done = 0;
  while (done < order.length) {
    const cur = order[done];
    done += 1;
    for (const next of dependents[cur]) {
      inDegree[next] -= 1;
      if (inDegree[next] === 0) {
        let insertAt = order.length;
        for (let i = done; i < order.length; i++) {
          if (order[i] > next) {
            insertAt = i;
            break;
          }
        }
        order.splice(insertAt, 0, next);
      }
    }
  }
  return order.map((i) => rules[i]);
}

function matchesRoute(
  ruleRoute: string,
  targetOffice: string,
  activeOffices: readonly string[],
  excludeOffices: readonly string[],
  filings: SettledFilings,
): boolean {
  if (ruleRoute === "any") return true;
  let expected: FeeFilingRoute;
  if (ruleRoute === "direct") expected = "direct";
  else if (ruleRoute === "pctNationalPhase") expected = "pctNationalPhase";
  else return false;
  if (targetOffice === "ALL") {
    if (filings.defaultRoute === expected) return true;
    return activeOffices.some((o) => !excludeOffices.includes(o) && filings.filing(o).route === expected);
  }
  return filings.filing(targetOffice).route === expected;
}

function matchesDisclosureKind(kind: string, ctx: DeadlineRuleContext): boolean {
  switch (kind) {
    case "any":
      return true;
    case "existing":
      return ctx.disclosureDate !== undefined && ctx.disclosureKind === "existing";
    case "planned":
      return ctx.disclosureDate !== undefined && ctx.disclosureKind === "planned";
    case "noneOrPlanned":
      return ctx.disclosureDate === undefined || ctx.disclosureKind === "planned";
    default:
      return false;
  }
}

function matchesEPGrantPath(allowed: readonly string[], epPath: EPSettledPath): boolean {
  if (allowed.length === 0) return true;
  const active = epPath.deadlineRulePaths;
  return allowed.some((p) => active.has(p));
}

function targetOffices(rule: DeadlineRule, activeOffices: readonly string[]): string[] {
  if (activeOffices.length === 0) return [];
  if (rule.offices.length === 1 && rule.offices[0] === "ALL") {
    const remaining = activeOffices.filter((o) => !rule.excludeOffices.includes(o));
    return remaining.length === 0 ? [] : ["ALL"];
  }
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const office of activeOffices) {
    if (rule.excludeOffices.includes(office)) continue;
    if (rule.offices.includes(office) && !seen.has(office)) {
      seen.add(office);
      matched.push(office);
    } else if (
      office === "EP-UP" &&
      rule.offices.includes("EP") &&
      (rule.category === "unitaryPatent" || rule.category === "grantValidation") &&
      !seen.has("EP")
    ) {
      seen.add("EP");
      matched.push("EP");
    }
  }
  return matched;
}

function resolveDateKey(key: string, targetOffice: string, ctx: DeadlineRuleContext): string | undefined {
  if (key.startsWith("event:")) return get(ctx.eventDates, key.slice("event:".length));
  switch (key) {
    case "disclosure":
      return ctx.disclosureDate;
    case "publication":
      return ctx.filings.publicationDate;
    case "grant":
      return ctx.filings.grantDateFor(targetOffice);
    default:
      return ctx.filings.datesFor(targetOffice).date(key);
  }
}

function hold(
  requireDates: readonly string[],
  forbidDates: readonly string[],
  targetOffice: string,
  ctx: DeadlineRuleContext,
): boolean {
  const present = (k: string): boolean => resolveDateKey(k, targetOffice, ctx) !== undefined;
  return requireDates.every(present) && !forbidDates.some(present);
}

function termApplies(term: DeadlineRuleTerm, targetOffice: string, ctx: DeadlineRuleContext): boolean {
  const route = targetOffice === "ALL" ? ctx.filings.defaultRoute : ctx.filings.filing(targetOffice).route;
  const termRoute = term.route ?? "any";
  if (termRoute === "direct" && route !== "direct") return false;
  if (termRoute === "pctNationalPhase" && route !== "pctNationalPhase") return false;
  if (termRoute !== "any" && termRoute !== "direct" && termRoute !== "pctNationalPhase") return false;
  return hold(term.requireDates ?? [], term.forbidDates ?? [], targetOffice, ctx);
}

function applyOffsetsAndSnap(base: string, term: DeadlineRuleTerm): string | undefined {
  let cur = base;
  if (term.offsetMonths !== 0) {
    const shifted = addMonths(cur, term.offsetMonths);
    if (shifted === undefined) return undefined;
    cur = shifted;
  }
  if (term.offsetDays !== 0) {
    const shifted = addDays(cur, term.offsetDays);
    if (shifted === undefined) return undefined;
    cur = shifted;
  }
  switch (term.snap) {
    case "none":
      return cur;
    case "endOfMonth":
      return monthEnd(cur);
    case "startOfNextMonth":
      return startOfNextMonth(cur);
  }
}

function resolveTermAnchor(
  term: DeadlineRuleTerm,
  targetOffice: string,
  ctx: DeadlineRuleContext,
  results: Map<string, Map<string, ComputedDate>>,
  ownResults: Map<string, Map<string, ComputedDate>>,
): string | undefined {
  if (term.anchor.startsWith("rule:")) {
    const refID = term.anchor.slice("rule:".length);
    const shared = term.useOfficePriority
      ? ownResults.get(refID)?.get(targetOffice)
      : results.get(refID)?.get("ALL");
    const computed = results.get(refID)?.get(targetOffice) ?? shared;
    return computed ? (term.useAdjusted ? computed.adjusted : computed.nominal) : undefined;
  }
  return resolveDateKey(term.anchor, targetOffice, ctx);
}

function evaluateTerms(
  rule: DeadlineRule,
  targetOffice: string,
  ctx: DeadlineRuleContext,
  results: Map<string, Map<string, ComputedDate>>,
  ownResults: Map<string, Map<string, ComputedDate>>,
): { nominal: string; anchorDate: string } | undefined {
  const resolved: { nominal: string; anchorDate: string }[] = [];
  for (const term of rule.terms) {
    if (!termApplies(term, targetOffice, ctx)) continue;
    const base = resolveTermAnchor(term, targetOffice, ctx, results, ownResults);
    if (base === undefined) {
      if (rule.requireAllTerms) return undefined;
      continue;
    }
    const computed = applyOffsetsAndSnap(base, term);
    if (computed === undefined) {
      if (rule.requireAllTerms) return undefined;
      continue;
    }
    resolved.push({ nominal: computed, anchorDate: base });
  }
  if (resolved.length === 0) return undefined;
  if (resolved.length === 1) return resolved[0];
  let best = resolved[0];
  const later = rule.combine === "later_of";
  for (const r of resolved.slice(1)) {
    if (later ? best.nominal < r.nominal : r.nominal < best.nominal) best = r;
  }
  return best;
}

function adjustForHolidays(
  nominal: string,
  rule: DeadlineRule,
  targetOffice: string,
  offices: string[],
  ctx: DeadlineRuleContext,
): HolidayAdjustmentResult | undefined {
  if (!ctx.holidayTable || rule.rollDirection === "none") return undefined;
  const back = rule.rollDirection === "backward";
  if (targetOffice === "ALL") {
    return adjustAcrossOffices(nominal, offices, back, ctx.holidayTable);
  }
  return adjustDeadline(nominal, targetOffice, rule.category === "renewal", back, ctx.holidayTable);
}

function satisfiesDateGuards(rule: DeadlineRule, targetOffice: string, ctx: DeadlineRuleContext): boolean {
  if (!hold(rule.requireDates, rule.forbidDates, targetOffice, ctx)) return false;
  if (rule.requirePriorPriority === true) {
    const filingKey = rule.route === "pctNationalPhase" ? "pctFiling" : "filing";
    const prio = resolveDateKey("priority", targetOffice, ctx);
    const fil = resolveDateKey(filingKey, targetOffice, ctx);
    if (prio === undefined || fil === undefined || !(prio < fil)) return false;
  }
  return true;
}

function evaluatePerOffice(
  rule: DeadlineRule,
  offices: string[],
  ctx: DeadlineRuleContext,
  results: Map<string, Map<string, ComputedDate>>,
  ownResults: Map<string, Map<string, ComputedDate>>,
): Map<string, ComputedDate> {
  const out = new Map<string, ComputedDate>();
  for (const office of offices) {
    if (rule.excludeOffices.includes(office)) continue;
    if (!matchesRoute(rule.route, office, offices, rule.excludeOffices, ctx.filings)) continue;
    if (!satisfiesDateGuards(rule, office, ctx)) continue;
    const own = evaluateTerms(rule, office, ctx, results, ownResults);
    if (!own) continue;
    const adj = adjustForHolidays(own.nominal, rule, office, offices, ctx);
    out.set(office, { nominal: own.nominal, adjusted: adj?.adjustedDate ?? own.nominal });
  }
  return out;
}

/** DeadlineRuleEvaluatorImpl.evaluate. */
export function evaluateDeadlineRules(
  table: DeadlineRulesTable,
  offices: string[],
  ctx: DeadlineRuleContext,
): ProjectMilestone[] {
  const ordered = topologicalSort(table.rules.filter((r) => r.enabled));
  const normalizedISA = normalizeISA(ctx.pctISA);
  const results = new Map<string, Map<string, ComputedDate>>();
  const ownResults = new Map<string, Map<string, ComputedDate>>();
  const milestones: ProjectMilestone[] = [];

  for (const rule of ordered) {
    if (!matchesISA(rule.onlyISA, rule.excludeISA, normalizedISA)) continue;
    if (!matchesDisclosureKind(rule.disclosureKind, ctx)) continue;
    if (!matchesEPGrantPath(rule.epGrantPath, ctx.filings.epPath)) continue;

    const targets = targetOffices(rule, offices);
    if (targets.length === 1 && targets[0] === "ALL") {
      ownResults.set(rule.id, evaluatePerOffice(rule, offices, ctx, results, ownResults));
    }

    for (const targetOffice of targets) {
      if (!matchesRoute(rule.route, targetOffice, offices, rule.excludeOffices, ctx.filings)) continue;
      if (!satisfiesDateGuards(rule, targetOffice, ctx)) continue;
      const evaluated = evaluateTerms(rule, targetOffice, ctx, results, ownResults);
      if (!evaluated) continue;
      const nominal = evaluated.nominal;
      if (rule.effectiveFrom !== undefined && evaluated.anchorDate < rule.effectiveFrom) continue;
      if (rule.effectiveBefore !== undefined && evaluated.anchorDate >= rule.effectiveBefore) continue;

      const category: ProjectMilestoneCategory = (milestoneCategories as readonly string[]).includes(rule.category)
        ? (rule.category as ProjectMilestoneCategory)
        : "prosecution";
      const stage: FeeLifecycleStage = (lifecycleStages as readonly string[]).includes(rule.stage)
        ? (rule.stage as FeeLifecycleStage)
        : defaultStageForCategory(category);
      const phase = category === "divisionalCutoff" ? "preGrant" : legacyPhase(stage);

      const adj = adjustForHolidays(nominal, rule, targetOffice, offices, ctx);
      const effectiveDate = adj?.adjustedDate ?? nominal;

      let byOffice = results.get(rule.id);
      if (!byOffice) {
        byOffice = new Map();
        results.set(rule.id, byOffice);
      }
      byOffice.set(targetOffice, { nominal, adjusted: effectiveDate });

      let detail = rule.detail;
      if (rule.checkDate !== undefined && rule.checkOp !== undefined) {
        const checkActual = resolveDateKey(rule.checkDate, targetOffice, ctx);
        if (checkActual !== undefined) {
          let passed: boolean;
          let relationText: string;
          if (rule.checkOp === "on_or_after") {
            passed = checkActual >= effectiveDate;
            relationText = passed ? "on or after" : "before";
          } else {
            passed = checkActual <= effectiveDate;
            relationText = passed ? "on or before" : "after";
          }
          const statusTag = passed ? "OK" : "OUTSIDE WINDOW";
          detail += ` [Compliance: ${statusTag}. ${rule.checkDate} ${checkActual} is ${relationText} ${effectiveDate}.]`;
        }
      }

      const milestoneID =
        (rule.offices.length === 1 && rule.offices[0] === "ALL") ||
        rule.offices.length === 1 ||
        rule.id.toLowerCase().startsWith(`${targetOffice.toLowerCase()}.`)
          ? rule.id
          : `${targetOffice.toLowerCase()}.${rule.id}`;

      let forkGroup: string | undefined;
      if (rule.id === "ep.up.request") {
        forkGroup = "ep-up";
      } else if (rule.id === "ep.classic.validation") {
        forkGroup = "unitaryPatent" in ctx.filings.epPath.path ? "ep-up" : "ep-classic";
      }

      // Backward grace-period look-back dates (e.g. filing - 12m) are historical reference cutoffs,
      // never actionable overdue deadlines (H12 / M1).
      const isBackwardLookback = category === "gracePeriod" && effectiveDate < evaluated.anchorDate;
      const isPastDue = !isBackwardLookback && effectiveDate < ctx.asOf;
      let triggerEventKey: string | undefined;
      for (const t of rule.terms) {
        if (t.anchor.startsWith("event:")) {
          const k = t.anchor.slice("event:".length);
          if (ctx.eventDates[k] !== undefined) {
            triggerEventKey = k;
            break;
          }
        }
      }
      if (triggerEventKey === undefined) {
        for (const d of rule.requireDates) {
          if (d.startsWith("event:")) {
            const k = d.slice("event:".length);
            if (ctx.eventDates[k] !== undefined) {
              triggerEventKey = k;
              break;
            }
          }
        }
      }

      const m: ProjectMilestone = {
        id: milestoneID,
        office: targetOffice,
        category,
        title: rule.title,
        date: effectiveDate,
        detail,
        citation: rule.citation.length === 0 ? rule.manualSource : rule.citation,
        phase,
        forkGroup,
        isHypothetical: false,
        isPastDue,
        daysFromAsOf: daysBetween(ctx.asOf, effectiveDate) ?? 0,
        manualSource: rule.manualSource.length === 0 ? undefined : rule.manualSource,
        clarity: rule.clarity,
        ambiguityNote: rule.ambiguityNote,
        sourceURL: rule.sourceURL.length === 0 ? undefined : rule.sourceURL,
        sourceLabel: rule.sourceLabel.length === 0 ? undefined : rule.sourceLabel,
        stage,
        windowStartDate: rule.spanFromAnchor ? minStr(evaluated.anchorDate, effectiveDate) : undefined,
        windowEndDate: rule.spanFromAnchor ? maxStr(evaluated.anchorDate, effectiveDate) : undefined,
      };
      if (triggerEventKey !== undefined) m.triggerEventKey = triggerEventKey;
      if (rule.ladderGroup !== undefined) m.ladderGroup = rule.ladderGroup;
      if (rule.ladderTier !== undefined) m.ladderTier = rule.ladderTier;
      if (adj) {
        if (adj.wasAdjusted) m.nominalDate = adj.nominalDate;
        if (adj.reason !== undefined) {
          m.holidayAdjustmentNote = adj.reason;
          m.holidaySourceURL = adj.sourceURL;
          m.holidaySourceLabel = adj.sourceLabel;
        }
        if (adj.calendarHorizon !== undefined) m.calendarHorizon = adj.calendarHorizon;
      }
      milestones.push(m);
    }
  }
  return milestones;
}
