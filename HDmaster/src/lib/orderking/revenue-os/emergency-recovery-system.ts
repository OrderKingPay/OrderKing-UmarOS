// Emergency Recovery & Deployment Rollback System (Directive 23)
// Maintains recorded deployment history and identifies valid healthy rollback targets without fabricating fixes.

export interface DeploymentRecord {
  id: string;
  projectId: string;
  version: string;
  commitHash: string;
  deployedAt: string;
  status: "HEALTHY" | "DEGRADED" | "FAILED" | "ROLLED_BACK";
  healthCheckHttpCode?: number;
  incidentLogs?: string[];
  rollbackToDeploymentId?: string;
  resolvedAt?: string;
}

export class EmergencyRecoverySystem {
  private deployments: Map<string, DeploymentRecord> = new Map();

  recordDeployment(params: {
    projectId: string;
    version: string;
    commitHash: string;
    healthCheckHttpCode?: number;
  }): DeploymentRecord {
    const id = `DEP-${Date.now().toString().slice(-4)}`;
    const dep: DeploymentRecord = {
      id,
      projectId: params.projectId,
      version: params.version,
      commitHash: params.commitHash,
      deployedAt: new Date().toISOString().replace("T", " ").slice(0, 16),
      status: params.healthCheckHttpCode && params.healthCheckHttpCode >= 500 ? "FAILED" : "HEALTHY",
      healthCheckHttpCode: params.healthCheckHttpCode,
    };
    this.deployments.set(id, dep);
    return dep;
  }

  triggerEmergencyRecovery(deploymentId: string, incidentError: string): {
    incidentId: string;
    stepsExecuted: string[];
    recoveryStatus: "ROLLBACK_TARGET_IDENTIFIED" | "FAILED_REQUIRES_MANUAL_INTERVENTION";
    currentActiveDeployment: DeploymentRecord;
  } {
    const failedDep = this.deployments.get(deploymentId);
    if (!failedDep) throw new Error(`Deployment ${deploymentId} not found.`);

    failedDep.status = "FAILED";
    failedDep.incidentLogs = failedDep.incidentLogs || [];
    failedDep.incidentLogs.push(`[${new Date().toISOString()}] FATAL: ${incidentError}`);

    const stepsExecuted = [
      `1. DETECT: Incident recorded on deployment ${deploymentId}`,
      `2. RECORD: Error detail logged for operator inspection`,
    ];

    const history = Array.from(this.deployments.values())
      .filter((d) => d.projectId === failedDep.projectId && d.status === "HEALTHY" && d.id !== deploymentId)
      .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt));

    const targetRollback = history[0];

    if (targetRollback) {
      stepsExecuted.push(
        `3. TARGET: Identified prior healthy deployment ${targetRollback.id} (${targetRollback.commitHash}) for manual or CI rollback.`
      );
      failedDep.rollbackToDeploymentId = targetRollback.id;
      return {
        incidentId: `INC-${Date.now().toString().slice(-4)}`,
        stepsExecuted,
        recoveryStatus: "ROLLBACK_TARGET_IDENTIFIED",
        currentActiveDeployment: targetRollback,
      };
    }

    stepsExecuted.push("3. HALT: No prior healthy deployment found in registry; operator intervention required.");
    return {
      incidentId: `INC-${Date.now().toString().slice(-4)}`,
      stepsExecuted,
      recoveryStatus: "FAILED_REQUIRES_MANUAL_INTERVENTION",
      currentActiveDeployment: failedDep,
    };
  }

  getDeploymentHistory(): DeploymentRecord[] {
    return Array.from(this.deployments.values());
  }
}

export const emergencyRecoverySystem = new EmergencyRecoverySystem();
