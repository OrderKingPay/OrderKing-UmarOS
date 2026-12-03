import { revenueTruthDB } from "./revenue-truth-database.ts";
import { deliveryFactory } from "./delivery-factory.ts";
import { opportunityEngine } from "./opportunity-engine.ts";
import { serviceProductizer } from "./service-productizer.ts";

export interface BiInsightReport {
  highestRevenueWork: { category: string; amountInr: number; sampleSize: number };
  highestMarginWork: { serviceName: string; marginPercent: number; verified: boolean };
  repeatClientsRatio: { repeatCount: number; totalClients: number; percentage: number };
  timeSinkAnalysis: { highEffortCategory: string; avgEffortHours: number; recommendation: string };
  easiestServicesToDeliver: Array<{ serviceName: string; avgDays: number }>;
  recurringPotentialServices: string[];
  effectiveAcquisitionChannels: Array<{ channel: string; conversionRatePercent: number }>;
  proposalConversionRate: { sentCount: number; convertedCount: number; conversionPercent: number };
  projectFailureCauses: Array<{ cause: string; count: number }>;
  hasSufficientData: boolean;
  notes: string[];
}

export class BusinessIntelligenceEngine {
  static async init() {}
  async generateReport(): Promise<BiInsightReport> {
    const events = await revenueTruthDB.getEvents();
    const projects = deliveryFactory.getProjects();
    const opps = opportunityEngine.getOpportunities();
    const services = serviceProductizer.getAllServices();

    const verifiedPayments = events.filter((e) => e.type === "payment_confirmed" && e.verified);
    const hasSufficientData = verifiedPayments.length >= 2;
    const totalVerifiedInr = await revenueTruthDB.getVerifiedRevenue("INR");

    const notes: string[] = [];
    if (!hasSufficientData) {
      notes.push("Insufficient verified revenue events in ledger; metrics reflect only observed database records.");
    }

    const easiestServicesToDeliver = services
      .slice()
      .sort((a, b) => a.estimatedDeliveryDays - b.estimatedDeliveryDays)
      .slice(0, 3)
      .map((s) => ({ serviceName: s.title, avgDays: s.estimatedDeliveryDays }));

    const wonCount = opps.filter((o) => o.stage === "CONTRACT_SIGNED" || o.stage === "PAID").length;
    const totalClients = projects.length;

    return {
      highestRevenueWork: {
        category: verifiedPayments.length > 0 ? "Verified Service & Platform Revenue" : "No verified revenue yet",
        amountInr: totalVerifiedInr,
        sampleSize: verifiedPayments.length,
      },
      highestMarginWork: {
        serviceName: totalClients > 0 ? projects[0].projectTitle : "No delivered projects recorded",
        marginPercent: 0,
        verified: hasSufficientData,
      },
      repeatClientsRatio: {
        repeatCount: 0,
        totalClients,
        percentage: 0,
      },
      timeSinkAnalysis: {
        highEffortCategory: opps.length > 0 ? opps[0].title : "No historical effort logs",
        avgEffortHours: opps.length > 0 ? Math.round(opps.reduce((s, o) => s + o.estimatedEffort, 0) / opps.length) : 0,
        recommendation: hasSufficientData
          ? "Track actual logged project hours against invoice milestones."
          : "Record completed projects and verified payments to compute time-sink metrics.",
      },
      easiestServicesToDeliver,
      recurringPotentialServices: services
        .filter((s) => s.pricingModel === "MONTHLY_RETAINER")
        .map((s) => s.title),
      effectiveAcquisitionChannels: [],
      proposalConversionRate: {
        sentCount: opps.length,
        convertedCount: wonCount,
        conversionPercent: opps.length > 0 ? Math.round((wonCount / opps.length) * 100) : 0,
      },
      projectFailureCauses: [],
      hasSufficientData,
      notes,
    };
  }
}

export const businessIntelligenceEngine = new BusinessIntelligenceEngine();
