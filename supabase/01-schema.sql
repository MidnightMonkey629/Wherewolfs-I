-- =====================================================================
-- Piste Night - database for Supabase
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run again: it only creates what is missing and replaces the
-- functions with their latest version.
-- If you ever run this file again, run 02-secrets.sql right after it.
--
-- How it works
--  * Every phone signs in anonymously (no e-mail, no password) and so
--    gets its own id: auth.uid(). That id is how the database knows
--    who is asking, and how a player gets back into their own spot
--    after closing the tab.
--  * Nobody writes to the tables directly. Every change goes through
--    one of the pn_* functions below, which first check that you are
--    in that room (and, where it matters, that you are the host).
--  * Phones only get to read rooms they are in (row level security).
--    A change to a room's rows is pushed out by Supabase Realtime; the
--    phones then fetch the room again with pn_get_room.
--  * Rooms are deleted after a day without activity.
-- =====================================================================

-- ---------- tables ----------
create table if not exists public.rooms (
  code        text primary key,
  host_uid    uuid not null,
  state       jsonb not null default '{}'::jsonb,  -- phase, gameType, settings, round, lastResults
  version     bigint not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- last sign of life from the host's phone; kept apart from rooms so the
-- heartbeat doesn't make every phone fetch the room every few seconds
create table if not exists public.room_hosts (
  code          text primary key references public.rooms(code) on delete cascade,
  host_seen_at  timestamptz not null default now()
);

create table if not exists public.players (
  room_code  text not null references public.rooms(code) on delete cascade,
  id         text not null,
  owner      uuid not null,            -- the phone (auth.uid()) playing this spot
  name       text not null,
  score      integer not null default 0,
  joined_at  timestamptz not null default now(),
  primary key (room_code, id)
);
create index if not exists players_owner_idx on public.players (owner);

create table if not exists public.responses (
  room_code     text not null references public.rooms(code) on delete cascade,
  key           text not null,
  player_id     text not null,
  value         jsonb,
  submitted_at  timestamptz not null default now(),
  primary key (room_code, key, player_id)
);

-- ---------- row level security: read your own rooms, write nothing directly ----------
alter table public.rooms      enable row level security;
alter table public.room_hosts enable row level security;
alter table public.players    enable row level security;
alter table public.responses  enable row level security;

revoke all on public.rooms, public.room_hosts, public.players, public.responses from anon, authenticated;
grant select on public.rooms, public.players, public.responses to authenticated;

create or replace function public.pn_is_member(p_code text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from rooms where code = p_code and host_uid = auth.uid())
      or exists (select 1 from players where room_code = p_code and owner = auth.uid());
$$;

drop policy if exists "members read rooms" on public.rooms;
create policy "members read rooms" on public.rooms
  for select to authenticated using (public.pn_is_member(code));
drop policy if exists "members read players" on public.players;
create policy "members read players" on public.players
  for select to authenticated using (public.pn_is_member(room_code));
drop policy if exists "members read responses" on public.responses;
create policy "members read responses" on public.responses
  for select to authenticated using (public.pn_is_member(room_code));

-- ---------- helpers ----------
create or replace function public.pn_ms(t timestamptz)
returns bigint language sql immutable
as $$ select (extract(epoch from t) * 1000)::bigint $$;

create or replace function public.pn_require_member(p_code text)
returns void language plpgsql stable security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not pn_is_member(p_code) then raise exception 'not in this room' using errcode = '42501'; end if;
end $$;

-- marks the room as changed: bumps the version (and so pushes a
-- Realtime event to every phone in it)
create or replace function public.pn_touch(p_code text)
returns bigint language sql volatile security definer set search_path = public
as $$
  update rooms set version = version + 1, updated_at = now() where code = p_code returning version;
$$;

-- ---------- the server clock (phones line up their timers with it) ----------
create or replace function public.pn_now()
returns bigint language sql stable
as $$ select public.pn_ms(clock_timestamp()) $$;

-- ---------- rooms ----------
create or replace function public.pn_create_room(p_settings jsonb default '{}'::jsonb)
returns text
language plpgsql volatile security definer set search_path = public
as $$
declare
  chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_code text;
  i int;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  -- tidy up: rooms nobody touched for a day
  delete from rooms where updated_at < now() - interval '24 hours';
  loop
    v_code := '';
    for i in 1..4 loop
      v_code := v_code || substr(chars, 1 + floor(random() * length(chars))::int, 1);
    end loop;
    exit when not exists (select 1 from rooms where code = v_code);
  end loop;
  insert into rooms (code, host_uid, state)
  values (v_code, auth.uid(), jsonb_build_object(
    'phase', 'lobby', 'gameType', null, 'round', null, 'lastResults', null,
    'settings', coalesce(p_settings, '{}'::jsonb)));
  insert into room_hosts (code) values (v_code);
  return v_code;
end $$;

-- for the join screen: does the room exist, and which names are taken?
create or replace function public.pn_lookup(p_code text)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select case when exists (select 1 from rooms where code = upper(p_code)) then
    jsonb_build_object(
      'exists', true,
      'players', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by joined_at)
                           from players where room_code = upper(p_code)), '[]'::jsonb))
  else jsonb_build_object('exists', false, 'players', '[]'::jsonb) end;
$$;

create or replace function public.pn_join(p_code text, p_name text)
returns text
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_name text := left(btrim(coalesce(p_name, '')), 24);
  v_id text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if v_name = '' then raise exception 'name missing' using errcode = '22023'; end if;
  if not exists (select 1 from rooms where code = p_code) then
    raise exception 'room not found' using errcode = 'P0002';
  end if;
  v_id := 'p_' || substr(md5(random()::text || clock_timestamp()::text), 1, 8);
  insert into players (room_code, id, owner, name) values (p_code, v_id, auth.uid(), v_name);
  perform pn_touch(p_code);
  return v_id;
end $$;

-- "Is that you?" - take over an existing spot (e.g. after the tab closed)
create or replace function public.pn_claim_player(p_code text, p_player_id text)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  update players set owner = auth.uid() where room_code = p_code and id = p_player_id;
  if not found then return false; end if;
  perform pn_touch(p_code);
  return true;
end $$;

-- the host removes someone, or a player leaves
create or replace function public.pn_remove_player(p_code text, p_player_id text)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  if not (exists (select 1 from rooms where code = p_code and host_uid = auth.uid())
          or exists (select 1 from players where room_code = p_code and id = p_player_id and owner = auth.uid())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from responses where room_code = p_code and player_id = p_player_id;
  delete from players where room_code = p_code and id = p_player_id;
  perform pn_touch(p_code);
  return true;
end $$;

-- everything a phone needs to draw the room, in one go
create or replace function public.pn_get_room(p_code text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  r rooms%rowtype;
begin
  select * into r from rooms where code = p_code;
  if not found or not pn_is_member(p_code) then return null; end if;
  return r.state || jsonb_build_object(
    'code', r.code,
    'hostUid', r.host_uid,
    'version', r.version,
    'createdAt', pn_ms(r.created_at),
    'updatedAt', pn_ms(r.updated_at),
    'serverNow', pn_ms(clock_timestamp()),
    'hostSeenAt', (select pn_ms(host_seen_at) from room_hosts where code = p_code),
    'players', coalesce((
      select jsonb_object_agg(id, jsonb_build_object(
        'id', id, 'name', name, 'score', score, 'joinedAt', pn_ms(joined_at), 'owner', owner))
      from players where room_code = p_code), '{}'::jsonb),
    'responses', coalesce((
      select jsonb_object_agg(key, byp) from (
        select key, jsonb_object_agg(player_id, jsonb_build_object('value', value, 'submittedAt', pn_ms(submitted_at))) as byp
        from responses where room_code = p_code group by key) k), '{}'::jsonb)
  );
end $$;

-- change top-level game fields: phase, gameType, settings, round,
-- lastResults ("responses": {} clears every answer, for a new game)
create or replace function public.pn_patch(p_code text, p_patch jsonb)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
declare
  allowed constant text[] := array['phase', 'gameType', 'settings', 'round', 'lastResults'];
  v_clean jsonb := '{}'::jsonb;
  k text;
begin
  perform pn_require_member(p_code);
  for k in select jsonb_object_keys(p_patch) loop
    if k = any(allowed) then v_clean := v_clean || jsonb_build_object(k, p_patch -> k); end if;
  end loop;
  if p_patch ? 'responses' and p_patch -> 'responses' = '{}'::jsonb then
    delete from responses where room_code = p_code;
  end if;
  update rooms set state = state || v_clean where code = p_code;
  if exists (select 1 from rooms where code = p_code and host_uid = auth.uid()) then
    update room_hosts set host_seen_at = now() where code = p_code;
  end if;
  return pn_touch(p_code);
end $$;

-- scores: {"playerId": score, ...}
create or replace function public.pn_set_scores(p_code text, p_scores jsonb)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pn_require_member(p_code);
  update players p set score = (p_scores ->> p.id)::int
  where p.room_code = p_code and p_scores ? p.id;
  return pn_touch(p_code);
end $$;

create or replace function public.pn_reset_scores(p_code text)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pn_require_member(p_code);
  update players set score = 0 where room_code = p_code;
  return pn_touch(p_code);
end $$;

create or replace function public.pn_submit(p_code text, p_key text, p_player_id text, p_value jsonb)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pn_require_member(p_code);
  if not exists (select 1 from players where room_code = p_code and id = p_player_id) then
    raise exception 'player not in this room' using errcode = '42501';
  end if;
  insert into responses (room_code, key, player_id, value)
  values (p_code, p_key, p_player_id, p_value)
  on conflict (room_code, key, player_id) do update set value = excluded.value, submitted_at = now();
  return pn_touch(p_code);
end $$;

create or replace function public.pn_clear_responses(p_code text, p_key text)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pn_require_member(p_code);
  delete from responses where room_code = p_code and key = p_key;
  return pn_touch(p_code);
end $$;

-- ---------- host: heartbeat and taking over ----------
-- the host's phone calls this every few seconds while it runs the game
create or replace function public.pn_heartbeat(p_code text)
returns jsonb
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_host uuid;
begin
  perform pn_require_member(p_code);
  select host_uid into v_host from rooms where code = p_code;
  if v_host = auth.uid() then
    update room_hosts set host_seen_at = now() where code = p_code;
  end if;
  return jsonb_build_object('hostUid', v_host, 'isHost', v_host = auth.uid(),
    'hostSeenAt', (select pn_ms(host_seen_at) from room_hosts where code = p_code));
end $$;

-- a player's phone calls this when the host has gone quiet; the first
-- one to ask after p_stale_seconds becomes the new host
create or replace function public.pn_claim_host(p_code text, p_stale_seconds int default 20)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  if not exists (select 1 from players where room_code = p_code and owner = auth.uid()) then
    return false;
  end if;
  update room_hosts set host_seen_at = now()
  where code = p_code and host_seen_at < now() - make_interval(secs => greatest(p_stale_seconds, 10));
  if not found then return false; end if;
  update rooms set host_uid = auth.uid() where code = p_code;
  perform pn_touch(p_code);
  return true;
end $$;

-- ---------- who may call what ----------
revoke all on function
  public.pn_is_member(text), public.pn_require_member(text), public.pn_touch(text),
  public.pn_create_room(jsonb), public.pn_lookup(text), public.pn_join(text, text),
  public.pn_claim_player(text, text), public.pn_remove_player(text, text), public.pn_get_room(text),
  public.pn_patch(text, jsonb), public.pn_set_scores(text, jsonb), public.pn_reset_scores(text),
  public.pn_submit(text, text, text, jsonb), public.pn_clear_responses(text, text),
  public.pn_heartbeat(text), public.pn_claim_host(text, int)
from public, anon;
revoke all on function public.pn_touch(text), public.pn_require_member(text) from authenticated;
grant execute on function
  public.pn_is_member(text), public.pn_now(), public.pn_ms(timestamptz),
  public.pn_create_room(jsonb), public.pn_lookup(text), public.pn_join(text, text),
  public.pn_claim_player(text, text), public.pn_remove_player(text, text), public.pn_get_room(text),
  public.pn_patch(text, jsonb), public.pn_set_scores(text, jsonb), public.pn_reset_scores(text),
  public.pn_submit(text, text, text, jsonb), public.pn_clear_responses(text, text),
  public.pn_heartbeat(text), public.pn_claim_host(text, int)
to authenticated;

-- ---------- realtime: push changes to the phones ----------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['rooms', 'players', 'responses'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
