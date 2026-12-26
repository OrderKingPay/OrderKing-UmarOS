// Real OpenStreetMap Nominatim + Photon Geocoding & Haversine Routing Engine (Zero Fake Data)

export interface GeoSearchResult {
  placeId: string;
  displayName: string;
  shortName: string;
  city: string;
  state: string;
  pincode: string;
  lat: number;
  lng: number;
}

export async function searchRealPlaces(query: string, limit = 6): Promise<GeoSearchResult[]> {
  const q = String(query || "").trim();
  if (q.length < 2) return [];

  // 1. Try OpenStreetMap Nominatim with India countrycode filter
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=in&limit=${limit}&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      headers: { "Accept-Language": "en-IN,en;q=0.9" },
    });
    if (res.ok) {
      const rows = (await res.json()) as any[];
      if (Array.isArray(rows) && rows.length > 0) {
        return rows.map((r) => {
          const addr = r.address || {};
          const city = addr.city || addr.town || addr.village || addr.county || addr.state_district || "";
          const state = addr.state || "";
          const pincode = addr.postcode || "";
          const shortName =
            addr.suburb ||
            addr.neighbourhood ||
            addr.road ||
            r.name ||
            String(r.display_name || "").split(",")[0] ||
            city;
          return {
            placeId: String(r.place_id),
            displayName: String(r.display_name || shortName),
            shortName,
            city,
            state,
            pincode,
            lat: Number(r.lat),
            lng: Number(r.lon),
          };
        });
      }
    }
  } catch (err) {
    console.warn("[osm-geocoder] Nominatim forward geocode failed, falling back to Photon:", err);
  }

  // 2. High-reliability fallback: Photon OpenStreetMap geocoding
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=${limit}&lat=22.5&lon=79.0`;
    const res = await fetch(photonUrl, {
      headers: { "Accept-Language": "en" },
    });
    if (res.ok) {
      const data = (await res.json()) as any;
      const features = Array.isArray(data?.features) ? data.features : [];
      if (features.length > 0) {
        return features.map((f: any) => {
          const p = f.properties || {};
          const coords = f.geometry?.coordinates || [0, 0];
          const city = p.city || p.district || p.county || "";
          const state = p.state || "";
          const pincode = p.postcode || "";
          const shortName = [p.housenumber, p.street].filter(Boolean).join(" ") || p.name || city;
          const displayParts = [p.name, p.street, city, state, pincode].filter(Boolean);
          return {
            placeId: String(p.osm_id || `${coords[1]},${coords[0]}`),
            displayName: displayParts.length > 0 ? displayParts.join(", ") : shortName,
            shortName: shortName || String(displayParts[0] || "Location"),
            city,
            state,
            pincode,
            lat: Number(coords[1]),
            lng: Number(coords[0]),
          };
        });
      }
    }
  } catch (err) {
    console.warn("[osm-geocoder] Photon forward geocode failed:", err);
  }

  return [];
}

export async function reverseGeocodeReal(lat: number, lng: number): Promise<GeoSearchResult | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  // 1. Try OpenStreetMap Nominatim reverse geocode
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, {
      headers: { "Accept-Language": "en-IN,en;q=0.9" },
    });
    if (res.ok) {
      const r = (await res.json()) as any;
      if (r && (r.display_name || r.address)) {
        const addr = r.address || {};
        const city = addr.city || addr.town || addr.village || addr.county || addr.state_district || "";
        const state = addr.state || "";
        const pincode = addr.postcode || "";
        const shortName =
          [addr.house_number, addr.road, addr.suburb || addr.neighbourhood]
            .filter(Boolean)
            .join(", ") ||
          r.name ||
          String(r.display_name || "").split(",").slice(0, 2).join(", ") ||
          city;
        return {
          placeId: String(r.place_id || `${lat},${lng}`),
          displayName: String(r.display_name || `${shortName}, ${city}`),
          shortName,
          city,
          state,
          pincode,
          lat: Number(r.lat ?? lat),
          lng: Number(r.lon ?? lng),
        };
      }
    }
  } catch (err) {
    console.warn("[osm-geocoder] Nominatim reverse geocode failed, falling back to BigDataCloud:", err);
  }

  // 2. High-reliability fallback: BigDataCloud Reverse Geocoding
  try {
    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`;
    const res = await fetch(bdcUrl);
    if (res.ok) {
      const r = (await res.json()) as any;
      if (r && (r.city || r.locality || r.countryName)) {
        const city = r.city || r.locality || "";
        const state = r.principalSubdivision || "";
        const pincode = r.postcode || "";
        const shortName = r.locality || city || "Current Location";
        const displayName = [shortName, city !== shortName ? city : null, state, pincode]
          .filter(Boolean)
          .join(", ");
        return {
          placeId: `bdc-${lat.toFixed(5)},${lng.toFixed(5)}`,
          displayName: displayName || shortName,
          shortName,
          city,
          state,
          pincode,
          lat,
          lng,
        };
      }
    }
  } catch (err) {
    console.warn("[osm-geocoder] BigDataCloud reverse geocode failed:", err);
  }

  return null;
}

export function calculateHaversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  if (lat1 === lat2 && lng1 === lng2) return 0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  return Math.round(calculateHaversineDistanceKm(lat1, lng1, lat2, lng2) * 1000);
}

export function clampCoordinatesWithinRadiusKm(
  anchorLat: number,
  anchorLng: number,
  targetLat: number,
  targetLng: number,
  maxRadiusKm = 1
): { lat: number; lng: number; distanceKm: number; clamped: boolean } {
  if (!Number.isFinite(anchorLat) || !Number.isFinite(anchorLng)) {
    return { lat: targetLat, lng: targetLng, distanceKm: 0, clamped: false };
  }
  if (!Number.isFinite(targetLat) || !Number.isFinite(targetLng)) {
    return { lat: anchorLat, lng: anchorLng, distanceKm: 0, clamped: false };
  }

  const dist = calculateHaversineDistanceKm(anchorLat, anchorLng, targetLat, targetLng);
  if (dist <= maxRadiusKm) {
    return {
      lat: Number(targetLat.toFixed(6)),
      lng: Number(targetLng.toFixed(6)),
      distanceKm: Number(dist.toFixed(3)),
      clamped: false,
    };
  }

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const R = 6371;

  const φ1 = toRad(anchorLat);
  const λ1 = toRad(anchorLng);
  const φ2 = toRad(targetLat);
  const λ2 = toRad(targetLng);
  const Δλ = λ2 - λ1;

  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  const θ = Math.atan2(y, x);

  const δ = maxRadiusKm / R;

  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const clampedLatRad = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const yLng = Math.sin(θ) * Math.sin(δ) * Math.cos(φ1);
  const xLng = Math.cos(δ) - Math.sin(φ1) * Math.sin(clampedLatRad);
  const clampedLngRad = λ1 + Math.atan2(yLng, xLng);

  let clampedLat = toDeg(clampedLatRad);
  let clampedLng = toDeg(clampedLngRad);
  clampedLng = ((clampedLng + 540) % 360) - 180;

  return {
    lat: Number(clampedLat.toFixed(6)),
    lng: Number(clampedLng.toFixed(6)),
    distanceKm: maxRadiusKm,
    clamped: true,
  };
}

export function calculateRoadDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const straightKm = calculateHaversineDistanceKm(lat1, lon1, lat2, lon2);
  return Math.max(0.2, Math.round(straightKm * 1.28 * 10) / 10);
}

export function validateOutletPinRelocation(params: {
  verificationStatus: string | null | undefined;
  registeredLat: number | null | undefined;
  registeredLng: number | null | undefined;
  newLat: number | null | undefined;
  newLng: number | null | undefined;
  maxRadiusKm?: number;
}): { allowed: boolean; distanceKm?: number; reason?: string } {
  const maxRadiusKm = params.maxRadiusKm ?? 1.0;
  if (
    params.newLat == null ||
    params.newLng == null ||
    !Number.isFinite(Number(params.newLat)) ||
    !Number.isFinite(Number(params.newLng))
  ) {
    return { allowed: true };
  }
  const status = String(params.verificationStatus || "").toUpperCase();
  if (
    (status === "UNDER_REVIEW" || status === "VERIFIED") &&
    params.registeredLat != null &&
    params.registeredLng != null &&
    Number.isFinite(Number(params.registeredLat)) &&
    Number.isFinite(Number(params.registeredLng))
  ) {
    const distanceKm = calculateHaversineDistanceKm(
      Number(params.registeredLat),
      Number(params.registeredLng),
      Number(params.newLat),
      Number(params.newLng)
    );
    if (distanceKm > maxRadiusKm) {
      return {
        allowed: false,
        distanceKm,
        reason: `Map pin can only be adjusted within ${maxRadiusKm} km (${Math.round(maxRadiusKm * 1000).toLocaleString("en-IN")} m) of your registered outlet location. For relocation beyond ${maxRadiusKm} km, contact Partner Support (partners@orderkingpay.com).`,
      };
    }
    return { allowed: true, distanceKm };
  }
  return { allowed: true };
}
