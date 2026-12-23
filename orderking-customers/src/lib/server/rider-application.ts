import { createServerFn } from "@tanstack/react-start";
import { getSql } from "@/lib/db";

export const submitRiderApplicationFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      fullName: string;
      phoneNumber: string;
      city: string;
      vehicleType: string;
      idNumber: string;
      upiId: string;
      emergencyContactName: string;
      emergencyContactPhone: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    const cleanPhone = data.phoneNumber
      .replace(/\D/g, "")
      .replace(/^(?:91|0)(?=\d{10}$)/, "")
      .slice(0, 10);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      throw new Error("Please enter a valid 10-digit Indian mobile number.");
    }
    const sql = await getSql();
    const existing = await sql<{ id: string }>`
      SELECT id FROM riders WHERE phone = ${cleanPhone} LIMIT 1
    `;
    const applicationId =
      existing[0]?.id ||
      `RIDER-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
    const citySlug = data.city.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const notes = `Applied via Web | City: ${data.city} | Vehicle: ${data.vehicleType}`;

    if (existing[0]?.id) {
      await sql`
        UPDATE riders SET
          full_name = ${data.fullName.trim()},
          vehicle_type = ${data.vehicleType},
          licence_number = COALESCE(NULLIF(${data.idNumber.trim()}, ''), licence_number),
          payout_upi = COALESCE(NULLIF(${data.upiId.trim()}, ''), payout_upi),
          emergency_name = COALESCE(NULLIF(${data.emergencyContactName.trim()}, ''), emergency_name),
          emergency_phone = COALESCE(NULLIF(${data.emergencyContactPhone.trim()}, ''), emergency_phone),
          availability_notes = ${notes},
          updated_at = NOW()
        WHERE id = ${applicationId}
      `;
    } else {
      await sql`
        INSERT INTO riders (
          id, full_name, phone, city_id, vehicle_type, licence_number,
          payout_upi, emergency_name, emergency_phone, availability_notes,
          status, kyc_status, data_mode, created_at, updated_at
        ) VALUES (
          ${applicationId}, ${data.fullName.trim()}, ${cleanPhone}, ${citySlug}, ${data.vehicleType},
          ${data.idNumber.trim() || null}, ${data.upiId.trim() || null},
          ${data.emergencyContactName.trim() || null}, ${data.emergencyContactPhone.trim() || null},
          ${notes}, 'APPLIED', 'PENDING', 'LIVE', NOW(), NOW()
        )
      `;
    }
    return { success: true, applicationId };
  });
