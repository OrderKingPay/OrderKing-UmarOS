import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import { toast } from "sonner";
import {
  MapPin,
  Crosshair,
  Search,
  Sparkles,
  Check,
  Building2,
  Home as HomeIcon,
  Briefcase,
  X,
  ChevronRight,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { useT } from "@/components/providers";
import { listZones } from "@/lib/server/catalog";
import { useLocationStore, type SelectedLocation } from "@/lib/stores/location";
import { distanceKm } from "@/lib/geo";
import { trackAnalytics } from "@/lib/server/quote";
import { cn } from "@/lib/utils";

export interface MetroHub {
  city: string;
  cityId: string;
  badge: string;
  gradient: string;
  areas: {
    name: string;
    zoneId: string;
    tag: string;
    lat: number;
    lng: number;
  }[];
}

export const POPULAR_METRO_HUBS: MetroHub[] = [
  {
    city: "Delhi NCR",
    cityId: "del",
    badge: "Delhi NCR",
    gradient: "from-orange-500 to-orange-500",
    areas: [
      { name: "Connaught Place", zoneId: "del-cp", tag: "Mughlai, North & South Indian", lat: 28.6315, lng: 77.2167 },
      { name: "Janpath & India Gate", zoneId: "del-cp", tag: "Central Delhi Core", lat: 28.6180, lng: 77.2245 },
      { name: "Karol Bagh", zoneId: "del-cp", tag: "Heritage Kitchens & Sweets", lat: 28.6519, lng: 77.1909 },
      { name: "Hauz Khas", zoneId: "del-cp", tag: "Cafes & Bistro", lat: 28.5494, lng: 77.2001 },
    ],
  },
  {
    city: "Guwahati",
    cityId: "city_guwahati",
    badge: "Assam",
    gradient: "from-[#B85D19] via-[#E85D04] to-[#C2410C]",
    areas: [
      { name: "Paltan Bazar", zoneId: "guwahati_core", tag: "Station & Central Hub", lat: 26.1800, lng: 91.7500 },
      { name: "GS Road / Christian Basti", zoneId: "guwahati_core", tag: "Bistros, Cafes & Bakeries", lat: 26.1550, lng: 91.7700 },
      { name: "Pan Bazar", zoneId: "guwahati_core", tag: "Central Market", lat: 26.1860, lng: 91.7450 },
      { name: "Zoo Road", zoneId: "guwahati_core", tag: "Mughlai, Rolls & Fast Food", lat: 26.1720, lng: 91.7820 },
    ],
  },
  {
    city: "Karimganj / Sribhumi",
    cityId: "city_karimganj",
    badge: "Assam",
    gradient: "from-emerald-500 to-teal-600",
    areas: [
      { name: "Karimganj Town / Station Road", zoneId: "karimganj_core", tag: "Flagship Sribhumi Core", lat: 24.8688, lng: 92.3511 },
      { name: "Silchar Road Bazar", zoneId: "karimganj_core", tag: "Biryani, Thalis & Sweets", lat: 24.8650, lng: 92.3580 },
      { name: "Nilambazar", zoneId: "karimganj_core", tag: "Extended Karimganj Corridor", lat: 24.7560, lng: 92.3490 },
    ],
  },
  {
    city: "Silchar",
    cityId: "city_silchar",
    badge: "Assam",
    gradient: "from-sky-500 to-indigo-600",
    areas: [
      { name: "Silchar Central / Goldighi", zoneId: "silchar_core", tag: "Barak Valley Central Hub", lat: 24.8333, lng: 92.7789 },
      { name: "Tarapur", zoneId: "silchar_core", tag: "Station & Local Kitchens", lat: 24.8240, lng: 92.7680 },
      { name: "Rangirkhari", zoneId: "silchar_core", tag: "South Silchar Zone", lat: 24.8120, lng: 92.7960 },
    ],
  },
];

export function LocationDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { t } = useT();
  const currentLocation = useLocationStore((s) => s.location);
  const setLocation = useLocationStore((s) => s.setLocation);
  const savedAddresses = useLocationStore((s) => s.savedAddresses);
  const selectSavedAddress = useLocationStore((s) => s.selectSavedAddress);

  const { data: zonesData } = useQuery({
    queryKey: ["zones"],
    queryFn: () => listZones(),
    staleTime: 1000 * 60 * 10,
  });

  // Merge live DB service_zones with curated sub-areas so any new DB zone appears automatically
  const liveHubs = useMemo<MetroHub[]>(() => {
    const dbZones = (zonesData?.zones ?? []).filter((z) => z.lat !== 0 || z.lng !== 0);
    if (dbZones.length === 0) return POPULAR_METRO_HUBS;

    const dbZoneIds = new Set(dbZones.map((z) => z.id));
    const hubs: MetroHub[] = POPULAR_METRO_HUBS.map((hub) => {
      const validAreas = hub.areas.filter((a) => dbZoneIds.has(a.zoneId));
      return validAreas.length > 0 ? { ...hub, areas: validAreas } : null;
    }).filter((h): h is MetroHub => h !== null);

    const knownZoneIds = new Set(hubs.flatMap((h) => h.areas.map((a) => a.zoneId)));
    for (const z of dbZones) {
      if (!knownZoneIds.has(z.id)) {
        const existingHub = hubs.find(
          (h) => h.cityId === z.cityId || h.city.toLowerCase() === z.cityName.toLowerCase(),
        );
        const areaEntry = {
          name: z.name,
          zoneId: z.id,
          tag: `${z.cityName} Active Delivery Zone`,
          lat: z.lat,
          lng: z.lng,
        };
        if (existingHub) {
          existingHub.areas.push(areaEntry);
        } else {
          hubs.push({
            city: z.cityName || z.name,
            cityId: z.cityId,
            badge: "Live Zone",
            gradient: "from-orange-500 to-orange-600",
            areas: [areaEntry],
          });
        }
      }
    }
    return hubs.length > 0 ? hubs : POPULAR_METRO_HUBS;
  }, [zonesData?.zones]);

  const [locating, setLocating] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMetroCity, setSelectedMetroCity] = useState<string>(() => {
    const zId = currentLocation?.zoneId;
    const match = POPULAR_METRO_HUBS.find((h) => h.areas.some((a) => a.zoneId === zId));
    return match?.city || "Delhi NCR";
  });

  const pickLocation = (loc: SelectedLocation, isOutsideActiveZones = false) => {
    setLocation(loc);
    void trackAnalytics({
      data: { name: "location_selected", payload: { zoneId: loc.zoneId, cityId: loc.cityId } },
    });
    if (isOutsideActiveZones) {
      toast.warning(
        `GPS set to ${loc.label || loc.cityName}, which is outside active food delivery zones. Switch to an active city hub to order food.`,
      );
    } else {
      toast.success(`Delivery address set to ${loc.label || loc.cityName}`);
    }
    onOpenChange(false);
  };

  const useGeo = async () => {
    if (!navigator.geolocation) {
      toast.error(t("location.geoDenied"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const zones = (zonesData?.zones ?? []).filter((z) => z.lat !== 0 || z.lng !== 0);
        const nearestZone =
          zones.length > 0
            ? [...zones].sort(
                (a, b) =>
                  distanceKm(here, { lat: a.lat, lng: a.lng }) -
                  distanceKm(here, { lat: b.lat, lng: b.lng }),
              )[0]!
            : null;
        const nearestDistKm = nearestZone
          ? distanceKm(here, { lat: nearestZone.lat, lng: nearestZone.lng })
          : Infinity;
        const matchedActiveZone = nearestZone && nearestDistKm <= 45 ? nearestZone : null;

        // 1. Live reverse geocode to real locality and city via BigDataCloud client API
        try {
          const res = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${here.lat}&longitude=${here.lng}&localityLanguage=en`,
          );
          if (res.ok) {
            const geo = await res.json();
            const locality = geo.locality || geo.city || geo.principalSubdivision || "Local Area";
            const city = geo.city || geo.principalSubdivision || "India";
            const state = geo.principalSubdivision || "";
            const country = geo.countryName || "India";
            const label = locality !== city && city ? `${locality}, ${city}` : locality;
            const lineParts = [locality, city, state, country].filter(Boolean);
            const line1 = lineParts.filter((v, i, a) => a.indexOf(v) === i).join(", ");

            setLocating(false);
            pickLocation(
              {
                cityId: matchedActiveZone
                  ? matchedActiveZone.cityId
                  : (geo.city || "in").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8),
                cityName: matchedActiveZone ? matchedActiveZone.cityName : city,
                zoneId: matchedActiveZone
                  ? matchedActiveZone.id
                  : `geo-${locality.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
                zoneName: locality,
                label,
                line1,
                lat: here.lat,
                lng: here.lng,
              },
              !matchedActiveZone && zones.length > 0,
            );
            return;
          }
        } catch {
          // Network issue or offline: fallback to catalog zones or regional centroids
        }

        // 2. Active catalog zone within 45 km
        if (matchedActiveZone) {
          setLocating(false);
          pickLocation({
            cityId: matchedActiveZone.cityId,
            cityName: matchedActiveZone.cityName,
            zoneId: matchedActiveZone.id,
            zoneName: matchedActiveZone.name,
            label: `${matchedActiveZone.name}, ${matchedActiveZone.cityName}`,
            line1: `${matchedActiveZone.name}, ${matchedActiveZone.cityName}`,
            lat: here.lat,
            lng: here.lng,
          });
          return;
        }

        // 3. Regional geographic resolution (flagged if outside active delivery zones)
        let resolvedCity = "Local Area";
        let resolvedZone = "Current Location";
        if (here.lat >= 24.0 && here.lat <= 26.5 && here.lng >= 91.5 && here.lng <= 94.0) {
          resolvedCity = "Assam";
          resolvedZone = "Barak Valley / Assam";
        } else if (here.lat >= 28.3 && here.lat <= 28.9 && here.lng >= 76.8 && here.lng <= 77.5) {
          resolvedCity = "Delhi NCR";
          resolvedZone = "Central Delhi";
        }

        setLocating(false);
        pickLocation(
          {
            cityId: resolvedCity.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8),
            cityName: resolvedCity,
            zoneId: `geo-${resolvedZone.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            zoneName: resolvedZone,
            label: `${resolvedZone}, ${resolvedCity}`,
            line1: `${resolvedZone}, ${resolvedCity}, India`,
            lat: here.lat,
            lng: here.lng,
          },
          true,
        );
      },
      () => {
        setLocating(false);
        toast.info("Using Connaught Place, New Delhi as default delivery zone.");
        pickLocation({
          cityId: "del",
          cityName: "New Delhi",
          zoneId: "del-cp",
          zoneName: "Connaught Place",
          label: "Connaught Place, New Delhi",
          line1: "Inner Circle, Connaught Place, New Delhi",
          lat: 28.6315,
          lng: 77.2167,
        });
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  // Filter active hubs or areas based on search query
  const filteredAreas = useMemo(() => {
    if (!searchQuery.trim()) return null;
    const q = searchQuery.toLowerCase().trim();
    const matches: {
      area: string;
      city: string;
      tag: string;
      cityId: string;
      zoneId: string;
      lat: number;
      lng: number;
    }[] = [];

    for (const hub of liveHubs) {
      for (const a of hub.areas) {
        if (
          a.name.toLowerCase().includes(q) ||
          hub.city.toLowerCase().includes(q) ||
          a.tag.toLowerCase().includes(q)
        ) {
          matches.push({
            area: a.name,
            city: hub.city,
            tag: a.tag,
            cityId: hub.cityId,
            zoneId: a.zoneId,
            lat: a.lat,
            lng: a.lng,
          });
        }
      }
    }
    return matches;
  }, [searchQuery, liveHubs]);

  const activeHub =
    liveHubs.find((h) => h.city === selectedMetroCity) || liveHubs[0]!;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-stone-950/60 backdrop-blur-md transition-all animate-in fade-in duration-200" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-[32px] bg-gradient-to-b from-[#FFFDF9] via-[#FAF6F0] to-[#F5EFEB] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl border-t border-orange-300/40 md:inset-auto md:left-1/2 md:top-1/2 md:w-[32rem] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:border md:border-orange-300/60 select-none">
          {/* Header Bar */}
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-orange-950/10">
            <div className="flex items-center gap-2.5">
              <div className="flex size-10 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-400 to-orange-500 text-slate-950 shadow-[0_4px_14px_rgba(245,158,11,0.35)] border border-orange-200">
                <MapPin className="size-5 text-slate-950" />
              </div>
              <div>
                <Dialog.Title className="text-xl font-black tracking-tight text-gray-950">
                  Select Delivery Location
                </Dialog.Title>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex size-8 items-center justify-center rounded-full bg-stone-200/60 hover:bg-stone-300 text-stone-700 transition active:scale-95 cursor-pointer"
              aria-label="Close dialog"
            >
              <X className="size-4" />
            </button>
          </div>

          <p className="mt-2 text-xs text-stone-600 leading-relaxed font-medium">
            Enter your delivery address to see restaurants delivering to your area.
          </p>

          {/* 1-Tap High-Accuracy GPS Auto-Detect Button */}
          <button
            type="button"
            onClick={() => void useGeo()}
            disabled={locating}
            className="mt-4 flex w-full items-center justify-between rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 px-4 py-3.5 text-white shadow-[0_6px_20px_rgba(5,150,105,0.3)] hover:shadow-[0_8px_25px_rgba(5,150,105,0.4)] transition-all active:scale-[0.98] cursor-pointer border border-emerald-400/50 group"
          >
            <div className="flex items-center gap-3">
              <div className="flex size-9 items-center justify-center rounded-xl bg-white/20 text-white shadow-inner group-hover:rotate-12 transition-transform">
                <Crosshair className={cn("size-5", locating && "animate-spin")} />
              </div>
              <div className="text-left">
                <span className="text-xs sm:text-sm font-black tracking-tight block text-white">
                  {locating ? "Detecting location..." : "Use current location"}
                </span>
                <span className="text-[10px] text-emerald-100 font-semibold block">
                  Finds restaurants near your current location
                </span>
              </div>
            </div>
            <span className="flex size-6 items-center justify-center rounded-full bg-white/20 text-white">
              <ChevronRight className="size-3.5 stroke-[3]" />
            </span>
          </button>

          {/* Live Search Input */}
          <div className="relative mt-3.5">
            <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-stone-400 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search active area (e.g. Connaught Place, Guwahati, Karimganj, Silchar)..."
              className="h-11 rounded-2xl border-orange-300/70 bg-white/90 pl-10 pr-3.5 text-xs font-semibold text-stone-900 shadow-2xs focus:border-orange-500 focus:ring-2 focus:ring-orange-400/50"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {/* Search Results if user is searching */}
          {filteredAreas !== null ? (
            <div className="mt-4 space-y-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-stone-500">
                Matching Locations ({filteredAreas.length})
              </span>
              {filteredAreas.length === 0 ? (
                <div className="rounded-2xl border border-orange-300/80 bg-gradient-to-br from-orange-50/90 via-orange-50/50 to-white p-4 shadow-sm space-y-3.5 animate-in fade-in duration-200">
                  <div className="flex items-start gap-2.5">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/20 text-orange-950 border border-orange-300/60 font-bold">
                      <MapPin className="size-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-black text-orange-950 uppercase tracking-tight">
                        Area not yet serviceable
                      </h4>
                      <p className="text-[11px] text-stone-600 mt-0.5 leading-relaxed">
                        Delivery is not available in{" "}
                        <span className="font-bold text-stone-900 font-mono">"{searchQuery}"</span>{" "}
                        yet. Here are active delivery zones:
                      </p>
                    </div>
                  </div>

                  {/* Nearest Active Culinary Hubs with KM distance */}
                  <div className="space-y-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-orange-950/80 block">
                      Active Delivery Zones
                    </span>
                    {(() => {
                      const pincodeDigits = searchQuery.replace(/\D/g, "");
                      let refLat = currentLocation?.lat ?? 28.6315;
                      let refLng = currentLocation?.lng ?? 77.2167;

                      if (pincodeDigits.length >= 2) {
                        const prefix = pincodeDigits.slice(0, 2);
                        if (prefix === "11") { refLat = 28.6139; refLng = 77.2090; }
                        else if (prefix === "78") { refLat = 26.1445; refLng = 91.7362; }
                      }

                      const allAreas = liveHubs.flatMap((hub) =>
                        hub.areas.map((a) => ({
                          ...a,
                          city: hub.city,
                          cityId: hub.cityId,
                          distanceKm: distanceKm({ lat: refLat, lng: refLng }, { lat: a.lat, lng: a.lng }),
                        })),
                      );

                      // Deduplicate by zoneId keeping closest sub-area
                      const byZone = new Map<string, (typeof allAreas)[number]>();
                      for (const item of allAreas.sort((a, b) => a.distanceKm - b.distanceKm)) {
                        if (!byZone.has(item.zoneId)) byZone.set(item.zoneId, item);
                      }
                      const nearestThree = [...byZone.values()].slice(0, 4);

                      return nearestThree.map((hub) => (
                        <button
                          key={`${hub.cityId}-${hub.zoneId}-${hub.name}`}
                          type="button"
                          onClick={() =>
                            pickLocation({
                              cityId: hub.cityId,
                              cityName: hub.city,
                              zoneId: hub.zoneId,
                              zoneName: hub.name,
                              label: `${hub.name}, ${hub.city}`,
                              line1: `${hub.name}, ${hub.city}`,
                              lat: hub.lat,
                              lng: hub.lng,
                            })
                          }
                          className="flex w-full items-center justify-between rounded-xl border border-orange-300/80 bg-white/95 p-2.5 text-left hover:border-orange-500 hover:bg-orange-100/40 transition shadow-2xs active:scale-[0.99] cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5">
                            <MapPin className="size-4 text-emerald-600 shrink-0" />
                            <div>
                              <p className="text-xs font-black text-gray-950 flex items-center gap-1.5">
                                <span>{hub.name}</span>
                                <span className="text-[10px] font-bold text-orange-900 bg-orange-100/80 px-1.5 py-0.2 rounded-full border border-orange-200">
                                  {hub.distanceKm < 1 ? "<1 km" : `${hub.distanceKm.toFixed(0)} km`}
                                </span>
                              </p>
                              <p className="text-[10px] text-stone-500">{hub.city} · {hub.tag}</p>
                            </div>
                          </div>
                          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-1 rounded-lg border border-emerald-200 shrink-0">
                            Select Zone
                          </span>
                        </button>
                      ));
                    })()}
                  </div>
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                  {filteredAreas.map((m) => (
                    <button
                      key={`${m.cityId}-${m.zoneId}-${m.area}`}
                      type="button"
                      onClick={() =>
                        pickLocation({
                          cityId: m.cityId,
                          cityName: m.city,
                          zoneId: m.zoneId,
                          zoneName: m.area,
                          label: `${m.area}, ${m.city}`,
                          line1: `${m.area}, ${m.city}`,
                          lat: m.lat,
                          lng: m.lng,
                        })
                      }
                      className="flex w-full items-center justify-between rounded-xl border border-orange-200/80 bg-white p-3 text-left hover:border-orange-400 hover:bg-orange-50/60 transition shadow-2xs active:scale-[0.99] cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        <MapPin className="size-4 text-[#E23744] shrink-0" />
                        <div>
                          <p className="text-xs font-black text-gray-950">{m.area}</p>
                          <p className="text-[10.5px] text-stone-500">{m.city} · {m.tag}</p>
                        </div>
                      </div>
                      <ChevronRight className="size-4 text-stone-400" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Saved Addresses Section (if available) */}
              {savedAddresses.length > 0 && (
                <div className="mt-4 space-y-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-stone-500 flex items-center gap-1">
                    <HomeIcon className="size-3 text-orange-700" /> Saved Addresses
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {savedAddresses.slice(0, 2).map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => {
                          selectSavedAddress(a.id);
                          onOpenChange(false);
                          toast.success(`Switched to ${a.title} (${a.area})`);
                        }}
                        className="flex flex-col items-start p-2.5 rounded-xl border border-orange-200/80 bg-white/90 hover:border-orange-400 hover:bg-orange-50/50 transition text-left shadow-2xs active:scale-95 cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 w-full">
                          {a.tag === "HOME" ? (
                            <HomeIcon className="size-3.5 text-orange-700 shrink-0" />
                          ) : (
                            <Briefcase className="size-3.5 text-blue-700 shrink-0" />
                          )}
                          <span className="text-xs font-black text-stone-900 truncate">{a.title}</span>
                          {currentLocation?.addressId === a.id && (
                            <span className="ml-auto size-2 rounded-full bg-emerald-500" />
                          )}
                        </div>
                        <span className="text-[10.5px] text-stone-500 truncate w-full mt-0.5">
                          {a.area}, {a.cityName}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Active Service Cities Carousel Strip */}
              <div className="mt-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-black uppercase tracking-wider text-orange-950/80 flex items-center gap-1">
                    <Sparkles className="size-3 text-orange-600" /> Active Delivery Cities
                  </span>
                  <span className="text-[10px] font-bold text-stone-500">Verified Zones</span>
                </div>

                <div className="flex gap-2 overflow-x-auto pb-1.5 scrollbar-none">
                  {liveHubs.map((hub) => {
                    const isSelected = activeHub.city === hub.city;
                    return (
                      <button
                        key={hub.city}
                        type="button"
                        onClick={() => setSelectedMetroCity(hub.city)}
                        className={cn(
                          "flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black whitespace-nowrap transition-all shadow-2xs shrink-0 select-none cursor-pointer active:scale-95",
                          isSelected
                            ? "bg-gradient-to-r from-orange-600 to-orange-700 text-white border border-orange-500 shadow-[0_2px_8px_rgba(245,158,11,0.35)]"
                            : "bg-white hover:bg-orange-50 text-stone-800 border border-orange-200/80",
                        )}
                      >
                        <span>{hub.city}</span>
                        {isSelected && <Check className="size-3 stroke-[3]" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Areas inside selected Hub */}
              <div className="mt-3 rounded-2xl border border-orange-200/80 bg-white/95 p-3.5 shadow-2xs space-y-2">
                <div className="flex items-center justify-between pb-1 border-b border-stone-100">
                  <span className="text-xs font-black text-stone-900 flex items-center gap-1.5">
                    <Building2 className="size-3.5 text-orange-700" />
                    {activeHub.city} Delivery Zones
                  </span>
                  <span className="text-[9.5px] font-extrabold uppercase tracking-wide text-orange-900 bg-orange-100/80 px-2 py-0.5 rounded-full">
                    {activeHub.badge}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {activeHub.areas.map((area) => {
                    const isCurrent =
                      currentLocation?.zoneId === area.zoneId &&
                      currentLocation?.label?.toLowerCase().includes(area.name.toLowerCase());

                    return (
                      <button
                        key={`${area.zoneId}-${area.name}`}
                        type="button"
                        onClick={() =>
                          pickLocation({
                            cityId: activeHub.cityId,
                            cityName: activeHub.city,
                            zoneId: area.zoneId,
                            zoneName: area.name,
                            label: `${area.name}, ${activeHub.city}`,
                            line1: `${area.name}, ${activeHub.city}`,
                            lat: area.lat,
                            lng: area.lng,
                          })
                        }
                        className={cn(
                          "flex flex-col items-start p-2.5 rounded-xl border text-left transition-all active:scale-[0.98] cursor-pointer shadow-2xs",
                          isCurrent
                            ? "border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500"
                            : "border-stone-200/80 bg-[#FFFDF9] hover:border-orange-400 hover:bg-orange-50/60",
                        )}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="text-xs font-black text-gray-950 truncate">{area.name}</span>
                          {isCurrent ? (
                            <span className="flex items-center gap-1 text-[9px] font-black text-emerald-800 bg-emerald-200/80 px-1.5 py-0.2 rounded-full">
                              Active
                            </span>
                          ) : null}
                        </div>
                        <span className="text-[10px] text-stone-500 font-medium mt-0.5 truncate w-full">
                          {area.tag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
