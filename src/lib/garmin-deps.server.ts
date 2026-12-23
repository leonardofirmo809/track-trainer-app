// Liga a lógica da Garmin ao banco e à rede reais do Worker.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { loadGarminConfig } from "@/lib/garmin-oauth.server";
import { runGarminMaintenance } from "@/lib/garmin-session.server";
import { createGarminActivityStore, createGarminStore } from "@/lib/garmin-store.server";

export async function garminDeps() {
  return {
    config: await loadGarminConfig(process.env),
    store: createGarminStore(supabaseAdmin),
    activities: createGarminActivityStore(supabaseAdmin),
    fetch: (url: string, init: RequestInit) => fetch(url, init),
  };
}

/** Chamado pelo cron do Worker (src/server.ts). Sem credenciais, não faz nada. */
export async function runScheduledGarminMaintenance() {
  if (!process.env.GARMIN_CLIENT_ID) return;
  try {
    const { done, failed } = await runGarminMaintenance(await garminDeps());
    if (done || failed) console.log(`[Garmin] manutenção: ${done} ok, ${failed} pendentes.`);
  } catch (e) {
    console.error("[Garmin] manutenção:", e instanceof Error ? e.message : "erro desconhecido");
  }
}
