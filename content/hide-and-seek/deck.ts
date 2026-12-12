// The hiders' deck: the curses, time bonuses, and power-ups, `copies` of each.
// The host can drop a curse set or change power-up counts in the lobby's Card
// setup (HideAndSeekDeckSettings); time bonuses always stay in. Each round
// starts from a fresh shuffle of deckKeys() for those choices; a card's key is
// its id in whichever content file defines it.
//
// resolveCard() turns a key into the snapshot stored on the hand card when
// it's drawn (text and numbers resolved for the game size), so editing a
// content file mid-game never changes a card someone already holds.
import { HIDE_AND_SEEK_CURSES, resolveCurse, type HideAndSeekCurse } from './curses.ts'
import { HIDE_AND_SEEK_POWERUPS, type HideAndSeekPowerup } from './powerups.ts'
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

export type CurseExpansion = HideAndSeekCurse['expansion']

/** The curse sets the host can turn on or off in the lobby, in display order. */
export const CURSE_EXPANSIONS: { id: CurseExpansion; label: string }[] = [
  { id: 'base', label: 'Base game' },
  { id: 'expansion-1', label: 'Expansion 1' },
]

export const MAX_POWERUP_COPIES = 10

/**
 * The host's card choices from the lobby, stored in games.settings next to the
 * other Hide and Seek settings. A missing field means the content files'
 * defaults: every curse set, curses that cost money left in, and each
 * power-up's `copies`.
 */
export interface HideAndSeekDeckSettings {
  curse_expansions?: CurseExpansion[]
  // Leave out the curses marked `costsMoney` in curses.ts.
  exclude_money_curses?: boolean
  // Power-up id -> copies in the deck. Only the ids the host changed are listed.
  powerup_copies?: Record<string, number>
}

/** Whether this game's deck includes the curse. */
export function curseIncluded(curse: HideAndSeekCurse, settings: HideAndSeekDeckSettings): boolean {
  if (settings.exclude_money_curses === true && curse.costsMoney) return false
  return settings.curse_expansions === undefined || settings.curse_expansions.includes(curse.expansion)
}

/** How many copies of the power-up this game's deck has. */
export function powerupCopies(powerup: HideAndSeekPowerup, settings: HideAndSeekDeckSettings): number {
  const n = settings.powerup_copies?.[powerup.id]
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_POWERUP_COPIES ? n : powerup.copies
}

/** Every card key in this game's deck, `copies` times each, unshuffled. */
export function deckKeys(settings: HideAndSeekDeckSettings = {}): string[] {
  return [
    ...HIDE_AND_SEEK_CURSES.filter((c) => curseIncluded(c, settings)).flatMap((c) =>
      Array<string>(c.copies ?? 1).fill(c.id),
    ),
    ...HIDE_AND_SEEK_TIME_BONUSES.flatMap((b) => Array<string>(b.copies).fill(b.id)),
    ...HIDE_AND_SEEK_POWERUPS.flatMap((p) => Array<string>(powerupCopies(p, settings)).fill(p.id)),
  ]
}

/** Why the lobby's card choices can't start a game, or null if they're fine. */
export function deckSettingsError(settings: unknown): string | null {
  if (settings === null || typeof settings !== 'object') return 'Card setup is invalid.'
  const s = settings as Record<string, unknown>

  if (s.curse_expansions !== undefined) {
    if (!Array.isArray(s.curse_expansions)) return 'Card setup is invalid.'
    for (const id of s.curse_expansions) {
      if (!CURSE_EXPANSIONS.some((e) => e.id === id)) return 'Unknown curse set in card setup.'
    }
  }

  if (s.exclude_money_curses !== undefined && typeof s.exclude_money_curses !== 'boolean') {
    return 'Card setup is invalid.'
  }

  if (s.powerup_copies !== undefined) {
    const copies = s.powerup_copies
    if (typeof copies !== 'object' || copies === null || Array.isArray(copies)) return 'Card setup is invalid.'
    for (const [id, n] of Object.entries(copies as Record<string, unknown>)) {
      if (!HIDE_AND_SEEK_POWERUPS.some((p) => p.id === id)) return `Unknown power-up in card setup: ${id}.`
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_POWERUP_COPIES) {
        return `Power-up copies must be between 0 and ${MAX_POWERUP_COPIES}.`
      }
    }
  }

  return null
}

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
