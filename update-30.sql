-- =====================================================================
-- Update 30: User types you can add, rename, edit and delete
--   (Users → User types). Built-in types: Teacher, Principal,
--   Admin assistant, Treasurer / accountant. Add your own, e.g.
--   "Coordinator", "Office staff", "Volunteer".
-- Run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- =====================================================================

alter table public.settings add column if not exists user_types jsonb not null default '[]'::jsonb;

-- staff_title may now hold your own user types (not only the 3 built-in ones)
alter table public.profiles drop constraint if exists profiles_staff_title_check;
alter table public.profiles add constraint profiles_staff_title_check
  check (staff_title is null or length(staff_title) between 1 and 40) not valid;

notify pgrst, 'reload schema';
select 'Update 30 installed' as result;
