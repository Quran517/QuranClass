-- Update 34: staff "Leave" counts like "Excused" — it is not deducted from pay.
drop function if exists public.fin_classes_taught(date);
create function public.fin_classes_taught(p_month date)
returns table (profile_id uuid, days int, excused int) language sql stable security definer set search_path = public as $$
  select sa.profile_id, count(*) filter (where sa.status in ('present','late'))::int, count(*) filter (where sa.status in ('excused','leave'))::int
  from public.staff_attendance sa
  where public.fin_ok() and sa.att_date >= date_trunc('month', p_month)::date and sa.att_date < (date_trunc('month', p_month) + interval '1 month')::date
  group by sa.profile_id
$$;
grant execute on function public.fin_classes_taught(date) to authenticated;
notify pgrst, 'reload schema';
select 'Update 34 installed' as result;
