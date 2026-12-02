import { GoogleGeminiProvider } from './providers/gemini-provider';
import { globalToolFabric, ToolContext } from './universal-tool-fabric';

const ai = new GoogleGeminiProvider();

function mapDeterministicTool(command: string): { toolId: string; arguments: Record<string, unknown> } | null {
  const q = command.toLowerCase();
  if (q.includes('refund')) return { toolId: 'prepare_eligible_refunds', arguments: { dryRun: true } };
  if (q.includes('cancel')) return { toolId: 'diagnose_cancellations', arguments: {} };
  if (q.includes('exception') || q.includes('delay') || q.includes('stuck')) return { toolId: 'find_operational_exceptions', arguments: {} };
  if (q.includes('finance') || q.includes('ledger') || q.includes('reconcil') || q.includes('settlement')) return { toolId: 'get_financial_reconciliation', arguments: {} };
  if (q.includes('state') || q.includes('summary') || q.includes('status') || q.includes('order') || q.includes('user')) return { toolId: 'get_platform_state', arguments: {} };
  return null;
}

export class FounderConversationalControl {
  async interpretAndExecute(command: string, context: ToolContext): Promise<any> {
    let toolId: string | null = null;
    let toolArgs: Record<string, unknown> = {};

    if (ai.isConfigured) {
      try {
        const intentRes = await ai.chat({
          messages: [{
            role: 'user',
            content: `Founder Command: "${command}"\nDetermine the exact internal platform tool and arguments required to satisfy this command.`
          }],
          systemPrompt: `You are the UMAR OS Founder Conversational Control Layer.
Available Tools:
1. 'get_platform_state' - Summarizes total users and active orders.
2. 'find_operational_exceptions' - Locates delayed/unresolved orders.
3. 'diagnose_cancellations' - Analyzes recent cancelled orders.
4. 'get_financial_reconciliation' - Summarizes ledger volume.
5. 'prepare_eligible_refunds' - Identifies cancelled unrefunded orders.
Respond purely with JSON containing 'toolId' and 'arguments'.`,
          responseFormat: 'json_object'
        });
        const parsed = JSON.parse(intentRes.text);
        if (parsed.toolId) {
          toolId = String(parsed.toolId);
          toolArgs = (parsed.arguments && typeof parsed.arguments === 'object') ? parsed.arguments : {};
        }
      } catch {
        // Fallback to deterministic router below
      }
    }

    if (!toolId) {
      const det = mapDeterministicTool(command);
      if (det) {
        toolId = det.toolId;
        toolArgs = det.arguments;
      }
    }

    if (!toolId) {
      return {
        status: ai.isConfigured ? 'ERROR' : 'REQUIRES_CREDENTIAL',
        message: ai.isConfigured
          ? 'Could not map command to a registered platform tool.'
          : 'Unrecognized command for deterministic routing; configure GEMINI_API_KEY for open-ended natural-language tool routing.',
      };
    }

    try {
      const result = await globalToolFabric.runTool(toolId, toolArgs, context);
      return {
        status: 'SUCCESS',
        toolExecuted: toolId,
        data: result
      };
    } catch (e: any) {
      return {
        status: 'EXECUTION_FAILED',
        message: e?.message || 'Execution failed'
      };
    }
  }
}

export const conversationalControl = new FounderConversationalControl();
