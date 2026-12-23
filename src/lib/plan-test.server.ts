import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Avaliação que define os ritmos da planilha. O treinador sempre grava como
 * "3km"; o corredor sem treinador pode ter feito 5 km, 10 km ou Cooper. Com
 * treinador, a avaliação dele prevalece e as outras só entram na falta dela.
 */
export async function getPlanTest(student: { id: string; coach_id: string | null }) {
  const { data, error } = await supabaseAdmin
    .from("tests")
    .select("id, test_date, duration_seconds, pace_seconds_per_km, metadata, test_type")
    .eq("student_id", student.id)
    .not("metadata->zones", "is", null)
    .order("test_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw new Response("Erro ao carregar a avaliação.", { status: 500 });
  const fromCoach = student.coach_id ? data.find((t) => t.test_type === "3km") : undefined;
  return fromCoach ?? data[0] ?? null;
}
