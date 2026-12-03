import type { HideAndSeekRoundRow } from './types'

// A round's hide time, live: counts up from the end of the hiding period and
// stops at whichever comes first -- the seekers' find claim, the seek cap, or
// the round's recorded result once it's over. Mirrors how
// hide_and_seek_finish_round() computes hide_seconds server-side, so the
// running clock lands on the same number the standings end up recording.
export function liveHideSeconds(round: HideAndSeekRoundRow, now: number): number {
  if (round.status === 'completed') return round.hide_seconds ?? 0
  const start = new Date(round.hiding_ends_at).getTime()
  let end = now
  if (round.found_claimed_at) end = Math.min(end, new Date(round.found_claimed_at).getTime())
  if (round.seek_ends_at) end = Math.min(end, new Date(round.seek_ends_at).getTime())
  return Math.max(0, Math.floor((end - start) / 1000))
}

// A round's score: hide time plus bonus time. Once the round is over that's
// hide_seconds + bonus_seconds (held time bonuses + mid-round awards, set by
// hide_and_seek_finish_round()). While it's live, only the awards already
// banked count -- the held time bonuses are secret to the hiders until the end.
export function roundScoreSeconds(round: HideAndSeekRoundRow, now: number): number {
  if (round.status === 'completed') return (round.hide_seconds ?? 0) + (round.bonus_seconds ?? 0)
  return liveHideSeconds(round, now) + (round.award_seconds ?? 0)
}

/** The bonus half of roundScoreSeconds(). */
export function roundBonusSeconds(round: HideAndSeekRoundRow): number {
  return round.status === 'completed' ? (round.bonus_seconds ?? 0) : (round.award_seconds ?? 0)
}
