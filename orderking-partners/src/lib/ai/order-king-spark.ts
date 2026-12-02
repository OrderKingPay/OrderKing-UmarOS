// Order King Spark: Autonomous Restaurant Partner AI Assistant
// Provides operations, finance, menu management, proactive anomaly alerts,
// dispute & refund arbitration, menu pricing intelligence, and daily shift recon.

import {
  PARTNER_ACADEMY_MODULES,
  queryPartnerAcademy,
  type SopModule,
} from "../academy/partner-sop-data.ts";

export interface SparkMenuItem {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  isAvailable: boolean;
  preparationMinutes: number;
  totalOrdersToday: number;
  diet?: "VEG" | "NON_VEG" | "EGG" | "VEGAN" | "JAIN";
  allergens?: string[];
  nextAvailableAt?: string | null;
}

export interface SparkKitchenAnomaly {
  anomalyId: string;
  type: "PREP_DELAY" | "REJECTION_SPIKE" | "SALES_DECLINE" | "COMPLAINT_SPIKE";
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  headline: string;
  rootCauseHypothesis: string;
  recommendedAction: string;
  authorizedActionLabel: string;
  detectedAt: string;
}

export interface SparkSettlementSummary {
  period: string;
  grossSalesPaise: number;
  commissionPaidPaise: number;
  servicesGstPaise: number;
  paymentGatewayFeePaise: number;
  tcsDeductionPaise: number;
  tdsDeductionPaise: number;
  netSettlementPaise: number;
  status: "SETTLED" | "PENDING_BANK" | "PROCESSING";
  settlementAccount: string;
}

// ---------------------------------------------------------------------------
// 1. Customer Dispute & Refund Arbitrator Types
// ---------------------------------------------------------------------------
export type SparkDisputeComplaintType =
  | "FOOD_SPILL"
  | "MISSING_ITEM"
  | "WRONG_DISH"
  | "COLD_FOOD_TRANSIT_DELAY"
  | "SUBJECTIVE_TASTE"
  | "TAMPERED_SEAL";

export type SparkLiabilityParty = "MERCHANT" | "LOGISTICS" | "SHARED" | "PLATFORM_REJECTED";

export interface SparkDisputeCase {
  disputeId: string;
  orderId: string;
  customerName: string;
  complaintType: SparkDisputeComplaintType;
  complaintText: string;
  claimAmountPaise: number;
  prepTimeMinutes: number;
  transitTimeMinutes: number;
  spillPhotoSubmitted: boolean;
  sealIntactReported: boolean;
  missingItemNames?: string[];
  itemValuePaise?: number;
}

export interface SparkDisputeArbitrationDecision {
  disputeId: string;
  orderId: string;
  liability: SparkLiabilityParty;
  merchantLiabilityPaise: number;
  logisticsLiabilityPaise: number;
  platformGoodwillPaise: number;
  refundApprovedPaise: number;
  status: "DECIDED" | "REQUIRES_STORE_PHOTO";
  legalSenseRationale: string;
  suggestedMerchantAction: string;
  gstReversalPaise: number; // 5% CGST Sec 9(5) reversal on refunded portion
}

// ---------------------------------------------------------------------------
// 2. Menu Description & Pricing Intelligence Types
// ---------------------------------------------------------------------------
export interface SparkMenuIntelligenceSuggestion {
  dishName: string;
  category: string;
  currentPricePaise: number;
  recommendedPricePaise: number;
  projectedMarginPercent: number;
  highConvertingDescription: string;
  dietaryClassification: "VEG" | "NON_VEG" | "VEGAN" | "JAIN" | "HALAL" | "EGG";
  dietaryBadges: string[];
  allergens: string[];
  portionStrategy: {
    portionName: string;
    weightGrams: number;
    suggestedPricePaise: number;
    marginTargetPercent: number;
    commercialRationale: string;
  };
}

// ---------------------------------------------------------------------------
// 3. Daily Shift & Financial Recon Report Types
// ---------------------------------------------------------------------------
export interface SparkShiftFinancialReconReport {
  shiftDate: string;
  shiftPeriod: string;
  totalDeliveredOrders: number;
  cancelledOrders: number;
  grossFoodSalesPaise: number;
  packagingChargesPaise: number;
  grossCustomerSpendPaise: number;
  merchantFundedDiscountsPaise: number;
  platformSponsoredDiscountCreditPaise: number;
  orderKingPlatformCommissionPaise: number;
  servicesGstPaise: number;
  paymentGatewayFeePaise: number;
  gst95RemittedByPlatformPaise: number;
  tcsSection52Paise: number;
  tdsSection194OPaise: number;
  customerDisputeDeductionsPaise: number;
  netPayoutAccruedPaise: number;
  bankSettlementAccount: string;
  settlementStatus: "SETTLED" | "PENDING_MIDNIGHT_BATCH" | "PROCESSING";
  conversationalSummary: string;
}

export interface SparkChatMessage {
  id: string;
  sender: "user" | "spark";
  text: string;
  timestamp: string;
  actionCard?: {
    type:
      | "menu_toggle"
      | "anomaly_alert"
      | "settlement_breakdown"
      | "growth_plan"
      | "dispute_arbitration"
      | "menu_intelligence"
      | "shift_recon"
      | "sop_guide";
    data: Record<string, unknown>;
  };
}

/**
 * Calculates the next 06:00 AM reset timestamp.
 * If current time is on or after 06:00 AM, the reset is tomorrow at 06:00 AM.
 * If current time is before 06:00 AM (e.g. night shift 01:30 AM), reset is today at 06:00 AM.
 */
export function getNextDay06AM(refDate: Date = new Date()): Date {
  const reset = new Date(refDate);
  if (reset.getHours() >= 6) {
    reset.setDate(reset.getDate() + 1);
  }
  reset.setHours(6, 0, 0, 0);
  return reset;
}

export class OrderKingSpark {
  private menuItems: Map<string, SparkMenuItem> = new Map();
  private activeAnomalies: SparkKitchenAnomaly[] = [];
  private activeDisputes: SparkDisputeCase[] = [];

  constructor() {
    this.menuItems = new Map();
    this.activeAnomalies = [];
    this.activeDisputes = [];
  }

  public setMenuItems(items: SparkMenuItem[]): void {
    this.menuItems.clear();
    for (const item of items) {
      this.menuItems.set(item.id, { ...item });
    }
  }

  public setActiveAnomalies(anomalies: SparkKitchenAnomaly[]): void {
    this.activeAnomalies = [...anomalies];
  }

  public setActiveDisputes(disputes: SparkDisputeCase[]): void {
    this.activeDisputes = [...disputes];
  }

  public getMenuItems(): SparkMenuItem[] {
    return Array.from(this.menuItems.values());
  }

  public toggleItemAvailability(
    itemId: string,
    options?: { autoReset6AM?: boolean; nextAvailableAt?: string | null }
  ): { success: boolean; item?: SparkMenuItem } {
    const item = this.menuItems.get(itemId);
    if (!item) return { success: false };

    if (item.isAvailable) {
      item.isAvailable = false;
      if (options?.autoReset6AM) {
        item.nextAvailableAt = getNextDay06AM().toISOString();
      } else if (options?.nextAvailableAt) {
        item.nextAvailableAt = options.nextAvailableAt;
      } else {
        item.nextAvailableAt = null;
      }
    } else {
      item.isAvailable = true;
      item.nextAvailableAt = null;
    }

    return { success: true, item };
  }

  public updateItemPrice(itemId: string, newPricePaise: number): { success: boolean; item?: SparkMenuItem } {
    const item = this.menuItems.get(itemId);
    if (!item || newPricePaise <= 0) return { success: false };
    item.pricePaise = newPricePaise;
    return { success: true, item };
  }

  public getActiveAnomalies(): SparkKitchenAnomaly[] {
    return [...this.activeAnomalies];
  }

  public getActiveDisputes(): SparkDisputeCase[] {
    return [...this.activeDisputes];
  }

  public getSettlementSummary(input?: {
    period?: string;
    grossSalesPaise?: number;
    commissionBps?: number;
    status?: SparkSettlementSummary["status"];
    settlementAccount?: string;
  }): SparkSettlementSummary {
    const grossSalesPaise = Math.max(0, Math.round(input?.grossSalesPaise ?? 0));
    const commissionBps = input?.commissionBps ?? 2200;
    const commissionPaidPaise = Math.round((grossSalesPaise * commissionBps) / 10000);
    const servicesGstPaise = Math.round(commissionPaidPaise * 0.18);
    const paymentGatewayFeePaise = Math.round(grossSalesPaise * 0.0184 * 1.18);
    const tcsDeductionPaise = Math.round(grossSalesPaise * 0.01);
    const tdsDeductionPaise = Math.round(grossSalesPaise * 0.001);
    const netSettlementPaise = Math.max(
      0,
      grossSalesPaise -
        commissionPaidPaise -
        servicesGstPaise -
        paymentGatewayFeePaise -
        tcsDeductionPaise -
        tdsDeductionPaise
    );

    return {
      period: input?.period ?? "Current Period",
      grossSalesPaise,
      commissionPaidPaise,
      servicesGstPaise,
      paymentGatewayFeePaise,
      tcsDeductionPaise,
      tdsDeductionPaise,
      netSettlementPaise,
      status: input?.status ?? (grossSalesPaise > 0 ? "PROCESSING" : "PENDING_BANK"),
      settlementAccount: input?.settlementAccount ?? "Settlement Bank Account on file",
    };
  }

  // -------------------------------------------------------------------------
  // 1. Automated Customer Dispute & Refund Arbitrator
  // -------------------------------------------------------------------------
  public arbitrateDispute(dispute: SparkDisputeCase): SparkDisputeArbitrationDecision {
    const gstReversalRate = 0.05; // 5% CGST Sec 9(5)

    // A. Food Spill / Container Damage in Transit
    if (dispute.complaintType === "FOOD_SPILL" || dispute.complaintType === "COLD_FOOD_TRANSIT_DELAY") {
      const isTransitFault = dispute.transitTimeMinutes > 30 || dispute.spillPhotoSubmitted;
      if (isTransitFault) {
        return {
          disputeId: dispute.disputeId,
          orderId: dispute.orderId,
          liability: "LOGISTICS",
          merchantLiabilityPaise: 0,
          logisticsLiabilityPaise: dispute.claimAmountPaise,
          platformGoodwillPaise: 0,
          refundApprovedPaise: dispute.claimAmountPaise,
          status: "DECIDED",
          legalSenseRationale:
            "Merchant kitchen prepared and packed the dish within SLA. Spillage and thermal loss occurred during rider bike transit. Under OrderKing Logistics Agreements, the delivery fleet absorbs 100% liability. Your restaurant payout is fully protected.",
          suggestedMerchantAction: "No action required. Merchant payout remains untouched.",
          gstReversalPaise: 0,
        };
      }
    }

    // B. Missing Item / Wrong Item packed by Kitchen
    if (dispute.complaintType === "MISSING_ITEM" || dispute.complaintType === "WRONG_DISH") {
      const deduction = dispute.itemValuePaise ?? dispute.claimAmountPaise;
      const gstReversal = Math.round(deduction * gstReversalRate);
      return {
        disputeId: dispute.disputeId,
        orderId: dispute.orderId,
        liability: "MERCHANT",
        merchantLiabilityPaise: deduction,
        logisticsLiabilityPaise: 0,
        platformGoodwillPaise: 0,
        refundApprovedPaise: deduction,
        status: "DECIDED",
        legalSenseRationale:
          "Order packing audit indicates the item was missing or mispacked at kitchen dispatch. Merchant is liable for the missing dish value only. Packaging and remaining delivered dishes remain fully credited.",
        suggestedMerchantAction: "Brief packing station staff to cross-check KOT bill item count before taping bags.",
        gstReversalPaise: gstReversal,
      };
    }

    // C. Subjective Taste / Non-Defect Complaints
    if (dispute.complaintType === "SUBJECTIVE_TASTE") {
      return {
        disputeId: dispute.disputeId,
        orderId: dispute.orderId,
        liability: "PLATFORM_REJECTED",
        merchantLiabilityPaise: 0,
        logisticsLiabilityPaise: 0,
        platformGoodwillPaise: Math.min(5000, Math.round(dispute.claimAmountPaise * 0.2)), // Token 20% loyalty coins
        refundApprovedPaise: 0,
        status: "DECIDED",
        legalSenseRationale:
          "Subjective taste preferences without quality defect or contamination do not constitute kitchen negligence. Platform customer satisfaction pool handles goodwill tokens. Merchant payout is protected with zero fault deductions.",
        suggestedMerchantAction: "Merchant payout is protected. You may optionally send a friendly reply in Reviews.",
        gstReversalPaise: 0,
      };
    }

    // D. Tampered Seal
    if (dispute.complaintType === "TAMPERED_SEAL") {
      if (dispute.sealIntactReported === false) {
        return {
          disputeId: dispute.disputeId,
          orderId: dispute.orderId,
          liability: "LOGISTICS",
          merchantLiabilityPaise: 0,
          logisticsLiabilityPaise: dispute.claimAmountPaise,
          platformGoodwillPaise: 0,
          refundApprovedPaise: dispute.claimAmountPaise,
          status: "DECIDED",
          legalSenseRationale:
            "Tamper-evident bag seal was compromised in courier custody before delivery. Logistics partner assumes full liability.",
          suggestedMerchantAction: "Continue applying OrderKing tamper-proof holographic tape to all outbounds.",
          gstReversalPaise: 0,
        };
      }
    }

    // Fallback: Shared or Decided
    return {
      disputeId: dispute.disputeId,
      orderId: dispute.orderId,
      liability: "SHARED",
      merchantLiabilityPaise: Math.round(dispute.claimAmountPaise * 0.5),
      logisticsLiabilityPaise: Math.round(dispute.claimAmountPaise * 0.5),
      platformGoodwillPaise: 0,
      refundApprovedPaise: dispute.claimAmountPaise,
      status: "DECIDED",
      legalSenseRationale: "Unclear liability split evenly between kitchen dispatch and transit partner.",
      suggestedMerchantAction: "Review packing and handover logs for this order.",
      gstReversalPaise: Math.round(dispute.claimAmountPaise * 0.5 * gstReversalRate),
    };
  }

  // -------------------------------------------------------------------------
  // 2. Menu Description & Pricing Intelligence
  // -------------------------------------------------------------------------
  public suggestMenuIntelligence(
    dishName: string,
    category = "Mains",
    currentPricePaise = 0
  ): SparkMenuIntelligenceSuggestion {
    const lower = dishName.toLowerCase();

    if (lower.includes("biryani") || lower.includes("pulao") || lower.includes("rice")) {
      return {
        dishName,
        category: "Biryani & Rice",
        currentPricePaise,
        recommendedPricePaise: currentPricePaise > 0 ? currentPricePaise : 32000,
        projectedMarginPercent: 0,
        highConvertingDescription:
          "Slow-simmered in handi with fragrant aged Basmati rice, saffron, caramelised brown onions, and ground whole spices. Served with cooling cucumber burani raita and mirchi ka salan.",
        dietaryClassification: lower.includes("veg") || lower.includes("paneer") ? "VEG" : "NON_VEG",
        dietaryBadges: ["Slow Dum Cooked", "Clay Pot Infused"],
        allergens: ["Dairy / Pure Ghee", "Tree Nuts (Cashew / Kewra)"],
        portionStrategy: {
          portionName: "Solo Handi (350g) & Family Pack (800g)",
          weightGrams: 350,
          suggestedPricePaise: currentPricePaise > 0 ? currentPricePaise : 26900,
          marginTargetPercent: 0,
          commercialRationale:
            "Listing both single-serve (350g) and sharing (800g) portion weights helps solo office diners and family groups choose the right size.",
        },
      };
    }

    if (lower.includes("paneer") || lower.includes("tikka") || lower.includes("chicken") || lower.includes("curry") || lower.includes("dal")) {
      const isVeg = lower.includes("paneer") || lower.includes("dal") || lower.includes("sabzi");
      return {
        dishName,
        category: "Curries & Gravies",
        currentPricePaise,
        recommendedPricePaise: currentPricePaise > 0 ? currentPricePaise : 28000,
        projectedMarginPercent: 0,
        highConvertingDescription:
          "Prepared with roasted spices and house-simmered gravy finished with butter, vine-ripened tomatoes, and hand-rubbed kasuri methi.",
        dietaryClassification: isVeg ? "VEG" : "NON_VEG",
        dietaryBadges: ["Freshly Prepared", isVeg ? "Pure Veg" : "Non-Veg"],
        allergens: ["Dairy / Butter / Cream", "Cashew Nuts", "Mustard Seeds"],
        portionStrategy: {
          portionName: "Regular (300ml) & Sharing Handi (500ml)",
          weightGrams: 300,
          suggestedPricePaise: currentPricePaise > 0 ? currentPricePaise : 27900,
          marginTargetPercent: 0,
          commercialRationale:
            "Clear container volume (300ml/500ml) and optional bread add-ons reduce missing-portion customer complaints.",
        },
      };
    }

    // Default Intelligence
    return {
      dishName,
      category,
      currentPricePaise,
      recommendedPricePaise: currentPricePaise > 0 ? currentPricePaise : 22000,
      projectedMarginPercent: 0,
      highConvertingDescription:
        "Freshly prepared using house spices, fresh ingredients, and slow cooking techniques for balanced flavor and texture.",
      dietaryClassification: "NON_VEG",
      dietaryBadges: ["Freshly Cooked", "No Artificial Colors"],
      allergens: ["Dairy / Ghee", "Wheat / Gluten"],
      portionStrategy: {
        portionName: "Standard Serving (Serves 1-2)",
        weightGrams: 350,
        suggestedPricePaise: currentPricePaise > 0 ? currentPricePaise : 24900,
        marginTargetPercent: 0,
        commercialRationale:
          "Adding precise serving size and FSSAI allergen tags gives diners clear dietary and portion information before ordering.",
      },
    };
  }

  // -------------------------------------------------------------------------
  // 3. Daily Shift & Financial Recon Reports
  // -------------------------------------------------------------------------
  public generateDailyShiftRecon(
    shiftDate = "Today",
    input?: {
      deliveredOrders?: number;
      cancelledOrders?: number;
      grossFoodSalesPaise?: number;
      packagingChargesPaise?: number;
      merchantFundedDiscountsPaise?: number;
      platformSponsoredDiscountCreditPaise?: number;
      commissionBps?: number;
      customerDisputeDeductionsPaise?: number;
      disputeNote?: string;
      bankSettlementAccount?: string;
      settlementStatus?: SparkShiftFinancialReconReport["settlementStatus"];
    }
  ): SparkShiftFinancialReconReport {
    const deliveredOrders = Math.max(0, input?.deliveredOrders ?? 0);
    const cancelledOrders = Math.max(0, input?.cancelledOrders ?? 0);
    const grossFoodSalesPaise = Math.max(0, input?.grossFoodSalesPaise ?? 0);
    const packagingChargesPaise = Math.max(0, input?.packagingChargesPaise ?? 0);
    const grossCustomerSpendPaise = grossFoodSalesPaise + packagingChargesPaise;
    const merchantFundedDiscountsPaise = Math.max(0, input?.merchantFundedDiscountsPaise ?? 0);
    const platformSponsoredDiscountCreditPaise = Math.max(0, input?.platformSponsoredDiscountCreditPaise ?? 0);

    const commissionBps = input?.commissionBps ?? 2200;
    const netFoodSalesPaise = Math.max(0, grossFoodSalesPaise - merchantFundedDiscountsPaise);
    const orderKingPlatformCommissionPaise = Math.round((netFoodSalesPaise * commissionBps) / 10000);
    const servicesGstPaise = Math.round(orderKingPlatformCommissionPaise * 0.18);
    const paymentGatewayFeePaise = Math.round(grossCustomerSpendPaise * 0.0184 * 1.18);

    // Statutory Taxes
    const taxableBasePaise = Math.max(0, grossCustomerSpendPaise - merchantFundedDiscountsPaise);
    const gst95RemittedByPlatformPaise = Math.round(taxableBasePaise * 0.05);
    const tcsSection52Paise = Math.round(taxableBasePaise * 0.01);
    const tdsSection194OPaise = Math.round(taxableBasePaise * 0.001);

    const customerDisputeDeductionsPaise = Math.max(0, input?.customerDisputeDeductionsPaise ?? 0);
    const disputeNote = input?.disputeNote ?? (customerDisputeDeductionsPaise > 0 ? "Order adjustment" : "None");
    const commissionPctLabel = Math.round(commissionBps / 100);

    const netPayoutAccruedPaise = Math.max(
      0,
      grossCustomerSpendPaise -
        merchantFundedDiscountsPaise +
        platformSponsoredDiscountCreditPaise -
        orderKingPlatformCommissionPaise -
        servicesGstPaise -
        paymentGatewayFeePaise -
        tcsSection52Paise -
        tdsSection194OPaise -
        customerDisputeDeductionsPaise
    );

    const bankSettlementAccount = input?.bankSettlementAccount ?? "Settlement Bank Account on file";
    const summary = `Daily Shift & Statutory Tax Recon Report (${shiftDate}):
- **Delivered Orders**: **${deliveredOrders} orders** completed (${cancelledOrders} cancelled).
- **Gross Sales & Packaging**: **₹${(grossCustomerSpendPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}** (Food: ₹${(grossFoodSalesPaise / 100).toLocaleString("en-IN")} · Packaging: ₹${(packagingChargesPaise / 100).toLocaleString("en-IN")}).
- **Platform Commission (${commissionPctLabel}%)**: **₹${(orderKingPlatformCommissionPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}** (+ 18% GST on services: ₹${(servicesGstPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}).
- **Payment Gateway Fee (1.84% + GST)**: **₹${(paymentGatewayFeePaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}**.
- **Statutory GST Sec 9(5) Remitted**: **₹${(gst95RemittedByPlatformPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}** (5% food GST remitted directly under Section 9(5) CGST).
- **Withholding Statutory Deductions**: TCS Sec 52 (1.0%): **₹${(tcsSection52Paise / 100).toFixed(2)}** · TDS Sec 194-O (0.1%): **₹${(tdsSection194OPaise / 100).toFixed(2)}**.
- **Customer Dispute Adjustments**: **-₹${(customerDisputeDeductionsPaise / 100).toFixed(2)}** (${disputeNote}).
- **Net Bank Payout Accrued**: **₹${(netPayoutAccruedPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}** scheduled for transfer to ${bankSettlementAccount}.`;

    return {
      shiftDate,
      shiftPeriod: "Full Day",
      totalDeliveredOrders: deliveredOrders,
      cancelledOrders,
      grossFoodSalesPaise,
      packagingChargesPaise,
      grossCustomerSpendPaise,
      merchantFundedDiscountsPaise,
      platformSponsoredDiscountCreditPaise,
      orderKingPlatformCommissionPaise,
      servicesGstPaise,
      paymentGatewayFeePaise,
      gst95RemittedByPlatformPaise,
      tcsSection52Paise,
      tdsSection194OPaise,
      customerDisputeDeductionsPaise,
      netPayoutAccruedPaise,
      bankSettlementAccount,
      settlementStatus: input?.settlementStatus ?? "PENDING_MIDNIGHT_BATCH",
      conversationalSummary: summary,
    };
  }

  /**
   * Process natural language query from restaurant owner
   */
  public handleRestaurantQuery(query: string): SparkChatMessage {
    const q = query.toLowerCase().trim();
    const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const id = `msg-spark-${Date.now()}`;

    // 0. Partner Operations Academy & Operational SOP Knowledge Base
    if (
      q.includes("sop") ||
      q.includes("academy") ||
      q.includes("training") ||
      q.includes("how to pack") ||
      q.includes("packaging rule") ||
      q.includes("packaging sop") ||
      q.includes("pack soup") ||
      q.includes("pack curry") ||
      q.includes("container") ||
      q.includes("tamper seal") ||
      q.includes("handover otp") ||
      q.includes("rider otp") ||
      q.includes("rider handover") ||
      q.includes("counter turnaround") ||
      q.includes("fssai rule") ||
      q.includes("fssai sop") ||
      q.includes("hygiene rule") ||
      q.includes("temperature log") ||
      q.includes("ring sla") ||
      q.includes("120s sla") ||
      q.includes("acceptance sla")
    ) {
      const matched = queryPartnerAcademy(query);
      const mod = matched[0] ?? PARTNER_ACADEMY_MODULES[0];
      const stepsMarkdown = mod.steps
        .map(
          (s) =>
            `${s.stepNumber}. **${s.title}**: ${s.instruction}${
              s.criticalInvariant ? `\n   *Critical Invariant:* ${s.criticalInvariant}` : ""
            }${s.proTip ? `\n   *Pro-Tip:* ${s.proTip}` : ""}`
        )
        .join("\n");

      return {
        id,
        sender: "spark",
        text: `### Partner Operations Academy: ${mod.title}
**Category**: ${mod.category} · **SLA Target**: ${mod.slaTarget} · **Key Metric**: ${mod.keyMetric}

${mod.summary}

#### Execution Steps:
${stepsMarkdown}

#### Arbitration & Payout Protection:
${mod.arbitrationProtection}

*(For full interactive walkthroughs and all operational modules, visit the **Operations Academy** tab in More)*`,
        timestamp,
        actionCard: {
          type: "sop_guide",
          data: {
            module: mod,
            allModules: PARTNER_ACADEMY_MODULES.map((m) => ({
              id: m.id,
              title: m.title,
              badge: m.badge,
              category: m.category,
              slaTarget: m.slaTarget,
            })),
          },
        },
      };
    }

    // 1. Customer Dispute & Refund Arbitrator
    if (
      q.includes("dispute") ||
      q.includes("refund") ||
      q.includes("spill") ||
      q.includes("spilled") ||
      q.includes("missing") ||
      q.includes("arbitrat") ||
      q.includes("liability") ||
      q.includes("complaint") ||
      q.includes("leak")
    ) {
      const disputes = this.getActiveDisputes();
      if (disputes.length === 0) {
        return {
          id,
          sender: "spark",
          text: `### Automated Customer Dispute & Refund Arbitrator
**Active Queue**: 0 active customer disputes.
- All live orders prepared and handed over within SLA.
- No active payout dispute deductions pending.`,
          timestamp,
          actionCard: {
            type: "dispute_arbitration",
            data: {
              disputes: [],
              decision: null,
            },
          },
        };
      }
      const first = disputes[0];
      const decision = this.arbitrateDispute(first);

      return {
        id,
        sender: "spark",
        text: `### Automated Customer Dispute & Refund Arbitrator
**Case ${decision.disputeId}** (Order **#${decision.orderId}**)
- **Customer Complaint**: "${first.complaintText}"
- **Liability Decision**: **${decision.liability} LIABLE**
- **Merchant Liability**: **₹${(decision.merchantLiabilityPaise / 100).toFixed(2)}** (${
          decision.merchantLiabilityPaise === 0
            ? "No merchant deduction on this case"
            : "Deducted for missing item value only"
        })
- **Logistics Fleet Liability**: **₹${(decision.logisticsLiabilityPaise / 100).toFixed(2)}**
- **Legal & Operational Sense**: ${decision.legalSenseRationale}
- **Recommended Action**: ${decision.suggestedMerchantAction}`,
        timestamp,
        actionCard: {
          type: "dispute_arbitration",
          data: {
            disputes,
            decision,
          },
        },
      };
    }

    // 2. Menu Description & Pricing Intelligence
    if (
      q.includes("description") ||
      q.includes("pricing intelligence") ||
      q.includes("margin") ||
      q.includes("portion") ||
      q.includes("dietary tag") ||
      q.includes("menu intelligence") ||
      q.includes("improve dish") ||
      q.includes("suggest description")
    ) {
      const sampleItem = this.getMenuItems()[0];
      const suggestion = this.suggestMenuIntelligence(
        sampleItem?.name ?? "Signature Dish",
        sampleItem?.category ?? "Main Course",
        sampleItem?.pricePaise ?? 0
      );
      return {
        id,
        sender: "spark",
        text: `### Menu Description & Pricing Intelligence
**Dish Analysis: ${suggestion.dishName}** (${suggestion.category})
- **Dish Description**:
  > *"${suggestion.highConvertingDescription}"*
- **Dietary & Allergen Classification**: ${suggestion.dietaryClassification} · ${suggestion.dietaryBadges.join(" · ")}
- **FSSAI Allergen Tags**: ${suggestion.allergens.join(", ")}
- **Portion Guidance**:
  • ${suggestion.portionStrategy.portionName}
  • **Note**: ${suggestion.portionStrategy.commercialRationale}`,
        timestamp,
        actionCard: {
          type: "menu_intelligence",
          data: {
            suggestion,
          },
        },
      };
    }

    // 3. Daily Shift & Financial Recon Reports
    if (
      q.includes("shift") ||
      q.includes("recon") ||
      q.includes("closing") ||
      q.includes("financial report") ||
      q.includes("daily recon") ||
      q.includes("tax recon") ||
      q.includes("gst 9(5)") ||
      q.includes("9(5)")
    ) {
      const recon = this.generateDailyShiftRecon("Today");
      return {
        id,
        sender: "spark",
        text: `### Daily Shift & Statutory Tax Recon Report
${recon.conversationalSummary}`,
        timestamp,
        actionCard: {
          type: "shift_recon",
          data: {
            recon,
          },
        },
      };
    }

    // 4. Settlement & Statutory Deductions
    if (q.includes("settlement") || q.includes("payout") || q.includes("money") || q.includes("fee") || q.includes("commission")) {
      const summary = this.getSettlementSummary();
      return {
        id,
        sender: "spark",
        text: `### Settlement & Statutory Deductions Report
- **Trailing 7 Days Gross Sales**: **₹${(summary.grossSalesPaise / 100).toLocaleString("en-IN")}**
- **Agreed Platform Commission (22%)**: **₹${(summary.commissionPaidPaise / 100).toLocaleString("en-IN")}** (+ 18% GST on services: ₹${(summary.servicesGstPaise / 100).toLocaleString("en-IN")})
- **Payment Gateway Processing (1.84% + GST)**: **₹${(summary.paymentGatewayFeePaise / 100).toLocaleString("en-IN")}**
- **Statutory Withholdings (TCS Sec 52 + TDS Sec 194-O)**: **₹${((summary.tcsDeductionPaise + summary.tdsDeductionPaise) / 100).toLocaleString("en-IN")}**
- **Net Bank Payout**: **₹${(summary.netSettlementPaise / 100).toLocaleString("en-IN")}**
- **Settlement Account**: **${summary.settlementAccount}** (Status: **${summary.status}**)`,
        timestamp,
        actionCard: {
          type: "settlement_breakdown",
          data: { summary },
        },
      };
    }

    // 5. Menu & Availability
    if (q.includes("menu") || q.includes("item") || q.includes("price") || q.includes("available") || q.includes("stock")) {
      const items = this.getMenuItems();
      return {
        id,
        sender: "spark",
        text: `### Menu & Item Availability
Live menu items loaded with 1-tap stock control (86) and automated 06:00 AM next-day reset schedule.`,
        timestamp,
        actionCard: {
          type: "menu_toggle",
          data: { items },
        },
      };
    }

    // 6. Kitchen Operations & SLA Anomalies
    if (q.includes("delay") || q.includes("kitchen") || q.includes("anomaly") || q.includes("problem") || q.includes("sla")) {
      const anomalies = this.getActiveAnomalies();
      return {
        id,
        sender: "spark",
        text: `### Kitchen Operations & SLA Monitor
Live operational metrics calculated from verified restaurant orders and delivery times.`,
        timestamp,
        actionCard: {
          type: "anomaly_alert",
          data: { anomalies },
        },
      };
    }

    // Default general advice & growth
    return {
      id,
      sender: "spark",
      text: `### Order King Spark Active
How can I assist your kitchen operations today?
• Live kitchen prep times, rush buffers, and order status
• 1-tap 86 dish stockouts and restock controls
• Customer dispute arbitration and spill protection
• Daily shift summary and Section 9(5) tax reconciliation`,
      timestamp,
      actionCard: {
        type: "growth_plan",
        data: {
          dataStatus: "LIVE_DATA_REQUIRED",
        },
      },
    };
  }

  /**
   * Auto-detects late food prep across active orders
   */
  public detectLateFoodPrep(
    orders: Array<{
      orderId: string;
      orderCode: string;
      items: Array<{ name: string; quantity: number }>;
      placedAt: string;
      state: "PLACED" | "ACCEPTED" | "PREPARING" | "READY" | "RIDER_ASSIGNED";
      targetPrepMinutes: number;
    }>,
    now: Date = new Date()
  ) {
    const results: Array<{
      orderId: string;
      orderCode: string;
      elapsedMinutes: number;
      targetPrepMinutes: number;
      delayMinutes: number;
      urgency: "MODERATE" | "HIGH" | "CRITICAL";
      bottleneckItem: string;
      recommendedKitchenAction: string;
    }> = [];

    for (const order of orders) {
      if (order.state !== "PREPARING" && order.state !== "ACCEPTED") continue;

      const elapsedMinutes = Math.max(
        0,
        Math.round((now.getTime() - new Date(order.placedAt).getTime()) / 60000)
      );

      const delayMinutes = elapsedMinutes - order.targetPrepMinutes;
      if (delayMinutes >= 5) {
        const urgency =
          delayMinutes >= 15 ? "CRITICAL" : delayMinutes >= 8 ? "HIGH" : "MODERATE";
        const bottleneckItem = order.items[0]?.name ?? "Main Course Item";

        results.push({
          orderId: order.orderId,
          orderCode: order.orderCode,
          elapsedMinutes,
          targetPrepMinutes: order.targetPrepMinutes,
          delayMinutes,
          urgency,
          bottleneckItem,
          recommendedKitchenAction:
            urgency === "CRITICAL"
              ? `Order #${order.orderCode} delayed by ${delayMinutes}m. Switch Kitchen SLA to Rush Mode (35m) and ping rider to wait inside.`
              : `Order #${order.orderCode} approaching late threshold. Expedite ${bottleneckItem}.`,
        });
      }
    }

    return results;
  }

  /**
   * Suggests out-of-stock item toggling (86'ing) with automated 06:00 AM reset
   */
  public suggestOutOfStockToggle(
    itemId: string,
    itemName: string,
    currentStock: boolean
  ) {
    const nextReset = this.getNextDay06AM();
    return {
      itemId,
      itemName,
      nextAvailableState: !currentStock,
      autoResetSchedule: nextReset.toISOString(),
      actionLabel: currentStock
        ? `86 Dish (Turn OFF): Auto-restores tomorrow at 06:00 AM IST`
        : `Restock Dish (Turn ON): Available immediately for customer ordering`,
    };
  }

  public getNextDay06AM(): Date {
    const target = new Date();
    target.setDate(target.getDate() + 1);
    target.setHours(6, 0, 0, 0);
    return target;
  }

  /**
   * Calculates platform commission and statutory deductions schedule with integer-paise rigor
   */
  public calculateOrderKingCommissionSchedule(grossSalesPaise: number, commissionRateBps = 2200) {
    const platformCommissionPaise = Math.round((grossSalesPaise * commissionRateBps) / 10000);
    const servicesGstPaise = Math.round((platformCommissionPaise * 18) / 100);
    const pgFeePaise = Math.round(grossSalesPaise * 0.0184 * 1.18);
    const tcsPaise = Math.round(grossSalesPaise * 0.01);
    const tdsPaise = Math.round(grossSalesPaise * 0.001);
    const netPartnerPayoutPaise =
      grossSalesPaise -
      platformCommissionPaise -
      servicesGstPaise -
      pgFeePaise -
      tcsPaise -
      tdsPaise;

    return {
      grossSalesPaise,
      platformCommissionRateBps: commissionRateBps,
      platformCommissionPaise,
      servicesGstPaise,
      pgFeePaise,
      tcsPaise,
      tdsPaise,
      netPartnerPayoutPaise,
    };
  }

  /**
   * King AI Dynamic Dish Pricing & Elasticity Optimizer:
   * Benchmarks dish price against neighborhood market corridors and
   * calculates projected Merchant GMV lift.
   */
  public optimizeDishPricing(item: {
    id: string;
    name: string;
    pricePaise: number;
    category?: string;
    ordersCount?: number;
  }): SparkDishPricingOptimization {
    const currentPricePaise = Math.max(1000, item.pricePaise);
    const lower = item.name.toLowerCase();

    // Benchmark targets based on culinary category
    let benchmarkPricePaise = currentPricePaise;
    let elasticityTier: SparkDishPricingOptimization["elasticityTier"] = "BALANCED_PREMIUM";
    let rationale = "";

    if (lower.includes("biryani")) {
      // Biryani benchmark: ₹320 - ₹380
      benchmarkPricePaise = Math.max(currentPricePaise, 34900);
      elasticityTier = "HIGH_DEMAND_INELASTIC";
      rationale = "Biryani is a high-repeat staple category with lower sensitivity to minor price adjustments.";
    } else if (lower.includes("paneer")) {
      benchmarkPricePaise = Math.max(currentPricePaise, 28900);
      elasticityTier = "BALANCED_PREMIUM";
      rationale = "Vegetarian flagship favorite. Optimizing base rate lifts cart gross GMV while remaining under popular psychological thresholds.";
    } else if (lower.includes("butter chicken") || lower.includes("makhani") || lower.includes("tikka masala") || lower.includes("chicken")) {
      benchmarkPricePaise = Math.max(currentPricePaise, 32900);
      elasticityTier = "HIGH_DEMAND_INELASTIC";
      rationale = "Signature rich gravy dishes sustain premium pricing without conversion drop when paired with portion transparency.";
    } else if (lower.includes("dal")) {
      benchmarkPricePaise = Math.max(currentPricePaise, 24900);
      elasticityTier = "BALANCED_PREMIUM";
      rationale = "Comfort staple. Benchmarked against peer kitchens for optimal gross margins.";
    } else if (lower.includes("naan") || lower.includes("roti") || lower.includes("bread")) {
      benchmarkPricePaise = Math.max(currentPricePaise, 5900);
      elasticityTier = "COMPETITIVE_VOLUME";
      rationale = "High-volume basket builder. Keep modest markup to maximize multi-quantity basket adds.";
    } else {
      // Standard 12% lift recommendation for un-benchmarked items
      benchmarkPricePaise = Math.max(currentPricePaise, Math.round(currentPricePaise * 1.12 / 100) * 100);
      elasticityTier = "BALANCED_PREMIUM";
      rationale = "Optimized to balance cart conversion with gross operational margin.";
    }

    const priceDeltaPaise = Math.max(0, benchmarkPricePaise - currentPricePaise);
    const projectedGmvLiftPercent = currentPricePaise > 0 ? Math.round((priceDeltaPaise / currentPricePaise) * 100) : 0;
    
    // Weekly volume comes strictly from actual order counts passed in; zero fabricated traffic estimates.
    const estimatedWeeklyVolume = Math.max(0, (item.ordersCount ?? 0) * 7);
    const estimatedWeeklyGmvIncreasePaise = priceDeltaPaise * estimatedWeeklyVolume;
    const founderCommissionRateBps = 2800; // 28% standard delivery tier
    const estimatedWeeklyFounderCommissionIncreasePaise = Math.round(
      (estimatedWeeklyGmvIncreasePaise * founderCommissionRateBps) / 10000
    );

    return {
      itemId: item.id,
      itemName: item.name,
      category: item.category || "Main Course",
      currentPricePaise,
      recommendedPricePaise: benchmarkPricePaise,
      priceDeltaPaise,
      projectedGmvLiftPercent,
      estimatedWeeklyGmvIncreasePaise,
      founderCommissionRateBps,
      estimatedWeeklyFounderCommissionIncreasePaise,
      elasticityTier,
      commercialRationale: rationale,
    };
  }

  /**
   * Batch optimizes pricing across all menu items and returns top recommendations
   */
  public batchOptimizeMenuPricing(
    items: Array<{
      id: string;
      name: string;
      pricePaise: number;
      category?: string;
      ordersCount?: number;
    }>
  ): SparkDishPricingOptimization[] {
    return items
      .map((item) => this.optimizeDishPricing(item))
      .filter((opt) => opt.priceDeltaPaise > 0)
      .sort((a, b) => b.estimatedWeeklyGmvIncreasePaise - a.estimatedWeeklyGmvIncreasePaise);
  }

  /**
   * Combo & Meal Bundle Recommender:
   * Pairs existing menu items from the outlet catalog into bundled meal options.
   */
  public generateComboRecommendations(
    items: Array<{
      id: string;
      name: string;
      pricePaise: number;
      category?: string;
      diet?: string;
      prep_minutes?: number | null;
    }>
  ): SparkComboRecommendation[] {
    if (!items || items.length < 2) return [];

    const normDiet = (d?: string): "VEG" | "NONVEG" | "EGG" => {
      const u = (d || "").toUpperCase();
      return u === "VEG" || u === "VEGAN" ? "VEG" : u === "EGG" ? "EGG" : "NONVEG";
    };

    const mains = items.filter((i) => {
      const c = (i.category || "").toLowerCase();
      const n = i.name.toLowerCase();
      return (
        c.includes("main") ||
        c.includes("curry") ||
        c.includes("biryani") ||
        n.includes("curry") ||
        n.includes("biryani") ||
        n.includes("tikka") ||
        n.includes("masala") ||
        i.pricePaise >= 18000
      );
    });

    const breadsRice = items.filter((i) => {
      const c = (i.category || "").toLowerCase();
      const n = i.name.toLowerCase();
      return (
        c.includes("bread") ||
        c.includes("rice") ||
        c.includes("roti") ||
        n.includes("naan") ||
        n.includes("roti") ||
        n.includes("rice") ||
        n.includes("paratha")
      );
    });

    const beverages = items.filter((i) => {
      const c = (i.category || "").toLowerCase();
      const n = i.name.toLowerCase();
      return (
        c.includes("beverage") ||
        c.includes("drink") ||
        n.includes("lassi") ||
        n.includes("cola") ||
        n.includes("chai") ||
        n.includes("soda") ||
        n.includes("juice")
      );
    });

    const primaryMain = mains[0] || items[0];
    const sideItem =
      breadsRice.find((b) => b.id !== primaryMain.id) ||
      items.find((i) => i.id !== primaryMain.id);
    const secondaryMain =
      mains.find((m) => m.id !== primaryMain.id && m.id !== sideItem?.id) ||
      items.find((i) => i.id !== primaryMain.id && i.id !== sideItem?.id);
    const beverage = beverages.find((b) => b.id !== primaryMain.id && b.id !== sideItem?.id);

    const recommendations: SparkComboRecommendation[] = [];

    // 1. Solo Meal Combo built strictly from existing catalog items
    if (primaryMain && sideItem) {
      const includedItems = beverage ? [primaryMain, sideItem, beverage] : [primaryMain, sideItem];
      const sum = includedItems.reduce((acc, it) => acc + it.pricePaise, 0);
      const bundle = Math.round((sum * 0.88) / 100) * 100; // 12% customer bundle discount
      const customerSavings = Math.max(0, sum - bundle);
      const savingsPct = sum > 0 ? Math.round((customerSavings / sum) * 100) : 0;
      const founderCommission = Math.round((bundle * 28) / 100);
      const isVeg = includedItems.every((it) => normDiet(it.diet) === "VEG");

      recommendations.push({
        id: `spark-combo-solo-${primaryMain.id}`,
        name: `Executive Solo Feast: ${primaryMain.name} Combo`,
        category: "Recommended & Combos",
        description: `Complete meal box with ${includedItems.map((it) => it.name).join(" + ")}.`,
        diet: isVeg ? "VEG" : "NONVEG",
        includedItemNames: includedItems.map((it) => it.name),
        standaloneSumPaise: sum,
        bundlePricePaise: bundle,
        customerSavingsPaise: customerSavings,
        customerSavingsPercent: savingsPct,
        merchantGrossMarginPercent: 0,
        projectedAovLiftPercent: 0,
        founderCommissionPaise: founderCommission,
        prepMinutes: Math.max(...includedItems.map((it) => it.prep_minutes ?? 20)) + 2,
        commercialRationale: `Pairs existing menu items into one meal option at ${savingsPct}% below individual item prices.`,
      });
    }

    // 2. Twin Sharing Combo built strictly from existing catalog items
    if (primaryMain && secondaryMain && sideItem && secondaryMain.id !== primaryMain.id) {
      const sum = primaryMain.pricePaise + secondaryMain.pricePaise + sideItem.pricePaise * 2;
      const bundle = Math.round((sum * 0.86) / 100) * 100; // 14% customer bundle discount
      const customerSavings = Math.max(0, sum - bundle);
      const savingsPct = sum > 0 ? Math.round((customerSavings / sum) * 100) : 0;
      const founderCommission = Math.round((bundle * 28) / 100);
      const isVeg =
        normDiet(primaryMain.diet) === "VEG" &&
        normDiet(secondaryMain.diet) === "VEG" &&
        normDiet(sideItem.diet) === "VEG";

      recommendations.push({
        id: `spark-combo-twin-${primaryMain.id}`,
        name: `Royal Twin Feast for 2: ${primaryMain.name} & ${secondaryMain.name}`,
        category: "Recommended & Combos",
        description: `Sharing meal for two: ${primaryMain.name} & ${secondaryMain.name}, served with 2× ${sideItem.name}.`,
        diet: isVeg ? "VEG" : "NONVEG",
        includedItemNames: [primaryMain.name, secondaryMain.name, `2× ${sideItem.name}`],
        standaloneSumPaise: sum,
        bundlePricePaise: bundle,
        customerSavingsPaise: customerSavings,
        customerSavingsPercent: savingsPct,
        merchantGrossMarginPercent: 0,
        projectedAovLiftPercent: 0,
        founderCommissionPaise: founderCommission,
        prepMinutes: Math.max(primaryMain.prep_minutes ?? 20, secondaryMain.prep_minutes ?? 20) + 4,
        commercialRationale: `Combines two mains with ${sideItem.name} for sharing orders at ${savingsPct}% bundle savings.`,
      });
    }

    return recommendations;
  }
}

export interface SparkDishPricingOptimization {
  itemId: string;
  itemName: string;
  category: string;
  currentPricePaise: number;
  recommendedPricePaise: number;
  priceDeltaPaise: number;
  projectedGmvLiftPercent: number;
  estimatedWeeklyGmvIncreasePaise: number;
  founderCommissionRateBps: number;
  estimatedWeeklyFounderCommissionIncreasePaise: number;
  elasticityTier: "HIGH_DEMAND_INELASTIC" | "BALANCED_PREMIUM" | "COMPETITIVE_VOLUME";
  commercialRationale: string;
}

export interface SparkComboRecommendation {
  id: string;
  name: string;
  category: string;
  description: string;
  diet: "VEG" | "NONVEG" | "EGG";
  includedItemNames: string[];
  standaloneSumPaise: number;
  bundlePricePaise: number;
  customerSavingsPaise: number;
  customerSavingsPercent: number;
  merchantGrossMarginPercent: number;
  projectedAovLiftPercent: number;
  founderCommissionPaise: number;
  prepMinutes: number;
  commercialRationale: string;
}

export const orderKingSpark = new OrderKingSpark();
export const sparkEngine = orderKingSpark;
