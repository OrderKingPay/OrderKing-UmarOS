import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type {
  UmarOsTelemetryData,
  UmarOsEngineSettings,
  FounderCommandResponse,
  AutonomousRefundResult
} from "./umaros-supreme.server";
import type { RefundClaimPayload } from "../security/military-anti-fraud-shield.ts";

export type { UmarOsTelemetryData, UmarOsEngineSettings, FounderCommandResponse, AutonomousRefundResult };

async function assertFounderRole(userId: string) {
  const { ensureWorkspace } = await import("../server/workspace.server");
  const ws = await ensureWorkspace(userId);
  if (
    ws.ctx.roleKey !== "SUPER_ADMIN" &&
    ws.ctx.actingRoleKey !== "SUPER_ADMIN" &&
    ws.ctx.actingRoleKey !== "FOUNDER" &&
    !ws.ctx.permissions.includes("access_CEO_dashboard")
  ) {
    throw new Error("FORBIDDEN: Founder or Super Admin access required for UmarOS control.");
  }
  return ws;
}

export const getUmarOsTelemetry = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<UmarOsTelemetryData> => {
    await assertFounderRole(context.userId);
    const { fetchUmarOsTelemetry } = await import("./umaros-supreme.server");
    return fetchUmarOsTelemetry();
  });

export const updateUmarOsSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((newSettings: Partial<UmarOsEngineSettings>) => newSettings)
  .handler(async ({ context, data }): Promise<{ ok: boolean; settings: UmarOsEngineSettings }> => {
    await assertFounderRole(context.userId);
    const { applyUmarOsSettings } = await import("./umaros-supreme.server");
    return applyUmarOsSettings(data);
  });

export const triggerAutoDispatchNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await assertFounderRole(context.userId);
    const { executeAutoDispatchCore } = await import("./umaros-supreme.server");
    return executeAutoDispatchCore();
  });

export const triggerAutonomousAuditNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await assertFounderRole(context.userId);
    const { executeAutonomousAuditCore } = await import("./umaros-supreme.server");
    return executeAutonomousAuditCore();
  });

export const executeFounderConsoleCommand = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((payload: { command: string; model?: string }) => payload)
  .handler(async ({ context, data }): Promise<FounderCommandResponse> => {
    await assertFounderRole(context.userId);
    const { runFounderConsoleCommandCore } = await import("./umaros-supreme.server");
    return runFounderConsoleCommandCore(data);
  });

export const executeAutonomousRefund = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((params: { claim: RefundClaimPayload; signature: string; clientIp?: string; merchantIp?: string }) => params)
  .handler(async ({ context, data }): Promise<AutonomousRefundResult> => {
    await assertFounderRole(context.userId);
    const { executeAutonomousRefundCore } = await import("./umaros-supreme.server");
    return executeAutonomousRefundCore(data);
  });

