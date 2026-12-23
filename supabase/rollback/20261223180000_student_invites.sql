-- Desfaz 20261223180000_student_invites. NÃO é uma migration: só numa emergência,
-- com aprovação. Rodar antes de 20261222_garmin.sql, se for desfazer os dois.
-- Quem já aceitou o convite continua com acesso; só os links pendentes param.
-- Depois: npx supabase migration repair --linked --status reverted 20261223180000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.garmin_recent_runs(uuid, date);
DROP FUNCTION public.accept_student_invite(text, uuid);
DROP FUNCTION public.get_student_invite(text);
DROP FUNCTION public.create_student_invite(uuid, text, uuid);
DROP FUNCTION public.student_invite_account_problem(uuid);
DROP TABLE public.student_invites;
COMMIT;
