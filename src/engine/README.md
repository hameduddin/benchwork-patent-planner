# Fee and deadline engine

Pure TypeScript with zero runtime dependencies. It reads the bundled JSON schedules and reference tables in `public/data/` and computes multi-jurisdiction fee plans, project deadlines, interactive timeline layouts, summaries, email drafts, calendar exports, and portable plan bundles.

## Design principles

- **Integer minor units:** Monetary amounts are represented as whole minor units (e.g., cents; yen/won for zero-decimal currencies). Currency conversion uses exact `BigInt` fractions with half-up rounding (away from zero for negatives).
- **Pure civil dates:** Calendar math operates exclusively on `YYYY-MM-DD` strings without relying on `Date` timezone conversions.
- **Deterministic outputs:** All calculations, merges, SHA-256 digests, and exports are deterministic and verified against saved reference outputs in `test/goldens/` (`npm test`).

## Public API (`index.ts`)

- **Data loading:** `loadEngineData(getJSON)` loads `offices.json`, `fees/<ID>.json`, `renewals/<ID>.json`, and the 11 tables in `tables/*.json`.
- **Planning & deadlines:** `planFees(params, data)` and `computeDeadlines(params, data)` validate inputs and compute unified fee plans and deadline schedules (throwing `InvalidParamsError` on invalid parameters).
- **Summaries, blurbs & calendar export:** `spendGateBreakdown`, `buildSummary`, `buildEmailBlurb`, `verifyBlurbInvariants`, `renderDeadlinesICS`.
- **Interactive timeline & legal cliffs:** `buildTimelineLayout`, `TimelineScrubSession`, `detectLegalCliffs`, `buildWhatIfDiff`, `formatWhatIfDiffMarkdown`.
- **Annotations, bundles & review packets:** `parseAnnotationAnchor`, `previewAnnotationMerge`, `applyAnnotationMerge`, `encodePlanBundle`, `decodePlanBundle`, `encodeNotesFile`, `decodeNotesFile`, `buildReviewPacketHTML`.
- **Scenarios, coverage & EP guidance:** `compareScenarios`, `buildCoverageReport`, `resolveAllCountryStates`, `evaluateEPPathGuidance`, `checkEPCountryRoutes`, `buildEPMembership`.
- **Command-style runners:** `parseCLIArgs`, `runCLI`, `runDeadlinesCLIWithICS`, `runSummaryCLI`, `runBlurbCLI`, `runWhatIfCLI`, `runCompareCLI`, `runCoverageCLI`, `runDatesResolveCLI`, `runPlanCLI`, `runNotesCLI` (used by the test suite and programmatic callers).
- **Catalog, entity & FX helpers:** `officeCatalog`, `receivingOffices`, `competentISAs`, `resolveEntity`, `resolveEntityForOffice`, `minorUnitsPerMajor`, `convertAmount`, `fxConvert`, `fxInvert`, `fxProblems`, `OfficialFeeReferences`.

## Files

| File(s) | What it covers |
|---|---|
| `index.ts` | Public API exports, catalog helpers, and `loadEngineData` |
| `types.ts` | Data model, schedule schema, and service input/report types |
| `service.ts`, `errors.ts` | Service entry points, input validation, and structured error messages |
| `planner.ts`, `plannerMilestoneDates.ts`, `feeEngine.ts`, `feeRules.ts` | Unified fee planning, milestone dating, fee expression evaluation, and declarative fee rules |
| `projectDeadlines.ts`, `deadlineRules.ts` | Project deadlines, grace periods, priority restoration, and EP post-grant fork |
| `settledFilings.ts` | Per-office route and filing/priority date settling and notices |
| `epMembership.ts`, `epCountryRoutes.ts`, `epPathGuidance.ts` | Date-aware EPC/UP membership, one-route-per-country conflict checks, and EP post-grant path guidance |
| `renewals.ts` | Renewal/maintenance fee schedules (per-unit, late-grant, grant-year, deferred, and term-capped schedules) |
| `holidays.ts`, `dates.ts`, `dateSpec.ts` | Pure civil-calendar arithmetic, linked relative `DateSpec` cascade resolution, office closures, and calendar horizon notices |
| `attorney.ts`, `attorneyMath.ts` | Optional attorney/associate and per-word translation estimates and exact integer currency math |
| `entity.ts`, `offices.ts` | Entity tiers, lifecycle stages, and office code helpers |
| `fx.ts` | Exact `BigInt` currency conversion and FX diagnostics |
| `references.ts` | Official patent office reference labels and URLs |
| `scenarios.ts`, `mapCoverage.ts` | Multi-bundle scenario comparison, regional map coverage resolution, and viewport math |
| `summaries.ts`, `blurbs.ts`, `ics.ts`, `sha256.ts` | Topic summaries, spend-gate breakdown, deterministic email blurbs & invariant checks, RFC 5545 `.ics` export, and pure-TS SHA-256 |
| `timelineLayout.ts`, `timelineScrub.ts`, `legalCliffs.ts` | Pure civil-date timeline layout, interactive scrub/undo state machine, what-if diffs, and data-driven legal-cliff detection |
| `annotations.ts`, `annotationMerge.ts`, `planBundle.ts`, `reviewPacket.ts` | Semantic annotations, 3-way merge, hardened `.ptplan.json`/`.ptnotes.json` bundles, Share-Safe redaction, and standalone offline HTML review packets |
| `cli.ts`, `cliPlan.ts` | Command-style argument parsers and runners for planning, deadlines, summaries, blurbs, what-if, bundles, and notes |
