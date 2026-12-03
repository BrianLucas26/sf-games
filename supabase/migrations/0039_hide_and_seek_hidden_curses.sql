-- Hide and Seek: curses that only help the hiders (extra cards, a bigger
-- zone, more time) stay hidden from the seekers once played. Which curses
-- those are is the `hiddenFromSeekers` flag in content/hide-and-seek/curses.ts;
-- like every other card field it's snapshotted onto the hand card at draw and
-- onto the active curse at play.

alter table hide_and_seek_hand_cards
  add column hidden_from_seekers boolean not null default false;
alter table hide_and_seek_active_curses
  add column hidden_from_seekers boolean not null default false;

-- Cards already drawn or played before this migration.
update hide_and_seek_hand_cards
set hidden_from_seekers = true
where card_key in (
  'divine-blessing', 'empty-mind', 'five-minute-king', 'gilded-inquiry',
  'open-mind', 'overflowing-chalice', 'prophet', 'prosperous-home',
  'seventh-seal', 'soothsayer', 'tiny-home', 'untethered-spirit'
);
update hide_and_seek_active_curses
set hidden_from_seekers = true
where curse_key in (
  'divine-blessing', 'empty-mind', 'five-minute-king', 'gilded-inquiry',
  'open-mind', 'overflowing-chalice', 'prophet', 'prosperous-home',
  'seventh-seal', 'soothsayer', 'tiny-home', 'untethered-spirit'
);

-- Everyone still reads the curses the seekers have to deal with; a hidden one
-- is readable only by the team hiding in that round. Realtime follows the
-- same policy, so the seekers never receive a hidden curse's insert either.
drop policy "hide_and_seek_active_curses are publicly readable" on hide_and_seek_active_curses;

create policy "hidden curses are readable only by the hiders"
  on hide_and_seek_active_curses for select
  using (
    not hidden_from_seekers
    or exists (
      select 1
      from hide_and_seek_rounds r
      join players p on p.team_id = r.hider_team_id
      where r.id = hide_and_seek_active_curses.round_id
        and p.auth_user_id = auth.uid()
    )
  );
