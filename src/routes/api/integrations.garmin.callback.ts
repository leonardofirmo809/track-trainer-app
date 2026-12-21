import { createFileRoute } from "@tanstack/react-router";
import { garminUnavailableResponse } from "@/lib/garmin-feature";

// Rota de servidor (sem página/JS no cliente) reservada para o OAuth da
// Garmin. Fase 0: sempre redireciona para o aviso de indisponível.
export const Route = createFileRoute("/api/integrations/garmin/callback")({
  server: {
    handlers: {
      GET: () => garminUnavailableResponse(),
      ANY: () => new Response(null, { status: 405, headers: { Allow: "GET" } }),
    },
  },
});
