#!/usr/bin/env node
// Validates bundled JSON data files and runs typecheck, build, and tests.
//
// Usage:
//   node scripts/validate-data.mjs [--data-only] [--allow-verified]

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const dataDir = join(repoRoot, "public", "data");

function parseArgs(argv) {
  const opts = { dataOnly: false, allowVerified: false, help: false };
  for (const a of argv) {
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--data-only") opts.dataOnly = true;
    else if (a === "--allow-verified") opts.allowVerified = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function fail(msg) {
  process.stderr.write(`[FAIL] ${msg}\n`);
  process.exit(1);
}

function info(msg) {
  process.stdout.write(`[ok] ${msg}\n`);
}

function walkVerifiedFields(node, filePath, trail, hits) {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) walkVerifiedFields(node[i], filePath, `${trail}[${i}]`, hits);
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if ((k === "verifiedOn" || k === "verifiedBy") && typeof v === "string" && v.trim().length > 0) {
        hits.push(`${filePath}${trail}.${k}=${JSON.stringify(v)}`);
      } else {
        walkVerifiedFields(v, filePath, `${trail}.${k}`, hits);
      }
    }
  }
}

function walkFloats(node, filePath, trail, hits) {
  if (typeof node === "number") {
    if (!Number.isInteger(node)) hits.push(`${filePath}${trail}=${node}`);
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) walkFloats(node[i], filePath, `${trail}[${i}]`, hits);
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) walkFloats(v, filePath, `${trail}.${k}`, hits);
  }
}

function checkMetaAndOffices() {
  const metaPath = join(dataDir, "meta.json");
  if (!existsSync(metaPath)) fail(`Missing ${metaPath}`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  if (typeof meta.exportedAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(meta.exportedAt)) {
    fail(`public/data/meta.json has invalid exportedAt: ${JSON.stringify(meta.exportedAt)}`);
  }
  info(`meta.json exportedAt=${meta.exportedAt}`);

  const officesPath = join(dataDir, "offices.json");
  if (!existsSync(officesPath)) fail(`Missing ${officesPath}`);
  const offices = JSON.parse(readFileSync(officesPath, "utf8"));
  if (!Array.isArray(offices.fees) || offices.fees.length === 0) fail("offices.json fees list is empty");
  if (!Array.isArray(offices.renewals) || offices.renewals.length === 0) fail("offices.json renewals list is empty");
  for (const id of offices.fees) {
    const p = join(dataDir, "fees", `${id}.json`);
    if (!existsSync(p)) fail(`offices.json lists fee schedule '${id}' but ${p} is missing`);
  }
  for (const id of offices.renewals) {
    const p = join(dataDir, "renewals", `${id}.json`);
    if (!existsSync(p)) fail(`offices.json lists renewal schedule '${id}' but ${p} is missing`);
  }
  info(`offices.json: ${offices.fees.length} fee schedules, ${offices.renewals.length} renewal schedules`);
}

function checkDataFiles(opts) {
  const subdirs = ["fees", "renewals", "tables"];
  const verifiedHits = [];
  const floatHits = [];
  let fileCount = 0;
  let tableCount = 0;
  for (const sub of subdirs) {
    const dir = join(dataDir, sub);
    if (!existsSync(dir)) fail(`Missing data directory: public/data/${sub}`);
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(".json")) continue;
      fileCount++;
      const parsed = JSON.parse(readFileSync(join(dir, name), "utf8"));
      walkVerifiedFields(parsed, `public/data/${sub}/${name}`, "", verifiedHits);
      if (sub === "tables") {
        tableCount++;
        walkFloats(parsed, `public/data/tables/${name}`, "", floatHits);
      }
    }
  }
  if (!opts.allowVerified && verifiedHits.length > 0) {
    fail(
      `Found ${verifiedHits.length} non-empty verifiedOn/verifiedBy entries (pass --allow-verified to opt in):\n  ` +
        verifiedHits.slice(0, 10).join("\n  ") +
        (verifiedHits.length > 10 ? `\n  ... (+${verifiedHits.length - 10} more)` : ""),
    );
  }
  info(`Checked ${fileCount} JSON data files`);

  if (floatHits.length > 0) {
    fail(
      `Found ${floatHits.length} non-integer values in public/data/tables/*.json:\n  ` +
        floatHits.slice(0, 10).join("\n  ") +
        (floatHits.length > 10 ? `\n  ... (+${floatHits.length - 10} more)` : ""),
    );
  }
  if (tableCount < 11) {
    fail(`Expected at least 11 table JSON files in public/data/tables/, got ${tableCount}`);
  }
  info(`Integer-only tables check: 0 floats across ${tableCount} tables`);

  const refsPath = join(dataDir, "tables", "official-references.json");
  if (!existsSync(refsPath)) fail(`Missing ${refsPath}`);
  const refs = JSON.parse(readFileSync(refsPath, "utf8"));
  const findStates = (id) => refs.references?.find((r) => r.id === id)?.states ?? [];
  const epc = findStates("epc_contracting_states");
  const extVal = findStates("epo_extension_validation_states");
  const up = findStates("unitary_patent_participation");
  if (epc.length < 40 || !epc.includes("MD")) {
    fail(`official-references.json epc_contracting_states expected >= 40 states incl. MD, got ${epc.length}`);
  }
  if (extVal.length < 6) {
    fail(`official-references.json epo_extension_validation_states expected >= 6 states, got ${extVal.length}`);
  }
  if (up.length < 18 || !up.includes("RO")) {
    fail(`official-references.json unitary_patent_participation expected >= 18 states incl. RO, got ${up.length}`);
  }
  info(`official-references.json: ${epc.length} EPC, ${extVal.length} ext/val, ${up.length} UP states`);

  const presetsPath = join(dataDir, "tables", "presets.json");
  if (!existsSync(presetsPath)) fail(`Missing ${presetsPath}`);
  const presets = JSON.parse(readFileSync(presetsPath, "utf8"));
  if (!Array.isArray(presets.officePresets) || presets.officePresets.length < 7) {
    fail(`presets.json officePresets expected >= 7 entries, got ${presets.officePresets?.length ?? 0}`);
  }
  const europePreset = presets.officePresets.find((p) => p.id === "europe");
  if (!europePreset || JSON.stringify(europePreset.offices) !== JSON.stringify(["EP", "GB", "CH"])) {
    fail(`presets.json europe preset expected ["EP","GB","CH"], got ${JSON.stringify(europePreset?.offices)}`);
  }
  if (!Array.isArray(presets.receivingOffices) || presets.receivingOffices.length < 4) {
    fail("presets.json receivingOffices expected >= 4 entries");
  }
  if (!Array.isArray(presets.closedDirectPCTOffices) || presets.closedDirectPCTOffices.length < 5) {
    fail("presets.json closedDirectPCTOffices expected >= 5 entries");
  }
  if (!Array.isArray(presets.nonPCTOffices) || presets.nonPCTOffices.length < 4) {
    fail("presets.json nonPCTOffices expected >= 4 entries");
  }
  if (typeof presets.wipoPCTTimeLimitsURL !== "string" || !presets.wipoPCTTimeLimitsURL.startsWith("https://")) {
    fail("presets.json wipoPCTTimeLimitsURL invalid");
  }
  if (
    typeof presets.wipoNationalChapterURLTemplate !== "string" ||
    !presets.wipoNationalChapterURLTemplate.includes("{office}")
  ) {
    fail("presets.json wipoNationalChapterURLTemplate invalid");
  }
  if (!presets.attorneyFallback || typeof presets.attorneyFallback.firstFiling !== "number") {
    fail("presets.json attorneyFallback missing or invalid");
  }
  info(`presets.json: ${presets.officePresets.length} presets, ${presets.receivingOffices.length} ROs`);

  const mapPath = join(dataDir, "tables", "map-coverage.json");
  if (!existsSync(mapPath)) fail(`Missing ${mapPath}`);
  const mapCov = JSON.parse(readFileSync(mapPath, "utf8"));
  const expectedOrder = ["EP", "EP-UP", "EA", "AP", "OA"];
  if (JSON.stringify(mapCov.regionalFallbackOrder) !== JSON.stringify(expectedOrder)) {
    fail(`map-coverage.json regionalFallbackOrder expected ${JSON.stringify(expectedOrder)}`);
  }
  if (!Array.isArray(mapCov.worldBounds) || mapCov.worldBounds.length !== 4 || !mapCov.worldBounds.every(Number.isInteger)) {
    fail("map-coverage.json worldBounds expected 4 integer bounds");
  }
  if (
    !Array.isArray(mapCov.regionPresets) ||
    mapCov.regionPresets.length < 7 ||
    !mapCov.regionPresets.every((p) => Array.isArray(p.bbox) && p.bbox.length === 4 && p.bbox.every(Number.isInteger))
  ) {
    fail("map-coverage.json regionPresets expected >= 7 entries with 4-integer bboxes");
  }
  const byCode = Object.fromEntries((mapCov.regionalOffices ?? []).map((o) => [o.code, o]));
  for (const code of expectedOrder) {
    if (!byCode[code] || !Array.isArray(byCode[code].members) || byCode[code].members.length === 0) {
      fail(`map-coverage.json regionalOffices missing or empty for ${code}`);
    }
  }
  if (byCode["EP"].members.length < 40 || !byCode["EP"].members.includes("MD")) {
    fail("map-coverage.json EP members expected >= 40 incl. MD");
  }
  if (byCode["EP-UP"].members.length < 18 || !byCode["EP-UP"].members.includes("RO")) {
    fail("map-coverage.json EP-UP members expected >= 18 incl. RO");
  }
  info(`map-coverage.json: ${mapCov.regionalOffices.length} regional offices, ${mapCov.regionPresets.length} region presets`);

  const dlRulesPath = join(dataDir, "tables", "deadline-rules.json");
  if (!existsSync(dlRulesPath)) fail(`Missing ${dlRulesPath}`);
  const dlRules = JSON.parse(readFileSync(dlRulesPath, "utf8"));
  const validGroups = new Set(["exam_request", "priority_document", "priority_claim", "formalities"]);
  const validAnchors = new Set([
    "disclosure",
    "priority",
    "filing",
    "officeFiling",
    "pctFiling",
    "priorityOrFiling",
    "effectiveFiling",
    "publication",
    "grant",
  ]);
  const ruleIDs = new Set((dlRules.rules ?? []).map((r) => r.id));
  let outerCutoffCount = 0;
  let priorPriorityCount = 0;
  for (const r of dlRules.rules ?? []) {
    if (r.requirePriorPriority !== undefined && typeof r.requirePriorPriority !== "boolean") {
      fail(`deadline-rules.json rule '${r.id}' has non-boolean requirePriorPriority`);
    }
    if (r.requirePriorPriority === true) priorPriorityCount++;
    const hasAnchor = typeof r.outerCutoffBefore === "string" && r.outerCutoffBefore.length > 0;
    const hasGroup = typeof r.timingNoticeGroup === "string" && r.timingNoticeGroup.length > 0;
    if (hasAnchor !== hasGroup) {
      fail(`deadline-rules.json rule '${r.id}' must set both outerCutoffBefore and timingNoticeGroup together`);
    }
    if (hasAnchor) {
      outerCutoffCount++;
      if (!validGroups.has(r.timingNoticeGroup)) {
        fail(`deadline-rules.json rule '${r.id}' has unknown timingNoticeGroup '${r.timingNoticeGroup}'`);
      }
      const a = r.outerCutoffBefore;
      const okAnchor =
        validAnchors.has(a) ||
        (a.startsWith("event:") && a.length > 6) ||
        (a.startsWith("rule:") && ruleIDs.has(a.slice(5)));
      if (!okAnchor) {
        fail(`deadline-rules.json rule '${r.id}' has invalid outerCutoffBefore '${a}'`);
      }
    }
  }
  if (outerCutoffCount < 130) {
    fail(`deadline-rules.json expected >= 130 rules with outerCutoffBefore/timingNoticeGroup, got ${outerCutoffCount}`);
  }
  const eventTypes = dlRules.eventTypes ?? [];
  if (!Array.isArray(eventTypes) || eventTypes.length < 25) {
    fail(`deadline-rules.json expected >= 25 eventTypes, got ${eventTypes.length}`);
  }
  const declaredEvents = new Set(eventTypes.map((e) => e.key));
  for (const r of dlRules.rules ?? []) {
    if ((r.ladderGroup !== undefined) !== (r.ladderTier !== undefined)) {
      fail(`deadline-rules.json rule '${r.id}' must set both ladderGroup and ladderTier together`);
    }
    for (const t of r.terms ?? []) {
      if (typeof t.anchor === "string" && t.anchor.startsWith("event:")) {
        const k = t.anchor.slice("event:".length);
        if (!declaredEvents.has(k)) {
          fail(`deadline-rules.json rule '${r.id}' references undeclared event:${k}`);
        }
      }
    }
  }
  info(
    `deadline-rules.json: ${dlRules.rules.length} rules (${outerCutoffCount} timing notices, ${priorPriorityCount} requirePriorPriority, ${eventTypes.length} eventTypes)`,
  );
}

function runNpm(scriptName) {
  process.stdout.write(`\n--- npm run ${scriptName} ---\n`);
  const res = spawnSync("npm", ["run", scriptName], { cwd: repoRoot, stdio: "inherit" });
  if (res.status !== 0) fail(`npm run ${scriptName} exited with code ${res.status ?? 1}`);
  info(`npm run ${scriptName} passed`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write("Usage: node scripts/validate-data.mjs [--data-only] [--allow-verified]\n");
    return;
  }
  checkMetaAndOffices();
  checkDataFiles(opts);
  if (!opts.dataOnly) {
    runNpm("check");
    runNpm("build");
    runNpm("test");
  }
  process.stdout.write("\n[PASS] Validation succeeded.\n");
}

main();
