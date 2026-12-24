import { createFileRoute } from "@tanstack/react-router";
import { garminDeps } from "@/lib/garmin-deps.server";
import { handleGarminWebhook, isGarminWebhookKey } from "@/lib/garmin-webhook.server";

// Webhooks da Garmin. kind: "deregistrations", "permissions", "activities" ou "activity-details".
// Não depende da chave geral da integração: enquanto houver alguém conectado,
// um aviso de revogação precisa ser atendido, mesmo com novas conexões fechadas.
export const Route = createFileRoute("/api/integrations/garmin/webhooks/$key/$kind")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (!(await isGarminWebhookKey(params.key, process.env.GARMIN_WEBHOOK_KEY)))
          return new Response(null, { status: 404 });
        try {
          return await handleGarminWebhook(params.kind, request, garminDeps);
        } catch (e) {
          console.error("[Garmin] webhook:", e instanceof Error ? e.message : "erro desconhecido");
          return new Response(null, { status: 503 });
        }
      },
      ANY: () => new Response(null, { status: 405, headers: { Allow: "POST" } }),
    },
  },
});
