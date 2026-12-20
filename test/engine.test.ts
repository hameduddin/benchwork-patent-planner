// Golden tests: the TypeScript engine must reproduce the Swift CLI `--json` output exactly.
// Run: node --test test/

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeDeadlines,
  InvalidParamsError,
  loadEngineData,
  planFees,
  runBlurbCLI,
  runCLI,
  runCompareCLI,
  runCoverageCLI,
  runDatesResolveCLI,
  runDeadlinesCLIWithICS,
  runPlanCLI,
  runSummaryCLI,
  runWhatIfCLI,
  type WorldMapAtlas,
} from "../src/engine/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const goldenDir = join(here, "goldens");

interface Golden {
  kind:
    | "deadlines"
    | "plan"
    | "dates"
    | "compare"
    | "coverage"
    | "summary"
    | "blurb"
    | "deadlines-ics"
    | "what-if"
    | "plan-cli"
    | "plan-merge-applied"
    | "review-packet-html";
  args: string[];
  files?: Record<string, string>;
  output: unknown;
}

const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));
const rawAtlas = JSON.parse(readFileSync(join(dataDir, "world-map.json"), "utf8")) as {
  attribution: string;
  countries: WorldMapAtlas["countries"];
};
const atlas: WorldMapAtlas = {
  attribution: rawAtlas.attribution,
  countries: rawAtlas.countries,
  byISO2: Object.fromEntries(rawAtlas.countries.map((c) => [c.iso2.toUpperCase(), c])),
};

for (const file of readdirSync(goldenDir).filter((f) => f.endsWith(".json")).sort()) {
  test(file, () => {
    const golden = JSON.parse(readFileSync(join(goldenDir, file), "utf8")) as Golden;
    let raw: unknown;
    switch (golden.kind) {
      case "dates":
        raw = runDatesResolveCLI(golden.args);
        break;
      case "compare":
        raw = runCompareCLI(golden.args, data);
        break;
      case "coverage":
        raw = runCoverageCLI(golden.args, data, atlas);
        break;
      case "summary":
        raw = runSummaryCLI(golden.args, data).envelope;
        break;
      case "blurb":
        raw = runBlurbCLI(golden.args, data).envelope;
        break;
      case "deadlines-ics":
        raw = runDeadlinesCLIWithICS(golden.args, data).ics?.content;
        break;
      case "what-if":
        raw = runWhatIfCLI(golden.args, data).envelope;
        break;
      case "plan-cli":
      case "plan-merge-applied":
      case "review-packet-html": {
        const vfs = new Map<string, string>(Object.entries(golden.files ?? {}));
        const res = runPlanCLI(golden.args, data, {
          readFileText: (p) => {
            const v = vfs.get(p);
            if (v === undefined) throw new Error(`missing virtual file: ${p}`);
            return v;
          },
          writeFileText: (p, content) => {
            vfs.set(p, content);
          },
          fileExists: (p) => vfs.has(p),
          nowISO: () => "2026-06-02T12:00:00Z",
        });
        if (golden.kind === "plan-cli") {
          raw = res.envelope;
        } else if (golden.kind === "plan-merge-applied") {
          const outIdx = golden.args.indexOf("--out");
          const outPath = golden.args[outIdx + 1];
          raw = JSON.parse(vfs.get(outPath) ?? "{}").annotations;
        } else {
          const outIdx = golden.args.indexOf("--out");
          const outPath = golden.args[outIdx + 1];
          raw = vfs.get(outPath);
        }
        break;
      }
      default:
        raw = runCLI(golden.kind, golden.args, data);
        break;
    }
    const actual = JSON.parse(JSON.stringify(raw));
    assert.deepStrictEqual(actual, golden.output);
  });
}

// Service validation messages (ProjectDeadlinesServiceImpl.swift).
const rejects = (fn: () => unknown, message: string) =>
  assert.throws(fn, (e: unknown) => e instanceof InvalidParamsError && e.message === message);

test("service validation errors", () => {
  rejects(() => planFees({ offices: [" "] }, data), "at least one office code is required");
  rejects(
    () => computeDeadlines({ offices: ["US", "XX"], asOf: "2026-01-01" }, data),
    `unknown office 'XX'; supported offices: ${[...data.offices.fees].sort().join(", ")}`,
  );
  rejects(() => planFees({ offices: ["US"], claimCount: -1 }, data), "claimCount cannot be negative");
  rejects(
    () => planFees({ offices: ["US"], claimCount: 2, independentCount: 3 }, data),
    "independentCount must be between 0 and claimCount",
  );
  rejects(() => planFees({ offices: ["US"], multipleDependentClaims: -1 }, data), "multipleDependentClaims cannot be negative");
  rejects(() => planFees({ offices: ["US"], filingDate: "2026-02-30", asOf: "2026-01-01" }, data), "2026-02-30 is not a valid date (YYYY-MM-DD)");
  rejects(
    () => planFees({ offices: ["US"], filingDate: "2026-02-01", grantDate: "2025-01-01", asOf: "2026-01-01" }, data),
    "grantDate 2025-01-01 is before filingDate 2026-02-01",
  );
  rejects(() => planFees({ offices: ["US"], targetCurrency: "xyz", asOf: "2026-01-01" }, data), "invalid FX rate: unknown target currency XYZ");
});
