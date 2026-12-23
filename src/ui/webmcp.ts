// Progressive-enhancement WebMCP (navigator.modelContext) client-side tool adapter.
// Exposes 5 deterministic, strictly validated tools backed by the pure patent planner engine:
// - 4 strictly read-only tools (estimate_patent_fees, compare_filing_routes, check_grace_periods, generate_plan_summary)
// - 1 supervisory staging tool (simulate_what_if_date_shift) that stages a What-If preview
//   for human review (Apply / Revert) without mutating committed user state silently.
// Strictly Share-Safe: never leaks private annotations or local file paths.

import {
  buildSummary,
  computeDeadlines,
  planFees,
  type EngineData,
  type FeePlannerReport,
  type ProjectDeadlinesParams,
  type ProjectDeadlinesReport,
  type SummaryTopic,
  type UnifiedFeePlanParams,
} from "../engine/index.ts";
import type { Ctx } from "./ctx.ts";
import { activeOffices, pctActive, planParams, type State } from "./state.ts";
import { sanitizeSummaryTextForUI } from "./summary.ts";
import type { IntentDateKey, IntentShiftUnit } from "../engine/intentParser.ts";
import type { FXRate } from "./types.ts";

export interface WebMCPToolDefinition {
  name: string;
  description: string;
  readOnlyHint: boolean;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

interface ModelContextLike {
  registerTool?: (tool: WebMCPToolDefinition) => void;
  provideContext?: (context: { tools: WebMCPToolDefinition[] }) => void;
}

export interface WebMCPHostDeps {
  getCtx: () => Ctx;
  getEngineData: () => EngineData | undefined;
  buildRates: () => Record<string, FXRate>;
  stageDateShiftPreview: (dateKey: IntentDateKey, amount: number, unit: IntentShiftUnit) => {
    ok: boolean;
    message: string;
    costDeltaSummary?: string;
    cliffCount: number;
    shiftedDeadlines: number;
  };
}

function sanitizeOffices(raw: unknown, allowed: ReadonlySet<string>): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    if (allowed.has(code) && !out.includes(code)) out.push(code);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeHorizon(raw: unknown): number[] | undefined {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > 20) return undefined;
  return Array.from({ length: raw }, (_, i) => i + 1);
}

/** Builds the 5 deterministic WebMCP tool definitions bound to the live planner engine. */
export function buildWebMCPTools(deps: WebMCPHostDeps): WebMCPToolDefinition[] {
  const estimateTool: WebMCPToolDefinition = {
    name: "estimate_patent_fees",
    description:
      "Compute a read-only official, attorney, and translation patent fee projection across selected offices without modifying the user's saved plan.",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        offices: { type: "array", items: { type: "string" }, description: "ISO/office codes such as US, CA, EP, JP" },
        route: { type: "string", enum: ["direct", "pct"], description: "Filing route override" },
        entity: { type: "string", enum: ["standard", "small", "micro"], description: "Entity tier override" },
        horizonYears: { type: "integer", minimum: 1, maximum: 20, description: "Number of renewal years (1-20)" },
        targetCurrency: { type: "string", description: "3-letter target currency code (e.g. USD, CAD, EUR)" },
        includeAttorney: { type: "boolean" },
        includeTranslation: { type: "boolean" },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const ctx = deps.getCtx();
      const data = deps.getEngineData();
      if (!data) return { ok: false, error: "Engine data is still loading." };
      const known = new Set(ctx.cat.feeOffices);
      const clone: State = structuredClone(ctx.s);
      const offices = sanitizeOffices(args.offices, known);
      if (offices) clone.offices = offices;
      if (args.route === "direct" || args.route === "pct") clone.base = args.route;
      if (args.entity === "standard" || args.entity === "small" || args.entity === "micro") clone.entity = args.entity;
      const yrs = sanitizeHorizon(args.horizonYears);
      if (yrs) clone.years = yrs;
      if (typeof args.targetCurrency === "string" && /^[A-Za-z]{3}$/.test(args.targetCurrency.trim())) {
        clone.target = args.targetCurrency.trim().toUpperCase();
      }
      if (typeof args.includeAttorney === "boolean") clone.attorney = args.includeAttorney;
      if (typeof args.includeTranslation === "boolean") clone.translation = args.includeTranslation;
      const params = planParams(clone, ctx.asOf, deps.buildRates(), ctx.cat.epMembership);
      const report = planFees(params as unknown as UnifiedFeePlanParams, data);
      return {
        ok: true,
        disclaimer: "Estimates only. Not legal advice.",
        targetCurrency: report.targetCurrency,
        targetMinorUnitsPerMajor: report.targetMinorUnitsPerMajor,
        grandTotalConvertedMinor: report.grandTotalConvertedMinor ?? null,
        missingFXCurrencies: report.missingFXCurrencies,
        filingRoute: report.filingRoute,
        officeCount: report.officeTotals.length,
        officeTotals: report.officeTotals.map((o) => ({
          office: o.office,
          currency: o.currency,
          nativeTotalMinor: o.nativeTotalMinor,
          convertedTotalMinor: o.convertedTotalMinor ?? null,
        })),
        routeNotes: report.routeNotes,
      };
    },
  };

  const simulateShiftTool: WebMCPToolDefinition = {
    name: "simulate_what_if_date_shift",
    description:
      "Stage a bounded What-If date shift in the interactive timeline preview bar (with Apply and Revert controls for human sign-off). Never mutates committed plan state without user confirmation.",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      required: ["dateKey", "amount", "unit"],
      properties: {
        dateKey: { type: "string", enum: ["filing", "priority", "grant"] },
        amount: { type: "integer", minimum: -120, maximum: 120 },
        unit: { type: "string", enum: ["d", "w", "m", "y"] },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const dateKey = args.dateKey;
      const amount = args.amount;
      const unit = args.unit;
      if (dateKey !== "filing" && dateKey !== "priority" && dateKey !== "grant") {
        return { ok: false, error: "dateKey must be filing, priority, or grant." };
      }
      if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 120) {
        return { ok: false, error: "amount must be a non-zero integer between -120 and 120." };
      }
      if (unit !== "d" && unit !== "w" && unit !== "m" && unit !== "y") {
        return { ok: false, error: "unit must be d, w, m, or y." };
      }
      const res = deps.stageDateShiftPreview(dateKey, amount, unit);
      return {
        ...res,
        supervisoryNote: "Preview staged in the What-If bar. The user must click Apply What-If to commit.",
      };
    },
  };

  const compareRoutesTool: WebMCPToolDefinition = {
    name: "compare_filing_routes",
    description: "Compare Direct Filing versus PCT National Phase cash-flow deferral and lifecycle totals for the current plan.",
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const ctx = deps.getCtx();
      return {
        ok: true,
        disclaimer: "Estimates only. Not legal advice.",
        activeRoute: pctActive(ctx.s) ? "pct" : "direct",
        activeOffices: activeOffices(ctx.s),
        routeComparison: ctx.routeCompare ?? [],
        epComparison: (ctx.epRoutes ?? []).map((r) => ({
          mode: r.mode,
          title: r.title,
          grandTotalMinor: r.grandTotalMinor ?? null,
          targetCurrency: r.targetCurrency,
          isRecommended: r.isRecommended,
          statusNote: r.statusNote ?? null,
        })),
      };
    },
  };

  const checkGraceTool: WebMCPToolDefinition = {
    name: "check_grace_periods",
    description: "Evaluate prior-disclosure grace windows, priority restoration alerts, and upcoming statutory deadlines for the active plan.",
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const ctx = deps.getCtx();
      const data = deps.getEngineData();
      if (!data) return { ok: false, error: "Engine data is still loading." };
      const params = planParams(ctx.s, ctx.asOf, deps.buildRates(), ctx.cat.epMembership);
      const report = computeDeadlines(params as unknown as ProjectDeadlinesParams, data);
      return {
        ok: true,
        disclaimer: "Estimates only. Not legal advice. Never use this tool to track a real deadline.",
        asOf: ctx.asOf,
        graceAlertCount: report.graceAlerts.length,
        graceAlerts: report.graceAlerts,
        priorityRestorationAlerts: report.priorityRestorationAlerts,
        upcomingMilestoneCount: report.milestones.filter((m) => m.date >= ctx.asOf).length,
      };
    },
  };

  const summaryTool: WebMCPToolDefinition = {
    name: "generate_plan_summary",
    description: "Generate a Share-Safe Markdown summary of the current patent plan (strictly excluding private notes).",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: ["executive", "cost", "strategy", "timeline", "deadlines", "scenarios", "open-items"],
        },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const ctx = deps.getCtx();
      const validTopics: readonly SummaryTopic[] = [
        "executive",
        "cost",
        "strategy",
        "timeline",
        "deadlines",
        "scenarios",
        "open-items",
      ];
      const topic: SummaryTopic =
        typeof args.topic === "string" && (validTopics as readonly string[]).includes(args.topic)
          ? (args.topic as SummaryTopic)
          : "executive";
      let activePlan = ctx.plan as unknown as FeePlannerReport | undefined;
      if (!activePlan) {
        const data = deps.getEngineData();
        if (!data) return { ok: false, error: "Engine data is still loading." };
        const params = planParams(ctx.s, ctx.asOf, deps.buildRates(), ctx.cat.epMembership);
        activePlan = planFees(params as unknown as UnifiedFeePlanParams, data);
      }
      const out = buildSummary({
        topic,
        plan: activePlan,
        deadlines: ctx.dl as unknown as ProjectDeadlinesReport | undefined,
        includePrivate: false,
        openItems: [],
      });
      return {
        ok: true,
        topic,
        shareSafe: true,
        markdown: sanitizeSummaryTextForUI(out.markdown),
      };
    },
  };

  return [estimateTool, simulateShiftTool, compareRoutesTool, checkGraceTool, summaryTool];
}

/**
 * Registers deterministic WebMCP tools when the browser exposes `navigator.modelContext`
 * and stores a read-only reference on `window.__benchworkPlannerTools` for diagnostics/tests.
 */
export function registerWebMCPTools(deps: WebMCPHostDeps): WebMCPToolDefinition[] {
  const tools = buildWebMCPTools(deps);
  if (typeof navigator !== "undefined") {
    const mc = (navigator as Navigator & { modelContext?: ModelContextLike }).modelContext;
    if (mc) {
      if (typeof mc.provideContext === "function") {
        try {
          mc.provideContext({ tools });
        } catch {
          // Non-fatal: older/experimental browser implementations may expect registerTool instead.
        }
      } else if (typeof mc.registerTool === "function") {
        for (const tool of tools) {
          try {
            mc.registerTool(tool);
          } catch {
            // Ignore duplicate registration across hot reloads.
          }
        }
      }
    }
  }
  if (typeof window !== "undefined") {
    (window as Window & { __benchworkPlannerTools?: readonly WebMCPToolDefinition[] }).__benchworkPlannerTools =
      Object.freeze(tools);
  }
  return tools;
}
