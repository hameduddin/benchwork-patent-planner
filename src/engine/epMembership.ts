// Single-source, date-aware European Patent Convention (EPC) and Unitary Patent (UP) membership
// backed by `tables/official-references.json`. Port of PTJurisdictions Interface/EPMembership.swift.

import { isDate } from "./dates.ts";
import type { OfficialReferenceEntry, OfficialReferencesTable } from "./types.ts";

/** Date of application of Regulation (EU) No 1257/2012 (Art. 18(2), (6)). */
export const UNITARY_PATENT_FROM = "2023-06-01";

/** Date from which unitary effect extends to Romania, the 18th participating Member State. */
export const UNITARY_EFFECT_IN_ROMANIA_FROM = "2024-09-01";

/**
 * Entry-into-force dates (`YYYY-MM-DD`) for the EPO extension/validation agreements.
 * An application's European or PCT filing date must be on or after this date to designate the state.
 */
export const EXTENSION_VALIDATION_AGREEMENT_START_DATES: Readonly<Record<string, string>> = {
  BA: "2004-12-01",
  GE: "2024-01-15",
  KH: "2018-03-01",
  LA: "2025-04-01",
  MA: "2015-03-01",
  TN: "2017-12-01",
};

export interface EPMembershipData {
  readonly contractingStates: ReadonlySet<string>;
  readonly extensionAndValidationStates: ReadonlySet<string>;
  readonly unitaryPatentStates: ReadonlySet<string>;
}

function normalizedCivilDate(grantDate: string | undefined): string | undefined {
  if (grantDate === undefined) return undefined;
  const raw = grantDate.trim();
  return isDate(raw) ? raw : undefined;
}

export function officialReferenceEntry(
  table: OfficialReferencesTable | undefined,
  id: string,
): OfficialReferenceEntry | undefined {
  return table?.references.find((r) => r.id === id);
}

/** Builds EPC / extension-validation / UP state membership strictly from `tables/official-references.json`. */
export function buildEPMembership(table: OfficialReferencesTable | undefined): EPMembershipData {
  return {
    contractingStates: new Set(officialReferenceEntry(table, "epc_contracting_states")?.states ?? []),
    extensionAndValidationStates: new Set(
      officialReferenceEntry(table, "epo_extension_validation_states")?.states ?? [],
    ),
    unitaryPatentStates: new Set(officialReferenceEntry(table, "unitary_patent_participation")?.states ?? []),
  };
}

/**
 * Returns `true` when `state` is an EPO extension/validation state eligible for `filingDate`
 * (unspecified/malformed `filingDate` defaults to eligible; valid `YYYY-MM-DD` must be `>= startDate`).
 */
export function isExtensionOrValidationEligible(state: string, filingDate?: string): boolean {
  const code = state.trim().toUpperCase();
  const startDate = Object.prototype.hasOwnProperty.call(EXTENSION_VALIDATION_AGREEMENT_START_DATES, code)
    ? EXTENSION_VALIDATION_AGREEMENT_START_DATES[code]
    : undefined;
  if (startDate === undefined) return false;
  const filing = normalizedCivilDate(filingDate);
  if (filing === undefined) return true;
  return filing >= startDate;
}

/**
 * Returns `true` when unitary effect is possible for `grantDate` (unspecified, malformed, or `>= "2023-06-01"`),
 * and `false` for a valid `YYYY-MM-DD` date strictly before `"2023-06-01"`.
 */
export function allowsUnitaryPatent(grantDate?: string): boolean {
  const date = normalizedCivilDate(grantDate);
  if (date === undefined) return true;
  return date >= UNITARY_PATENT_FROM;
}

/**
 * Returns the Unitary Patent participating states covered for `grantDate`:
 * - valid `grantDate < "2023-06-01"` -> empty set
 * - valid `"2023-06-01" <= grantDate < "2024-09-01"` -> 17 states (excluding `"RO"`)
 * - unspecified or valid `grantDate >= "2024-09-01"` -> all participating states from `official-references.json`
 */
export function unitaryPatentStatesForGrantDate(
  membership: EPMembershipData,
  grantDate?: string,
): Set<string> {
  const date = normalizedCivilDate(grantDate);
  if (date === undefined) return new Set(membership.unitaryPatentStates);
  if (date < UNITARY_PATENT_FROM) return new Set();
  if (date < UNITARY_EFFECT_IN_ROMANIA_FROM) {
    const out = new Set(membership.unitaryPatentStates);
    out.delete("RO");
    return out;
  }
  return new Set(membership.unitaryPatentStates);
}

export function unitaryPatentStates(
  membership: EPMembershipData,
  grantDate?: string,
): Set<string> {
  return unitaryPatentStatesForGrantDate(membership, grantDate);
}

export const EPMembership = {
  unitaryPatentFrom: UNITARY_PATENT_FROM,
  unitaryEffectInRomaniaFrom: UNITARY_EFFECT_IN_ROMANIA_FROM,
  extensionValidationAgreementStartDates: EXTENSION_VALIDATION_AGREEMENT_START_DATES,
  fromTable: buildEPMembership,
  isExtensionOrValidationEligible,
  allowsUnitaryPatent,
  unitaryPatentStates,
  unitaryPatentStatesForGrantDate,
} as const;
