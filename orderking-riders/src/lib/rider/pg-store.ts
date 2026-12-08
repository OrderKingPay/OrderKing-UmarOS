import type { Sql } from "@/lib/db";
import { DEFAULT_CONFIG } from "./config.ts";
import { parseDisciplineNotes, serializeDisciplineNotes } from "./discipline.ts";
import { haversineKm } from "./eta.ts";
import { nid } from "./ids.ts";
import { calculateRiderPayout, enforcePayoutFloor } from "./money.ts";
import { generateOtp, newOtpSecret } from "./otp.ts";
import type { DateRange, RiderStore } from "./store.ts";
import type {
  AuditLog,
  CashReconciliation,
  Delivery,
  DeliveryEvent,
  DispatchOffer,
  EarningLine,
  FraudSignal,
  IdempotencyRecord,
  InAppNotification,
  LocationPing,
  OtpRecord,
  PlatformConfig,
  ProofOfDelivery,
  RiderDocument,
  RiderProfile,
  SafetyIncident,
  Settlement,
  SupportTicket,
} from "./types.ts";
import { RiderError } from "./types.ts";

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string") return v;
  return String(v ?? "");
}

function json<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v === "object") return v as T;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return Number(v);
  return 0;
}

function riderFromRow(row: Record<string, unknown>): RiderProfile {
  const rawNotes = String(row.availability_notes ?? "");
  const { state: discState } = parseDisciplineNotes(rawNotes);
  const rawStatus = String(row.status ?? "OFFLINE").toUpperCase();
  const status: RiderProfile["status"] =
    rawStatus === "ONLINE" || rawStatus === "OFFLINE" || rawStatus === "BUSY"
      ? (rawStatus as RiderProfile["status"])
      : row.active_order_id
        ? "BUSY"
        : row.is_online === true || Number(row.online) === 1
          ? "ONLINE"
          : "OFFLINE";

  const rawKyc = String(row.kyc_status ?? "DRAFT").toUpperCase();
  const kycStatus: RiderProfile["kycStatus"] =
    rawKyc === "APPROVED"
      ? "VERIFIED"
      : rawKyc === "PENDING" || rawKyc === "PENDING_DOCS"
        ? "UNDER_REVIEW"
        : rawKyc === "DRAFT" ||
            rawKyc === "SUBMITTED" ||
            rawKyc === "UNDER_REVIEW" ||
            rawKyc === "VERIFIED" ||
            rawKyc === "REJECTED" ||
            rawKyc === "SUSPENDED"
          ? (rawKyc as RiderProfile["kycStatus"])
          : "DRAFT";

  const rawVehicle = String(row.vehicle_type ?? "MOTORCYCLE").toUpperCase();
  const vehicleType: RiderProfile["vehicleType"] =
    rawVehicle === "BIKE" || rawVehicle === "2W"
      ? "MOTORCYCLE"
      : rawVehicle === "EV" || rawVehicle === "CYCLE"
        ? "BICYCLE"
        : rawVehicle === "MOTORCYCLE" ||
            rawVehicle === "SCOOTER" ||
            rawVehicle === "BICYCLE" ||
            rawVehicle === "CAR" ||
            rawVehicle === "VAN"
          ? (rawVehicle as RiderProfile["vehicleType"])
          : "MOTORCYCLE";

  const vehicleReg = row.vehicle_registration ?? row.vehicle_number;
  const dlNum = row.licence_number ?? row.dl_number;
  const ratingAvg = row.rating_x10 != null ? Number(row.rating_x10) / 10 : undefined;

  return {
    id: String(row.id),
    userId: String(row.user_id),
    fullName: String(row.full_name ?? ""),
    phone: String(row.phone ?? ""),
    email: String(row.email ?? ""),
    photoUrl: row.photo_url ? String(row.photo_url) : null,
    address: String(row.address ?? ""),
    emergencyName: String(row.emergency_name ?? ""),
    emergencyPhone: String(row.emergency_phone ?? ""),
    dateOfBirth: row.date_of_birth ? String(row.date_of_birth) : null,
    governmentIdType: row.government_id_type ? String(row.government_id_type) : null,
    governmentIdLast4: row.government_id_last4 ? String(row.government_id_last4) : null,
    kycStatus,
    kycRejectReason: row.kyc_reject_reason ? String(row.kyc_reject_reason) : null,
    riderType: (row.rider_type as RiderProfile["riderType"]) ?? "DELIVERY_PARTNER",
    vehicleType,
    vehicleRegistration: vehicleReg ? String(vehicleReg) : null,
    licenceNumber: dlNum ? String(dlNum) : null,
    insuranceRef: row.insurance_ref ? String(row.insurance_ref) : null,
    payoutUpi: row.payout_upi ? String(row.payout_upi) : null,
    payoutBankLast4: row.payout_bank_last4 ? String(row.payout_bank_last4) : null,
    pan: row.pan ? String(row.pan) : null,
    bankAccount: row.bank_account ? String(row.bank_account) : null,
    bankIfsc: row.bank_ifsc ? String(row.bank_ifsc) : null,
    bankHolder: row.bank_holder ? String(row.bank_holder) : null,
    preferredZones: json<string[]>(row.preferred_zones, []),
    availabilityNotes: rawNotes,
    status,
    onlineSince: row.online_since ? iso(row.online_since) : null,
    locale: (row.locale as RiderProfile["locale"]) ?? "en",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    dataMode: (row.data_mode as RiderProfile["dataMode"]) ?? "LIVE",
    ratingAvg,
    consecutiveDeclines: discState.consecutiveDeclines,
    coolingOffUntil: discState.coolingOffUntil,
    coolingOffReason: discState.coolingOffReason,
  };
}

export class PgStore implements RiderStore {
  private colsCache = new Map<string, Set<string>>();

  constructor(private sql: Sql) {}

  private async tableCols(table: string): Promise<Set<string>> {
    const cached = this.colsCache.get(table);
    if (cached) return cached;
    try {
      const rows = await this.sql.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_name = $1 and table_schema = any(current_schemas(false))",
        [table],
      );
      const cols = new Set(rows.map((r) => String(r.column_name)));
      this.colsCache.set(table, cols);
      return cols;
    } catch {
      return new Set();
    }
  }

  async getConfig(): Promise<PlatformConfig> {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select payload from platform_config where id = $1",
      ["default"],
    );
    let base = rows[0] ? json<PlatformConfig>(rows[0].payload, DEFAULT_CONFIG) : DEFAULT_CONFIG;

    // Check if platform_settings exists in the database (synced from HDmaster UmarOS)
    try {
      const hdSettings = await this.sql.query<{ settings_json: string }>(
        "select settings_json from platform_settings where org_id = 'org_orderking' limit 1",
      );
      if (hdSettings[0]?.settings_json) {
        const bag = JSON.parse(hdSettings[0].settings_json);
        const centralPricing = bag.central_pricing?.customRates ?? bag.central_pricing ?? {};
        const algo = bag.algorithm ?? {};
        const rd = bag.rider_discipline ?? bag.riderDiscipline ?? {};

        // 1. Floating cash limit & cooling off duration
        const floatingCashLimitInr = Number(
          centralPricing.floatingCashLimitInr ??
          bag.floatingCashLimitInr ??
          rd.floating_cash_limit_inr ??
          base.discipline?.floatingCashLimitInr ??
          2000,
        );
        const coolingOffDurationMinutes = Number(
          centralPricing.coolingOffDurationMinutes ??
          rd.cooling_off_duration_minutes ??
          base.discipline?.coolingOffDurationMinutes ??
          15,
        );

        if (rd || centralPricing.floatingCashLimitInr !== undefined) {
          base = {
            ...base,
            discipline: {
              enabled: rd.enabled ?? base.discipline?.enabled ?? true,
              floatingCashLimitInr,
              cancellationPenaltyBeforePickupInr: Number(rd.cancellation_penalty_before_pickup_inr ?? base.discipline?.cancellationPenaltyBeforePickupInr ?? 25),
              cancellationPenaltyPostPickupType: rd.cancellation_penalty_post_pickup_type ?? base.discipline?.cancellationPenaltyPostPickupType ?? "FULL_ORDER",
              cancellationPenaltyPostPickupCustomInr: Number(rd.cancellation_penalty_post_pickup_custom_inr ?? base.discipline?.cancellationPenaltyPostPickupCustomInr ?? 150),
              coolingOffConsecutiveRejections: Number(rd.cooling_off_consecutive_rejections ?? base.discipline?.coolingOffConsecutiveRejections ?? 3),
              coolingOffAcceptanceRateThresholdPct: Number(rd.cooling_off_acceptance_rate_threshold_pct ?? base.discipline?.coolingOffAcceptanceRateThresholdPct ?? 70),
              coolingOffDurationMinutes,
              upiDepositVpa: rd.upi_deposit_vpa ?? base.discipline?.upiDepositVpa ?? "orderking@ybl",
            },
          };
        }

        // 2. Base floors (Tier 1: ₹35, Tier 2: ₹30, Tier 3: ₹25)
        const tier1BaseFloorPaise = Math.round(
          Number(
            centralPricing.tier1FloorInr ??
            algo.tier1BaseFloorInr ??
            (centralPricing.cityTier === "TIER_1" ? centralPricing.riderBasePayInr : undefined) ??
            (algo.activeCityTier === "TIER_1" ? algo.riderBasePayoutInr : undefined) ??
            35,
          ) * 100,
        );
        const tier2BaseFloorPaise = Math.round(
          Number(
            centralPricing.tier2FloorInr ??
            algo.tier2BaseFloorInr ??
            (centralPricing.cityTier === "TIER_2" ? centralPricing.riderBasePayInr : undefined) ??
            (algo.activeCityTier === "TIER_2" ? algo.riderBasePayoutInr : undefined) ??
            30,
          ) * 100,
        );
        const tier3BaseFloorPaise = Math.round(
          Number(
            centralPricing.tier3FloorInr ??
            algo.tier3BaseFloorInr ??
            (centralPricing.cityTier === "TIER_3" ? centralPricing.riderBasePayInr : undefined) ??
            (algo.activeCityTier === "TIER_3" ? algo.riderBasePayoutInr : undefined) ??
            25,
          ) * 100,
        );

        const activeCityTier = (centralPricing.cityTier ?? algo.activeCityTier ?? "TIER_1") as "TIER_1" | "TIER_2" | "TIER_3";
        const pickupFeeInr = Number(centralPricing.riderPickupFeeInr ?? algo.riderPickupFeeInr ?? 20);
        const dropFeeInr = Number(centralPricing.riderDropFeeInr ?? algo.riderDropFeeInr ?? 15);
        const topBaseInr = bag.riderBasePaise != null ? Number(bag.riderBasePaise) / 100 : undefined;
        const basePayInr = Number(centralPricing.riderBasePayInr ?? algo.riderBasePayoutInr ?? topBaseInr ?? (pickupFeeInr + dropFeeInr));

        // 3. Progressive distance slab rates
        const topDistInr = bag.riderDistancePaise != null ? Number(bag.riderDistancePaise) / 100 : undefined;
        const slab1RatePaise = Math.round(
          Number(
            centralPricing.slab1RateInr ??
            algo.slab1RateInr ??
            centralPricing.riderPerKmRateInr ??
            algo.riderPerKmRateInr ??
            topDistInr ??
            12,
          ) * 100,
        );
        const slab2RatePaise = Math.round(
          Number(centralPricing.slab2RateInr ?? algo.slab2RateInr ?? 14) * 100,
        );
        const slab3RatePaise = Math.round(
          Number(centralPricing.slab3RateInr ?? algo.slab3RateInr ?? 16) * 100,
        );
        const topLdoInr = bag.riderLongDistanceBonusPaise != null ? Number(bag.riderLongDistanceBonusPaise) / 100 : undefined;
        const ldoBonusPaise = Math.round(
          Number(centralPricing.ldoBonusInr ?? algo.ldoBonusInr ?? topLdoInr ?? 20) * 100,
        );

        // 4. Wait pay rates
        const waitGraceMinutes = Number(
          centralPricing.riderWaitGraceMins ?? algo.riderWaitGraceMinutes ?? 6,
        );
        const waitRatePerMinPaise = Math.round(
          Number(
            centralPricing.riderWaitPayPerMinInr ?? algo.riderWaitPayPerMinInr ?? 1,
          ) * 100,
        );
        const waitCapPaise = Math.round(
          Number(
            centralPricing.riderWaitCapInr ?? algo.riderWaitCapInr ?? 30,
          ) * 100,
        );

        // 5. Payout cycle day & King AI autonomous resolution
        const payoutCycleDay = String(
          centralPricing.payoutCycleDay ?? centralPricing.payoutDay ?? "Wednesday",
        );
        const kingAiAutonomousResolution = Boolean(
          centralPricing.kingAiAutonomousResolution ?? algo.kingAiAutonomousResolution ?? true,
        );

        base = {
          ...base,
          payoutCycleDay,
          kingAiAutonomousResolution,
          payoutFrequency: payoutCycleDay.toLowerCase().includes("daily") ? "daily" : "weekly",
          pricing: {
            cityTier: activeCityTier,
            tier1BaseFloorPaise,
            tier2BaseFloorPaise,
            tier3BaseFloorPaise,
            pickupFeePaise: Math.round(pickupFeeInr * 100),
            dropFeePaise: Math.round(dropFeeInr * 100),
            basePayPaise: Math.round(basePayInr * 100),
            defaultRatePerKmPaise: slab1RatePaise,
            distanceSlabs: {
              slab1RatePerKmPaise: slab1RatePaise,
              slab2RatePerKmPaise: slab2RatePaise,
              slab3RatePerKmPaise: slab3RatePaise,
              ldoBonusPaise,
            },
            waitGraceMinutes,
            waitRatePerMinPaise,
            waitCapPaise,
            floatingCashLimitInr,
            coolingOffDurationMinutes,
            payoutCycleDay,
            kingAiAutonomousResolution,
          },
        };
      }
    } catch {
      /* platform_settings table may not exist in pure local tests */
    }

    return { ...DEFAULT_CONFIG, ...base };
  }

  async saveConfig(cfg: PlatformConfig): Promise<void> {
    await this.sql.query(
      `insert into platform_config (id, payload, updated_at)
       values ($1, $2::jsonb, now())
       on conflict (id) do update set payload = excluded.payload, updated_at = now()`,
      ["default", JSON.stringify(cfg)],
    );
  }

  async getRiderByUserId(userId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from riders where user_id = $1",
      [userId],
    );
    return rows[0] ? riderFromRow(rows[0]) : null;
  }

  async getRiderById(id: string) {
    const rows = await this.sql.query<Record<string, unknown>>("select * from riders where id = $1", [id]);
    return rows[0] ? riderFromRow(rows[0]) : null;
  }

  async upsertRider(r: RiderProfile) {
    const rawNotes = r.availabilityNotes ?? "";
    const { cleanNotes } = parseDisciplineNotes(rawNotes);
    const finalNotes = serializeDisciplineNotes(cleanNotes, {
      consecutiveDeclines: r.consecutiveDeclines ?? 0,
      coolingOffUntil: r.coolingOffUntil ?? null,
      coolingOffReason: r.coolingOffReason ?? null,
    });

    const params = [
      r.id,
      r.userId,
      r.fullName,
      r.phone,
      r.email,
      r.photoUrl,
      r.address,
      r.emergencyName,
      r.emergencyPhone,
      r.dateOfBirth,
      r.governmentIdType,
      r.governmentIdLast4,
      r.kycStatus,
      r.kycRejectReason,
      r.riderType,
      r.vehicleType,
      r.vehicleRegistration,
      r.licenceNumber ?? null,
      r.insuranceRef ?? null,
      r.payoutUpi ?? null,
      r.payoutBankLast4 ?? null,
      JSON.stringify(r.preferredZones),
      finalNotes,
      r.status,
      r.onlineSince,
      r.locale,
      r.createdAt,
      r.updatedAt,
      r.dataMode,
    ];

    const existingByUser = await this.sql.query<{ id: string }>(
      "select id from riders where user_id = $1 limit 1",
      [r.userId],
    );

    if (existingByUser.length > 0) {
      await this.sql.query(
        `update riders set
          full_name = $2, phone = $3, email = $4,
          photo_url = $5, address = $6,
          emergency_name = $7, emergency_phone = $8,
          date_of_birth = $9, government_id_type = $10,
          government_id_last4 = $11, kyc_status = $12,
          kyc_reject_reason = $13, rider_type = $14,
          vehicle_type = $15, vehicle_registration = $16,
          licence_number = $17, insurance_ref = $18,
          payout_upi = $19, payout_bank_last4 = $20,
          preferred_zones = $21, availability_notes = $22,
          status = $23, online_since = $24, locale = $25,
          updated_at = $26
         where user_id = $1`,
        [
          r.userId,
          r.fullName,
          r.phone,
          r.email,
          r.photoUrl,
          r.address,
          r.emergencyName,
          r.emergencyPhone,
          r.dateOfBirth,
          r.governmentIdType,
          r.governmentIdLast4,
          r.kycStatus,
          r.kycRejectReason,
          r.riderType,
          r.vehicleType,
          r.vehicleRegistration,
          r.licenceNumber ?? null,
          r.insuranceRef ?? null,
          r.payoutUpi ?? null,
          r.payoutBankLast4 ?? null,
          JSON.stringify(r.preferredZones),
          finalNotes,
          r.status,
          r.onlineSince,
          r.locale,
          r.updatedAt,
        ],
      );
    } else {
      await this.sql.query(
        `insert into riders (
          id, user_id, full_name, phone, email, photo_url, address,
          emergency_name, emergency_phone, date_of_birth, government_id_type,
          government_id_last4, kyc_status, kyc_reject_reason, rider_type,
          vehicle_type, vehicle_registration, licence_number, insurance_ref,
          payout_upi, payout_bank_last4, preferred_zones, availability_notes,
          status, online_since, locale, created_at, updated_at, data_mode
        ) values (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29
        )
        on conflict (id) do update set
          full_name = excluded.full_name, phone = excluded.phone, email = excluded.email,
          photo_url = excluded.photo_url, address = excluded.address,
          emergency_name = excluded.emergency_name, emergency_phone = excluded.emergency_phone,
          date_of_birth = excluded.date_of_birth, government_id_type = excluded.government_id_type,
          government_id_last4 = excluded.government_id_last4, kyc_status = excluded.kyc_status,
          kyc_reject_reason = excluded.kyc_reject_reason, rider_type = excluded.rider_type,
          vehicle_type = excluded.vehicle_type, vehicle_registration = excluded.vehicle_registration,
          licence_number = excluded.licence_number, insurance_ref = excluded.insurance_ref,
          payout_upi = excluded.payout_upi, payout_bank_last4 = excluded.payout_bank_last4,
          preferred_zones = excluded.preferred_zones, availability_notes = excluded.availability_notes,
          status = excluded.status, online_since = excluded.online_since, locale = excluded.locale,
          updated_at = excluded.updated_at`,
        params,
      );
    }

    const riderCols = await this.tableCols("riders");
    const isOnline = r.status === "ONLINE" || r.status === "BUSY" ? 1 : 0;
    const isOnlineBool = r.status === "ONLINE" || r.status === "BUSY";
    const primaryZone = Array.isArray(r.preferredZones) && r.preferredZones.length > 0 ? r.preferredZones[0] : null;
    const extraSets: string[] = [];
    const extraVals: unknown[] = [existingByUser[0]?.id ?? r.id];
    const pushExtra = (col: string, val: unknown) => {
      if (riderCols.has(col)) {
        extraVals.push(val);
        extraSets.push(`${col} = $${extraVals.length}`);
      }
    };
    pushExtra("online", isOnline);
    pushExtra("is_online", isOnlineBool);
    pushExtra("is_active", isOnlineBool);
    if (primaryZone) pushExtra("zone_id", primaryZone);
    if (r.vehicleRegistration != null) pushExtra("vehicle_number", r.vehicleRegistration);
    if (r.licenceNumber != null) pushExtra("dl_number", r.licenceNumber);
    if (r.pan != null) pushExtra("pan", r.pan);
    if (r.bankAccount != null) pushExtra("bank_account", r.bankAccount);
    if (r.bankIfsc != null) pushExtra("bank_ifsc", r.bankIfsc);
    if (r.bankHolder != null) pushExtra("bank_holder", r.bankHolder);

    if (extraSets.length > 0) {
      await this.sql
        .query(`update riders set ${extraSets.join(", ")} where id = $1`, extraVals)
        .catch(() => {});
    }

    // Sync KYC record into rider_kyc if table exists in shared PostgreSQL
    try {
      const kycCols = await this.tableCols("rider_kyc");
      if (
        kycCols.size > 0 &&
        (r.governmentIdLast4 || r.licenceNumber || r.vehicleRegistration || r.pan || r.bankAccount || r.payoutUpi)
      ) {
        const riderIdForKyc = existingByUser[0]?.id ?? r.id;
        const existingKyc = await this.sql.query<{ id: string }>(
          "select id from rider_kyc where rider_id = $1 or user_id = $2 limit 1",
          [riderIdForKyc, r.userId],
        );
        if (existingKyc.length > 0) {
          await this.sql.query(
            `update rider_kyc
             set full_name = $2, phone = $3, vehicle_type = $4,
                 vehicle_number = coalesce($5, vehicle_number),
                 dl_number = coalesce($6, dl_number),
                 pan = coalesce($7, pan),
                 aadhaar_last4 = coalesce($8, aadhaar_last4),
                 bank_account = coalesce($9, bank_account),
                 bank_ifsc = coalesce($10, bank_ifsc),
                 bank_holder = coalesce($11, bank_holder),
                 status = $12,
                 rejection_reason = $13,
                 verified_at = case when $12 = 'VERIFIED' then coalesce(verified_at, now()) else verified_at end,
                 updated_at = now()
             where id = $1`,
            [
              existingKyc[0].id,
              r.fullName,
              r.phone,
              r.vehicleType,
              r.vehicleRegistration ?? null,
              r.licenceNumber ?? null,
              r.pan ?? null,
              r.governmentIdLast4 ?? null,
              r.bankAccount ?? null,
              r.bankIfsc ?? null,
              r.bankHolder ?? null,
              r.kycStatus,
              r.kycRejectReason ?? null,
            ],
          );
        } else {
          await this.sql.query(
            `insert into rider_kyc (
              id, rider_id, user_id, full_name, phone, vehicle_type,
              vehicle_number, dl_number, pan, aadhaar_last4,
              bank_account, bank_ifsc, bank_holder, status, rejection_reason, verified_at, created_at, updated_at
            ) values (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
              case when $14 = 'VERIFIED' then now() else null end, now(), now()
            )`,
            [
              `rkyc_${riderIdForKyc}`,
              riderIdForKyc,
              r.userId,
              r.fullName,
              r.phone,
              r.vehicleType,
              r.vehicleRegistration ?? null,
              r.licenceNumber ?? null,
              r.pan ?? null,
              r.governmentIdLast4 ?? null,
              r.bankAccount ?? null,
              r.bankIfsc ?? null,
              r.bankHolder ?? null,
              r.kycStatus,
              r.kycRejectReason ?? null,
            ],
          );
        }
      }
    } catch {
      /* optional rider_kyc sync */
    }
  }

  async insertDocument(doc: RiderDocument, userId: string) {
    await this.sql.query(
      `insert into rider_documents (id, rider_id, user_id, kind, content_type, byte_size, data_url, status, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        doc.id,
        doc.riderId,
        userId,
        doc.kind,
        doc.contentType,
        doc.byteSize,
        doc.dataUrl,
        doc.status,
        doc.createdAt,
      ],
    );
  }

  async listDocuments(userId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from rider_documents where user_id = $1 order by created_at desc",
      [userId],
    );
    return rows.map(
      (r): RiderDocument => ({
        id: String(r.id),
        riderId: String(r.rider_id),
        kind: r.kind as RiderDocument["kind"],
        contentType: String(r.content_type),
        byteSize: num(r.byte_size),
        dataUrl: r.data_url ? String(r.data_url) : null,
        status: r.status as RiderDocument["status"],
        createdAt: iso(r.created_at),
      }),
    );
  }

  async getOpenOfferForRider(riderId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from dispatch_offers where rider_id = $1 and status = 'OPEN' order by created_at desc limit 1",
      [riderId],
    );
    return rows[0] ? offerFromRow(rows[0]) : null;
  }

  async getOfferById(id: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from dispatch_offers where id = $1",
      [id],
    );
    return rows[0] ? offerFromRow(rows[0]) : null;
  }

  async insertOffer(offer: DispatchOffer, userId: string) {
    await this.sql.query(
      `insert into dispatch_offers (id, rider_id, user_id, order_code, payload, status, expires_at, created_at, data_mode)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
      [
        offer.id,
        offer.riderId,
        userId,
        offer.orderCode,
        JSON.stringify(offer),
        offer.status,
        offer.expiresAt,
        offer.createdAt,
        offer.dataMode,
      ],
    );
  }

  async updateOffer(offer: DispatchOffer) {
    await this.sql.query(
      `update dispatch_offers set status = $2, payload = $3::jsonb where id = $1`,
      [offer.id, offer.status, JSON.stringify(offer)],
    );
    return true;
  }

  async casOffer(id: string, riderId: string, nextStatus: DispatchOffer["status"]) {
    const rows = await this.sql.query<Record<string, unknown>>(
      `update dispatch_offers
       set status = $3,
           payload = jsonb_set(coalesce(payload, '{}'::jsonb), '{status}', to_jsonb($3::text))
       where id = $1
         and rider_id = $2
         and status = 'OPEN'
         and ($3 = 'EXPIRED' or $3 = 'DECLINED' or expires_at > now())
       returning *`,
      [id, riderId, nextStatus],
    );
    if (!rows[0]) return null;
    const offer = offerFromRow(rows[0]);
    offer.status = nextStatus;
    await this.sql.query(`update dispatch_offers set payload = $2::jsonb where id = $1`, [
      id,
      JSON.stringify(offer),
    ]);
    return offer;
  }

  async getActiveDeliveryForRider(riderId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      `select * from deliveries
       where rider_id = $1
         and state not in ('DELIVERED','OFFER_EXPIRED','RIDER_DECLINED','RIDER_CANCELLED','DELIVERY_FAILED','ORDER_CANCELLED','OFFERED')
       order by created_at desc limit 1`,
      [riderId],
    );
    return rows[0] ? deliveryFromRow(rows[0]) : null;
  }

  async getActiveDeliveriesForRider(riderId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      `select * from deliveries
       where rider_id = $1
         and state not in ('DELIVERED','OFFER_EXPIRED','RIDER_DECLINED','RIDER_CANCELLED','DELIVERY_FAILED','ORDER_CANCELLED','OFFERED')
       order by created_at desc`,
      [riderId],
    );
    return rows.map((r) => deliveryFromRow(r));
  }

  async getDeliveryById(id: string) {
    const rows = await this.sql.query<Record<string, unknown>>("select * from deliveries where id = $1", [
      id,
    ]);
    return rows[0] ? deliveryFromRow(rows[0]) : null;
  }

  async listDeliveriesForUser(userId: string, range?: DateRange) {
    const rows = range
      ? await this.sql.query<Record<string, unknown>>(
          `select * from deliveries where user_id = $1 and created_at >= $2 and created_at <= $3 order by created_at desc`,
          [userId, range.from, range.to],
        )
      : await this.sql.query<Record<string, unknown>>(
          `select * from deliveries where user_id = $1 order by created_at desc`,
          [userId],
        );
    return rows.map(deliveryFromRow);
  }

  private async syncOrderEvent(
    orderId: string,
    fromStatus: string | null,
    toStatus: string,
    userId: string,
    riderId: string,
    action: string,
    note: string,
  ): Promise<void> {
    try {
      const cols = await this.tableCols("order_events");
      if (cols.size === 0) return;
      const evId = `oev_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      if (cols.has("previous_state") && cols.has("new_state")) {
        await this.sql.query(
          `INSERT INTO order_events (id, order_id, from_status, to_status, previous_state, new_state, actor_user_id, actor_role, actor, action, note, reason, created_at, at)
           SELECT $1::text, $2::text, $3::text, $4::text, $3::text, $4::text, $5::text, 'rider', $6::text, $7::text, $8::text, $8::text, now(), now()
           WHERE NOT (
             upper($4::text) = 'DELIVERED'
             AND EXISTS (
               SELECT 1 FROM order_events
               WHERE order_id = $2::text AND upper(coalesce(to_status, new_state, '')) = 'DELIVERED'
             )
           )
           AND coalesce(
             (SELECT upper(coalesce(to_status, new_state, '')) FROM order_events WHERE order_id = $2::text ORDER BY created_at DESC LIMIT 1),
             ''
           ) <> upper($4::text)`,
          [evId, orderId, fromStatus ?? "READY", toStatus, userId, riderId, action, note],
        );
      } else {
        await this.sql.query(
          `INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, actor_role, note, created_at)
           SELECT $1::text, $2::text, $3::text, $4::text, $5::text, 'rider', $6::text, now()
           WHERE NOT (
             upper($4::text) = 'DELIVERED'
             AND EXISTS (
               SELECT 1 FROM order_events
               WHERE order_id = $2::text AND upper(to_status) = 'DELIVERED'
             )
           )
           AND coalesce(
             (SELECT upper(to_status) FROM order_events WHERE order_id = $2::text ORDER BY created_at DESC LIMIT 1),
             ''
           ) <> upper($4::text)`,
          [evId, orderId, fromStatus ?? "READY", toStatus, userId, note],
        );
      }
    } catch {
      /* order_events optional in unit tests */
    }
  }

  async insertDelivery(d: Delivery) {
    await this.sql.query(
      `insert into deliveries (id, offer_id, rider_id, user_id, order_id, order_code, state, payload, created_at, updated_at, data_mode)
       values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
      [
        d.id,
        d.offerId,
        d.riderId,
        d.userId,
        d.orderId,
        d.orderCode,
        d.state,
        JSON.stringify(d),
        d.createdAt,
        d.updatedAt,
        d.dataMode,
      ],
    );
    // Do NOT mutate central order assignment when merely presenting an unaccepted OFFERED preview
    if (d.state === "OFFERED" || d.state === "OFFER_PRESENTED") {
      return;
    }
    // Ecosystem Sync: When rider accepts dispatch, assign rider_id and RIDER_ASSIGNED cleanly
    try {
      const orderCols = await this.tableCols("orders");
      if (orderCols.size > 0) {
        if (orderCols.has("state")) {
          await this.sql.query(
            `UPDATE orders
             SET status = 'RIDER_ASSIGNED',
                 state = 'RIDER_ASSIGNED',
                 rider_id = $1,
                 updated_at = now()
             WHERE id = $2 OR public_id = $2 OR id = $3 OR public_id = $3`,
            [d.riderId, d.orderId, d.orderCode],
          );
        } else {
          await this.sql.query(
            `UPDATE orders
             SET status = 'RIDER_ASSIGNED',
                 rider_id = $1,
                 updated_at = now()
             WHERE id = $2 OR public_id = $2 OR id = $3 OR public_id = $3`,
            [d.riderId, d.orderId, d.orderCode],
          );
        }
        await this.sql
          .query(`UPDATE riders SET active_order_id = $1, updated_at = now() WHERE id = $2 OR user_id = $3`, [
            d.orderId,
            d.riderId,
            d.userId,
          ])
          .catch(() => {});
        await this.sql
          .query(`UPDATE rider_dispatch_queue SET status = 'assigned' WHERE order_id = $1`, [d.orderId])
          .catch(() => {});
        await this.sql
          .query(
            `UPDATE dispatch_assignments SET status = 'ACCEPTED', responded_at = now() WHERE id = $1 OR (order_id = $2 AND rider_id = $3)`,
            [d.offerId, d.orderId, d.riderId],
          )
          .catch(() => {});
        await this.syncOrderEvent(
          d.orderId,
          "READY",
          "RIDER_ASSIGNED",
          d.userId,
          d.riderId,
          "rider.assigned",
          "Delivery partner accepted dispatch assignment",
        );
      }
    } catch {
      // Non-fatal if orders table is not in test schema
    }
  }

  async updateDelivery(d: Delivery) {
    await this.sql.query(
      `update deliveries set state = $2, payload = $3::jsonb, updated_at = $4 where id = $1 and user_id = $5`,
      [d.id, d.state, JSON.stringify(d), d.updatedAt, d.userId],
    );
    try {
      const orderCols = await this.tableCols("orders");
      if (orderCols.size === 0) return;

      const hasStateCol = orderCols.has("state");
      const hasPayoutCol = orderCols.has("rider_payout_paise");
      const updateOrder = async (canonicalStatus: string, extraSql = "", extraVals: unknown[] = []) => {
        const stateAssign = hasStateCol ? `state = '${canonicalStatus}', ` : "";
        await this.sql.query(
          `UPDATE orders
           SET status = '${canonicalStatus}',
               ${stateAssign}
               ${extraSql}
               updated_at = now()
           WHERE id = $1 OR public_id = $1 OR id = $2 OR public_id = $2`,
          [d.orderId, d.orderCode, ...extraVals],
        );
      };

      const clearActiveOrder = async () => {
        await this.sql
          .query(
            `UPDATE riders
             SET active_order_id = null,
                 status = CASE WHEN coalesce(is_online, false) OR coalesce(online, 0) = 1 THEN 'ONLINE' ELSE 'OFFLINE' END,
                 updated_at = now()
             WHERE (id = $1 OR user_id = $2) AND (active_order_id = $3 OR active_order_id IS NOT NULL)`,
            [d.riderId, d.userId, d.orderId],
          )
          .catch(() => {});
      };

      if (d.state === "PICKED_UP") {
        await updateOrder("PICKED_UP");
        await this.syncOrderEvent(
          d.orderId,
          "RIDER_ASSIGNED",
          "PICKED_UP",
          d.userId,
          d.riderId,
          "rider.picked_up",
          "Rider picked up parcel from restaurant",
        );
      } else if (d.state === "ON_THE_WAY" || d.state === "OUT_FOR_DELIVERY") {
        await updateOrder("ON_THE_WAY");
        await this.syncOrderEvent(
          d.orderId,
          "PICKED_UP",
          "ON_THE_WAY",
          d.userId,
          d.riderId,
          "rider.on_the_way",
          "Rider departed restaurant, order on the way",
        );
      } else if (d.state === "ARRIVED_AT_CUSTOMER") {
        await updateOrder("ARRIVING");
        await this.syncOrderEvent(
          d.orderId,
          "ON_THE_WAY",
          "ARRIVING",
          d.userId,
          d.riderId,
          "rider.arriving",
          "Rider arrived at customer doorstep",
        );
      } else if (d.state === "DELIVERED") {
        const finalPayoutPaise =
          d.earningsBreakdown?.totalPayoutPaise ?? enforcePayoutFloor(d.expectedPayoutPaise);
        const payoutAssign = hasPayoutCol ? "rider_payout_paise = $3, " : "";
        await updateOrder(
          "DELIVERED",
          `${payoutAssign}payment_status = CASE WHEN upper(coalesce(payment_method, '')) = 'COD' OR coalesce(is_cod, false) THEN 'CAPTURED' ELSE payment_status END, delivered_at = coalesce(delivered_at, now()),`,
          hasPayoutCol ? [finalPayoutPaise] : [],
        );
        await clearActiveOrder();
        await this.sql
          .query(`UPDATE rider_dispatch_queue SET status = 'completed' WHERE order_id = $1`, [d.orderId])
          .catch(() => {});
        await this.syncOrderEvent(
          d.orderId,
          "ARRIVING",
          "DELIVERED",
          d.userId,
          d.riderId,
          "rider.delivered",
          "Delivery completed and confirmed with customer OTP",
        );
      } else if (d.state === "CUSTOMER_UNAVAILABLE") {
        await updateOrder("CUSTOMER_UNAVAILABLE");
        await clearActiveOrder();
        await this.syncOrderEvent(
          d.orderId,
          "ARRIVING",
          "CUSTOMER_UNAVAILABLE",
          d.userId,
          d.riderId,
          "rider.customer_unavailable",
          d.failReason || "Customer unavailable at doorstep",
        );
      } else if (d.state === "RIDER_CANCELLED") {
        await updateOrder("RIDER_CANCELLED");
        await clearActiveOrder();
        await this.sql
          .query(`UPDATE rider_dispatch_queue SET status = 'queued' WHERE order_id = $1`, [d.orderId])
          .catch(() => {});
        await this.syncOrderEvent(
          d.orderId,
          "RIDER_ASSIGNED",
          "RIDER_CANCELLED",
          d.userId,
          d.riderId,
          "rider.cancelled",
          d.cancelReason || "Rider cancelled assignment",
        );
      } else if (d.state === "DELIVERY_FAILED") {
        await updateOrder("DELIVERY_FAILED");
        await clearActiveOrder();
        await this.syncOrderEvent(
          d.orderId,
          "ARRIVING",
          "DELIVERY_FAILED",
          d.userId,
          d.riderId,
          "rider.delivery_failed",
          d.failReason || "Delivery failed",
        );
      }
    } catch {
      // Non-fatal
    }
  }

  async insertEvent(e: DeliveryEvent, userId: string) {
    await this.sql.query(
      `insert into delivery_events (id, delivery_id, user_id, previous_state, new_state, actor, actor_id, reason, at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.id, e.deliveryId, userId, e.previousState, e.newState, e.actor, e.actorId, e.reason, e.at],
    );
  }

  async listEvents(deliveryId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from delivery_events where delivery_id = $1 order by at",
      [deliveryId],
    );
    return rows.map(
      (r): DeliveryEvent => ({
        id: String(r.id),
        deliveryId: String(r.delivery_id),
        previousState: (r.previous_state as DeliveryEvent["previousState"]) ?? null,
        newState: r.new_state as DeliveryEvent["newState"],
        actor: r.actor as DeliveryEvent["actor"],
        actorId: String(r.actor_id),
        reason: r.reason ? String(r.reason) : null,
        at: iso(r.at),
      }),
    );
  }

  async getOtp(deliveryId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from delivery_otps where delivery_id = $1",
      [deliveryId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      deliveryId: String(r.delivery_id),
      hash: String(r.hash),
      salt: String(r.salt),
      attempts: num(r.attempts),
      verifiedAt: r.verified_at ? iso(r.verified_at) : null,
      simulatedPlain: null,
    } satisfies OtpRecord;
  }

  async saveOtp(rec: OtpRecord, userId: string) {
    await this.sql.query(
      `insert into delivery_otps (delivery_id, user_id, hash, salt, attempts, verified_at, simulated_plain)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (delivery_id) do update set
         attempts = excluded.attempts, verified_at = excluded.verified_at`,
      [rec.deliveryId, userId, rec.hash, rec.salt, rec.attempts, rec.verifiedAt, null],
    );
  }

  async insertPod(p: ProofOfDelivery, userId: string) {
    await this.sql.query(
      `insert into proof_of_delivery (id, delivery_id, rider_id, user_id, method, photo_content_type, photo_bytes, photo_data_url, captured_at, data_mode)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        p.id,
        p.deliveryId,
        p.riderId,
        userId,
        p.method,
        p.photoContentType,
        p.photoBytes,
        p.photoDataUrl,
        p.capturedAt,
        p.dataMode,
      ],
    );
  }

  async listPod(deliveryId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from proof_of_delivery where delivery_id = $1",
      [deliveryId],
    );
    return rows.map(
      (r): ProofOfDelivery => ({
        id: String(r.id),
        deliveryId: String(r.delivery_id),
        riderId: String(r.rider_id),
        method: r.method as ProofOfDelivery["method"],
        photoContentType: r.photo_content_type ? String(r.photo_content_type) : null,
        photoBytes: r.photo_bytes == null ? null : num(r.photo_bytes),
        photoDataUrl: r.photo_data_url ? String(r.photo_data_url) : null,
        capturedAt: iso(r.captured_at),
        dataMode: (r.data_mode as ProofOfDelivery["dataMode"]) ?? "LIVE",
      }),
    );
  }

  async getCash(deliveryId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from cash_reconciliation where delivery_id = $1",
      [deliveryId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      deliveryId: String(r.delivery_id),
      riderId: String(r.rider_id),
      expectedPaise: num(r.expected_paise),
      collectedPaise: r.collected_paise == null ? null : num(r.collected_paise),
      state: r.state as CashReconciliation["state"],
      exceptionReason: r.exception_reason ? String(r.exception_reason) : null,
      updatedAt: iso(r.updated_at),
    } satisfies CashReconciliation;
  }

  async saveCash(c: CashReconciliation, userId: string) {
    await this.sql.query(
      `insert into cash_reconciliation (delivery_id, rider_id, user_id, expected_paise, collected_paise, state, exception_reason, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (delivery_id) do update set
         collected_paise = excluded.collected_paise, state = excluded.state,
         exception_reason = excluded.exception_reason, updated_at = excluded.updated_at`,
      [
        c.deliveryId,
        c.riderId,
        userId,
        c.expectedPaise,
        c.collectedPaise,
        c.state,
        c.exceptionReason,
        c.updatedAt,
      ],
    );

    // Also record into cash_collections ledger if collected
    if (c.collectedPaise != null && (c.state === "COLLECTED" || c.state === "RECONCILED")) {
      try {
        await this.sql.query(
          `create table if not exists cash_collections (
            id text primary key,
            rider_id text not null,
            user_id text not null,
            delivery_id text not null unique,
            amount_paise integer not null,
            status text not null default 'COLLECTED',
            collected_at timestamptz not null default now()
          )`
        );
        await this.sql.query(
          `insert into cash_collections (id, rider_id, user_id, delivery_id, amount_paise, status, collected_at)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (delivery_id) do update set
             amount_paise = excluded.amount_paise,
             status = excluded.status,
             collected_at = excluded.collected_at`,
          [
            `cc_${c.deliveryId}`,
            c.riderId,
            userId,
            c.deliveryId,
            c.collectedPaise,
            c.state,
            c.updatedAt,
          ]
        );
      } catch {
        // Fallback gracefully
      }
    }

    try {
      const riderCols = await this.tableCols("riders");
      if (riderCols.has("cash_collected_paise") && riderCols.has("cash_reconciled_paise")) {
        const totals = await this.sql.query<{ collected: number; reconciled: number }>(
          `select
             coalesce(sum(case when state in ('COLLECTED', 'RECONCILED') then coalesce(collected_paise, 0) else 0 end), 0)::int as collected,
             coalesce(sum(case when state = 'RECONCILED' then coalesce(collected_paise, 0) else 0 end), 0)::int as reconciled
           from cash_reconciliation
           where rider_id = $1`,
          [c.riderId],
        );
        await this.sql.query(
          `update riders
           set cash_collected_paise = $1,
               cash_reconciled_paise = $2,
               updated_at = now()
           where id = $3`,
          [num(totals[0]?.collected), num(totals[0]?.reconciled), c.riderId],
        );
      }
    } catch {
      /* optional rider float counter sync */
    }
  }

  async appendEarning(line: EarningLine, userId: string) {
    await this.sql.query(
      `insert into rider_earnings (id, rider_id, user_id, delivery_id, order_code, kind, amount_paise, note, at, data_mode)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        line.id,
        line.riderId,
        userId,
        line.deliveryId,
        line.orderCode,
        line.kind,
        line.amountPaise,
        line.note,
        line.at,
        line.dataMode,
      ],
    );
  }

  async listEarnings(userId: string, range?: DateRange) {
    const rows = range
      ? await this.sql.query<Record<string, unknown>>(
          `select * from rider_earnings where user_id = $1 and at >= $2 and at <= $3 order by at desc`,
          [userId, range.from, range.to],
        )
      : await this.sql.query<Record<string, unknown>>(
          `select * from rider_earnings where user_id = $1 order by at desc`,
          [userId],
        );
    return rows.map(
      (r): EarningLine => ({
        id: String(r.id),
        riderId: String(r.rider_id),
        deliveryId: r.delivery_id ? String(r.delivery_id) : null,
        orderCode: r.order_code ? String(r.order_code) : null,
        kind: r.kind as EarningLine["kind"],
        amountPaise: num(r.amount_paise),
        note: String(r.note ?? ""),
        at: iso(r.at),
        dataMode: (r.data_mode as EarningLine["dataMode"]) ?? "LIVE",
      }),
    );
  }

  async mutateEarning(_id: string): Promise<never> {
    throw new RiderError("EARNINGS_IMMUTABLE", "Historical earnings cannot be changed", 403);
  }

  async listSettlements(userId: string) {
    const lineCols = await this.tableCols("settlement_lines");
    if (lineCols.has("restaurant_id") && lineCols.has("batch_id")) {
      const rider = await this.getRiderByUserId(userId);
      if (!rider) return [];
      const rows = await this.sql.query<Record<string, unknown>>(
        `select * from settlement_batches
         where upper(coalesce(party_type, entity_type, '')) = 'RIDER'
           and (party_id = $1 or entity_id = $1)
         order by coalesce(period_end, created_at) desc`,
        [rider.id],
      );
      return rows.map(
        (r): Settlement => ({
          id: String(r.id),
          riderId: String(r.party_id ?? r.entity_id ?? rider.id),
          periodStart: r.period_start ? iso(r.period_start) : iso(r.created_at),
          periodEnd: r.period_end ? iso(r.period_end) : iso(r.created_at),
          amountPaise: num(r.net_payout_paise ?? r.net_paise ?? r.payable_paise ?? r.total_payable_paise),
          status: (String(r.status ?? r.state ?? "PENDING").toUpperCase() === "PAID" ? "PAID" : "PENDING") as Settlement["status"],
          confirmedPaidAt: r.settled_at ? iso(r.settled_at) : null,
          dataMode: "LIVE",
        }),
      );
    }

    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from settlement_lines where user_id = $1 order by period_end desc",
      [userId],
    );
    return rows.map(
      (r): Settlement => ({
        id: String(r.id),
        riderId: String(r.rider_id),
        periodStart: String(r.period_start),
        periodEnd: String(r.period_end),
        amountPaise: num(r.amount_paise),
        status: r.status as Settlement["status"],
        confirmedPaidAt: r.confirmed_paid_at ? iso(r.confirmed_paid_at) : null,
        dataMode: (r.data_mode as Settlement["dataMode"]) ?? "LIVE",
      }),
    );
  }

  async insertSettlement(s: Settlement, userId: string) {
    const lineCols = await this.tableCols("settlement_lines");
    if (lineCols.has("restaurant_id") && lineCols.has("batch_id")) {
      const batchCols = await this.tableCols("settlement_batches");
      const rider = await this.getRiderById(s.riderId);
      const colNames: string[] = [];
      const vals: unknown[] = [];
      const add = (col: string, val: unknown) => {
        if (batchCols.has(col)) {
          colNames.push(col);
          vals.push(val);
        }
      };
      add("id", s.id);
      add("org_id", "org_orderking");
      add("party_type", "RIDER");
      add("party_id", s.riderId);
      add("party_name", rider?.fullName || "OrderKing Delivery Partner");
      add("entity_type", "RIDER");
      add("entity_id", s.riderId);
      add("batch_id", s.id);
      add("payable_paise", s.amountPaise);
      add("total_payable_paise", s.amountPaise);
      add("gross_paise", s.amountPaise);
      add("gross_amount_paise", s.amountPaise);
      add("net_paise", s.amountPaise);
      add("net_payout_paise", s.amountPaise);
      add("fee_paise", 0);
      add("deductions_paise", 0);
      add("commission_paise", 0);
      add("gst_paise", 0);
      add("status", s.status);
      add("state", s.status);
      add("period_start", s.periodStart);
      add("period_end", s.periodEnd);
      add("settled_at", s.confirmedPaidAt);
      add("data_label", "ACTUAL");
      const placeholders = vals.map((_, i) => `$${i + 1}`).join(",");
      await this.sql.query(
        `insert into settlement_batches (${colNames.join(",")}) values (${placeholders}) on conflict (id) do nothing`,
        vals,
      );
      return;
    }

    await this.sql.query(
      `insert into settlement_lines (id, rider_id, user_id, period_start, period_end, amount_paise, status, confirmed_paid_at, data_mode)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        s.id,
        s.riderId,
        userId,
        s.periodStart,
        s.periodEnd,
        s.amountPaise,
        s.status,
        s.confirmedPaidAt,
        s.dataMode,
      ],
    );
  }

  async updateSettlementStatus(
    id: string,
    userId: string,
    status: Settlement["status"],
    confirmedPaidAt: string | null,
  ) {
    const lineCols = await this.tableCols("settlement_lines");
    if (lineCols.has("restaurant_id") && lineCols.has("batch_id")) {
      const rider = await this.getRiderByUserId(userId);
      if (!rider) return;
      await this.sql.query(
        `update settlement_batches
         set status = $3, state = $3, settled_at = $4, updated_at = now()
         where id = $1 and (party_id = $2 or entity_id = $2)`,
        [id, rider.id, status, confirmedPaidAt],
      );
      return;
    }

    await this.sql.query(
      `update settlement_lines set status = $3, confirmed_paid_at = $4
       where id = $1 and user_id = $2`,
      [id, userId, status, confirmedPaidAt],
    );
  }

  async insertTicket(t: SupportTicket, userId: string) {
    const cols = await this.tableCols("support_tickets");
    if (cols.has("rider_id") && cols.has("delivery_id") && cols.has("updated_at")) {
      await this.sql.query(
        `insert into support_tickets (id, rider_id, user_id, delivery_id, topic, message, status, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [t.id, t.riderId, userId, t.deliveryId, t.topic, t.message, t.status, t.createdAt, t.updatedAt],
      );
    } else {
      await this.sql.query(
        `insert into support_tickets (id, user_id, order_id, topic, message, status, created_at)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [t.id, userId, t.deliveryId, t.topic, t.message, t.status, t.createdAt],
      );
    }

    // Synchronize to central operations tickets table
    try {
      await this.sql.query(
        `insert into tickets (id, org_id, queue, category, status, priority, subject, rider_id, order_id, sla_minutes, opened_at, data_mode)
         values ($1, 'org_orderking', 'rider', $2, 'OPEN', 'HIGH', $3, $4, $5, 30, now(), 'ACTUAL')
         on conflict (id) do nothing`,
        [t.id, t.topic, `Rider ticket: ${t.topic}`, t.riderId, t.deliveryId || null],
      );
      await this.sql.query(
        `insert into ticket_messages (id, ticket_id, org_id, visibility, author_type, author_employee_id, body, created_at)
         values ($1, $2, 'org_orderking', 'public', 'rider', null, $3, now())
         on conflict (id) do nothing`,
        ["tm_" + t.id, t.id, t.message],
      );
    } catch {
      /* central tickets sync optional */
    }
  }

  async listTickets(userId: string) {
    const rider = await this.getRiderByUserId(userId);
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from support_tickets where user_id = $1 order by created_at desc",
      [userId],
    );
    return rows.map(
      (r): SupportTicket => ({
        id: String(r.id),
        riderId: String(r.rider_id ?? rider?.id ?? ""),
        deliveryId: (r.delivery_id ?? r.order_id) ? String(r.delivery_id ?? r.order_id) : null,
        topic: r.topic as SupportTicket["topic"],
        message: String(r.message),
        status: r.status as SupportTicket["status"],
        createdAt: iso(r.created_at),
        updatedAt: iso(r.updated_at ?? r.created_at),
      }),
    );
  }

  async insertSafety(s: SafetyIncident, userId: string) {
    await this.sql.query(
      `insert into safety_incidents (id, rider_id, user_id, delivery_id, kind, note, lat, lng, created_at, emergency_dispatched)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        s.id,
        s.riderId,
        userId,
        s.deliveryId,
        s.kind,
        s.note,
        s.location?.lat ?? null,
        s.location?.lng ?? null,
        s.createdAt,
        false,
      ],
    );
  }

  async listSafety(userId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from safety_incidents where user_id = $1 order by created_at desc",
      [userId],
    );
    return rows.map(
      (r): SafetyIncident => ({
        id: String(r.id),
        riderId: String(r.rider_id),
        deliveryId: r.delivery_id ? String(r.delivery_id) : null,
        kind: r.kind as SafetyIncident["kind"],
        note: String(r.note ?? ""),
        location:
          r.lat == null || r.lng == null ? null : { lat: num(r.lat), lng: num(r.lng) },
        createdAt: iso(r.created_at),
        emergencyDispatched: false,
      }),
    );
  }

  async insertNotification(n: InAppNotification) {
    const cols = await this.tableCols("notifications");
    if (cols.has("read")) {
      await this.sql.query(
        `insert into notifications (id, user_id, title, body, kind, read, created_at)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [n.id, n.userId, n.title, n.body, n.kind, n.read, n.createdAt],
      );
    } else {
      await this.sql.query(
        `insert into notifications (id, user_id, title, body, kind, is_read, read_at, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [n.id, n.userId, n.title, n.body, n.kind, n.read, n.read ? n.createdAt : null, n.createdAt],
      );
    }
  }

  async listNotifications(userId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from notifications where user_id = $1 order by created_at desc limit 40",
      [userId],
    );
    return rows.map(
      (r): InAppNotification => ({
        id: String(r.id),
        userId: String(r.user_id),
        title: String(r.title),
        body: String(r.body),
        kind: (r.kind ?? r.type ?? "ACCOUNT") as InAppNotification["kind"],
        read: Boolean(r.read ?? r.is_read ?? r.read_at != null),
        createdAt: iso(r.created_at),
      }),
    );
  }

  async appendAudit(a: AuditLog) {
    const cols = await this.tableCols("audit_logs");
    if (cols.has("actor_id") && cols.has("resource")) {
      await this.sql.query(
        `insert into audit_logs (id, actor_id, action, resource, resource_id, at, meta)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [a.id, a.actorId, a.action, a.resource, a.resourceId, a.at, a.meta],
      );
    } else {
      const metadataJson = JSON.stringify({ meta: a.meta, resource: a.resource, resourceId: a.resourceId });
      await this.sql.query(
        `insert into audit_logs (id, actor_user_id, actor_role, user_id, org_id, action, entity, entity_id, target_type, target_id, detail, metadata, created_at, at)
         values ($1,$2,'rider',$2,'org_orderking',$3,$4,$5,$4,$5,$6,$7::jsonb,$8,$8)`,
        [a.id, a.actorId, a.action, a.resource, a.resourceId, a.meta, metadataJson, a.at],
      );
    }
  }

  async insertSignal(s: FraudSignal, userId: string) {
    await this.sql.query(
      `insert into fraud_signals (id, rider_id, user_id, delivery_id, kind, detail, stage, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [s.id, s.riderId, userId, s.deliveryId, s.kind, s.detail, s.stage, s.createdAt],
    );
  }

  async getIdempotency(userId: string, key: string) {
    const cols = await this.tableCols("idempotency_keys");
    if (cols.has("user_id")) {
      const rows = await this.sql.query<Record<string, unknown>>(
        "select * from idempotency_keys where user_id = $1 and key = $2",
        [userId, key],
      );
      const r = rows[0];
      if (!r) return null;
      return {
        userId: String(r.user_id),
        key: String(r.key),
        action: String(r.action),
        resourceId: String(r.resource_id),
        responseJson: String(r.response_json),
        createdAt: iso(r.created_at),
      } satisfies IdempotencyRecord;
    }

    const scopedKey = `${userId}:${key}`;
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from idempotency_keys where key = $1",
      [scopedKey],
    );
    const r = rows[0];
    if (!r) return null;
    const raw = String(r.response_json ?? "");
    let resourceId = "";
    let responseJson = raw;
    try {
      const parsed = JSON.parse(raw) as { __okWrap?: boolean; resourceId?: string; responseJson?: string };
      if (parsed && parsed.__okWrap) {
        resourceId = String(parsed.resourceId ?? "");
        responseJson = String(parsed.responseJson ?? "");
      }
    } catch {
      /* raw JSON */
    }
    return {
      userId,
      key,
      action: String(r.action),
      resourceId,
      responseJson,
      createdAt: iso(r.created_at),
    } satisfies IdempotencyRecord;
  }

  async saveIdempotency(r: IdempotencyRecord) {
    const cols = await this.tableCols("idempotency_keys");
    if (cols.has("user_id")) {
      await this.sql.query(
        `insert into idempotency_keys (user_id, key, action, resource_id, response_json, created_at)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (user_id, key) do nothing`,
        [r.userId, r.key, r.action, r.resourceId, r.responseJson, r.createdAt],
      );
      return;
    }

    const scopedKey = `${r.userId}:${r.key}`;
    const wrapped = JSON.stringify({
      __okWrap: true,
      resourceId: r.resourceId,
      responseJson: r.responseJson,
    });
    await this.sql.query(
      `insert into idempotency_keys (key, org_id, employee_id, action, response_json, created_at)
       values ($1, 'org_orderking', $2, $3, $4, $5)
       on conflict (key) do nothing`,
      [scopedKey, r.userId, r.action, wrapped, r.createdAt],
    );
  }

  async insertLocation(p: LocationPing, userId: string) {
    await this.sql.query(
      `insert into location_pings (id, rider_id, user_id, delivery_id, lat, lng, accuracy_m, at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [p.id, p.riderId, userId, p.deliveryId, p.point.lat, p.point.lng, p.accuracyM, p.at],
    );

    const riderCols = await this.tableCols("riders");
    if (riderCols.has("lat") && riderCols.has("lng")) {
      await this.sql
        .query(`update riders set current_location = $1, lat = $2, lng = $3, updated_at = now() where id = $4`, [
          JSON.stringify(p.point),
          p.point.lat,
          p.point.lng,
          p.riderId,
        ])
        .catch(() => {});
    } else {
      await this.sql.query(`update riders set current_location = $1 where id = $2`, [
        JSON.stringify(p.point),
        p.riderId,
      ]);
    }

    let orderIdForPing: string | null = null;
    if (p.deliveryId) {
      try {
        const delRows = await this.sql.query<{ order_id: string }>(
          `select order_id from deliveries where id = $1 limit 1`,
          [p.deliveryId],
        );
        orderIdForPing = delRows[0]?.order_id ?? null;
        if (orderIdForPing) {
          await this.sql.query(
            `update orders
             set rider_lat = $1, rider_lng = $2, last_ping_at = now()
             where id = $3 or public_id = $3`,
            [p.point.lat, p.point.lng, orderIdForPing],
          );
        }
      } catch {
        /* orders table optional in unit tests */
      }
    }

    // Mirror telemetry into central GPS tables when present
    try {
      const pingCols = await this.tableCols("rider_location_pings");
      if (pingCols.size > 0) {
        await this.sql.query(
          `insert into rider_location_pings (id, org_id, rider_id, order_id, lat, lng, accuracy_m, recorded_at)
           values ($1, 'org_orderking', $2, $3, $4, $5, $6, $7)
           on conflict (id) do nothing`,
          [p.id, p.riderId, orderIdForPing, p.point.lat, p.point.lng, p.accuracyM ?? 0, p.at],
        );
      }
      const telCols = await this.tableCols("rider_gps_telemetry");
      if (telCols.size > 0) {
        await this.sql.query(
          `insert into rider_gps_telemetry (ping_id, rider_id, order_id, lat, lng, recorded_at)
           values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
          [p.riderId, orderIdForPing, p.point.lat, p.point.lng, p.at],
        );
      }
    } catch {
      /* optional central GPS mirror */
    }
  }

  async pruneLocations(userId: string, keepAfterIso: string, maxRows: number) {
    await this.sql.query(`delete from location_pings where user_id = $1 and at < $2`, [
      userId,
      keepAfterIso,
    ]);
    await this.sql.query(
      `delete from location_pings where id in (
         select id from location_pings where user_id = $1
         order by at desc offset $2
       )`,
      [userId, maxRows],
    );
  }

  async latestLocation(userId: string) {
    const rows = await this.sql.query<Record<string, unknown>>(
      "select * from location_pings where user_id = $1 order by at desc limit 1",
      [userId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      riderId: String(r.rider_id),
      deliveryId: r.delivery_id ? String(r.delivery_id) : null,
      point: { lat: num(r.lat), lng: num(r.lng) },
      accuracyM: r.accuracy_m == null ? null : num(r.accuracy_m),
      at: iso(r.at),
    } satisfies LocationPing;
  }

  async hitRateLimit(userId: string, action: string, windowMs: number, max: number) {
    const since = new Date(Date.now() - windowMs).toISOString();
    const rows = await this.sql.query<{ n: number }>(
      `select count(*)::int as n from rate_limit_hits where user_id = $1 and action = $2 and at >= $3`,
      [userId, action, since],
    );
    await this.sql.query(`insert into rate_limit_hits (user_id, action, at) values ($1,$2,now())`, [
      userId,
      action,
    ]);
    return num(rows[0]?.n) >= max;
  }

  async resolveOrderOtp(orderIdOrCode: string): Promise<string | null> {
    try {
      const orderCols = await this.tableCols("orders");
      if (!orderCols.has("delivery_otp")) return null;
      const rows = await this.sql.query<{ delivery_otp: string | null }>(
        `select delivery_otp from orders where id = $1 or public_id = $1 limit 1`,
        [orderIdOrCode],
      );
      const raw = rows[0]?.delivery_otp?.trim();
      return raw && /^\d{4}$/.test(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  async listServiceZones(): Promise<
    Array<{
      id: string;
      cityId: string;
      name: string;
      deliveryBasePaise: number;
      deliveryPerKmPaise: number;
      radiusKm: number;
      centerLat: number;
      centerLng: number;
    }>
  > {
    try {
      const zoneCols = await this.tableCols("service_zones");
      if (zoneCols.size === 0) return [];
      const rows = await this.sql.query<Record<string, unknown>>(
        `select id, city_id, name, delivery_base_paise, delivery_per_km_paise, radius_km, center_lat, center_lng
         from service_zones
         where coalesce(active, true) = true
         order by name asc`,
      );
      return rows.map((z) => ({
        id: String(z.id),
        cityId: String(z.city_id ?? ""),
        name: String(z.name ?? ""),
        deliveryBasePaise: num(z.delivery_base_paise),
        deliveryPerKmPaise: num(z.delivery_per_km_paise),
        radiusKm: num(z.radius_km),
        centerLat: num(z.center_lat),
        centerLng: num(z.center_lng),
      }));
    } catch {
      return [];
    }
  }

  async findLiveOffersFromPostgres(rider: RiderProfile, maxRadiusKm = 18): Promise<DispatchOffer[]> {
    try {
      const orderCols = await this.tableCols("orders");
      if (orderCols.size === 0) return [];

      // 1. Check dispatch_assignments targeting this rider first
      const daCols = await this.tableCols("dispatch_assignments");
      let rows: Record<string, unknown>[] = [];
      if (daCols.size > 0) {
        rows = await this.sql.query<Record<string, unknown>>(
          `select
             da.id as assign_id,
             da.distance_km as assign_distance_km,
             da.distance_m as assign_distance_m,
             da.bounty_paise as assign_bounty_paise,
             da.offered_at as assign_offered_at,
             o.*,
             r.id as rest_id,
             r.name as rest_name,
             r.address as rest_address,
             r.service_area as rest_area,
             r.phone_masked as rest_phone_masked,
             r.phone as rest_phone,
             r.lat as rest_lat,
             r.lng as rest_lng,
             ro.address_line as outlet_address,
             ro.area as outlet_area,
             ro.lat as outlet_lat,
             ro.lng as outlet_lng,
             ro.phone as outlet_phone,
             sz.name as zone_name
           from dispatch_assignments da
           join orders o on (o.id = da.order_id or o.public_id = da.order_id)
           left join restaurants r on r.id = o.restaurant_id
           left join restaurant_outlets ro on ro.id = o.outlet_id
           left join service_zones sz on sz.id = o.zone_id
           where da.rider_id = $1
             and upper(coalesce(da.status, '')) in ('OFFERED', 'PENDING')
             and upper(coalesce(o.status, o.state, '')) in ('PLACED', 'CONFIRMED', 'PREPARING', 'READY')
             and (o.rider_id is null or o.rider_id = $1)
           order by da.offered_at desc
           limit 3`,
          [rider.id],
        );
      }

      // 2. Fallback to open rider_dispatch_queue or unassigned live kitchen orders
      if (rows.length === 0 && rider.status === "ONLINE") {
        rows = await this.sql.query<Record<string, unknown>>(
          `select
             null::text as assign_id,
             null::numeric as assign_distance_km,
             null::numeric as assign_distance_m,
             null::int as assign_bounty_paise,
             coalesce(rdq.queued_at, o.ready_at, o.placed_at, now()) as assign_offered_at,
             rdq.pickup_lat as q_pickup_lat,
             rdq.pickup_lng as q_pickup_lng,
             rdq.pickup_address as q_pickup_address,
             rdq.pickup_instructions as q_pickup_instructions,
             o.*,
             r.id as rest_id,
             r.name as rest_name,
             r.address as rest_address,
             r.service_area as rest_area,
             r.phone_masked as rest_phone_masked,
             r.phone as rest_phone,
             r.lat as rest_lat,
             r.lng as rest_lng,
             ro.address_line as outlet_address,
             ro.area as outlet_area,
             ro.lat as outlet_lat,
             ro.lng as outlet_lng,
             ro.phone as outlet_phone,
             sz.name as zone_name
           from orders o
           left join rider_dispatch_queue rdq on rdq.order_id = o.id and rdq.status = 'queued'
           left join restaurants r on r.id = o.restaurant_id
           left join restaurant_outlets ro on ro.id = o.outlet_id
           left join service_zones sz on sz.id = o.zone_id
           where upper(coalesce(o.status, o.state, '')) in ('READY', 'PREPARING', 'CONFIRMED')
             and o.rider_id is null
             and coalesce(upper(o.data_mode), upper(o.data_label), 'ACTUAL') <> 'DEMO'
           order by
             case when upper(coalesce(o.status, o.state, '')) = 'READY' then 0
                  when upper(coalesce(o.status, o.state, '')) = 'PREPARING' then 1
                  else 2 end,
             o.placed_at desc
           limit 5`,
        );
      }

      const riderLoc = await this.latestLocation(rider.userId);
      const now = Date.now();
      const offers: DispatchOffer[] = [];

      for (const o of rows) {
        const orderId = String(o.id);
        const orderNum = String(o.order_number || o.public_id || o.id);
        const pickupLat = num(o.q_pickup_lat ?? o.outlet_lat ?? o.rest_lat);
        const pickupLng = num(o.q_pickup_lng ?? o.outlet_lng ?? o.rest_lng);
        const addrSnap = json<Record<string, unknown>>(o.delivery_address_json ?? o.address_snapshot, {});
        const dropLat = num(o.delivery_lat ?? addrSnap.lat ?? pickupLat);
        const dropLng = num(o.delivery_lng ?? addrSnap.lng ?? pickupLng);

        const hasCoords = pickupLat !== 0 && pickupLng !== 0;
        const riderToPickupKm =
          riderLoc && hasCoords ? Math.round(haversineKm(riderLoc.point, { lat: pickupLat, lng: pickupLng }) * 10) / 10 : 0;
        if (riderLoc && hasCoords && riderToPickupKm > maxRadiusKm) continue;

        const pickupToDropKm =
          o.assign_distance_km != null
            ? num(o.assign_distance_km)
            : o.assign_distance_m != null
              ? Math.round((num(o.assign_distance_m) / 1000) * 10) / 10
              : hasCoords && dropLat !== 0 && dropLng !== 0
                ? Math.round(haversineKm({ lat: pickupLat, lng: pickupLng }, { lat: dropLat, lng: dropLng }) * 10) / 10
                : 2.5;
        const totalKm = Math.round((riderToPickupKm + pickupToDropKm) * 10) / 10;

        const paymentMethod = String(o.payment_method ?? "").toUpperCase();
        const isCod = paymentMethod === "COD" || o.is_cod === true;
        const codAmountPaise = isCod ? num(o.customer_total_paise ?? o.total_paise ?? (o.total_amount ? Number(o.total_amount) * 100 : 0)) : 0;
        const rawPayout =
          num(o.rider_payout_paise) > 0
            ? num(o.rider_payout_paise) + num(o.assign_bounty_paise)
            : calculateRiderPayout(pickupToDropKm) + num(o.assign_bounty_paise);

        const orderStateUpper = String(o.status ?? o.state ?? "READY").toUpperCase();
        const prepStatus: "PREPARING" | "READY" | "DELAYED" =
          orderStateUpper === "READY" ? "READY" : "PREPARING";

        const dropArea = String(o.customer_area ?? o.zone_name ?? addrSnap.area ?? "Local Zone");
        const dropAddr = String(
          o.shipping_address ?? addrSnap.formatted ?? addrSnap.line1 ?? dropArea,
        );

        offers.push({
          id: o.assign_id ? String(o.assign_id) : `pg_off_${orderId}`,
          riderId: rider.id,
          orderId,
          orderCode: orderNum,
          pickupCode: orderNum.replace(/\D/g, "").slice(-4) || orderNum.slice(-4).toUpperCase(),
          deliveryOtp: o.delivery_otp ? String(o.delivery_otp).trim() : undefined,
          restaurant: {
            id: String(o.rest_id ?? o.restaurant_id ?? "rest_live"),
            name: String(o.rest_name ?? "Partner Restaurant"),
            area: String(o.outlet_area ?? o.rest_area ?? o.zone_name ?? ""),
            address: String(o.q_pickup_address ?? o.outlet_address ?? o.rest_address ?? ""),
            location: { lat: pickupLat, lng: pickupLng },
            phoneMasked: String(o.rest_phone_masked ?? o.outlet_phone ?? o.rest_phone ?? "Masked"),
            specialPickupInstructions: o.q_pickup_instructions ? String(o.q_pickup_instructions) : null,
            preparationStatus: prepStatus,
          },
          customer: {
            displayName: String(o.customer_name ?? "Customer"),
            area: dropArea,
            address: dropAddr,
            contactMasked: null,
            contactAllowed: false,
            instructions: o.special_instructions ? String(o.special_instructions) : null,
          },
          pickupLocation: { lat: pickupLat, lng: pickupLng },
          dropArea,
          dropLocation: { lat: dropLat, lng: dropLng },
          approxDistanceKm: pickupToDropKm,
          estimatedTravelKm: riderToPickupKm,
          estimatedTotalRouteKm: totalKm > 0 ? totalKm : pickupToDropKm,
          expectedPayoutPaise: enforcePayoutFloor(rawPayout),
          cod: isCod,
          codAmountPaise,
          packageCount: 1,
          expiresAt: new Date(now + 45_000).toISOString(),
          status: "OPEN",
          createdAt: new Date(now).toISOString(),
          dataMode: "LIVE",
        });
      }

      return offers;
    } catch {
      return [];
    }
  }

  async syncAssignedOrdersFromPostgres(rider: RiderProfile): Promise<boolean> {
    try {
      const orderCols = await this.tableCols("orders");
      if (orderCols.size === 0) return false;
      const assigned = await this.sql.query<Record<string, unknown>>(
        `select
           o.*,
           r.id as rest_id,
           r.name as rest_name,
           r.address as rest_address,
           r.service_area as rest_area,
           r.phone_masked as rest_phone_masked,
           r.phone as rest_phone,
           r.lat as rest_lat,
           r.lng as rest_lng,
           ro.address_line as outlet_address,
           ro.area as outlet_area,
           ro.lat as outlet_lat,
           ro.lng as outlet_lng,
           ro.phone as outlet_phone,
           sz.name as zone_name
         from orders o
         left join restaurants r on r.id = o.restaurant_id
         left join restaurant_outlets ro on ro.id = o.outlet_id
         left join service_zones sz on sz.id = o.zone_id
         where o.rider_id = $1
           and upper(coalesce(o.status, o.state, '')) in ('RIDER_ASSIGNED', 'PICKED_UP', 'ON_THE_WAY', 'OUT_FOR_DELIVERY', 'ARRIVING')
         order by o.updated_at desc
         limit 1`,
        [rider.id],
      );
      if (assigned.length === 0) return false;
      const o = assigned[0];
      const orderId = String(o.id);
      const orderNum = String(o.order_number || o.public_id || o.id);
      const existingDel = await this.sql.query<{ id: string }>(
        `select id from deliveries where rider_id = $1 and (order_id = $2 or order_code = $3) limit 1`,
        [rider.id, orderId, orderNum],
      );
      if (existingDel.length > 0) return false;

      const pickupLat = num(o.outlet_lat ?? o.rest_lat);
      const pickupLng = num(o.outlet_lng ?? o.rest_lng);
      const addrSnap = json<Record<string, unknown>>(o.delivery_address_json ?? o.address_snapshot, {});
      const dropLat = num(o.delivery_lat ?? addrSnap.lat ?? pickupLat);
      const dropLng = num(o.delivery_lng ?? addrSnap.lng ?? pickupLng);
      const distKm =
        pickupLat !== 0 && dropLat !== 0
          ? Math.round(haversineKm({ lat: pickupLat, lng: pickupLng }, { lat: dropLat, lng: dropLng }) * 10) / 10
          : 2.5;
      const rawStatus = String(o.status ?? o.state ?? "RIDER_ASSIGNED").toUpperCase();
      const mappedState: Delivery["state"] =
        rawStatus === "PICKED_UP"
          ? "PICKED_UP"
          : rawStatus === "ON_THE_WAY" || rawStatus === "OUT_FOR_DELIVERY"
            ? "ON_THE_WAY"
            : rawStatus === "ARRIVING"
              ? "ARRIVED_AT_CUSTOMER"
              : "ACCEPTED";
      const isCod = String(o.payment_method ?? "").toUpperCase() === "COD" || o.is_cod === true;
      const codAmountPaise = isCod
        ? num(o.customer_total_paise ?? o.total_paise ?? (o.total_amount ? Number(o.total_amount) * 100 : 0))
        : 0;
      const payoutPaise = enforcePayoutFloor(
        num(o.rider_payout_paise) > 0 ? num(o.rider_payout_paise) : calculateRiderPayout(distKm),
      );
      const nowIso = new Date().toISOString();
      const deliveryId = nid();
      const delivery: Delivery = {
        id: deliveryId,
        offerId: `pg_assign_${orderId}`,
        riderId: rider.id,
        userId: rider.userId,
        orderCode: orderNum,
        orderId,
        state: mappedState,
        restaurant: {
          id: String(o.rest_id ?? o.restaurant_id ?? "rest_live"),
          name: String(o.rest_name ?? "Partner Restaurant"),
          area: String(o.outlet_area ?? o.rest_area ?? o.zone_name ?? ""),
          address: String(o.outlet_address ?? o.rest_address ?? ""),
          location: { lat: pickupLat, lng: pickupLng },
          phoneMasked: String(o.rest_phone_masked ?? o.outlet_phone ?? o.rest_phone ?? "Masked"),
          specialPickupInstructions: null,
          preparationStatus: "READY",
        },
        customer: {
          displayName: String(o.customer_name ?? "Customer"),
          area: String(o.customer_area ?? o.zone_name ?? addrSnap.area ?? "Local"),
          address: String(o.shipping_address ?? addrSnap.formatted ?? addrSnap.line1 ?? ""),
          contactMasked: null,
          contactAllowed: mappedState === "PICKED_UP" || mappedState === "ON_THE_WAY" || mappedState === "ARRIVED_AT_CUSTOMER",
          instructions: o.special_instructions ? String(o.special_instructions) : null,
        },
        pickupLocation: { lat: pickupLat, lng: pickupLng },
        dropLocation: { lat: dropLat, lng: dropLng },
        packageCount: 1,
        expectedPayoutPaise: payoutPaise,
        cod: isCod,
        codAmountPaise,
        pickupVerification: "ORDER_CODE",
        pickupCode: orderNum.replace(/\D/g, "").slice(-4) || orderNum.slice(-4).toUpperCase(),
        otpRequired: true,
        arrivedRestaurantAt: null,
        expectedReadyAt: null,
        pickedUpAt: mappedState === "PICKED_UP" || mappedState === "ON_THE_WAY" || mappedState === "ARRIVED_AT_CUSTOMER" ? nowIso : null,
        arrivedCustomerAt: mappedState === "ARRIVED_AT_CUSTOMER" ? nowIso : null,
        deliveredAt: null,
        waitStartedAt: null,
        contactAttempts: 0,
        cancelReason: null,
        failReason: null,
        createdAt: o.placed_at ? iso(o.placed_at) : nowIso,
        updatedAt: nowIso,
        dataMode: "LIVE",
      };

      await this.sql.query(
        `insert into deliveries (id, offer_id, rider_id, user_id, order_id, order_code, state, payload, created_at, updated_at, data_mode)
         values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
        [
          delivery.id,
          delivery.offerId,
          delivery.riderId,
          delivery.userId,
          delivery.orderId,
          delivery.orderCode,
          delivery.state,
          JSON.stringify(delivery),
          delivery.createdAt,
          delivery.updatedAt,
          delivery.dataMode,
        ],
      );

      const plainOtp = o.delivery_otp && /^\d{4}$/.test(String(o.delivery_otp).trim())
        ? String(o.delivery_otp).trim()
        : generateOtp(4);
      const secret = newOtpSecret(plainOtp);
      await this.saveOtp(
        {
          deliveryId: delivery.id,
          hash: secret.hash,
          salt: secret.salt,
          attempts: 0,
          verifiedAt: null,
          simulatedPlain: null,
        },
        rider.userId,
      );
      if (isCod) {
        await this.saveCash(
          {
            deliveryId: delivery.id,
            riderId: rider.id,
            expectedPaise: codAmountPaise,
            collectedPaise: null,
            state: "EXPECTED",
            exceptionReason: null,
            updatedAt: nowIso,
          },
          rider.userId,
        );
      }
      return true;
    } catch {
      return false;
    }
  }
}

function offerFromRow(row: Record<string, unknown>): DispatchOffer {
  const payload = json<DispatchOffer>(row.payload, {} as DispatchOffer);
  return {
    ...payload,
    id: String(row.id),
    riderId: String(row.rider_id),
    orderCode: String(row.order_code),
    status: row.status as DispatchOffer["status"],
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at),
    dataMode: (row.data_mode as DispatchOffer["dataMode"]) ?? "LIVE",
  };
}

function deliveryFromRow(row: Record<string, unknown>): Delivery {
  const payload = json<Delivery>(row.payload, {} as Delivery);
  return {
    ...payload,
    id: String(row.id),
    offerId: String(row.offer_id),
    riderId: String(row.rider_id),
    userId: String(row.user_id),
    orderId: String(row.order_id),
    orderCode: String(row.order_code),
    state: row.state as Delivery["state"],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    dataMode: (row.data_mode as Delivery["dataMode"]) ?? "LIVE",
  };
}
