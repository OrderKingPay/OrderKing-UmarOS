import { describe, it, expect } from "vitest";
import {
  TRUST_TIER_CONFIGS,
  getTrustTier,
  getTrustTierProgression,
  getPoliteFloatingCashMessage,
  RIDER_AFFILIATE_PARTNERS,
} from "../lib/rider/affiliate-ecosystem";

describe("OrderKing Rider App: Benefits Hub & Polite Dynamic Floating Cash", () => {
  describe("1. Dynamic Trust Tier Limits", () => {
    it("scales cash holding limits across operational tiers (₹2,000 to ₹5,000)", () => {
      expect(TRUST_TIER_CONFIGS.BRONZE.floatingCashLimitInr).toBe(2000);
      expect(TRUST_TIER_CONFIGS.SILVER.floatingCashLimitInr).toBe(2500);
      expect(TRUST_TIER_CONFIGS.GOLD.floatingCashLimitInr).toBe(3500);
      expect(TRUST_TIER_CONFIGS.DIAMOND.floatingCashLimitInr).toBe(5000);
    });

    it("evaluates trust tier correctly from lifetime delivery count", () => {
      expect(getTrustTier(0).tier).toBe("BRONZE");
      expect(getTrustTier(45).tier).toBe("BRONZE");
      expect(getTrustTier(50).tier).toBe("SILVER");
      expect(getTrustTier(199).tier).toBe("SILVER");
      expect(getTrustTier(200).tier).toBe("GOLD");
      expect(getTrustTier(499).tier).toBe("GOLD");
      expect(getTrustTier(500).tier).toBe("DIAMOND");
      expect(getTrustTier(1500).tier).toBe("DIAMOND");
    });

    it("calculates accurate tier progression metrics for the rider UI", () => {
      const prog = getTrustTierProgression(30);
      expect(prog.currentTier.tier).toBe("BRONZE");
      expect(prog.nextTier?.tier).toBe("SILVER");
      expect(prog.deliveriesCompleted).toBe(30);
      expect(prog.deliveriesNeededForNextTier).toBe(20);
      expect(prog.progressPercentage).toBe(60);
      expect(prog.nextHeadroomBonusInr).toBe(500);

      const diamond = getTrustTierProgression(750);
      expect(diamond.currentTier.tier).toBe("DIAMOND");
      expect(diamond.nextTier).toBeNull();
      expect(diamond.progressPercentage).toBe(100);
    });
  });

  describe("2. Polite Human-Style Messaging Engine", () => {
    const PUNITIVE_WORDS = [
      "theft",
      "fraud",
      "suspect",
      "criminal",
      "defaulter",
      "cheat",
      "punish",
      "blacklisted",
    ];

    function verifyNoPunitiveLanguage(text: string) {
      const lower = text.toLowerCase();
      for (const word of PUNITIVE_WORDS) {
        expect(lower).not.toContain(word);
      }
    }

    it("generates encouraging, polite message when cash balance is safe", () => {
      const msg = getPoliteFloatingCashMessage({
        currentBalancePaise: 50000, // ₹500
        lifetimeDeliveries: 10,
        riderName: "Rahul Sharma",
      });

      expect(msg.tone).toBe("COMFORTABLE");
      expect(msg.badgeTone).toBe("online");
      expect(msg.headroomInr).toBe(1500);
      expect(msg.headline).toContain("Rahul");
      expect(msg.prepaidOrdersUninterruptedNotice).toContain("active");
      verifyNoPunitiveLanguage(msg.headline + " " + msg.greetingAndStatus + " " + msg.suggestedAction);
    });

    it("generates warm advisory when cash balance reaches 75% soft warning", () => {
      const msg = getPoliteFloatingCashMessage({
        currentBalancePaise: 160000, // ₹1,600 / ₹2,000 = 80%
        lifetimeDeliveries: 20,
        riderName: "Sanjay",
      });

      expect(msg.tone).toBe("SOFT_WARNING");
      expect(msg.headroomInr).toBe(400);
      expect(msg.chaiBreakEncouragement).toContain("RO water");
      verifyNoPunitiveLanguage(msg.headline + " " + msg.greetingAndStatus + " " + msg.suggestedAction);
    });

    it("generates clear, non-punitive message when 100% COD limit is reached", () => {
      const msg = getPoliteFloatingCashMessage({
        currentBalancePaise: 200000, // ₹2,000 / ₹2,000 = 100%
        lifetimeDeliveries: 15,
        riderName: "Amit Patel",
      });

      expect(msg.tone).toBe("LIMIT_REACHED");
      expect(msg.badgeTone).toBe("busy");
      expect(msg.headline).toContain("Amit");
      expect(msg.headline).toContain("COD holding limit");
      expect(msg.suggestedAction).toContain("UPI");
      expect(msg.chaiBreakEncouragement).toContain("Prepaid online deliveries remain active");
      expect(msg.prepaidOrdersUninterruptedNotice).toContain(
        "Prepaid online deliveries remain active and unpaused",
      );
      expect(msg.upiIntentUrl).toContain("upi://pay");
      expect(msg.qrCodeUrl).toContain("data:image/svg+xml");
      verifyNoPunitiveLanguage(msg.headline + " " + msg.greetingAndStatus + " " + msg.suggestedAction);
    });

    it("generates valid NPCI UPI intent URI and QR Code parameters", () => {
      const msg = getPoliteFloatingCashMessage({
        currentBalancePaise: 120000, // ₹1,200
        lifetimeDeliveries: 60, // Silver Partner (₹2,500 limit)
        vpa: "orderking.treasury@okaxis",
      });

      expect(msg.holdingLimitInr).toBe(2500);
      expect(msg.trustTierTitle).toBe("Silver Partner");
      expect(msg.upiIntentUrl).toContain("pa=orderking.treasury%40okaxis");
      expect(msg.upiIntentUrl).toContain("pn=OrderKing%20Treasury");
      expect(msg.upiIntentUrl).toContain("cu=INR");
    });
  });

  describe("3. Rider Benefits & Affiliate Partner Catalog", () => {
    it("keeps affiliate fleet/fuel catalogs empty unless live verified partner programs exist", () => {
      expect(RIDER_AFFILIATE_PARTNERS.evPartners).toHaveLength(0);
      expect(RIDER_AFFILIATE_PARTNERS.fuelPartners).toHaveLength(0);
    });

    it("verifies Code on Social Security 2020 compliance without unverified policy figures", () => {
      const ins = RIDER_AFFILIATE_PARTNERS.insurance;
      expect(ins.statute).toContain("Code on Social Security, 2020");
      expect(ins.accidentalDeathCover).toContain("subject to active enrollment");
      expect(ins.opdPartners).toContain("Fleet Welfare Desk");
    });

    it("specifies Instant Cashout with ₹10 flat fee and scheduled Wednesday payout at ₹0", () => {
      const cashout = RIDER_AFFILIATE_PARTNERS.instantCashout;
      expect(cashout.convenienceFee).toContain("₹10");
      expect(cashout.scheduledSettlement).toContain("₹0 Fee");
      expect(cashout.scheduledSettlement).toContain("Wednesday 14:00 IST");
    });

    it("lists designated rest points with purified water and charging docks", () => {
      const hubs = RIDER_AFFILIATE_PARTNERS.restPoints;
      expect(hubs.length).toBeGreaterThanOrEqual(3);
      for (const hub of hubs) {
        expect(hub.amenities.some((a) => a.toLowerCase().includes("water"))).toBe(true);
        expect(hub.amenities.some((a) => a.toLowerCase().includes("charging"))).toBe(true);
      }
    });
  });
});
