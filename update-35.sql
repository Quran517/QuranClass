-- =====================================================================
-- Update 35: ASSETS REGISTER (Finance → Assets)
--   Things the class owns: prayer mats, whiteboards, books, furniture…
--   Contributions in kind go here (not into income & expenses).
--   Bought items can be linked to their payment voucher.
-- Needs update-28.sql (Finance). Run once in Supabase → SQL Editor → Run.
-- Safe to run again.
-- =====================================================================

create sequence if not exists public.fin_asset_no;

create table if not exists public.fin_assets (
  id           uuid primary key default gen_random_uuid(),
  asset_no     text not null unique default ('AS-' || lpad(nextval('public.fin_asset_no')::text, 4, '0')),
  name         text not null,
  category     text,
  quantity     int not null default 1 check (quantity >= 0),
  unit_value   numeric(12,2) not null default 0 check (unit_value >= 0),
  acquired_on  date not null default current_date,
  source       text not null default 'contribution' check (source in ('contribution', 'bought', 'other')),
  from_whom    text,
  entry_id     uuid references public.fin_entries(id) on delete set null,
  location     text,
  condition    text not null default 'good' check (condition in ('new', 'good', 'fair', 'poor')),
  status       text not null default 'in_use' check (status in ('in_use', 'disposed', 'lost', 'given_away')),
  status_on    date,
  status_note  text,
  notes        text,
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid()
);

alter table public.fin_assets enable row level security;
drop policy if exists "fin_assets: read" on public.fin_assets;
create policy "fin_assets: read" on public.fin_assets for select to authenticated using (public.fin_ok());
drop policy if exists "fin_assets: add" on public.fin_assets;
create policy "fin_assets: add" on public.fin_assets for insert to authenticated with check (public.fin_ok());
drop policy if exists "fin_assets: change" on public.fin_assets;
create policy "fin_assets: change" on public.fin_assets for update to authenticated using (public.fin_ok());
drop policy if exists "fin_assets: delete" on public.fin_assets;
create policy "fin_assets: delete" on public.fin_assets for delete to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));
grant select, insert, update, delete on public.fin_assets to authenticated;
grant usage on sequence public.fin_asset_no to authenticated;

-- keep asset changes in the finance audit trail too (if update-31 is installed)
do $$ begin
  if exists (select 1 from pg_proc where proname = 'fin_audit_log') then
    drop trigger if exists fin_assets_audit on public.fin_assets;
    create trigger fin_assets_audit after insert or update or delete on public.fin_assets
      for each row execute function public.fin_audit_log();
  end if;
end $$;

notify pgrst, 'reload schema';
select 'Update 35 installed — assets register is ready' as result;
