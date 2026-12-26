import { createServerFn } from "@tanstack/react-start";
import { getSessionUser } from "@/lib/auth/verify.server";
import { ensureWorkspace, appendAudit } from "@/lib/orderking/server/workspace.server";
import { getSql } from "@/lib/db";
import { liveOrchestrationEngine } from "@/lib/orderking/ai/live-orchestration-engine";
import { businessOsModules } from "@/lib/orderking/ai/business-os-modules";
import { founderApprovalGates } from "@/lib/orderking/ai/founder-approval-gates";
import { autonomousCommandOrchestrator } from "@/lib/orderking/ai/autonomous-command-orchestrator";

async function requireFounderAccess() {
  const session = await getSessionUser();
  if (!session?.id) throw new Error("AUTH_REQUIRED");
  const workspace = await ensureWorkspace(session.id);
  const isFounder =
    workspace.ctx.roleKey === "SUPER_ADMIN" ||
    workspace.ctx.permissions.includes("access_CEO_dashboard");
  if (!isFounder) throw new Error("FOUNDER_ACCESS_REQUIRED");
  return workspace;
}

export const getBusinessOsSnapshot = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  const live = await businessOsModules.fetchLiveSnapshot();
  return {
    budgetStatus: liveOrchestrationEngine.getBudgetStatus(),
    adapters: liveOrchestrationEngine.listRegisteredAdapters().map(({ executePrompt, ...rest }) => rest),
    pnl: live.pnl,
    leads: live.leads,
    slas: live.slas,
    inventory: live.inventory,
    sre: live.sre,
    roster: live.roster,
    fleet: live.fleet,
    quickStats: live.quickStats,
    pendingApprovals: founderApprovalGates.listPendingRequests(),
    auditChain: founderApprovalGates.getAuditChain(),
  };
});

export const executeFounderCommandFn = createServerFn({ method: "POST" })
  .validator((input: { command: string }) => input)
  .handler(async ({ data }) => {
    const ws = await requireFounderAccess();
    const res = await autonomousCommandOrchestrator.executeFounderCommand(data.command);
    if (res.pendingApproval) {
      try {
        const sql = await getSql();
        await sql.query(
          `INSERT INTO founder_approvals (id, org_id, module, action, details_json, amount_paise, status, requested_by, requested_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'PENDING', $7, NOW())
           ON CONFLICT (id) DO NOTHING`,
          [
            res.pendingApproval.id,
            ws.ctx.orgId,
            res.pendingApproval.domain,
            res.pendingApproval.title,
            JSON.stringify(res.pendingApproval.payload || {}),
            Math.round((res.pendingApproval.amountInr || 0) * 100),
            ws.ctx.userId,
          ]
        );
      } catch (err) {
        console.error("[BusinessOS] Failed to insert founder_approvals record:", err);
        throw err;
      }
    }
    return res;
  });

export const approveFounderActionFn = createServerFn({ method: "POST" })
  .validator((input: { id: string }) => input)
  .handler(async ({ data }) => {
    const ws = await requireFounderAccess();
    const gateRes = founderApprovalGates.approveRequest(data.id);
    try {
      const sql = await getSql();
      await sql.query(
        `UPDATE founder_approvals SET status = 'APPROVED', approved_by_user_id = $2, resolved_at = NOW() WHERE id = $1`,
        [data.id, ws.ctx.userId]
      );
      await appendAudit({
        orgId: ws.ctx.orgId,
        employeeId: ws.ctx.employeeId,
        userId: ws.ctx.userId,
        roleKey: ws.ctx.actingRoleKey,
        action: "founder_gate.approved",
        targetType: "founder_approvals",
        targetId: data.id,
        next: gateRes.request ?? { id: data.id, status: "APPROVED" },
        reason: gateRes.message,
      });
    } catch (err) {
      console.error("[BusinessOS] Failed to persist founder approval:", err);
      throw err;
    }
    return gateRes;
  });

export const rejectFounderActionFn = createServerFn({ method: "POST" })
  .validator((input: { id: string; reason?: string }) => input)
  .handler(async ({ data }) => {
    const ws = await requireFounderAccess();
    const gateRes = founderApprovalGates.rejectRequest(data.id, data.reason);
    try {
      const sql = await getSql();
      await sql.query(
        `UPDATE founder_approvals SET status = 'REJECTED', approved_by_user_id = $2, notes = $3, resolved_at = NOW() WHERE id = $1`,
        [data.id, ws.ctx.userId, data.reason || "Rejected by Founder"]
      );
      await appendAudit({
        orgId: ws.ctx.orgId,
        employeeId: ws.ctx.employeeId,
        userId: ws.ctx.userId,
        roleKey: ws.ctx.actingRoleKey,
        action: "founder_gate.rejected",
        targetType: "founder_approvals",
        targetId: data.id,
        reason: data.reason || "Rejected by Founder",
      });
    } catch (err) {
      console.error("[BusinessOS] Failed to persist founder rejection:", err);
      throw err;
    }
    return gateRes;
  });

// Compatibility exports for existing callers.
export const getPendingApprovals = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return founderApprovalGates.listPendingRequests();
});

export const getBudgetStatus = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return liveOrchestrationEngine.getBudgetStatus();
});

export const getRegisteredAdapters = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return liveOrchestrationEngine.listRegisteredAdapters().map(({ executePrompt, ...rest }) => rest);
});

export const getFinancialPnL = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return (await businessOsModules.fetchLiveSnapshot()).pnl;
});

export const getLawfulOpportunities = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return (await businessOsModules.fetchLiveSnapshot()).leads;
});

export const getKitchenSlas = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return (await businessOsModules.fetchLiveSnapshot()).slas;
});

export const getInventoryAlerts = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return (await businessOsModules.fetchLiveSnapshot()).inventory;
});

export const getSreHealth = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return (await businessOsModules.fetchLiveSnapshot()).sre;
});

export const getMinimalStaffRoster = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return businessOsModules.getMinimalStaffRoster();
});

export const getAuditChain = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  return founderApprovalGates.getAuditChain();
});

export const getDigitalWorkforceData = createServerFn({ method: "GET" }).handler(async () => {
  await requireFounderAccess();
  const sql = await getSql();
  
  const agents = await sql`
    SELECT id, role, capabilities, status, created_at 
    FROM agent_registry 
    ORDER BY created_at DESC
  `;
  
  const activeTasks = await sql`
    SELECT t.id, t.agent_id, t.payload, t.status, t.cost, t.started_at, a.role
    FROM agent_tasks t
    JOIN agent_registry a ON t.agent_id = a.id
    WHERE t.status IN ('PENDING', 'RUNNING')
    ORDER BY t.started_at DESC NULLS LAST
  `;
  
  const taskHistory = await sql`
    SELECT t.id, t.agent_id, t.payload, t.status, t.result, t.cost, t.error_details, t.completed_at, a.role
    FROM agent_tasks t
    JOIN agent_registry a ON t.agent_id = a.id
    WHERE t.status IN ('COMPLETED', 'FAILED')
    ORDER BY t.completed_at DESC
    LIMIT 50
  `;
  
  return {
    agents: agents as any[],
    activeTasks: activeTasks as any[],
    taskHistory: taskHistory as any[]
  };
});

