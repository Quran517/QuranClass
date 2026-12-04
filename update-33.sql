-- =====================================================================
-- Update 33: HOLIDAYS
--   Mark a date (or a period) as a holiday: no class, nobody is counted
--   absent, absence reminders are not made and staff pay is not reduced.
-- Run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- =====================================================================
alter table public.settings add column if not exists holidays jsonb not null default '[]'::jsonb;
notify pgrst, 'reload schema';
select 'Update 33 installed — holidays are ready' as result;
