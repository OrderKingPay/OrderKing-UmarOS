import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { orderKingSpark, getNextDay06AM } from "./order-king-spark.ts";

describe("Order King Spark - Partner AI Assistant", () => {
  test("starts with zero fabricated menu items and supports loading live outlet items", () => {
    assert.equal(orderKingSpark.getMenuItems().length, 0);

    orderKingSpark.setMenuItems([
      {
        id: "item-biryani-01",
        name: "Special Mutton Dum Biryani",
        category: "Biryani & Rice",
        pricePaise: 38000,
        isAvailable: true,
        preparationMinutes: 18,
        totalOrdersToday: 12,
        diet: "NON_VEG",
      },
      {
        id: "item-chicken-02",
        name: "Murgh Tikka Butter Masala",
        category: "Curries",
        pricePaise: 29000,
        isAvailable: true,
        preparationMinutes: 14,
        totalOrdersToday: 8,
        diet: "NON_VEG",
      },
      {
        id: "item-roti-03",
        name: "Garlic Butter Naan",
        category: "Breads",
        pricePaise: 6000,
        isAvailable: true,
        preparationMinutes: 6,
        totalOrdersToday: 20,
        diet: "VEG",
      },
      {
        id: "item-dessert-04",
        name: "Shahi Firni (Clay Pot)",
        category: "Desserts",
        pricePaise: 12000,
        isAvailable: false,
        preparationMinutes: 2,
        totalOrdersToday: 5,
        diet: "VEG",
      },
    ]);

    const items = orderKingSpark.getMenuItems();
    assert.equal(items.length, 4);

    const categories = items.map((i) => i.category);
    assert.ok(categories.includes("Biryani & Rice"));
    assert.ok(categories.includes("Curries"));
    assert.ok(categories.includes("Breads"));
    assert.ok(categories.includes("Desserts"));
  });

  test("toggles item availability instantly for stockout management", () => {
    // dessert starts as unavailable (false)
    const initial = orderKingSpark.getMenuItems().find((i) => i.id === "item-dessert-04");
    assert.equal(initial?.isAvailable, false);

    // Toggle to available
    const res1 = orderKingSpark.toggleItemAvailability("item-dessert-04");
    assert.equal(res1.success, true);
    assert.equal(res1.item?.isAvailable, true);

    // Toggle back to unavailable
    const res2 = orderKingSpark.toggleItemAvailability("item-dessert-04");
    assert.equal(res2.success, true);
    assert.equal(res2.item?.isAvailable, false);
  });

  test("toggles 86 stock with automated 06:00 AM next-day reset timestamp", () => {
    const res = orderKingSpark.toggleItemAvailability("item-biryani-01", { autoReset6AM: true });
    assert.equal(res.success, true);
    assert.equal(res.item?.isAvailable, false);
    assert.ok(res.item?.nextAvailableAt);

    const resetDate = new Date(res.item.nextAvailableAt);
    assert.equal(resetDate.getHours(), 6);
    assert.equal(resetDate.getMinutes(), 0);

    // Toggle back
    orderKingSpark.toggleItemAvailability("item-biryani-01");
  });

  test("getNextDay06AM correctly rolls over after 06:00 AM", () => {
    // 2:00 PM (14:00) on 2026-10-14 -> resets next day 2026-10-15 06:00 AM
    const afternoon = new Date("2026-10-14T14:00:00Z");
    afternoon.setHours(14, 0, 0, 0);
    const nextAfternoon = getNextDay06AM(afternoon);
    assert.equal(nextAfternoon.getHours(), 6);
    assert.equal(nextAfternoon.getDate(), afternoon.getDate() + 1);

    // 2:00 AM (02:00) on 2026-10-14 -> resets today 2026-10-14 06:00 AM
    const earlyMorning = new Date(afternoon);
    earlyMorning.setHours(2, 0, 0, 0);
    const nextEarly = getNextDay06AM(earlyMorning);
    assert.equal(nextEarly.getHours(), 6);
    assert.equal(nextEarly.getDate(), earlyMorning.getDate());
  });

  test("updates menu item pricing with positive amounts", () => {
    const res = orderKingSpark.updateItemPrice("item-roti-03", 6500); // ₹65
    assert.equal(res.success, true);
    assert.equal(res.item?.pricePaise, 6500);

    // Invalid negative price rejected
    const invalid = orderKingSpark.updateItemPrice("item-roti-03", -100);
    assert.equal(invalid.success, false);
  });

  test("starts with zero fabricated kitchen anomalies and detects real late-prep anomalies", () => {
    assert.equal(orderKingSpark.getActiveAnomalies().length, 0);

    const late = orderKingSpark.detectLateFoodPrep(
      [
        {
          orderId: "ord_1",
          orderCode: "OK-101",
          items: [{ name: "Paneer Tikka", quantity: 1 }],
          placedAt: new Date(Date.now() - 32 * 60000).toISOString(),
          state: "PREPARING",
          targetPrepMinutes: 20,
        },
      ],
      new Date()
    );
    assert.equal(late.length, 1);
    assert.equal(late[0].urgency, "HIGH");
  });

  test("calculates platform commission settlement with statutory deductions without fake defaults", () => {
    const empty = orderKingSpark.getSettlementSummary();
    assert.equal(empty.grossSalesPaise, 0);
    assert.equal(empty.netSettlementPaise, 0);

    const summary = orderKingSpark.getSettlementSummary({
      grossSalesPaise: 1250000,
      commissionBps: 2200,
      status: "SETTLED",
      settlementAccount: "Bank Account ••••1234",
    });

    assert.equal(summary.grossSalesPaise, 1250000);
    assert.equal(summary.commissionPaidPaise, 275000); // 22% platform commission
    assert.ok(summary.servicesGstPaise > 0);
    assert.ok(summary.paymentGatewayFeePaise > 0);
    assert.ok(summary.tcsDeductionPaise > 0);
    assert.ok(summary.tdsDeductionPaise > 0);
    assert.ok(summary.netSettlementPaise < summary.grossSalesPaise);
    assert.equal(summary.status, "SETTLED");
  });

  test("arbitrates food spill disputes to LOGISTICS liability protecting merchant payout", () => {
    const spillCase = {
      disputeId: "dsp-test-spill",
      orderId: "ord-9901",
      customerName: "Siddharth Sen",
      complaintType: "FOOD_SPILL" as const,
      complaintText: "Curry gravies leaked inside carry bag during bike transit.",
      claimAmountPaise: 29000,
      prepTimeMinutes: 14,
      transitTimeMinutes: 48,
      spillPhotoSubmitted: true,
      sealIntactReported: true,
    };

    const decision = orderKingSpark.arbitrateDispute(spillCase);
    assert.equal(decision.liability, "LOGISTICS");
    assert.equal(decision.merchantLiabilityPaise, 0); // Merchant protected
    assert.equal(decision.logisticsLiabilityPaise, 29000);
    assert.ok(decision.legalSenseRationale.includes("rider bike transit"));
  });

  test("arbitrates missing item disputes to MERCHANT liability with 5% GST adjustment", () => {
    const missingCase = {
      disputeId: "dsp-test-missing",
      orderId: "ord-9902",
      customerName: "Priya V",
      complaintType: "MISSING_ITEM" as const,
      complaintText: "Ordered 2 Garlic Naans, but only 1 was packed.",
      claimAmountPaise: 6000,
      prepTimeMinutes: 12,
      transitTimeMinutes: 18,
      spillPhotoSubmitted: false,
      sealIntactReported: true,
      itemValuePaise: 6000,
    };

    const decision = orderKingSpark.arbitrateDispute(missingCase);
    assert.equal(decision.liability, "MERCHANT");
    assert.equal(decision.merchantLiabilityPaise, 6000);
    assert.equal(decision.logisticsLiabilityPaise, 0);
    assert.equal(decision.gstReversalPaise, 300); // 5% of 6000 paise
  });

  test("arbitrates subjective taste disputes to PLATFORM_REJECTED protecting merchant payout", () => {
    const tasteCase = {
      disputeId: "dsp-test-taste",
      orderId: "ord-9903",
      customerName: "Amit Roy",
      complaintType: "SUBJECTIVE_TASTE" as const,
      complaintText: "Biryani was not as spicy as I expected.",
      claimAmountPaise: 38000,
      prepTimeMinutes: 15,
      transitTimeMinutes: 20,
      spillPhotoSubmitted: false,
      sealIntactReported: true,
    };

    const decision = orderKingSpark.arbitrateDispute(tasteCase);
    assert.equal(decision.liability, "PLATFORM_REJECTED");
    assert.equal(decision.merchantLiabilityPaise, 0); // 0 deduction
    assert.equal(decision.refundApprovedPaise, 0);
  });

  test("generates menu description and allergen suggestions without fabricated margin benchmarks", () => {
    const intelligence = orderKingSpark.suggestMenuIntelligence(
      "Special Mutton Dum Biryani",
      "Biryani & Rice",
      38000
    );

    assert.ok(intelligence.highConvertingDescription.length > 50);
    assert.ok(intelligence.highConvertingDescription.includes("slow-simmered") || intelligence.highConvertingDescription.includes("Slow-simmered"));
    assert.ok(intelligence.allergens.length > 0);
    assert.equal(intelligence.projectedMarginPercent, 0);
    assert.ok(intelligence.portionStrategy.portionName.includes("Solo"));
  });

  test("generates conversational daily shift and financial recon report with 9(5) GST from supplied ledger", () => {
    const emptyRecon = orderKingSpark.generateDailyShiftRecon("Today");
    assert.equal(emptyRecon.totalDeliveredOrders, 0);
    assert.equal(emptyRecon.netPayoutAccruedPaise, 0);

    const recon = orderKingSpark.generateDailyShiftRecon("Today", {
      deliveredOrders: 15,
      cancelledOrders: 1,
      grossFoodSalesPaise: 950000,
      packagingChargesPaise: 30000,
      commissionBps: 2200,
    });

    assert.equal(recon.totalDeliveredOrders, 15);
    assert.ok(recon.orderKingPlatformCommissionPaise > 0); // 22% commission
    assert.ok(recon.servicesGstPaise > 0); // 18% GST on services
    assert.ok(recon.paymentGatewayFeePaise > 0); // 1.84% + GST
    assert.ok(recon.gst95RemittedByPlatformPaise > 0); // 5% CGST Sec 9(5)
    assert.ok(recon.tcsSection52Paise > 0); // 1.0% TCS
    assert.ok(recon.tdsSection194OPaise > 0); // 0.1% TDS
    assert.ok(recon.netPayoutAccruedPaise > 0);
    assert.ok(recon.conversationalSummary.includes("Section 9(5) CGST"));
    assert.ok(recon.conversationalSummary.includes("Platform Commission (22%)"));
  });

  test("handles natural language queries with context-aware action cards", () => {
    // 1. Settlement query
    const settlementReply = orderKingSpark.handleRestaurantQuery("How much is my settlement and commission?");
    assert.equal(settlementReply.sender, "spark");
    assert.ok(settlementReply.text.includes("Agreed Platform Commission"));
    assert.equal(settlementReply.actionCard?.type, "settlement_breakdown");

    // 2. Menu query
    const menuReply = orderKingSpark.handleRestaurantQuery("Check my live menu items");
    assert.equal(menuReply.sender, "spark");
    assert.ok(menuReply.text.includes("Menu & Item Availability"));
    assert.equal(menuReply.actionCard?.type, "menu_toggle");

    // 3. Kitchen SLA query
    const kitchenReply = orderKingSpark.handleRestaurantQuery("Are there any delays in the kitchen?");
    assert.equal(kitchenReply.sender, "spark");
    assert.ok(kitchenReply.text.includes("Kitchen Operations & SLA Monitor"));
    assert.equal(kitchenReply.actionCard?.type, "anomaly_alert");

    // 4. Dispute Arbitrator query
    const disputeReply = orderKingSpark.handleRestaurantQuery("How do you arbitrate missing items and customer food spill disputes?");
    assert.equal(disputeReply.sender, "spark");
    assert.ok(disputeReply.text.includes("Customer Dispute & Refund Arbitrator"));
    assert.equal(disputeReply.actionCard?.type, "dispute_arbitration");

    // 5. Menu Intelligence query
    const descReply = orderKingSpark.handleRestaurantQuery("Suggest high-margin dish descriptions and pricing intelligence");
    assert.equal(descReply.sender, "spark");
    assert.ok(descReply.text.includes("Menu Description & Pricing Intelligence"));
    assert.equal(descReply.actionCard?.type, "menu_intelligence");

    // 6. Daily Shift Recon query
    const reconReply = orderKingSpark.handleRestaurantQuery("Give me today's shift report and 9(5) GST financial recon");
    assert.equal(reconReply.sender, "spark");
    assert.ok(reconReply.text.includes("Daily Shift & Statutory Tax Recon Report"));
    assert.equal(reconReply.actionCard?.type, "shift_recon");

    // 7. Growth & general query
    const growthReply = orderKingSpark.handleRestaurantQuery("How can I get more orders?");
    assert.equal(growthReply.sender, "spark");
    assert.ok(growthReply.text.includes("Order King Spark Active"));
    assert.equal(growthReply.actionCard?.type, "growth_plan");
  });

  test("optimizes dish pricing to increase merchant GMV and founder commission (28% platform rate)", () => {
    // Underpriced Biryani: ₹260 -> benchmark ₹349
    const biryaniOpt = orderKingSpark.optimizeDishPricing({
      id: "dish-biryani-test",
      name: "Hyderabadi Dum Biryani",
      pricePaise: 26000,
      category: "Biryani & Rice",
      ordersCount: 8,
    });

    assert.equal(biryaniOpt.currentPricePaise, 26000);
    assert.equal(biryaniOpt.recommendedPricePaise, 34900);
    assert.equal(biryaniOpt.priceDeltaPaise, 8900); // +₹89 lift
    assert.ok(biryaniOpt.projectedGmvLiftPercent >= 34);
    assert.ok(biryaniOpt.estimatedWeeklyGmvIncreasePaise > 0);
    assert.equal(biryaniOpt.founderCommissionRateBps, 2800); // 28%
    assert.equal(
      biryaniOpt.estimatedWeeklyFounderCommissionIncreasePaise,
      Math.round((biryaniOpt.estimatedWeeklyGmvIncreasePaise * 28) / 100)
    );
    assert.equal(biryaniOpt.elasticityTier, "HIGH_DEMAND_INELASTIC");

    // Underpriced Paneer Tikka: ₹220 -> benchmark ₹289
    const paneerOpt = orderKingSpark.optimizeDishPricing({
      id: "dish-paneer-test",
      name: "Paneer Tikka Masala",
      pricePaise: 22000,
      category: "Curries",
      ordersCount: 5,
    });

    assert.equal(paneerOpt.recommendedPricePaise, 28900);
    assert.equal(paneerOpt.priceDeltaPaise, 6900); // +₹69
    assert.ok(paneerOpt.estimatedWeeklyFounderCommissionIncreasePaise > 0);

    // Without order count, weekly GMV delta must remain 0 (no fabricated traffic)
    const zeroVolOpt = orderKingSpark.optimizeDishPricing({
      id: "dish-zero-vol",
      name: "Paneer Tikka Masala",
      pricePaise: 22000,
    });
    assert.equal(zeroVolOpt.estimatedWeeklyGmvIncreasePaise, 0);

    // Batch optimization returns prioritized opportunities
    const batch = orderKingSpark.batchOptimizeMenuPricing([
      { id: "1", name: "Hyderabadi Dum Biryani", pricePaise: 26000, ordersCount: 8 },
      { id: "2", name: "Butter Naan", pricePaise: 4000, ordersCount: 12 },
      { id: "3", name: "Premium Lobster", pricePaise: 120000 },
    ]);

    assert.ok(batch.length >= 2);
    assert.ok(batch[0].estimatedWeeklyGmvIncreasePaise >= batch[1].estimatedWeeklyGmvIncreasePaise);
  });

  test("generates meal combos strictly from real menu items without fabricated items or AOV lift claims", () => {
    // Fewer than 2 items -> returns empty instead of inventing side items
    assert.equal(
      orderKingSpark.generateComboRecommendations([
        { id: "only-1", name: "Butter Chicken", pricePaise: 32000 },
      ]).length,
      0
    );

    const sampleMenu = [
      { id: "it-1", name: "Murgh Makhani (Butter Chicken)", pricePaise: 32000, category: "Main Course", diet: "NONVEG" },
      { id: "it-2", name: "Paneer Butter Masala", pricePaise: 28000, category: "Main Course", diet: "VEG" },
      { id: "it-3", name: "Butter Naan (2 pcs)", pricePaise: 8000, category: "Breads", diet: "VEG" },
    ];

    const combos = orderKingSpark.generateComboRecommendations(sampleMenu);
    assert.ok(combos.length >= 2);

    // 1. Solo Feast Combo
    const solo = combos[0];
    assert.ok(solo.name.includes("Executive Solo Feast"));
    assert.equal(solo.category, "Recommended & Combos");
    assert.ok(solo.bundlePricePaise < solo.standaloneSumPaise); // Bundle discount exists
    assert.ok(solo.customerSavingsPercent >= 10);
    assert.equal(solo.includedItemNames.includes("Chilled Beverage (300ml)"), false);
    assert.equal(solo.merchantGrossMarginPercent, 0);
    assert.equal(solo.projectedAovLiftPercent, 0);
    assert.equal(solo.founderCommissionPaise, Math.round((solo.bundlePricePaise * 28) / 100));

    // 2. Twin Sharing Combo
    const twin = combos[1];
    assert.ok(twin.name.includes("Twin Feast for 2"));
    assert.ok(twin.bundlePricePaise > solo.bundlePricePaise);
    assert.equal(twin.projectedAovLiftPercent, 0);
    assert.equal(twin.founderCommissionPaise, Math.round((twin.bundlePricePaise * 28) / 100));
  });
});
