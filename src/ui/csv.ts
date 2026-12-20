// CSV import and export. One importer recognises the kind of file from its
// headers; each kind can also be exported with current values to edit and re-import.

import { minorUnitsPerMajor } from "../engine/fx.ts";
import type { EngineData } from "../engine/types.ts";
import { formatMinor, parseRate, parseToMinor } from "./money.ts";
import { currentRow, setAmount } from "./rules.ts";
import { reconcileEPStatesWithOffices, type AttorneyOverride, type State, type TranslationOverride } from "./state.ts";

export type CSVKind = "attorney" | "translation" | "fees" | "renewals" | "grace" | "fx";

export const CSV_KINDS: { kind: CSVKind; title: string; columns: string }[] = [
  { kind: "attorney", title: "Attorney fees", columns: "office, fee, currency; or office, currency, filing, npe, exam, grant, maintenance" },
  { kind: "translation", title: "Translation rates", columns: "office, per_word, currency" },
  { kind: "fees", title: "Official fees", columns: "office, item_id, entity, amount, currency" },
  { kind: "renewals", title: "Renewal fees", columns: "office, stage_id, entity, amount, currency" },
  { kind: "grace", title: "Grace periods", columns: "office, months" },
  { kind: "fx", title: "Exchange rates", columns: "currency, rate (to your target currency)" },
];

export const ATTORNEY_STAGES: [keyof Omit<AttorneyOverride, "currency">, string, string[]][] = [
  ["firstFiling", "Filing", ["filing", "first_filing", "firstfiling"]],
  ["nationalPhase", "NPE", ["npe", "national_phase", "nationalphase"]],
  ["examination", "Exam", ["exam", "examination"]],
  ["grant", "Grant", ["grant"]],
  ["maintenancePerYear", "Maint./yr", ["maintenance", "maintenance_per_year", "maint"]],
];

const MAX_BYTES = 1_000_000;
const MAX_ROWS = 5000;

// ---- Parsing ------------------------------------------------------------------

interface ParsedCSVRow {
  cells: string[];
  lineNumber: number;
}

function parseCSVWithLines(text: string): ParsedCSVRow[] {
  if (text.length > MAX_BYTES) throw new Error("The file is larger than 1 MB.");
  text = text.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: ParsedCSVRow[] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let lineNo = 1;
  let rowStartLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          while (i + 1 < text.length && (text[i + 1] === " " || (delim !== "\t" && text[i + 1] === "\t"))) {
            i++;
          }
        }
      } else {
        if (ch === "\n") lineNo++;
        else if (ch === "\r") {
          lineNo++;
          if (text[i + 1] === "\n") {
            cell += "\n";
            i++;
            continue;
          }
        }
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === "") {
      // T20: Allow leading whitespace before a quoted CSV cell (e.g. `, "US"`).
      cell = "";
      quoted = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push({ cells: row.map((c) => c.trim()), lineNumber: rowStartLine });
      row = [];
      cell = "";
      lineNo++;
      rowStartLine = lineNo;
      if (rows.length > MAX_ROWS + 1) throw new Error(`The file has more than ${MAX_ROWS} rows.`);
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push({ cells: row.map((c) => c.trim()), lineNumber: rowStartLine });
  }
  return rows.filter((r) => r.cells.some((c) => c !== ""));
}

export function parseCSV(text: string): string[][] {
  return parseCSVWithLines(text).map((r) => r.cells);
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const ALIASES: Record<string, string[]> = {
  office: ["office", "country", "country_code", "code", "jurisdiction", "office_code"],
  currency: ["currency", "cur", "ccy", "currency_code"],
  fee: ["fee", "amount", "attorney_fee", "fees", "cost"],
  per_word: ["per_word", "rate_per_word", "translation_per_word", "translation_rate"],
  per_1000_words: ["per_1000_words", "rate_per_1000_words"],
  item_id: ["item_id", "fee_id", "item"],
  stage_id: ["stage_id", "renewal_id", "stage"],
  entity: ["entity", "entity_tier", "tier", "size"],
  months: ["months", "grace_months", "grace_period_months"],
  rate: ["rate", "fx_rate", "exchange_rate"],
  to: ["to", "target", "quote"],
};

interface Table {
  header: string[];
  rows: string[][];
  lineNumbers: number[];
  col(name: string): number;
}

function toTable(parsed: ParsedCSVRow[]): Table {
  const header = (parsed[0]?.cells ?? []).map(norm);
  const col = (name: string) => {
    const names = ALIASES[name] ?? [name];
    return header.findIndex((h) => names.includes(h));
  };
  return {
    header,
    rows: parsed.slice(1).map((r) => r.cells),
    lineNumbers: parsed.slice(1).map((r) => r.lineNumber),
    col,
  };
}

export function detectKind(t: Table): CSVKind | undefined {
  const has = (n: string) => t.col(n) >= 0;
  if (has("item_id")) return "fees";
  if (has("stage_id")) return "renewals";
  if (has("per_word") || has("per_1000_words")) return "translation";
  if (has("office") && has("months") && !has("fee")) return "grace";
  if (has("rate") && has("currency") && !has("office")) return "fx";
  if (has("office") && (has("fee") || ATTORNEY_STAGES.some(([, , names]) => names.some((n) => t.header.includes(n))))) return "attorney";
  return undefined;
}

// ---- Import plans ---------------------------------------------------------------

export interface ImportPlan {
  kind: CSVKind;
  rows: number;
  changes: string[];
  skipped: { line: number; reason: string }[];
  warnings: string[];
  /** Offices the import adds to the selection. */
  adds?: string[];
  apply: (s: State) => void;
}

export interface ImportContext {
  data: EngineData;
  state: State;
  asOf: string;
  attorneyStage: keyof Omit<AttorneyOverride, "currency">;
  attorneyDefaults: Record<string, { currency: string; translationCurrency?: string; translationRatePer1000Words?: number } & Record<string, unknown>>;
}

function money(cur: string, text: string): number | null | "unknown" {
  const m = minorUnitsPerMajor(cur);
  if (m === undefined) return "unknown";
  return parseToMinor(text, m);
}

export function planImport(text: string, ic: ImportContext): ImportPlan {
  const t = toTable(parseCSVWithLines(text));
  if (!t.header.length) throw new Error("The file is empty.");
  const kind = detectKind(t);
  if (!kind) throw new Error(`The columns were not recognized: ${t.header.join(", ")}. Use one of the layouts listed below, or export a CSV to see the layout.`);
  const plan: ImportPlan = { kind, rows: t.rows.length, changes: [], skipped: [], warnings: [], apply: () => {} };
  const cell = (r: string[], name: string) => {
    const i = t.col(name);
    return i >= 0 ? (r[i] ?? "").trim() : "";
  };
  const office = (r: string[]) => cell(r, "office").toUpperCase();
  const line = (i: number) => t.lineNumbers[i] ?? i + 2;
  const { data } = ic;

  if (kind === "attorney") {
    const stageCols = ATTORNEY_STAGES.map(([k, label, names]) => [k, label, t.header.findIndex((h) => names.includes(h))] as const).filter(([, , i]) => i >= 0);
    const updates: Record<string, AttorneyOverride> = {};
    t.rows.forEach((r, i) => {
      const o = office(r);
      const cur = cell(r, "currency").toUpperCase();
      if (!data.feeSchedules[o]) return plan.skipped.push({ line: line(i), reason: `${o || "(blank)"} isn't a bundled office` });
      if (!/^[A-Z]{3}$/.test(cur) || minorUnitsPerMajor(cur) === undefined) return plan.skipped.push({ line: line(i), reason: `${o}: unknown currency "${cur}"` });
      // T13: Reject conflicting currencies for the same office within one CSV instead of silently mislabeling amounts.
      if (updates[o] && updates[o].currency !== cur) {
        return plan.skipped.push({
          line: line(i),
          reason: `${o}: currency "${cur}" conflicts with earlier row in "${updates[o].currency}"; use one currency per office`,
        });
      }
      const prev = updates[o] ?? (ic.state.attorneyOverrides[o]?.currency === cur ? { ...ic.state.attorneyOverrides[o] } : undefined);
      const def = ic.attorneyDefaults[o] ?? ic.attorneyDefaults.DEFAULT;
      const sameAsDefault = def && def.currency === cur;
      const next: AttorneyOverride = prev ?? { currency: cur };
      if (!prev) {
        for (const [k] of ATTORNEY_STAGES) next[k] = sameAsDefault ? (def[k] as number) : 0;
        if (!sameAsDefault && def) plan.warnings.push(`${o}: stages not in the file are set to 0, because the bundled estimate is in ${def.currency}.`);
      }
      const parts: string[] = [];
      let bad = "";
      const setStage = (k: keyof Omit<AttorneyOverride, "currency">, label: string, text: string) => {
        if (!text) return;
        const v = money(cur, text);
        if (v === null || v === "unknown") bad = `${label} amount "${text}" isn't a number`;
        else {
          next[k] = v;
          parts.push(`${label} ${formatMinor(v, cur, minorUnitsPerMajor(cur)!)}`);
        }
      };
      if (t.col("fee") >= 0) setStage(ic.attorneyStage, ATTORNEY_STAGES.find(([k]) => k === ic.attorneyStage)![1], cell(r, "fee"));
      for (const [k, label, idx] of stageCols) setStage(k, label, (r[idx] ?? "").trim());
      if (bad) return plan.skipped.push({ line: line(i), reason: `${o}: ${bad}` });
      if (!parts.length) return plan.skipped.push({ line: line(i), reason: `${o}: no amount` });
      updates[o] = next;
      plan.changes.push(`${o}: ${parts.join(", ")}`);
    });
    plan.warnings = [...new Set(plan.warnings)];
    const isCoveredViaEP = (o: string) => ic.state.offices.includes("EP") && ic.state.epStates.includes(o);
    plan.adds = Object.keys(updates).filter((o) => !ic.state.offices.includes(o) && !isCoveredViaEP(o));
    plan.apply = (s) => {
      for (const [o, v] of Object.entries(updates)) {
        s.attorneyOverrides[o] = v;
        const viaEP = s.offices.includes("EP") && s.epStates.includes(o);
        if (!s.offices.includes(o) && !viaEP) s.offices.push(o);
      }
      reconcileEPStatesWithOffices(s);
      s.attorney = true;
    };
  }

  if (kind === "translation") {
    const updates: Record<string, TranslationOverride> = {};
    t.rows.forEach((r, i) => {
      const o = office(r);
      const cur = cell(r, "currency").toUpperCase();
      if (!data.feeSchedules[o]) return plan.skipped.push({ line: line(i), reason: `${o || "(blank)"} isn't a bundled office` });
      const m = minorUnitsPerMajor(cur);
      if (m === undefined) return plan.skipped.push({ line: line(i), reason: `${o}: unknown currency "${cur}"` });
      const perWord = cell(r, "per_word");
      const per1000 = cell(r, "per_1000_words");
      const v = perWord ? parseToMinor(perWord, m * 1000) : per1000 ? parseToMinor(per1000, m) : null;
      if (v === null) return plan.skipped.push({ line: line(i), reason: `${o}: rate "${perWord || per1000}" isn't a number` });
      updates[o] = { currency: cur, ratePer1000Words: v };
      plan.changes.push(`${o}: ${perWord ? `${perWord} ${cur} per word` : `${per1000} ${cur} per 1,000 words`}`);
    });
    const isCoveredViaEP = (o: string) => ic.state.offices.includes("EP") && ic.state.epStates.includes(o);
    plan.adds = Object.keys(updates).filter((o) => !ic.state.offices.includes(o) && !isCoveredViaEP(o));
    plan.apply = (s) => {
      for (const [o, v] of Object.entries(updates)) {
        s.translationOverrides[o] = v;
        const viaEP = s.offices.includes("EP") && s.epStates.includes(o);
        if (!s.offices.includes(o) && !viaEP) s.offices.push(o);
      }
      reconcileEPStatesWithOffices(s);
      s.translation = true;
    };
  }

  if (kind === "fees" || kind === "renewals") {
    const updates: [string, string, string, number, number | undefined][] = [];
    t.rows.forEach((r, i) => {
      const o = office(r);
      const id = cell(r, kind === "fees" ? "item_id" : "stage_id");
      const entity = cell(r, "entity").toLowerCase();
      const cur = cell(r, "currency").toUpperCase();
      const sched = kind === "fees" ? data.feeSchedules[o] : data.renewalSchedules[o];
      if (!sched) return plan.skipped.push({ line: line(i), reason: `${o || "(blank)"} has no bundled ${kind === "fees" ? "fee" : "renewal"} schedule` });
      const items = kind === "fees" ? (sched as EngineData["feeSchedules"][string]).items : (sched as EngineData["renewalSchedules"][string]).stages;
      const item = items.find((x) => x.id === id);
      if (!item) return plan.skipped.push({ line: line(i), reason: `${o}: no ${kind === "fees" ? "fee item" : "renewal stage"} "${id}"` });
      const entities = entity ? [entity] : sched.entities.length === 1 ? sched.entities : [];
      if (!entities.length || !entities.every((e) => sched.entities.includes(e)))
        return plan.skipped.push({ line: line(i), reason: `${o} ${id}: entity must be one of ${sched.entities.join(", ")}` });
      if (cur && cur !== sched.currency) return plan.skipped.push({ line: line(i), reason: `${o} ${id}: amounts must be in ${sched.currency}` });
      const v = parseToMinor(cell(r, "fee"), sched.minorUnitsPerMajor);
      if (v === null) return plan.skipped.push({ line: line(i), reason: `${o} ${id}: amount "${cell(r, "fee")}" isn't a number` });
      for (const e of entities) {
        const bundled = currentRow(item.rows, ic.asOf)?.amounts[e];
        const current = (kind === "fees" ? ic.state.rules.fees : ic.state.rules.renewals)[o]?.[id]?.[e] ?? bundled;
        updates.push([o, id, e, v, bundled]);
        if (current !== v) {
          const restoreTag = v === bundled ? " (restores bundled)" : "";
          plan.changes.push(
            `${o} ${id} (${e}): ${formatMinor(current, sched.currency, sched.minorUnitsPerMajor)} → ${formatMinor(v, sched.currency, sched.minorUnitsPerMajor)}${restoreTag}`,
          );
        }
      }
    });
    plan.apply = (s) => {
      const map = kind === "fees" ? s.rules.fees : s.rules.renewals;
      for (const [o, id, e, v, bundled] of updates) setAmount(map, o, id, e, v, bundled);
    };
  }

  if (kind === "grace") {
    const updates: [string, number][] = [];
    t.rows.forEach((r, i) => {
      const o = office(r);
      const rule = data.gracePeriods.rules.find((g) => g.office === o);
      if (!rule) return plan.skipped.push({ line: line(i), reason: `${o || "(blank)"} has no bundled grace-period rule` });
      const m = cell(r, "months");
      if (!/^\d{1,2}$/.test(m) || Number(m) > 36) return plan.skipped.push({ line: line(i), reason: `${o}: months must be a whole number from 0 to 36` });
      const currentGrace = ic.state.rules.grace[o] ?? rule.months;
      updates.push([o, Number(m)]);
      if (Number(m) !== currentGrace) {
        plan.changes.push(`${o}: ${currentGrace} → ${m} months${Number(m) === rule.months ? " (restores bundled)" : ""}`);
      }
    });
    plan.apply = (s) => {
      for (const [o, m] of updates) {
        const bundled = data.gracePeriods.rules.find((g) => g.office === o)!.months;
        if (m === bundled) delete s.rules.grace[o];
        else s.rules.grace[o] = m;
      }
    };
  }

  if (kind === "fx") {
    const updates: [string, string][] = [];
    t.rows.forEach((r, i) => {
      const cur = cell(r, "currency").toUpperCase();
      const to = cell(r, "to").toUpperCase();
      if (!/^[A-Z]{3}$/.test(cur)) return plan.skipped.push({ line: line(i), reason: `unknown currency "${cur}"` });
      if (to && to !== ic.state.target) return plan.skipped.push({ line: line(i), reason: `${cur}: rate is to ${to}, but your target currency is ${ic.state.target}` });
      const rate = parseRate(cell(r, "rate"));
      if (!rate) return plan.skipped.push({ line: line(i), reason: `${cur}: rate "${cell(r, "rate")}" isn't a positive number` });
      if (cur === ic.state.target) return plan.skipped.push({ line: line(i), reason: `${cur} is the target currency` });
      updates.push([cur, rate]);
      plan.changes.push(`1 ${cur} = ${rate} ${ic.state.target}`);
    });
    plan.apply = (s) => {
      for (const [c, rate] of updates) s.manualRates[c] = rate;
    };
  }
  return plan;
}

// ---- Export ------------------------------------------------------------------------

export const cellOut = (v: unknown) => {
  const normalized = String(v ?? "").replace(/\r\n?/g, "\n");
  const safe = (/^[\n\t=+\-@]/.test(normalized) ? `'${normalized}` : normalized).replace(
    /\n([=+\-@\t])/g,
    "\n'$1",
  );
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCSV = (rows: unknown[][]) => rows.map((r) => r.map(cellOut).join(",")).join("\r\n") + "\r\n";
const plain = (v: number | undefined, m: number) => (v === undefined ? "" : formatMinor(v, "", m).trim().replace(/,/g, ""));

export function exportCSV(kind: CSVKind, ic: Omit<ImportContext, "attorneyStage"> & { offices: string[]; rates: Record<string, string> }): string {
  const { data, state, offices } = ic;
  if (kind === "attorney") {
    return toCSV([
      ["office", "currency", "filing", "npe", "exam", "grant", "maintenance"],
      ...offices.map((o) => {
        const ov = state.attorneyOverrides[o];
        const def = ic.attorneyDefaults[o] ?? ic.attorneyDefaults.DEFAULT;
        const cur = ov?.currency ?? def.currency;
        const m = minorUnitsPerMajor(cur) ?? 100;
        const v = (k: keyof Omit<AttorneyOverride, "currency">) => plain((ov?.[k] ?? (def[k] as number)) as number, m);
        return [o, cur, v("firstFiling"), v("nationalPhase"), v("examination"), v("grant"), v("maintenancePerYear")];
      }),
    ]);
  }
  if (kind === "translation") {
    return toCSV([
      ["office", "per_word", "currency"],
      ...offices.map((o) => {
        const ov = state.translationOverrides[o];
        const def = ic.attorneyDefaults[o] ?? ic.attorneyDefaults.DEFAULT;
        const cur = ov?.currency ?? def.translationCurrency ?? "USD";
        const per1000 = ov?.ratePer1000Words ?? def.translationRatePer1000Words;
        return [o, plain(per1000, (minorUnitsPerMajor(cur) ?? 100) * 1000), cur];
      }),
    ]);
  }
  if (kind === "fees" || kind === "renewals") {
    const rows: unknown[][] = [["office", kind === "fees" ? "item_id" : "stage_id", "label", ...(kind === "renewals" ? ["months_from_basis"] : []), "entity", "amount", "currency"]];
    for (const o of offices) {
      const sched = kind === "fees" ? data.feeSchedules[o] : data.renewalSchedules[o];
      if (!sched) continue;
      const items = kind === "fees" ? (sched as EngineData["feeSchedules"][string]).items : (sched as EngineData["renewalSchedules"][string]).stages;
      for (const it of items) {
        const row = currentRow(it.rows, ic.asOf);
        for (const e of sched.entities) {
          const amt = row?.amounts[e];
          if (amt === undefined) continue;
          rows.push([o, it.id, it.label, ...(kind === "renewals" ? [(it as { monthsFromBasis: number }).monthsFromBasis] : []), e, plain(amt, sched.minorUnitsPerMajor), sched.currency]);
        }
      }
    }
    return toCSV(rows);
  }
  if (kind === "grace") {
    return toCSV([["office", "name", "months"], ...data.gracePeriods.rules.filter((g) => offices.includes(g.office)).map((g) => [g.office, g.name, g.months])]);
  }
  return toCSV([["currency", "rate", "to"], ...Object.entries(ic.rates).map(([c, r]) => [c, r, state.target])]);
}
