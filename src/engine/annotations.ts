// Role-neutral plan annotations, validated semantic anchor grammar, deletion tombstones,
// merge DTOs, and RFC 0001 §17 redaction helpers (Phase C3).
// Port of PTService Interface/PlanAnnotations.swift.
// Role-neutral vocabulary ONLY (zero legal-role terms).

import { PROJECT_DATE_KEYS, type ProjectDateKey } from "./dateSpec.ts";
import { sha256Hex, utf8ByteLength } from "./sha256.ts";
import type { SummaryOpenItem } from "./summaries.ts";

export type AnnotationAnchorKind =
  | "fee"
  | "deadline"
  | "date"
  | "marker"
  | "scenario"
  | "issue"
  | "general";

export const ANNOTATION_ANCHOR_KINDS: readonly AnnotationAnchorKind[] = [
  "fee",
  "deadline",
  "date",
  "marker",
  "scenario",
  "issue",
  "general",
];

export interface ParsedAnnotationAnchor {
  kind: AnnotationAnchorKind;
  rawValue: string;
  target: string;
}

const OFFICE_TOKEN_RE = /^[A-Z0-9._-]{1,16}$/;

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function parseAnnotationAnchor(raw: string): ParsedAnnotationAnchor | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || utf8ByteLength(trimmed) > 256 || hasControlChars(trimmed)) {
    return undefined;
  }
  const colon = trimmed.indexOf(":");
  if (colon <= 0 || colon === trimmed.length - 1) return undefined;
  const prefix = trimmed.slice(0, colon);
  const rest = trimmed.slice(colon + 1);
  if (!(ANNOTATION_ANCHOR_KINDS as readonly string[]).includes(prefix)) return undefined;
  const kind = prefix as AnnotationAnchorKind;

  switch (kind) {
    case "fee": {
      const idx = rest.indexOf(":");
      if (idx === -1) {
        if (!OFFICE_TOKEN_RE.test(rest)) return undefined;
      } else {
        const office = rest.slice(0, idx);
        const lineId = rest.slice(idx + 1);
        if (!OFFICE_TOKEN_RE.test(office) || lineId.length === 0 || /\s/.test(lineId)) {
          return undefined;
        }
      }
      return { kind, rawValue: trimmed, target: rest };
    }
    case "deadline": {
      const idx = rest.indexOf(":");
      if (idx <= 0) return undefined;
      const office = rest.slice(0, idx);
      const msId = rest.slice(idx + 1);
      if (!OFFICE_TOKEN_RE.test(office) || msId.length === 0 || /\s/.test(msId)) {
        return undefined;
      }
      return { kind, rawValue: trimmed, target: rest };
    }
    case "date":
      if (!(PROJECT_DATE_KEYS as readonly string[]).includes(rest)) return undefined;
      return { kind, rawValue: trimmed, target: rest };
    case "marker":
    case "scenario":
    case "general":
      if (rest.length === 0 || /\s/.test(rest)) return undefined;
      return { kind, rawValue: trimmed, target: rest };
    case "issue": {
      const idx = rest.indexOf(":");
      if (idx <= 0) return undefined;
      const cliffKind = rest.slice(0, idx);
      const office = rest.slice(idx + 1);
      if (cliffKind.length === 0 || /\s/.test(cliffKind) || !OFFICE_TOKEN_RE.test(office)) {
        return undefined;
      }
      return { kind, rawValue: trimmed, target: rest };
    }
  }
}

export function isValidAnnotationAnchor(raw: string): boolean {
  return parseAnnotationAnchor(raw) !== undefined;
}

export const AnnotationAnchor = {
  parse: parseAnnotationAnchor,
  isValid: isValidAnnotationAnchor,
  fee(office: string, lineId?: string): ParsedAnnotationAnchor | undefined {
    const code = office.trim().toUpperCase();
    return parseAnnotationAnchor(lineId !== undefined ? `fee:${code}:${lineId}` : `fee:${code}`);
  },
  deadline(office: string, milestoneId: string): ParsedAnnotationAnchor | undefined {
    return parseAnnotationAnchor(`deadline:${office.trim().toUpperCase()}:${milestoneId}`);
  },
  date(key: ProjectDateKey): ParsedAnnotationAnchor {
    return { kind: "date", rawValue: `date:${key}`, target: key };
  },
  marker(id: string): ParsedAnnotationAnchor | undefined {
    return parseAnnotationAnchor(`marker:${id}`);
  },
  scenario(id: string): ParsedAnnotationAnchor | undefined {
    return parseAnnotationAnchor(`scenario:${id}`);
  },
  issue(cliffKind: string, office: string): ParsedAnnotationAnchor | undefined {
    return parseAnnotationAnchor(`issue:${cliffKind}:${office.trim().toUpperCase()}`);
  },
  general(topic = "plan"): ParsedAnnotationAnchor | undefined {
    return parseAnnotationAnchor(`general:${topic}`);
  },
} as const;

export type AnnotationVisibility = "shared" | "private";
export const ANNOTATION_VISIBILITIES: readonly AnnotationVisibility[] = ["shared", "private"];

export type AnnotationStatus = "open" | "question" | "decision" | "approved" | "resolved";
export const ANNOTATION_STATUSES: readonly AnnotationStatus[] = [
  "open",
  "question",
  "decision",
  "approved",
  "resolved",
];

export const ANNOTATION_STATUS_LABELS: Record<AnnotationStatus, string> = {
  open: "Open",
  question: "Question",
  decision: "Decision",
  approved: "Approved",
  resolved: "Resolved",
};

export interface PlanAnnotationReply {
  id: string;
  author?: string;
  body: string;
  createdAt: string;
}

export interface PlanAnnotation {
  id: string;
  anchor: string;
  author?: string;
  visibility: AnnotationVisibility;
  status: AnnotationStatus;
  body: string;
  createdAt: string;
  updatedAt: string;
  baseRevision: number;
  revision: number;
  parentID?: string;
  replies: PlanAnnotationReply[];
}

export interface AnnotationDeletionRef {
  id: string;
  baseRevision: number;
  deletedAt?: string;
}

export interface AnnotationMergeConflict {
  id: string;
  anchor: string;
  kind: "editConflict" | "deleteVsEdit";
  local: PlanAnnotation;
  incoming?: PlanAnnotation;
  fields: string[];
}

export interface AnnotationMergePreview {
  added: PlanAnnotation[];
  updated: PlanAnnotation[];
  deletedIds: string[];
  repliesAppended: number;
  preservedPrivateCount: number;
  conflicts: AnnotationMergeConflict[];
  warnings: string[];
}

export type AnnotationMergeResolution = "keepLocal" | "takeIncoming" | "keepBoth";

export function parseAnnotationMergeResolution(raw: string): AnnotationMergeResolution | undefined {
  const norm = raw.trim().toLowerCase().replaceAll("-", "").replaceAll("_", "");
  switch (norm) {
    case "local":
    case "keeplocal":
      return "keepLocal";
    case "incoming":
    case "takeincoming":
    case "keepincoming":
      return "takeIncoming";
    case "both":
    case "keepboth":
      return "keepBoth";
    default:
      return undefined;
  }
}

export const ANNOTATION_REDACTOR_PLACEHOLDER = "[redacted; pass --show-text]";

export function redactAnnotation(ann: PlanAnnotation): PlanAnnotation {
  return {
    ...ann,
    body: ann.body.length > 0 ? ANNOTATION_REDACTOR_PLACEHOLDER : ann.body,
    replies: ann.replies.map((r) => ({
      ...r,
      body: r.body.length > 0 ? ANNOTATION_REDACTOR_PLACEHOLDER : r.body,
    })),
  };
}

export function redactAnnotations(annotations: PlanAnnotation[]): PlanAnnotation[] {
  return annotations.map(redactAnnotation);
}

export function redactMergePreview(preview: AnnotationMergePreview): AnnotationMergePreview {
  return {
    ...preview,
    added: preview.added.map(redactAnnotation),
    updated: preview.updated.map(redactAnnotation),
    conflicts: preview.conflicts.map((c) => {
      const next: AnnotationMergeConflict = {
        id: c.id,
        anchor: c.anchor,
        kind: c.kind,
        local: redactAnnotation(c.local),
        fields: [...c.fields],
      };
      if (c.incoming !== undefined) next.incoming = redactAnnotation(c.incoming);
      return next;
    }),
  };
}

export const AnnotationRedactor = {
  placeholder: ANNOTATION_REDACTOR_PLACEHOLDER,
  sha256Hex,
  redact: redactAnnotation,
  redactAll: redactAnnotations,
  redactPreview: redactMergePreview,
} as const;

export function annotationAsSummaryOpenItem(ann: PlanAnnotation): SummaryOpenItem {
  const out: SummaryOpenItem = {
    id: ann.id,
    anchor: ann.anchor,
    status: ann.status,
    body: ann.body,
    visibility: ann.visibility,
  };
  if (ann.author !== undefined) out.author = ann.author;
  return out;
}
