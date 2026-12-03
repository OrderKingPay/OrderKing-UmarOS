// Autonomous Operating Schedule Manager (Directive 16)
// Governs background schedules: Hourly, 4-Hourly, Daily, Weekly, and Monthly.
// Fully configurable, observable, and cancellable.

export type ScheduleFrequency = "HOURLY" | "FOUR_HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY";

export interface ScheduledTask {
  id: string;
  name: string;
  frequency: ScheduleFrequency;
  description: string;
  lastExecutedAt?: string;
  nextScheduledAt: string;
  enabled: boolean;
  status: "IDLE" | "RUNNING" | "COMPLETED" | "FAILED";
  lastRunSummary?: string;
}

export class AutonomousScheduleManager {
  private tasks: Map<string, ScheduledTask> = new Map();

  constructor() {
    this.seedStandardSchedules();
  }

  private seedStandardSchedules() {
    const defaultTasks: ScheduledTask[] = [
      {
        id: "SCHED-01",
        name: "Opportunity Hunter Scan",
        frequency: "HOURLY",
        description: "Scans configured freelance, contract, remote, and regional registries for new opportunities.",
        nextScheduledAt: "Every 60 minutes",
        enabled: true,
        status: "IDLE",
        lastRunSummary: "Awaiting scheduled execution.",
      },
      {
        id: "SCHED-02",
        name: "Prospect Radar Scan",
        frequency: "FOUR_HOURLY",
        description: "Audits target company storefronts, local merchant databases, and public directories.",
        nextScheduledAt: "Every 4 hours",
        enabled: true,
        status: "IDLE",
        lastRunSummary: "Awaiting scheduled execution.",
      },
      {
        id: "SCHED-03",
        name: "Daily Operations & Payment Check",
        frequency: "DAILY",
        description: "Generates daily opportunity report, triggers follow-ups, verifies project health, and reconciles pending bank deposits.",
        nextScheduledAt: "Daily at 08:00 AM",
        enabled: true,
        status: "IDLE",
        lastRunSummary: "Awaiting scheduled execution.",
      },
      {
        id: "SCHED-04",
        name: "Weekly Revenue & Pipeline Analysis",
        frequency: "WEEKLY",
        description: "Evaluates revenue growth, conversion rates, bottleneck analysis, and service margins.",
        nextScheduledAt: "Every Monday at 09:00 AM",
        enabled: true,
        status: "IDLE",
        lastRunSummary: "Awaiting scheduled execution.",
      },
      {
        id: "SCHED-05",
        name: "Monthly Financial & Retention Summary",
        frequency: "MONTHLY",
        description: "Generates immutable financial ledger summary, client retention rate, and product expansion opportunities.",
        nextScheduledAt: "1st of every month",
        enabled: true,
        status: "IDLE",
        lastRunSummary: "Awaiting scheduled execution.",
      },
    ];

    for (const t of defaultTasks) {
      this.tasks.set(t.id, t);
    }
  }

  getTasks(): ScheduledTask[] {
    return Array.from(this.tasks.values());
  }

  toggleTask(id: string, enabled: boolean): ScheduledTask {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`Task ${id} not found.`);
    task.enabled = enabled;
    return task;
  }

  executeTask(id: string, executor?: () => string): { task: ScheduledTask; output: string } {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`Task ${id} not found.`);

    task.status = "RUNNING";
    task.lastExecutedAt = new Date().toISOString().replace("T", " ").slice(0, 16);

    if (!executor) {
      const output = `Task [${task.name}] skipped: no live worker executor attached.`;
      task.lastRunSummary = output;
      task.status = "FAILED";
      return { task, output };
    }

    const output = executor();
    task.lastRunSummary = output;
    task.status = "COMPLETED";

    return { task, output };
  }
}

export const autonomousScheduleManager = new AutonomousScheduleManager();
