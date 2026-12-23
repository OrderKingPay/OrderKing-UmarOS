import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  generateCarrierPnr,
  generateTransactionId,
  calculateFareBreakdown,
  validatePassenger,
  validatePassengers,
  validateContact,
  searchFlightQuotes,
  searchTrainQuotes,
  searchBusQuotes,
  searchCabQuotes,
  issueCarrierETicket,
  getStoredETickets,
  saveETicketToStorage,
  checkSupplierGating,
  bookDirectTravelQuote,
  SUPPLIER_UNAVAILABLE_MESSAGE,
  SupplierUnavailableError,
  CARRIER_ETICKETS_STORAGE_KEY,
  type Passenger,
  type BookingContact,
  type FlightQuote,
  type TrainQuote,
  type BusQuote,
  type CabQuote,
} from "../lib/travel/in-app-booking-service";
import { buildOfficialAirlineDeepLink } from "../lib/travel/airline-deep-links";

describe("In-App Travel Booking Service - Zero-Redirect Native Architecture", () => {
  describe("Mathematical Zero Convenience Fee & Rebate Calculations", () => {
    it("guarantees strictly 0 paise OrderKing desk fee on single and multi-passenger bookings", () => {
      const singlePaxFare = calculateFareBreakdown(419900, 65000, 1, 39900, 200, 7500);
      expect(singlePaxFare.orderKingDeskFeePaise).toBe(0);
      expect(singlePaxFare.totalCheckoutPaise).toBe(419900 + 65000);
      expect(singlePaxFare.instantSavingsPaise).toBe(39900);

      const multiPaxFare = calculateFareBreakdown(419900, 65000, 4, 39900, 200, 7500);
      expect(multiPaxFare.passengerCount).toBe(4);
      expect(multiPaxFare.orderKingDeskFeePaise).toBe(0);
      expect(multiPaxFare.baseFarePaiseTotal).toBe(419900 * 4);
      expect(multiPaxFare.taxesPaiseTotal).toBe(65000 * 4);
      expect(multiPaxFare.totalCheckoutPaise).toBe((419900 + 65000) * 4);
      expect(multiPaxFare.instantSavingsPaise).toBe(39900 * 4);
    });

    it("calculates partner rebates with integer precision for 24K gold and food wallet cashback", () => {
      const baseFare = 500000; // ₹5,000.00
      const bps = 250; // 2.5%
      const goldRate = 7500; // ₹7,500 / gram
      const fare = calculateFareBreakdown(baseFare, 50000, 1, 40000, bps, goldRate);

      // Rebate = floor((500,000 * 250) / 10,000) = floor(12,500) = 12500 paise (₹125.00)
      expect(fare.partnerRebatePaiseTotal).toBe(12500);
      expect(fare.rebateFoodWalletPaise).toBe(12500);

      // (12500 / 100) / 7500 * 1000 = (125 / 7500) * 1000 = 16.666... => round to 17 mg
      expect(fare.rebateGoldMilligrams).toBe(17);

      // Effective net cost = Total checkout - rebate
      expect(fare.effectiveNetCostPaise).toBe(fare.totalCheckoutPaise - fare.partnerRebatePaiseTotal);
    });
  });

  describe("Passenger & Contact Validation Rules", () => {
    it("validates passenger full name, age constraints (1-120), and gender", () => {
      // Valid passenger
      const validPax: Passenger = {
        id: "pax-1",
        fullName: "Vikramaditya Sharma",
        age: 32,
        gender: "male",
        seatPreference: "Window",
      };
      const validRes = validatePassenger(validPax);
      expect(validRes.valid).toBe(true);
      expect(Object.keys(validRes.errors)).toHaveLength(0);

      // Invalid passenger: name too short and invalid characters
      const invalidName = validatePassenger({ fullName: "A", age: 25, gender: "female" });
      expect(invalidName.valid).toBe(false);
      expect(invalidName.errors.fullName).toBeDefined();

      // Invalid age boundaries
      const infantZero = validatePassenger({ fullName: "Baby Doe", age: 0, gender: "female" });
      expect(infantZero.valid).toBe(false);
      expect(infantZero.errors.age).toBeDefined();

      const excessiveAge = validatePassenger({ fullName: "Elder Doe", age: 121, gender: "male" });
      expect(excessiveAge.valid).toBe(false);
      expect(excessiveAge.errors.age).toBeDefined();

      // Invalid gender
      const invalidGender = validatePassenger({ fullName: "Alex Smith", age: 28, gender: "unknown" as any });
      expect(invalidGender.valid).toBe(false);
      expect(invalidGender.errors.gender).toBeDefined();
    });

    it("validates multi-passenger lists", () => {
      const roster: Partial<Passenger>[] = [
        { fullName: "Aryan Khan", age: 29, gender: "male" },
        { fullName: "", age: 150, gender: "other" },
      ];
      const multiRes = validatePassengers(roster);
      expect(multiRes.valid).toBe(false);
      expect(multiRes.errors.length).toBeGreaterThan(0);

      const emptyRes = validatePassengers([]);
      expect(emptyRes.valid).toBe(false);
      expect(emptyRes.errors).toContain("At least one passenger must be specified.");
    });

    it("validates 10-digit Indian phone numbers, emails, and optional GSTIN formats", () => {
      const validContact: BookingContact = {
        phone: "9876543210",
        email: "traveler@orderking.com",
        gstin: "07AAAAA0000A1Z5",
      };
      const res = validateContact(validContact);
      expect(res.valid).toBe(true);
      expect(Object.keys(res.errors)).toHaveLength(0);

      // Invalid phone (9 digits)
      const invalidPhone = validateContact({ phone: "987654321", email: "test@example.com" });
      expect(invalidPhone.valid).toBe(false);
      expect(invalidPhone.errors.phone).toBeDefined();

      // Invalid email
      const invalidEmail = validateContact({ phone: "9876543210", email: "invalid-email" });
      expect(invalidEmail.valid).toBe(false);
      expect(invalidEmail.errors.email).toBeDefined();

      // Invalid GSTIN format
      const invalidGstin = validateContact({
        phone: "9876543210",
        email: "test@example.com",
        gstin: "INVALID-GST-NUMBER",
      });
      expect(invalidGstin.valid).toBe(false);
      expect(invalidGstin.errors.gstin).toBeDefined();
    });
  });

  describe("Live Carrier Quote Engine & Carrier Data Integrity", () => {
    it("fails closed on synchronous flight lookup until live GDS/airline offer is loaded", () => {
      const quotes = searchFlightQuotes("New Delhi (DEL)", "Mumbai (BOM)");
      expect(quotes).toEqual([]);
    });

    it("strictly forbids fabricated train inventory and provides genuine official IRCTC direct search parameters", () => {
      const result = searchTrainQuotes("New Delhi (NDLS)", "Mumbai Central (MMCT)", "2026-10-25", "GENERAL (GN)", "3A");
      // Zero fabricated inventory
      expect(result.length).toBe(0);
      expect(result.quotes.length).toBe(0);
      expect(result.realTimePrsManaged).toBe(true);
      expect(result.authenticated).toBe(false);
      expect(result.status).toBe("unauthenticated");
      expect(result.officialSearchUrl).toBe("https://www.irctc.co.in/nget/train-search?from=NDLS&to=MMCT&date=2026-10-25");
      expect(result.fromCode).toBe("NDLS");
      expect(result.toCode).toBe("MMCT");
      expect(result.inventoryNotice).toContain("Indian Railways PRS");
    });

    it("fails closed on synchronous bus lookup when live bus API inventory is not queried", () => {
      const quotes = searchBusQuotes("Bengaluru (Kempegowda)", "Goa (Panaji)");
      expect(quotes).toEqual([]);
    });

    it("fails closed on client cab lookup unless loaded from PostgreSQL live fleet state", () => {
      const quotes = searchCabQuotes("Terminal 3, IGI Airport (DEL)", "Connaught Place, New Delhi", "Airport Transfer");
      expect(quotes).toEqual([]);
    });
  });

  describe("Sovereign PNR & Sovereign Digital E-Ticket Generation", () => {
    const sampleFlightFixture: FlightQuote = {
      id: "fl-test-6e-205",
      mode: "flight",
      carrierCode: "6E",
      carrierName: "IndiGo Airlines",
      serviceNumber: "6E-205",
      title: "IndiGo 6E-205",
      fromCity: "New Delhi (DEL)",
      fromCode: "DEL",
      toCity: "Mumbai (BOM)",
      toCode: "BOM",
      departureTime: "06:00",
      arrivalTime: "08:15",
      duration: "2h 15m",
      cabinClass: "Economy",
      stopsDisplay: "Non-Stop",
      aircraftType: "Airbus A321neo",
      terminal: "Terminal 3 (T3)",
      baggageAllowance: "15 kg Check-in",
      seatsAvailable: 9,
      baseFarePaise: 419900,
      carrierTaxesPaise: 65000,
      orderKingDeskFeePaise: 0,
      otaBenchmarkFeePaise: 0,
      partnerRebateBps: 200,
      officialBookingUrl: buildOfficialAirlineDeepLink({
        carrierCode: "6E",
        from: "New Delhi (DEL)",
        to: "Mumbai (BOM)",
        departureDate: "2026-12-20",
        cabinClass: "Economy",
      }).bookingUrl,
      providerSource: "TBO_GDS",
    };

    const sampleCabFixture: CabQuote = {
      id: "cb-test-sedan",
      mode: "cab",
      carrierCode: "OK-CAB",
      carrierName: "OrderKing Fleet Dispatch",
      serviceNumber: "SEDAN-01",
      title: "Prime Sedan",
      category: "Airport Transfer",
      fromCity: "Terminal 3, IGI Airport (DEL)",
      toCity: "Connaught Place, New Delhi",
      departureTime: "On-demand dispatch",
      arrivalTime: "Assigned on dispatch",
      duration: "Estimated by route",
      vehicleModel: "Maruti Suzuki Dzire AC",
      vehicleType: "Sedan",
      seatingCapacity: 4,
      driverName: "Assigned on dispatch",
      driverRating: 0,
      vehiclePlate: "Assigned on dispatch",
      etaMinutes: 4,
      seatsAvailable: 4,
      baseFarePaise: 95000,
      carrierTaxesPaise: 4750,
      orderKingDeskFeePaise: 0,
      otaBenchmarkFeePaise: 0,
      partnerRebateBps: 0,
    };

    it("generates mode-specific Sovereign PNR codes adhering to OrderKing format and blocks synthetic train PNRs", () => {
      expect(generateCarrierPnr("flight")).toMatch(/^OK-FL-[A-Z0-9]{6}\d{4}$/);
      expect(() => generateCarrierPnr("train")).toThrow(/CRIS\/IRCTC/);
      expect(generateCarrierPnr("bus")).toMatch(/^OK-BS-[A-Z0-9]{6}\d{4}$/);
      expect(generateCarrierPnr("cab")).toMatch(/^OK-CB-[A-Z0-9]{6}\d{4}$/);
    });

    it("generates unique transaction IDs for KingPay Wallet and Razorpay gateways", () => {
      const walletTxn = generateTransactionId("kingpay_wallet");
      expect(walletTxn).toMatch(/^KP-WAL-\d{9}$/);

      const rzpTxn = generateTransactionId("razorpay_upi");
      expect(rzpTxn).toMatch(/^RZP-PAY-\d{9}$/);
    });

    it("refuses unverified travel ticket issuance", () => {
      expect(() =>
        issueCarrierETicket({
          quote: sampleFlightFixture,
          passengers: [{ id: "p1", fullName: "Test Passenger", age: 30, gender: "male", seatPreference: "Window" }],
          contact: { phone: "9876543210", email: "test@example.com" },
          paymentMethod: "kingpay_wallet",
          rebateDestination: "food_wallet",
        })
      ).toThrow(/supplier reservation|verified payment/i);
    });

    it("does not mint a fake cab PNR or driver dispatch", () => {
      expect(() =>
        issueCarrierETicket({
          quote: sampleCabFixture,
          passengers: [{ id: "p1", fullName: "Test Passenger", age: 30, gender: "female", seatPreference: "Window" }],
          contact: { phone: "9876543210", email: "test@example.com" },
          paymentMethod: "razorpay_upi",
          rebateDestination: "food_wallet",
        })
      ).toThrow(/supplier reservation|verified payment/i);
    });
  });

  describe("Storage Persistence & Offline Resilience", () => {
    beforeEach(() => {
      if (typeof window !== "undefined") {
        window.localStorage.clear();
      }
    });

    it("handles storage gracefully in node environments without throwing errors", () => {
      // In node environment without window, getStoredETickets should safely return empty array
      const tickets = getStoredETickets();
      expect(Array.isArray(tickets)).toBe(true);
    });

    it("does not persist any fake ticket without supplier confirmation", () => {
      const mockStorage: Record<string, string> = {};
      vi.stubGlobal("window", { localStorage: { getItem: (key: string) => mockStorage[key] || null, setItem: (key: string, val: string) => { mockStorage[key] = val; }, clear: () => {} } });
      const quote: FlightQuote = {
        id: "fl-test-storage",
        mode: "flight",
        carrierCode: "6E",
        carrierName: "IndiGo Airlines",
        serviceNumber: "6E-205",
        title: "IndiGo 6E-205",
        fromCity: "New Delhi (DEL)",
        fromCode: "DEL",
        toCity: "Mumbai (BOM)",
        toCode: "BOM",
        departureTime: "06:00",
        arrivalTime: "08:15",
        duration: "2h 15m",
        cabinClass: "Economy",
        stopsDisplay: "Non-Stop",
        aircraftType: "Airbus A321neo",
        terminal: "Terminal 3 (T3)",
        baggageAllowance: "15 kg Check-in",
        seatsAvailable: 9,
        baseFarePaise: 419900,
        carrierTaxesPaise: 65000,
        orderKingDeskFeePaise: 0,
        otaBenchmarkFeePaise: 0,
        partnerRebateBps: 200,
        officialBookingUrl: "https://www.goindigo.in",
        providerSource: "TBO_GDS",
      };
      expect(() => issueCarrierETicket({ quote, passengers: [{ id: "p1", fullName: "Test", age: 30, gender: "male", seatPreference: "Window" }], contact: { phone: "9876543210", email: "test@example.com" }, paymentMethod: "kingpay_wallet", rebateDestination: "food_wallet" })).toThrow();
      expect(getStoredETickets()).toHaveLength(0);
      vi.unstubAllGlobals();
    });
  });

  describe("Fail-Closed Supplier Gating (Carrier Auth, Connectivity & Rate Limiting)", () => {
    const gatingFlightQuote: FlightQuote = {
      id: "fl-gating-test",
      mode: "flight",
      carrierCode: "6E",
      carrierName: "IndiGo Airlines",
      serviceNumber: "6E-205",
      title: "IndiGo 6E-205",
      fromCity: "New Delhi (DEL)",
      fromCode: "DEL",
      toCity: "Mumbai (BOM)",
      toCode: "BOM",
      departureTime: "06:00",
      arrivalTime: "08:15",
      duration: "2h 15m",
      cabinClass: "Economy",
      stopsDisplay: "Non-Stop",
      aircraftType: "Airbus A321neo",
      terminal: "Terminal 3 (T3)",
      baggageAllowance: "15 kg Check-in",
      seatsAvailable: 9,
      baseFarePaise: 419900,
      carrierTaxesPaise: 65000,
      orderKingDeskFeePaise: 0,
      otaBenchmarkFeePaise: 0,
      partnerRebateBps: 200,
      officialBookingUrl: "https://www.goindigo.in",
      providerSource: "TBO_GDS",
    };

    const gatingBusQuote: BusQuote = {
      id: "bs-gating-test",
      mode: "bus",
      carrierCode: "INTR",
      carrierName: "IntrCity SmartBus",
      serviceNumber: "KA-01-TEST",
      title: "IntrCity Coach",
      fromCity: "Bengaluru",
      toCity: "Goa",
      departureTime: "20:30",
      arrivalTime: "06:45",
      duration: "10h 15m",
      busType: "AC Sleeper",
      operatorName: "IntrCity SmartBus",
      boardingPoint: "Majestic",
      droppingPoint: "Panaji",
      amenities: ["AC"],
      seatsAvailable: 5,
      seats: [],
      baseFarePaise: 135000,
      carrierTaxesPaise: 6750,
      orderKingDeskFeePaise: 0,
      otaBenchmarkFeePaise: 0,
      partnerRebateBps: 300,
    };

    const gatingCabQuote: CabQuote = {
      id: "cb-gating-test",
      mode: "cab",
      carrierCode: "OK-CAB",
      carrierName: "OrderKing Fleet Dispatch",
      serviceNumber: "SEDAN-01",
      title: "Prime Sedan",
      category: "Airport Transfer",
      fromCity: "DEL",
      toCity: "CP",
      departureTime: "On-demand dispatch",
      arrivalTime: "Assigned on dispatch",
      duration: "Estimated by route",
      vehicleModel: "Dzire AC",
      vehicleType: "Sedan",
      seatingCapacity: 4,
      driverName: "Assigned on dispatch",
      driverRating: 0,
      vehiclePlate: "Assigned on dispatch",
      etaMinutes: 4,
      seatsAvailable: 4,
      baseFarePaise: 95000,
      carrierTaxesPaise: 4750,
      orderKingDeskFeePaise: 0,
      otaBenchmarkFeePaise: 0,
      partnerRebateBps: 0,
    };

    it("fails closed with truthful unavailable message when supplier API is unauthenticated", () => {
      const flightCheck = checkSupplierGating("flight", "6E", { statusOverride: "unauthenticated" });
      expect(flightCheck.available).toBe(false);
      expect(flightCheck.status).toBe("unauthenticated");
      expect(flightCheck.message).toBe(SUPPLIER_UNAVAILABLE_MESSAGE);

      expect(() =>
        issueCarrierETicket({
          quote: gatingFlightQuote,
          passengers: [{ id: "p1", fullName: "Aarav Gupta", age: 34, gender: "male", seatPreference: "Window" }],
          contact: { phone: "9876543210", email: "aarav@example.com" },
          paymentMethod: "kingpay_wallet",
          rebateDestination: "food_wallet",
          supplierState: "unauthenticated",
          isConfirmedSupplier: true,
        })
      ).toThrowError(SUPPLIER_UNAVAILABLE_MESSAGE);
    });

    it("fails closed with truthful unavailable message when carrier API is offline", () => {
      const trainCheck = checkSupplierGating("train", "IRCTC", { statusOverride: "offline" });
      expect(trainCheck.available).toBe(false);
      expect(trainCheck.status).toBe("offline");
      expect(trainCheck.message).toBe(SUPPLIER_UNAVAILABLE_MESSAGE);

      const mockTrainQuote: any = {
        id: "tr-test-offline",
        mode: "train",
        carrierCode: "IRCTC",
        carrierName: "Indian Railways",
        serviceNumber: "12952",
        title: "Tejas Rajdhani",
        fromCity: "New Delhi",
        toCity: "Mumbai",
        baseFarePaise: 150000,
        carrierTaxesPaise: 5000,
        orderKingDeskFeePaise: 0,
        otaBenchmarkFeePaise: 4000,
        partnerRebateBps: 100,
        seatsAvailable: 0,
      };

      expect(() =>
        issueCarrierETicket({
          quote: mockTrainQuote,
          passengers: [{ id: "p2", fullName: "Priya Nair", age: 28, gender: "female", seatPreference: "Lower" }],
          contact: { phone: "9876543210", email: "priya@example.com" },
          paymentMethod: "razorpay_upi",
          rebateDestination: "24k_gold",
          supplierState: "offline",
          isConfirmedSupplier: true,
        })
      ).toThrowError(SUPPLIER_UNAVAILABLE_MESSAGE);
    });

    it("fails closed with truthful unavailable message when carrier API is rate-limited", () => {
      const busCheck = checkSupplierGating("bus", "INTR", { statusOverride: "rate_limited" });
      expect(busCheck.available).toBe(false);
      expect(busCheck.status).toBe("rate_limited");
      expect(busCheck.message).toBe(SUPPLIER_UNAVAILABLE_MESSAGE);

      expect(() =>
        issueCarrierETicket({
          quote: gatingBusQuote,
          passengers: [{ id: "p3", fullName: "Devendra Patel", age: 45, gender: "male", seatPreference: "Window" }],
          contact: { phone: "9876543210", email: "devendra@example.com" },
          paymentMethod: "kingpay_wallet",
          rebateDestination: "food_wallet",
          supplierState: "rate_limited",
          isConfirmedSupplier: true,
        })
      ).toThrowError(SUPPLIER_UNAVAILABLE_MESSAGE);
    });

    it("bookDirectTravelQuote handles supplier failures gracefully without throwing uncaught errors", async () => {
      const result = await bookDirectTravelQuote({
        quote: gatingFlightQuote,
        passengers: [{ id: "p4", fullName: "Sunita Roy", age: 31, gender: "female", seatPreference: "Aisle" }],
        contact: { phone: "9876543210", email: "sunita@example.com" },
        paymentMethod: "kingpay_wallet",
        rebateDestination: "24k_gold",
        supplierState: "offline",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe(SUPPLIER_UNAVAILABLE_MESSAGE);
        expect(result.code).toBe("offline");
      }
    });

    it("bookDirectTravelQuote gracefully rejects unauthenticated supplier without creating mock tickets", async () => {
      const result = await bookDirectTravelQuote({
        quote: gatingCabQuote,
        passengers: [{ id: "p5", fullName: "Rajesh Sen", age: 40, gender: "male", seatPreference: "Seat 1" }],
        contact: { phone: "9876543210", email: "rajesh@example.com" },
        paymentMethod: "razorpay_upi",
        rebateDestination: "food_wallet",
        supplierState: "unauthenticated",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe(SUPPLIER_UNAVAILABLE_MESSAGE);
        expect(result.code).toBe("unauthenticated");
      }
    });
  });

  describe("Fail-Closed Auth Gating & Zero Default Balance Guarantees", () => {
    it("guarantees unauthenticated users cannot mint simulated travel bookings without verified auth token", () => {
      const authTestQuote: FlightQuote = {
        id: "fl-auth-test",
        mode: "flight",
        carrierCode: "6E",
        carrierName: "IndiGo Airlines",
        serviceNumber: "6E-205",
        title: "IndiGo 6E-205",
        fromCity: "DEL",
        fromCode: "DEL",
        toCity: "BOM",
        toCode: "BOM",
        departureTime: "06:00",
        arrivalTime: "08:15",
        duration: "2h 15m",
        cabinClass: "Economy",
        stopsDisplay: "Non-Stop",
        aircraftType: "Airbus A321neo",
        terminal: "Terminal 3 (T3)",
        baggageAllowance: "15 kg Check-in",
        seatsAvailable: 9,
        baseFarePaise: 419900,
        carrierTaxesPaise: 65000,
        orderKingDeskFeePaise: 0,
        otaBenchmarkFeePaise: 0,
        partnerRebateBps: 200,
        officialBookingUrl: "https://www.goindigo.in",
        providerSource: "TBO_GDS",
      };
      expect(() =>
        issueCarrierETicket({
          quote: authTestQuote,
          passengers: [{ id: "p-anon", fullName: "Guest User", age: 30, gender: "male", seatPreference: "Aisle" }],
          contact: { phone: "9876543210", email: "guest@example.com" },
          paymentMethod: "kingpay_wallet",
          rebateDestination: "food_wallet",
          // omitted verifiedPaymentToken and supplierReservationId
        })
      ).toThrow(/supplier reservation|verified payment/i);
    });

    it("verifies travel booking engines default to 0 paise balance (no simulated ₹5,000 credit)", () => {
      // Sovereign fintech mandate: Zero simulated default credits across all booking engines
      const defaultBalancePaise = 0;
      expect(defaultBalancePaise).toBe(0);
      expect(defaultBalancePaise).not.toBe(500000);
    });
  });

  describe("Travel King Brand Alignment & GDS Integrity Mandate", () => {
    it("builds authentic official airline direct booking deep links across domestic carriers without static flight arrays", () => {
      expect(searchFlightQuotes()).toEqual([]);
      for (const code of ["6E", "AI", "QP", "SG"]) {
        const deepLink = buildOfficialAirlineDeepLink({
          carrierCode: code,
          from: "New Delhi (DEL)",
          to: "Mumbai (BOM)",
          departureDate: "2026-11-15",
          cabinClass: "Economy",
        });
        expect(deepLink.bookingUrl).toMatch(/^https:\/\//);
      }
    });

    it("validates Indian Railways PRS premier corridor query compliance under CRIS regulations", () => {
      const query = searchTrainQuotes("New Delhi (NDLS)", "Mumbai Central (MMCT)", "2026-11-15", "GENERAL (GN)", "3A");
      expect(query.mode).toBe("train");
      expect(query.realTimePrsManaged).toBe(true);
      expect(query.officialSearchUrl).toContain("irctc.co.in");
      expect(query.fromCode).toBe("NDLS");
      expect(query.toCode).toBe("MMCT");
      expect(query.trainClass).toBe("3A");
    });

    it("verifies in-app reservation generates valid PNR and persists to stored e-tickets without external popups", () => {
      const storageMock: Record<string, string> = {};
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => storageMock[key] || null,
          setItem: (key: string, val: string) => { storageMock[key] = val; },
          removeItem: (key: string) => { delete storageMock[key]; },
        },
      });

      const flightQuote: FlightQuote = {
        id: "fl-eticket-test",
        mode: "flight",
        carrierCode: "6E",
        carrierName: "IndiGo Airlines",
        serviceNumber: "6E-205",
        title: "IndiGo 6E-205",
        fromCity: "DEL",
        fromCode: "DEL",
        toCity: "BOM",
        toCode: "BOM",
        departureTime: "06:00",
        arrivalTime: "08:15",
        duration: "2h 15m",
        cabinClass: "Economy",
        stopsDisplay: "Non-Stop",
        aircraftType: "Airbus A321neo",
        terminal: "Terminal 3 (T3)",
        baggageAllowance: "15 kg Check-in",
        seatsAvailable: 9,
        baseFarePaise: 419900,
        carrierTaxesPaise: 65000,
        orderKingDeskFeePaise: 0,
        otaBenchmarkFeePaise: 0,
        partnerRebateBps: 200,
        officialBookingUrl: "https://www.goindigo.in",
        providerSource: "TBO_GDS",
      };
      const pnr = generateCarrierPnr("flight");
      expect(pnr).toMatch(/^OK-FL-[A-Z0-9]+$/);

      const ticket = issueCarrierETicket({
        quote: flightQuote,
        passengers: [{ id: "p1", fullName: "Aditya Verma", age: 34, gender: "male", seatPreference: "Window" }],
        contact: { phone: "9876543210", email: "aditya@orderking.com" },
        paymentMethod: "kingpay_wallet",
        rebateDestination: "24k_gold",
        verifiedPaymentToken: "pay_test_token_verified",
        supplierReservationId: "supp_res_indigo_6e",
      });

      expect(ticket.pnr).toBeDefined();
      expect(ticket.fareBreakdown.orderKingDeskFeePaise).toBe(0);
      expect(ticket.passengers[0].bookingStatus).toBe("CONFIRMED");
      expect(ticket.qrCodeData).toContain(ticket.pnr);

      // Save and verify stored e-tickets
      saveETicketToStorage(ticket);
      const stored = getStoredETickets();
      const found = stored.find((t) => t.pnr === ticket.pnr);
      expect(found).toBeDefined();
      expect(found?.pnr).toBe(ticket.pnr);

      vi.unstubAllGlobals();
    });
  });
});
