// Unit & invariant tests: pure-TS SHA-256, Spend-Gate breakdown invariance,
// 7 summary topics, 5 role-neutral email blurb templates × 3 lengths, BlurbInvariantChecker,
// RFC 5545 ICS folding/escaping/UIDs, UI summary/blurb/clipboard helpers, and role-neutrality gate.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BLURB_LENGTHS,
  BLURB_TEMPLATES,
  BlurbInvariantChecker,
  ICSCalendarExporter,
  SUMMARY_TOPICS,
  buildEmailBlurb,
  buildSummary,
  computeDeadlines,
  defaultDTStampUTC,
  escapeICSText,
  foldICSLine,
  isValidDTStampUTC,
  loadEngineData,
  parseAlarmDays,
  planFees,
  renderDeadlinesICS,
  sha256Hex,
  spendGateBreakdown,
  utf8ByteLength,
  type SummaryOpenItem,
} from "../src/engine/index.ts";
import {
  buildBlurbOutputForState,
  buildSummaryOutputForState,
  copyRichSummary,
  defaultSummaryDialogState,
  renderSpendGateStrip,
  renderSummaryDialog,
} from "../src/ui/summary.ts";
import type { PlanReport } from "../src/ui/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "../public/data");
const data = await loadEngineData(async (p) => JSON.parse(readFileSync(join(dataDir, p), "utf8")));

const fxRates = {
  "USD/CAD": { source: "manual", base: "USD", quote: "CAD", rate: "1.38", rateDate: "2026-03-01", kind: "manual" },
  "EUR/CAD": { source: "manual", base: "EUR", quote: "CAD", rate: "1.50", rateDate: "2026-03-01", kind: "manual" },
};

test("pure-TS synchronous SHA-256 matches FIPS 180-4 vectors and UTF-8 strings", () => {
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(
    sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  );
  // UTF-8 multi-byte vector ("特許")
  assert.equal(sha256Hex("特許").length, 64);
  assert.match(sha256Hex("特許"), /^[0-9a-f]{64}$/);
});

test("spendGateBreakdown partitions included lines exhaustively without overlap", () => {
  const plan = planFees(
    {
      offices: ["US", "CA", "EP"],
      filingDate: "2026-01-15",
      grantDate: "2029-01-15",
      targetCurrency: "CAD",
      fxRates,
      asOf: "2026-03-01",
    },
    data,
  );
  const gates = spendGateBreakdown(plan);
  assert.equal(gates.buckets.length, 6);
  assert.deepEqual(
    gates.buckets.map((b) => b.gateKey),
    ["now", "year1", "npe30m", "prosecution", "grant", "postGrant"],
  );
  const bucketItems = gates.buckets.reduce((acc, b) => acc + b.itemCount, 0);
  const includedLines = plan.lines.filter((l) => l.included).length;
  assert.equal(bucketItems, includedLines);

  const bucketSum = gates.buckets.reduce((acc, b) => acc + (b.totalConvertedMinor ?? 0), 0);
  assert.equal(gates.grandTotalConvertedMinor, plan.grandTotalConvertedMinor);
  assert.equal(bucketSum, plan.grandTotalConvertedMinor);
});

test("buildSummary covers all 7 topics, Share-Safe private stripping, and SHA-256 redaction", () => {
  const plan = planFees(
    { offices: ["US", "CA", "EP"], filingDate: "2026-01-15", grantDate: "2029-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );
  const deadlines = computeDeadlines(
    { offices: ["US", "CA", "EP"], filingDate: "2026-01-15", grantDate: "2029-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );
  const openItems: SummaryOpenItem[] = [
    { id: "n1", anchor: "fee:EP", status: "question", author: "Alex", body: "Confirm UP vs Classic?", visibility: "shared" },
    { id: "n2", anchor: "general:plan", status: "open", author: "Sam", body: "SECRET PRIVATE STRATEGY", visibility: "private" },
  ];

  for (const topic of SUMMARY_TOPICS) {
    const out = buildSummary({ topic, format: "md", plan, deadlines, openItems });
    assert.equal(out.shareSafeApplied, true);
    assert.equal(out.strippedPrivateCount, 1);
    assert.equal(out.unverifiedNoticeIncluded, true);
    assert.ok(out.unverifiedNotice?.includes("Unverified"));
    assert.equal(out.markdown.includes("SECRET PRIVATE STRATEGY"), false);
    assert.equal(out.html.includes("SECRET PRIVATE STRATEGY"), false);
  }

  const redacted = buildSummary({
    topic: "open-items",
    plan,
    deadlines,
    openItems,
    includePrivate: true,
    redactNoteText: true,
  });
  assert.equal(redacted.strippedPrivateCount, 0);
  assert.match(redacted.markdown, /\[redacted; pass --show-text\] \(sha256: [0-9a-f]{12}\)/);
  assert.equal(redacted.markdown.includes("SECRET PRIVATE STRATEGY"), false);
});

test("EmailBlurbBuilder (5 templates × 3 lengths) and BlurbInvariantChecker", () => {
  const plan = planFees(
    { offices: ["US", "CA", "EP"], filingDate: "2026-01-15", grantDate: "2029-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );
  const deadlines = computeDeadlines(
    { offices: ["US", "CA", "EP"], filingDate: "2026-01-15", grantDate: "2029-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );

  for (const template of BLURB_TEMPLATES) {
    for (const length of BLURB_LENGTHS) {
      const blurb = buildEmailBlurb({
        options: { template, length, shareSafe: true },
        plan,
        deadlines,
      });
      assert.ok(blurb.subject.length > 0);
      assert.ok(blurb.plainText.length > 0);
      assert.ok(blurb.html.length > 0);
      assert.ok(blurb.markdown.length > 0);
      assert.ok(blurb.unverifiedNotice);
      const selfCheck = BlurbInvariantChecker.verify(blurb.plainText, blurb);
      assert.equal(selfCheck.passed, true, `Self-check failed for ${template}/${length}`);
    }
  }

  // Currency normalization: "CAD 1,200" == "1,200.00 CAD"
  const baseline = buildEmailBlurb({
    options: { template: "quick-estimate", length: "short", includeCostTable: false, includeDeadlines: false },
    plan,
    deadlines,
  });
  const mutatedAmount = baseline.plainText.replace(/CAD [0-9,]+\.\d{2}/, "CAD 999,999.00");
  const checkMutated = BlurbInvariantChecker.verify(mutatedAmount, baseline);
  assert.equal(checkMutated.passed, false);
  assert.ok(checkMutated.inventedAmounts.some((a) => a.minorUnits === 99999900));

  const strippedNotice = baseline.plainText.replace(/unverified/gi, "checked");
  const checkNotice = BlurbInvariantChecker.verify(strippedNotice, baseline);
  assert.equal(checkNotice.passed, false);
  assert.equal(checkNotice.missingUnverifiedNotice, true);
});

test("RFC 5545 ICS CRLF endings, UTF-8-safe 75-octet folding, CRLF injection defense, and alarm parsing", () => {
  assert.equal(defaultDTStampUTC("2026-03-01"), "20260301T000000Z");
  assert.equal(isValidDTStampUTC("20260301T000000Z"), true);
  assert.equal(isValidDTStampUTC("20260230T000000Z"), false);
  assert.deepEqual(parseAlarmDays("7,30,7,0"), [30, 7, 0]);
  assert.deepEqual(parseAlarmDays("none"), []);
  assert.equal(parseAlarmDays("400"), undefined);

  // CRLF injection & special char escaping
  const escaped = escapeICSText("Line 1\r\nINJECTED:X\nSemi;Comma,Slash\\Ctrl\u0007");
  assert.equal(escaped.includes("\r"), false);
  assert.equal(escaped.includes("\n"), false);
  assert.equal(escaped, "Line 1\\nINJECTED:X\\nSemi\\;Comma\\,Slash\\\\Ctrl");

  // Multi-byte UTF-8 scalar sitting across octet 74-76 must NEVER be split
  const prefix74 = "DESCRIPTION:" + "a".repeat(62); // 74 ASCII bytes
  const folded = foldICSLine(prefix74 + "特許出願😀");
  const segments = folded.split("\r\n");
  assert.ok(segments.length >= 2);
  for (const seg of segments) {
    assert.ok(utf8ByteLength(seg) <= 75, `Folded line exceeded 75 octets: ${utf8ByteLength(seg)}`);
    assert.equal(seg.includes("\uFFFD"), false);
  }
  assert.equal(folded.replaceAll("\r\n ", ""), prefix74 + "特許出願😀");

  const deadlines = computeDeadlines(
    { offices: ["US"], filingDate: "2026-01-15", asOf: "2026-03-01" },
    data,
  );
  const ics = renderDeadlinesICS(deadlines, "20260301T000000Z", { alarmDaysBefore: [30, 7] });
  assert.ok(ics.endsWith("\r\n"));
  assert.equal(ics.replaceAll("\r\n", "").includes("\n"), false);
  assert.match(ics, /UID:[0-9a-f]{16}@patent-plan\.local/);
  assert.match(ics, /DTSTART;VALUE=DATE:\d{8}/);
  assert.match(ics, /DTEND;VALUE=DATE:\d{8}/);
  assert.match(ics, /TRIGGER:-P30D/);
  assert.match(ics, /TRIGGER:-P7D/);
  assert.equal(ICSCalendarExporter.renderDeadlines(deadlines, "20260301T000000Z"), ics);
});

test("UI summary strip, modal dialog, and dual-format clipboard fallback", async () => {
  const plan = planFees(
    { offices: ["US", "CA"], filingDate: "2026-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );
  const deadlines = computeDeadlines(
    { offices: ["US", "CA"], filingDate: "2026-01-15", targetCurrency: "CAD", fxRates, asOf: "2026-03-01" },
    data,
  );
  const stripHtml = renderSpendGateStrip(plan as unknown as PlanReport);
  assert.match(stripHtml, /Cost by stage/);
  assert.match(stripHtml, /data-gate="now"/);

  const dlg = defaultSummaryDialogState();
  const sumHtml = renderSummaryDialog(dlg, { plan, deadlines }, "2026-03-01");
  assert.match(sumHtml, /Copy Formatted \(HTML \+ Text\)/);
  assert.match(sumHtml, /Download Calendar \(\.ics\)/);
  assert.match(sumHtml, /Leave out private notes/);

  dlg.tab = "blurb";
  const blurbHtml = renderSummaryDialog(dlg, { plan, deadlines }, "2026-03-01");
  assert.match(blurbHtml, /Budget Overview/);
  assert.match(blurbHtml, /Subject:/);
  assert.ok(buildSummaryOutputForState(dlg, { plan, deadlines }).markdown.length > 0);
  assert.ok(buildBlurbOutputForState(dlg, { plan, deadlines }).plainText.length > 0);

  // Verify graceful fallback when navigator.clipboard is unavailable in Node test environment
  const clipRes = await copyRichSummary("<p>Hello</p>", "Hello");
  assert.equal(clipRes, "error");
});

test("role-neutral vocabulary gate across summary, blurb, and ICS modules", () => {
  const files = [
    join(here, "../src/engine/sha256.ts"),
    join(here, "../src/engine/summaries.ts"),
    join(here, "../src/engine/blurbs.ts"),
    join(here, "../src/engine/ics.ts"),
    join(here, "../src/ui/summary.ts"),
  ];
  const forbidden = /\b(clientShareable|internalOnly|foreignAssociate|attorney-client|partner|counsel)\b|\bclient(?!-side)\b/i;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const match = src.match(forbidden);
    assert.equal(match, null, `Forbidden role-biased term ${match?.[0]} found in ${f}`);
  }
});
