import type { GeoPoint } from "./types.ts";

/** Operational reference origin — public geography. */
export const DEFAULT_ORIGIN: GeoPoint = { lat: 26.1445, lng: 91.7362 };

export const ZONES = [
  "Station Road",
  "Main Road",
  "Court Road",
  "Central Chowk",
  "Airport Road",
  "Bypass Road",
];

export interface OperationalPocket {
  id: string;
  name: string;
  capacityStatus: "OPEN" | "HIGH_DEMAND" | "FULL";
  activeRiderCap: number;
}

export interface OperationalHub {
  id: string;
  name: string;
  city: string;
  pockets: OperationalPocket[];
}

export const OPERATIONAL_HUBS: OperationalHub[] = [
  {
    id: "hub-guwahati-central",
    name: "Guwahati Central Hub",
    city: "Guwahati",
    pockets: [
      { id: "gwy-gsroad", name: "GS Road Pocket", capacityStatus: "HIGH_DEMAND", activeRiderCap: 60 },
      { id: "gwy-dispur", name: "Dispur Capital Pocket", capacityStatus: "OPEN", activeRiderCap: 45 },
      { id: "gwy-sixmile", name: "Six Mile Pocket", capacityStatus: "OPEN", activeRiderCap: 35 },
      { id: "gwy-paltan", name: "Paltan Bazar Pocket", capacityStatus: "OPEN", activeRiderCap: 40 },
    ],
  },
  {
    id: "hub-silchar-central",
    name: "Silchar Central Hub",
    city: "Silchar",
    pockets: [
      { id: "sil-central", name: "Central Point Pocket", capacityStatus: "HIGH_DEMAND", activeRiderCap: 50 },
      { id: "sil-hospital", name: "Hospital Road Pocket", capacityStatus: "OPEN", activeRiderCap: 30 },
      { id: "sil-tarapur", name: "Tarapur Railway Pocket", capacityStatus: "OPEN", activeRiderCap: 25 },
      { id: "sil-rangirkhari", name: "Rangirkhari Pocket", capacityStatus: "HIGH_DEMAND", activeRiderCap: 40 },
    ],
  },
  {
    id: "hub-dibrugarh-central",
    name: "Dibrugarh Central Hub",
    city: "Dibrugarh",
    pockets: [
      { id: "dbg-bazar", name: "New Market Pocket", capacityStatus: "OPEN", activeRiderCap: 30 },
      { id: "dbg-station", name: "Railway Station Pocket", capacityStatus: "OPEN", activeRiderCap: 25 },
      { id: "dbg-medical", name: "AMC Road Pocket", capacityStatus: "HIGH_DEMAND", activeRiderCap: 35 },
    ],
  },
  {
    id: "hub-guwahati-east",
    name: "Guwahati East Hub",
    city: "Guwahati",
    pockets: [
      { id: "gwy-zoo", name: "Zoo Road Pocket", capacityStatus: "HIGH_DEMAND", activeRiderCap: 50 },
      { id: "gwy-chandmari", name: "Chandmari Pocket", capacityStatus: "OPEN", activeRiderCap: 40 },
      { id: "gwy-khanapara", name: "Khanapara Border Pocket", capacityStatus: "OPEN", activeRiderCap: 30 },
    ],
  },
];
