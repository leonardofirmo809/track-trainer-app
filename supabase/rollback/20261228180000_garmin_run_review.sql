-- Desfaz 20261228180000_garmin_run_review. NÃO é uma migration. Volte ANTES o app. Perde o
-- histórico das decisões; as escolhas em vigor continuam em garmin_run_choices.
-- Depois: npx supabase migration repair --linked --status reverted 20261228180000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.garmin_review(uuid, uuid, date, date);
DROP FUNCTION public.garmin_run_card(uuid, text, boolean);
DROP FUNCTION public.garmin_undo_decision(uuid, uuid, bigint);
DROP FUNCTION public.garmin_decide_run(uuid, uuid, text, text, text, text, bigint, text, jsonb);
ALTER TABLE public.garmin_activity_issues DROP COLUMN decision_id;
DROP TABLE public.garmin_run_decisions;
COMMIT;
