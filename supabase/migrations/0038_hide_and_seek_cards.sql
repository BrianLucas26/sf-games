-- Hide and Seek: time bonuses, power-ups, hiding zones, and the curse effects
-- the app enforces itself. The vocabulary (cost kinds, effect kinds, clear
-- modes) lives in content/hide-and-seek-rules.ts; the jsonb columns below
-- store those shapes, snapshotted when a card is drawn or played.

-- --- Hand cards hold every card type now, not just curses. ---
alter table hide_and_seek_hand_cards rename column curse_key to card_key;
alter table hide_and_seek_hand_cards
  add column card_type text not null default 'curse' check (card_type in ('curse', 'time_bonus', 'powerup')),
  -- Time bonuses: minutes added to the round's hide time if held at the end.
  add column bonus_minutes int,
  -- Curses: how the casting cost is paid (CastingCost, resolved for the size).
  add column cost jsonb,
  -- Curses: CurseEffect. Power-ups: PowerupAction. Resolved for the size.
  add column effect jsonb,
  -- Replaced by `cost`.
  drop column discard_cost,
  drop column discard_hand,
  -- Curse-only fields; null for time bonuses and power-ups.
  alter column casting_cost drop not null,
  alter column clear_mode drop not null,
  alter column blocks_questions set default false;

alter table hide_and_seek_hand_cards drop constraint hide_and_seek_hand_cards_clear_mode_check;
alter table hide_and_seek_hand_cards add constraint hide_and_seek_hand_cards_clear_mode_check
  check (clear_mode in ('task', 'timer', 'deadline', 'round', 'questions', 'instant'));

-- --- Played curses carry their effect plus whatever state it needs. ---
alter table hide_and_seek_active_curses
  add column effect jsonb not null default '{"kind": "none"}',
  -- Per-effect bookkeeping, e.g. {"remaining": 2}, {"banned_keys": [...]},
  -- {"category": "Radar", "roll": 4}, {"fizzled": true, "roll": 2}. Public,
  -- like the rest of the row -- secret choices live in hide_and_seek_hider_picks.
  add column state jsonb not null default '{}';

alter table hide_and_seek_active_curses drop constraint hide_and_seek_active_curses_clear_mode_check;
alter table hide_and_seek_active_curses add constraint hide_and_seek_active_curses_clear_mode_check
  check (clear_mode in ('task', 'timer', 'deadline', 'round', 'questions', 'instant'));

-- --- Round-level modifiers cards can change. ---
alter table hide_and_seek_rounds
  -- Earned mid-round (Seventh Seal, a cracked egg, a dropped lemon).
  add column award_seconds int not null default 0,
  -- Set when the round ends: held time bonuses (x any multiplier) + award_seconds.
  -- A round's score is hide_seconds + bonus_seconds.
  add column bonus_seconds int not null default 0,
  -- Questions the seekers get for free (no draw for the hiders).
  add column free_questions int not null default 0,
  -- Empty Mind's cost: the hiders draw nothing more this round.
  add column draws_blocked boolean not null default false,
  -- Draw 1, Expand.
  add column extra_hand_limit int not null default 0,
  -- Hiding zone radius multiplier (Prosperous Home x1.5, Tiny Home x0.5).
  add column zone_factor double precision not null default 1,
  -- Move: the hiders left their zone. Seekers stay put until a new one is set.
  add column hiders_moving_since timestamptz;

-- --- What happened to each question. ---
alter table hide_and_seek_questions
  -- Vetoed: no answer, no reward. answered_at is set too, so it isn't pending.
  add column vetoed boolean not null default false,
  -- Randomized: the question the seekers originally asked (also used up).
  add column randomized_from_key text,
  -- Answering pays the hiders nothing (a "next question is free" cost).
  add column is_free boolean not null default false,
  -- Extra cards drawn on top of draw_count (Overflowing Chalice).
  add column draw_bonus int not null default 0,
  -- Soothsayer: 3 for a correct prediction, 0 for a wrong one.
  add column reward_multiplier int not null default 1,
  -- Human-readable lines about what cards did to this question, for the log.
  add column notes text[] not null default '{}';

-- --- Five-Minute King takes cards out of the deck for the rest of the round. ---
alter table hide_and_seek_decks
  add column removed_keys text[] not null default '{}';

-- --- The hiders' zone: secret from the seekers. ---
create table hide_and_seek_hiding_zones (
  round_id uuid primary key references hide_and_seek_rounds (id) on delete cascade,
  game_id uuid not null references games (id) on delete cascade,
  team_id uuid not null references teams (id),
  center_lat double precision not null,
  center_lng double precision not null,
  set_at timestamptz not null default now()
);

-- --- Secret choices the hiders make with a curse: Gilded Inquiry's trap
-- question, Soothsayer's predictions. ---
create table hide_and_seek_hider_picks (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references games (id) on delete cascade,
  round_id uuid not null references hide_and_seek_rounds (id) on delete cascade,
  team_id uuid not null references teams (id),
  active_curse_id uuid not null references hide_and_seek_active_curses (id) on delete cascade,
  kind text not null check (kind in ('trap', 'prediction')),
  question_key text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index hide_and_seek_hiding_zones_game_id_idx on hide_and_seek_hiding_zones (game_id);
create index hide_and_seek_hider_picks_round_id_idx on hide_and_seek_hider_picks (round_id);

alter table hide_and_seek_hiding_zones enable row level security;
alter table hide_and_seek_hider_picks enable row level security;

create policy "team members can read only their own hiding zone"
  on hide_and_seek_hiding_zones for select
  using (
    exists (
      select 1 from players p
      where p.auth_user_id = auth.uid()
        and p.game_id = hide_and_seek_hiding_zones.game_id
        and p.team_id = hide_and_seek_hiding_zones.team_id
    )
  );

create policy "team members can read only their own picks"
  on hide_and_seek_hider_picks for select
  using (
    exists (
      select 1 from players p
      where p.auth_user_id = auth.uid()
        and p.game_id = hide_and_seek_hider_picks.game_id
        and p.team_id = hide_and_seek_hider_picks.team_id
    )
  );

alter publication supabase_realtime add table hide_and_seek_hiding_zones;
alter publication supabase_realtime add table hide_and_seek_hider_picks;

-- --- Scoring now counts bonuses. Same preconditions and flow as 0037; the
-- only changes are computing bonus_seconds and scoring hide + bonus. ---
create or replace function hide_and_seek_finish_round(p_round_id uuid, p_reason text)
returns void
language plpgsql
as $$
declare
  r record;
  gs record;
  end_at timestamptz;
  secs int;
  held_minutes int;
  multiplier double precision := 1;
  curse record;
  ranked record;
  winner uuid;
  reason text;
begin
  select * into r from hide_and_seek_rounds where id = p_round_id for update;
  if r is null or r.status <> 'active' then return; end if;

  if p_reason = 'found' then
    if r.found_claimed_at is null then return; end if;
    end_at := r.found_claimed_at;
  elsif p_reason = 'time_cap' then
    if r.seek_ends_at is null or now() < r.seek_ends_at then return; end if;
    -- A find claimed before the cap is waiting on the hiders' confirmation --
    -- let them confirm or reject it rather than overriding it here.
    if r.found_claimed_at is not null and r.found_claimed_at < r.seek_ends_at then return; end if;
    end_at := r.seek_ends_at;
  else
    raise exception 'Unknown finish reason: %', p_reason;
  end if;

  secs := greatest(0, floor(extract(epoch from (end_at - r.hiding_ends_at))))::int;

  -- Time bonuses still in hand, scaled by any Tiny Home played this round.
  select coalesce(sum(bonus_minutes), 0)::int into held_minutes
  from hide_and_seek_hand_cards
  where round_id = p_round_id and status = 'held' and card_type = 'time_bonus';

  for curse in
    select effect from hide_and_seek_active_curses
    where round_id = p_round_id
      and effect->>'kind' = 'bonus_multiplier'
      and coalesce((state->>'fizzled')::boolean, false) = false
  loop
    multiplier := multiplier * (curse.effect->>'factor')::double precision;
  end loop;

  update hide_and_seek_rounds
  set status = 'completed',
      ended_at = now(),
      end_reason = p_reason,
      hide_seconds = secs,
      bonus_seconds = floor(held_minutes * 60 * multiplier)::int + r.award_seconds
  where id = p_round_id;

  -- Draws still awaiting a keep choice die with the round.
  update hide_and_seek_curse_offers
  set resolved_at = now()
  where round_id = p_round_id and resolved_at is null;

  select * into gs from hide_and_seek_game_state where game_id = r.game_id for update;
  if gs is null or r.round_number < gs.total_rounds then return; end if;

  -- Exactly 2 teams (enforced at hide-and-seek-start) -- [1] is always the
  -- higher score after the ordered array_agg.
  with per_team as (
    select t.id as team_id,
           coalesce(sum(hr.hide_seconds + hr.bonus_seconds), 0)::int as total_seconds,
           coalesce(max(hr.hide_seconds + hr.bonus_seconds), 0)::int as best_seconds
    from teams t
    left join hide_and_seek_rounds hr
      on hr.game_id = r.game_id and hr.hider_team_id = t.id and hr.status = 'completed'
    where t.game_id = r.game_id
    group by t.id
  ), scored as (
    select team_id,
           case when gs.win_condition = 'longest_single' then best_seconds else total_seconds end as score
    from per_team
  )
  select array_agg(team_id order by score desc, team_id) as team_ids,
         array_agg(score order by score desc, team_id) as scores
  into ranked
  from scored;

  if ranked.scores[1] > ranked.scores[2] then
    winner := ranked.team_ids[1];
    reason := gs.win_condition;
  else
    winner := null;
    reason := 'tie';
  end if;

  update hide_and_seek_game_state
  set winner_team_id = winner, ended_reason = reason
  where game_id = r.game_id;

  update games set status = 'completed', ended_at = now() where id = r.game_id;
end;
$$;

revoke execute on function hide_and_seek_finish_round(uuid, text) from public, anon, authenticated;
