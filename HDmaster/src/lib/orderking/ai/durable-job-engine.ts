// Durable Long-Running Task & Job Queue System
// Governs Request -> Plan -> Task Graph -> Queue -> Worker -> Tool Execution -> Checkpoint -> Verification -> Retry/Fix -> Completion -> Notification

export type JobStatus = "QUEUED" | "RUNNING" | "CHECKPOINT" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface JobStep {
  id: string;
  label: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  log?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}

export interface DurableJob {
  id: string;
  title: string;
  category: "research" | "coding" | "deployment" | "outreach" | "audit";
  status: JobStatus;
  progressPercent: number;
  currentStepIndex: number;
  steps: JobStep[];
  logs: string[];
  createdAt: string;
  completedAt?: string;
  error?: string;
  retryCount: number;
  maxRetries: number;
  outputArtifacts?: Array<{ name: string; url?: string; summary: string }>;
}

export class DurableJobEngine {
  private jobs: Map<string, DurableJob> = new Map();

  constructor() {
  }

  getJobs(): DurableJob[] {
    return Array.from(this.jobs.values());
  }

  getJobById(id: string): DurableJob | undefined {
    return this.jobs.get(id);
  }

  createJob(params: {
    title: string;
    category: DurableJob["category"];
    steps: Array<{ id: string; label: string }>;
  }): DurableJob {
    const id = `JOB-${Date.now().toString().slice(-4)}`;
    const newJob: DurableJob = {
      id,
      title: params.title,
      category: params.category,
      status: "QUEUED",
      progressPercent: 0,
      currentStepIndex: 0,
      steps: params.steps.map((s) => ({ ...s, status: "PENDING" })),
      logs: [`[${new Date().toLocaleTimeString()}] Job queued in background execution engine`],
      createdAt: new Date().toISOString().replace("T", " ").slice(0, 16),
      retryCount: 0,
      maxRetries: 3,
    };
    this.jobs.set(id, newJob);
    return newJob;
  }

  startJob(id: string): DurableJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found.`);

    job.status = "RUNNING";
    job.logs.push(`[${new Date().toLocaleTimeString()}] Job marked running; awaiting external worker step completion.`);
    return job;
  }

  completeStep(id: string, stepIndex: number): DurableJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found.`);
    const step = job.steps[stepIndex];
    if (step) {
      step.status = "COMPLETED";
      step.completedAt = new Date().toLocaleTimeString();
      const doneCount = job.steps.filter((s) => s.status === "COMPLETED").length;
      job.currentStepIndex = doneCount;
      job.progressPercent = job.steps.length > 0 ? Math.round((doneCount / job.steps.length) * 100) : 100;
      if (doneCount === job.steps.length) {
        job.status = "COMPLETED";
        job.completedAt = new Date().toISOString().replace("T", " ").slice(0, 16);
      }
    }
    return job;
  }

  cancelJob(id: string): DurableJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found.`);
    job.status = "CANCELLED";
    job.logs.push(`[${new Date().toLocaleTimeString()}] Job cancelled by founder.`);
    return job;
  }
}

export const durableJobEngine = new DurableJobEngine();
