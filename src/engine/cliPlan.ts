// Pure TypeScript CLI runners for `pt plan` and `pt notes` subcommands (Phase C3).
// Port of PTCLI PlanCommand.swift, PlanCommandHelpers.swift, NotesCommand.swift, and NotesIOCommands.swift.
// Pure (zero Node/DOM imports): file I/O, clock, and ID generation are injected via `PlanCLIIO`.
// Enforces RFC 0001 §17 stdout/JSON redaction by default unless `--show-text` is explicitly passed.

import {
  ANNOTATION_REDACTOR_PLACEHOLDER,
  ANNOTATION_STATUSES,
  ANNOTATION_VISIBILITIES,
  parseAnnotationAnchor,
  parseAnnotationMergeResolution,
  redactAnnotation,
  redactAnnotations,
  redactMergePreview,
  type AnnotationDeletionRef,
  type AnnotationMergePreview,
  type AnnotationMergeResolution,
  type AnnotationStatus,
  type AnnotationVisibility,
  type PlanAnnotation,
  type PlanAnnotationReply,
} from "./annotations.ts";
import { applyAnnotationMerge, previewAnnotationMerge } from "./annotationMerge.ts";
import {
  CLIUsageError,
  parseCLIArgs,
  type VersionedEnvelope,
} from "./cli.ts";
import { parseDateExpression, type DateSpec, type ProjectDateKey } from "./dateSpec.ts";
import { InvalidParamsError } from "./errors.ts";
import {
  decodeNotesFile,
  decodePlanBundle,
  defaultUnverifiedNotice,
  detectPlanFileKind,
  encodeNotesFile,
  encodePlanBundle,
  evaluatePlanBundleReports,
  redactPlanBundle,
  type CustomTimelineNote,
  type NotesFileEnvelope,
  type PlanBundleEnvelope,
  type PlanInputsSnapshot,
} from "./planBundle.ts";
import { buildReviewPacketHTML } from "./reviewPacket.ts";
import { sha256Hex, utf8ByteLength } from "./sha256.ts";
import { todayLocal } from "./dates.ts";
import type { EngineData } from "./types.ts";

const ALL_STAGES: readonly string[] = [
  "firstFiling",
  "nationalPhase",
  "examination",
  "grant",
  "maintenance",
  "postGrantRemedy",
];

export interface PlanCLIIO {
  readFileText(path: string): string;
  writeFileText(path: string, content: string): void;
  fileExists(path: string): boolean;
  nowISO?(): string;
  randomID?(prefix: string): string;
}

export interface PlanCLIResult<T = unknown> {
  envelope: VersionedEnvelope<T>;
  asJSON: boolean;
  renderedText: string;
}

interface ParsedArgs {
  values: Record<string, string>;
  repeated: Record<string, string[]>;
  optionalInts: Record<string, number>;
  flags: Set<string>;
  positional: string[];
}

const PLAN_USAGE =
  "usage: pt plan {export|import|merge-notes|review-packet} …";
const PLAN_EXPORT_USAGE =
  "usage: pt plan export [--offices US,CA,EP | --preset SLUG] [planning flags] --out <file.ptplan.json> [--notes <file>] [--include-private] [--title <text>] [--plan-id <id>] [--json]";
const PLAN_IMPORT_USAGE =
  "usage: pt plan import (<file.ptplan.json> | --file <file.ptplan.json>) [--show-text] [--json]";
const PLAN_MERGE_USAGE =
  "usage: pt plan merge-notes (--plan <plan.ptplan.json> --notes <reply.ptnotes.json> | <reply.ptnotes.json> --into <local.ptplan.json|local.ptnotes.json>) [--apply [--out <file>]] [--resolution keep-local|keep-incoming|keep-both] [--resolve <id>=local|incoming|both]... [--show-text] [--json]";
const PLAN_REVIEW_PACKET_USAGE =
  "usage: pt plan review-packet (--plan <file.ptplan.json> | <file.ptplan.json> | [planning flags]) --out <file.html> [--notes <file>] [--include-private] [--title <text>] [--json]";

const NOTES_USAGE =
  "usage: pt notes {list|add|reply|status|delete|export|import} …";
const NOTES_LIST_USAGE =
  "usage: pt notes list (--file <path> | <file>) [--anchor <prefix>] [--status open|question|decision|approved|resolved] [--visibility shared|private] [--show-text] [--json]";
const NOTES_ADD_USAGE =
  "usage: pt notes add (--file <path> | <file>) --anchor <anchor> --body <text> [--author <name>] [--status open|question|decision|approved|resolved] [--visibility shared|private] [--id <id>] [--parent <parentId>] [--show-text] [--json]";
const NOTES_REPLY_USAGE =
  "usage: pt notes reply (--file <path> | <file>) (--parent <id> | --id <id>) --body <text> [--author <name>] [--show-text] [--json]";
const NOTES_STATUS_USAGE =
  "usage: pt notes status (--file <path> | <file>) --id <id> --status open|question|decision|approved|resolved [--show-text] [--json]";
const NOTES_DELETE_USAGE =
  "usage: pt notes delete (--file <path> | <file>) --id <id> [--json]";
const NOTES_EXPORT_USAGE =
  "usage: pt notes export (--file <path> | <file>) --out <notes.ptnotes.json> [--include-private] [--json]";
const NOTES_IMPORT_USAGE =
  "usage: pt notes import (--file <path> --notes <reply.ptnotes.json> | <reply.ptnotes.json> --into <path>) [--apply [--out <file>]] [--resolution keep-local|keep-incoming|keep-both] [--resolve <id>=local|incoming|both]... [--show-text] [--json]";

const PLANNING_VALUE_OPTIONS = new Set([
  "--offices",
  "--entity",
  "--route",
  "--isa",
  "--disclosure",
  "--disclosure-kind",
  "--priority",
  "--filed",
  "--pct-filed",
  "--published",
  "--granted",
  "--ep-path",
  "--ep-states",
  "--stages",
  "--years",
  "--exclude",
  "--claims",
  "--independent",
  "--pages",
  "--sheets",
  "--words",
  "--claims-words",
  "--fx-to",
  "--as-of",
  "--title",
  "--plan-id",
  "--notes",
  "--out",
]);

const PLANNING_REPEATABLE_OPTIONS = new Set([
  "--preset",
  "--marker",
  "--entity-override",
  "--office-filing",
  "--office-priority",
  "--office-route",
  "--attorney-override",
  "--translation-rate",
]);

const PLANNING_FLAG_OPTIONS = new Set([
  "--adjust-holidays",
  "--search-requested",
  "--include-attorney",
  "--include-translation",
  "--include-private",
  "--json",
]);

function parseArgs(
  args: string[],
  valueOptions: Set<string>,
  repeatableOptions: Set<string>,
  optionalIntOptions: Set<string>,
  flagOptions: Set<string>,
): ParsedArgs | undefined {
  const values: Record<string, string> = {};
  const repeated: Record<string, string[]> = {};
  const optionalInts: Record<string, number> = {};
  const flags = new Set<string>();
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flagOptions.has(a)) {
      flags.add(a);
    } else if (valueOptions.has(a)) {
      if (i + 1 >= args.length) return undefined;
      values[a] = args[++i];
    } else if (repeatableOptions.has(a)) {
      if (i + 1 >= args.length) return undefined;
      (repeated[a] ??= []).push(args[++i]);
    } else if (optionalIntOptions.has(a)) {
      if (i + 1 < args.length && /^-?[0-9]+$/.test(args[i + 1])) {
        optionalInts[a] = Number(args[++i]);
      } else {
        optionalInts[a] = 1;
      }
    } else if (a.startsWith("-")) {
      return undefined;
    } else {
      positional.push(a);
    }
  }
  return { values, repeated, optionalInts, flags, positional };
}

function defaultNowISO(io: PlanCLIIO): string {
  if (io.nowISO) return io.nowISO();
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function defaultRandomID(io: PlanCLIIO, prefix: string): string {
  if (io.randomID) return io.randomID(prefix);
  const hex = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `${prefix}_${hex}`;
}

function formatAnnotationLine(ann: PlanAnnotation, showText: boolean): string {
  const hash = sha256Hex(ann.body).slice(0, 12);
  const authorPart = ann.author ? ` author=${ann.author}` : "";
  const textPart = showText ? ann.body : ANNOTATION_REDACTOR_PLACEHOLDER;
  return `id=${ann.id} [${ann.status}|${ann.visibility}] ${ann.anchor}${authorPart} rev=${ann.revision} replies=${ann.replies.length} sha256=${hash} | ${textPart}`;
}

function loadAnnotationsOnly(
  path: string,
  io: PlanCLIIO,
): { planId: string; annotations: PlanAnnotation[]; deletedIds: AnnotationDeletionRef[] } {
  const text = io.readFileText(path);
  const kind = detectPlanFileKind(text);
  if (kind === "ptplan") {
    const plan = decodePlanBundle(text);
    return { planId: plan.planId, annotations: plan.annotations, deletedIds: plan.deletedIds };
  }
  const notes = decodeNotesFile(text);
  return { planId: notes.planId, annotations: notes.annotations, deletedIds: notes.deletedIds };
}

function parseResolutions(
  rawItems: string[],
  prefix: string,
): Record<string, AnnotationMergeResolution> {
  const out: Record<string, AnnotationMergeResolution> = {};
  for (const item of rawItems) {
    const eq = item.indexOf("=");
    if (eq <= 0) {
      throw new CLIUsageError(`${prefix}: invalid --resolve '${item}' (use <id>=local|incoming|both)`);
    }
    const id = item.slice(0, eq).trim();
    const res = parseAnnotationMergeResolution(item.slice(eq + 1));
    if (!id || !res) {
      throw new CLIUsageError(`${prefix}: invalid --resolve '${item}' (use <id>=local|incoming|both)`);
    }
    out[id] = res;
  }
  return out;
}

function parseMarkerFlag(raw: string, index: number, prefix: string): CustomTimelineNote {
  // TITLE|YYYY-MM-DD[|YYYY-MM-DD[|color[|note]]]
  const parts = raw.split("|");
  if (parts.length < 2 || !parts[0].trim() || !/^\d{4}-\d{2}-\d{2}$/.test(parts[1].trim())) {
    throw new CLIUsageError(`${prefix}: invalid --marker '${raw}'`);
  }
  const out: CustomTimelineNote = {
    id: `marker_${index + 1}`,
    title: parts[0].trim(),
    startDate: parts[1].trim(),
    colorKey: parts[3]?.trim() || "blue",
    note: parts[4]?.trim() || "",
  };
  if (parts[2]?.trim()) out.endDate = parts[2].trim();
  return out;
}

function buildPlanBundleFromArgs(
  parsed: ParsedArgs,
  data: EngineData,
  io: PlanCLIIO,
  prefix: string,
): PlanBundleEnvelope {
  const hasOfficeInput =
    parsed.values["--offices"] !== undefined ||
    (parsed.repeated["--preset"]?.length ?? 0) > 0;

  const asOf = parsed.values["--as-of"] ?? todayLocal();
  const targetCurrency = (parsed.values["--fx-to"] ?? "USD").trim().toUpperCase();

  let inputs: PlanInputsSnapshot;
  if (hasOfficeInput) {
    // Reuse parseCLIArgs("plan", ...) for exact flag parsing & preset resolution.
    const forwarded: string[] = [];
    const forwardValueKeys = [
      "--offices",
      "--entity",
      "--route",
      "--isa",
      "--priority",
      "--filed",
      "--pct-filed",
      "--granted",
      "--ep-path",
      "--ep-states",
      "--stages",
      "--years",
      "--exclude",
      "--claims",
      "--independent",
      "--pages",
      "--sheets",
      "--words",
      "--claims-words",
      "--as-of",
    ];
    for (const k of forwardValueKeys) {
      if (parsed.values[k] !== undefined) forwarded.push(k, parsed.values[k]);
    }
    forwarded.push("--fx-to", targetCurrency);
    for (const rk of [
      "--preset",
      "--entity-override",
      "--office-filing",
      "--office-priority",
      "--office-route",
      "--attorney-override",
      "--translation-rate",
    ]) {
      for (const rv of parsed.repeated[rk] ?? []) forwarded.push(rk, rv);
    }
    if (parsed.optionalInts["--mdc"] !== undefined) {
      forwarded.push("--mdc", String(parsed.optionalInts["--mdc"]));
    }
    for (const fk of [
      "--adjust-holidays",
      "--search-requested",
      "--include-attorney",
      "--include-translation",
    ]) {
      if (parsed.flags.has(fk)) forwarded.push(fk);
    }
    const planParams = parseCLIArgs("plan", forwarded, asOf);
    const ep = planParams.epGrantPath;
    const epKind =
      ep && "unitaryPatent" in ep
        ? "unitaryPatent"
        : ep && "classicValidation" in ep
          ? "classicValidation"
          : "undecided";
    const epClassic =
      ep && "classicValidation" in ep ? [...ep.classicValidation.states] : [];
    const epAdditional =
      ep && "unitaryPatent" in ep ? [...ep.unitaryPatent.additionalClassicStates] : [];

    inputs = {
      offices: [...planParams.offices],
      entityTier: planParams.entityTier ?? "standard",
      entityOverrides: { ...(planParams.entityOverrides ?? {}) },
      filingRoute: planParams.filingRoute ?? "direct",
      officeRoutes: { ...(planParams.officeRoutes ?? {}) },
      pctISA: planParams.pctISA,
      claimCount: planParams.claimCount,
      independentCount: planParams.independentCount,
      multipleDependentClaims: planParams.multipleDependentClaims ?? 0,
      pages: planParams.pages,
      sheets: planParams.sheets,
      wordCount: planParams.wordCount,
      claimsWordCount: planParams.claimsWordCount,
      epGrantPathKind: epKind,
      epClassicStates: epClassic,
      epAdditionalClassicStates: epAdditional,
      selectedStages: planParams.includedStages
        ? [...planParams.includedStages]
        : [...ALL_STAGES],
      includedYears: planParams.includedYears ? [...planParams.includedYears] : undefined,
      excludedLineIDs: [...(planParams.excludedLineIDs ?? [])],
      targetCurrency,
      asOf,
      adjustForHolidays: Boolean(planParams.adjustForHolidays),
      searchRequested: parsed.flags.has("--search-requested"),
      disclosureKind: parsed.values["--disclosure-kind"] ?? "existing",
      filingIsEarliestPriority: planParams.priorityDate === undefined,
      disclosureDate: parsed.values["--disclosure"],
      priorityDate: planParams.priorityDate,
      filingDate: planParams.filingDate,
      pctFilingDate: planParams.pctFilingDate,
      publicationDate: parsed.values["--published"],
      grantDate: planParams.grantDate,
      officeFilingDates: { ...(planParams.officeFilingDates ?? {}) },
      officePriorityDates: { ...(planParams.officePriorityDates ?? {}) },
      includeAttorneyFees: Boolean(planParams.includeAttorneyFees),
      includeTranslationFees: Boolean(planParams.includeTranslationFees),
      attorneyOverrides: { ...(planParams.attorneyOverrides ?? {}) },
      translationRateOverrides: { ...(planParams.translationRateOverrides ?? {}) },
    };
  } else {
    inputs = {
      offices: [],
      entityTier: parsed.values["--entity"] ?? "standard",
      entityOverrides: {},
      filingRoute: parsed.values["--route"] ?? "direct",
      officeRoutes: {},
      multipleDependentClaims: parsed.optionalInts["--mdc"] ?? 0,
      epGrantPathKind: "undecided",
      epClassicStates: [],
      epAdditionalClassicStates: [],
      selectedStages: [...ALL_STAGES],
      excludedLineIDs: [],
      targetCurrency,
      asOf,
      adjustForHolidays: parsed.flags.has("--adjust-holidays"),
      searchRequested: parsed.flags.has("--search-requested"),
      disclosureKind: parsed.values["--disclosure-kind"] ?? "existing",
      filingIsEarliestPriority: parsed.values["--priority"] === undefined,
      disclosureDate: parsed.values["--disclosure"],
      priorityDate: parsed.values["--priority"],
      filingDate: parsed.values["--filed"],
      pctFilingDate: parsed.values["--pct-filed"],
      publicationDate: parsed.values["--published"],
      grantDate: parsed.values["--granted"],
      officeFilingDates: {},
      officePriorityDates: {},
      includeAttorneyFees: parsed.flags.has("--include-attorney"),
      includeTranslationFees: parsed.flags.has("--include-translation"),
      attorneyOverrides: {},
      translationRateOverrides: {},
    };
  }

  const dateSpecs: Record<string, DateSpec> = {};
  const specPairs: Array<[ProjectDateKey, string | undefined]> = [
    ["disclosure", parsed.values["--disclosure"]],
    ["priority", parsed.values["--priority"]],
    ["filing", parsed.values["--filed"]],
    ["pctFiling", parsed.values["--pct-filed"]],
    ["grant", parsed.values["--granted"]],
  ];
  for (const [key, rawExpr] of specPairs) {
    if (!rawExpr) continue;
    try {
      dateSpecs[key] = parseDateExpression(rawExpr, asOf);
    } catch {
      // Ignore unparseable relative expressions in dateSpecs mirror.
    }
  }

  const markers = (parsed.repeated["--marker"] ?? []).map((raw, idx) =>
    parseMarkerFlag(raw, idx, prefix),
  );

  let annotations: PlanAnnotation[] = [];
  let deletedIds: AnnotationDeletionRef[] = [];
  if (parsed.values["--notes"]) {
    const loaded = loadAnnotationsOnly(parsed.values["--notes"], io);
    annotations = loaded.annotations;
    deletedIds = loaded.deletedIds;
  }

  let unverifiedOffices: string[] = [];
  let verifiedFlag = 0;
  if (inputs.offices.length > 0) {
    const reports = evaluatePlanBundleReports(inputs, data);
    if (reports.plan) {
      unverifiedOffices = reports.plan.unverifiedOffices;
      verifiedFlag = unverifiedOffices.length === 0 ? 1 : 0;
    }
  }
  const notice = verifiedFlag === 0 ? defaultUnverifiedNotice(unverifiedOffices) : undefined;
  const planId = parsed.values["--plan-id"] ?? defaultRandomID(io, "plan");
  const title = parsed.values["--title"] ?? "Patent Plan";

  return {
    schemaVersion: 1,
    kind: "ptplan",
    planId,
    title,
    exportedAt: defaultNowISO(io),
    verified: verifiedFlag,
    shareSafe: !parsed.flags.has("--include-private"),
    unverifiedNotice: notice,
    inputs,
    dateSpecs,
    customMarkers: markers,
    customScenarios: [],
    annotations,
    deletedIds,
  };
}

function runMergeShared(params: {
  targetPath: string;
  notesPath: string;
  outPath?: string;
  apply: boolean;
  defaultResolution?: AnnotationMergeResolution;
  perIDResolutions: Record<string, AnnotationMergeResolution>;
  showText: boolean;
  asJSON: boolean;
  io: PlanCLIIO;
}): PlanCLIResult {
  const incoming = decodeNotesFile(params.io.readFileText(params.notesPath));
  const targetText = params.io.readFileText(params.targetPath);
  const targetKind = detectPlanFileKind(targetText);
  const destinationPath = params.outPath ?? params.targetPath;

  const editDefault = params.defaultResolution ?? "keepBoth";
  const deleteDefault = params.defaultResolution ?? "keepLocal";

  let preview: AnnotationMergePreview;
  let finalCount: number | undefined;

  if (targetKind === "ptplan") {
    const localPlan = decodePlanBundle(targetText);
    preview = previewAnnotationMerge(
      localPlan.annotations,
      incoming.annotations,
      incoming.deletedIds,
    );
    if (params.apply) {
      localPlan.annotations = applyAnnotationMerge(
        localPlan.annotations,
        incoming.annotations,
        incoming.deletedIds,
        {
          resolutions: params.perIDResolutions,
          defaultEditResolution: editDefault,
          defaultDeleteResolution: deleteDefault,
        },
      );
      localPlan.exportedAt = defaultNowISO(params.io);
      params.io.writeFileText(destinationPath, encodePlanBundle(localPlan, true));
      finalCount = localPlan.annotations.length;
    }
  } else {
    const localNotes = decodeNotesFile(targetText);
    preview = previewAnnotationMerge(
      localNotes.annotations,
      incoming.annotations,
      incoming.deletedIds,
    );
    if (params.apply) {
      localNotes.annotations = applyAnnotationMerge(
        localNotes.annotations,
        incoming.annotations,
        incoming.deletedIds,
        {
          resolutions: params.perIDResolutions,
          defaultEditResolution: editDefault,
          defaultDeleteResolution: deleteDefault,
        },
      );
      localNotes.exportedAt = defaultNowISO(params.io);
      params.io.writeFileText(destinationPath, encodeNotesFile(localNotes, true));
      finalCount = localNotes.annotations.length;
    }
  }

  const safePreview = params.showText ? preview : redactMergePreview(preview);
  const payload: Record<string, unknown> = {
    applied: params.apply,
    targetPath: params.targetPath,
    notesPath: params.notesPath,
    preview: safePreview,
  };
  if (params.apply) {
    payload.outputPath = destinationPath;
    payload.resultCount = finalCount;
  }

  const lines: string[] = [
    `merge (${params.apply ? "applied" : "preview"}): added=${safePreview.added.length} updated=${safePreview.updated.length} deleted=${safePreview.deletedIds.length} replies_appended=${safePreview.repliesAppended} preserved_private=${safePreview.preservedPrivateCount} conflicts=${safePreview.conflicts.length}`,
  ];
  for (const ann of preview.added) {
    lines.push(`  + ${formatAnnotationLine(ann, params.showText)}`);
  }
  for (const ann of preview.updated) {
    lines.push(`  ~ ${formatAnnotationLine(ann, params.showText)}`);
  }
  for (const delID of safePreview.deletedIds) {
    lines.push(`  - deleted id=${delID}`);
  }
  for (const c of safePreview.conflicts) {
    lines.push(`  ! conflict[${c.kind}] id=${c.id} anchor=${c.anchor} fields=${c.fields.join(",")}`);
  }
  for (const w of safePreview.warnings) {
    lines.push(`  warning: ${w}`);
  }
  if (params.apply) {
    lines.push(`written: ${destinationPath} (annotations=${finalCount ?? 0})`);
  }

  return {
    envelope: { schema: { major: 1, minor: 1 }, payload },
    asJSON: params.asJSON,
    renderedText: lines.join("\n"),
  };
}

function resolveFileArg(parsed: ParsedArgs): string | undefined {
  if (parsed.values["--file"] && parsed.positional.length === 0) {
    return parsed.values["--file"];
  }
  if (parsed.values["--file"] === undefined && parsed.positional.length === 1) {
    return parsed.positional[0];
  }
  return undefined;
}

function mutateAnnotationsFile(
  path: string,
  createNotesIfMissing: boolean,
  io: PlanCLIIO,
  mutate: (annotations: PlanAnnotation[], deletedIds: AnnotationDeletionRef[]) => void,
): string {
  if (!io.fileExists(path)) {
    if (!createNotesIfMissing) {
      throw new InvalidParamsError(`file not found: ${path.split("/").pop() ?? path}`);
    }
    const notes: NotesFileEnvelope = {
      schemaVersion: 1,
      kind: "ptnotes",
      planId: defaultRandomID(io, "plan"),
      exportedAt: defaultNowISO(io),
      shareSafe: true,
      annotations: [],
      deletedIds: [],
    };
    mutate(notes.annotations, notes.deletedIds);
    io.writeFileText(path, encodeNotesFile(notes, true));
    return notes.planId;
  }

  const text = io.readFileText(path);
  const kind = detectPlanFileKind(text);
  if (kind === "ptplan") {
    const plan = decodePlanBundle(text);
    mutate(plan.annotations, plan.deletedIds);
    plan.exportedAt = defaultNowISO(io);
    io.writeFileText(path, encodePlanBundle(plan, true));
    return plan.planId;
  }
  const notes = decodeNotesFile(text);
  mutate(notes.annotations, notes.deletedIds);
  notes.exportedAt = defaultNowISO(io);
  io.writeFileText(path, encodeNotesFile(notes, true));
  return notes.planId;
}

/** Runs `pt plan {export|import|merge-notes|review-packet} ...` */
export function runPlanCLI(args: string[], data: EngineData, io: PlanCLIIO): PlanCLIResult {
  if (args.length < 1) throw new CLIUsageError(PLAN_USAGE);
  const sub = args[0];
  const rest = args.slice(1);

  if (sub === "export") {
    const parsed = parseArgs(
      rest,
      PLANNING_VALUE_OPTIONS,
      PLANNING_REPEATABLE_OPTIONS,
      new Set(["--mdc"]),
      PLANNING_FLAG_OPTIONS,
    );
    const outPath = parsed?.values["--out"];
    if (!parsed || parsed.positional.length > 0 || !outPath) {
      throw new CLIUsageError(PLAN_EXPORT_USAGE);
    }
    const bundle = buildPlanBundleFromArgs(parsed, data, io, "pt plan export");
    const includePrivate = parsed.flags.has("--include-private");
    const privateCount = bundle.annotations.filter((a) => a.visibility === "private").length;
    const stripped = includePrivate ? 0 : privateCount;
    const exportedCount = bundle.annotations.length - stripped;
    const effectiveShareSafe = !includePrivate || privateCount === 0;

    io.writeFileText(outPath, encodePlanBundle(bundle, includePrivate));
    const payload = {
      outPath,
      planId: bundle.planId,
      title: bundle.title,
      offices: bundle.inputs.offices,
      verified: bundle.verified,
      shareSafe: effectiveShareSafe,
      annotationsExported: exportedCount,
      strippedPrivateCount: stripped,
    };
    return {
      envelope: { schema: { major: 1, minor: 1 }, payload },
      asJSON: parsed.flags.has("--json"),
      renderedText: `exported plan bundle: ${outPath} (planId=${bundle.planId}, offices=${bundle.inputs.offices.length}, annotations=${exportedCount}, stripped_private=${stripped}, share_safe=${effectiveShareSafe})`,
    };
  }

  if (sub === "import") {
    const parsed = parseArgs(
      rest,
      new Set(["--file"]),
      new Set(),
      new Set(),
      new Set(["--show-text", "--json"]),
    );
    const path = parsed ? resolveFileArg(parsed) : undefined;
    if (!parsed || !path) throw new CLIUsageError(PLAN_IMPORT_USAGE);

    const showText = parsed.flags.has("--show-text");
    const bundle = decodePlanBundle(io.readFileText(path));
    const safeBundle = showText ? bundle : redactPlanBundle(bundle);
    const officesDesc =
      bundle.inputs.offices.length === 0 ? "none" : bundle.inputs.offices.join(",");
    const lines = [
      `plan bundle: planId=${bundle.planId} title=${bundle.title} offices=${officesDesc} route=${bundle.inputs.filingRoute} currency=${bundle.inputs.targetCurrency} verified=${bundle.verified} share_safe=${bundle.shareSafe} annotations=${bundle.annotations.length}`,
    ];
    if (bundle.unverifiedNotice) lines.push(`notice: ${bundle.unverifiedNotice}`);
    for (const ann of bundle.annotations) {
      lines.push(`  ${formatAnnotationLine(ann, showText)}`);
    }
    return {
      envelope: { schema: { major: 1, minor: 1 }, payload: safeBundle },
      asJSON: parsed.flags.has("--json"),
      renderedText: lines.join("\n"),
    };
  }

  if (sub === "merge-notes") {
    const parsed = parseArgs(
      rest,
      new Set(["--plan", "--notes", "--into", "--out", "--resolution"]),
      new Set(["--resolve"]),
      new Set(),
      new Set(["--apply", "--show-text", "--json"]),
    );
    if (!parsed) throw new CLIUsageError(PLAN_MERGE_USAGE);
    const targetPath = parsed.values["--plan"] ?? parsed.values["--into"];
    const notesPath =
      parsed.values["--notes"] ?? (parsed.positional.length === 1 ? parsed.positional[0] : undefined);
    if (!targetPath || !notesPath || (parsed.values["--notes"] && parsed.positional.length > 0)) {
      throw new CLIUsageError(PLAN_MERGE_USAGE);
    }
    if (parsed.values["--out"] && !parsed.flags.has("--apply")) {
      throw new CLIUsageError("pt plan merge-notes: --out requires --apply");
    }
    let defaultResolution: AnnotationMergeResolution | undefined;
    if (parsed.values["--resolution"] !== undefined) {
      defaultResolution = parseAnnotationMergeResolution(parsed.values["--resolution"]);
      if (!defaultResolution) {
        throw new CLIUsageError(
          "pt plan merge-notes: --resolution must be keep-local, keep-incoming, or keep-both",
        );
      }
    }
    const perID = parseResolutions(parsed.repeated["--resolve"] ?? [], "pt plan merge-notes");
    return runMergeShared({
      targetPath,
      notesPath,
      outPath: parsed.values["--out"],
      apply: parsed.flags.has("--apply"),
      defaultResolution,
      perIDResolutions: perID,
      showText: parsed.flags.has("--show-text"),
      asJSON: parsed.flags.has("--json"),
      io,
    });
  }

  if (sub === "review-packet") {
    const valueOpts = new Set(PLANNING_VALUE_OPTIONS);
    valueOpts.add("--plan");
    const parsed = parseArgs(
      rest,
      valueOpts,
      PLANNING_REPEATABLE_OPTIONS,
      new Set(["--mdc"]),
      PLANNING_FLAG_OPTIONS,
    );
    const outPath = parsed?.values["--out"];
    if (!parsed || !outPath || parsed.positional.length > 1) {
      throw new CLIUsageError(PLAN_REVIEW_PACKET_USAGE);
    }
    const planFilePath = parsed.values["--plan"] ?? parsed.positional[0];
    let bundle: PlanBundleEnvelope;
    if (planFilePath) {
      bundle = decodePlanBundle(io.readFileText(planFilePath));
      if (parsed.values["--notes"]) {
        const extra = loadAnnotationsOnly(parsed.values["--notes"], io);
        bundle = {
          ...bundle,
          annotations: applyAnnotationMerge(
            bundle.annotations,
            extra.annotations,
            extra.deletedIds,
          ),
        };
      }
    } else {
      bundle = buildPlanBundleFromArgs(parsed, data, io, "pt plan review-packet");
    }

    const includePrivate = parsed.flags.has("--include-private");
    const title =
      parsed.values["--title"] ??
      (bundle.title.trim().length > 0 ? bundle.title : "Patent Plan Review Packet");
    const reports =
      bundle.inputs.offices.length > 0 ? evaluatePlanBundleReports(bundle.inputs, data) : {};
    const html = buildReviewPacketHTML(bundle, reports.plan, reports.deadlines, {
      title,
      includePrivate,
    });
    const privateCount = bundle.annotations.filter((a) => a.visibility === "private").length;
    const stripped = includePrivate ? 0 : privateCount;
    const includedCount = bundle.annotations.length - stripped;
    const effectiveShareSafe = !includePrivate || privateCount === 0;
    const bytes = utf8ByteLength(html);

    io.writeFileText(outPath, html);
    const payload = {
      outPath,
      planId: bundle.planId,
      title,
      shareSafe: effectiveShareSafe,
      annotationsIncluded: includedCount,
      strippedPrivateCount: stripped,
      bytes,
    };
    return {
      envelope: { schema: { major: 1, minor: 1 }, payload },
      asJSON: parsed.flags.has("--json"),
      renderedText: `generated review packet: ${outPath} (planId=${bundle.planId}, bytes=${bytes}, annotations=${includedCount}, stripped_private=${stripped}, share_safe=${effectiveShareSafe})`,
    };
  }

  throw new CLIUsageError(PLAN_USAGE);
}

/** Runs `pt notes {list|add|reply|status|delete|export|import} ...` */
export function runNotesCLI(args: string[], io: PlanCLIIO): PlanCLIResult {
  if (args.length < 1) throw new CLIUsageError(NOTES_USAGE);
  const sub = args[0];
  const rest = args.slice(1);

  if (sub === "list") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--anchor", "--status", "--visibility"]),
      new Set(),
      new Set(),
      new Set(["--show-text", "--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    if (!parsed || !filePath) throw new CLIUsageError(NOTES_LIST_USAGE);

    let statusFilter: AnnotationStatus | undefined;
    if (parsed.values["--status"] !== undefined) {
      const raw = parsed.values["--status"].toLowerCase();
      if (!(ANNOTATION_STATUSES as readonly string[]).includes(raw)) {
        throw new CLIUsageError(`pt notes list: unknown --status '${parsed.values["--status"]}'`);
      }
      statusFilter = raw as AnnotationStatus;
    }
    let visFilter: AnnotationVisibility | undefined;
    if (parsed.values["--visibility"] !== undefined) {
      const raw = parsed.values["--visibility"].toLowerCase();
      if (!(ANNOTATION_VISIBILITIES as readonly string[]).includes(raw)) {
        throw new CLIUsageError("pt notes list: --visibility must be shared or private");
      }
      visFilter = raw as AnnotationVisibility;
    }
    const anchorPrefix = parsed.values["--anchor"];
    const showText = parsed.flags.has("--show-text");

    const loaded = loadAnnotationsOnly(filePath, io);
    const filtered = loaded.annotations.filter((ann) => {
      if (statusFilter && ann.status !== statusFilter) return false;
      if (visFilter && ann.visibility !== visFilter) return false;
      if (anchorPrefix && !ann.anchor.startsWith(anchorPrefix)) return false;
      return true;
    });
    const safeList = showText ? filtered : redactAnnotations(filtered);
    const payload = {
      filePath,
      planId: loaded.planId,
      totalCount: safeList.length,
      annotations: safeList,
    };
    const lines = [`notes (${loaded.planId}): ${filtered.length} matching`];
    for (const ann of filtered) {
      lines.push(`  ${formatAnnotationLine(ann, showText)}`);
      for (const rep of ann.replies) {
        const repHash = sha256Hex(rep.body).slice(0, 12);
        const repAuthor = rep.author ?? "Reviewer";
        const repBody = showText ? rep.body : ANNOTATION_REDACTOR_PLACEHOLDER;
        lines.push(`    reply id=${rep.id} author=${repAuthor} sha256=${repHash} | ${repBody}`);
      }
    }
    return {
      envelope: { schema: { major: 1, minor: 1 }, payload },
      asJSON: parsed.flags.has("--json"),
      renderedText: lines.join("\n"),
    };
  }

  if (sub === "add") {
    const parsed = parseArgs(
      rest,
      new Set([
        "--file",
        "--anchor",
        "--body",
        "--author",
        "--status",
        "--visibility",
        "--id",
        "--parent",
      ]),
      new Set(),
      new Set(),
      new Set(["--show-text", "--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    const rawAnchor = parsed?.values["--anchor"];
    const body = parsed?.values["--body"];
    if (!parsed || !filePath || !rawAnchor || !body) throw new CLIUsageError(NOTES_ADD_USAGE);

    const parsedAnchor = parseAnnotationAnchor(rawAnchor);
    if (!parsedAnchor) {
      throw new CLIUsageError(
        `pt notes add: invalid --anchor '${rawAnchor}' (must use fee:, deadline:, date:, marker:, scenario:, issue:, or general:)`,
      );
    }
    const statusRaw = (parsed.values["--status"] ?? "open").toLowerCase();
    if (!(ANNOTATION_STATUSES as readonly string[]).includes(statusRaw)) {
      throw new CLIUsageError(
        "pt notes add: --status must be open, question, decision, approved, or resolved",
      );
    }
    const visRaw = (parsed.values["--visibility"] ?? "shared").toLowerCase();
    if (!(ANNOTATION_VISIBILITIES as readonly string[]).includes(visRaw)) {
      throw new CLIUsageError("pt notes add: --visibility must be shared or private");
    }

    const now = defaultNowISO(io);
    const annID = parsed.values["--id"] ?? defaultRandomID(io, "ann");
    const newAnn: PlanAnnotation = {
      id: annID,
      anchor: parsedAnchor.rawValue,
      visibility: visRaw as AnnotationVisibility,
      status: statusRaw as AnnotationStatus,
      body,
      createdAt: now,
      updatedAt: now,
      baseRevision: 0,
      revision: 1,
      replies: [],
    };
    if (parsed.values["--author"] !== undefined) newAnn.author = parsed.values["--author"];
    if (parsed.values["--parent"] !== undefined) newAnn.parentID = parsed.values["--parent"];

    const showText = parsed.flags.has("--show-text");
    const bodyHash = sha256Hex(body);
    const planId = mutateAnnotationsFile(filePath, true, io, (annotations) => {
      if (annotations.some((a) => a.id === annID)) {
        throw new InvalidParamsError(`annotation id '${annID}' already exists`);
      }
      annotations.push(newAnn);
    });
    const safeAnn = showText ? newAnn : redactAnnotation(newAnn);
    return {
      envelope: {
        schema: { major: 1, minor: 1 },
        payload: {
          filePath,
          planId,
          action: "added",
          annotation: safeAnn,
          bodySHA256: bodyHash,
        },
      },
      asJSON: parsed.flags.has("--json"),
      renderedText: `added: ${formatAnnotationLine(newAnn, showText)}`,
    };
  }

  if (sub === "reply") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--parent", "--id", "--body", "--author"]),
      new Set(),
      new Set(),
      new Set(["--show-text", "--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    const targetID = parsed?.values["--parent"] ?? parsed?.values["--id"];
    const body = parsed?.values["--body"];
    if (!parsed || !filePath || !targetID || !body) throw new CLIUsageError(NOTES_REPLY_USAGE);

    const now = defaultNowISO(io);
    const reply: PlanAnnotationReply = {
      id: defaultRandomID(io, "rep"),
      body,
      createdAt: now,
    };
    if (parsed.values["--author"] !== undefined) reply.author = parsed.values["--author"];

    const showText = parsed.flags.has("--show-text");
    const bodyHash = sha256Hex(body);
    let replyCount = 0;
    const planId = mutateAnnotationsFile(filePath, false, io, (annotations) => {
      const idx = annotations.findIndex((a) => a.id === targetID);
      if (idx === -1) throw new InvalidParamsError(`annotation '${targetID}' not found`);
      annotations[idx].replies.push(reply);
      annotations[idx].updatedAt = now;
      replyCount = annotations[idx].replies.length;
    });
    const safeReply: PlanAnnotationReply = showText
      ? reply
      : { ...reply, body: ANNOTATION_REDACTOR_PLACEHOLDER };
    return {
      envelope: {
        schema: { major: 1, minor: 1 },
        payload: {
          filePath,
          planId,
          parentId: targetID,
          reply: safeReply,
          bodySHA256: bodyHash,
          replyCount,
        },
      },
      asJSON: parsed.flags.has("--json"),
      renderedText: `replied: parent=${targetID} reply_id=${reply.id} replies=${replyCount} sha256=${bodyHash.slice(0, 12)} | ${safeReply.body}`,
    };
  }

  if (sub === "status") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--id", "--status"]),
      new Set(),
      new Set(),
      new Set(["--show-text", "--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    const targetID = parsed?.values["--id"];
    const rawStatus = parsed?.values["--status"]?.toLowerCase();
    if (
      !parsed ||
      !filePath ||
      !targetID ||
      !rawStatus ||
      !(ANNOTATION_STATUSES as readonly string[]).includes(rawStatus)
    ) {
      throw new CLIUsageError(NOTES_STATUS_USAGE);
    }
    const newStatus = rawStatus as AnnotationStatus;
    const now = defaultNowISO(io);
    const showText = parsed.flags.has("--show-text");
    let updatedAnn: PlanAnnotation | undefined;
    const planId = mutateAnnotationsFile(filePath, false, io, (annotations) => {
      const idx = annotations.findIndex((a) => a.id === targetID);
      if (idx === -1) throw new InvalidParamsError(`annotation '${targetID}' not found`);
      if (annotations[idx].status !== newStatus) {
        annotations[idx].baseRevision = annotations[idx].revision;
        annotations[idx].revision += 1;
        annotations[idx].status = newStatus;
        annotations[idx].updatedAt = now;
      }
      updatedAnn = annotations[idx];
    });
    if (!updatedAnn) throw new InvalidParamsError(`annotation '${targetID}' not found`);
    const safeAnn = showText ? updatedAnn : redactAnnotation(updatedAnn);
    return {
      envelope: {
        schema: { major: 1, minor: 1 },
        payload: {
          filePath,
          planId,
          action: "status_updated",
          annotation: safeAnn,
          bodySHA256: sha256Hex(updatedAnn.body),
        },
      },
      asJSON: parsed.flags.has("--json"),
      renderedText: `updated: ${formatAnnotationLine(updatedAnn, showText)}`,
    };
  }

  if (sub === "delete") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--id"]),
      new Set(),
      new Set(),
      new Set(["--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    const targetID = parsed?.values["--id"];
    if (!parsed || !filePath || !targetID) throw new CLIUsageError(NOTES_DELETE_USAGE);

    const now = defaultNowISO(io);
    let deletionRef: AnnotationDeletionRef | undefined;
    let remaining = 0;
    const planId = mutateAnnotationsFile(filePath, false, io, (annotations, deletedIds) => {
      const idx = annotations.findIndex((a) => a.id === targetID);
      if (idx === -1) throw new InvalidParamsError(`annotation '${targetID}' not found`);
      const [removed] = annotations.splice(idx, 1);
      const ref: AnnotationDeletionRef = {
        id: removed.id,
        baseRevision: removed.revision,
        deletedAt: now,
      };
      if (!deletedIds.some((d) => d.id === removed.id)) {
        deletedIds.push(ref);
      }
      deletionRef = ref;
      remaining = annotations.length;
    });
    if (!deletionRef) throw new InvalidParamsError(`annotation '${targetID}' not found`);
    return {
      envelope: {
        schema: { major: 1, minor: 1 },
        payload: {
          filePath,
          planId,
          deleted: deletionRef,
          remainingCount: remaining,
        },
      },
      asJSON: parsed.flags.has("--json"),
      renderedText: `deleted: id=${deletionRef.id} baseRevision=${deletionRef.baseRevision} remaining=${remaining}`,
    };
  }

  if (sub === "export") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--out"]),
      new Set(),
      new Set(),
      new Set(["--include-private", "--json"]),
    );
    const filePath = parsed ? resolveFileArg(parsed) : undefined;
    const outPath = parsed?.values["--out"];
    if (!parsed || !filePath || !outPath) throw new CLIUsageError(NOTES_EXPORT_USAGE);

    const includePrivate = parsed.flags.has("--include-private");
    const loaded = loadAnnotationsOnly(filePath, io);
    const privateCount = loaded.annotations.filter((a) => a.visibility === "private").length;
    const stripped = includePrivate ? 0 : privateCount;
    const exportedCount = loaded.annotations.length - stripped;
    const effectiveShareSafe = !includePrivate || privateCount === 0;

    const envelope: NotesFileEnvelope = {
      schemaVersion: 1,
      kind: "ptnotes",
      planId: loaded.planId,
      exportedAt: defaultNowISO(io),
      shareSafe: effectiveShareSafe,
      annotations: loaded.annotations,
      deletedIds: loaded.deletedIds,
    };
    io.writeFileText(outPath, encodeNotesFile(envelope, includePrivate));
    return {
      envelope: {
        schema: { major: 1, minor: 1 },
        payload: {
          outPath,
          planId: loaded.planId,
          shareSafe: effectiveShareSafe,
          annotationsExported: exportedCount,
          strippedPrivateCount: stripped,
          deletedIdsCount: loaded.deletedIds.length,
        },
      },
      asJSON: parsed.flags.has("--json"),
      renderedText: `exported notes: ${outPath} (planId=${loaded.planId}, annotations=${exportedCount}, stripped_private=${stripped}, share_safe=${effectiveShareSafe})`,
    };
  }

  if (sub === "import") {
    const parsed = parseArgs(
      rest,
      new Set(["--file", "--notes", "--into", "--out", "--resolution"]),
      new Set(["--resolve"]),
      new Set(),
      new Set(["--apply", "--show-text", "--json"]),
    );
    if (!parsed) throw new CLIUsageError(NOTES_IMPORT_USAGE);
    const targetPath = parsed.values["--file"] ?? parsed.values["--into"];
    const notesPath =
      parsed.values["--notes"] ?? (parsed.positional.length === 1 ? parsed.positional[0] : undefined);
    if (!targetPath || !notesPath || (parsed.values["--notes"] && parsed.positional.length > 0)) {
      throw new CLIUsageError(NOTES_IMPORT_USAGE);
    }
    if (parsed.values["--out"] && !parsed.flags.has("--apply")) {
      throw new CLIUsageError("pt notes import: --out requires --apply");
    }
    let defaultResolution: AnnotationMergeResolution | undefined;
    if (parsed.values["--resolution"] !== undefined) {
      defaultResolution = parseAnnotationMergeResolution(parsed.values["--resolution"]);
      if (!defaultResolution) {
        throw new CLIUsageError(
          "pt notes import: --resolution must be keep-local, keep-incoming, or keep-both",
        );
      }
    }
    const perID = parseResolutions(parsed.repeated["--resolve"] ?? [], "pt notes import");
    return runMergeShared({
      targetPath,
      notesPath,
      outPath: parsed.values["--out"],
      apply: parsed.flags.has("--apply"),
      defaultResolution,
      perIDResolutions: perID,
      showText: parsed.flags.has("--show-text"),
      asJSON: parsed.flags.has("--json"),
      io,
    });
  }

  throw new CLIUsageError(NOTES_USAGE);
}
