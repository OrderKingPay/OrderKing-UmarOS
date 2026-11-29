import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  MapPin,
  Search,
  LocateFixed,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Navigation,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  searchRealPlaces,
  reverseGeocodeReal,
  calculateHaversineDistanceKm,
  calculateDistanceMeters,
  clampCoordinatesWithinRadiusKm,
  type GeoSearchResult,
} from "@/lib/osm-geocoder";

export interface PartnerLocationMapProps {
  pinLat: number | null;
  pinLng: number | null;
  anchorLat?: number | null;
  anchorLng?: number | null;
  lockAnchor?: boolean;
  maxRadiusKm?: number;
  initialZoom?: number;
  onLocationChange: (loc: {
    lat: number;
    lng: number;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    shortName?: string;
    displayName?: string;
    anchorLat?: number;
    anchorLng?: number;
    clamped?: boolean;
    source?: "gps" | "search" | "drag";
  }) => void;
  onResetAnchor?: () => void;
  className?: string;
}

// Web Mercator Slippy Map Mathematics
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

function latLngToTileXY(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const x = ((lng + 180) / 360) * Math.pow(2, zoom);
  const latR = toRad(lat);
  const y = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * Math.pow(2, zoom);
  return { x, y };
}

function tileXYToLatLng(x: number, y: number, zoom: number): { lat: number; lng: number } {
  const lng = (x / Math.pow(2, zoom)) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, zoom);
  const lat = toDeg(Math.atan(Math.sinh(n)));
  return { lat, lng };
}

// Center of India for unpinned framing ONLY
const INDIA_CENTER = { lat: 22.9734, lng: 78.6569, zoom: 5 };

export function PartnerLocationMap({
  pinLat,
  pinLng,
  anchorLat: initialAnchorLat,
  anchorLng: initialAnchorLng,
  lockAnchor = false,
  maxRadiusKm = 1,
  initialZoom = 17,
  onLocationChange,
  onResetAnchor,
  className,
}: PartnerLocationMapProps) {
  const hasPin = pinLat != null && pinLng != null && Number.isFinite(pinLat) && Number.isFinite(pinLng);

  // Map viewport center and zoom state
  const [centerLat, setCenterLat] = useState<number>(hasPin ? pinLat! : INDIA_CENTER.lat);
  const [centerLng, setCenterLng] = useState<number>(hasPin ? pinLng! : INDIA_CENTER.lng);
  const [zoom, setZoom] = useState<number>(hasPin ? initialZoom : INDIA_CENTER.zoom);

  // Anchor coords (the registered GPS/verified baseline for 1km geofence)
  const [anchorLat, setAnchorLat] = useState<number | null>(
    initialAnchorLat != null && Number.isFinite(initialAnchorLat)
      ? initialAnchorLat
      : hasPin
      ? pinLat!
      : null
  );
  const [anchorLng, setAnchorLng] = useState<number | null>(
    initialAnchorLng != null && Number.isFinite(initialAnchorLng)
      ? initialAnchorLng
      : hasPin
      ? pinLng!
      : null
  );

  // Search & Geocoding states
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeoSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [wasClamped, setWasClamped] = useState(false);
  const [reverseAddressNotice, setReverseAddressNotice] = useState<string | null>(null);

  // Viewport DOM dimensions
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 600, height: 400 });

  // Drag interaction state
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, centerLat: 0, centerLng: 0 });
  const latestCenterRef = useRef({ lat: centerLat, lng: centerLng });

  // Keep internal center synced when pinLat/pinLng or anchor change externally
  useEffect(() => {
    if (hasPin) {
      setCenterLat(pinLat!);
      setCenterLng(pinLng!);
      latestCenterRef.current = { lat: pinLat!, lng: pinLng! };
      setZoom((prevZoom) => (prevZoom < 12 ? initialZoom : prevZoom));
      if (lockAnchor && initialAnchorLat != null && initialAnchorLng != null) {
        setAnchorLat(initialAnchorLat);
        setAnchorLng(initialAnchorLng);
      } else if (anchorLat == null || anchorLng == null) {
        setAnchorLat(initialAnchorLat ?? pinLat!);
        setAnchorLng(initialAnchorLng ?? pinLng!);
      }
    } else {
      setCenterLat(INDIA_CENTER.lat);
      setCenterLng(INDIA_CENTER.lng);
      latestCenterRef.current = { lat: INDIA_CENTER.lat, lng: INDIA_CENTER.lng };
      setZoom(INDIA_CENTER.zoom);
      if (!lockAnchor) {
        setAnchorLat(null);
        setAnchorLng(null);
      }
    }
  }, [pinLat, pinLng, hasPin, initialAnchorLat, initialAnchorLng, lockAnchor, initialZoom]);

  // Track container dimensions on resize
  useEffect(() => {
    if (!containerRef.current) return;
    const updateDimensions = () => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        setDimensions({
          width: Math.max(280, Math.round(rect.width)),
          height: Math.max(260, Math.round(rect.height)),
        });
      }
    };
    updateDimensions();
    window.addEventListener("resize", updateDimensions);
    return () => window.removeEventListener("resize", updateDimensions);
  }, []);

  // Debounced search
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await searchRealPlaces(q, 6);
        setSearchResults(res);
        setIsSearchOpen(true);
      } catch {
        setSearchResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Distance calculation
  const distanceMeters =
    hasPin && anchorLat != null && anchorLng != null
      ? calculateDistanceMeters(anchorLat, anchorLng, centerLat, centerLng)
      : 0;

  // Finalize pin location after pan or select
  const finalizePin = useCallback(
    async (
      candidateLat: number,
      candidateLng: number,
      targetAnchorLat?: number,
      targetAnchorLng?: number,
      source: "gps" | "search" | "drag" = "drag"
    ) => {
      const activeAnchorLat = targetAnchorLat ?? anchorLat;
      const activeAnchorLng = targetAnchorLng ?? anchorLng;

      let finalLat = candidateLat;
      let finalLng = candidateLng;
      let clamped = false;

      if (activeAnchorLat != null && activeAnchorLng != null) {
        const res = clampCoordinatesWithinRadiusKm(
          activeAnchorLat,
          activeAnchorLng,
          candidateLat,
          candidateLng,
          maxRadiusKm
        );
        finalLat = res.lat;
        finalLng = res.lng;
        clamped = res.clamped;
      }

      setCenterLat(finalLat);
      setCenterLng(finalLng);
      latestCenterRef.current = { lat: finalLat, lng: finalLng };
      setWasClamped(clamped);

      // Perform reverse geocoding to retrieve readable address
      const geo = await reverseGeocodeReal(finalLat, finalLng);

      onLocationChange({
        lat: finalLat,
        lng: finalLng,
        address: geo?.displayName,
        city: geo?.city,
        state: geo?.state,
        pincode: geo?.pincode,
        shortName: geo?.shortName,
        displayName: geo?.displayName,
        anchorLat: activeAnchorLat ?? finalLat,
        anchorLng: activeAnchorLng ?? finalLng,
        clamped,
        source,
      });

      if (geo?.displayName) {
        setReverseAddressNotice(geo.shortName || geo.displayName);
      }
    },
    [anchorLat, anchorLng, maxRadiusKm, onLocationChange]
  );

  // Pointer drag handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !hasPin) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    isDraggingRef.current = true;
    setMapError(null);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      centerLat,
      centerLng,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;

    const startTile = latLngToTileXY(dragStartRef.current.centerLat, dragStartRef.current.centerLng, zoom);
    const worldX = startTile.x * 256 - dx;
    const worldY = startTile.y * 256 - dy;

    const newCenter = tileXYToLatLng(worldX / 256, worldY / 256, zoom);
    latestCenterRef.current = newCenter;
    setCenterLat(newCenter.lat);
    setCenterLng(newCenter.lng);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    // When drag ends, finalize coords from ref with 1km clamping
    const latest = latestCenterRef.current;
    void finalizePin(latest.lat, latest.lng, undefined, undefined, "drag");
  };

  // Zoom controls
  const handleZoomIn = () => setZoom((z) => Math.min(18, z + 1));
  const handleZoomOut = () => setZoom((z) => Math.max(5, z - 1));

  // "Use Current GPS" handler
  const handleUseCurrentGps = () => {
    setMapError(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setMapError("GPS location detection is not supported in this browser. Search your street or area above.");
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setIsLocating(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const accuracy = Math.round(pos.coords.accuracy || 15);
        setGpsAccuracyMeters(accuracy);

        // If not locked, GPS becomes the fresh 1 km anchor
        if (!lockAnchor || anchorLat == null) {
          setAnchorLat(lat);
          setAnchorLng(lng);
        }

        setZoom(17);
        const targetAnchorLat = lockAnchor && anchorLat != null ? anchorLat : lat;
        const targetAnchorLng = lockAnchor && anchorLng != null ? anchorLng : lng;
        await finalizePin(lat, lng, targetAnchorLat, targetAnchorLng, "gps");
      },
      (err) => {
        setIsLocating(false);
        console.warn("[GPS] Location acquisition failed:", err.message);
        setMapError("Could not access device GPS. Search your street address or area above to place the pin.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  // Handle selecting an autocomplete search result
  const handleSelectPlace = async (place: GeoSearchResult) => {
    setMapError(null);
    setIsSearchOpen(false);
    setSearchQuery("");
    setZoom(17);

    const lat = Number(place.lat.toFixed(6));
    const lng = Number(place.lng.toFixed(6));

    const resolvedAnchorLat = !lockAnchor || anchorLat == null ? lat : anchorLat;
    const resolvedAnchorLng = !lockAnchor || anchorLng == null ? lng : anchorLng;

    if (!lockAnchor || anchorLat == null) {
      setAnchorLat(lat);
      setAnchorLng(lng);
    }

    let finalLat = lat;
    let finalLng = lng;
    let clamped = false;
    if (lockAnchor && resolvedAnchorLat != null && resolvedAnchorLng != null) {
      const clampRes = clampCoordinatesWithinRadiusKm(
        resolvedAnchorLat,
        resolvedAnchorLng,
        lat,
        lng,
        maxRadiusKm
      );
      finalLat = clampRes.lat;
      finalLng = clampRes.lng;
      clamped = clampRes.clamped;
    }

    onLocationChange({
      lat: finalLat,
      lng: finalLng,
      address: place.displayName,
      city: place.city,
      state: place.state,
      pincode: place.pincode,
      shortName: place.shortName,
      displayName: place.displayName,
      anchorLat: resolvedAnchorLat,
      anchorLng: resolvedAnchorLng,
      clamped,
      source: "search",
    });

    setCenterLat(finalLat);
    setCenterLng(finalLng);
    latestCenterRef.current = { lat: finalLat, lng: finalLng };
    setWasClamped(clamped);
    setReverseAddressNotice(place.shortName || place.displayName);
  };

  // Reset Anchor (Onboarding mode)
  const handleReset = () => {
    setAnchorLat(null);
    setAnchorLng(null);
    setCenterLat(INDIA_CENTER.lat);
    setCenterLng(INDIA_CENTER.lng);
    latestCenterRef.current = { lat: INDIA_CENTER.lat, lng: INDIA_CENTER.lng };
    setZoom(INDIA_CENTER.zoom);
    setGpsAccuracyMeters(null);
    setMapError(null);
    setWasClamped(false);
    setReverseAddressNotice(null);
    onResetAnchor?.();
  };

  // Calculate visible raster tiles
  const centerTile = latLngToTileXY(centerLat, centerLng, zoom);
  const centerWorldX = centerTile.x * 256;
  const centerWorldY = centerTile.y * 256;

  const halfW = dimensions.width / 2;
  const halfH = dimensions.height / 2;

  const minTileX = Math.floor((centerWorldX - halfW) / 256);
  const maxTileX = Math.floor((centerWorldX + halfW) / 256);
  const minTileY = Math.floor((centerWorldY - halfH) / 256);
  const maxTileY = Math.floor((centerWorldY + halfH) / 256);

  const maxTilesOnZoom = Math.pow(2, zoom);
  const tiles: Array<{ x: number; y: number; left: number; top: number; key: string }> = [];

  for (let tx = minTileX; tx <= maxTileX; tx++) {
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      if (ty < 0 || ty >= maxTilesOnZoom) continue;
      const normalizedTx = ((tx % maxTilesOnZoom) + maxTilesOnZoom) % maxTilesOnZoom;
      const left = halfW + (tx * 256 - centerWorldX);
      const top = halfH + (ty * 256 - centerWorldY);
      tiles.push({
        x: normalizedTx,
        y: ty,
        left,
        top,
        key: `${zoom}-${normalizedTx}-${ty}`,
      });
    }
  }

  // Calculate SVG 1 km geofence circle center & radius in pixels
  let cxAnchor = halfW;
  let cyAnchor = halfH;
  let radiusPx = 0;

  if (anchorLat != null && anchorLng != null) {
    const aTile = latLngToTileXY(anchorLat, anchorLng, zoom);
    const aWorldX = aTile.x * 256;
    const aWorldY = aTile.y * 256;
    cxAnchor = halfW + (aWorldX - centerWorldX);
    cyAnchor = halfH + (aWorldY - centerWorldY);

    const metersPerPixel = (156543.03392 * Math.cos(toRad(anchorLat))) / Math.pow(2, zoom);
    radiusPx = Math.round((1000 * maxRadiusKm) / metersPerPixel);
  }

  return (
    <div className={cn("space-y-2.5 font-sans", className)}>
      {/* 1. Zomato Exact Search Bar with Autocomplete Dropdown */}
      <div className="relative z-30">
        <div className="relative flex items-center">
          <Search className="absolute left-3.5 size-4 text-gray-400 pointer-events-none" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onFocus={() => {
              if (searchResults.length > 0) setIsSearchOpen(true);
            }}
            placeholder="Search area, landmark, street, or pincode..."
            className="pl-9 pr-24 h-11 bg-white border-gray-300 text-xs sm:text-sm text-gray-900 rounded-xl focus:border-[#E23744] shadow-xs"
          />
          <div className="absolute right-1.5 flex items-center gap-1">
            {isSearching && <Loader2 className="size-4 text-gray-400 animate-spin mr-1" />}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleUseCurrentGps}
              disabled={isLocating}
              className="h-8 px-2.5 text-xs font-semibold border-gray-200 text-gray-700 hover:text-[#E23744] hover:border-rose-200"
            >
              {isLocating ? (
                <Loader2 className="size-3.5 animate-spin mr-1 text-[#E23744]" />
              ) : (
                <LocateFixed className="size-3.5 mr-1 text-[#E23744]" />
              )}
              <span className="hidden sm:inline">Use GPS</span>
            </Button>
          </div>
        </div>

        {/* Autocomplete Dropdown */}
        {isSearchOpen && searchResults.length > 0 && (
          <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl overflow-hidden z-40 max-h-64 overflow-y-auto">
            {searchResults.map((r) => (
              <button
                key={r.placeId}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  void handleSelectPlace(r);
                }}
                className="w-full text-left px-3.5 py-2.5 hover:bg-rose-50/50 border-b border-gray-100 last:border-0 flex items-start gap-2.5 transition"
              >
                <MapPin className="size-4 text-[#E23744] shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-xs text-gray-900 truncate">{r.shortName}</div>
                  <div className="text-[11px] text-gray-500 truncate">{r.displayName}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 2. Interactive Map Viewport */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className={cn(
          "relative w-full h-[360px] sm:h-[400px] rounded-2xl border border-gray-300 bg-gray-100 overflow-hidden select-none shadow-inner",
          hasPin ? "cursor-grab active:cursor-grabbing touch-none" : "cursor-default"
        )}
      >
        {/* Slippy Map Tiles Layer */}
        <div className="absolute inset-0 pointer-events-none">
          {tiles.map((t) => (
            <img
              key={t.key}
              src={`https://tile.openstreetmap.org/${zoom}/${t.x}/${t.y}.png`}
              alt=""
              loading="eager"
              onError={(e) => {
                const target = e.currentTarget;
                if (!target.dataset.fallback) {
                  target.dataset.fallback = "true";
                  target.src = `https://a.basemaps.cartocdn.com/rastertiles/voyager/${zoom}/${t.x}/${t.y}.png`;
                }
              }}
              style={{
                position: "absolute",
                left: `${t.left}px`,
                top: `${t.top}px`,
                width: "256px",
                height: "256px",
              }}
            />
          ))}
        </div>

        {/* SVG Geofence & Anchor Layer */}
        {anchorLat != null && anchorLng != null && radiusPx > 0 && (
          <svg className="absolute inset-0 pointer-events-none w-full h-full overflow-hidden">
            {/* 1 km Geofence Circle */}
            <circle
              cx={cxAnchor}
              cy={cyAnchor}
              r={radiusPx}
              fill="rgba(16, 185, 129, 0.08)"
              stroke="rgba(16, 185, 129, 0.7)"
              strokeWidth="2"
              strokeDasharray="6 4"
            />
            {/* Connecting dashed line from anchor to current pin */}
            {distanceMeters > 20 && (
              <line
                x1={cxAnchor}
                y1={cyAnchor}
                x2={halfW}
                y2={halfH}
                stroke="#E23744"
                strokeWidth="2"
                strokeDasharray="4 3"
              />
            )}
            {/* Registered / GPS Anchor Point */}
            <circle cx={cxAnchor} cy={cyAnchor} r="7" fill="#059669" stroke="#ffffff" strokeWidth="2.5" />
          </svg>
        )}

        {/* Fixed Center Kitchen Pin */}
        {hasPin ? (
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-full pointer-events-none flex flex-col items-center z-20">
            {/* Pulsing ring */}
            <div className="relative">
              <div className="size-10 rounded-full bg-rose-500/25 animate-ping absolute -top-1 -left-1" />
              <div className="size-8 rounded-full bg-[#E23744] text-white flex items-center justify-center shadow-xl border-2 border-white">
                <MapPin className="size-5 fill-white text-[#E23744]" />
              </div>
            </div>
            {/* Pin needle */}
            <div className="w-1.5 h-2 bg-[#E23744] -mt-0.5" />
            <div className="size-2 rounded-full bg-gray-900/50 shadow" />
          </div>
        ) : (
          <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px] flex items-center justify-center p-4 z-20 pointer-events-none">
            <div className="bg-white/95 rounded-2xl p-4 text-center max-w-sm shadow-xl border border-gray-200 pointer-events-auto">
              <Navigation className="size-8 text-[#E23744] mx-auto mb-2" />
              <h4 className="font-bold text-sm text-gray-900">Set Kitchen Location</h4>
              <p className="text-xs text-gray-600 mt-1">
                Search your street address above or tap <strong>Use GPS</strong> to set your outlet entrance pin on the map.
              </p>
              <div className="mt-3 flex gap-2 justify-center">
                <Button
                  type="button"
                  size="sm"
                  onClick={handleUseCurrentGps}
                  disabled={isLocating}
                  className="bg-[#E23744] hover:bg-rose-700 text-white font-bold text-xs cursor-pointer"
                >
                  <LocateFixed className="size-3.5 mr-1" /> Detect GPS
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Top-Left Floating Instructions & Distance Pill */}
        {hasPin && (
          <div className="absolute top-3 left-3 flex flex-col gap-1.5 z-20 max-w-[280px] pointer-events-none">
            <div className="bg-white/90 backdrop-blur-xs rounded-xl px-2.5 py-1.5 border border-gray-200 shadow-xs flex items-center gap-2 text-xs">
              <span className="size-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <span className="font-bold text-gray-900 truncate">
                {distanceMeters === 0 ? "At Registered GPS Pin" : `${distanceMeters} m from Anchor`}
              </span>
              <span className="text-[10px] text-gray-500 font-mono shrink-0">
                (Max {maxRadiusKm * 1000} m)
              </span>
            </div>

            {gpsAccuracyMeters != null && (
              <div className="bg-white/80 backdrop-blur-xs rounded-lg px-2 py-0.5 border border-gray-200 text-[10px] text-gray-600 font-mono self-start">
                GPS Accuracy: ±{gpsAccuracyMeters} m
              </div>
            )}
          </div>
        )}

        {/* Top-Right Floating Controls (Zoom & Reset) */}
        <div className="absolute top-3 right-3 flex flex-col gap-1.5 z-20">
          <div className="flex flex-col bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={handleZoomIn}
              className="p-2 hover:bg-gray-100 text-gray-700 border-b border-gray-100 transition active:bg-gray-200"
              title="Zoom In"
            >
              <ZoomIn className="size-4" />
            </button>
            <button
              type="button"
              onClick={handleZoomOut}
              className="p-2 hover:bg-gray-100 text-gray-700 transition active:bg-gray-200"
              title="Zoom Out"
            >
              <ZoomOut className="size-4" />
            </button>
          </div>

          {!lockAnchor && hasPin && (
            <button
              type="button"
              onClick={handleReset}
              className="p-2 bg-white hover:bg-gray-100 text-gray-700 rounded-xl border border-gray-200 shadow-xs transition"
              title="Reset Area Anchor"
            >
              <RotateCcw className="size-4" />
            </button>
          )}
        </div>

        {/* Bottom Attribution */}
        <div className="absolute bottom-1 right-2 bg-white/70 backdrop-blur-xs rounded px-1.5 py-0.5 text-[9px] text-gray-500 font-mono pointer-events-none z-10">
          © OpenStreetMap contributors
        </div>
      </div>

      {/* 3. Real-Time Feedback & Guidance Banners */}
      {mapError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 flex items-start gap-2">
          <AlertCircle className="size-4 text-rose-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">{mapError}</div>
        </div>
      )}

      {wasClamped && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 flex items-start gap-2">
          <AlertCircle className="size-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-bold">1 km Geofence Limit: </span>
            The pin has been adjusted to the maximum allowed 1 km (1,000 m) perimeter from your registered location. To relocate your restaurant further, search a new area or re-detect GPS.
          </div>
        </div>
      )}

      {/* Bottom Pinned Coordinates Status Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1 pt-1 text-xs">
        <div className="flex items-center gap-2">
          {hasPin ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg font-bold">
              <CheckCircle2 className="size-3.5 text-emerald-600" />
              <span>
                Pinned at {pinLat!.toFixed(5)}, {pinLng!.toFixed(5)}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg font-semibold">
              <AlertCircle className="size-3.5 text-amber-600" />
              <span>Location pin required for delivery dispatch</span>
            </span>
          )}

          {reverseAddressNotice && (
            <span className="text-gray-500 text-[11px] truncate max-w-xs hidden md:inline">
              Near {reverseAddressNotice}
            </span>
          )}
        </div>

        <div className="text-[11px] text-gray-500">
          Tip: Drag the map to place the red pin exactly at your kitchen entrance.
        </div>
      </div>
    </div>
  );
}
