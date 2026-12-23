// Envia um treino: cria na conta do atleta e coloca na data do calendário.
import {
  createGarminWorkout,
  deleteGarminWorkout,
  scheduleGarminWorkout,
} from "./garmin-api.server.ts";
import { withGarminSync, type GarminSessionDeps } from "./garmin-session.server.ts";
import type { GarminWorkout } from "./garmin-workout.ts";

// Duas passagens pela porta de sincronização, de propósito: se o token for
// recusado ao agendar, só o agendamento se repete e o treino não é duplicado.
export async function sendGarminWorkout(
  deps: GarminSessionDeps,
  userId: string,
  workout: GarminWorkout,
  date: string,
): Promise<void> {
  const workoutId = await withGarminSync(deps, userId, "workouts", (access) =>
    createGarminWorkout(deps.fetch, access, workout),
  );
  try {
    await withGarminSync(deps, userId, "workouts", (access) =>
      scheduleGarminWorkout(deps.fetch, access, workoutId, date),
    );
  } catch (e) {
    // Sem data o treino ficaria solto na conta; o erro original é o que importa.
    await withGarminSync(deps, userId, "workouts", (access) =>
      deleteGarminWorkout(deps.fetch, access, workoutId),
    ).catch(() => console.error("[Garmin] envio: treino sem data não foi removido."));
    throw e;
  }
}
