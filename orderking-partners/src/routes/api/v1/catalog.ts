import { createFileRoute } from "@tanstack/react-router";
import { fetchPublicCatalog } from "@/lib/server/api-menu";

export const Route = createFileRoute("/api/v1/catalog")({
  server: {
    handlers: {
      GET: async () => {
        const body = await fetchPublicCatalog();
        return new Response(JSON.stringify(body), {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=15, stale-while-revalidate=60",
          },
        });
      },
    },
  },
});
