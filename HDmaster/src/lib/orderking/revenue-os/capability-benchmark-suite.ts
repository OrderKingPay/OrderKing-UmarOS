// Capability Benchmarking Suite (Directive 26)
// Records measured latencies and scores strictly from attached empirical test executors.

export interface BenchmarkScore {
  dimension:
    | "Reasoning"
    | "Coding"
    | "Web_Research"
    | "Tool_Selection"
    | "Agent_Planning"
    | "Task_Completion"
    | "Voice_Latency"
    | "Translation"
    | "Software_Generation"
    | "QA_Self_Healing"
    | "Emergency_Recovery"
    | "Revenue_Workflow_Completion";
  measuredScore: number;
  latencyMs: number;
  successRate: number;
  notes: string;
}

export interface BenchmarkRun {
  runId: string;
  timestamp: string;
  totalDimensions: number;
  overallScore: number;
  dimensionScores: BenchmarkScore[];
  measuredImprovementDelta?: string;
}

const BENCHMARK_DIMENSIONS: BenchmarkScore["dimension"][] = [
  "Reasoning",
  "Coding",
  "Web_Research",
  "Tool_Selection",
  "Agent_Planning",
  "Task_Completion",
  "Voice_Latency",
  "Translation",
  "Software_Generation",
  "QA_Self_Healing",
  "Emergency_Recovery",
  "Revenue_Workflow_Completion",
];

export class CapabilityBenchmarkSuite {
  private benchmarkHistory: BenchmarkRun[] = [];

  runFullBenchmark(
    executors?: Partial<Record<BenchmarkScore["dimension"], () => { measuredScore: number; latencyMs: number; successRate: number; notes: string }>>
  ): BenchmarkRun {
    const runId = `BM-${Date.now().toString().slice(-4)}`;
    const scores: BenchmarkScore[] = BENCHMARK_DIMENSIONS.map((dimension) => {
      const runner = executors?.[dimension];
      if (!runner) {
        return {
          dimension,
          measuredScore: 0,
          latencyMs: 0,
          successRate: 0,
          notes: "No live empirical executor attached for this dimension.",
        };
      }
      const res = runner();
      return {
        dimension,
        measuredScore: res.measuredScore,
        latencyMs: res.latencyMs,
        successRate: res.successRate,
        notes: res.notes,
      };
    });

    const measured = scores.filter((s) => s.notes !== "No live empirical executor attached for this dimension.");
    const overallScore =
      measured.length > 0
        ? Math.round((measured.reduce((sum, s) => sum + s.measuredScore, 0) / measured.length) * 10) / 10
        : 0;

    const prior = this.benchmarkHistory[this.benchmarkHistory.length - 1];
    const delta = prior ? Math.round((overallScore - prior.overallScore) * 10) / 10 : undefined;

    const run: BenchmarkRun = {
      runId,
      timestamp: new Date().toISOString().replace("T", " ").slice(0, 16),
      totalDimensions: scores.length,
      overallScore,
      dimensionScores: scores,
      measuredImprovementDelta:
        delta !== undefined ? `${delta >= 0 ? "+" : ""}${delta}% vs prior benchmark run` : undefined,
    };

    this.benchmarkHistory.push(run);
    return run;
  }

  getBenchmarkHistory(): BenchmarkRun[] {
    return [...this.benchmarkHistory];
  }

  getLatestBenchmark(): BenchmarkRun | undefined {
    return this.benchmarkHistory[this.benchmarkHistory.length - 1];
  }
}

export const capabilityBenchmarkSuite = new CapabilityBenchmarkSuite();
