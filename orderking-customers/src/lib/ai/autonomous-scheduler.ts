/**
 * Operating Schedule & Job Runner (§16)
 * Starts empty with no fabricated run history; requires an explicit executor to complete jobs.
 */

export type ScheduleInterval = "HOURLY" | "FOUR_HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY";

export interface ScheduledJob {
  id: string;
  name: string;
  interval: ScheduleInterval;
  description: string;
  enabled: boolean;
  lastRunTimestamp?: string;
  nextRunTimestamp: string;
  lastStatus?: "SUCCESS" | "WARNING" | "FAILED";
  lastOutputSummary?: string;
}

export interface ScheduleExecutionEvent {
  id: string;
  jobId: string;
  jobName: string;
  timestamp: string;
  status: "SUCCESS" | "WARNING" | "FAILED";
  executionDurationMs: number;
  outputSummary: string;
}

export const INITIAL_SCHEDULED_JOBS: ScheduledJob[] = [];

export async function executeScheduledJob(
  jobId: string,
  jobs: ScheduledJob[] = INITIAL_SCHEDULED_JOBS,
  executor?: () => Promise<string> | string
): Promise<ScheduleExecutionEvent> {
  const start = performance.now();
  const job = jobs.find((j) => j.id === jobId);
  const jobName = job ? job.name : jobId;

  if (!executor) {
    return {
      id: `EXEC-${Date.now()}`,
      jobId,
      jobName,
      timestamp: new Date().toISOString(),
      status: "FAILED",
      executionDurationMs: Math.round(performance.now() - start),
      outputSummary: `Job "${jobName}" not executed: no live worker handler attached.`,
    };
  }

  const outputSummary = await executor();
  return {
    id: `EXEC-${Date.now()}`,
    jobId,
    jobName,
    timestamp: new Date().toISOString(),
    status: "SUCCESS",
    executionDurationMs: Math.round(performance.now() - start),
    outputSummary,
  };
}
