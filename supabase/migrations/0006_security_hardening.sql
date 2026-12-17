-- Security hardening. Does not read, change or delete any booking.
--
-- 1. Only the shop's own login counts as the admin. Before this, ANY signed-in Supabase
--    account had full access, so one stranger signing up could have read every booking.
-- 2. A small counter the website uses to stop automated abuse (guessing passwords, trawling
--    phone numbers, filling the calendar).
--
-- Safe to run more than once. Everything happens in one transaction: if any step fails,
-- nothing changes.

begin;

-- ---- 1. The admin list ----

create table if not exists public.admin_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;
revoke all on public.admin_users from anon, authenticated;
grant select on public.admin_users to authenticated;

-- The policies below look this table up as the signed-in user, who may only see their own row.
drop policy if exists "read own admin row" on public.admin_users;
create policy "read own admin row" on public.admin_users
  for select to authenticated using (user_id = (select auth.uid()));

-- Gives admin access to the login accounts that exist right now, but only if their number
-- matches what the shop checked in Authentication > Users. If an unexpected account has
-- appeared, this stops and changes nothing, so a stranger is never made an admin by mistake.
-- Set expected_accounts to the number of accounts you checked and recognise.
do $$
declare
  expected_accounts constant int := 3;
  account_count int;
begin
  if not exists (select 1 from public.admin_users) then
    select count(*) into account_count from auth.users;
    if account_count <> expected_accounts then
      raise exception
        'STOPPED, nothing was changed: expected % login accounts but found %. Check Authentication > Users.',
        expected_accounts, account_count;
    end if;
    insert into public.admin_users (user_id) select id from auth.users;
  end if;
end $$;

drop policy if exists "admin full access barbers" on public.barbers;
create policy "admin full access barbers" on public.barbers
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

drop policy if exists "admin full access working hours" on public.barber_working_hours;
create policy "admin full access working hours" on public.barber_working_hours
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

drop policy if exists "admin full access days off" on public.barber_days_off;
create policy "admin full access days off" on public.barber_days_off
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

drop policy if exists "admin full access services" on public.services;
create policy "admin full access services" on public.services
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

drop policy if exists "admin full access appointments" on public.appointments;
create policy "admin full access appointments" on public.appointments
  for all to authenticated
  using (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admin_users a where a.user_id = (select auth.uid())));

-- ---- 2. The abuse counter ----

-- Holds scrambled visitor ids and a count. No IP addresses, names or phone numbers.
create table if not exists public.rate_limits (
  bucket       text primary key,
  window_start timestamptz not null default now(),
  hits         int not null default 1
);

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from anon, authenticated;

-- Counts one attempt and returns true while the caller is still within the limit.
create or replace function public.hit_rate_limit(p_bucket text, p_max int, p_window_seconds int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_hits int;
begin
  insert into public.rate_limits as r (bucket, window_start, hits)
  values (p_bucket, now(), 1)
  on conflict (bucket) do update set
    hits = case
      when r.window_start < now() - make_interval(secs => p_window_seconds) then 1
      else r.hits + 1
    end,
    window_start = case
      when r.window_start < now() - make_interval(secs => p_window_seconds) then now()
      else r.window_start
    end
  returning r.hits into current_hits;

  -- Occasional tidy-up so the table stays tiny.
  if random() < 0.02 then
    delete from public.rate_limits where window_start < now() - interval '1 day';
  end if;

  return current_hits <= p_max;
end;
$$;

revoke all on function public.hit_rate_limit(text, int, int) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, int, int) to service_role;

commit;
