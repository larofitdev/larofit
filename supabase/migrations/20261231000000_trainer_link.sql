-- Trainers and their clients: who trains whom, invites, and what a trainer may read.
--
-- The three tables have no policies on purpose: nobody can read or change them directly.
-- Everything goes through the functions below, which work out who is asking from the
-- sign-in itself, never from something the page sends.
-- What a trainer may read of a client (workouts and, only if the client shares them,
-- measurements) is decided by the two policies at the end. Read only. Of programs they get
-- the names alone, from client_programs().

-- ── Tables ──
create table if not exists public.trainers (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  business_name text not null check (char_length(btrim(business_name)) between 1 and 80),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

create table if not exists public.trainer_invites (
  code       text primary key,
  trainer_id uuid not null references public.trainers (user_id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  used_at    timestamptz,
  used_by    uuid references auth.users (id) on delete set null
);
create index if not exists trainer_invites_trainer on public.trainer_invites (trainer_id, created_at desc);
create index if not exists trainer_invites_used_by on public.trainer_invites (used_by);

create table if not exists public.trainer_clients (
  id                 uuid primary key default gen_random_uuid(),
  trainer_id         uuid not null references public.trainers (user_id) on delete cascade,
  client_id          uuid not null references auth.users (id) on delete cascade,
  share_measurements boolean not null default false,
  joined_at          timestamptz not null default now(),
  ended_at           timestamptz,
  ended_by           text check (ended_by in ('client', 'trainer')),
  check (trainer_id <> client_id)
);
-- One trainer at a time, held by the database even if two invites are accepted at once
create unique index if not exists trainer_clients_one_trainer on public.trainer_clients (client_id) where ended_at is null;
create index if not exists trainer_clients_trainer on public.trainer_clients (trainer_id) where ended_at is null;

alter table public.trainers        enable row level security;
alter table public.trainer_invites enable row level security;
alter table public.trainer_clients enable row level security;
revoke all on public.trainers, public.trainer_invites, public.trainer_clients from anon, authenticated;
grant all on public.trainers, public.trainer_invites, public.trainer_clients to service_role;

-- ── Who the signed-in trainer trains (used by the policies; not reachable from the app) ──
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create or replace function private.my_client_ids(measurements_only boolean default false)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select c.client_id
  from public.trainer_clients c
  join public.trainers t on t.user_id = c.trainer_id and t.active
  where c.trainer_id = (select auth.uid()) and c.ended_at is null
    and (c.share_measurements or not measurements_only);
$$;
revoke all on function private.my_client_ids(boolean) from public;
grant execute on function private.my_client_ids(boolean) to authenticated;

-- ── For trainers ──
-- The signed-in person's trainer account, or null
create or replace function public.my_trainer_account()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('business_name', t.business_name, 'active', t.active)
  from public.trainers t where t.user_id = (select auth.uid());
$$;

create or replace function public.create_trainer_invite()
returns json language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); new_code text; ends timestamptz;
begin
  perform 1 from public.trainers t where t.user_id = me and t.active for update;
  if not found then return json_build_object('ok', false, 'reason', 'not_a_trainer'); end if;
  if (select count(*) from public.trainer_invites i where i.trainer_id = me and i.used_at is null and i.expires_at > now()) >= 100 then
    return json_build_object('ok', false, 'reason', 'too_many');
  end if;
  insert into public.trainer_invites (code, trainer_id)
  values (replace(gen_random_uuid()::text, '-', ''), me)
  returning code, expires_at into new_code, ends;
  return json_build_object('ok', true, 'code', new_code, 'expires_at', ends);
end;
$$;

-- Name, units and activity only: no email or other profile details
create or replace function public.my_clients()
returns table (client_id uuid, name text, units text, joined_at timestamptz, share_measurements boolean, workouts bigint, last_workout date)
language sql stable security definer set search_path = '' as $$
  select c.client_id, coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.name), ''), 'Client'),
         case when u.raw_user_meta_data->'lf_settings'->>'units' = 'metric' then 'kg' else 'lbs' end,
         c.joined_at, c.share_measurements, count(w.id), max(w.workout_date)
  from public.trainer_clients c
  join auth.users u on u.id = c.client_id
  left join public.profiles p on p.id = c.client_id
  left join public.workout_history w on w.user_id = c.client_id
  where c.client_id in (select private.my_client_ids()) and c.ended_at is null
  group by c.client_id, p.full_name, p.name, u.raw_user_meta_data, c.joined_at, c.share_measurements
  order by max(w.workout_date) desc nulls last, c.joined_at desc;
$$;

-- The names of the programs a client is following now: those with a day scheduled from
-- yesterday on (the client's date may be a day behind the server's). The app has no other
-- idea of a "current" program.
create or replace function public.client_programs(p_client uuid)
returns table (name text) language sql stable security definer set search_path = '' as $$
  select p.name from public.programs p
  where p.user_id = p_client and p_client in (select private.my_client_ids())
    and (jsonb_typeof(p.program_data->'days') = 'array'   -- an old weekly plan: always on
      or exists (
      select 1 from jsonb_object_keys(case when jsonb_typeof(p.program_data->'days') = 'object' then p.program_data->'days' else '{}'::jsonb end) d
      where d ~ '^\d{4}-\d{2}-\d{2}$' and d >= to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD')))
  order by p.name;
$$;

create or replace function public.end_client(p_client uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.trainer_clients set ended_at = now(), ended_by = 'trainer'
  where trainer_id = auth.uid() and client_id = p_client and ended_at is null;
  return found;
end;
$$;

-- ── For clients ──
-- What the join page shows. Works before signing in: the code itself is the permission.
create or replace function public.invite_info(p_code text)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce((
    select json_build_object('business_name', t.business_name, 'state',
      case when i.used_by is not null and i.used_by = (select auth.uid()) then 'used_by_you'
           when i.used_at is not null then 'used'
           when i.expires_at <= now() or not t.active then 'expired'
           else 'ok' end)
    from public.trainer_invites i join public.trainers t on t.user_id = i.trainer_id
    where i.code = p_code), json_build_object('state', 'missing'));
$$;

create or replace function public.accept_trainer_invite(p_code text, p_share_measurements boolean default false)
returns json language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); inv public.trainer_invites; biz text;
begin
  if me is null then return json_build_object('ok', false, 'reason', 'signed_out'); end if;
  select * into inv from public.trainer_invites i where i.code = p_code for update;
  if not found then return json_build_object('ok', false, 'reason', 'missing'); end if;
  if inv.used_at is not null then return json_build_object('ok', false, 'reason', 'used'); end if;
  select t.business_name into biz from public.trainers t where t.user_id = inv.trainer_id and t.active;
  if biz is null or inv.expires_at <= now() then return json_build_object('ok', false, 'reason', 'expired'); end if;
  if inv.trainer_id = me then return json_build_object('ok', false, 'reason', 'own_invite'); end if;
  begin
    insert into public.trainer_clients (trainer_id, client_id, share_measurements)
    values (inv.trainer_id, me, coalesce(p_share_measurements, false));
  exception when unique_violation then
    return json_build_object('ok', false, 'reason', 'has_trainer');
  end;
  update public.trainer_invites set used_at = now(), used_by = me where code = inv.code;
  return json_build_object('ok', true, 'business_name', biz);
end;
$$;

-- The signed-in person's trainer, or null
create or replace function public.my_trainer()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('business_name', t.business_name, 'joined_at', c.joined_at, 'share_measurements', c.share_measurements)
  from public.trainer_clients c join public.trainers t on t.user_id = c.trainer_id
  where c.client_id = (select auth.uid()) and c.ended_at is null;
$$;

create or replace function public.set_measurement_sharing(p_share boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.trainer_clients set share_measurements = coalesce(p_share, false)
  where client_id = auth.uid() and ended_at is null;
  return found;
end;
$$;

create or replace function public.leave_trainer()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.trainer_clients set ended_at = now(), ended_by = 'client'
  where client_id = auth.uid() and ended_at is null;
  return found;
end;
$$;

-- Signed-in people only, except the one the join page needs before sign-in
revoke all on function public.my_trainer_account(), public.create_trainer_invite(), public.my_clients(), public.client_programs(uuid), public.end_client(uuid),
  public.invite_info(text), public.accept_trainer_invite(text, boolean), public.my_trainer(), public.set_measurement_sharing(boolean),
  public.leave_trainer() from public, anon;
grant execute on function public.my_trainer_account(), public.create_trainer_invite(), public.my_clients(), public.client_programs(uuid), public.end_client(uuid),
  public.invite_info(text), public.accept_trainer_invite(text, boolean), public.my_trainer(), public.set_measurement_sharing(boolean),
  public.leave_trainer() to authenticated;
grant execute on function public.invite_info(text) to anon;

-- ── What a trainer may read ──
create policy "Trainers can view their clients' workouts" on public.workout_history
  for select to authenticated using (user_id in (select private.my_client_ids()));
create policy "Trainers can view measurements their clients share" on public.measurements
  for select to authenticated using (user_id in (select private.my_client_ids(true)));
