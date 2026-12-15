// Benchwork-only browser URL-fragment sharing (`#plan=v1.<base64url(deflate-raw(json))>`).
// Strictly browser-local `location.hash` — NEVER sent to any server.
// Enforces: Share-Safe `.private` stripping before encoding, ~6 KB (`6,144` char) auto-fallback
// to `.ptplan.json` download, 2 MB streaming decompressed zip-bomb guard, and `decodePlanBundle` validation.

import {
  PLAN_BUNDLE_LIMITS,
  decodePlanBundle,
  encodePlanBundle,
  type PlanBundleEnvelope,
} from "../engine/index.ts";
import { defaultState, type State } from "./state.ts";
import { countEdits } from "./rules.ts";

export const SHARE_URL_PREFIX = "#plan=v1.";
export const SHARE_URL_MAX_CHARS = 6_144;
export const SHARE_URL_MAX_DECOMPRESSED_BYTES = PLAN_BUNDLE_LIMITS.maxFileBytes; // 2,097,152 bytes

export type EncodeShareUrlResult =
  | { kind: "ok"; fragment: string; byteLength: number }
  | { kind: "tooLarge"; fragmentLength: number; fallbackJson: string; reason: string }
  | { kind: "unsupported"; fallbackJson: string; reason: string };

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(b64url)) {
    throw new Error("invalid base64url characters in #plan= fragment");
  }
  const padded = b64url.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function compressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate-raw");
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(input as BufferSource).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    await writePromise;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Streaming `deflate-raw` decompressor with strict byte-cap zip-bomb guard:
 * aborts the stream immediately if cumulative output exceeds `maxBytes` (default 2 MiB).
 */
export async function decompressDeflateRawBounded(
  compressed: Uint8Array,
  maxBytes: number = SHARE_URL_MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream is not supported in this browser");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = writer
    .write(compressed as BufferSource)
    .then(() => writer.close())
    .catch(() => {
      // Ignore write-side abort error when reader cancels on zip-bomb overflow.
    });

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel("decompressed payload exceeds 2 MB limit").catch(() => undefined);
        throw new Error(`#plan= payload exceeds ${maxBytes} bytes decompressed limit`);
      }
      chunks.push(value);
    }
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Encodes a `PlanBundleEnvelope` as a Share-Safe `#plan=v1.<payload>` URL fragment.
 * Always strips `private` annotations before encoding. If the resulting fragment exceeds
 * 6,144 characters (~6 KB) or `CompressionStream` is unavailable, returns a fallback
 * payload for `.ptplan.json` download.
 */
export async function encodePlanToFragment(
  bundle: PlanBundleEnvelope,
  maxChars: number = SHARE_URL_MAX_CHARS,
): Promise<EncodeShareUrlResult> {
  // Always Share-Safe (`includePrivate = false`).
  const shareSafeJson = encodePlanBundle(bundle, false);
  if (typeof CompressionStream === "undefined") {
    return {
      kind: "unsupported",
      fallbackJson: shareSafeJson,
      reason: "Browser CompressionStream API is unavailable; downloading .ptplan.json instead.",
    };
  }
  const rawBytes = new TextEncoder().encode(shareSafeJson);
  const compressed = await compressDeflateRaw(rawBytes);
  const fragment = SHARE_URL_PREFIX + bytesToBase64Url(compressed);
  if (fragment.length > maxChars) {
    return {
      kind: "tooLarge",
      fragmentLength: fragment.length,
      fallbackJson: shareSafeJson,
      reason: `Share link exceeds ${maxChars} characters (${fragment.length}); downloading .ptplan.json instead.`,
    };
  }
  return { kind: "ok", fragment, byteLength: compressed.length };
}

/**
 * Decodes and validates a `#plan=v1.<payload>` URL fragment with a strict 2 MB streaming
 * decompressed zip-bomb guard and full `decodePlanBundle` schema/cap validation.
 */
export async function decodePlanFromFragment(
  hash: string,
  maxDecompressedBytes: number = SHARE_URL_MAX_DECOMPRESSED_BYTES,
): Promise<PlanBundleEnvelope> {
  const trimmed = hash.trim();
  if (!trimmed.startsWith(SHARE_URL_PREFIX)) {
    throw new Error("URL fragment does not start with #plan=v1.");
  }
  const payload = trimmed.slice(SHARE_URL_PREFIX.length);
  if (payload.length === 0) {
    throw new Error("Empty #plan=v1. fragment payload");
  }
  const compressed = base64UrlToBytes(payload);
  const decompressed = await decompressDeflateRawBounded(compressed, maxDecompressedBytes);
  const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(decompressed);
  return decodePlanBundle(jsonText);
}

/** Returns true when current browser state has ANY customized settings, dates, rules, FX rates, markers, or annotations beyond defaults. */
export function hasNonEmptyBrowserState(s: State): boolean {
  const d = defaultState();
  if ((s.annotations?.length ?? 0) > 0) return true;
  if (s.notes.length > 0) return true;
  if (countEdits(s.rules) > 0) return true;
  if (Object.keys(s.manualRates).length > 0) return true;
  if (Object.keys(s.attorneyOverrides).length > 0) return true;
  if (Object.keys(s.translationOverrides).length > 0) return true;
  if (Object.keys(s.entityOverrides).length > 0) return true;
  if (Object.keys(s.officeRoutes).length > 0) return true;
  if (Object.keys(s.officeFiling).length > 0) return true;
  if (Object.keys(s.officePriority).length > 0) return true;
  if (s.excluded.length > 0) return true;
  if ((s.paidLines?.length ?? 0) > 0) return true;
  if (s.muted.length > 0) return true;
  if ((s.savedComparisons?.length ?? 0) > 0) return true;
  if (s.offices.join(",") !== d.offices.join(",")) return true;
  if (s.epStates.join(",") !== d.epStates.join(",")) return true;
  if (s.stages.join(",") !== d.stages.join(",")) return true;
  if (s.years.join(",") !== d.years.join(",")) return true;
  if (s.base !== d.base || s.ro !== d.ro || s.isa !== d.isa || s.entity !== d.entity || s.epMode !== d.epMode) return true;
  if (s.target !== d.target || s.attorney !== d.attorney || s.translation !== d.translation) return true;
  if (s.claims !== d.claims || s.independent !== d.independent) return true;
  if (s.pages.trim() !== d.pages.trim() || s.sheets.trim() !== d.sheets.trim()) return true;
  if (s.words.trim() !== d.words.trim() || s.claimsWords.trim() !== d.claimsWords.trim()) return true;
  if (s.adjustHolidays !== d.adjustHolidays || s.searchRequested !== d.searchRequested || s.syncPriority !== d.syncPriority) return true;
  if (s.directFiling.on !== d.directFiling.on || s.directFiling.value !== d.directFiling.value) return true;
  if (s.pctFiling.on !== d.pctFiling.on || s.pctFiling.value !== d.pctFiling.value) return true;
  if (s.priority.on !== d.priority.on || (s.priority.on && s.priority.value !== d.priority.value)) return true;
  if (s.grant.on !== d.grant.on || s.grant.value !== d.grant.value) return true;
  if (s.disclosure.on !== d.disclosure.on || (s.disclosure.on && (s.disclosure.value !== d.disclosure.value || s.disclosure.kind !== d.disclosure.kind))) return true;
  if (s.publication.on !== d.publication.on || (s.publication.on && s.publication.value !== d.publication.value)) return true;
  return false;
}
