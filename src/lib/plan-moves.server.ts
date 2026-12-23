// Leva para a planilha a data que o atleta mudou no Garmin Connect. Lê só as datas
// dos treinos que o 8020Pace enviou; o resto do calendário não é usado nem gravado.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { garminDeps } from "@/lib/garmin-deps.server";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { createGarminSendStore } from "@/lib/garmin-store.server";
import { readGarminDays } from "@/lib/garmin-workout-send.server";
import { applyGarminDays, planMoves, todayInBrazil } from "@/lib/plan-moves";
import { releasedPhase } from "@/lib/plan-phase-release";
import { planPayloadToWeeks } from "@/lib/plan-to-weeks";
import { TRAINING_PLAN_DISTANCES } from "@/lib/training-plan-access";

/** true se a planilha mudou. */
export async function syncGarminDays(userId: string): Promise<boolean> {
  if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS)) return false;
  const today = todayInBrazil();
  const deps = { ...(await garminDeps()), sends: createGarminSendStore(supabaseAdmin) };
  const changes = await readGarminDays(deps, userId, today);
  if (changes.length === 0) return false;

  const { data: plans, error } = await supabaseAdmin
    .from("training_plans")
    .select(
      "id, plan_type, payload, start_date, end_date, created_at, updated_at, students!inner(user_id)",
    )
    .eq("students.user_id", userId)
    .eq("status", "ativa")
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw new Error("Planilha: banco falhou ao ler.");
  const plan = plans?.[0];
  if (
    !plan ||
    !(TRAINING_PLAN_DISTANCES as readonly string[]).includes(plan.plan_type) ||
    (plan.end_date && plan.end_date < today)
  )
    return false;

  const moves = planMoves(plan.payload, plan.plan_type);
  const result = applyGarminDays(
    {
      weeks: planPayloadToWeeks(plan.payload, 4, plan.plan_type),
      start: plan.start_date ?? plan.created_at,
      moves,
      today,
      phase: releasedPhase(plan.payload, plan.plan_type),
    },
    changes,
    plan.plan_type,
  );
  if (result.moves !== moves) {
    const { data: updated, error: updateError } = await supabaseAdmin
      .from("training_plans")
      .update({
        payload: { ...(plan.payload as Record<string, Json>), movedWorkouts: result.moves },
        updated_at: new Date().toISOString(),
      })
      .eq("id", plan.id)
      .eq("updated_at", plan.updated_at)
      .select("id");
    if (updateError) throw new Error("Planilha: banco falhou ao gravar.");
    if (!updated?.length) return false; // mudou enquanto isso; fica para a próxima
  }
  for (const c of result.accepted)
    await deps.sends.move({ userId, date: c.date, key: c.key }, c.newDate);
  return result.moves !== moves;
}

// Cada atleta custa várias chamadas; o Worker tem um limite por execução.
const ATHLETES_PER_RUN = 5;

/** Chamado pelo cron do Worker, de hora em hora, em rodízio. */
export async function runScheduledGarminDays() {
  if (!process.env.GARMIN_CLIENT_ID) return;
  try {
    const ids = await createGarminSendStore(supabaseAdmin).listAthletes(todayInBrazil());
    const groups = Math.ceil(ids.length / ATHLETES_PER_RUN);
    if (groups === 0) return;
    const first = (Math.floor(Date.now() / 3_600_000) % groups) * ATHLETES_PER_RUN;
    for (const id of ids.slice(first, first + ATHLETES_PER_RUN))
      await syncGarminDays(id).catch((e) =>
        console.error("[Garmin] datas:", e instanceof Error ? e.message : "erro desconhecido"),
      );
  } catch (e) {
    console.error("[Garmin] datas:", e instanceof Error ? e.message : "erro desconhecido");
  }
}
