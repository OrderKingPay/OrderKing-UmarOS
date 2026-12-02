import { globalToolFabric } from './universal-tool-fabric';
import { z } from 'zod';
import { getSql } from '@/lib/db';

export function registerFounderTools() {
  globalToolFabric.register({
    id: 'get_platform_state',
    scope: 'system:read',
    permissions: ['SUPER_ADMIN', 'FOUNDER'],
    sideEffects: false,
    failureHandling: 'THROW',
    timeoutsMs: 5000,
    retryRules: { maxAttempts: 1, backoffMs: 0 },
    securityBoundaries: ['tenant_isolation'],
    inputSchema: z.object({}),
    outputSchema: z.object({ users: z.number(), orders: z.number() }),
    validate: (input) => ({}),
    authorize: async (ctx) => ctx.role === 'SUPER_ADMIN' || ctx.role === 'FOUNDER',
    verify: (output: any) => typeof output.users === 'number',
    execute: async () => {
      const sql = await getSql();
      const users = await sql`SELECT count(*) as count FROM "user"`;
      const orders = await sql`SELECT count(*) as count FROM orders WHERE status != 'DELIVERED'`;
      return { 
        users: Number(users[0]?.count || 0),
        orders: Number(orders[0]?.count || 0)
      };
    }
  });

  globalToolFabric.register({
    id: 'get_financial_reconciliation',
    scope: 'finance:read',
    permissions: ['SUPER_ADMIN', 'FOUNDER'],
    sideEffects: false,
    failureHandling: 'RETRY',
    timeoutsMs: 10000,
    retryRules: { maxAttempts: 3, backoffMs: 1000 },
    securityBoundaries: ['financial_isolation'],
    inputSchema: z.object({ date: z.string().optional() }),
    outputSchema: z.object({ totalVolume: z.number() }),
    validate: (input: any) => ({ date: input?.date }),
    authorize: async (ctx) => ctx.role === 'SUPER_ADMIN' || ctx.role === 'FOUNDER',
    verify: (output: any) => typeof output.totalVolume === 'number',
    execute: async () => {
      const sql = await getSql();
      const tx = await sql`
        SELECT COALESCE(SUM(ABS(COALESCE(amount_paise, 0))), 0)::bigint AS total_paise
        FROM ledger_entries
        WHERE UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      return { totalVolume: Math.round(Number(tx[0]?.total_paise || 0) / 100) };
    }
  });

  globalToolFabric.register({
    id: 'find_operational_exceptions',
    scope: 'ops:read',
    permissions: ['SUPER_ADMIN', 'FOUNDER'],
    sideEffects: false,
    failureHandling: 'THROW',
    timeoutsMs: 5000,
    retryRules: { maxAttempts: 1, backoffMs: 0 },
    securityBoundaries: ['tenant_isolation'],
    inputSchema: z.object({}),
    outputSchema: z.object({ exceptions: z.array(z.any()) }),
    validate: (input) => ({}),
    authorize: async (ctx) => ctx.role === 'SUPER_ADMIN' || ctx.role === 'FOUNDER',
    verify: (output: any) => Array.isArray(output.exceptions),
    execute: async () => {
      const sql = await getSql();
      const exceptions = await sql`
        SELECT id, restaurant_id, status, created_at 
        FROM orders 
        WHERE (status = 'PREPARING' AND created_at < NOW() - INTERVAL '1 hour')
           OR (status = 'PENDING' AND created_at < NOW() - INTERVAL '15 minutes')
      `;
      return { exceptions: Array.from(exceptions) };
    }
  });

  globalToolFabric.register({
    id: 'diagnose_cancellations',
    scope: 'ops:read',
    permissions: ['SUPER_ADMIN', 'FOUNDER'],
    sideEffects: false,
    failureHandling: 'THROW',
    timeoutsMs: 5000,
    retryRules: { maxAttempts: 1, backoffMs: 0 },
    securityBoundaries: ['tenant_isolation'],
    inputSchema: z.object({ timeframe: z.string().optional() }),
    outputSchema: z.object({ count: z.number(), recent: z.array(z.any()) }),
    validate: (input: any) => ({ timeframe: input?.timeframe }),
    authorize: async (ctx) => ctx.role === 'SUPER_ADMIN' || ctx.role === 'FOUNDER',
    verify: (output: any) => typeof output.count === 'number',
    execute: async () => {
      const sql = await getSql();
      const recent = await sql`
        SELECT id, restaurant_id, COALESCE(total_paise, total_amount, 0)::bigint AS total_paise, created_at
        FROM orders
        WHERE UPPER(COALESCE(status, state, '')) = 'CANCELLED'
        ORDER BY created_at DESC LIMIT 5
      `;
      const count = await sql`SELECT count(*)::int as c FROM orders WHERE UPPER(COALESCE(status, state, '')) = 'CANCELLED'`;
      return { count: Number(count[0]?.c || 0), recent: Array.from(recent) };
    }
  });

  globalToolFabric.register({
    id: 'prepare_eligible_refunds',
    scope: 'finance:write',
    permissions: ['SUPER_ADMIN', 'FOUNDER'],
    sideEffects: true,
    failureHandling: 'THROW',
    timeoutsMs: 5000,
    retryRules: { maxAttempts: 1, backoffMs: 0 },
    securityBoundaries: ['financial_isolation'],
    inputSchema: z.object({ dryRun: z.boolean().default(true) }),
    outputSchema: z.object({ refundsPrepared: z.number(), totalAmount: z.number() }),
    validate: (input: any) => ({ dryRun: input?.dryRun ?? true }),
    authorize: async (ctx) => ctx.role === 'SUPER_ADMIN' || ctx.role === 'FOUNDER',
    verify: (output: any) => typeof output.refundsPrepared === 'number',
    execute: async (input) => {
      const sql = await getSql();
      const eligible = await sql`
        SELECT o.id, COALESCE(o.total_paise, o.total_amount, 0)::bigint AS total_paise
        FROM orders o
        LEFT JOIN ledger_entries le ON le.order_id = o.id AND LOWER(COALESCE(le.kind, '')) = 'refund'
        LEFT JOIN refunds r ON r.order_id = o.id
        WHERE UPPER(COALESCE(o.status, o.state, '')) = 'CANCELLED'
          AND le.id IS NULL
          AND r.id IS NULL
      `;

      let totalAmount = 0;
      for (const row of eligible) {
        totalAmount += Number((row as any).total_paise || 0);
      }

      if (!input.dryRun && eligible.length > 0 && (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET)) {
        throw new Error('REQUIRES_EXTERNAL_SERVICE: RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET not configured for live refunds.');
      }

      return { refundsPrepared: eligible.length, totalAmount };
    }
  });
}
