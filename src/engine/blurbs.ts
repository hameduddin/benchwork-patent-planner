// Role-neutral email blurb generator (5 templates × 3 lengths) and deterministic invariant token
// extractor / verifier (Phase A3). Port of PTService EmailBlurb.swift, EmailBlurbImpl.swift,
// and BlurbInvariantCheckerImpl.swift.
// 100% deterministic, zero-LLM, zero floats, role-neutral vocabulary only.

import { isDate } from "./dates.ts";
import { minorUnitsPerMajor } from "./fx.ts";
import {
  buildUnverifiedNotice,
  filterOpenItems,
  formatFeeMoney,
  formattedDisclosureGraceLines,
  formatUnpricedItemTag,
  groupTimingNotices,
  mapDeadlinesSnapshot,
  mapPlanSnapshot,
  renderHTMLSections,
  renderMarkdownSections,
  renderPlainTextSections,
  spendGateBreakdown,
  stripLeadingOfficePrefix,
  type DeadlinesSnapshot,
  type FeePlanSnapshot,
  type MilestoneItem,
  type SpendGateBreakdown,
  type SummaryOpenItem,
  type SummarySection,
} from "./summaries.ts";
import type { EPRouteOptionEstimate, FeePlannerReport, ProjectDeadlinesReport } from "./types.ts";

// ---------------------------------------------------------------------------------------------------------------
// Types (EmailBlurb.swift)

export type BlurbTemplate =
  | "budget-overview"
  | "filing-strategy"
  | "ep-post-grant"
  | "quick-estimate"
  | "schedule-deadlines";

export const BLURB_TEMPLATES: readonly BlurbTemplate[] = [
  "budget-overview",
  "filing-strategy",
  "ep-post-grant",
  "quick-estimate",
  "schedule-deadlines",
];

export const BLURB_TEMPLATE_DISPLAY_NAMES: Record<BlurbTemplate, string> = {
  "budget-overview": "Budget Overview",
  "filing-strategy": "Filing Strategy",
  "ep-post-grant": "EP Post-Grant Options",
  "quick-estimate": "Quick Estimate",
  "schedule-deadlines": "Schedule & Deadlines",
};

export type BlurbLength = "short" | "standard" | "detailed";

export const BLURB_LENGTHS: readonly BlurbLength[] = ["short", "standard", "detailed"];

export const BLURB_LENGTH_DISPLAY_NAMES: Record<BlurbLength, string> = {
  short: "Short",
  standard: "Standard",
  detailed: "Detailed",
};

export interface BlurbOptions {
  template: BlurbTemplate;
  length?: BlurbLength;
  includeCostTable?: boolean;
  includeDeadlines?: boolean;
  includeOpenItems?: boolean;
  shareSafe?: boolean;
  redactNoteText?: boolean;
  subjectPrefix?: string;
}

export interface NormalizedMoneyToken {
  currency: string;
  minorUnits: number;
}

export interface BlurbInvariantTokens {
  amounts: NormalizedMoneyToken[];
  isoDates: string[];
  offices: string[];
  requiresUnverifiedNotice: boolean;
}

export interface GeneratedBlurb {
  template: BlurbTemplate;
  length: BlurbLength;
  subject: string;
  plainText: string;
  html: string;
  markdown: string;
  unverifiedNotice?: string;
  strippedPrivateCount: number;
  invariantTokens: BlurbInvariantTokens;
}

export interface BlurbInvariantCheckResult {
  passed: boolean;
  missingAmounts: NormalizedMoneyToken[];
  inventedAmounts: NormalizedMoneyToken[];
  missingDates: string[];
  inventedDates: string[];
  missingOffices: string[];
  inventedOffices: string[];
  missingUnverifiedNotice: boolean;
}

export function parseBlurbTemplate(raw: string): BlurbTemplate | undefined {
  const norm = raw.trim().toLowerCase();
  if ((BLURB_TEMPLATES as readonly string[]).includes(norm)) return norm as BlurbTemplate;
  switch (norm.replaceAll("_", "-")) {
    case "budget":
    case "budgetoverview":
      return "budget-overview";
    case "strategy":
    case "filingstrategy":
      return "filing-strategy";
    case "ep":
    case "eppostgrant":
    case "ep-routes":
      return "ep-post-grant";
    case "quick":
    case "estimate":
    case "quickestimate":
      return "quick-estimate";
    case "schedule":
    case "deadlines":
    case "scheduledeadlines":
      return "schedule-deadlines";
    default:
      return undefined;
  }
}

export function parseBlurbLength(raw: string): BlurbLength | undefined {
  const norm = raw.trim().toLowerCase();
  return norm === "short" || norm === "standard" || norm === "detailed" ? norm : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Deterministic Invariant Checker (BlurbInvariantCheckerImpl.swift)

const BASE_OFFICE_CODES = new Set<string>([
  "AE", "AP", "AR", "AT", "AU", "BE", "BG", "BR", "CA", "CH", "CL", "CN", "CO", "CZ", "DE",
  "DK", "EA", "EE", "EG", "EP", "EP-UP", "ES", "FI", "FR", "GB", "GR", "HK", "HR", "HU", "ID",
  "IE", "IL", "IN", "IS", "IT", "JP", "KE", "KR", "LT", "LU", "LV", "MA", "MT", "MX", "MY",
  "NG", "NL", "NO", "NZ", "OA", "PE", "PH", "PL", "PT", "QA", "RO", "SA", "SE", "SG", "SI", "SK",
  "TH", "TR", "TW", "UA", "US", "VN", "WO", "WO.CA", "WO.EP", "WO.IB", "WO.US", "ZA",
]);

const DOLLAR_CURRENCIES = new Set<string>(["USD", "CAD", "AUD", "NZD", "HKD", "SGD"]);

// Longest-first so "US$" / "CA$" / "C$" / "A$" match before bare "$".
const SYMBOL_CURRENCY_MAP: readonly [string, string][] = [
  ["US$", "USD"],
  ["CA$", "CAD"],
  ["AU$", "AUD"],
  ["NZ$", "NZD"],
  ["HK$", "HKD"],
  ["C$", "CAD"],
  ["A$", "AUD"],
  ["S$", "SGD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["¥", "JPY"],
  ["₩", "KRW"],
];

interface Span {
  start: number;
  end: number;
}

function overlaps(spans: Span[], start: number, end: number): boolean {
  for (const s of spans) {
    if (s.start < end && start < s.end) return true;
  }
  return false;
}

type MoneyParseOutcome =
  | { kind: "valid"; minor: number }
  | { kind: "invalidPrecision"; sentinel: number }
  | { kind: "malformed" };

function parseToMinorUnits(raw: string, perMajor: number): MoneyParseOutcome {
  let s = raw.trim();
  if (s.length === 0) return { kind: "malformed" };
  let isNegative = false;
  if (s.startsWith("-")) {
    isNegative = true;
    s = s.slice(1);
  }
  const cleaned = s.replaceAll(",", "");
  const parts = cleaned.split(".");
  if (parts.length < 1 || parts.length > 2) return { kind: "malformed" };
  if (parts[0].length === 0 || parts[0].length > 14) return { kind: "malformed" };
  if (!parts.every((p) => /^[0-9]*$/.test(p))) return { kind: "malformed" };
  const whole = Number(parts[0]);
  if (!Number.isSafeInteger(whole)) return { kind: "malformed" };

  const digits = perMajor <= 1 ? 0 : String(perMajor - 1).length;
  let frac = parts.length === 2 ? parts[1] : "";
  if (frac.length > digits) {
    const overflow = frac.slice(digits);
    if (/^0*$/.test(overflow)) {
      frac = frac.slice(0, digits);
    } else {
      const rawDigits = (parts[0] + frac).slice(0, 15);
      const sentinel = Number(rawDigits) || 0;
      return { kind: "invalidPrecision", sentinel: isNegative ? -sentinel : sentinel };
    }
  }
  if (frac.length < digits) {
    frac = frac.padEnd(digits, "0");
  }
  const fracVal = frac.length === 0 ? 0 : Number(frac);
  const scaled = whole * Math.max(perMajor, 1);
  const total = scaled + fracVal;
  if (!Number.isSafeInteger(total)) return { kind: "malformed" };
  return { kind: "valid", minor: isNegative ? -total : total };
}

function moneyTokenKey(t: NormalizedMoneyToken): string {
  return `${t.currency}\0${t.minorUnits}`;
}

function compareMoneyTokens(a: NormalizedMoneyToken, b: NormalizedMoneyToken): number {
  if (a.currency !== b.currency) return a.currency < b.currency ? -1 : 1;
  return a.minorUnits - b.minorUnits;
}

function recordMoneyToken(
  rawNumber: string,
  currency: string,
  perMajor: number,
  start: number,
  end: number,
  tokens: Map<string, NormalizedMoneyToken>,
  covered: Span[],
): void {
  const outcome = parseToMinorUnits(rawNumber, perMajor);
  if (outcome.kind === "valid") {
    const tok: NormalizedMoneyToken = { currency: currency.toUpperCase(), minorUnits: outcome.minor };
    tokens.set(moneyTokenKey(tok), tok);
    covered.push({ start, end });
  } else if (outcome.kind === "invalidPrecision") {
    const tok: NormalizedMoneyToken = {
      currency: `${currency.toUpperCase()}(invalid-precision)`,
      minorUnits: outcome.sentinel,
    };
    tokens.set(moneyTokenKey(tok), tok);
    covered.push({ start, end });
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMoneyTokens(text: string, bareDollarCurrency?: string): NormalizedMoneyToken[] {
  const tokens = new Map<string, NormalizedMoneyToken>();
  const covered: Span[] = [];

  // 1. Prefix form: "CAD 1,200", "CAD $1,200", "-USD $500.00", "EUR -120.50"
  const prefixRe = /(?<![A-Za-z0-9])(-?)\b([A-Z]{3})\s*(-?)(?:\$\s*)?(-?\d[\d,]*(?:\.\d+)?)\b/g;
  for (const m of text.matchAll(prefixRe)) {
    const idx = m.index ?? 0;
    const leadSign = m[1];
    const currency = m[2];
    const midSign = m[3];
    const rawNum = m[4];
    const perMajor = minorUnitsPerMajor(currency);
    if (perMajor === undefined) continue;
    const isNeg = leadSign === "-" || midSign === "-" || rawNum.startsWith("-");
    const unsigned = rawNum.startsWith("-") ? rawNum.slice(1) : rawNum;
    recordMoneyToken(
      isNeg ? `-${unsigned}` : unsigned,
      currency,
      perMajor,
      idx,
      idx + m[0].length,
      tokens,
      covered,
    );
  }

  // 2. Suffix form: "1,200.00 CAD", "$1,200 CAD", "-$1,200 CAD", "150,000 JPY"
  const suffixRe = /(?<![A-Za-z0-9.\-])(-?)(?:\$\s*)?(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3})\b/g;
  for (const m of text.matchAll(suffixRe)) {
    const idx = m.index ?? 0;
    const end = idx + m[0].length;
    if (overlaps(covered, idx, end)) continue;
    const leadSign = m[1];
    const rawNum = m[2];
    const currency = m[3];
    const perMajor = minorUnitsPerMajor(currency);
    if (perMajor === undefined) continue;
    recordMoneyToken(leadSign + rawNum, currency, perMajor, idx, end, tokens, covered);
  }

  // 3. Explicit symbol-prefixed forms (US$1,200, C$1,200, A$900, €950, £800, ¥150,000)
  for (const [sym, currency] of SYMBOL_CURRENCY_MAP) {
    const perMajor = minorUnitsPerMajor(currency);
    if (perMajor === undefined) continue;
    const re = new RegExp(`(?<![A-Za-z0-9])(-?)${escapeRegExp(sym)}\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\b`, "g");
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const end = idx + m[0].length;
      if (overlaps(covered, idx, end)) continue;
      recordMoneyToken(m[1] + m[2], currency, perMajor, idx, end, tokens, covered);
    }
  }

  // 4. Uncovered bare "$..." amounts
  const dollarCurrency = bareDollarCurrency ?? "$";
  const dollarPerMajor = (bareDollarCurrency ? minorUnitsPerMajor(bareDollarCurrency) : undefined) ?? 100;
  const bareDollarRe = /(?<![A-Za-z0-9])(-?)\$\s*(\d[\d,]*(?:\.\d+)?)\b/g;
  for (const m of text.matchAll(bareDollarRe)) {
    const idx = m.index ?? 0;
    const end = idx + m[0].length;
    if (overlaps(covered, idx, end)) continue;
    recordMoneyToken(m[1] + m[2], dollarCurrency, dollarPerMajor, idx, end, tokens, covered);
  }

  return [...tokens.values()].sort(compareMoneyTokens);
}

function extractISODates(text: string): string[] {
  const dates = new Set<string>();
  const re = /(?<![0-9])(\d{4}-\d{2}-\d{2})(?![0-9])/g;
  for (const m of text.matchAll(re)) {
    if (isDate(m[1])) dates.add(m[1]);
  }
  return [...dates].sort();
}

function extractOffices(text: string, universe: Set<string>): string[] {
  const found = new Set<string>();
  const covered: Span[] = [];

  const compoundRe = /(?<![A-Za-z0-9.\-])([A-Z]{2}(?:-[A-Z]{2}|\.[A-Z]{2}))(?![A-Za-z0-9.\-])/g;
  for (const m of text.matchAll(compoundRe)) {
    const token = m[1];
    if (universe.has(token)) {
      found.add(token);
      const idx = m.index ?? 0;
      covered.push({ start: idx, end: idx + token.length });
    }
  }

  const simpleRe = /(?<![A-Za-z0-9.\-])([A-Z]{2})(?![A-Za-z0-9.\-$])/g;
  for (const m of text.matchAll(simpleRe)) {
    const idx = m.index ?? 0;
    const token = m[1];
    if (overlaps(covered, idx, idx + token.length)) continue;
    if (universe.has(token)) found.add(token);
  }

  return [...found].sort();
}

function containsUnverifiedEstimateNotice(text: string): boolean {
  const lower = text.toLowerCase();
  const hasUnverified =
    lower.includes("unverified") || lower.includes("not verified") || lower.includes("verified = 0");
  const hasEstimateCue =
    lower.includes("estimate") ||
    lower.includes("confirm") ||
    lower.includes("official") ||
    lower.includes("planning");
  return hasUnverified && hasEstimateCue;
}

export function extractBlurbInvariantTokens(
  text: string,
  knownOffices?: Iterable<string>,
  requiresUnverifiedNotice = false,
  bareDollarCurrency?: string,
): BlurbInvariantTokens {
  const amounts = extractMoneyTokens(text, bareDollarCurrency);
  const isoDates = extractISODates(text);
  const universe = new Set<string>(BASE_OFFICE_CODES);
  if (knownOffices) {
    for (const o of knownOffices) universe.add(o.toUpperCase());
  }
  const offices = extractOffices(text, universe);
  return { amounts, isoDates, offices, requiresUnverifiedNotice };
}

export function verifyBlurbInvariants(
  polishedText: string,
  baseline: GeneratedBlurb,
): BlurbInvariantCheckResult {
  const baseTokens = baseline.invariantTokens;
  const baseDollars = new Set(
    baseTokens.amounts.map((a) => a.currency).filter((c) => DOLLAR_CURRENCIES.has(c)),
  );
  const uniqueDollar = baseDollars.size === 1 ? [...baseDollars][0] : undefined;

  const polTokens = extractBlurbInvariantTokens(
    polishedText,
    baseTokens.offices,
    baseTokens.requiresUnverifiedNotice,
    uniqueDollar,
  );

  const baseAmtMap = new Map(baseTokens.amounts.map((t) => [moneyTokenKey(t), t]));
  const polAmtMap = new Map(polTokens.amounts.map((t) => [moneyTokenKey(t), t]));
  const missingAmounts = [...baseAmtMap.entries()]
    .filter(([k]) => !polAmtMap.has(k))
    .map(([, v]) => v)
    .sort(compareMoneyTokens);
  const inventedAmounts = [...polAmtMap.entries()]
    .filter(([k]) => !baseAmtMap.has(k))
    .map(([, v]) => v)
    .sort(compareMoneyTokens);

  const baseDateSet = new Set(baseTokens.isoDates);
  const polDateSet = new Set(polTokens.isoDates);
  const missingDates = [...baseDateSet].filter((d) => !polDateSet.has(d)).sort();
  const inventedDates = [...polDateSet].filter((d) => !baseDateSet.has(d)).sort();

  const baseOffSet = new Set(baseTokens.offices);
  const polOffSet = new Set(polTokens.offices);
  const missingOffices = [...baseOffSet].filter((o) => !polOffSet.has(o)).sort();
  const inventedOffices = [...polOffSet].filter((o) => !baseOffSet.has(o)).sort();

  const missingUnverifiedNotice =
    baseTokens.requiresUnverifiedNotice && !containsUnverifiedEstimateNotice(polishedText);

  const passed =
    missingAmounts.length === 0 &&
    inventedAmounts.length === 0 &&
    missingDates.length === 0 &&
    inventedDates.length === 0 &&
    missingOffices.length === 0 &&
    inventedOffices.length === 0 &&
    !missingUnverifiedNotice;

  return {
    passed,
    missingAmounts,
    inventedAmounts,
    missingDates,
    inventedDates,
    missingOffices,
    inventedOffices,
    missingUnverifiedNotice,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Email Blurb Builder (EmailBlurbImpl.swift)

function compareMilestones(a: MilestoneItem, b: MilestoneItem): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.office !== b.office) return a.office < b.office ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function resolveOffices(plan?: FeePlanSnapshot, deadlines?: DeadlinesSnapshot): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of plan?.officeTotals ?? []) {
    if (!seen.has(t.office)) {
      seen.add(t.office);
      out.push(t.office);
    }
  }
  if (out.length === 0) {
    for (const m of deadlines?.milestones ?? []) {
      if (m.office.length > 0 && !seen.has(m.office)) {
        seen.add(m.office);
        out.push(m.office);
      }
    }
  }
  return out;
}

function deadlineLimitFor(length: BlurbLength): number {
  switch (length) {
    case "short":
      return 3;
    case "standard":
      return 6;
    case "detailed":
      return 20;
  }
}

function budgetIntro(asOf: string, officeList: string, plan?: FeePlanSnapshot): string {
  if (!plan) return `Budget overview as of ${asOf} for ${officeList}.`;
  if (plan.grandTotalConvertedMinor !== undefined) {
    return (
      `Budget overview as of ${asOf} for ${officeList} (${plan.filingRouteLabel}): ` +
      `projected total is ${formatFeeMoney(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}.`
    );
  }
  return (
    `Budget overview as of ${asOf} for ${officeList} (${plan.filingRouteLabel}): ` +
    `FX rates needed for ${plan.missingFXCurrencies.join(", ")}.`
  );
}

function buildCostTableSection(plan: FeePlanSnapshot, detailed: boolean): SummarySection {
  const headers = detailed
    ? ["Office", "Entity", "Items", "Native Total", `Converted (${plan.targetCurrency})`]
    : ["Office", "Native Total", `Converted (${plan.targetCurrency})`];
  const rows = plan.officeTotals.map((item) => {
    const native = formatFeeMoney(item.nativeTotalMinor, item.currency, item.minorUnitsPerMajor);
    const converted =
      item.convertedTotalMinor !== undefined
        ? formatFeeMoney(item.convertedTotalMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)
        : "FX needed";
    return detailed
      ? [item.office, item.resolvedEntity, String(item.includedLineCount), native, converted]
      : [item.office, native, converted];
  });
  return { heading: "Estimated Costs by Jurisdiction", tableHeaders: headers, tableRows: rows };
}

function buildEPRoutesSection(epRoutes: EPRouteOptionEstimate[], compact: boolean): SummarySection {
  if (compact) {
    const bullets = epRoutes.map((est) => {
      const total =
        est.grandTotalMinor !== undefined
          ? formatFeeMoney(est.grandTotalMinor, est.targetCurrency, est.targetMinorUnitsPerMajor)
          : "TBD";
      const tag = est.statusNote
        ? ` (${est.statusNote})`
        : est.isRecommended
          ? " (Covers all selected states)"
          : "";
      return `${est.title}${tag}: ${total} (whole-plan total)`;
    });
    return { heading: "EP Route Options", bullets };
  }
  const rows = epRoutes.map((est) => {
    const total =
      est.grandTotalMinor !== undefined
        ? formatFeeMoney(est.grandTotalMinor, est.targetCurrency, est.targetMinorUnitsPerMajor)
        : "TBD";
    const status =
      est.statusNote ??
      (est.isRecommended ? "Covers all selected states" : est.isAllowed ? "Available" : "Unavailable");
    return [est.title, status, total, est.detail];
  });
  return {
    heading: "EP Route Options",
    lines: ["Totals below reflect the whole-plan estimate across all selected jurisdictions."],
    tableHeaders: ["Path", "Status", "Whole-Plan Total", "Detail"],
    tableRows: rows,
  };
}

/** Always includes all disclosure/grace-period impacts without truncating strict-novelty (EP/CN) warnings in short blurbs. */
function buildDisclosureGraceSection(deadlines: DeadlinesSnapshot): SummarySection | undefined {
  if (deadlines.graceAlerts.length === 0) return undefined;
  return {
    heading: "Disclosure & Grace Period Deadlines",
    bullets: formattedDisclosureGraceLines(deadlines.graceAlerts),
  };
}

function buildUpcomingDeadlinesSection(
  deadlines: DeadlinesSnapshot,
  limit: number,
  includeCitation: boolean,
  includePastDue = false,
): SummarySection | undefined {
  const filtered = includePastDue
    ? deadlines.milestones
    : deadlines.milestones.filter((m) => !m.isPastDue && m.daysFromAsOf >= 0);
  const slice = [...filtered].sort(compareMilestones).slice(0, limit);
  if (slice.length === 0) return undefined;
  const bullets = slice.map((m) => {
    const cleanTitle = stripLeadingOfficePrefix(m.title, m.office);
    let text = `${m.date} [${m.office}] ${cleanTitle}`;
    if (m.feeMinor !== undefined && m.currency !== undefined) {
      text += ` (${formatFeeMoney(m.feeMinor, m.currency, m.minorUnitsPerMajor ?? 100)})`;
    }
    if (includeCitation && m.citation.length > 0) text += `; ${m.citation}`;
    return text;
  });
  return { heading: "Key Deadlines", bullets };
}

function buildOpenItemsSection(items: SummaryOpenItem[], strippedPrivateCount: number): SummarySection {
  const lines: string[] = [];
  if (items.length === 0) lines.push("No open items.");
  // Privacy (Round 2 §1): never disclose stripped private note count in Share-Safe rendered emails.
  void strippedPrivateCount;
  const bullets = items.map((item) => {
    const authorPart = item.author !== undefined ? ` (${item.author})` : "";
    return `[${item.status}] ${item.anchor}${authorPart}: ${item.body}`;
  });
  return { heading: "Open Questions & Decisions", lines, bullets };
}

function buildBudgetOverview(
  length: BlurbLength,
  includeCostTable: boolean,
  includeDeadlines: boolean,
  asOf: string,
  officeList: string,
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
  gates?: SpendGateBreakdown,
): SummarySection[] {
  const introBullets: string[] = [];
  if (plan && plan.unpricedItems.length > 0) {
    const formatted = plan.unpricedItems.map(formatUnpricedItemTag).join("; ");
    introBullets.push(`Unpriced fee items (${plan.unpricedItems.length}, omitted from totals): ${formatted}.`);
  }
  const sections: SummarySection[] = [{ lines: [budgetIntro(asOf, officeList, plan)], bullets: introBullets }];
  if (deadlines) {
    const graceSec = buildDisclosureGraceSection(deadlines);
    if (graceSec) sections.push(graceSec);
  }
  if (gates && length !== "short") {
    const active = gates.buckets.filter((b) => b.itemCount > 0);
    if (active.length > 0) {
      const rows = active.map((b) => {
        const amt =
          b.totalConvertedMinor !== undefined
            ? formatFeeMoney(b.totalConvertedMinor, gates.targetCurrency, gates.targetMinorUnitsPerMajor)
            : "FX needed";
        return [b.label, String(b.itemCount), amt];
      });
      sections.push({
        heading: "Spend-Gate Summary",
        tableHeaders: ["Stage Gate", "Items", `Total (${gates.targetCurrency})`],
        tableRows: rows,
      });
    }
  }
  if (includeCostTable && plan && plan.officeTotals.length > 0) {
    sections.push(buildCostTableSection(plan, length === "detailed"));
  }
  if (includeDeadlines && deadlines) {
    const dl = buildUpcomingDeadlinesSection(deadlines, deadlineLimitFor(length), length === "detailed");
    if (dl) sections.push(dl);
  }
  return sections;
}

function buildFilingStrategy(
  length: BlurbLength,
  includeCostTable: boolean,
  includeDeadlines: boolean,
  asOf: string,
  offices: string[],
  officeList: string,
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
  epRoutes: EPRouteOptionEstimate[] = [],
): SummarySection[] {
  const routeLabel = plan?.filingRouteLabel ?? deadlines?.filingRouteLabel ?? "Direct";
  const isaRaw = plan?.pctISA ?? deadlines?.pctISA;
  const isa = isaRaw !== undefined ? ` with ISA ${isaRaw}` : "";
  let intro =
    `Filing strategy summary as of ${asOf} covering ${offices.length} jurisdiction(s) (${officeList}) ` +
    `via ${routeLabel}${isa}.`;
  if (plan?.grandTotalConvertedMinor !== undefined) {
    intro += ` Current projected total is ${formatFeeMoney(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}.`;
  }
  const bullets: string[] = [];
  if (length !== "short") {
    const seen = new Set<string>();
    for (const n of [...(plan?.routeNotes ?? []), ...(deadlines?.routeNotes ?? [])]) {
      if (n.length > 0 && !seen.has(n)) {
        seen.add(n);
        bullets.push(n);
      }
    }
  }
  if (plan && plan.unpricedItems.length > 0) {
    const formatted = plan.unpricedItems.map(formatUnpricedItemTag).join("; ");
    bullets.push(`Unpriced fee items (${plan.unpricedItems.length}, omitted from totals): ${formatted}.`);
  }
  const sections: SummarySection[] = [{ lines: [intro], bullets }];
  if (deadlines) {
    const graceSec = buildDisclosureGraceSection(deadlines);
    if (graceSec) sections.push(graceSec);
  }
  if (epRoutes.length > 0) {
    sections.push(buildEPRoutesSection(epRoutes, length === "short"));
  }
  if (deadlines && deadlines.priorityRestorationAlerts.length > 0) {
    const prioBullets = deadlines.priorityRestorationAlerts.map(
      (a) => `Priority [${a.office}] cutoff ${a.cutoffDate}: ${stripLeadingOfficePrefix(a.message, a.office)}`,
    );
    const cap = length === "short" ? 2 : prioBullets.length;
    sections.push({ heading: "Priority Notes", bullets: prioBullets.slice(0, cap) });
  }
  if (includeCostTable && plan && plan.officeTotals.length > 0 && length !== "short") {
    sections.push(buildCostTableSection(plan, length === "detailed"));
  }
  if (includeDeadlines && deadlines) {
    const dl = buildUpcomingDeadlinesSection(deadlines, deadlineLimitFor(length), length === "detailed");
    if (dl) sections.push(dl);
  }
  return sections;
}

function buildEPPostGrant(
  length: BlurbLength,
  includeCostTable: boolean,
  includeDeadlines: boolean,
  asOf: string,
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
  epRoutes: EPRouteOptionEstimate[] = [],
): SummarySection[] {
  let intro = `European Patent (EP) post-grant path comparison as of ${asOf}.`;
  const fork = deadlines?.epPostGrantFork;
  if (fork) {
    intro += ` Grant date ${fork.grantDate}; classic validation deadline ${fork.classicValidationDeadline}`;
    intro +=
      fork.unitaryRequestDeadline !== undefined
        ? `; Unitary Patent request deadline ${fork.unitaryRequestDeadline}.`
        : ".";
  }
  const sections: SummarySection[] = [{ lines: [intro] }];
  if (deadlines) {
    const graceSec = buildDisclosureGraceSection(deadlines);
    if (graceSec) sections.push(graceSec);
  }
  if (epRoutes.length > 0) {
    sections.push(buildEPRoutesSection(epRoutes, length === "short"));
  }
  if (fork) {
    const bullets: string[] = [];
    if (fork.upCumulative10YearEUR !== undefined && fork.upCumulative20YearEUR !== undefined) {
      bullets.push(
        `Unitary Patent renewals: 10-year ${formatFeeMoney(fork.upCumulative10YearEUR, "EUR", 100)}, 20-year ${formatFeeMoney(fork.upCumulative20YearEUR, "EUR", 100)}.`,
      );
    }
    if (fork.classicCumulative10YearEUR !== undefined && fork.classicCumulative20YearEUR !== undefined) {
      bullets.push(
        `Classic Validation renewals: 10-year ${formatFeeMoney(fork.classicCumulative10YearEUR, "EUR", 100)}, 20-year ${formatFeeMoney(fork.classicCumulative20YearEUR, "EUR", 100)}.`,
      );
    }
    if (length === "detailed") {
      if (fork.participatingUPStates.length > 0) {
        bullets.push(`Participating UP states: ${fork.participatingUPStates.join(", ")}.`);
      }
      if (fork.selectedClassicStates.length > 0) {
        bullets.push(`Selected classic states: ${fork.selectedClassicStates.join(", ")}.`);
      }
      bullets.push(...fork.notes);
    }
    if (bullets.length > 0) sections.push({ heading: "Renewal Trajectory", bullets });
  }
  if (includeCostTable && plan && plan.officeTotals.length > 0 && length === "detailed") {
    sections.push(buildCostTableSection(plan, true));
  }
  if (includeDeadlines && deadlines) {
    const dl = buildUpcomingDeadlinesSection(deadlines, deadlineLimitFor(length), length === "detailed");
    if (dl) sections.push(dl);
  }
  return sections;
}

function buildQuickEstimate(
  length: BlurbLength,
  includeCostTable: boolean,
  includeDeadlines: boolean,
  asOf: string,
  officeList: string,
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
  gates?: SpendGateBreakdown,
): SummarySection[] {
  let summary = `Quick cost estimate as of ${asOf} for ${officeList}.`;
  if (plan) {
    if (plan.grandTotalConvertedMinor !== undefined) {
      summary += ` Projected total: ${formatFeeMoney(plan.grandTotalConvertedMinor, plan.targetCurrency, plan.targetMinorUnitsPerMajor)}.`;
    } else {
      summary += ` FX rates needed for ${plan.missingFXCurrencies.join(", ")}.`;
    }
  }
  const bullets: string[] = [];
  const nowBucket = gates?.buckets.find((b) => b.gateKey === "now");
  if (gates && nowBucket && nowBucket.itemCount > 0 && nowBucket.totalConvertedMinor !== undefined) {
    const amt = formatFeeMoney(
      nowBucket.totalConvertedMinor,
      gates.targetCurrency,
      gates.targetMinorUnitsPerMajor,
    );
    bullets.push(`Immediate filing gate (${nowBucket.itemCount} items): ${amt}.`);
  }
  if (plan && plan.unpricedItems.length > 0) {
    const formatted = plan.unpricedItems.map(formatUnpricedItemTag).join("; ");
    bullets.push(`Unpriced fee items (${plan.unpricedItems.length}, omitted from totals): ${formatted}.`);
  }
  const next = deadlines?.milestones
    .filter((m) => !m.isPastDue && m.daysFromAsOf >= 0)
    .sort(compareMilestones)[0];
  if (next) {
    const cleanTitle = stripLeadingOfficePrefix(next.title, next.office);
    bullets.push(`Next milestone: ${next.date} [${next.office}] ${cleanTitle}.`);
  }
  const sections: SummarySection[] = [{ lines: [summary], bullets }];
  if (deadlines) {
    const graceSec = buildDisclosureGraceSection(deadlines);
    if (graceSec) sections.push(graceSec);
  }
  if (includeCostTable && plan && plan.officeTotals.length > 0 && length !== "short") {
    sections.push(buildCostTableSection(plan, length === "detailed"));
  }
  if (includeDeadlines && deadlines && length === "detailed") {
    const dl = buildUpcomingDeadlinesSection(deadlines, 8, true);
    if (dl) sections.push(dl);
  }
  return sections;
}

function buildScheduleDeadlines(
  length: BlurbLength,
  includeCostTable: boolean,
  asOf: string,
  officeList: string,
  plan?: FeePlanSnapshot,
  deadlines?: DeadlinesSnapshot,
): SummarySection[] {
  const totalCount = deadlines?.milestones.length ?? 0;
  const overdueCount = deadlines?.milestones.filter((m) => m.isPastDue).length ?? 0;
  const intro =
    `Deadline schedule as of ${asOf} for ${officeList}: ${totalCount} milestone(s) tracked` +
    ` (${overdueCount} past due).`;
  const sections: SummarySection[] = [{ lines: [intro] }];
  if (deadlines) {
    const graceSec = buildDisclosureGraceSection(deadlines);
    if (graceSec) sections.push(graceSec);
    const dl = buildUpcomingDeadlinesSection(
      deadlines,
      deadlineLimitFor(length),
      length === "detailed",
      true,
    );
    if (dl) sections.push(dl);
    const alertBullets = [
      ...(deadlines.dateAnomalies ?? []).map((a) => `Date warning: ${a}`),
      ...deadlines.priorityRestorationAlerts.map(
        (a) => `Priority [${a.office}]: ${stripLeadingOfficePrefix(a.message, a.office)}`,
      ),
    ];
    if (alertBullets.length > 0) {
      const cap = length === "short" ? 2 : alertBullets.length;
      sections.push({ heading: "Key Alerts", bullets: alertBullets.slice(0, cap) });
    }
    if (length !== "short") {
      for (const group of groupTimingNotices(deadlines.timingNotices)) {
        sections.push({ heading: group.heading, bullets: group.items.map((i) => i.message) });
      }
    }
  }
  if (includeCostTable && plan && plan.officeTotals.length > 0 && length !== "short") {
    sections.push(buildCostTableSection(plan, length === "detailed"));
  }
  return sections;
}

export interface BuildEmailBlurbParams {
  options: BlurbOptions;
  plan?: FeePlanSnapshot | FeePlannerReport;
  deadlines?: DeadlinesSnapshot | ProjectDeadlinesReport;
  epRoutes?: EPRouteOptionEstimate[];
  openItems?: SummaryOpenItem[];
}

function isPlanReport(p: FeePlanSnapshot | FeePlannerReport): p is FeePlannerReport {
  return "filingRoute" in p;
}

function isDeadlinesReport(d: DeadlinesSnapshot | ProjectDeadlinesReport): d is ProjectDeadlinesReport {
  return "filingRoute" in d;
}

export function buildEmailBlurb(params: BuildEmailBlurbParams): GeneratedBlurb {
  const template = params.options.template;
  const length = params.options.length ?? "standard";
  const includeCostTable = params.options.includeCostTable ?? true;
  const includeDeadlines = params.options.includeDeadlines ?? true;
  const includeOpenItems = params.options.includeOpenItems ?? false;
  const shareSafe = params.options.shareSafe ?? true;
  const redactNoteText = params.options.redactNoteText ?? false;
  const subjectPrefix = params.options.subjectPrefix?.trim();

  const plan =
    params.plan === undefined
      ? undefined
      : isPlanReport(params.plan)
        ? mapPlanSnapshot(params.plan)
        : params.plan;
  const deadlines =
    params.deadlines === undefined
      ? undefined
      : isDeadlinesReport(params.deadlines)
        ? mapDeadlinesSnapshot(params.deadlines)
        : params.deadlines;
  const epRoutes = params.epRoutes ?? [];
  const openItems = params.openItems ?? [];

  const asOf = plan?.asOf ?? deadlines?.asOf ?? "n/a";
  const offices = resolveOffices(plan, deadlines);
  const officeList = offices.length === 0 ? "Selected Jurisdictions" : offices.join(", ");
  const notice = buildUnverifiedNotice(plan, deadlines);
  const filteredItems = filterOpenItems(openItems, !shareSafe, redactNoteText);
  const gates = plan !== undefined ? spendGateBreakdown(plan, plan.asOf) : undefined;

  const baseSubject = `${BLURB_TEMPLATE_DISPLAY_NAMES[template]}: ${officeList}, ${asOf}`;
  const subject = subjectPrefix && subjectPrefix.length > 0 ? `${subjectPrefix} ${baseSubject}` : baseSubject;

  let sections: SummarySection[];
  switch (template) {
    case "budget-overview":
      sections = buildBudgetOverview(
        length,
        includeCostTable,
        includeDeadlines,
        asOf,
        officeList,
        plan,
        deadlines,
        gates,
      );
      break;
    case "filing-strategy":
      sections = buildFilingStrategy(
        length,
        includeCostTable,
        includeDeadlines,
        asOf,
        offices,
        officeList,
        plan,
        deadlines,
        epRoutes,
      );
      break;
    case "ep-post-grant":
      sections = buildEPPostGrant(
        length,
        includeCostTable,
        includeDeadlines,
        asOf,
        plan,
        deadlines,
        epRoutes,
      );
      break;
    case "quick-estimate":
      sections = buildQuickEstimate(
        length,
        includeCostTable,
        includeDeadlines,
        asOf,
        officeList,
        plan,
        deadlines,
        gates,
      );
      break;
    case "schedule-deadlines":
      sections = buildScheduleDeadlines(
        length,
        includeCostTable,
        asOf,
        officeList,
        plan,
        deadlines,
      );
      break;
  }

  if (includeOpenItems) {
    sections.push(buildOpenItemsSection(filteredItems.visible, filteredItems.strippedPrivateCount));
  }
  if (notice !== undefined) {
    sections.push({ heading: "Estimate & Verification Notice", lines: [notice] });
  }

  const plainText = renderPlainTextSections(undefined, sections);
  const markdown = renderMarkdownSections(subject, sections);
  const html = renderHTMLSections(subject, sections, true);
  const invariantTokens = extractBlurbInvariantTokens(plainText, offices, notice !== undefined);

  const out: GeneratedBlurb = {
    template,
    length,
    subject,
    plainText,
    html,
    markdown,
    strippedPrivateCount: filteredItems.strippedPrivateCount,
    invariantTokens,
  };
  if (notice !== undefined) out.unverifiedNotice = notice;
  return out;
}

export const EmailBlurbBuilder = {
  build: buildEmailBlurb,
  parseTemplate: parseBlurbTemplate,
  parseLength: parseBlurbLength,
};

export const BlurbInvariantChecker = {
  extractTokens: extractBlurbInvariantTokens,
  verify: verifyBlurbInvariants,
};
