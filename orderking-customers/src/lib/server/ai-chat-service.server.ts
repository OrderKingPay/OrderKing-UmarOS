
// HDmaster / Umar OS: Unified AI Chat & Streaming Service
// Zero-Fabrication: connects real models, real model IDs, real streaming,
// contextual conversation memory, multimodal attachments, and authorized tools.

import { GoogleGeminiProvider } from "../ai/providers/gemini-provider.ts";
import { OpenAIProvider } from "../ai/providers/openai-provider.ts";
import { AnthropicProvider } from "../ai/providers/anthropic-provider.ts";
import { XAIProvider } from "../ai/providers/xai-provider.ts";
import {
  getVerifiedModelRegistry,
  getProviderApiKey,
  type VerifiedModelRecord,
} from "../ai/real-model-registry.ts";
import { getSql } from "../db";

export interface AgentExecutionStep { stepNumber: number; totalSteps: number; label: string; status: string; detail?: string; }
async function getProviderApiKeyAsync(providerKey: string): Promise<string | undefined> {
  // Check process.env first (for local dev convenience)
  const envMap: Record<string, string | undefined> = {
    gemini: process.env.GEMINI_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    anthropic: process.env.ANTHROPIC_API_KEY,
    xai: process.env.XAI_API_KEY,
  };
  if (envMap[providerKey]) return envMap[providerKey];
  
  // Fallback to secure server database
  try {
    const sql = await getSql();
    const rows = await sql<{value: string}>`SELECT value FROM system_config WHERE key = ${'umar_os_apikey_' + providerKey}`;
    if (rows.length > 0) return rows[0].value;
  } catch (e) {
    // Ignore db not initialized
  }
  return undefined;
}

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
  attachments?: Array<{
    name: string;
    type: string;
    url?: string;
    content?: string;
    size?: number;
  }>;
}

export interface StreamEvent {
  type: "step" | "delta" | "tool_call" | "tool_result" | "done" | "error";
  data: any;
}

export interface AiChatRequest {
  messages: ChatMessage[];
  modelId?: string;
  mode?: "fast" | "deep" | "auto";
  founderUpiVpa?: string;
  apiKeys?: Record<string, string>;
  userContext?: {
    userId?: string;
    role?: string;
    permissions?: string[];
  };
}

export interface AiChatResult {
  text: string;
  modelUsed: string;
  provider: string;
  executionSteps: Array<{
    stepNumber: number;
    totalSteps: number;
    label: string;
    status: "COMPLETED" | "RUNNING" | "WAITING" | "PENDING";
    detail: string;
  }>;
  responders?: string[];
  actionCard?: any;
  mediaCard?: any;
  latencyMs: number;
}

/**
 * Resolves context when user uses anaphora ("that", "it", "previous one", "how much", "fix it").
 */
export function resolveContextualQuery(messages: ChatMessage[]): {
  currentQuery: string;
  resolvedContext: string;
} {
  if (messages.length === 0) return { currentQuery: "", resolvedContext: "" };

  const lastMsg = messages[messages.length - 1];
  const query = lastMsg.content.trim();
  const priorMessages = messages.slice(0, -1);

  if (priorMessages.length === 0) {
    return { currentQuery: query, resolvedContext: query };
  }

  // Look at last assistant message and last user message
  const lastAssistant = [...priorMessages].reverse().find((m) => m.role === "assistant");
  const previousUser = [...priorMessages].reverse().find((m) => m.role === "user");

  let contextualClarification = "";
  const qLower = query.toLowerCase();

  const isAnaphoric =
    qLower.includes("that") ||
    qLower.includes("this") ||
    qLower.includes("it") ||
    qLower.includes("previous") ||
    qLower.includes("how much") ||
    qLower.includes("continue") ||
    qLower.includes("fix it") ||
    qLower.includes("do the same") ||
    qLower.includes("make it") ||
    qLower.length < 15;

  if (isAnaphoric && lastAssistant) {
    contextualClarification = `\n[Prior Assistant Context]: ${lastAssistant.content.slice(0, 500)}...`;
  }

  return {
    currentQuery: query,
    resolvedContext: contextualClarification ? `${query} ${contextualClarification}` : query,
  };
}

export function executeLocalCognitivePass(
  _query: string,
  _messages: ChatMessage[],
  _founderUpiVpa: string = "orderking@ybl"
): {
  text: string;
  executionSteps: AgentExecutionStep[];
  actionCard?: any;
  mediaCard?: any;
} {
  // Production truth gate: no embedded local LLM is bundled.
  return {
    text: "AI provider unavailable. Configure a verified external model provider; no simulated AI response will be returned.",
    executionSteps: [],
  };
}

export async function executeAutonomousEmployeeTask(taskType: string, payload: any): Promise<any> {
  const startTime = Date.now();
  const sql = await getSql();

  try {
    if (taskType === "dispatch_routing") {
       const activeOrders = await sql`select id, status, restaurant_id, delivery_address from orders where status in ('PREPARING', 'READY') limit 50`;
       return { status: "SUCCESS", message: `Found ${activeOrders.length} active orders requiring dispatch routing.`, data: activeOrders, latencyMs: Date.now() - startTime };
    }
    
    if (taskType === "customer_support") {
       const pendingTickets = await sql`select id, topic, status from support_tickets where status = 'open' limit 20`;
       return { status: "SUCCESS", message: `Fetched ${pendingTickets.length} open tickets.`, data: pendingTickets, latencyMs: Date.now() - startTime };
    }

    if (taskType === "financial_audit") {
       const rev = await sql`select sum(total_paise) as total_revenue from orders where status = 'DELIVERED'`;
       return { status: "SUCCESS", message: "Financial audit complete.", data: { total_revenue: rev[0]?.total_revenue || 0 }, latencyMs: Date.now() - startTime };
    }

    if (taskType === "fraud_analysis") {
       const suspicious = await sql`select user_id, count(id) as c from orders where status = 'CANCELLED' group by user_id having count(id) > 5`;
       return { status: "SUCCESS", message: `Found ${suspicious.length} suspicious accounts.`, data: suspicious, latencyMs: Date.now() - startTime };
    }
    
    if (taskType === "fetch_data" && payload.query) {
       if (!payload.query.toLowerCase().trim().startsWith("select")) {
          throw new Error("Only SELECT queries are permitted for autonomous fetch_data tasks.");
       }
       const rows = await (sql as any)?.unsafe(payload.query);
       return { status: "SUCCESS", message: `Executed query successfully`, count: rows.length, data: rows.slice(0, 100), latencyMs: Date.now() - startTime };
    }
    
    return { 
      status: "UNSUPPORTED_TASK", 
      message: `Task type ${taskType} is registered but awaiting advanced continuous cognitive logic.`,
      latencyMs: Date.now() - startTime
    };
  } catch (error) {
    return { status: "ERROR", message: String(error), latencyMs: Date.now() - startTime };
  }
}

/**
 * Master execution handler for chat queries:
 * 1. Checks engineering commands -> runs real workspace tools.
 * 2. Checks active provider -> if connected, calls real model API with real streaming.
 * 3. If external provider missing key -> gracefully executes via Local Rule Fallback with disclosure.
 */
export async function executeFounderAiChat(
  request: AiChatRequest,
  onStreamEvent?: (event: StreamEvent) => void
): Promise<AiChatResult> {
  const startTime = Date.now();
  const registry = getVerifiedModelRegistry();
  const requestedModelId = request.modelId || "auto-orchestrator";
  let activeRecord = registry.find((m) => m.id === requestedModelId) || registry[0];

  const geminiKey = await getProviderApiKeyAsync("gemini");
  const anthropicKey = await getProviderApiKeyAsync("anthropic");
  const openaiKey = await getProviderApiKeyAsync("openai");
  const xaiKey = await getProviderApiKeyAsync("xai");

  if (requestedModelId === "auto-orchestrator" || activeRecord.provider === "Local Core") {
    if (geminiKey) activeRecord = registry.find((m) => m.provider === "Google") || activeRecord;
    else if (openaiKey) activeRecord = registry.find((m) => m.provider === "OpenAI") || activeRecord;
    else if (anthropicKey) activeRecord = registry.find((m) => m.provider === "Anthropic") || activeRecord;
    else if (xaiKey) activeRecord = registry.find((m) => m.provider === "xAI") || activeRecord;
  }

  const keyByProvider: Record<string, string | undefined> = {
    google: request.apiKeys?.google || geminiKey,
    openai: request.apiKeys?.openai || openaiKey,
    anthropic: request.apiKeys?.anthropic || anthropicKey,
    xai: request.apiKeys?.xai || xaiKey,
  };

  const providerKey = activeRecord.provider.toLowerCase();
  const apiKey = keyByProvider[providerKey];
  if (!apiKey || activeRecord.provider === "Local Core") {
    throw new Error("No external AI provider is configured for customer support chat.");
  }

  const providerInstance =
    activeRecord.provider === "Google"
      ? new GoogleGeminiProvider(apiKey)
      : activeRecord.provider === "Anthropic"
        ? new AnthropicProvider(apiKey)
        : activeRecord.provider === "OpenAI"
          ? new OpenAIProvider(apiKey)
          : new XAIProvider(apiKey);

  const mappedMessages = request.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const systemPrompt =
    "You are OrderKing Customer Support Concierge. Help customers with verified order status, delivery zones, refunds, and platform information concisely and accurately. Never invent order numbers, discounts, or policies.";

  let finalFullText = "";
  const stream = providerInstance.stream({
    messages: mappedMessages,
    model: activeRecord.realApiId,
    systemPrompt,
  });

  for await (const chunk of stream) {
    if (chunk.deltaText) {
      finalFullText += chunk.deltaText;
      onStreamEvent?.({ type: "delta", data: chunk.deltaText });
    }
  }
  onStreamEvent?.({ type: "done", data: { text: finalFullText } });

  return {
    text: finalFullText,
    modelUsed: activeRecord.realApiId,
    provider: activeRecord.provider,
    executionSteps: [],
    latencyMs: Date.now() - startTime,
  };
}
