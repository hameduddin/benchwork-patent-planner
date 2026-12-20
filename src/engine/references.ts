// Plain-language official reference labels and URLs. Port of PTFees Interface/OfficialReferences.swift.
// Canonical international links come from `tables/official-references.json` via `officialReferencesFrom()`;
// `REF` holds static fallbacks when no table is provided.

import { officialReferenceEntry } from "./epMembership.ts";
import type { OfficialReferencesTable } from "./types.ts";

const REF = {
  paris_convention: { label: "WIPO Paris Convention Guide", url: "https://www.wipo.int/treaties/en/ip/paris/" },
  pct_guide: { label: "WIPO PCT Applicant's Guide", url: "https://www.wipo.int/pct/en/guide/index.html" },
  wipo_grace_period: { label: "WIPO Grace Period Guide", url: "https://www.wipo.int/scp/en/national_laws/grace_period.pdf" },
  wipo_national_laws: { label: "WIPO National & Regional Patent Laws Database", url: "https://www.wipo.int/en/web/scp/electronic-forum/certain-aspects-of-national-regional-patent-laws-database" },
  epo_guidelines: { label: "EPO Guidelines", url: "https://www.epo.org/en/legal/guidelines-epc" },
  epo_unitary_patent: { label: "EPO Unitary Patent Guide", url: "https://www.epo.org/en/applying/european/unitary/unitary-patent/cost" },
  wipo_priority_restoration_reservations: { label: "WIPO PCT Priority Restoration Reservations", url: "https://www.wipo.int/pct/en/texts/reservations/res_incomp.html" },
} as const;

export function officialReferencesFrom(table: OfficialReferencesTable | undefined) {
  const get = (id: keyof typeof REF) => {
    const e = officialReferenceEntry(table, id);
    return e ? { label: e.label, url: e.url } : REF[id];
  };
  return {
    parisConventionURL: get("paris_convention").url,
    parisConventionLabel: get("paris_convention").label,
    pctGuideURL: get("pct_guide").url,
    pctGuideLabel: get("pct_guide").label,
    wipoGracePeriodURL: get("wipo_grace_period").url,
    wipoGracePeriodLabel: get("wipo_grace_period").label,
    wipoNationalLawsURL: get("wipo_national_laws").url,
    epoGuidelinesURL: get("epo_guidelines").url,
    epoGuidelinesLabel: get("epo_guidelines").label,
    epoUnitaryPatentURL: get("epo_unitary_patent").url,
    epoUnitaryPatentLabel: get("epo_unitary_patent").label,
    wipoPriorityRestorationReservationsURL: get("wipo_priority_restoration_reservations").url,
    wipoPriorityRestorationReservationsLabel: get("wipo_priority_restoration_reservations").label,
  };
}

export const OfficialFeeReferences = {
  parisConventionURL: REF.paris_convention.url,
  parisConventionLabel: REF.paris_convention.label,
  pctGuideURL: REF.pct_guide.url,
  pctGuideLabel: REF.pct_guide.label,
  wipoGracePeriodURL: REF.wipo_grace_period.url,
  wipoGracePeriodLabel: REF.wipo_grace_period.label,
  wipoNationalLawsURL: REF.wipo_national_laws.url,
  epoGuidelinesURL: REF.epo_guidelines.url,
  epoGuidelinesLabel: REF.epo_guidelines.label,
  epoUnitaryPatentURL: REF.epo_unitary_patent.url,
  epoUnitaryPatentLabel: REF.epo_unitary_patent.label,
  wipoPriorityRestorationReservationsURL: REF.wipo_priority_restoration_reservations.url,
  wipoPriorityRestorationReservationsLabel: REF.wipo_priority_restoration_reservations.label,
} as const;

const FEE_SCHEDULE_LABELS: Record<string, string> = {
  "AE": "UAE MoE / ICPR Patent Fees",
  "AP": "ARIPO Harare Protocol Patent Fees",
  "AR": "INPI Argentina Patent Fees",
  "AT": "ÖPA Austria Patent Fees",
  "AU": "IP Australia Patent Fees",
  "BE": "OPRI Belgium Patent Fees",
  "BR": "INPI Brazil Fee Table",
  "CA": "CIPO Patent Fees",
  "CH": "IGE/IPI Swiss Patent Fees",
  "CL": "INAPI Chile Patent Fees",
  "CN": "CNIPA Patent Fee Standards",
  "CO": "SIC Colombia Patent Fees",
  "CZ": "IPO CZ Patent Fees",
  "DE": "DPMA Patent Fees (PatKostG)",
  "DK": "DKPTO Denmark Patent Fees",
  "EA": "EAPO Eurasian Patent Fees",
  "EG": "EGPO Egypt Patent Fees",
  "EP": "EPO Schedule of Fees (OJ EPO)",
  "EP-UP": "EPO Unitary Patent Fees",
  "ES": "OEPM Spanish Patent Fees",
  "FI": "PRH Finland Patent Fees",
  "FR": "INPI France Patent Fees",
  "GB": "UKIPO Patent Forms and Fees",
  "GR": "OBI Greece Patent Fees",
  "HK": "HKIPD Hong Kong Patent Fees",
  "HU": "HIPO Hungary Patent Fees",
  "ID": "DGIP Indonesia Patent Fees",
  "IE": "IPOI Ireland Patent Fees",
  "IL": "ILPO Israel Patent Fees",
  "IN": "IPO India First Schedule Fees",
  "IT": "UIBM Italian Patent Fees",
  "JP": "JPO Schedule of Fees",
  "KR": "KIPO Patent Fees",
  "MA": "OMPIC Morocco Patent Fees",
  "MX": "IMPI Mexico Tariff Schedule",
  "MY": "MyIPO Malaysia Patent Fees",
  "NG": "NIPO Nigeria Patent Fees",
  "NL": "RVO Netherlands Patent Costs",
  "NO": "NIPO Norway Patent Fees",
  "NZ": "IPONZ New Zealand Patent Fees",
  "OA": "OAPI Bangui Agreement Patent Fees",
  "PE": "INDECOPI Peru Patent Fees",
  "PH": "IPOPHL Philippines Patent Fees",
  "PK": "IPO Pakistan Patent Fees",
  "PL": "UPRP Poland Patent Fees",
  "PT": "INPI Portugal Patent Fees",
  "QA": "MOCI Qatar Patent Fees",
  "RO": "OSIM Romania Patent Fees",
  "SA": "SAIP Saudi Patent Fees",
  "SE": "PRV Sweden Patent Fees",
  "SG": "IPOS Singapore Patent Forms & Fees",
  "TH": "DIP Thailand Patent Fees",
  "TR": "TÜRKPATENT Patent Fees",
  "TW": "TIPO Taiwan Patent Fees",
  "UA": "UANIPIO Ukraine Patent Fees",
  "US": "USPTO Fee Schedule",
  "VN": "IP Viet Nam Patent Fees",
  "WO": "WIPO PCT Fee Tables (RO/IB)",
  "WO.IB": "WIPO PCT Fee Tables (RO/IB)",
  "WO.CA": "CIPO PCT Fees (RO/CA)",
  "WO.EP": "EPO PCT Fees (RO/EP)",
  "WO.US": "USPTO PCT Fees (RO/US)",
  "ZA": "CIPC South Africa Patent Fees",
};

const MANUAL_LABELS: Record<string, string> = {
  "AE": "UAE MoE Patent Law & Guide",
  "AP": "ARIPO Harare Protocol Guide",
  "AR": "INPI Argentina Patent Guide",
  "AT": "ÖPA Examination Guidelines",
  "AU": "IP Australia Patent Manual",
  "BE": "OPRI Belgium Patent Guide",
  "BR": "INPI Brazil Patent Guidelines",
  "CA": "CIPO MOPOP",
  "CH": "IGE / IPI Patent Guidelines",
  "CL": "INAPI Chile Patent Guidelines",
  "CN": "CNIPA Guide",
  "CO": "SIC Colombia Patent Guide",
  "CZ": "IPO CZ Patent Guide",
  "DE": "DPMA Patent Guidelines",
  "DK": "DKPTO Patent Guidelines",
  "EA": "EAPO Patent Regulations",
  "EG": "EGPO Egypt Patent Guide",
  "EP": REF.epo_guidelines.label,
  "EP-UP": REF.epo_unitary_patent.label,
  "ES": "OEPM Patent Guidelines",
  "FI": "PRH Finland Patent Guidelines",
  "FR": "INPI France Patent Guidelines",
  "GB": "UKIPO Manual of Patent Practice",
  "GR": "OBI Greece Patent Guide",
  "HK": "HKIPD Examination Guidelines",
  "HU": "HIPO Hungary Patent Guide",
  "ID": "DGIP Indonesia Patent Guide",
  "IE": "IPOI Ireland Patent Guide",
  "IL": "ILPO Patent Guidelines",
  "IN": "IPO India Patent Manual",
  "IT": "UIBM Patent Guidelines",
  "JP": "JPO Examination Guidelines",
  "KR": "KIPO Examination Guidelines",
  "MA": "OMPIC Morocco Patent Guide",
  "MX": "IMPI Patent Guide",
  "MY": "MyIPO Malaysia Patent Guide",
  "NG": "NIPO Nigeria Patent Guide",
  "NL": "RVO Patent Practice Manual",
  "NO": "NIPO Norway Patent Guidelines",
  "NZ": "IPONZ Patent Manual",
  "OA": "OAPI Bangui Agreement Guide",
  "PE": "INDECOPI Peru Patent Guide",
  "PH": "IPOPHL MSEP Patent Manual",
  "PK": "IPO Pakistan Patent Guide",
  "PL": "UPRP Poland Patent Guide",
  "PT": "INPI Portugal Patent Guide",
  "QA": "MOCI Qatar Patent Guide",
  "RO": "OSIM Romania Patent Guide",
  "SA": "SAIP Saudi Patent Guide",
  "SE": "PRV Sweden Patent Guidelines",
  "SG": "IPOS Examination Guidelines",
  "TH": "DIP Thailand Patent Guide",
  "TR": "TÜRKPATENT Patent Guidelines",
  "TW": "TIPO Taiwan Patent Guidelines",
  "UA": "UANIPIO Ukraine Patent Guide",
  "US": "USPTO MPEP",
  "VN": "IP Viet Nam Patent Guide",
  "WO": REF.pct_guide.label,
  "WO.IB": REF.pct_guide.label,
  "WO.CA": REF.pct_guide.label,
  "WO.EP": REF.pct_guide.label,
  "WO.US": REF.pct_guide.label,
  "ZA": "CIPC South Africa Patent Guide",
};

function lookup(map: Record<string, string>, code: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(map, code) ? map[code] : undefined;
}

export function feeScheduleLabel(office: string): string {
  const code = office.trim().toUpperCase();
  const found = lookup(FEE_SCHEDULE_LABELS, code);
  if (found !== undefined) return found;
  return code.length === 0 ? "Official Patent Office Fees" : `${code} Patent Office Fees`;
}

export function renewalLabel(office: string, url?: string): string {
  const code = office.trim().toUpperCase();
  if (code === "EP-UP") return "EPO Unitary Patent Fees";
  if (code === "GB" && url !== undefined && url.toLowerCase().includes("renew-patent")) return "UKIPO Patent Renewals";
  if (
    code === "SG" &&
    url !== undefined &&
    (url.toLowerCase().includes("/renew") || url.toLowerCase().includes("managing-patents"))
  ) {
    return "IPOS Singapore Patent Renewals";
  }
  return feeScheduleLabel(code);
}

export function manualLabel(office: string, manualSource?: string): string {
  const code = office.trim().toUpperCase();
  const raw = manualSource?.trim();
  if (raw !== undefined && raw.length > 0) {
    if (code === "US" && raw.toLowerCase().includes("ptab")) return "USPTO PTAB Trial Guide";
    if (code === "JP" && raw.toLowerCase().includes("trial")) return "JPO Trial & Appeal Manual";
  }
  const found = lookup(MANUAL_LABELS, code);
  if (found !== undefined) return found;
  return code.length === 0 ? "Official Patent Guide" : `${code} Patent Guide`;
}

export function gracePeriodLabel(office: string, url?: string): string {
  if (url !== undefined && url.toLowerCase().includes("wipo.int")) return OfficialFeeReferences.wipoGracePeriodLabel;
  return manualLabel(office);
}
