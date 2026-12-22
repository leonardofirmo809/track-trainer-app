import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  GARMIN_BROWSER_COOKIE,
  garminOutcomeResponse,
  garminUnavailableResponse,
  isGarminCallbackOpen,
  isGarminEnabledFor,
} from "@/lib/garmin-feature";
import { finishGarminOAuth, loadGarminConfig } from "@/lib/garmin-oauth.server";
import { createGarminStore } from "@/lib/garmin-store.server";

// Retorno do OAuth da Garmin (rota de servidor, sem página/JS no cliente).
// code e state nunca são registrados em log nem repassados no redirecionamento.
export const Route = createFileRoute("/api/integrations/garmin/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const testUsers = process.env.GARMIN_TEST_USER_IDS;
        if (!isGarminCallbackOpen(testUsers)) return garminUnavailableResponse();
        try {
          const outcome = await finishGarminOAuth(
            {
              config: await loadGarminConfig(process.env),
              store: createGarminStore(supabaseAdmin),
              fetch: (url, init) => fetch(url, init),
            },
            {
              params: new URL(request.url).searchParams,
              browserToken: getCookie(GARMIN_BROWSER_COOKIE),
            },
            (userId) => isGarminEnabledFor(userId, testUsers),
          );
          return garminOutcomeResponse(outcome);
        } catch (e) {
          console.error("[Garmin] retorno:", e instanceof Error ? e.message : "erro desconhecido");
          return garminOutcomeResponse("erro");
        }
      },
      ANY: () => new Response(null, { status: 405, headers: { Allow: "GET" } }),
    },
  },
});
