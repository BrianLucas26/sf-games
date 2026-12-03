// Client-side mirror of the curse rules the edge functions enforce (see
// supabase/functions/_shared/hideAndSeekCards.ts), so the board can explain
// a lock before the server refuses it. The server stays the authority --
// nothing here is trusted.
import { formatCountdown } from '@/lib/time'
import { HIDE_AND_SEEK_QUESTIONS } from '../../../content/hide-and-seek/questions'
import { KM_PER_MILE } from '../../../content/hide-and-seek/rules'
import type { AskConfirmation } from './api'
import {
  isCurseActive,
  type HideAndSeekActiveCurseRow,
  type HideAndSeekHandCardRow,
  type HideAndSeekQuestionRow,
  type HideAndSeekRoundRow,
  type LngLat,
} from './types'

export interface AskLocks {
  // Question key -> why it can't be asked (Drained Brain).
  banned: Map<string, string>
  // Spotty Memory's current category.
  disabledCategory: { category: string; by: string } | null
  // Boxes the seekers must tick to ask (Urban Explorer, Freewheeler).
  confirmations: { key: AskConfirmation; label: string; by: string }[]
  // A curse that needs the seekers' location to check where they ask from.
  needsLocation: string | null
}

export function askLocks(curses: HideAndSeekActiveCurseRow[], now: number): AskLocks {
  const locks: AskLocks = { banned: new Map(), disabledCategory: null, confirmations: [], needsLocation: null }
  for (const curse of curses) {
    if (!isCurseActive(curse, now)) continue
    const effect = curse.effect
    switch (effect.kind) {
      case 'ban_questions':
        for (const key of curse.state.banned_keys ?? []) locks.banned.set(key, `Banned by ${curse.name}`)
        break
      case 'disable_category':
        if (curse.state.category) locks.disabledCategory = { category: curse.state.category, by: curse.name }
        break
      case 'no_questions_on_transit':
        locks.confirmations.push({ key: 'not_on_transit', label: "We're not on transit or in a station", by: curse.name })
        break
      case 'next_questions':
        if (effect.modifier === 'on_moving_transit' && (curse.state.remaining ?? 0) > 0) {
          locks.confirmations.push({ key: 'on_moving_transit', label: "We're on moving transit", by: curse.name })
        }
        break
      case 'question_exclusion':
        locks.needsLocation = curse.name
        break
    }
  }
  return locks
}

/**
 * Plagued Word's no-ask circles: one per question asked while it's up.
 * `liveCurses` must already be filtered to curses in effect.
 */
export function exclusionZones(
  liveCurses: HideAndSeekActiveCurseRow[],
  questions: HideAndSeekQuestionRow[],
): { center: LngLat; radiusKm: number }[] {
  return liveCurses.flatMap((curse) => {
    if (curse.effect.kind !== 'question_exclusion') return []
    const radiusKm = curse.effect.radiusMiles * KM_PER_MILE
    return questions
      .filter((q) => q.asked_at >= curse.played_at && q.asked_from_lat !== null && q.asked_from_lng !== null)
      .map((q) => ({ center: [q.asked_from_lng, q.asked_from_lat] as LngLat, radiusKm }))
  })
}

/** What answering pays the hiders -- mirrors answerReward() on the server. */
export function rewardPreview(
  round: HideAndSeekRoundRow,
  question: HideAndSeekQuestionRow,
  curses: HideAndSeekActiveCurseRow[],
  now: number,
): { draw: number; keep: number; reason: string | null } {
  if (question.is_free) return { draw: 0, keep: 0, reason: 'This question is free -- you draw nothing for it.' }
  if (round.draws_blocked) return { draw: 0, keep: 0, reason: "You can't draw any more cards this round." }
  const draw = (question.draw_count + question.draw_bonus) * question.reward_multiplier
  if (draw <= 0) return { draw: 0, keep: 0, reason: 'Your prediction was wrong -- no reward.' }
  const keepAll = curses.some((c) => c.effect.kind === 'keep_all_draws' && isCurseActive(c, now))
  const keep = keepAll ? draw : Math.min(draw, question.keep_count * question.reward_multiplier)
  const reason = question.reward_multiplier > 1 ? 'You predicted this question -- triple reward!' : null
  return { draw, keep, reason }
}

/** Tiny Home's multiplier on time bonuses held at the end of the round. */
export function bonusMultiplier(curses: HideAndSeekActiveCurseRow[]): number {
  return curses.reduce(
    (m, c) => (c.effect.kind === 'bonus_multiplier' && !c.state.fizzled ? m * c.effect.factor : m),
    1,
  )
}

/** Minutes of time bonus in the hand right now (before any multiplier). */
export function heldBonusMinutes(cards: HideAndSeekHandCardRow[]): number {
  return cards
    .filter((c) => c.status === 'held' && c.card_type === 'time_bonus')
    .reduce((sum, c) => sum + (c.bonus_minutes ?? 0), 0)
}

function promptFor(key: string): string {
  return HIDE_AND_SEEK_QUESTIONS.find((q) => q.id === key)?.prompt.replace('{input}', '___') ?? key
}

/** One line on where a played curse stands, for both teams. Null when the card says it all. */
export function curseStatus(curse: HideAndSeekActiveCurseRow): string | null {
  const { state, effect } = curse
  if (state.fizzled) return `Rolled a ${state.roll} -- no effect.`
  const rolled = state.roll && effect.kind !== 'disable_category' ? `Rolled a ${state.roll}. ` : ''

  switch (effect.kind) {
    case 'next_questions': {
      const left = state.remaining ?? 0
      return `${rolled}${left > 0 ? `${left} question${left === 1 ? '' : 's'} left.` : 'Done.'}`
    }
    case 'ban_questions':
      return `Banned this round: ${(state.banned_keys ?? []).map(promptFor).join(' · ')}`
    case 'disable_category':
      return state.category ? `Off right now: ${state.category} questions (rolled a ${state.roll}).` : null
    case 'penalty_bonus':
      return state.claimed ? `The hiders claimed their ${effect.minutes} minutes.` : null
    case 'guess_or_freeze':
      if (state.stage === 'guessing') return 'Seekers: tell the hiders your one guess before the timer runs out.'
      if (state.stage === 'frozen') return 'Wrong guess -- the seekers are frozen until the timer runs out.'
      return 'The seekers guessed right.'
    case 'sniper':
      return state.stage === 'window'
        ? 'Seekers: find the hiders before the timer runs out.'
        : `Missed -- the hiders drew ${effect.reward} and have no hand limit for the rest of the round.`
    case 'search_deck':
    case 'rearrange_deck':
      return state.pending ? 'The hiders are going through the deck.' : 'Done.'
    case 'double_hide_time':
      return `+${formatCountdown(state.seconds ?? 0)} added to the hiders' time.`
    case 'remove_smallest_bonuses':
      return `${state.removed ?? 0} cards taken out of the draw pile for the rest of the round.`
    case 'trap_question':
      return state.triggered_by ? 'The trap was sprung.' : 'The hiders have secretly trapped one question.'
    case 'question_exclusion':
      return "Each question you ask now rules out asking again nearby -- the circles are on the seekers' map."
    case 'no_questions_on_transit':
      return 'Seekers confirm they are off transit each time they ask.'
    case 'keep_all_draws':
      return 'The hiders keep every card they draw.'
    case 'no_hand_limit':
      return 'The hiders have no hand limit.'
    case 'predict_questions':
      return 'The hiders can predict each next question.'
    case 'zone_multiplier':
      return `The hiding zone is ${effect.factor}x as wide.`
    case 'bonus_multiplier':
      return `Time bonuses held at the end are worth ${Math.round((effect.factor - 1) * 100)}% more.`
    default:
      return rolled ? rolled.trim() : null
  }
}
