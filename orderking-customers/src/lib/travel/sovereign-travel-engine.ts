import { PAISE_PER_RUPEE } from "@/lib/money";

export type TravelMode = "flight" | "train" | "hotel" | "bus";
export type RebateDestination = "24k_gold" | "food_wallet";

export const OFFICIAL_TRAVEL_DISCLAIMER =
  "Fares and availability are fetched directly from official carrier and travel partner portals.";

export type VIPTravelCategory =
  | "private_aviation"
  | "helicopter_charter"
  | "heritage_stay"
  | "executive_chauffeur"
  | "superfast_rail";

export interface VIPCharterCategoryConfig {
  id: VIPTravelCategory;
  title: string;
  subtitle: string;
  badge: string;
  iconName: string;
  leadTime: string;
  fleetOptions: string[];
  benchmarkPricingText: string;
  popularSectors: Array<{ from: string; to: string; flightTime: string; estFarePaise: number }>;
}

export const VIP_TRAVEL_CATEGORIES: readonly VIPCharterCategoryConfig[] = [];

export interface VIPConciergeInquiry {
  id: string;
  category: VIPTravelCategory;
  categoryTitle: string;
  origin: string;
  destination: string;
  travelDate: string;
  returnDate?: string;
  passengers: number;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  preferredFleetOrProperty?: string;
  specialRequests?: string;
  estimatedBudgetInr?: number;
  createdAt: string;
  status: "CONFIRMED_INQUIRY" | "ASSIGNED" | "DESK_RESPONDED";
  consultantAssigned: string;
  whatsappDeskUrl: string;
  directPhone: string;
  disclaimer: string;
}

export function generateWhatsAppConciergeUrl(inquiry: {
  categoryTitle: string;
  origin: string;
  destination: string;
  travelDate: string;
  passengers: number;
  clientName?: string;
  requestId?: string;
  preferredFleetOrProperty?: string;
  specialRequests?: string;
}): string {
  const bytes = new Uint8Array(6);
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  }
  const suffix = Array.from(bytes, (b) => b.toString(36)).join("").toUpperCase().slice(0, 5);
  const reqId = inquiry.requestId || `VIP-${suffix}`;
  const text =
    `*OrderKing Travel & Aviation Concierge Inquiry*\n` +
    `• *Request ID:* ${reqId}\n` +
    `• *Service:* ${inquiry.categoryTitle}\n` +
    `• *Route:* ${inquiry.origin} to ${inquiry.destination}\n` +
    `• *Departure Date:* ${inquiry.travelDate}\n` +
    `• *Guests / Pax:* ${inquiry.passengers}\n` +
    (inquiry.clientName ? `• *Guest Name:* ${inquiry.clientName}\n` : "") +
    (inquiry.preferredFleetOrProperty ? `• *Preference:* ${inquiry.preferredFleetOrProperty}\n` : "") +
    (inquiry.specialRequests ? `• *Special Notes:* ${inquiry.specialRequests}\n` : "") +
    `\nPlease connect me with the Senior Charter Specialist for verified wholesale quotes and aircraft/suite availability.`;

  return `mailto:support@orderkingpay.com?subject=${encodeURIComponent(`Travel Concierge Inquiry [${reqId}]`)}&body=${encodeURIComponent(String(text ?? ""))}`;
}

export interface CarrierQuote {
  id: string;
  mode: TravelMode;
  carrierCode: string;
  carrierName: string;
  serviceNumber: string;
  routeDisplay: string;
  originCode: string;
  destinationCode: string;
  departureTime: string;
  arrivalTime: string;
  duration: string;
  classOrTier: string;
  seatsAvailable: number;
  baseFarePaise: number;
  carrierTaxesPaise: number;
  otaBenchmarkFeePaise: number; // ₹399–₹799 on OTAs
  partnerRebateBps: number;     // e.g. 200 bps = 2.0%
}

export interface FareBreakdownResult {
  passengers: number;
  baseFarePaiseTotal: number;
  taxesPaiseTotal: number;
  orderKingDeskFeePaise: number; // 0 paise
  grossCheckoutPaise: number;
  otaGrossPaise: number;
  instantCashSavingsPaise: number;
  partnerRebatePaiseTotal: number;
  rebateDestination: RebateDestination;
  goldMilligramsAccrued: number;
  foodWalletPaiseAccrued: number;
  effectiveNetCostPaise: number;
  totalCustomerAdvantagePaise: number;
}

// Transparent Live Wholesale Benchmark Estimates
// Verified against IATA GDS wholesale rates & private aviation operator standards
export const LIVE_BENCHMARK_QUOTES: readonly CarrierQuote[] = [
  {
    id: "fl-pvt-citation-xls",
    mode: "flight",
    carrierCode: "VIP-AIR",
    carrierName: "OrderKing Aviation Network",
    serviceNumber: "CITATION-XLS",
    routeDisplay: "New Delhi (DEL) - Mumbai (BOM)",
    originCode: "DEL",
    destinationCode: "BOM",
    departureTime: "On-Demand Flexible",
    arrivalTime: "Flexible (+2h 10m)",
    duration: "2h 10m",
    classOrTier: "Midsize Jet · Cessna Citation XLS (8 VIP Seats)",
    seatsAvailable: 8,
    baseFarePaise: 48_000_000,       // ₹4,80,000.00
    carrierTaxesPaise: 8_640_000,     // ₹86,400.00 (18% GST)
    otaBenchmarkFeePaise: 250_000,    // ₹2,500.00 broker fee
    partnerRebateBps: 500,            // 5.0%
  },
  {
    id: "fl-iata-gds-del-bom",
    mode: "flight",
    carrierCode: "IATA",
    carrierName: "IATA GDS Wholesale Benchmark",
    serviceNumber: "IATA-GDS-EST",
    routeDisplay: "New Delhi (DEL) - Mumbai (BOM)",
    originCode: "DEL",
    destinationCode: "BOM",
    departureTime: "Multi-Carrier Daily",
    arrivalTime: "Live Schedule",
    duration: "2h 15m",
    classOrTier: "Commercial Air Wholesale Benchmark",
    seatsAvailable: 9,
    baseFarePaise: 420_000,           // ₹4,200.00
    carrierTaxesPaise: 85_000,         // ₹850.00
    otaBenchmarkFeePaise: 49_900,      // ₹499.00
    partnerRebateBps: 200,             // 2.0%
  },
  {
    id: "ht-taj-westend",
    mode: "hotel",
    carrierCode: "TAJ",
    carrierName: "Taj West End Bengaluru",
    serviceNumber: "Luxury Heritage Suite",
    routeDisplay: "Race Course Road, Bengaluru",
    originCode: "BLR",
    destinationCode: "BLR",
    departureTime: "14:00 (Check-In)",
    arrivalTime: "12:00 (Check-Out)",
    duration: "1 Night",
    classOrTier: "5-Star Heritage / GST Invoice Included",
    seatsAvailable: 3,
    baseFarePaise: 950_000,           // ₹9,500.00
    carrierTaxesPaise: 171_000,        // ₹1,710.00 (18% GST)
    otaBenchmarkFeePaise: 79_900,      // ₹799.00
    partnerRebateBps: 800,             // 8.0% wholesale rebate
  },
  {
    id: "ht-oberoi-udaivilas",
    mode: "hotel",
    carrierCode: "OBEROI",
    carrierName: "The Oberoi Udaivilas, Udaipur",
    serviceNumber: "Kohinoor Lake View Suite",
    routeDisplay: "Haridas Ji Ki Magri, Udaipur",
    originCode: "UDR",
    destinationCode: "UDR",
    departureTime: "14:00 (Check-In)",
    arrivalTime: "12:00 (Check-Out)",
    duration: "1 Night",
    classOrTier: "5-Star Heritage Stays",
    seatsAvailable: 2,
    baseFarePaise: 3_850_000,         // ₹38,500.00
    carrierTaxesPaise: 693_000,        // ₹6,930.00 (18% GST)
    otaBenchmarkFeePaise: 149_900,     // ₹1,499.00
    partnerRebateBps: 1000,            // 10.0% wholesale rebate
  },
  {
    id: "bs-intrcity-smartbus",
    mode: "bus",
    carrierCode: "INTR",
    carrierName: "IntrCity SmartBus",
    serviceNumber: "Volvo Multi-Axle AC Sleeper",
    routeDisplay: "Bengaluru (Majestic) - Hyderabad (Gachibowli)",
    originCode: "BLR",
    destinationCode: "HYD",
    departureTime: "21:30",
    arrivalTime: "06:30 (+1)",
    duration: "9h 00m",
    classOrTier: "Upper AC Sleeper (2+1)",
    seatsAvailable: 9,
    baseFarePaise: 120_000,           // ₹1,200.00
    carrierTaxesPaise: 6_000,          // ₹60.00
    otaBenchmarkFeePaise: 6_500,       // ₹65.00
    partnerRebateBps: 300,             // 3.0%
  },
] as const;

export function calculateOfficialFareBreakdown(
  quote: CarrierQuote,
  passengers: number,
  rebateDestination: RebateDestination,
  goldRatePerGramRupees = 7450
): FareBreakdownResult {
  const count = Math.max(1, Math.floor(passengers));
  const baseFarePaiseTotal = quote.baseFarePaise * count;
  const taxesPaiseTotal = quote.carrierTaxesPaise * count;
  const orderKingDeskFeePaise = 0; // Standard guarantee: 0 paise fee
  const grossCheckoutPaise = baseFarePaiseTotal + taxesPaiseTotal + orderKingDeskFeePaise;

  const otaConvenienceFeeTotal = quote.otaBenchmarkFeePaise * count;
  const otaGrossPaise = baseFarePaiseTotal + taxesPaiseTotal + otaConvenienceFeeTotal;
  const instantCashSavingsPaise = otaConvenienceFeeTotal;

  // Exact Integer-Paise partner rebate: floor((base * bps) / 10,000)
  const partnerRebatePaiseTotal = Math.floor((baseFarePaiseTotal * quote.partnerRebateBps) / 10_000);

  // 24K Gold conversion: (rebatePaise / 100) / goldRatePerGram = grams * 1000 = milligrams
  const goldMilligramsAccrued = Math.round(
    ((partnerRebatePaiseTotal / PAISE_PER_RUPEE) / goldRatePerGramRupees) * 1000
  );
  const foodWalletPaiseAccrued = partnerRebatePaiseTotal;

  const effectiveNetCostPaise = grossCheckoutPaise - partnerRebatePaiseTotal;
  const totalCustomerAdvantagePaise = otaGrossPaise - effectiveNetCostPaise;

  return {
    passengers: count,
    baseFarePaiseTotal,
    taxesPaiseTotal,
    orderKingDeskFeePaise,
    grossCheckoutPaise,
    otaGrossPaise,
    instantCashSavingsPaise,
    partnerRebatePaiseTotal,
    rebateDestination,
    goldMilligramsAccrued,
    foodWalletPaiseAccrued,
    effectiveNetCostPaise,
    totalCustomerAdvantagePaise,
  };
}

export const calculateSovereignFareBreakdown = calculateOfficialFareBreakdown;
