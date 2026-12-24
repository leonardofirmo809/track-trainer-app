import { createFileRoute } from "@tanstack/react-router";
import { garminDeps, recordGarminNotice } from "@/lib/garmin-deps.server";
import { answerGarminWebhook, isGarminWebhookKey } from "@/lib/garmin-webhook.server";

// Webhooks da Garmin. kind: "deregistrations", "permissions", "activities" ou "activity-details".
// Não depende da chave geral da integração: enquanto houver alguém conectado,
// um aviso de revogação precisa ser atendido, mesmo com novas conexões fechadas.
export const Route = createFileRoute("/api/integrations/garmin/webhooks/$key/$kind")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (!(await isGarminWebhookKey(params.key, process.env.GARMIN_WEBHOOK_KEY)))
          return new Response(null, { status: 404 });
        return answerGarminWebhook(params.kind, request, garminDeps, recordGarminNotice);
      },
      ANY: () => new Response(null, { status: 405, headers: { Allow: "POST" } }),
    },
  },
});
