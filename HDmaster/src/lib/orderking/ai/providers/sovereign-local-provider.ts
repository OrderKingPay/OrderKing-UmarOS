import type {
  AIProvider,
  AnalysisRequest,
  AnalysisResponse,
  ChatChunk,
  ChatRequest,
  ChatResponse,
  CodeRequest,
  CodeResponse,
  StructuredRequest,
  ToolCall,
} from "./provider-interface.ts";

/**
 * Local Deterministic Rule Fallback Provider
 *
 * Keyword-based local fallback used when external LLM API keys are not configured.
 */
export class SovereignLocalProvider implements AIProvider {
  readonly id = "sovereign-local";
  readonly name = "Sovereign Local Rule Fallback";
  readonly supportedModels = ["local-core"];

  get isConfigured(): boolean {
    return true; // Always operational by design
  }

  async chat(input: ChatRequest): Promise<ChatResponse> {
    const start = Date.now();
    const model = input.model || "local-core";
    
    // Extract last user message
    const lastUserMsg = input.messages
      .slice()
      .reverse()
      .find((m) => m.role === "user");

    const textContent = Array.isArray(lastUserMsg?.content)
      ? lastUserMsg?.content.map((c) => c.text || "").join(" ")
      : (lastUserMsg?.content as string) || "";

    const lower = textContent.toLowerCase();

    // Determine Intent and synthesize response
    let responseText = "";
    let toolCalls: ToolCall[] | undefined = undefined;

    if (input.tools && input.tools.length > 0) {
      // Tool selection heuristics
      if (lower.includes("state") || lower.includes("overview") || lower.includes("health") || lower.includes("summary")) {
        toolCalls = [{
          callId: `call_${Date.now()}_state`,
          name: "get_platform_state",
          arguments: {},
        }];
        responseText = `Executing platform state assessment via Sovereign Local Core.`;
      } else if (lower.includes("cancel") || lower.includes("cancellation")) {
        toolCalls = [{
          callId: `call_${Date.now()}_cancel`,
          name: "diagnose_cancellations",
          arguments: { limit: 10 },
        }];
        responseText = `Diagnosing operational cancellations across active fulfillment zones.`;
      } else if (lower.includes("reconcil") || lower.includes("finance") || lower.includes("volume") || lower.includes("ledger")) {
        toolCalls = [{
          callId: `call_${Date.now()}_fin`,
          name: "get_financial_reconciliation",
          arguments: {},
        }];
        responseText = `Analyzing T+1 financial settlements and ledger distribution.`;
      } else if (lower.includes("refund")) {
        toolCalls = [{
          callId: `call_${Date.now()}_ref`,
          name: "prepare_eligible_refunds",
          arguments: {},
        }];
        responseText = `Evaluating cancelled unrefunded orders for reconciliation.`;
      } else if (lower.includes("exception") || lower.includes("delay") || lower.includes("stuck") || lower.includes("issue")) {
        toolCalls = [{
          callId: `call_${Date.now()}_ex`,
          name: "find_operational_exceptions",
          arguments: {},
        }];
        responseText = `Scanning real-time order lifecycle for delivery SLA violations.`;
      }
    }

    if (!responseText) {
      if (input.responseFormat === "json_object") {
        if (lower.includes("state") || lower.includes("health")) {
          responseText = JSON.stringify({ toolId: "get_platform_state", arguments: {} });
        } else if (lower.includes("exception") || lower.includes("problem")) {
          responseText = JSON.stringify({ toolId: "find_operational_exceptions", arguments: {} });
        } else if (lower.includes("cancel")) {
          responseText = JSON.stringify({ toolId: "diagnose_cancellations", arguments: {} });
        } else if (lower.includes("finance") || lower.includes("ledger")) {
          responseText = JSON.stringify({ toolId: "get_financial_reconciliation", arguments: {} });
        } else {
          responseText = JSON.stringify({ toolId: "get_platform_state", arguments: {} });
        }
      } else {
        responseText = `[UMAR AI Local Router] Command received: "${textContent}". No external LLM API key is active; use a structured tool command or configure a live provider key in Settings.`;
      }
    }

    return {
      provider: this.name,
      model,
      text: responseText,
      toolCalls,
      usage: {
        promptTokens: textContent.length / 4,
        completionTokens: responseText.length / 4,
        totalTokens: (textContent.length + responseText.length) / 4,
        estimatedCostUsd: 0.00,
      },
      latencyMs: Date.now() - start,
    };
  }

  async *stream(input: ChatRequest): AsyncIterable<ChatChunk> {
    const res = await this.chat(input);
    yield {
      deltaText: res.text,
      toolCalls: res.toolCalls,
      done: true,
    };
  }

  async analyze(input: AnalysisRequest): Promise<AnalysisResponse> {
    return {
      provider: this.name,
      model: "local-core",
      summary: `Local keyword fallback summary for objective: ${input.objective}. Configure an external LLM API key for full analysis.`,
      findings: [
        "No external LLM API key configured for deep model analysis",
      ],
      recommendations: [
        "Configure GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY in Settings",
      ],
      confidenceScore: 0,
      rawAnalysis: "Local fallback mode active.",
    };
  }

  async generateCode(input: CodeRequest): Promise<CodeResponse> {
    const boilerplates: Record<string, string> = {
      typescript: `// Local rule fallback (${this.id}) stub — configure external LLM key for synthesis\nexport function validateInput(data: unknown): boolean {\n  return Boolean(data);\n}\n`,
      sql: `-- Configure external LLM key for SQL generation\nSELECT id, status FROM orders LIMIT 50;\n`,
      python: `# Configure external LLM key for Python generation\ndef validate_event(event):\n    return bool(event)\n`,
    };

    return {
      provider: this.name,
      model: "local-core",
      code: boilerplates[input.language] || `// Local template (${this.id}) for ${input.language}\n`,
      explanation: "Static local fallback template; configure a cloud LLM API key for code synthesis.",
      dependencies: [],
    };
  }

  async generateStructuredOutput<T>(input: StructuredRequest): Promise<T> {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(input.schema)) {
      result[key] = "";
    }
    return result as T;
  }
}
