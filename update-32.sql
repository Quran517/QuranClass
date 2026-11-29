-- =====================================================================
-- Update 32: AUTO REMINDERS (Messages → Auto reminders)
--   * msg_log remembers which reminder was sent (or skipped), so every
--     receipt / absence / fee reminder is sent only once
--   * settings.reminder_cfg keeps the reminder settings and message texts
-- Run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- =====================================================================

create table if not exists public.msg_log (
  id          bigint generated always as identity primary key,
  kind        text not null,               -- receipt / absent / stopped / fee
  ref         text not null,               -- what it was about (receipt no., student + date …)
  status      text not null default 'sent' check (status in ('sent', 'skipped')),
  student_id  uuid,
  phone       text,
  sent_at     timestamptz not null default now(),
  sent_by     uuid default auth.uid(),
  unique (kind, ref)
);
create index if not exists msg_log_sent_at on public.msg_log (sent_at desc);

alter table public.msg_log enable row level security;

-- staff (admin and teachers / accountant) can see and add; only the admin can remove
drop policy if exists "msg_log: staff read" on public.msg_log;
create policy "msg_log: staff read" on public.msg_log for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin', 'teacher')));
drop policy if exists "msg_log: staff add" on public.msg_log;
create policy "msg_log: staff add" on public.msg_log for insert to authenticated
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin', 'teacher')));
drop policy if exists "msg_log: staff update" on public.msg_log;
create policy "msg_log: staff update" on public.msg_log for update to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin', 'teacher')));
drop policy if exists "msg_log: admin delete" on public.msg_log;
create policy "msg_log: admin delete" on public.msg_log for delete to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));
grant select, insert, update, delete on public.msg_log to authenticated;

alter table public.settings add column if not exists reminder_cfg jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
select 'Update 32 installed — auto reminders are ready' as result;
