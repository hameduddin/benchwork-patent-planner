// Built-in illustrative example plans so first-time users can explore fees,
// world coverage, filing strategies, grace periods, annotations, and timelines in one click.

import type { PlanAnnotation } from "../engine/index.ts";
import { addMonths, todayVancouver } from "./dates.ts";
import {
  defaultState,
  reconcileEPStatesWithOffices,
  type State,
} from "./state.ts";

export interface ExamplePlanMeta {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
}

export const EXAMPLE_PLANS: readonly ExamplePlanMeta[] = [
  {
    id: "startup-pct",
    label: "Startup PCT (CA, US, EP · Small entity)",
    shortLabel: "Startup PCT (CA, US, EP)",
    description: "Canadian startup PCT via WO.CA with Unitary Patent + GB validation, attorney/translation estimates, and sample notes.",
  },
  {
    id: "prior-disclosure",
    label: "Direct Filing + Prior Disclosure (US, CA, EP)",
    shortLabel: "Prior Disclosure + Grace Periods",
    description: "Direct filing with a disclosure 3 months ago, highlighting US/CA grace periods vs. EP absolute novelty on the timeline.",
  },
  {
    id: "global-ip5",
    label: "Global IP5 + Unitary Patent (US, EP, CN, JP, KR)",
    shortLabel: "Global IP5 + Unitary Patent",
    description: "Standard-entity PCT portfolio across IP5, Unitary Patent, and non-UP states GB, CH, and ES over 20 years.",
  },
  {
    id: "hybrid-direct-pct",
    label: "Hybrid Direct + PCT (US Direct; PCT to CA, EP, JP, AU)",
    shortLabel: "Hybrid Direct + PCT",
    description: "Mixed filing routes in one family: direct US filing paired with PCT national phase into CA, EP, JP, and AU.",
  },
] as const;

function makeSampleNote(id: string, anchor: string, body: string, nowISO: string): PlanAnnotation {
  return {
    id,
    anchor,
    author: "Example",
    visibility: "shared",
    status: "open",
    body,
    createdAt: nowISO,
    updatedAt: nowISO,
    baseRevision: 0,
    revision: 1,
    replies: [],
  };
}

export function buildExampleState(id: string): State | null {
  const today = todayVancouver();
  const nowISO = new Date().toISOString();
  const s = defaultState();
  s.open["map:fees"] = false;
  s.open["map:timeline"] = false;
  s.open.npeExpanded = false;
  s.dlView = "timeline";

  switch (id) {
    case "startup-pct": {
      s.planId = "example_startup_pct";
      s.mode = "fees";
      s.base = "pct";
      s.ro = "WO.CA";
      s.isa = "CA";
      s.offices = ["CA", "US", "EP"];
      s.entity = "small";
      s.epMode = "up_plus_validation";
      s.epStates = ["DE", "FR", "GB"];
      s.years = Array.from({ length: 10 }, (_, i) => i + 1);
      s.attorney = true;
      s.translation = true;
      s.target = "CAD";
      s.priority = { on: true, value: today };
      s.pctFiling = { on: true, value: addMonths(today, 12) };
      s.directFiling = { on: true, value: today };
      s.syncPriority = false;
      s.grant = { on: true, value: addMonths(today, 66) };
      s.annotations = [
        makeSampleNote(
          "ex_note_1",
          "general:plan",
          "Illustrative startup PCT budget through year 10. Toggle attorney or translation estimates in the sidebar to isolate official fees.",
          nowISO,
        ),
        makeSampleNote(
          "ex_note_2",
          "fee:EP",
          "Using Unitary Patent plus GB classic validation. Try switching EP Grant Path in the sidebar to compare Classic Validation.",
          nowISO,
        ),
      ];
      s.open.notesBar = true;
      break;
    }

    case "prior-disclosure": {
      s.planId = "example_prior_disclosure";
      s.mode = "deadlines";
      s.dlView = "timeline";
      s.base = "direct";
      s.offices = ["US", "CA", "EP"];
      s.entity = "small";
      s.epMode = "up";
      s.epStates = ["DE", "FR"];
      s.target = "USD";
      s.directFiling = { on: true, value: addMonths(today, 2) };
      s.syncPriority = true;
      s.priority = { on: false, value: addMonths(today, 2) };
      s.disclosure = { on: true, value: addMonths(today, -3), kind: "existing" };
      s.grant = { on: true, value: addMonths(today, 54) };
      s.annotations = [
        makeSampleNote(
          "ex_note_disc",
          "general:plan",
          "A public disclosure 3 months ago triggers US and CA 12-month grace windows while flagging EP absolute-novelty risk. Drag markers on the timeline to test what-if filing dates.",
          nowISO,
        ),
      ];
      s.open.notesBar = true;
      break;
    }

    case "global-ip5": {
      s.planId = "example_global_ip5";
      s.mode = "fees";
      s.base = "pct";
      s.ro = "WO.US";
      s.isa = "EP";
      s.offices = ["US", "EP", "CN", "JP", "KR"];
      s.entity = "standard";
      s.epMode = "up_plus_validation";
      s.epStates = ["DE", "FR", "GB", "CH", "ES"];
      s.years = Array.from({ length: 20 }, (_, i) => i + 1);
      s.attorney = true;
      s.translation = true;
      s.target = "USD";
      s.priority = { on: true, value: today };
      s.pctFiling = { on: true, value: addMonths(today, 12) };
      s.directFiling = { on: true, value: today };
      s.syncPriority = false;
      s.grant = { on: true, value: addMonths(today, 54) };
      break;
    }

    case "hybrid-direct-pct": {
      s.planId = "example_hybrid_direct_pct";
      s.mode = "fees";
      s.base = "pct";
      s.ro = "WO.US";
      s.isa = "US";
      s.offices = ["US", "CA", "EP", "JP", "AU"];
      s.officeRoutes = { US: "direct" };
      s.officeFiling = { US: today };
      s.entity = "small";
      s.epMode = "classic";
      s.epStates = ["DE", "FR", "GB"];
      s.years = Array.from({ length: 15 }, (_, i) => i + 1);
      s.attorney = true;
      s.translation = true;
      s.target = "CAD";
      s.directFiling = { on: true, value: today };
      s.priority = { on: true, value: today };
      s.pctFiling = { on: true, value: addMonths(today, 12) };
      s.syncPriority = false;
      s.grant = { on: true, value: addMonths(today, 78) };
      break;
    }

    default:
      return null;
  }

  reconcileEPStatesWithOffices(s);
  // Clear hydrated dateSpecs so state helpers rebuild them cleanly from the example's dates.
  delete s.dateSpecs;
  return s;
}
