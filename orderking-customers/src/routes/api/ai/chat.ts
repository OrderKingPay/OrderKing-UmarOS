
import { createFileRoute } from "@tanstack/react-router";
import { getSessionUser } from "@/lib/auth/verify.server";
import { executeFounderAiChat, type AiChatRequest, type StreamEvent } from "@/lib/server/ai-chat-service.server";
import { aiChatLimiter } from "@/lib/security/rate-limiter";

export const Route = createFileRoute("/api/ai/chat")({
  
  server: {
    handlers: {
      POST: async ({ request }: any) => {
        try {
          let sessionUser = null;
          try {
            sessionUser = await getSessionUser();
          } catch {
            // Guest visitor browsing publicly
          }
          const clientIp = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "public-client";
          const clientIdentifier = sessionUser?.id || `guest_${clientIp.split(",")[0].trim()}`;

          const rateCheck = aiChatLimiter.isAllowed(clientIdentifier);
          if (!rateCheck.allowed) {
            return new Response(
              JSON.stringify({ error: "AI assistant rate limit reached. Please wait a moment." }),
              {
                status: 429,
                headers: {
                  "content-type": "application/json",
                  "Retry-After": String(Math.ceil(rateCheck.resetMs / 1000)),
                },
              }
            );
          }

          const body = (await request.json()) as AiChatRequest;
          const acceptHeader = request.headers.get("accept") || "";
          const prefersStream = acceptHeader.includes("text/event-stream");

          if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
            return new Response(JSON.stringify({ error: "messages array is required" }), {
              status: 400,
              headers: { "content-type": "application/json" },
            });
          }

          if (prefersStream) {
            const encoder = new TextEncoder();
            const stream = new ReadableStream({
              async start(controller) {
                try {
                  await executeFounderAiChat(body, (event: StreamEvent) => {
                    const sseChunk = `data: ${JSON.stringify(event)}\n\n`;
                    controller.enqueue(encoder.encode(sseChunk));
                  });
                  controller.close();
                } catch (err) {
                  const errorEvent: StreamEvent = {
                    type: "error",
                    data: { message: err instanceof Error ? err.message : String(err) },
                  };
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(errorEvent)}\n\n`));
                  controller.close();
                }
              },
            });

            return new Response(stream, {
              status: 200,
              headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
              },
            });
          }

          // Non-streaming fallback
          const result = await executeFounderAiChat(body);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        } catch (error) {
          return new Response(
            JSON.stringify({ error: error instanceof Error ? error.message : "Internal chat error" }),
            { status: error instanceof Error && error.message.includes("No external AI provider") ? 503 : 500, headers: { "content-type": "application/json" } }
          );
        }
      },
    },
  },
});


