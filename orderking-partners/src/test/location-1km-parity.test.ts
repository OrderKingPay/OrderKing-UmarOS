import { describe, it, expect } from "vitest";
import {
  calculateHaversineDistanceKm,
  calculateDistanceMeters,
  clampCoordinatesWithinRadiusKm,
  calculateRoadDistanceKm,
  validateOutletPinRelocation,
} from "../lib/osm-geocoder";

describe("Location & 1 km Geofence Parity Standards", () => {
  // Test reference coordinates (Connaught Place, New Delhi)
  const ANCHOR = { lat: 28.6315, lng: 77.2167 };

  describe("Geodetic Haversine Calculations", () => {
    it("returns exactly 0 km for identical coordinates", () => {
      const dist = calculateHaversineDistanceKm(ANCHOR.lat, ANCHOR.lng, ANCHOR.lat, ANCHOR.lng);
      expect(dist).toBe(0);
      expect(calculateDistanceMeters(ANCHOR.lat, ANCHOR.lng, ANCHOR.lat, ANCHOR.lng)).toBe(0);
    });

    it("accurately calculates known geographic distances within 0.5% margin", () => {
      // Point ~500 meters North: latitude offset ~ +0.0045 deg
      const pNorth500m = { lat: ANCHOR.lat + 0.0045, lng: ANCHOR.lng };
      const distKm = calculateHaversineDistanceKm(ANCHOR.lat, ANCHOR.lng, pNorth500m.lat, pNorth500m.lng);
      expect(distKm).toBeGreaterThan(0.48);
      expect(distKm).toBeLessThan(0.52);

      const distM = calculateDistanceMeters(ANCHOR.lat, ANCHOR.lng, pNorth500m.lat, pNorth500m.lng);
      expect(distM).toBeGreaterThanOrEqual(480);
      expect(distM).toBeLessThanOrEqual(520);
    });

    it("calculates realistic road routing buffer (1.28x multiplier)", () => {
      const roadKm = calculateRoadDistanceKm(ANCHOR.lat, ANCHOR.lng, ANCHOR.lat + 0.009, ANCHOR.lng);
      // Straight is ~1.0 km, road should be ~1.3 km
      expect(roadKm).toBeGreaterThan(1.1);
      expect(roadKm).toBeLessThan(1.5);
    });
  });

  describe("1 km Radius Pin Clamping (clampCoordinatesWithinRadiusKm)", () => {
    it("leaves candidate coordinates within 1 km (e.g. 300m) unclamped", () => {
      // 300 meters East: lng offset ~ +0.0031 deg
      const target = { lat: ANCHOR.lat, lng: ANCHOR.lng + 0.0031 };
      const res = clampCoordinatesWithinRadiusKm(ANCHOR.lat, ANCHOR.lng, target.lat, target.lng, 1);

      expect(res.clamped).toBe(false);
      expect(res.lat).toBeCloseTo(target.lat, 4);
      expect(res.lng).toBeCloseTo(target.lng, 4);
      expect(res.distanceKm).toBeLessThan(1.0);
    });

    it("clamps candidate coordinates beyond 1 km (e.g. 2.5 km) cleanly to 1.0 km perimeter", () => {
      // ~2.5 km North-East: lat + 0.016, lng + 0.016
      const target = { lat: ANCHOR.lat + 0.016, lng: ANCHOR.lng + 0.016 };
      const res = clampCoordinatesWithinRadiusKm(ANCHOR.lat, ANCHOR.lng, target.lat, target.lng, 1);

      expect(res.clamped).toBe(true);
      expect(res.distanceKm).toBe(1.0);

      // Verify that the clamped coordinates are strictly within 1 km of the anchor
      const verifyDist = calculateHaversineDistanceKm(ANCHOR.lat, ANCHOR.lng, res.lat, res.lng);
      expect(verifyDist).toBeLessThanOrEqual(1.001);
      expect(verifyDist).toBeGreaterThanOrEqual(0.999);
    });

    it("clamps extreme distant moves (e.g. 10 km, 50 km) along the forward azimuth bearing", () => {
      // 10 km South
      const farTarget = { lat: ANCHOR.lat - 0.09, lng: ANCHOR.lng };
      const res = clampCoordinatesWithinRadiusKm(ANCHOR.lat, ANCHOR.lng, farTarget.lat, farTarget.lng, 1);

      expect(res.clamped).toBe(true);
      expect(res.distanceKm).toBe(1.0);
      expect(res.lat).toBeLessThan(ANCHOR.lat); // Maintained South direction
      expect(res.lng).toBeCloseTo(ANCHOR.lng, 3);

      const distFromAnchor = calculateHaversineDistanceKm(ANCHOR.lat, ANCHOR.lng, res.lat, res.lng);
      expect(distFromAnchor).toBeCloseTo(1.0, 2);
    });

    it("handles invalid or non-finite inputs gracefully without throwing", () => {
      const fallback = clampCoordinatesWithinRadiusKm(NaN, ANCHOR.lng, 28.5, 77.2, 1);
      expect(fallback.clamped).toBe(false);
      expect(fallback.lat).toBe(28.5);

      const fallbackTarget = clampCoordinatesWithinRadiusKm(ANCHOR.lat, ANCHOR.lng, NaN, Infinity, 1);
      expect(fallbackTarget.clamped).toBe(false);
      expect(fallbackTarget.lat).toBe(ANCHOR.lat);
    });
  });

  describe("Server-Side 1 km Verification Contract", () => {
    it("allows unconstrained moves during initial DRAFT onboarding", () => {
      const check = validateOutletPinRelocation({
        verificationStatus: "DRAFT",
        registeredLat: 28.6139,
        registeredLng: 77.209,
        newLat: 12.9716,
        newLng: 77.5946,
      });
      expect(check.allowed).toBe(true);
    });

    it("permits pin fine-tuning within 1 km for VERIFIED restaurants", () => {
      const within1km = validateOutletPinRelocation({
        verificationStatus: "VERIFIED",
        registeredLat: ANCHOR.lat,
        registeredLng: ANCHOR.lng,
        newLat: ANCHOR.lat + 0.005,
        newLng: ANCHOR.lng,
      });
      expect(within1km.allowed).toBe(true);
    });

    it("strictly rejects moves beyond 1 km for VERIFIED or UNDER_REVIEW restaurants", () => {
      const beyond1km = validateOutletPinRelocation({
        verificationStatus: "VERIFIED",
        registeredLat: ANCHOR.lat,
        registeredLng: ANCHOR.lng,
        newLat: ANCHOR.lat + 0.02,
        newLng: ANCHOR.lng,
      });
      expect(beyond1km.allowed).toBe(false);
      expect(beyond1km.reason).toContain("1 km (1,000 m)");
    });
  });
});
