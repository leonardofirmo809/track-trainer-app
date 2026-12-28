import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { assertCanManageStudentTraining } from "@/lib/company-permissions.server";
import { garminDeps } from "@/lib/garmin-deps.server";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { createGarminSendStore } from "@/lib/garmin-store.server";
import { garminWorkoutKey } from "@/lib/garmin-workout";
import { moveSentGarminWorkout, type GarminMoveResult } from "@/lib/garmin-workout-send.server";
import {
  RUN_LOOKBACK_DAYS,
  addDays,
  moveWorkout,
  planMoves,
  todayInBrazil,
} from "@/lib/plan-moves";
import { syncGarminDays } from "@/lib/plan-moves.server";
import { releasedPhase } from "@/lib/plan-phase-release";
import { planPayloadToWeeks } from "@/lib/plan-to-weeks";
import { TRAINING_PLAN_DISTANCES } from "@/lib/training-plan-access";

// As tabelas garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as SupabaseClient<any, any, any>;

/** O próprio atleta, ao abrir o app: traz as datas que ele mudou no Garmin. */
export const syncMyGarminDays = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    try {
      return { changed: await syncGarminDays(context.userId) };
    } catch (e) {
      // Sem conexão ou permissão, a planilha segue como está.
      console.error("[Garmin] datas:", e instanceof Error ? e.message : "erro desconhecido");
      return { changed: false };
    }
  });

/** O atleta adianta um treino, com ou sem treinador. `to` igual a `from` desfaz. */
export const advanceWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        studentId: z.string().uuid(),
        planType: z.enum(TRAINING_PLAN_DISTANCES),
        from: z.string().date(),
        to: z.string().date(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<{ garmin: GarminMoveResult }> => {
    const { userId } = context;
    const student = await assertCanManageStudentTraining(data.studentId, userId, true);
    if (student.user_id !== userId)
      throw new Response("Só o próprio atleta adianta os treinos dele.", { status: 403 });

    const { data: plans, error } = await supabaseAdmin
      .from("training_plans")
      .select("id, payload, start_date, end_date, created_at, updated_at")
      .eq("student_id", student.id)
      .eq("plan_type", data.planType)
      .eq("status", "ativa")
      .order("updated_at", { ascending: false })
      .limit(1);
    if (error) throw new Response("Erro ao carregar a planilha.", { status: 500 });
    const plan = plans?.[0];
    if (!plan) throw new Response("Planilha não encontrada.", { status: 404 });

    const today = todayInBrazil();
    // Dia que já passou: só para ligar uma corrida recebida ao treino feito.
    const past = data.to < today && data.to >= addDays(today, -RUN_LOOKBACK_DAYS);
    if (past) {
      const { data: runs, error: runsError } = await db
        .from("garmin_activities")
        .select("summary_id")
        .eq("user_id", userId)
        .eq("counted", true)
        .eq("local_date", data.to)
        .limit(1);
      if (runsError) throw new Response("Erro ao carregar as corridas.", { status: 500 });
      if (!runs?.length)
        throw new Response("Não há corrida registrada nesse dia.", { status: 409 });
    }
    const moved =
      plan.end_date && plan.end_date < today
        ? null
        : moveWorkout(
            {
              weeks: planPayloadToWeeks(plan.payload, 4, data.planType),
              start: plan.start_date ?? plan.created_at,
              moves: planMoves(plan.payload, data.planType),
              today,
              phase: releasedPhase(plan.payload, data.planType),
              ...(past ? { since: data.to } : {}),
            },
            data.from,
            data.to,
          );
    if (!moved)
      throw new Response("Não dá para mudar este treino para esse dia. Atualize a página.", {
        status: 409,
      });

    const { data: updated, error: updateError } = await supabaseAdmin
      .from("training_plans")
      .update({
        payload: { ...(plan.payload as Record<string, Json>), movedWorkouts: moved.moves },
        updated_at: new Date().toISOString(),
      })
      .eq("id", plan.id)
      .eq("updated_at", plan.updated_at)
      .select("id");
    if (updateError) throw new Response("Não foi possível mudar o treino.", { status: 500 });
    if (!updated?.length)
      throw new Response("A planilha mudou enquanto isso. Atualize a página.", { status: 409 });

    if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS)) return { garmin: "none" };
    try {
      const garmin = await moveSentGarminWorkout(
        { ...(await garminDeps()), sends: createGarminSendStore(supabaseAdmin) },
        { userId, date: moved.date, key: garminWorkoutKey(data.planType, moved.code) },
        data.to,
      );
      // Treino já feito: não há o que enviar de novo.
      return { garmin: past && garmin === "resend" ? "none" : garmin };
    } catch (e) {
      // No app a mudança já vale; o aviso diz para conferir a Garmin.
      console.error("[Garmin] mudança de dia:", e instanceof Error ? e.message : "erro");
      return { garmin: "kept" };
    }
  });
