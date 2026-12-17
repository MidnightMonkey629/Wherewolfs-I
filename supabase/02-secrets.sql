-- =====================================================================
-- Piste Night - part 2: secret cards (Werewolves) and fleets (Battleship)
-- Run AFTER 01-schema.sql: Supabase > SQL Editor > New query > paste > Run.
-- Safe to run again.
--
-- What changes
--  * pn_get_room no longer hands every phone the whole room:
--      Werewolves - only the moderator gets every card. Everybody else
--        gets their own card, the cards of players who are out, and what
--        their role is allowed to know (the pack sees the pack, sisters
--        see each other, the Fortune Teller sees the cards she looked at;
--        the Fox gets his yes/no from the moderator's phone). The rest shows as "?". At the end all cards open.
--      Battleship - you get your own fleet; the other fleet only says
--        that it is ready, until the battle is over.
--  * Firing in Battleship happens on the server (pn_bs_fire): it is the
--    only place that knows both fleets, and it decides hit / sunk / win.
--  * A phone that only has the hidden version can't wipe the real cards
--    when it saves the game state (pn_patch keeps the real ones).
--  * Phones can no longer read the rooms and answers tables directly, and
--    the live updates only say "something changed" (table room_pings);
--    the phone then asks pn_get_room, which hides what it must.
-- =====================================================================

-- what this phone may see of a room's secrets
create or replace function public.pn_redact(p_code text, p_room jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  r jsonb := p_room -> 'round';
  v_game text := p_room ->> 'gameType';
  v_mine text[];
  v_gameno text;
  v_assign jsonb;
  v_out jsonb := '{}'::jsonb;
  v_dead text[];
  v_myroles text[];
  v_seen text[];
  v_wolfish text[];
  wolves constant text[] := array['werewolf', 'infected_father', 'big_bad_wolf', 'white_werewolf'];
  k text;
  v text;
  v_key text;
  v_fleets jsonb;
begin
  if r is null or jsonb_typeof(r) <> 'object' then return p_room; end if;
  select coalesce(array_agg(id), '{}') into v_mine from players where room_code = p_code and owner = auth.uid();
  v_gameno := r ->> 'gameNo';

  -- ---------- Werewolves ----------
  if v_game = 'werewolf' and jsonb_typeof(r -> 'assignments') = 'object'
     and coalesce(r ->> 'phase', '') <> 'over'
     and not (coalesce(r ->> 'moderatorId', '') = any(v_mine)) then
    v_assign := r -> 'assignments';
    v_dead := array(select jsonb_object_keys(coalesce(p_room -> 'responses' -> ('ww_' || v_gameno || '_dead'), '{}'::jsonb)));
    v_myroles := array(select v_assign ->> m from unnest(v_mine) m where v_assign ? m);
    -- the players the Fortune Teller pointed at (her own night actions)
    v_seen := array(
      select coalesce(e.value -> 'value' ->> 0, e.value ->> 'value')
      from jsonb_each(coalesce(p_room -> 'responses', '{}'::jsonb)) a, jsonb_each(a.value) e
      where a.key like 'ww\_' || v_gameno || '\_act\_%\_fortune\_teller' and e.key = any(v_mine));
    -- who hunts with the pack right now (as effectiveTeam in the game)
    v_wolfish := array(
      select key from jsonb_each_text(v_assign)
      where value = any(wolves)
         or key = coalesce(r ->> 'infected', '')
         or (value = 'wolf_hound' and r ->> 'hound' = 'wolf')
         or (value = 'wild_child' and coalesce(r ->> 'wildModel', '') = any(v_dead)));
    for k, v in select key, value #>> '{}' from jsonb_each(v_assign) loop
      if k = any(v_mine)
         or k = any(v_dead)
         or (v_mine && v_wolfish and k = any(v_wolfish))
         or ('sister' = any(v_myroles) and v = 'sister')
         or ('fortune_teller' = any(v_myroles) and k = any(v_seen)) then
        v_out := v_out || jsonb_build_object(k, v);
      else
        v_out := v_out || jsonb_build_object(k, '?');
      end if;
    end loop;
    p_room := jsonb_set(p_room, '{round,assignments}', v_out);
  end if;

  -- ---------- Battleship ----------
  if v_game = 'battleship' and coalesce(r ->> 'phase', '') <> 'over' then
    v_key := 'bs_' || v_gameno || '_fleet';
    v_fleets := p_room -> 'responses' -> v_key;
    if v_fleets is not null then
      v_out := '{}'::jsonb;
      for k in select jsonb_object_keys(v_fleets) loop
        if k = any(v_mine) then
          v_out := v_out || jsonb_build_object(k, v_fleets -> k);
        else
          v_out := v_out || jsonb_build_object(k, jsonb_build_object('value', jsonb_build_object('hidden', true),
                                                                     'submittedAt', v_fleets -> k -> 'submittedAt'));
        end if;
      end loop;
      p_room := jsonb_set(p_room, array['responses', v_key], v_out);
    end if;
  end if;
  return p_room;
end $$;

-- the room as this phone may see it
create or replace function public.pn_get_room(p_code text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  r rooms%rowtype;
begin
  select * into r from rooms where code = p_code;
  if not found or not pn_is_member(p_code) then return null; end if;
  return pn_redact(p_code, r.state || jsonb_build_object(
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
  ));
end $$;

-- saving the game state: a hidden card ("?") never overwrites a real one
create or replace function public.pn_patch(p_code text, p_patch jsonb)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
declare
  allowed constant text[] := array['phase', 'gameType', 'settings', 'round', 'lastResults'];
  v_clean jsonb := '{}'::jsonb;
  v_old jsonb;
  v_new jsonb;
  k text;
begin
  perform pn_require_member(p_code);
  for k in select jsonb_object_keys(p_patch) loop
    if k = any(allowed) then v_clean := v_clean || jsonb_build_object(k, p_patch -> k); end if;
  end loop;
  if jsonb_typeof(v_clean -> 'round' -> 'assignments') = 'object' then
    select state -> 'round' -> 'assignments' into v_old from rooms where code = p_code;
    if jsonb_typeof(v_old) = 'object' then
      select coalesce(jsonb_object_agg(key, case when value = '"?"'::jsonb and v_old ? key then v_old -> key else value end), '{}'::jsonb)
        into v_new from jsonb_each(v_clean -> 'round' -> 'assignments');
      v_clean := jsonb_set(v_clean, '{round,assignments}', v_new);
    end if;
  end if;
  if p_patch ? 'responses' and p_patch -> 'responses' = '{}'::jsonb then
    delete from responses where room_code = p_code;
  end if;
  update rooms set state = state || v_clean where code = p_code;
  if exists (select 1 from rooms where code = p_code and host_uid = auth.uid()) then
    update room_hosts set host_seen_at = now() where code = p_code;
  end if;
  return pn_touch(p_code);
end $$;

-- answers: a fleet can only be placed by its own captain
create or replace function public.pn_submit(p_code text, p_key text, p_player_id text, p_value jsonb)
returns bigint
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pn_require_member(p_code);
  if not exists (select 1 from players where room_code = p_code and id = p_player_id) then
    raise exception 'player not in this room' using errcode = '42501';
  end if;
  if p_key like 'bs\_%\_fleet' and not exists (
       select 1 from players where room_code = p_code and id = p_player_id and owner = auth.uid()) then
    raise exception 'not your fleet' using errcode = '42501';
  end if;
  insert into responses (room_code, key, player_id, value)
  values (p_code, p_key, p_player_id, p_value)
  on conflict (room_code, key, player_id) do update set value = excluded.value, submitted_at = now();
  return pn_touch(p_code);
end $$;

-- Battleship: fire at a square of the other fleet. Only the captain whose
-- turn it is can fire; the server works out hit, sunk and winner.
create or replace function public.pn_bs_fire(p_code text, p_cell int)
returns jsonb
language plpgsql volatile security definer set search_path = public
as $$
declare
  st jsonb;
  r jsonb;
  v_me text;
  v_enemy text;
  v_fleet jsonb;
  v_log jsonb;
  v_hits int[];
  v_hit boolean;
  v_ship jsonb;
  v_sunk text := null;
  v_sunk_cells jsonb := null;
  v_won boolean;
  v_shot jsonb;
  v_turn text;
begin
  perform pn_require_member(p_code);
  select state into st from rooms where code = p_code for update;
  r := st -> 'round';
  if st ->> 'gameType' <> 'battleship' or r ->> 'phase' <> 'battle' then return null; end if;
  select id into v_me from players
   where room_code = p_code and owner = auth.uid() and id = r ->> 'turn';
  if v_me is null then return null; end if;
  v_log := coalesce(r -> 'log', '[]'::jsonb);
  if exists (select 1 from jsonb_array_elements(v_log) e where e ->> 'by' = v_me and (e ->> 'cell')::int = p_cell) then
    return null;
  end if;
  select x into v_enemy from jsonb_array_elements_text(r -> 'players') x where x <> v_me limit 1;
  select value into v_fleet from responses
   where room_code = p_code and key = 'bs_' || (r ->> 'gameNo') || '_fleet' and player_id = v_enemy;
  if v_fleet is null then return null; end if;

  v_hit := exists (select 1 from jsonb_array_elements(v_fleet -> 'ships') s, jsonb_array_elements(s -> 'cells') c
                   where (c #>> '{}')::int = p_cell);
  v_hits := array(select (e ->> 'cell')::int from jsonb_array_elements(v_log) e
                  where e ->> 'by' = v_me and (e ->> 'hit')::boolean);
  if v_hit then v_hits := v_hits || p_cell; end if;

  -- the ship this shot finished off, if any
  if v_hit then
    select s into v_ship from jsonb_array_elements(v_fleet -> 'ships') s
     where exists (select 1 from jsonb_array_elements(s -> 'cells') c where (c #>> '{}')::int = p_cell)
       and not exists (select 1 from jsonb_array_elements(s -> 'cells') c where not ((c #>> '{}')::int = any(v_hits)));
    if v_ship is not null then
      v_sunk := v_ship ->> 'id';
      v_sunk_cells := v_ship -> 'cells';
    end if;
  end if;
  v_won := not exists (select 1 from jsonb_array_elements(v_fleet -> 'ships') s, jsonb_array_elements(s -> 'cells') c
                       where not ((c #>> '{}')::int = any(v_hits)));

  v_shot := jsonb_build_object('by', v_me, 'cell', p_cell, 'hit', v_hit, 'at', pn_ms(clock_timestamp()));
  if v_sunk is not null then
    v_shot := v_shot || jsonb_build_object('sunk', v_sunk, 'sunkCells', v_sunk_cells);
  end if;
  v_turn := case when v_won then v_me when v_hit and coalesce((r ->> 'extraShot')::boolean, false) then v_me else v_enemy end;
  r := r || jsonb_build_object(
    'log', v_log || jsonb_build_array(v_shot),
    'turn', v_turn,
    'phase', case when v_won then 'over' else 'battle' end,
    'winner', case when v_won then to_jsonb(v_me) else 'null'::jsonb end);
  update rooms set state = jsonb_set(state, '{round}', r) where code = p_code;
  perform pn_touch(p_code);
  return v_shot;
end $$;

revoke all on function public.pn_redact(text, jsonb), public.pn_bs_fire(text, int) from public, anon;
revoke all on function public.pn_redact(text, jsonb) from authenticated;
grant execute on function public.pn_bs_fire(text, int), public.pn_get_room(text),
  public.pn_patch(text, jsonb), public.pn_submit(text, text, text, jsonb) to authenticated;

-- ---------- live updates without content ----------
create table if not exists public.room_pings (
  code     text primary key references public.rooms(code) on delete cascade,
  version  bigint not null default 0,
  at       timestamptz not null default now()
);
alter table public.room_pings enable row level security;
revoke all on public.room_pings from anon, authenticated;
grant select on public.room_pings to authenticated;
drop policy if exists "members read pings" on public.room_pings;
create policy "members read pings" on public.room_pings
  for select to authenticated using (public.pn_is_member(code));
insert into public.room_pings (code, version) select code, version from public.rooms on conflict (code) do nothing;

create or replace function public.pn_touch(p_code text)
returns bigint language plpgsql volatile security definer set search_path = public
as $$
declare v bigint;
begin
  update rooms set version = version + 1, updated_at = now() where code = p_code returning version into v;
  insert into room_pings (code, version, at) values (p_code, coalesce(v, 0), now())
  on conflict (code) do update set version = excluded.version, at = excluded.at;
  return v;
end $$;
revoke all on function public.pn_touch(text) from public, anon, authenticated;

-- rooms and answers: only through pn_get_room from now on
drop policy if exists "members read rooms" on public.rooms;
drop policy if exists "members read responses" on public.responses;
revoke select on public.rooms, public.responses from anon, authenticated;

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['rooms', 'responses'] loop
      if exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime drop table public.%I', t);
      end if;
    end loop;
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'room_pings') then
      alter publication supabase_realtime add table public.room_pings;
    end if;
  end if;
end $$;
