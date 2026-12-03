// The hiders' deck: every curse, time bonus, and power-up, `copies` of each.
// Each round starts from a fresh shuffle of fullDeckKeys(); a card's key is
// its id in whichever content file defines it.
//
// resolveCard() turns a key into the snapshot stored on the hand card when
// it's drawn (text and numbers resolved for the game size), so editing a
// content file mid-game never changes a card someone already holds.
import { HIDE_AND_SEEK_CURSES, resolveCurse } from './curses.ts'
import { HIDE_AND_SEEK_POWERUPS } from './powerups.ts'
import { HIDE_AND_SEEK_TIME_BONUSES, SMALLEST_TIME_BONUS_ID } from './time-bonuses.ts'
import {
  sizedValue,
  type CurseClearMode,
  type HideAndSeekCardType,
  type HideAndSeekGameSize,
  type PowerupAction,
  type ResolvedCastingCost,
  type ResolvedCurseEffect,
} from './rules.ts'

export { SMALLEST_TIME_BONUS_ID }

export interface ResolvedCard {
  key: string
  cardType: HideAndSeekCardType
  name: string
  description: string
  // Curses only.
  castingCost: string | null
  notes: string | null
  clear: CurseClearMode | null
  blocksQuestions: boolean
  // Only the hiders see it once it's played.
  hiddenFromSeekers: boolean
  durationMinutes: number | null
  benchmarkLabel: string | null
  cost: ResolvedCastingCost | null
  // A curse's CurseEffect, or a power-up's PowerupAction (tell them apart by cardType).
  effect: ResolvedCurseEffect | PowerupAction | null
  // Time bonuses only.
  bonusMinutes: number | null
}

/** Every card key in the deck, `copies` times each, unshuffled. */
export function fullDeckKeys(): string[] {
  return [
    ...HIDE_AND_SEEK_CURSES.flatMap((c) => Array<string>(c.copies ?? 1).fill(c.id)),
    ...HIDE_AND_SEEK_TIME_BONUSES.flatMap((b) => Array<string>(b.copies).fill(b.id)),
    ...HIDE_AND_SEEK_POWERUPS.flatMap((p) => Array<string>(p.copies).fill(p.id)),
  ]
}

export function cardTypeOf(key: string): HideAndSeekCardType | null {
  if (HIDE_AND_SEEK_CURSES.some((c) => c.id === key)) return 'curse'
  if (HIDE_AND_SEEK_TIME_BONUSES.some((b) => b.id === key)) return 'time_bonus'
  if (HIDE_AND_SEEK_POWERUPS.some((p) => p.id === key)) return 'powerup'
  return null
}

const NOT_A_CURSE = {
  castingCost: null,
  notes: null,
  clear: null,
  blocksQuestions: false,
  hiddenFromSeekers: false,
  durationMinutes: null,
  benchmarkLabel: null,
  cost: null,
}

/** The card for a deck key, resolved for this game's size -- or null if the key no longer exists. */
export function resolveCard(key: string, size: HideAndSeekGameSize): ResolvedCard | null {
  const curse = HIDE_AND_SEEK_CURSES.find((c) => c.id === key)
  if (curse) return { key, cardType: 'curse', bonusMinutes: null, ...resolveCurse(curse, size) }

  const bonus = HIDE_AND_SEEK_TIME_BONUSES.find((b) => b.id === key)
  if (bonus) {
    const minutes = sizedValue(bonus.minutes, size)
    return {
      key,
      cardType: 'time_bonus',
      name: `Time bonus: +${minutes} min`,
      description: `If this is still in your hand when the round ends, add ${minutes} minutes to your hide time. Can't be played.`,
      ...NOT_A_CURSE,
      effect: null,
      bonusMinutes: minutes,
    }
  }

  const powerup = HIDE_AND_SEEK_POWERUPS.find((p) => p.id === key)
  if (powerup) {
    return {
      key,
      cardType: 'powerup',
      name: powerup.name,
      description: powerup.description,
      ...NOT_A_CURSE,
      effect: powerup.action,
      bonusMinutes: null,
    }
  }

  return null
}
