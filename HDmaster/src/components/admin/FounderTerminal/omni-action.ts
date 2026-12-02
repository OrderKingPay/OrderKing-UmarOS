import { createServerFn } from '@tanstack/react-start';
import { authMiddleware } from '@/lib/auth/middleware';
import { ensureWorkspace, appendAudit } from '@/lib/orderking/server/workspace.server';
import { getSql } from '@/lib/db';
import { executeFounderAction } from '@/lib/orderking/tech-registry/catalog';
import { runAlgorithmicAutoDispatch } from '@/lib/orderking/server/auto-dispatch-engine.server';
import { GoogleGeminiProvider } from '@/lib/orderking/ai/providers/gemini-provider';

const AVAILABLE_OMNI_TOOLS = [
  { id: 'getPlatformHealth', description: 'Run live PostgreSQL query timing, order/rider/settlement counts, and env gateway diagnostics.' },
  { id: 'runAutoDispatch', description: 'Execute Haversine algorithmic dispatch matching unassigned orders to online riders.' },
  { id: 'runLedgerAudit', description: 'Verify double-entry ledger balance across orders and ledger_entries in PostgreSQL.' },
  { id: 'runComplianceAudit', description: 'Audit merchant FSSAI 14-digit licenses and Sec 52/194-O tax totals in PostgreSQL.' },
  { id: 'toggleRazorpayPlugin', description: 'Enable or disable Razorpay gateway config flag in app_configurations with audit trail.' },
] as const;

export type OmniCommandResult =
  | { status: 'SUCCESS'; intent: string; args: Record<string, any>; result: Record<string, any> }
  | { status: 'ERROR'; message: string };

function resolveDeterministicOmniTool(command: string): { toolId: string; args: Record<string, any> } | null {
  const q = command.toLowerCase();
  if (q.includes('dispatch') || q.includes('rider') || q.includes('assign')) {
    return { toolId: 'runAutoDispatch', args: {} };
  }
  if (q.includes('ledger') || q.includes('rebalance') || q.includes('audit') && q.includes('finance')) {
    return { toolId: 'runLedgerAudit', args: {} };
  }
  if (q.includes('fssai') || q.includes('gst') || q.includes('compliance')) {
    return { toolId: 'runComplianceAudit', args: {} };
  }
  if (q.includes('razorpay')) {
    return { toolId: 'toggleRazorpayPlugin', args: { enabled: !q.includes('disable') } };
  }
  if (q.includes('slowest') || q.includes('health') || q.includes('status') || q.includes('ping') || q.includes('db') || q.includes('api')) {
    return { toolId: 'getPlatformHealth', args: {} };
  }
  return null;
}

export const executeOmniCommand = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator((d: { command: string }) => d)
  .handler(async ({ context, data }): Promise<OmniCommandResult> => {
    try {
      const ws = await ensureWorkspace(context.userId);
      if (ws.ctx.actingRoleKey !== 'SUPER_ADMIN' && ws.ctx.actingRoleKey !== 'FOUNDER') {
        return { status: 'ERROR', message: 'FORBIDDEN: Founder or Super Admin access required.' };
      }

      let toolId: string | null = null;
      let args: Record<string, any> = {};

      const ai = new GoogleGeminiProvider();
      if (ai.isConfigured) {
        try {
          const toolDescriptions = AVAILABLE_OMNI_TOOLS.map(t => `${t.id}: ${t.description}`).join('\n');
          const intentRes = await ai.chat({
            messages: [{
              role: 'user',
              content: `Founder Command: "${data.command}"\nMap this to the best tool.\nAvailable Tools:\n${toolDescriptions}`,
            }],
            systemPrompt: `Respond purely with JSON containing 'toolId' and 'arguments'.`,
            responseFormat: 'json_object',
          });
          const parsed = JSON.parse(intentRes.text);
          if (parsed.toolId) {
            toolId = String(parsed.toolId);
            args = (parsed.arguments && typeof parsed.arguments === 'object') ? parsed.arguments : {};
          }
        } catch {
          // Fall back cleanly to deterministic parser if LLM call errors
        }
      }

      if (!toolId) {
        const det = resolveDeterministicOmniTool(data.command);
        if (det) {
          toolId = det.toolId;
          args = det.args;
        }
      }

      if (!toolId) {
        return {
          status: 'ERROR',
          message: `Unrecognized command. Supported commands: ${AVAILABLE_OMNI_TOOLS.map(t => t.id).join(', ')}.`,
        };
      }

      const sql = await getSql();
      let executionData: Record<string, any>;

      if (toolId === 'toggleRazorpayPlugin') {
        const enabled = args.enabled !== false;
        const existingRows = await sql`SELECT value_json FROM app_configurations WHERE key = 'plugin_connectors' LIMIT 1`;
        const current = (existingRows[0]?.value_json as Record<string, any> | undefined) || {};
        const nextConfig = {
          ...current,
          razorpay: { ...(current.razorpay || {}), enabled },
        };
        await sql.query(
          `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
           VALUES ('plugin_connectors', $1::jsonb, 'connectors', 'Plugin Switchboard Config', NOW(), $2)
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
          [JSON.stringify(nextConfig), ws.ctx.userId]
        );
        await appendAudit({
          orgId: ws.ctx.orgId,
          employeeId: ws.ctx.employeeId,
          userId: ws.ctx.userId,
          roleKey: ws.ctx.actingRoleKey,
          action: 'plugin.razorpay.toggle',
          targetType: 'app_configurations',
          targetId: 'plugin_connectors',
          next: { razorpayEnabled: enabled },
          reason: `OmniCommand: ${data.command}`,
        });
        executionData = {
          success: true,
          razorpayEnabled: enabled,
          gatewayKeysPresent: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
          persistedTo: 'app_configurations(plugin_connectors)',
        };
      } else if (toolId === 'runAutoDispatch') {
        const dispatchRes = await runAlgorithmicAutoDispatch();
        executionData = { ...dispatchRes };
      } else if (toolId === 'runLedgerAudit') {
        const auditRes = await executeFounderAction('founder_action_double_entry_rebalance', {
          operatorId: ws.ctx.userId,
          reason: `OmniCommand: ${data.command}`,
        });
        executionData = { ...auditRes };
      } else if (toolId === 'runComplianceAudit') {
        const auditRes = await executeFounderAction('founder_action_statutory_gst_fssai_audit', {
          operatorId: ws.ctx.userId,
          reason: `OmniCommand: ${data.command}`,
        });
        executionData = { ...auditRes };
      } else {
        const t0 = Date.now();
        const stats = await sql<{
          orders: number;
          active_orders: number;
          riders_online: number;
          open_tickets: number;
          pending_batches: number;
        }>`
          SELECT
            (SELECT COUNT(*)::int FROM orders) AS orders,
            (SELECT COUNT(*)::int FROM orders WHERE UPPER(COALESCE(status, state, '')) IN ('PLACED','CONFIRMED','PREPARING','READY','RIDER_ASSIGNED','PICKED_UP')) AS active_orders,
            (SELECT COUNT(*)::int FROM riders WHERE COALESCE(online, 0) = 1 OR is_online = true) AS riders_online,
            (SELECT COUNT(*)::int FROM tickets WHERE UPPER(COALESCE(status, '')) NOT IN ('RESOLVED','CLOSED')) AS open_tickets,
            (SELECT COUNT(*)::int FROM settlement_batches WHERE UPPER(COALESCE(status, state, '')) IN ('PENDING','READY_FOR_PAYOUT')) AS pending_batches
        `;
        const dbLatencyMs = Date.now() - t0;
        executionData = {
          dbConnected: true,
          dbQueryLatencyMs: dbLatencyMs,
          liveCounts: stats[0] ?? {},
          envGateways: {
            razorpay: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
            razorpayX: Boolean(process.env.RAZORPAYX_ACCOUNT_NUMBER),
            fast2sms: Boolean(process.env.FAST2SMS_API_KEY),
            twoFactor: Boolean(process.env.TWOFACTOR_API_KEY || process.env.OTP_2FACTOR_API_KEY),
            whatsappCloud: Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
            gemini: Boolean(process.env.GEMINI_API_KEY),
          },
        };
      }

      return {
        status: 'SUCCESS',
        intent: toolId,
        args,
        result: executionData,
      };
    } catch (e: any) {
      return {
        status: 'ERROR',
        message: e?.message || 'Internal error',
      };
    }
  });
