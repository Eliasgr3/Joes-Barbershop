-- Special hours: different opening hours for specific dates only.
--
-- A row here replaces the barber's weekly hours for that one date. It can make a day longer,
-- shorter, or open a day he normally has off. Days off and blocked hours still apply on top.
-- Every other week keeps the normal weekly hours, so there is nothing to change back.
--
-- Does not read, change or delete any booking. Needs 0006_security_hardening.sql first,
-- because only the shop's own login (the admin list made there) may edit these rows.
--
-- Safe to run more than once. Everything happens in one transaction: if any step fails,
-- nothing changes.

begin;

do $$
begin
  if to_regclass('public.admin_users') is null then
    raise exception 'STOPPED, nothing was changed: run 0006_security_hardening.sql first, then run this again.';
  end if;
end $$;

create table if not exists public.barber_special_hours (
  id           uuid primary key default gen_random_uuid(),
  barber_id    uuid not null references public.barbers(id) on delete cascade,
  special_date date not null,
  start_time   time not null,
  end_time     time not null,
  created_at   timestamptz not null default now(),
  constraint special_hours_window_valid check (end_time > start_time),
  -- One set of hours per barber per date. Saving the same date again replaces it.
  constraint special_hours_one_per_day unique (barber_id, special_date)
);

alter table public.barber_special_hours enable row level security;

-- Visitors never read this table directly: the website reads it on the server.
revoke all on public.barber_special_hours from anon, authenticated;
grant select, insert, update, delete on public.barber_special_hours to authenticated;
grant all on public.barber_special_hours to service_role;

drop policy if exists "admin full access special hours" on public.barber_special_hours;
create policy "admin full access special hours" on public.barber_special_hours
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

commit;
