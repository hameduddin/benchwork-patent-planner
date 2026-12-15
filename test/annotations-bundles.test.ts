// Unit tests: role-neutral annotations, 3-way merge, hardened `.ptplan.json`/`.ptnotes.json` caps,
// offline Review Packet `.html` XSS/CSP security, `#plan=v1.` shareUrl zip-bomb & size fallback,
// backwards-compatible localStorage migration, CLI notes/plan commands, and role-neutrality audit.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANNOTATION_REDACTOR_PLACEHOLDER,
  applyAnnotationMerge,
  buildReviewPacketHTML,
  decodeNotesFile,
  decodePlanBundle,
  deterministicKeepBothID,
  encodeNotesFile,
  encodePlanBundle,
  escapeJSONForScriptTag,
  InvalidParamsError,
  isValidAnnotationAnchor,
  loadEngineData,
  parseAnnotationAnchor,
  PLAN_BUNDLE_LIMITS,
  previewAnnotationMerge,
  redactPlanBundle,
  runNotesCLI,
  runPlanCLI,
  type AnnotationDeletionRef,
  type NotesFileEnvelope,
  type PlanAnnotation,
  type PlanBundleEnvelope,
} from "../src/engine/index.ts";
import {
  checkImportFileByteLimit,
  deleteAnnotationWithTombstone,
} from "../src/ui/annotations.ts";
import {
  decodePlanFromFragment,
  encodePlanToFragment,
  hasNonEmptyBrowserState,
  SHARE_URL_MAX_CHARS,
  SHARE_URL_MAX_DECOMPRESSED_BYTES,
  SHARE_URL_PREFIX,
} from "../src/ui/shareUrl.ts";
import {
  applyPlanBundleToState,
  defaultState,
  migrateSavedState,
  stateToPlanBundle,
} from "../src/ui/state.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));

function makeAnnotation(overrides: Partial<PlanAnnotation> = {}): PlanAnnotation {
  return {
    id: "ann_1",
    anchor: "fee:US",
    visibility: "shared",
    status: "open",
    body: "Sample role-neutral review note",
    createdAt: "2026-06-01T10:00:00Z",
    updatedAt: "2026-06-01T10:00:00Z",
    baseRevision: 0,
    revision: 1,
    replies: [],
    ...overrides,
  };
}

function makePlanBundle(overrides: Partial<PlanBundleEnvelope> = {}): PlanBundleEnvelope {
  return {
    schemaVersion: 1,
    kind: "ptplan",
    planId: "plan_test_01",
    title: "Test Patent Plan",
    exportedAt: "2026-06-01T10:00:00Z",
    verified: 0,
    shareSafe: true,
    unverifiedNotice: "Estimate only — unverified schedules (EP, US); confirm against official schedules.",
    inputs: {
      offices: ["US", "EP"],
      entityTier: "small",
      entityOverrides: {},
      filingRoute: "pctNationalPhase",
      officeRoutes: {},
      pctISA: "US",
      claimCount: 20,
      independentCount: 3,
      multipleDependentClaims: 0,
      epGrantPathKind: "unitaryPatent",
      epClassicStates: [],
      epAdditionalClassicStates: ["GB"],
      selectedStages: [
        "firstFiling",
        "nationalPhase",
        "examination",
        "grant",
        "maintenance",
        "postGrantRemedy",
      ],
      excludedLineIDs: [],
      targetCurrency: "USD",
      asOf: "2026-06-01",
      adjustForHolidays: true,
      searchRequested: false,
      disclosureKind: "existing",
      filingIsEarliestPriority: false,
      priorityDate: "2026-01-15",
      filingDate: "2027-01-15",
      officeFilingDates: {},
      officePriorityDates: {},
      includeAttorneyFees: false,
      includeTranslationFees: false,
      attorneyOverrides: {},
      translationRateOverrides: {},
    },
    dateSpecs: {
      priority: {
        enabled: true,
        mode: "Fixed",
        fixedDay: "2026-01-15",
        anchor: "filing",
        offsetValue: 0,
        offsetUnit: "mo",
      },
      filing: {
        enabled: true,
        mode: "Linked",
        fixedDay: "2026-06-01",
        anchor: "priority",
        offsetValue: 12,
        offsetUnit: "mo",
      },
    },
    customMarkers: [],
    customScenarios: [],
    annotations: [],
    deletedIds: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Anchor grammar & hardened PlanBundle / NotesFile caps
// ---------------------------------------------------------------------------

test("anchor grammar accepts all 7 valid prefixes and rejects invalid/malicious anchors", () => {
  const valid = [
    "fee:US",
    "fee:US:us-filing-utility",
    "fee:WO.CA:pct-transmittal",
    "deadline:EP:ep-npe-31m",
    "date:filing",
    "date:pctFiling",
    "marker:launch_1",
    "scenario:pct-up",
    "issue:upcEffectiveDate:RO",
    "general:plan",
  ];
  for (const a of valid) {
    assert.ok(isValidAnnotationAnchor(a), `expected valid anchor: ${a}`);
    assert.ok(parseAnnotationAnchor(a), `expected parsed anchor: ${a}`);
  }

  const invalid = [
    "",
    "unknown:foo",
    "fee:",
    "fee:us", // lowercase office rejected
    "deadline:US", // missing milestone id
    "date:unknownKey",
    "issue:onlykind",
    "general:has space",
    "general:ctrl\u0007char",
    `general:${"a".repeat(260)}`,
  ];
  for (const a of invalid) {
    assert.equal(isValidAnnotationAnchor(a), false, `expected invalid anchor: ${JSON.stringify(a)}`);
  }
});

test("PlanBundle caps reject >2 MB, schemaVersion > 1, >2000 annotations, >200 replies, >8000 B body, >120 B author", () => {
  // > 2 MiB raw file
  const oversizedRaw = " ".repeat(PLAN_BUNDLE_LIMITS.maxFileBytes + 10);
  assert.throws(() => decodePlanBundle(oversizedRaw), InvalidParamsError);
  assert.throws(() => decodeNotesFile(oversizedRaw), InvalidParamsError);

  // schemaVersion > 1
  const badVer = makePlanBundle({ schemaVersion: 2 });
  assert.throws(() => decodePlanBundle(JSON.stringify(badVer)), InvalidParamsError);

  // unknown kind
  const badKind = makePlanBundle({ kind: "pt-future" });
  assert.throws(() => decodePlanBundle(JSON.stringify(badKind)), InvalidParamsError);

  // > 2,000 annotations
  const manyAnns: PlanAnnotation[] = [];
  for (let i = 0; i < PLAN_BUNDLE_LIMITS.maxAnnotations + 1; i++) {
    manyAnns.push(makeAnnotation({ id: `a_${i}`, body: "x" }));
  }
  assert.throws(() => encodePlanBundle(makePlanBundle({ annotations: manyAnns })), InvalidParamsError);

  // > 200 replies
  const manyReplies = Array.from({ length: PLAN_BUNDLE_LIMITS.maxRepliesPerAnnotation + 1 }, (_, i) => ({
    id: `r_${i}`,
    body: "ok",
    createdAt: "2026-06-01T10:00:00Z",
  }));
  assert.throws(
    () => encodePlanBundle(makePlanBundle({ annotations: [makeAnnotation({ replies: manyReplies })] })),
    InvalidParamsError,
  );

  // > 8,000 UTF-8 bytes body (multi-byte char test: 2,700 × 3-byte char = 8,100 bytes)
  const bigBody = "€".repeat(2700);
  assert.throws(
    () => encodePlanBundle(makePlanBundle({ annotations: [makeAnnotation({ body: bigBody })] })),
    InvalidParamsError,
  );

  // > 120 UTF-8 bytes author
  const bigAuthor = "é".repeat(65); // 130 UTF-8 bytes
  assert.throws(
    () => encodePlanBundle(makePlanBundle({ annotations: [makeAnnotation({ author: bigAuthor })] })),
    InvalidParamsError,
  );

  // Control characters rejected in identifiers and anchors
  assert.throws(
    () => encodePlanBundle(makePlanBundle({ annotations: [makeAnnotation({ id: "bad\u0000id" })] })),
    InvalidParamsError,
  );
  assert.throws(
    () => encodePlanBundle(makePlanBundle({ planId: "bad\u0007plan" })),
    InvalidParamsError,
  );
});

test("Share-Safe encoding strips private annotations by default and sets shareSafe accurately", () => {
  const bundle = makePlanBundle({
    shareSafe: false,
    annotations: [
      makeAnnotation({ id: "s1", visibility: "shared", body: "Shared note" }),
      makeAnnotation({ id: "p1", visibility: "private", body: "Private scratchpad" }),
    ],
  });
  const shareSafeJSON = encodePlanBundle(bundle, false);
  const decodedSafe = decodePlanBundle(shareSafeJSON);
  assert.equal(decodedSafe.shareSafe, true);
  assert.deepEqual(decodedSafe.annotations.map((a) => a.id), ["s1"]);

  const fullJSON = encodePlanBundle(bundle, true);
  const decodedFull = decodePlanBundle(fullJSON);
  assert.equal(decodedFull.shareSafe, false);
  assert.deepEqual(decodedFull.annotations.map((a) => a.id), ["s1", "p1"]);

  // Redaction replaces body & reply bodies with the default redacted placeholder
  const redacted = redactPlanBundle(decodedFull);
  assert.equal(redacted.annotations[0].body, ANNOTATION_REDACTOR_PLACEHOLDER);
  assert.equal(redacted.annotations[1].body, ANNOTATION_REDACTOR_PLACEHOLDER);
});

// ---------------------------------------------------------------------------
// 2. 3-way AnnotationMerger: private immunity, semantic echo, tombstones, keepBoth ID
// ---------------------------------------------------------------------------

test("3-way AnnotationMerger enforces strict private immunity, semantic echo, tombstones, and deterministic keepBoth ID", () => {
  const local: PlanAnnotation[] = [
    makeAnnotation({
      id: "ann_priv",
      anchor: "fee:US",
      visibility: "private",
      status: "open",
      body: "Local private note",
      baseRevision: 0,
      revision: 1,
    }),
    makeAnnotation({
      id: "ann_echo",
      anchor: "fee:EP",
      visibility: "shared",
      status: "decision",
      body: "Exact same body",
      baseRevision: 1,
      revision: 2,
      replies: [{ id: "r1", body: "Local reply", createdAt: "2026-06-01T10:00:00Z" }],
    }),
    makeAnnotation({
      id: "ann_ff",
      anchor: "general:plan",
      visibility: "shared",
      status: "open",
      body: "Old body",
      baseRevision: 0,
      revision: 1,
    }),
    makeAnnotation({
      id: "ann_conflict",
      anchor: "date:filing",
      visibility: "shared",
      status: "question",
      body: "Local edit on filing date </script><!--<img src=x onerror=alert(1)>",
      baseRevision: 1,
      revision: 2,
    }),
    makeAnnotation({
      id: "ann_del_ok",
      anchor: "general:old",
      visibility: "shared",
      status: "open",
      body: "Obsolete",
      baseRevision: 0,
      revision: 1,
    }),
    makeAnnotation({
      id: "ann_del_conflict",
      anchor: "general:budget",
      visibility: "shared",
      status: "decision",
      body: "Edited locally to rev 2",
      baseRevision: 1,
      revision: 2,
    }),
  ];

  const incoming: PlanAnnotation[] = [
    // Attempt to overwrite private note + flip visibility
    makeAnnotation({
      id: "ann_priv",
      anchor: "fee:US",
      visibility: "shared",
      status: "resolved",
      body: "Attack overwrite",
      baseRevision: 1,
      revision: 2,
    }),
    // Semantic echo (different baseRevision/updatedAt, identical anchor/status/body) + new reply
    makeAnnotation({
      id: "ann_echo",
      anchor: "fee:EP",
      visibility: "shared",
      status: "decision",
      body: "Exact same body",
      baseRevision: 0,
      revision: 2,
      replies: [
        { id: "r1", body: "Local reply", createdAt: "2026-06-01T10:00:00Z" },
        { id: "r2", body: "Incoming reply", createdAt: "2026-06-02T10:00:00Z" },
      ],
    }),
    // Fast-forward update
    makeAnnotation({
      id: "ann_ff",
      anchor: "general:plan",
      visibility: "shared",
      status: "approved",
      body: "Updated fast-forward body",
      baseRevision: 1,
      revision: 2,
    }),
    // Diverging editConflict
    makeAnnotation({
      id: "ann_conflict",
      anchor: "date:filing",
      visibility: "shared",
      status: "decision",
      body: "Incoming conflicting edit on filing date",
      baseRevision: 1,
      revision: 2,
    }),
    // Brand new shared annotation
    makeAnnotation({
      id: "ann_new",
      anchor: "deadline:US:us-nonprov-12m",
      visibility: "shared",
      status: "question",
      body: "New incoming note",
    }),
  ];

  const incomingDeletions: AnnotationDeletionRef[] = [
    { id: "ann_priv", baseRevision: 1, deletedAt: "2026-06-02T11:00:00Z" },
    { id: "ann_del_ok", baseRevision: 1, deletedAt: "2026-06-02T11:00:00Z" },
    { id: "ann_del_conflict", baseRevision: 1, deletedAt: "2026-06-02T11:00:00Z" },
  ];

  const preview = previewAnnotationMerge(local, incoming, incomingDeletions);
  assert.equal(preview.preservedPrivateCount, 1);
  assert.deepEqual(preview.added.map((a) => a.id), ["ann_new"]);
  assert.deepEqual(preview.updated.map((a) => a.id), ["ann_echo", "ann_ff"]);
  assert.deepEqual(preview.deletedIds, ["ann_del_ok"]);
  assert.equal(preview.repliesAppended, 1);
  assert.equal(preview.conflicts.length, 2);
  assert.equal(preview.conflicts[0].id, "ann_conflict");
  assert.equal(preview.conflicts[0].kind, "editConflict");
  assert.equal(preview.conflicts[1].id, "ann_del_conflict");
  assert.equal(preview.conflicts[1].kind, "deleteVsEdit");

  // Even if caller passes takeIncoming for ann_priv, private immunity MUST hold!
  const merged = applyAnnotationMerge(local, incoming, incomingDeletions, {
    resolutions: { ann_priv: "takeIncoming" },
  });
  const priv = merged.find((a) => a.id === "ann_priv");
  assert.ok(priv);
  assert.equal(priv.visibility, "private");
  assert.equal(priv.body, "Local private note");

  // Deterministic keepBoth ID uses SHA-256 (`ann_conflict__merged_598c6d32`)
  const expectedKeepBothID = deterministicKeepBothID(
    incoming.find((a) => a.id === "ann_conflict")!,
  );
  assert.equal(expectedKeepBothID, "ann_conflict__merged_598c6d32");
  assert.ok(merged.some((a) => a.id === "ann_conflict"));
  assert.ok(merged.some((a) => a.id === "ann_conflict__merged_598c6d32"));

  // Semantic echo preserved with union-merged replies
  const echo = merged.find((a) => a.id === "ann_echo");
  assert.deepEqual(echo?.replies.map((r) => r.id), ["r1", "r2"]);

  // Clean deletion removed; deleteVsEdit kept local by default
  assert.equal(merged.some((a) => a.id === "ann_del_ok"), false);
  assert.equal(merged.some((a) => a.id === "ann_del_conflict"), true);
});

// ---------------------------------------------------------------------------
// 3. Offline Review Packet HTML: zero-CDN CSP, XSS escaping, textContent-only
// ---------------------------------------------------------------------------

test("ReviewPacketHTML enforces zero-CDN CSP, escapes hostile XSS in script tag, and uses textContent-only DOM", () => {
  const hostile = "</script><!--<img src=x onerror=alert(1)>&\u2028\u2029";
  const escaped = escapeJSONForScriptTag(JSON.stringify({ hostile }));
  assert.equal(escaped.includes("<"), false);
  assert.equal(escaped.includes(">"), false);
  assert.equal(escaped.includes("&"), false);
  assert.equal(escaped.includes("\u2028"), false);
  assert.equal(escaped.includes("\u2029"), false);
  assert.deepEqual(JSON.parse(escaped), { hostile });

  const bundle = makePlanBundle({
    shareSafe: false,
    annotations: [
      makeAnnotation({ id: "s1", visibility: "shared", body: hostile }),
      makeAnnotation({ id: "p1", visibility: "private", body: "Secret private memo" }),
    ],
  });
  const html = buildReviewPacketHTML(bundle, undefined, undefined, { includePrivate: false });

  // Strict zero-CDN CSP
  assert.ok(
    html.includes(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`,
    ),
  );
  // Zero external requests
  assert.equal(/https?:\/\//i.test(html), false);
  // Zero innerHTML / outerHTML / document.write
  assert.equal(/innerHTML|outerHTML|document\.write/i.test(html), false);
  // Private note stripped in Share-Safe default
  assert.equal(html.includes("Secret private memo"), false);
  // Embedded JSON parses cleanly back to exact hostile string without breaking out of </script>
  const match = html.match(/<script type="application\/json" id="pt-packet-data">([\s\S]*?)<\/script>/);
  assert.ok(match);
  assert.equal(match[1].includes("</script>"), false);
  assert.equal(match[1].includes("<!--"), false);
  const parsed = JSON.parse(match[1]) as { shareSafe: boolean; annotations: PlanAnnotation[] };
  assert.equal(parsed.shareSafe, true);
  assert.equal(parsed.annotations.length, 1);
  assert.equal(parsed.annotations[0].body, hostile);
});

// ---------------------------------------------------------------------------
// 4. Web-only `#plan=v1.` shareUrl: round-trip, private strip, 6 KB fallback, 2 MB zip-bomb guard
// ---------------------------------------------------------------------------

test("shareUrl round-trips, enforces Share-Safe private stripping, falls back past 6 KB, and blocks 2 MB zip-bombs", async () => {
  const bundle = makePlanBundle({
    shareSafe: false,
    annotations: [
      makeAnnotation({ id: "s1", visibility: "shared", body: "Shared note for URL" }),
      makeAnnotation({ id: "p1", visibility: "private", body: "MUST NOT APPEAR IN URL" }),
    ],
  });

  const encoded = await encodePlanToFragment(bundle);
  assert.equal(encoded.kind, "ok");
  if (encoded.kind !== "ok") throw new Error("expected ok");
  assert.ok(encoded.fragment.startsWith(SHARE_URL_PREFIX));
  assert.ok(encoded.fragment.length <= SHARE_URL_MAX_CHARS);

  const decoded = await decodePlanFromFragment(encoded.fragment);
  assert.equal(decoded.planId, bundle.planId);
  assert.equal(decoded.shareSafe, true);
  assert.deepEqual(decoded.annotations.map((a) => a.id), ["s1"]);

  // Oversized plan (> 6,144 chars compressed) gracefully falls back to `.ptplan.json`
  const incompressibleAnns: PlanAnnotation[] = [];
  let seed = 0x12345678;
  const nextChar = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(33 + (seed % 90));
  };
  for (let i = 0; i < 6; i++) {
    let body = "";
    for (let j = 0; j < 2000; j++) body += nextChar();
    incompressibleAnns.push(makeAnnotation({ id: `big_${i}`, body }));
  }
  const bigEncoded = await encodePlanToFragment(makePlanBundle({ annotations: incompressibleAnns }));
  assert.equal(bigEncoded.kind, "tooLarge");
  if (bigEncoded.kind !== "tooLarge") throw new Error("expected fallback");
  assert.ok(bigEncoded.fragmentLength > SHARE_URL_MAX_CHARS);
  assert.ok(bigEncoded.fallbackJson.length > 0);

  // Streaming 2 MB zip-bomb guard: 2.5 MiB of repeated 'A' compresses to < 3 KB!
  const bombBytes = new Uint8Array(SHARE_URL_MAX_DECOMPRESSED_BYTES + 512 * 1024);
  bombBytes.fill(0x41);
  const cs = new CompressionStream("deflate-raw");
  const writer = cs.writable.getWriter();
  await writer.write(bombBytes);
  await writer.close();
  const compressedChunks: Uint8Array[] = [];
  const reader = cs.readable.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) compressedChunks.push(value);
  }
  const compressedBuf = Buffer.concat(compressedChunks);
  assert.ok(compressedBuf.length < SHARE_URL_MAX_CHARS, "zip-bomb should compress small");
  const bombFragment =
    SHARE_URL_PREFIX +
    compressedBuf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
  await assert.rejects(
    () => decodePlanFromFragment(bombFragment),
    (err: unknown) => err instanceof Error && /decompressed limit/i.test(err.message),
  );

  // Non-empty browser state prompt guard
  const fresh = defaultState();
  assert.equal(hasNonEmptyBrowserState(fresh), false);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, annotations: [makeAnnotation()] }), true);
  assert.equal(hasNonEmptyBrowserState({ ...fresh, offices: ["US", "EP"] }), true);
});

// ---------------------------------------------------------------------------
// 5. Backwards-compatible localStorage state migration & PlanBundle round-trip
// ---------------------------------------------------------------------------

test("migrateSavedState preserves legacy v1 localStorage state without data loss and round-trips PlanBundle", () => {
  const legacyRaw = {
    v: 1,
    mode: "fees",
    base: "pct",
    ro: "WO.US",
    isa: "US",
    offices: ["US", "CA", "EP"],
    entity: "small",
    directFiling: { on: true, value: "2026-04-01" },
    pctFiling: { on: true, value: "2026-04-01" },
    priority: { on: true, value: "2025-04-01" },
    grant: { on: true, value: "2029-04-01" },
    claims: 25,
    epMode: "up_plus_validation",
    epStates: ["GB", "ES"],
    target: "USD",
    attorney: true,
  };
  const migrated = migrateSavedState(legacyRaw);
  assert.deepEqual(migrated.offices, ["US", "CA", "EP"]);
  assert.equal(migrated.entity, "small");
  assert.equal(migrated.base, "pct");
  assert.equal(migrated.claims, 25);
  assert.equal(migrated.epMode, "up_plus_validation");
  assert.deepEqual(migrated.epStates, ["GB", "ES"]);
  assert.equal(migrated.attorney, true);
  assert.ok(migrated.planId && migrated.planId.startsWith("plan_"));
  assert.deepEqual(migrated.annotations, []);
  assert.deepEqual(migrated.deletedIds, []);
  assert.equal(migrated.dateSpecs?.filing?.fixedDay, "2026-04-01");
  assert.equal(migrated.dateSpecs?.priority?.fixedDay, "2025-04-01");
  assert.equal(migrated.dateSpecs?.grant?.fixedDay, "2029-04-01");

  // Round-trip through PlanBundle
  migrated.annotations = [makeAnnotation({ id: "ann_rt", body: "Round trip note" })];
  const bundle = stateToPlanBundle(migrated, "2026-06-01", ["US", "CA", "EP"], false);
  const encoded = encodePlanBundle(bundle, false);
  const decoded = decodePlanBundle(encoded);
  const restored = applyPlanBundleToState(decoded, defaultState());
  assert.equal(restored.planId, migrated.planId);
  assert.deepEqual(restored.offices, ["US", "CA", "EP"]);
  assert.equal(restored.entity, "small");
  assert.equal(restored.base, "pct");
  assert.equal(restored.epMode, "up_plus_validation");
  assert.deepEqual(restored.epStates, ["GB", "ES"]);
  assert.equal(restored.pctFiling.value, "2026-04-01");
  assert.equal(restored.priority.value, "2025-04-01");
  assert.equal(restored.annotations?.length, 1);
  assert.equal(restored.annotations?.[0].body, "Round trip note");
});

// ---------------------------------------------------------------------------
// 6. CLI `pt notes` & `pt plan` default redaction & mutations
// ---------------------------------------------------------------------------

test("CLI notes add/reply/status/delete/export enforce default text redaction", () => {
  const vfs = new Map<string, string>();
  let idSeq = 1;
  const io = {
    readFileText: (p: string) => {
      const v = vfs.get(p);
      if (v === undefined) throw new Error(`missing ${p}`);
      return v;
    },
    writeFileText: (p: string, c: string) => {
      vfs.set(p, c);
    },
    fileExists: (p: string) => vfs.has(p),
    nowISO: () => "2026-06-01T12:00:00Z",
    randomID: (prefix: string) => `${prefix}_0000000${idSeq++}`,
  };

  const added = runNotesCLI(
    ["add", "work.ptnotes.json", "--anchor", "fee:US", "--body", "Sensitive budget", "--json"],
    io,
  );
  const addPayload = added.envelope.payload as { annotation: PlanAnnotation };
  assert.equal(addPayload.annotation.body, ANNOTATION_REDACTOR_PLACEHOLDER);

  const replied = runNotesCLI(
    ["reply", "work.ptnotes.json", "--id", addPayload.annotation.id, "--body", "Sensitive reply", "--json"],
    io,
  );
  const repPayload = replied.envelope.payload as { reply: { body: string }; replyCount: number };
  assert.equal(repPayload.reply.body, ANNOTATION_REDACTOR_PLACEHOLDER);
  assert.equal(repPayload.replyCount, 1);

  const statusRes = runNotesCLI(
    ["status", "work.ptnotes.json", "--id", addPayload.annotation.id, "--status", "approved", "--json"],
    io,
  );
  const stPayload = statusRes.envelope.payload as { annotation: PlanAnnotation };
  assert.equal(stPayload.annotation.status, "approved");
  assert.equal(stPayload.annotation.revision, 2);
  assert.equal(stPayload.annotation.body, ANNOTATION_REDACTOR_PLACEHOLDER);

  const exported = runNotesCLI(
    ["export", "work.ptnotes.json", "--out", "share.ptnotes.json", "--json"],
    io,
  );
  const expPayload = exported.envelope.payload as { shareSafe: boolean; annotationsExported: number };
  assert.equal(expPayload.shareSafe, true);
  assert.equal(expPayload.annotationsExported, 1);

  const deleted = runNotesCLI(
    ["delete", "work.ptnotes.json", "--id", addPayload.annotation.id, "--json"],
    io,
  );
  const delPayload = deleted.envelope.payload as { remainingCount: number; deleted: { baseRevision: number } };
  assert.equal(delPayload.remainingCount, 0);
  assert.equal(delPayload.deleted.baseRevision, 2);

  // Also test plan export + import default redaction
  runPlanCLI(
    ["export", "--offices", "US", "--as-of", "2026-06-01", "--notes", "share.ptnotes.json", "--out", "p.ptplan.json", "--json"],
    data,
    io,
  );
  const impRedacted = runPlanCLI(["import", "p.ptplan.json", "--json"], data, io);
  const impPlan = impRedacted.envelope.payload as PlanBundleEnvelope;
  assert.equal(impPlan.annotations[0].body, ANNOTATION_REDACTOR_PLACEHOLDER);
  const impShown = runPlanCLI(["import", "p.ptplan.json", "--show-text", "--json"], data, io);
  const impPlanShown = impShown.envelope.payload as PlanBundleEnvelope;
  assert.equal(impPlanShown.annotations[0].body, "Sensitive budget");
  // Also verify UI privacy & memory hygiene helpers (#27):
  // 1) Deleting a private note does NOT record a tombstone in deletedIds (preventing ID/timestamp leak).
  // 2) Deleting a shared note DOES record a tombstone in deletedIds.
  // 3) Pre-read file.size guard rejects >2 MB files before reading into memory.
  const sharedNote = makeAnnotation({ id: "sh_1", visibility: "shared", revision: 3 });
  const privateNote = makeAnnotation({ id: "pr_1", visibility: "private", revision: 2 });
  const delPriv = deleteAnnotationWithTombstone([sharedNote, privateNote], [], "pr_1", "2026-06-05T10:00:00Z");
  assert.equal(delPriv.recordedTombstone, false);
  assert.deepEqual(delPriv.deletedIds, []);
  assert.deepEqual(delPriv.annotations.map((a) => a.id), ["sh_1"]);

  const delShared = deleteAnnotationWithTombstone(delPriv.annotations, delPriv.deletedIds, "sh_1", "2026-06-05T10:01:00Z");
  assert.equal(delShared.recordedTombstone, true);
  assert.deepEqual(delShared.annotations, []);
  assert.deepEqual(delShared.deletedIds, [
    { id: "sh_1", baseRevision: 3, deletedAt: "2026-06-05T10:01:00Z" },
  ]);

  assert.equal(checkImportFileByteLimit(PLAN_BUNDLE_LIMITS.maxFileBytes), undefined);
  const overErr = checkImportFileByteLimit(PLAN_BUNDLE_LIMITS.maxFileBytes + 1);
  assert.ok(overErr && /2 MB/i.test(overErr));
});

// ---------------------------------------------------------------------------
// 7. Role-neutrality audit across annotation, bundle, and review-packet modules
// ---------------------------------------------------------------------------

test("annotation, bundle, and review-packet modules contain strictly role-neutral vocabulary", () => {
  const files = [
    "../src/engine/annotations.ts",
    "../src/engine/annotationMerge.ts",
    "../src/engine/planBundle.ts",
    "../src/engine/reviewPacket.ts",
    "../src/engine/cliPlan.ts",
    "../src/ui/annotations.ts",
    "../src/ui/shareUrl.ts",
  ];
  const forbidden = /\b(client|counsel|partner|attorney-client|foreignAssociate|clientShareable|internalOnly)\b/i;
  for (const rel of files) {
    const content = readFileSync(join(here, rel), "utf8");
    const sanitized = content.replace(/\bclient-side\b/gi, "");
    const hit = sanitized.match(forbidden);
    assert.equal(hit, null, `${rel} contains forbidden legal-role term: ${hit?.[0]}`);
  }
});
