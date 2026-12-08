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
      { id: "gwy-gsroad", name: "GS Road Pocket" },
      { id: "gwy-dispur", name: "Dispur Capital Pocket" },
      { id: "gwy-sixmile", name: "Six Mile Pocket" },
      { id: "gwy-paltan", name: "Paltan Bazar Pocket" },
    ],
  },
  {
    id: "hub-silchar-central",
    name: "Silchar Central Hub",
    city: "Silchar",
    pockets: [
      { id: "sil-central", name: "Central Point Pocket" },
      { id: "sil-hospital", name: "Hospital Road Pocket" },
      { id: "sil-tarapur", name: "Tarapur Railway Pocket" },
      { id: "sil-rangirkhari", name: "Rangirkhari Pocket" },
    ],
  },
  {
    id: "hub-dibrugarh-central",
    name: "Dibrugarh Central Hub",
    city: "Dibrugarh",
    pockets: [
      { id: "dbg-bazar", name: "New Market Pocket" },
      { id: "dbg-station", name: "Railway Station Pocket" },
      { id: "dbg-medical", name: "AMC Road Pocket" },
    ],
  },
  {
    id: "hub-guwahati-east",
    name: "Guwahati East Hub",
    city: "Guwahati",
    pockets: [
      { id: "gwy-zoo", name: "Zoo Road Pocket" },
      { id: "gwy-chandmari", name: "Chandmari Pocket" },
      { id: "gwy-khanapara", name: "Khanapara Border Pocket" },
    ],
  },
];
