// Entity tiers, lifecycle-stage helpers and renewal year numbers.
// Ports UnifiedEntityTier.resolve (Interface/ProjectDeadlines.swift), FeeLifecycleStage (Interface/FeeLifecycleStage.swift)
// and ProjectDeadlinesImpl.yearNumber (Impl/ProjectDeadlinesCalendarImpl.swift).

import type { FeeLifecycleStage, FeePhase, ProjectMilestoneCategory, RenewalStage, UnifiedEntityTier } from "./types.ts";

/** Resolves a jurisdiction-neutral tier against a schedule's entity keys, honoring a valid per-office override. */
export function resolveEntity(tier: UnifiedEntityTier, scheduleEntities: string[], override?: string): string {
  if (override !== undefined && scheduleEntities.includes(override)) return override;
  const preferences =
    tier === "standard"
      ? ["large", "standard"]
      : tier === "small"
        ? ["small", "standard", "large"]
        : ["micro", "small", "standard", "large"];
  for (const candidate of preferences) if (scheduleEntities.includes(candidate)) return candidate;
  return scheduleEntities[0] ?? "standard";
}

export const entityTierDisplayNames: Record<UnifiedEntityTier, string> = {
  standard: "Standard",
  small: "Small Entity / SME",
  micro: "Micro Entity",
};

export const lifecycleStages: readonly FeeLifecycleStage[] = [
  "firstFiling",
  "nationalPhase",
  "examination",
  "grant",
  "maintenance",
  "postGrantRemedy",
];

export const lifecycleStageDisplayNames: Record<FeeLifecycleStage, string> = {
  firstFiling: "First Filing",
  nationalPhase: "National / Regional Phase",
  examination: "Examination",
  grant: "Grant & Validation",
  maintenance: "Maintenance & Renewals",
  postGrantRemedy: "Post-Grant Remedies",
};

export function legacyPhase(stage: FeeLifecycleStage): FeePhase {
  return stage === "firstFiling" || stage === "nationalPhase" || stage === "examination" ? "preGrant" : "postGrant";
}

export const milestoneCategories: readonly ProjectMilestoneCategory[] = [
  "gracePeriod",
  "priority",
  "pctNationalPhase",
  "prosecution",
  "divisionalCutoff",
  "grantValidation",
  "unitaryPatent",
  "postGrantChallenge",
  "postGrantRemedy",
  "renewal",
  "termExpiry",
];

export function defaultStageForCategory(category: ProjectMilestoneCategory): FeeLifecycleStage {
  switch (category) {
    case "gracePeriod":
    case "priority":
      return "firstFiling";
    case "pctNationalPhase":
      return "nationalPhase";
    case "prosecution":
      return "examination";
    case "divisionalCutoff":
    case "grantValidation":
    case "unitaryPatent":
      return "grant";
    case "renewal":
    case "termExpiry":
      return "maintenance";
    case "postGrantChallenge":
    case "postGrantRemedy":
      return "postGrantRemedy";
  }
}

export function yearNumberForStage(stage: RenewalStage): number {
  if (stage.label.toLowerCase().includes("anniversary")) return Math.max(1, Math.trunc(stage.monthsFromBasis / 12));
  return Math.max(1, Math.trunc(stage.monthsFromBasis / 12) + 1);
}
