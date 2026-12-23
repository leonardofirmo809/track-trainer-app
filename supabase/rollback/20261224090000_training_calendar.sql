-- Desfaz 20261224090000_training_calendar.sql. APAGA os treinos do calendário.
DROP FUNCTION IF EXISTS public.calendar_move_workout(uuid, uuid, timestamptz, date, uuid[], boolean);
DROP TABLE IF EXISTS public.calendar_library;
DROP TABLE IF EXISTS public.calendar_workouts;
