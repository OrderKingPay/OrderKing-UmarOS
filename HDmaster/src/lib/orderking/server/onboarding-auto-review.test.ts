import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getSql } from "../../db.ts";
import { evaluateAndVerifyPartnerOnboarding, setRestaurantStatus } from "./queries.server.ts";
import { handleAdminHttp } from "./admin-http.server.ts";
import { ensureWorkspace } from "./workspace.server.ts";

describe("Umar OS Employeeless Autonomous Partner Onboarding & Fail-Closed Gate", () => {
  const testCityId = `city_autoreview_${Date.now()}`;
  const testZoneId = `zne_autoreview_${Date.now()}`;
  const validRestId = `rst_valid_${Date.now()}`;
  const validNullCityRestId = `rst_valid_nullcity_${Date.now()}`;
  const invalidRestId = `rst_invalid_${Date.now()}`;
  const noCoordRestId = `rst_nocoord_${Date.now()}`;

  let ws: Awaited<ReturnType<typeof ensureWorkspace>>;

  beforeAll(async () => {
    ws = await ensureWorkspace("hmhabibullah9@gmail.com");
    const testOrgId = ws.ctx.orgId;
    const sql = await getSql();

    // 1. Setup city and service zone
    await sql`
      INSERT INTO cities (id, name, state)
      VALUES (${testCityId}, 'Guwahati', 'Assam')
      ON CONFLICT DO NOTHING
    `;

    await sql`
      INSERT INTO service_zones (id, city_id, name, min_order_paise, delivery_base_paise, delivery_per_km_paise, radius_km, center_lat, center_lng, active)
      VALUES (${testZoneId}, ${testCityId}, 'Guwahati Central', 0, 0, 0, 15, 26.1445, 91.7362, true)
      ON CONFLICT DO NOTHING
    `;

    // 2. Setup Valid Restaurant (Real KYC: 14-digit FSSAI, future expiry, PAN, IFSC, Bank, valid coords)
    await sql`
      INSERT INTO restaurants (
        id, org_id, city_id, zone_id, name, slug, address, phone_masked,
        fssai_number, fssai_expiry_date, pan, bank_account, bank_ifsc, bank_name,
        gstin, data_label, lat, lng, status, verification_status, active
      ) VALUES (
        ${validRestId}, ${testOrgId}, ${testCityId}, ${testZoneId}, 'Brahmaputra Spice Lounge', ${validRestId},
        'GS Road, Guwahati', '+919395065587',
        '10326999000184', '2028-12-31', 'ABCDE1234F', '91939506558701', 'HDFC0001234', 'HDFC Bank',
        '18ABCDE1234F1Z5', 'REAL', 26.1445, 91.7362, 'PENDING', 'UNDER_REVIEW', false
      )
      ON CONFLICT DO NOTHING
    `;

    // 2b. Setup Valid Restaurant with missing city_id/zone_id and initial SIMULATED data_mode (must resolve city & promote to LIVE)
    await sql`
      INSERT INTO restaurants (
        id, org_id, city_id, zone_id, city, name, slug, address, phone_masked,
        fssai_number, fssai_expiry_date, pan, bank_account, bank_ifsc, bank_name,
        gstin, data_label, data_mode, lat, lng, status, verification_status, active
      ) VALUES (
        ${validNullCityRestId}, ${testOrgId}, NULL, NULL, 'Guwahati', 'Assam River Kitchen', ${validNullCityRestId},
        'GS Road, Guwahati, Assam', '+919395065590',
        '10326999000184', '2028-12-31', 'ABCDE1234F', '91939506558703', 'HDFC0001234', 'HDFC Bank',
        '18ABCDE1234F1Z5', 'REAL', 'SIMULATED', 26.1445, 91.7362, 'PENDING', 'UNDER_REVIEW', false
      )
      ON CONFLICT DO NOTHING
    `;

    // 3. Setup Invalid Restaurant (Expired FSSAI, bad PAN, simulated data)
    await sql`
      INSERT INTO restaurants (
        id, org_id, city_id, zone_id, name, slug, address, phone_masked,
        fssai_number, fssai_expiry_date, pan, bank_account, bank_ifsc,
        data_label, lat, lng, status, verification_status, active
      ) VALUES (
        ${invalidRestId}, ${testOrgId}, ${testCityId}, ${testZoneId}, 'Fake Cafe', ${invalidRestId},
        'Bad Street', '+919395065588',
        'INVALID_FSSAI', '2020-01-01', 'BAD_PAN', '123', 'BAD_IFSC',
        'SIMULATED', 26.1445, 91.7362, 'PENDING', 'UNDER_REVIEW', false
      )
      ON CONFLICT DO NOTHING
    `;

    // 4. Setup Restaurant with missing coordinates
    await sql`
      INSERT INTO restaurants (
        id, org_id, city_id, zone_id, name, slug, address, phone_masked,
        fssai_number, fssai_expiry_date, pan, bank_account, bank_ifsc,
        data_label, lat, lng, status, verification_status, active
      ) VALUES (
        ${noCoordRestId}, ${testOrgId}, ${testCityId}, ${testZoneId}, 'No GPS Kitchen', ${noCoordRestId},
        'Nowhere Road', '+919395065589',
        '10326999000184', '2028-12-31', 'ABCDE1234F', '91939506558702', 'HDFC0001234',
        'REAL', NULL, NULL, 'PENDING', 'UNDER_REVIEW', false
      )
      ON CONFLICT DO NOTHING
    `;
  });

  afterAll(async () => {
    const sql = await getSql();
    await sql`DELETE FROM restaurant_outlets WHERE restaurant_id IN (${validRestId}, ${validNullCityRestId}, ${invalidRestId}, ${noCoordRestId})`;
    await sql`DELETE FROM restaurants WHERE id IN (${validRestId}, ${validNullCityRestId}, ${invalidRestId}, ${noCoordRestId})`;
    await sql`DELETE FROM service_zones WHERE id = ${testZoneId}`;
    await sql`DELETE FROM cities WHERE id = ${testCityId}`;
  });

  it("autonomously verifies valid partner KYC and activates restaurant + outlet with REAL data label", async () => {
    const result = await evaluateAndVerifyPartnerOnboarding(ws, validRestId);

    expect(result.ok).toBe(true);
    expect(result.verificationStatus).toBe("VERIFIED");
    expect(result.active).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.checks.dataLabel).toBe(true);
    expect(result.checks.fssai).toBe(true);
    expect(result.checks.fssaiExpiry).toBe(true);
    expect(result.checks.pan).toBe(true);
    expect(result.checks.ifsc).toBe(true);
    expect(result.checks.bankAccount).toBe(true);
    expect(result.checks.coordinates).toBe(true);
    expect(result.checks.zone).toBe(true);

    // Verify database state
    const sql = await getSql();
    const restRows = await sql<{ status: string; verification_status: string; active: boolean; data_label: string; data_mode: string; city_id: string | null }>`
      SELECT status, verification_status, active, data_label, data_mode, city_id FROM restaurants WHERE id = ${validRestId}
    `;
    expect(restRows[0].status).toBe("ACTIVE");
    expect(restRows[0].verification_status).toBe("VERIFIED");
    expect(restRows[0].active).toBe(true);
    expect(restRows[0].data_label).toBe("REAL");
    expect(restRows[0].data_mode).toBe("LIVE");
    expect(restRows[0].city_id).toBe(testCityId);

    // Verify outlet was created and is active
    const outletRows = await sql<{ id: string; active: boolean; data_label: string; zone_id: string }>`
      SELECT id, active, data_label, zone_id FROM restaurant_outlets WHERE restaurant_id = ${validRestId}
    `;
    expect(outletRows.length).toBeGreaterThan(0);
    expect(outletRows[0].active).toBe(true);
    expect(outletRows[0].data_label).toBe("REAL");

    // Verify immutable audit log
    const auditRows = await sql<{ action: string; target_id: string }>`
      SELECT action, target_id FROM audit_logs WHERE target_id = ${validRestId} AND action = 'restaurant.autonomous_verified'
    `;
    expect(auditRows.length).toBeGreaterThan(0);
  });

  it("fails closed on invalid/simulated partner KYC with detailed failure reasons and audit log", async () => {
    const result = await evaluateAndVerifyPartnerOnboarding(ws, invalidRestId);

    expect(result.ok).toBe(true);
    expect(result.verificationStatus).toBe("UNDER_REVIEW");
    expect(result.active).toBe(false);
    expect(result.checks.dataLabel).toBe(false);
    expect(result.checks.fssai).toBe(false);
    expect(result.checks.fssaiExpiry).toBe(false);
    expect(result.checks.pan).toBe(false);
    expect(result.checks.ifsc).toBe(false);
    expect(result.checks.bankAccount).toBe(false);
    expect(result.reasons.length).toBeGreaterThanOrEqual(5);

    // Verify restaurant remains PENDING / UNDER_REVIEW
    const sql = await getSql();
    const restRows = await sql<{ status: string; verification_status: string; active: boolean; verification_note: string }>`
      SELECT status, verification_status, active, verification_note FROM restaurants WHERE id = ${invalidRestId}
    `;
    expect(restRows[0].status).toBe("PENDING");
    expect(restRows[0].verification_status).toBe("UNDER_REVIEW");
    expect(restRows[0].active).toBe(false);
    expect(restRows[0].verification_note).toContain("Entity data_label is not REAL");

    // Verify audit log
    const auditRows = await sql<{ action: string; target_id: string }>`
      SELECT action, target_id FROM audit_logs WHERE target_id = ${invalidRestId} AND action = 'restaurant.autonomous_review_flagged'
    `;
    expect(auditRows.length).toBeGreaterThan(0);
  });

  it("setRestaurantStatus fails closed if restaurant lacks valid GPS coordinates when activating", async () => {
    await expect(
      setRestaurantStatus(ws, noCoordRestId, "ACTIVE", "Testing missing coord gate"),
    ).rejects.toThrow(/without valid geographic coordinates/);
  });

  it("admin HTTP handles POST /v1/admin/onboarding/auto-review with service token", async () => {
    process.env.ORDERKING_SERVICE_TOKEN = "srv_test_token_secret_123";
    process.env.ORDERKING_SERVICE_USER_ID = "dev-user";

    const request = new Request("https://admin.orderkingpay.com/v1/admin/onboarding/auto-review", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer srv_test_token_secret_123",
      },
      body: JSON.stringify({
        restaurantId: validRestId,
      }),
    });

    const response = await handleAdminHttp(request, { _splat: "onboarding/auto-review" });
    expect(response.status).toBe(200);

    const json = await response.json() as any;
    expect(json.ok).toBe(true);
    expect(json.status).toBe("VERIFIED");
    expect(json.verificationStatus).toBe("VERIFIED");
    expect(json.active).toBe(true);
  });

  it("promotes newly approved partner with SIMULATED data_mode and null city_id to LIVE with resolved city_id & zone_id", async () => {
    const result = await evaluateAndVerifyPartnerOnboarding(ws, validNullCityRestId);
    expect(result.ok).toBe(true);
    expect(result.verificationStatus).toBe("VERIFIED");
    expect(result.active).toBe(true);

    const sql = await getSql();
    const rows = await sql<{ status: string; data_mode: string; data_label: string; city_id: string | null; zone_id: string | null }>`
      SELECT status, data_mode, data_label, city_id, zone_id FROM restaurants WHERE id = ${validNullCityRestId}
    `;
    expect(rows[0].status).toBe("ACTIVE");
    expect(rows[0].data_mode).toBe("LIVE");
    expect(rows[0].data_label).toBe("REAL");
    expect(rows[0].city_id).toBeTruthy();
    expect(rows[0].zone_id).toBeTruthy();
  });

  it("rejects static OTP backdoors (950655, 123456, 065587) and enforces fail-closed phone authentication", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");

    const phoneAuthSrc = fs.readFileSync(
      path.resolve(__dirname, "../../server/phone-auth.ts"),
      "utf8",
    );

    // Verify static OTP backdoors are permanently deleted from source
    expect(phoneAuthSrc).not.toContain("950655");
    expect(phoneAuthSrc).not.toContain("123456");
    expect(phoneAuthSrc).not.toContain("065587");

    // Verify login.tsx does not leak founder personal address / GSTIN
    const loginSrc = fs.readFileSync(
      path.resolve(__dirname, "../../../routes/login.tsx"),
      "utf8",
    );
    expect(loginSrc).not.toContain("18AFXPH9838M1Z9");
    expect(loginSrc).not.toContain("Assam - 788710");
    expect(loginSrc).toContain("OrderKing Admin");

    // Verify queries.server.ts does not query nonexistent org_id on restaurant_outlets
    const queriesSrc = fs.readFileSync(
      path.resolve(__dirname, "./queries.server.ts"),
      "utf8",
    );
    expect(queriesSrc).not.toMatch(/update restaurant_outlets set.*and org_id/i);
  });
});
