// Hide and Seek's card mechanics, shared by the content files (curses, time
// bonuses, power-ups), the edge functions, and the board UI. Nothing here is
// card text -- it's the vocabulary the card files use to say what the app
// should DO when a card is played, plus the small pure helpers both the server
// (the authority) and the client (for display) need to agree on.
//
// THE SPLIT BETWEEN "IN THE APP" AND "DO IT YOURSELVES":
//
//   The app enforces anything that touches game state it owns -- the
//   question bank, draws, the deck, the hand, the hand limit, hide time, the
//   hiding zone, and timers. Anything about what the players physically do
//   (send a photo, be 5 miles away, walk only right, sing a song) is
//   `external`: the card shows the rule, the app just records that it was
//   played and, where it applies, times it or waits for "curse cleared".

export type HideAndSeekGameSize = 'small' | 'large'

/**
 * A number that depends on the game size: a plain number (same for both),
 * [small, large], or a card's printed [S, M, L] -- our small uses S, our
 * large uses M, and the printed L goes unused.
 */
export type Sized = number | [number, number] | [number, number, number]

export function sizedValue(value: Sized, size: HideAndSeekGameSize): number {
  if (typeof value === 'number') return value
  return value[size === 'small' ? 0 : 1]
}

// Matches a printed size value in card text: three-value as the cards print
// it ("[S0.5, M1, L3]"), or the two-value form ("[S0.5, L1]").
const SIZED_PATTERN = /\[S([^,\]]+),\s*(?:M([^,\]]+),\s*)?L([^\]]+)\]/g

/** Replaces every printed size value in card text with this game's number. */
export function formatSized(text: string, size: HideAndSeekGameSize): string {
  return text.replace(SIZED_PATTERN, (_match, small, medium, large) =>
    // On a three-value card the M value is our large; the printed L is unused.
    (size === 'small' ? small : (medium ?? large)).trim(),
  )
}

// --- Hiding zone -------------------------------------------------------------

/** Radius of the hiders' zone before any card changes it. */
export const HIDING_ZONE_RADIUS_MILES: Record<HideAndSeekGameSize, number> = {
  small: 0.25,
  large: 0.5,
}

export const KM_PER_MILE = 1.609344

/** The zone radius after cards (Prosperous Home, Tiny Home) have scaled it. */
export function hidingZoneRadiusMiles(size: HideAndSeekGameSize, zoneFactor: number): number {
  return HIDING_ZONE_RADIUS_MILES[size] * zoneFactor
}

// --- Card types ----------------------------------------------------------------

export type HideAndSeekCardType = 'curse' | 'time_bonus' | 'powerup'

export const CARD_TYPE_LABEL: Record<HideAndSeekCardType, string> = {
  curse: 'Curse',
  time_bonus: 'Time bonus',
  powerup: 'Power-up',
}

// --- Casting costs --------------------------------------------------------------

/** Which cards a discard cost accepts. */
export type DiscardFilter =
  | 'any'
  | 'curse'
  | 'powerup'
  | 'time_bonus'
  // The smallest time bonus in this game's size (3 min small / 5 min large).
  | 'smallest_time_bonus'
  | 'veto'
  | 'randomize'

/**
 * What a curse costs to cast. Everything except `external` is paid in the
 * app; `external` is done by the players and the hiders confirm it.
 */
export type CastingCost =
  | { kind: 'none' }
  | { kind: 'external' }
  | { kind: 'discard'; count: number; of: DiscardFilter }
  | { kind: 'discard_hand' }
  // Discard whole time bonus cards adding up to at least this many minutes.
  | { kind: 'discard_bonus_minutes'; minutes: Sized }
  // The app rolls a d6 at cast; on any of `fizzleOn` the curse is spent with no effect.
  | { kind: 'roll'; fizzleOn: number[] }
  | { kind: 'free_question' }
  | { kind: 'stop_drawing' }
  | { kind: 'shrink_zone'; factor: number }

/** CastingCost with every size-dependent number resolved for one game. */
export type ResolvedCastingCost = Exclude<CastingCost, { kind: 'discard_bonus_minutes' }> | {
  kind: 'discard_bonus_minutes'
  minutes: number
}

export function resolveCost(cost: CastingCost, size: HideAndSeekGameSize): ResolvedCastingCost {
  return cost.kind === 'discard_bonus_minutes' ? { kind: cost.kind, minutes: sizedValue(cost.minutes, size) } : cost
}

const DISCARD_FILTER_LABEL: Record<DiscardFilter, [string, string]> = {
  any: ['card', 'cards'],
  curse: ['curse', 'curses'],
  powerup: ['power-up', 'power-ups'],
  time_bonus: ['time bonus', 'time bonuses'],
  smallest_time_bonus: ['smallest time bonus', 'smallest time bonuses'],
  veto: ['Veto', 'Vetoes'],
  randomize: ['Randomize', 'Randomizes'],
}

export function describeDiscard(count: number, of: DiscardFilter): string {
  const [one, many] = DISCARD_FILTER_LABEL[of]
  return `Discard ${count === 1 ? `a ${one}` : `${count} ${many}`}`
}

// --- Curse effects ----------------------------------------------------------------

/** What happens to each of the seekers' next N questions. */
export type QuestionModifier =
  // App rolls a d6 per question; 1-4 vetoes it (no answer, no reward).
  | 'veto_chance'
  // App rolls a d6 per question; 1-4 swaps it for a random unasked one.
  | 'randomize_chance'
  // The hiders draw one extra card (keep stays the same).
  | 'extra_draw'
  // Seekers tick "we're on moving transit" to ask.
  | 'on_moving_transit'
  // Nothing to enforce -- the counter just shows how many are left.
  | 'may_lie'

/**
 * What the app does beyond showing the card. `none` means the card text is
 * the whole effect: players honor it, and the app only blocks questions /
 * times it / waits for "curse cleared" as its clear mode says.
 */
export type CurseEffect =
  | { kind: 'none' }
  // Hiders pick N questions (different categories) the seekers can't ask this round.
  | { kind: 'ban_questions'; count: number }
  // One rolled category is unavailable; re-rolled after every question.
  | { kind: 'disable_category' }
  | { kind: 'next_questions'; count: number; modifier: QuestionModifier }
  // Every answer keeps everything drawn (hand limit still applies).
  | { kind: 'keep_all_draws' }
  | { kind: 'no_hand_limit' }
  // Hiders may predict the next question: right = triple reward, wrong = none.
  | { kind: 'predict_questions' }
  // Hiders secretly pick a question; if asked, it's vetoed and they draw & keep `reward`.
  | { kind: 'trap_question'; reward: number }
  // Hiders pick N cards straight out of the draw pile.
  | { kind: 'search_deck'; count: number }
  // Hiders reorder the top N cards of the draw pile.
  | { kind: 'rearrange_deck'; count: number }
  // Every smallest time bonus leaves the deck for the rest of the round.
  | { kind: 'remove_smallest_bonuses' }
  // Hide time so far (not counting bonuses) is added again.
  | { kind: 'double_hide_time' }
  // Time bonuses held when the round ends are worth this much more.
  | { kind: 'bonus_multiplier'; factor: number }
  | { kind: 'zone_multiplier'; factor: number }
  // If the seekers break the curse's rule, the hiders claim this many minutes (once).
  | { kind: 'penalty_bonus'; minutes: Sized }
  // Seekers tick "not on transit or in a station" to ask, for the rest of the round.
  | { kind: 'no_questions_on_transit' }
  // Each question asked while this is up rules out asking again within this radius.
  | { kind: 'question_exclusion'; radiusMiles: Sized }
  // Seekers get `guessMinutes` to guess; a wrong guess freezes them for durationMinutes.
  | { kind: 'guess_or_freeze'; guessMinutes: number }
  // Seekers have `windowSeconds` to find the hiders; if not, the hiders draw &
  // keep `reward` cards and lose their hand limit.
  | { kind: 'sniper'; windowSeconds: number; reward: number }

export type ResolvedCurseEffect =
  | Exclude<CurseEffect, { kind: 'penalty_bonus' } | { kind: 'question_exclusion' }>
  | { kind: 'penalty_bonus'; minutes: number }
  | { kind: 'question_exclusion'; radiusMiles: number }

export function resolveEffect(effect: CurseEffect, size: HideAndSeekGameSize): ResolvedCurseEffect {
  switch (effect.kind) {
    case 'penalty_bonus':
      return { kind: effect.kind, minutes: sizedValue(effect.minutes, size) }
    case 'question_exclusion':
      return { kind: effect.kind, radiusMiles: sizedValue(effect.radiusMiles, size) }
    default:
      return effect
  }
}

/**
 * How a played curse ends:
 *   'task'      -> when a seeker taps "Curse cleared"
 *   'timer'     -> on its own after durationMinutes
 *   'deadline'  -> whichever comes first (cleared, or the clock)
 *   'round'     -> stands for the rest of the round
 *   'questions' -> after the seekers' next N questions (next_questions effect)
 *   'instant'   -> takes effect once, then it's done (after the hiders'
 *                  follow-up, for search/rearrange)
 */
export type CurseClearMode = 'task' | 'timer' | 'deadline' | 'round' | 'questions' | 'instant'

// --- Power-ups ---------------------------------------------------------------------

export type PowerupAction =
  // Play on the pending question: no answer, no reward; it stays used up.
  | { kind: 'veto' }
  // Play on the pending question: it becomes a random unasked question.
  | { kind: 'randomize' }
  // Discard N cards from hand, then draw & keep M.
  | { kind: 'discard_draw'; discard: number; draw: number }
  // Draw & keep 1, and the hand limit goes up by 1 for the rest of the round.
  | { kind: 'draw_expand' }
  // Becomes a copy of another card in hand.
  | { kind: 'duplicate' }
  // Hiders leave their zone and set a new one; seekers stay put until they do.
  | { kind: 'move' }

// --- Dice --------------------------------------------------------------------------

/** A fair d6, used for every roll the app makes on the players' behalf. */
export function rollD6(): number {
  return Math.floor(Math.random() * 6) + 1
}

/** The 1-4-on-a-d6 chance used by Void and Chasm. */
export function rollHits(roll: number): boolean {
  return roll <= 4
}

// --- Hand limit ----------------------------------------------------------------------

/** Minimal shapes so the server's loose rows and the client's typed rows both fit. */
export interface CurseLike {
  effect: { kind: string } | null
  state: { fizzled?: unknown; rewarded?: unknown } | null
  cleared_at: string | null
  expires_at: string | null
}

/**
 * The hiders' hand limit right now: the lobby setting plus any Draw 1,
 * Expand, or none at all once Open Mind (or a won Sniper) is in play.
 */
export function effectiveHandLimit(base: number, extra: number, roundCurses: CurseLike[]): number {
  const unlimited = roundCurses.some(
    (c) =>
      c.state?.fizzled !== true &&
      (c.effect?.kind === 'no_hand_limit' || (c.effect?.kind === 'sniper' && c.state?.rewarded === true)),
  )
  return unlimited ? Number.POSITIVE_INFINITY : base + extra
}

/** In effect = not cleared and not past its timer. */
export function curseInEffect(curse: Pick<CurseLike, 'cleared_at' | 'expires_at'>, now: number): boolean {
  if (curse.cleared_at) return false
  return !curse.expires_at || new Date(curse.expires_at).getTime() > now
}
