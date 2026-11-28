-- =====================================================================
-- Update 31: FINANCE AUDIT TRAIL
--   Every change to money records is written to fin_audit automatically:
--   receipts & vouchers, cancellations, fees, discounts, fee plans,
--   payslips, pay settings, budget, month closing, categories, methods,
--   attachments. Who did it, when, and the values before and after.
--   The trail can only be added to — nobody (not even the admin) can
--   change or delete it from the website.
-- Needs update-28.sql (Finance). Run once in Supabase → SQL Editor → Run.
-- Safe to run again.
-- =====================================================================

create table if not exists public.fin_audit (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_id    uuid,
  actor_name  text,
  action      text not null,          -- added / changed / deleted / cancelled / paid
  table_name  text not null,
  record_id   text,
  ref         text,                   -- RC-0001, PV-0003, PS-0002, "November 2026" …
  amount      numeric(12,2),
  summary     text,
  old_data    jsonb,
  new_data    jsonb
);
create index if not exists fin_audit_at on public.fin_audit (at desc);

alter table public.fin_audit enable row level security;
drop policy if exists "fin_audit: read" on public.fin_audit;
create policy "fin_audit: read" on public.fin_audit for select to authenticated using (public.fin_ok());
revoke insert, update, delete, truncate on public.fin_audit from anon, authenticated;
grant select on public.fin_audit to authenticated;

create or replace function public.fin_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else null end;
  n jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else null end;
  r jsonb;
  who text; act text; ref text; amt numeric; summ text;
begin
  -- never keep file contents in the trail
  if tg_table_name = 'fin_files' then o := o - 'data'; n := n - 'data'; end if;
  r := coalesce(n, o);
  if tg_op = 'UPDATE' and o = n then return new; end if;

  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();
  act := case tg_op when 'INSERT' then 'added' when 'DELETE' then 'deleted' else 'changed' end;
  if tg_op = 'UPDATE' and (n->>'status') = 'cancelled' and coalesce(o->>'status', '') <> 'cancelled' then act := 'cancelled'; end if;
  if tg_op = 'UPDATE' and tg_table_name = 'payslips' and (n->>'status') = 'paid' and coalesce(o->>'status', '') <> 'paid' then act := 'paid'; end if;

  ref := coalesce(r->>'entry_no', r->>'slip_no', r->>'period_label', r->>'year_label', r->>'name', r->>'month');
  amt := coalesce(nullif(r->>'amount', '')::numeric, nullif(r->>'net', '')::numeric);
  summ := case tg_table_name
    when 'fin_entries'    then initcap(coalesce(r->>'kind', '')) || coalesce(' · ' || nullif(r->>'party', ''), '') || coalesce(' · ' || nullif(r->>'details', ''), '') || coalesce(' · ' || nullif(r->>'method', ''), '') || case when act = 'cancelled' then ' — reason: ' || coalesce(r->>'cancel_reason', '') else '' end
    when 'fee_charges'    then 'Fee ' || coalesce(r->>'period_label', '') || ' · student ' || coalesce((select full_name || ' (' || student_code || ')' from public.students where id = (r->>'student_id')::uuid), '') || case when coalesce((r->>'discount')::numeric, 0) > 0 then ' · discount ' || (r->>'discount') else '' end
    when 'fee_student'    then 'Discount / free place · ' || coalesce((select full_name || ' (' || student_code || ')' from public.students where id = (r->>'student_id')::uuid), '') || case when (r->>'exempt')::boolean then ' · FREE PLACE' else ' · ' || coalesce(r->>'discount_pct', '0') || '%' end
    when 'payslips'       then 'Payslip · ' || coalesce((select full_name from public.profiles where id = (r->>'profile_id')::uuid), '') || ' · ' || coalesce(to_char((r->>'month')::date, 'Mon YYYY'), '') || ' · ' || coalesce(r->>'status', '')
    when 'staff_pay'      then 'Pay settings · ' || coalesce((select full_name from public.profiles where id = (r->>'profile_id')::uuid), '') || ' · ' || coalesce(r->>'pay_type', '')
    when 'fee_plans'      then 'Fee plan · ' || coalesce(r->>'name', '') || ' · ' || coalesce(r->>'frequency', '')
    when 'fin_budget'     then 'Budget ' || coalesce(r->>'year_label', '') || ' · ' || coalesce((select name from public.fin_categories where id = (r->>'category_id')::uuid), '')
    when 'fin_closed'     then case when tg_op = 'DELETE' then 'Month re-opened · ' else 'Month closed · ' end || coalesce(to_char((r->>'month')::date, 'Mon YYYY'), '')
    when 'fin_categories' then 'Category · ' || coalesce(r->>'kind', '') || ' · ' || coalesce(r->>'name', '')
    when 'fin_methods'    then 'Payment method · ' || coalesce(r->>'name', '')
    when 'fin_files'      then 'Attachment · ' || coalesce(r->>'name', '')
    else tg_table_name end;

  begin
    insert into public.fin_audit (actor_id, actor_name, action, table_name, record_id, ref, amount, summary, old_data, new_data)
    values (auth.uid(), coalesce(who, 'System'), act, tg_table_name, coalesce(r->>'id', r->>'student_id', r->>'profile_id', r->>'month'), ref, amt, summ, o, n);
  exception when others then null;  -- never stop a payment because of the trail
  end;
  return coalesce(new, old);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['fin_entries', 'fin_files', 'fee_plans', 'fee_student', 'fee_charges', 'staff_pay', 'payslips', 'fin_budget', 'fin_closed', 'fin_categories', 'fin_methods'] loop
    begin
      execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
      execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.fin_audit_log()', t || '_audit', t);
    exception when undefined_table then
      raise notice 'Table % not found — run update-28.sql first', t;
    end;
  end loop;
end $$;

notify pgrst, 'reload schema';
select 'Update 31 installed — finance audit trail is on' as result;
