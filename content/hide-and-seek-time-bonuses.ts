// Hide and Seek's time bonus cards. Edit this file directly to change the
// values or how many of each are in the deck -- pushing to main is the entire
// deploy step, same convention as the other content/ files.
//
// Time bonuses can't be played. Every one still in the hiders' hand when the
// round ends adds its minutes to that round's hide time (Tiny Home makes them
// worth 50% more). Curses can also ask for them as a casting cost.
//
// `minutes` is [small game, large game]. The FIRST entry is the "smallest"
// time bonus that Five-Minute King removes from the deck, whatever its value.
import type { Sized } from './hide-and-seek-rules.ts'

export interface HideAndSeekTimeBonus {
  id: string
  minutes: Sized
  copies: number
}

export const HIDE_AND_SEEK_TIME_BONUSES: HideAndSeekTimeBonus[] = [
  { id: 'time-bonus-1', minutes: [3, 5], copies: 25 },
  { id: 'time-bonus-2', minutes: [6, 10], copies: 15 },
  { id: 'time-bonus-3', minutes: [9, 15], copies: 10 },
  { id: 'time-bonus-4', minutes: [12, 20], copies: 3 },
  { id: 'time-bonus-5', minutes: [18, 30], copies: 2 },
]

/** The bonus Five-Minute King removes, and `smallest_time_bonus` discards ask for. */
export const SMALLEST_TIME_BONUS_ID = HIDE_AND_SEEK_TIME_BONUSES[0].id
