/**
 * Business Intelligence Engine (§15)
 * Ground all analysis strictly in supplied historical records; returns 0 / empty when none exist.
 */

export interface ServicePerformanceMetric {
  serviceId: string;
  name: string;
  category: string;
  completedCount: number;
  totalRevenueInr: number;
  averageMarginPct: number;
  averageDeliveryDays: number;
  failureRatePct: number;
  recurringPotential: "LOW" | "MEDIUM" | "HIGH";
}

export interface AcquisitionChannelMetric {
  channel: "INBOUND" | "COLD_OUTREACH" | "FREELANCE_PORTALS" | "REFERRAL" | "DIRECT_PARTNER";
  leadsCount: number;
  proposalsSent: number;
  wonDeals: number;
  conversionRatePct: number;
  totalRevenueInr: number;
  cacInr: number;
}

export interface DeliveryBottleneckMetric {
  stage: string;
  averageDurationHours: number;
  standardDurationHours: number;
  delayFrequencyPct: number;
  commonRootCause: string;
}

export interface BusinessIntelligenceReport {
  timestamp: string;
  topRevenueServices: ServicePerformanceMetric[];
  highestMarginServices: ServicePerformanceMetric[];
  channelConversionRates: AcquisitionChannelMetric[];
  deliveryBottlenecks: DeliveryBottleneckMetric[];
  clientRetentionRatePct: number;
  totalRepeatRevenueInr: number;
  insights: string[];
}

export const HISTORICAL_SERVICE_METRICS: ServicePerformanceMetric[] = [];
export const HISTORICAL_CHANNEL_METRICS: AcquisitionChannelMetric[] = [];
export const HISTORICAL_BOTTLENECKS: DeliveryBottleneckMetric[] = [];

export function generateBusinessIntelligenceReport(params?: {
  services?: ServicePerformanceMetric[];
  channels?: AcquisitionChannelMetric[];
  bottlenecks?: DeliveryBottleneckMetric[];
  clientRetentionRatePct?: number;
  totalRepeatRevenueInr?: number;
}): BusinessIntelligenceReport {
  const services = params?.services ?? HISTORICAL_SERVICE_METRICS;
  const channels = params?.channels ?? HISTORICAL_CHANNEL_METRICS;
  const bottlenecks = params?.bottlenecks ?? HISTORICAL_BOTTLENECKS;

  const topRevenue = [...services].sort((a, b) => b.totalRevenueInr - a.totalRevenueInr);
  const highestMargin = [...services].sort((a, b) => b.averageMarginPct - a.averageMarginPct);

  const insights: string[] = [];
  if (services.length === 0 && channels.length === 0) {
    insights.push("No historical service or channel records available yet.");
  } else {
    if (highestMargin[0]) {
      insights.push(`Highest margin service: ${highestMargin[0].name} (${highestMargin[0].averageMarginPct}%).`);
    }
    if (topRevenue[0]) {
      insights.push(`Top revenue service: ${topRevenue[0].name} (₹${topRevenue[0].totalRevenueInr.toLocaleString("en-IN")}).`);
    }
  }

  return {
    timestamp: new Date().toISOString(),
    topRevenueServices: topRevenue,
    highestMarginServices: highestMargin,
    channelConversionRates: channels,
    deliveryBottlenecks: bottlenecks,
    clientRetentionRatePct: params?.clientRetentionRatePct ?? 0,
    totalRepeatRevenueInr: params?.totalRepeatRevenueInr ?? 0,
    insights,
  };
}
