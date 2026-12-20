// Pure deterministic 3-way annotation merger (Phase C3).
// Port of PTService Impl/AnnotationMergerImpl.swift.
// Guarantees: strict `.private` immunity, semantic (anchor, status, body) diffing,
// `deletedIds` tombstone handling with `deleteVsEdit` protection, reply union-merge sorted by
// `(createdAt, id)`, and deterministic `.keepBoth` IDs via pure-TS SHA-256.

import type {
  AnnotationDeletionRef,
  AnnotationMergeConflict,
  AnnotationMergePreview,
  AnnotationMergeResolution,
  PlanAnnotation,
  PlanAnnotationReply,
} from "./annotations.ts";
import { sha256Hex } from "./sha256.ts";

/** Computes deterministic `.keepBoth` ID: `${incoming.id}__merged_${sha256Prefix8}`. */
export function deterministicKeepBothID(incoming: PlanAnnotation): string {
  const material = `${incoming.anchor}\0${incoming.status}\0${incoming.body}`;
  const prefix8 = sha256Hex(material).slice(0, 8);
  return `${incoming.id}__merged_${prefix8}`;
}

function changedSemanticFields(local: PlanAnnotation, incoming: PlanAnnotation): string[] {
  const fields: string[] = [];
  if (local.anchor !== incoming.anchor) fields.push("anchor");
  if (local.status !== incoming.status) fields.push("status");
  if (local.body !== incoming.body) fields.push("body");
  return fields;
}

function mergeReplies(
  local: PlanAnnotationReply[],
  incoming: PlanAnnotationReply[],
): { merged: PlanAnnotationReply[]; appendedCount: number } {
  const seen = new Set<string>();
  const order: PlanAnnotationReply[] = [];
  for (const r of local) {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      order.push({ ...r });
    }
  }
  let appendedCount = 0;
  for (const r of incoming) {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      order.push({ ...r });
      appendedCount += 1;
    }
  }
  order.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return { merged: order, appendedCount };
}

function maxISO(a: string, b: string): string {
  return b > a ? b : a;
}

export function previewAnnotationMerge(
  local: PlanAnnotation[],
  incoming: PlanAnnotation[],
  incomingDeletions: AnnotationDeletionRef[] = [],
  localDeletions: AnnotationDeletionRef[] = [],
): AnnotationMergePreview {
  const localByID = new Map<string, PlanAnnotation>();
  for (const item of local) {
    if (!localByID.has(item.id)) localByID.set(item.id, item);
  }
  const localDeletedByID = new Map<string, AnnotationDeletionRef>();
  for (const del of localDeletions) {
    const prev = localDeletedByID.get(del.id);
    if (!prev || del.baseRevision >= prev.baseRevision) localDeletedByID.set(del.id, del);
  }
  const preservedPrivateCount = local.filter((a) => a.visibility === "private").length;

  const added: PlanAnnotation[] = [];
  const updated: PlanAnnotation[] = [];
  const deletedIds: string[] = [];
  let repliesAppended = 0;
  const conflicts: AnnotationMergeConflict[] = [];
  const warnings: string[] = [];

  const seenIncomingIDs = new Set<string>();
  const deletionIDs = new Set(incomingDeletions.map((d) => d.id));

  for (const inc of incoming) {
    if (seenIncomingIDs.has(inc.id)) continue;
    seenIncomingIDs.add(inc.id);
    if (deletionIDs.has(inc.id)) continue;

    const loc = localByID.get(inc.id);
    if (!loc) {
      const locDel = localDeletedByID.get(inc.id);
      if (locDel) {
        if (inc.revision <= locDel.baseRevision) {
          // Locally deleted at the same or newer revision: keep deleted instead of resurrecting.
          continue;
        }
        conflicts.push({
          id: inc.id,
          anchor: inc.anchor,
          kind: "deleteVsEdit",
          local: {
            ...inc,
            revision: locDel.baseRevision,
            body: "(Deleted locally)",
            replies: [],
          },
          incoming: { ...inc, replies: inc.replies.map((r) => ({ ...r })) },
          fields: ["deleted"],
        });
        continue;
      }
      added.push({ ...inc, replies: inc.replies.map((r) => ({ ...r })) });
      continue;
    }

    // Strict `.private` immunity: incoming notes NEVER mutate or flip local `.private` notes.
    if (loc.visibility === "private") {
      warnings.push(`Ignored incoming change targeting private annotation '${loc.id}'.`);
      continue;
    }

    const fields = changedSemanticFields(loc, inc);
    const { merged, appendedCount } = mergeReplies(loc.replies, inc.replies);
    const mergedVisibility: PlanAnnotation["visibility"] =
      inc.visibility === "private" ? "private" : "shared";

    if (fields.length === 0) {
      if (appendedCount > 0 || mergedVisibility !== loc.visibility) {
        repliesAppended += appendedCount;
        updated.push({
          ...loc,
          visibility: mergedVisibility,
          replies: merged,
          updatedAt: maxISO(loc.updatedAt, inc.updatedAt),
        });
      }
      continue;
    }

    if (inc.baseRevision === loc.revision) {
      repliesAppended += appendedCount;
      const next: PlanAnnotation = {
        ...loc,
        anchor: inc.anchor,
        status: inc.status,
        body: inc.body,
        visibility: mergedVisibility,
        baseRevision: loc.revision,
        revision: Math.max(inc.revision, loc.revision + 1),
        updatedAt: maxISO(loc.updatedAt, inc.updatedAt),
        replies: merged,
      };
      if (inc.author && inc.author.length > 0) next.author = inc.author;
      updated.push(next);
    } else {
      conflicts.push({
        id: loc.id,
        anchor: loc.anchor,
        kind: "editConflict",
        local: { ...loc, replies: loc.replies.map((r) => ({ ...r })) },
        incoming: { ...inc, replies: inc.replies.map((r) => ({ ...r })) },
        fields,
      });
    }
  }

  const seenDeletionIDs = new Set<string>();
  for (const del of incomingDeletions) {
    if (seenDeletionIDs.has(del.id)) continue;
    seenDeletionIDs.add(del.id);
    const loc = localByID.get(del.id);
    if (!loc) continue;

    if (loc.visibility === "private") {
      warnings.push(`Ignored incoming deletion targeting private annotation '${loc.id}'.`);
      continue;
    }

    if (loc.revision === del.baseRevision) {
      deletedIds.push(loc.id);
    } else {
      conflicts.push({
        id: loc.id,
        anchor: loc.anchor,
        kind: "deleteVsEdit",
        local: { ...loc, replies: loc.replies.map((r) => ({ ...r })) },
        fields: ["deleted"],
      });
    }
  }

  return {
    added,
    updated,
    deletedIds,
    repliesAppended,
    preservedPrivateCount,
    conflicts,
    warnings,
  };
}

export interface ApplyAnnotationMergeOptions {
  resolutions?: Record<string, AnnotationMergeResolution>;
  defaultEditResolution?: AnnotationMergeResolution;
  defaultDeleteResolution?: AnnotationMergeResolution;
  localDeletions?: AnnotationDeletionRef[];
}

export function applyAnnotationMerge(
  local: PlanAnnotation[],
  incoming: PlanAnnotation[],
  incomingDeletions: AnnotationDeletionRef[] = [],
  opts: ApplyAnnotationMergeOptions = {},
): PlanAnnotation[] {
  const resolutions = opts.resolutions ?? {};
  const defaultEditResolution = opts.defaultEditResolution ?? "keepBoth";
  const defaultDeleteResolution = opts.defaultDeleteResolution ?? "keepLocal";
  const localDeletedByID = new Map<string, AnnotationDeletionRef>();
  for (const del of opts.localDeletions ?? []) {
    const prev = localDeletedByID.get(del.id);
    if (!prev || del.baseRevision >= prev.baseRevision) localDeletedByID.set(del.id, del);
  }

  const result: PlanAnnotation[] = local.map((a) => ({
    ...a,
    replies: a.replies.map((r) => ({ ...r })),
  }));
  const indexByID = new Map<string, number>();
  for (let i = 0; i < result.length; i++) {
    if (!indexByID.has(result[i].id)) indexByID.set(result[i].id, i);
  }
  const existingIDs = new Set<string>(indexByID.keys());

  const deletionIDs = new Set(incomingDeletions.map((d) => d.id));
  const seenIncomingIDs = new Set<string>();
  const appendedCopies: PlanAnnotation[] = [];

  for (const inc of incoming) {
    if (seenIncomingIDs.has(inc.id)) continue;
    seenIncomingIDs.add(inc.id);
    if (deletionIDs.has(inc.id)) continue;

    const idx = indexByID.get(inc.id);
    if (idx === undefined) {
      const locDel = localDeletedByID.get(inc.id);
      if (locDel) {
        if (inc.revision <= locDel.baseRevision) continue;
        const choice = resolutions[inc.id] ?? defaultDeleteResolution;
        if (choice !== "takeIncoming") continue;
      }
      if (!existingIDs.has(inc.id)) {
        existingIDs.add(inc.id);
        appendedCopies.push({ ...inc, replies: inc.replies.map((r) => ({ ...r })) });
      }
      continue;
    }

    const loc = result[idx];
    // Strict `.private` immunity (cannot be overridden even by explicit resolution map).
    if (loc.visibility === "private") continue;
    // N2: If EITHER local or incoming side is `.private`, the merged note MUST stay `.private`.
    // (`loc.visibility === "private"` already returned above; preserve incoming `.private` too.)
    const mergedVisibility: PlanAnnotation["visibility"] =
      inc.visibility === "private" ? "private" : "shared";

    const fields = changedSemanticFields(loc, inc);
    const { merged, appendedCount } = mergeReplies(loc.replies, inc.replies);

    if (fields.length === 0) {
      if (appendedCount > 0 || mergedVisibility !== loc.visibility) {
        result[idx] = {
          ...loc,
          visibility: mergedVisibility,
          replies: merged,
          updatedAt: maxISO(loc.updatedAt, inc.updatedAt),
        };
      }
      continue;
    }

    if (inc.baseRevision === loc.revision) {
      const next: PlanAnnotation = {
        ...loc,
        anchor: inc.anchor,
        status: inc.status,
        body: inc.body,
        visibility: mergedVisibility,
        baseRevision: loc.revision,
        revision: Math.max(inc.revision, loc.revision + 1),
        updatedAt: maxISO(loc.updatedAt, inc.updatedAt),
        replies: merged,
      };
      if (inc.author && inc.author.length > 0) next.author = inc.author;
      result[idx] = next;
      continue;
    }

    const choice = resolutions[loc.id] ?? defaultEditResolution;
    if (choice === "keepLocal") {
      if (mergedVisibility !== loc.visibility) {
        result[idx] = { ...loc, visibility: mergedVisibility };
      }
    } else if (choice === "takeIncoming") {
      const next: PlanAnnotation = {
        ...loc,
        anchor: inc.anchor,
        status: inc.status,
        body: inc.body,
        visibility: mergedVisibility,
        baseRevision: loc.revision,
        revision: Math.max(loc.revision, inc.revision) + 1,
        updatedAt: maxISO(loc.updatedAt, inc.updatedAt),
        replies: merged,
      };
      if (inc.author && inc.author.length > 0) next.author = inc.author;
      result[idx] = next;
    } else {
      const copyID = deterministicKeepBothID(inc);
      if (!existingIDs.has(copyID)) {
        existingIDs.add(copyID);
        appendedCopies.push({
          ...inc,
          id: copyID,
          visibility: mergedVisibility,
          baseRevision: loc.revision,
          revision: Math.max(inc.revision, loc.revision + 1),
          replies: inc.replies.map((r) => ({ ...r })),
        });
      }
    }
  }

  const idsToRemove = new Set<string>();
  const seenDeletionIDs = new Set<string>();
  for (const del of incomingDeletions) {
    if (seenDeletionIDs.has(del.id)) continue;
    seenDeletionIDs.add(del.id);
    const idx = indexByID.get(del.id);
    if (idx === undefined) continue;
    const loc = result[idx];
    if (loc.visibility === "private") continue;

    if (loc.revision === del.baseRevision) {
      idsToRemove.add(loc.id);
    } else {
      const choice = resolutions[loc.id] ?? defaultDeleteResolution;
      if (choice === "takeIncoming") idsToRemove.add(loc.id);
    }
  }

  const filtered = idsToRemove.size > 0 ? result.filter((a) => !idsToRemove.has(a.id)) : result;
  return [...filtered, ...appendedCopies];
}

export const AnnotationMerger = {
  deterministicKeepBothID,
  preview: previewAnnotationMerge,
  apply: applyAnnotationMerge,
} as const;
