// Liga a lógica da Garmin ao banco e à rede reais do Worker.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { loadGarminConfig } from "@/lib/garmin-oauth.server";
import { runGarminMaintenance } from "@/lib/garmin-session.server";
import {
  createGarminActivityStore,
  createGarminStore,
  deleteOldGarminNotices,
  saveGarminNotice,
} from "@/lib/garmin-store.server";
import type { GarminNotice } from "@/lib/garmin-webhook.server";

const NOTICE_DAYS = 30;

export async function garminDeps() {
  return {
    config: await loadGarminConfig(process.env),
    store: createGarminStore(supabaseAdmin),
    activities: createGarminActivityStore(supabaseAdmin),
    fetch: (url: string, init: RequestInit) => fetch(url, init),
  };
}

export const recordGarminNotice = (notice: GarminNotice) => saveGarminNotice(supabaseAdmin, notice);

/** Chamado pelo cron do Worker (src/server.ts). Sem credenciais, não faz nada. */
export async function runScheduledGarminMaintenance() {
  if (!process.env.GARMIN_CLIENT_ID) return;
  try {
    const { done, failed } = await runGarminMaintenance(await garminDeps());
    if (done || failed) console.log(`[Garmin] manutenção: ${done} ok, ${failed} pendentes.`);
  } catch (e) {
    console.error("[Garmin] manutenção:", e instanceof Error ? e.message : "erro desconhecido");
  }
  try {
    const before = new Date(Date.now() - NOTICE_DAYS * 86_400_000).toISOString();
    await deleteOldGarminNotices(supabaseAdmin, before);
  } catch (e) {
    console.error("[Garmin] limpeza:", e instanceof Error ? e.message : "erro desconhecido");
  }
}
