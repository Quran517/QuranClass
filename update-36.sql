-- Update 36: the income category "Donations / sadaqah" is renamed "Contributions".
-- Existing entries keep their amounts and simply show the new name.
update public.fin_categories set name = 'Contributions'
 where kind = 'income' and name = 'Donations / sadaqah'
   and not exists (select 1 from public.fin_categories where kind = 'income' and name = 'Contributions');
select 'Update 36 installed — category is now "Contributions"' as result;
