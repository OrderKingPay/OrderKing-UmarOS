/**
 * Cost Control & Expense Optimization Engine (§24)
 * Evaluates strictly from supplied or live expense items; never seeds hardcoded spend figures.
 */

export interface ExpenseItem {
  id: string;
  category: "AI_TOKENS" | "HOSTING" | "DATABASE" | "PAYMENT_FEES" | "THIRD_PARTY";
  name: string;
  currentMonthlyCostInr: number;
  provider: string;
  isOptimized: boolean;
  alternative?: {
    recommendedSolution: string;
    projectedMonthlyCostInr: number;
    monthlySavingsInr: number;
    qualityImpact: "NONE" | "NEGLIGIBLE" | "MODERATE";
    implementationSteps: string;
  };
}

export interface CostControlReport {
  timestamp: string;
  totalMonthlySpendInr: number;
  totalProjectedSavingsInr: number;
  expenses: ExpenseItem[];
  optimizationRecommendations: string[];
}

export const INITIAL_EXPENSE_ITEMS: ExpenseItem[] = [];

export function generateCostControlReport(items: ExpenseItem[] = INITIAL_EXPENSE_ITEMS): CostControlReport {
  const totalSpend = items.reduce((acc, item) => acc + item.currentMonthlyCostInr, 0);
  const totalSavings = items.reduce(
    (acc, item) => acc + (item.alternative ? item.alternative.monthlySavingsInr : 0),
    0
  );

  const recommendations = items
    .filter((item) => !item.isOptimized && item.alternative)
    .map(
      (item) =>
        `Switch "${item.name}" to ${item.alternative!.recommendedSolution}: Saves ₹${item.alternative!.monthlySavingsInr.toLocaleString("en-IN")}/month.`
    );

  return {
    timestamp: new Date().toISOString(),
    totalMonthlySpendInr: totalSpend,
    totalProjectedSavingsInr: totalSavings,
    expenses: items,
    optimizationRecommendations: recommendations,
  };
}
