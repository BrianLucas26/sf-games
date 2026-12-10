import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { resolveCard, type ResolvedCard } from '../../../content/hide-and-seek/deck.ts'
import { questionsForSize, type HideAndSeekQuestion } from '../../../content/hide-and-seek/questions.ts'
import {
  curseInEffect,
  effectiveHandLimit,
  KM_PER_MILE,
  rollD6,
  rollHits,
  type HideAndSeekGameSize,
} from '../../../content/hide-and-seek/rules.ts'
import { haversineDistanceMeters } from './haversine.ts'
import { HttpError, loadDeckKeys, shuffle, type HideAndSeekRound } from './hideAndSeek.ts'

// The card engine behind Hide and Seek's edge functions: drawing from the
// deck, and every curse effect the app enforces on questions and draws. The
// vocabulary (cost/effect kinds) is defined in content/hide-and-seek/rules.ts;
// this file is where those kinds actually do something.

// --- Row shapes (only the columns this engine reads) ---------------------------

export interface ActiveCurse {
  id: string
  round_id: string
  curse_key: string
  name: string
  clear_mode: string
  blocks_questions: boolean
  hidden_from_seekers: boolean
  duration_minutes: number | null
  effect: { kind: string; [key: string]: unknown }
  state: Record<string, unknown>
  played_at: string
  expires_at: string | null
  cleared_at: string | null
}

export interface QuestionRow {
  id: string
  round_id: string
  question_key: string
  category: string
  prompt: string
  answer_options: string[] | null
  draw_count: number
  keep_count: number
  asked_at: string
  asked_from_lat: number | null
  asked_from_lng: number | null
  answer: string | null
  answered_at: string | null
  vetoed: boolean
  randomized_from_key: string | null
  is_free: boolean
  draw_bonus: number
  reward_multiplier: number
  notes: string[]
}

export interface HandCardRow {
  id: string
  round_id: string
  team_id: string
  card_key: string
  card_type: 'curse' | 'time_bonus' | 'powerup'
  name: string
  description: string
  casting_cost: string | null
  notes: string | null
  clear_mode: string | null
  blocks_questions: boolean
  hidden_from_seekers: boolean
  duration_minutes: number | null
  benchmark_label: string | null
  cost: { kind: string; [key: string]: unknown } | null
  effect: { kind: string; [key: string]: unknown } | null
  bonus_minutes: number | null
  status: 'offered' | 'held' | 'played' | 'discarded'
}

/** A played curse that's still doing something (not cleared, not expired, not fizzled). */
export function isLive(curse: ActiveCurse, now = Date.now()): boolean {
  return curse.state?.fizzled !== true && curseInEffect(curse, now)
}

export async function loadGameSize(admin: SupabaseClient, gameId: string): Promise<HideAndSeekGameSize> {
  const { data } = await admin.from('hide_and_seek_game_state').select('game_size').eq('game_id', gameId).single()
  return (data?.game_size ?? 'large') as HideAndSeekGameSize
}

export async function loadRoundCurses(admin: SupabaseClient, roundId: string): Promise<ActiveCurse[]> {
  const { data } = await admin
    .from('hide_and_seek_active_curses')
    .select('*')
    .eq('round_id', roundId)
    .order('played_at')
  return (data ?? []) as ActiveCurse[]
}

export async function loadRoundQuestions(admin: SupabaseClient, roundId: string): Promise<QuestionRow[]> {
  const { data } = await admin
    .from('hide_and_seek_questions')
    .select('*')
    .eq('round_id', roundId)
    .order('asked_at')
  return (data ?? []) as QuestionRow[]
}

export async function loadHand(admin: SupabaseClient, roundId: string, teamId: string): Promise<HandCardRow[]> {
  const { data } = await admin
    .from('hide_and_seek_hand_cards')
    .select('*')
    .eq('round_id', roundId)
    .eq('team_id', teamId)
    .eq('status', 'held')
    .order('drawn_at')
  return (data ?? []) as HandCardRow[]
}

export async function updateCurse(
  admin: SupabaseClient,
  curseId: string,
  fields: { state?: Record<string, unknown>; cleared_at?: string | null; expires_at?: string | null },
) {
  const { error } = await admin.from('hide_and_seek_active_curses').update(fields).eq('id', curseId)
  if (error) throw new HttpError(500, error.message)
}

export function handLimitFor(handLimit: number, round: HideAndSeekRound, curses: ActiveCurse[]): number {
  return effectiveHandLimit(handLimit, round.extra_hand_limit, curses)
}

// --- Drawing -------------------------------------------------------------------

// Removes one occurrence of each key in `remove` from `keys` (multiset
// difference -- a card with copies: 25 and three in hand leaves 22).
function withoutKeys(keys: string[], remove: string[]): string[] {
  const counts = new Map<string, number>()
  for (const key of remove) counts.set(key, (counts.get(key) ?? 0) + 1)
  return keys.filter((key) => {
    const n = counts.get(key) ?? 0
    if (n === 0) return true
    counts.set(key, n - 1)
    return false
  })
}

/**
 * Takes `count` keys off the top of the round's draw pile. When it runs dry,
 * every card not in the hiders' hand (and not removed by Five-Minute King) is
 * shuffled back in.
 */
export async function drawKeys(admin: SupabaseClient, roundId: string, count: number): Promise<string[]> {
  if (count <= 0) return []
  const { data: deck } = await admin
    .from('hide_and_seek_decks')
    .select('draw_pile, removed_keys, game_id')
    .eq('round_id', roundId)
    .single()
  if (!deck) throw new HttpError(500, 'Deck not found.')

  const removed = new Set<string>(deck.removed_keys ?? [])
  let pile: string[] = deck.draw_pile ?? []
  let gameDeck: string[] | null = null
  const drawn: string[] = []
  for (let i = 0; i < count; i++) {
    if (pile.length === 0) {
      const { data: inHand } = await admin
        .from('hide_and_seek_hand_cards')
        .select('card_key')
        .eq('round_id', roundId)
        .in('status', ['offered', 'held'])
      const held = (inHand ?? []).map((c) => c.card_key as string)
      gameDeck ??= await loadDeckKeys(admin, deck.game_id as string)
      pile = shuffle(withoutKeys(gameDeck.filter((k) => !removed.has(k)), [...held, ...drawn]))
      if (pile.length === 0) break
    }
    drawn.push(pile[0])
    pile = pile.slice(1)
  }

  const { error } = await admin.from('hide_and_seek_decks').update({ draw_pile: pile }).eq('round_id', roundId)
  if (error) throw new HttpError(500, error.message)
  return drawn
}

/** The hand-card columns that snapshot a resolved card. */
export function handCardFields(card: ResolvedCard) {
  return {
    card_key: card.key,
    card_type: card.cardType,
    name: card.name,
    description: card.description,
    casting_cost: card.castingCost,
    notes: card.notes,
    clear_mode: card.clear,
    blocks_questions: card.blocksQuestions,
    hidden_from_seekers: card.hiddenFromSeekers,
    duration_minutes: card.durationMinutes,
    benchmark_label: card.benchmarkLabel,
    cost: card.cost,
    effect: card.effect,
    bonus_minutes: card.bonusMinutes,
  }
}

/**
 * Puts `keys` in front of the hiders as a pending "keep K" choice (resolved
 * by hide-and-seek-keep-curses, which also enforces the hand limit). Returns
 * null when nothing resolvable was drawn.
 */
export async function createOffer(
  admin: SupabaseClient,
  params: {
    gameId: string
    round: HideAndSeekRound
    keys: string[]
    keepCount: number
    questionId: string | null
    size: HideAndSeekGameSize
  },
) {
  // A key can go missing if a content file was edited mid-round -- skip it.
  const cards = params.keys.map((key) => resolveCard(key, params.size)).filter((c): c is ResolvedCard => c !== null)
  if (cards.length === 0) return null

  const { data: offer, error } = await admin
    .from('hide_and_seek_curse_offers')
    .insert({
      game_id: params.gameId,
      round_id: params.round.id,
      team_id: params.round.hider_team_id,
      question_id: params.questionId,
      keep_count: Math.min(params.keepCount, cards.length),
    })
    .select()
    .single()
  if (error) throw new HttpError(500, error.message)

  const { error: cardsError } = await admin.from('hide_and_seek_hand_cards').insert(
    cards.map((card) => ({
      game_id: params.gameId,
      round_id: params.round.id,
      team_id: params.round.hider_team_id,
      status: 'offered',
      offer_id: offer.id,
      ...handCardFields(card),
    })),
  )
  if (cardsError) throw new HttpError(500, cardsError.message)
  return offer
}

/** Draw `count` and offer them with "keep `keepCount`". */
export async function drawIntoOffer(
  admin: SupabaseClient,
  params: {
    gameId: string
    round: HideAndSeekRound
    count: number
    keepCount: number
    questionId: string | null
    size: HideAndSeekGameSize
  },
) {
  const keys = await drawKeys(admin, params.round.id, params.count)
  return createOffer(admin, { ...params, keys })
}

// --- Questions -----------------------------------------------------------------

/** Every question key this round has used up: asked, or randomized away from. */
export function usedQuestionKeys(questions: QuestionRow[]): Set<string> {
  const keys = new Set<string>()
  for (const q of questions) {
    keys.add(q.question_key)
    if (q.randomized_from_key) keys.add(q.randomized_from_key)
  }
  return keys
}

/** Keys Drained Brain has taken off the table this round. */
export function bannedQuestionKeys(curses: ActiveCurse[]): Set<string> {
  const keys = new Set<string>()
  for (const c of curses) {
    if (c.effect.kind === 'ban_questions' && c.state?.fizzled !== true) {
      for (const key of (c.state?.banned_keys as string[] | undefined) ?? []) keys.add(key)
    }
  }
  return keys
}

/** The categories this game size offers, in bank order. */
export function categoriesForSize(size: HideAndSeekGameSize): string[] {
  return [...new Set(questionsForSize(size).map((q) => q.category))]
}

/**
 * A random question the seekers haven't used and could ask without typing
 * anything -- from `preferCategory` if one's left there.
 */
export function pickRandomQuestion(
  size: HideAndSeekGameSize,
  exclude: Set<string>,
  preferCategory: string,
): HideAndSeekQuestion | null {
  const pool = questionsForSize(size).filter((q) => !q.input && !exclude.has(q.id))
  const same = pool.filter((q) => q.category === preferCategory)
  const from = same.length > 0 ? same : pool
  return from.length > 0 ? from[Math.floor(Math.random() * from.length)] : null
}

/** The column changes that turn a pending question into `next`. */
export function randomizedFields(row: QuestionRow, next: HideAndSeekQuestion) {
  return {
    question_key: next.id,
    category: next.category,
    prompt: next.prompt,
    answer_options: next.answers ?? null,
    draw_count: next.cost.draw,
    keep_count: next.cost.keep,
    randomized_from_key: row.randomized_from_key ?? row.question_key,
  }
}

export function vetoedFields() {
  return { vetoed: true, answer: null, answered_at: new Date().toISOString() }
}

export interface AskInput {
  round: HideAndSeekRound
  question: HideAndSeekQuestion
  curses: ActiveCurse[]
  roundQuestions: QuestionRow[]
  location: { lat: number; lng: number } | null
  confirmations: Set<string>
}

/** Every curse rule that can stop the seekers asking this question right now. Throws on the first. */
export function checkAsk({ round, question, curses, roundQuestions, location, confirmations }: AskInput) {
  if (round.hiders_moving_since) {
    throw new HttpError(400, "The hiders are moving to a new zone -- stay where you are until they've set it.")
  }
  if (usedQuestionKeys(roundQuestions).has(question.id)) {
    throw new HttpError(409, 'That question was already asked this round.')
  }

  const now = Date.now()
  for (const curse of curses) {
    if (!isLive(curse, now)) continue
    if (curse.blocks_questions) {
      throw new HttpError(400, `You're cursed: ${curse.name}. Clear it before asking another question.`)
    }
    switch (curse.effect.kind) {
      case 'ban_questions':
        if (((curse.state.banned_keys as string[] | undefined) ?? []).includes(question.id)) {
          throw new HttpError(400, `${curse.name} took that question off the table for this round.`)
        }
        break
      case 'disable_category':
        if (curse.state.category === question.category) {
          throw new HttpError(400, `${curse.name}: ${question.category} questions are off until the next question is asked.`)
        }
        break
      case 'no_questions_on_transit':
        if (!confirmations.has('not_on_transit')) {
          throw new HttpError(400, `${curse.name}: confirm you're not on transit or in a station.`)
        }
        break
      case 'next_questions':
        if (curse.effect.modifier === 'on_moving_transit' && !confirmations.has('on_moving_transit')) {
          throw new HttpError(400, `${curse.name}: confirm you're on moving transit.`)
        }
        break
      case 'question_exclusion': {
        if (!location) {
          throw new HttpError(400, `${curse.name} is up -- turn on location so the app can check where you're asking from.`)
        }
        const radiusMeters = (curse.effect.radiusMiles as number) * KM_PER_MILE * 1000
        const tooClose = roundQuestions.some(
          (q) =>
            q.asked_at >= curse.played_at &&
            q.asked_from_lat !== null &&
            q.asked_from_lng !== null &&
            haversineDistanceMeters(location.lat, location.lng, q.asked_from_lat, q.asked_from_lng) < radiusMeters,
        )
        if (tooClose) {
          throw new HttpError(400, `${curse.name}: you already asked within ${curse.effect.radiusMiles} mi of here. Move out of that circle first.`)
        }
        break
      }
    }
  }
}

/**
 * Applies every curse that reacts to a question being asked, then saves the
 * question. Order: a Gilded Inquiry trap, then the next-N-questions curses
 * (Void's veto roll, Chasm's randomize roll, Overflowing Chalice, counters),
 * then a free question, then a Soothsayer prediction, then Spotty Memory's
 * re-roll. Returns the saved question.
 *
 * Notes are on the question, which both teams read, so a curse hidden from
 * the seekers never writes one. The hiders see its result in their reward.
 */
export async function afterAsk(
  admin: SupabaseClient,
  params: { gameId: string; round: HideAndSeekRound; size: HideAndSeekGameSize; row: QuestionRow; curses: ActiveCurse[] },
): Promise<QuestionRow> {
  const { gameId, round, size, curses } = params
  const askedKey = params.row.question_key
  let row = params.row
  const notes: string[] = []
  let update: Partial<QuestionRow> = {}
  let vetoed = false
  const now = Date.now()
  const nowIso = new Date(now).toISOString()

  // 1. Gilded Inquiry: the hiders' secret trap question.
  const { data: traps } = await admin
    .from('hide_and_seek_hider_picks')
    .select('id, active_curse_id')
    .eq('round_id', round.id)
    .eq('kind', 'trap')
    .eq('question_key', askedKey)
    .is('resolved_at', null)
  for (const trap of traps ?? []) {
    const curse = curses.find((c) => c.id === trap.active_curse_id)
    await admin.from('hide_and_seek_hider_picks').update({ resolved_at: nowIso }).eq('id', trap.id)
    if (!curse || curse.cleared_at || curse.state?.fizzled === true) continue
    const reward = Number(curse.effect.reward ?? 3)
    vetoed = true
    update = { ...update, ...vetoedFields() }
    // The trap is no secret once it springs -- but what it pays the hiders is.
    notes.push(`${curse.name}: the hiders trapped this question -- vetoed.`)
    await updateCurse(admin, curse.id, { cleared_at: nowIso, state: { ...curse.state, triggered_by: askedKey } })
    await drawIntoOffer(admin, { gameId, round, count: reward, keepCount: reward, questionId: row.id, size })
  }

  // 2. Curses that count the seekers' next N questions.
  for (const curse of curses) {
    if (curse.effect.kind !== 'next_questions' || !isLive(curse, now)) continue
    const remaining = Number(curse.state.remaining ?? 0)
    if (remaining <= 0) continue
    const state: Record<string, unknown> = { ...curse.state, remaining: remaining - 1 }
    const note = (text: string) => {
      if (!curse.hidden_from_seekers) notes.push(text)
    }

    switch (curse.effect.modifier) {
      case 'veto_chance': {
        if (vetoed) break
        const roll = rollD6()
        if (rollHits(roll)) {
          vetoed = true
          update = { ...update, ...vetoedFields() }
          note(`${curse.name}: rolled ${roll} -- vetoed.`)
        } else {
          note(`${curse.name}: rolled ${roll} -- the question stands.`)
        }
        break
      }
      case 'randomize_chance': {
        if (vetoed) break
        const roll = rollD6()
        if (!rollHits(roll)) {
          note(`${curse.name}: rolled ${roll} -- the question stands.`)
          break
        }
        const { data: asked } = await admin.from('hide_and_seek_questions').select('*').eq('round_id', round.id)
        const exclude = new Set([...usedQuestionKeys((asked ?? []) as QuestionRow[]), ...bannedQuestionKeys(curses)])
        const next = pickRandomQuestion(size, exclude, row.category)
        if (next) {
          update = { ...update, ...randomizedFields(row, next) }
          row = { ...row, ...randomizedFields(row, next) }
          note(`${curse.name}: rolled ${roll} -- randomized from “${params.row.prompt}”.`)
        } else {
          note(`${curse.name}: rolled ${roll}, but there was no question left to swap in.`)
        }
        break
      }
      case 'extra_draw':
        update.draw_bonus = (update.draw_bonus ?? row.draw_bonus) + 1
        note(`${curse.name}: the hiders draw one extra card.`)
        break
      case 'on_moving_transit':
        note(`${curse.name}: asked on moving transit.`)
        break
      case 'may_lie':
        note(`${curse.name}: the hiders may lie on one of these questions.`)
        break
    }

    await updateCurse(admin, curse.id, { state, cleared_at: remaining - 1 <= 0 ? nowIso : null })
  }

  // 3. "The seekers' next question is free" -- carried over past a veto, since
  // a vetoed question pays nothing anyway.
  if (!vetoed && round.free_questions > 0) {
    const { data: spent } = await admin
      .from('hide_and_seek_rounds')
      .update({ free_questions: round.free_questions - 1 })
      .eq('id', round.id)
      .eq('free_questions', round.free_questions)
      .select('id')
      .maybeSingle()
    // No note: the hiders' log marks it free.
    if (spent) update.is_free = true
  }

  // 4. Soothsayer: compare against the hiders' open prediction.
  const { data: predictions } = await admin
    .from('hide_and_seek_hider_picks')
    .select('id, question_key, active_curse_id')
    .eq('round_id', round.id)
    .eq('kind', 'prediction')
    .is('resolved_at', null)
  for (const prediction of predictions ?? []) {
    await admin.from('hide_and_seek_hider_picks').update({ resolved_at: nowIso }).eq('id', prediction.id)
    const curse = curses.find((c) => c.id === prediction.active_curse_id)
    if (!curse || vetoed) continue
    const right = prediction.question_key === askedKey
    update.reward_multiplier = right ? 3 : 0
    if (!curse.hidden_from_seekers) {
      notes.push(`${curse.name}: the hiders predicted ${right ? 'this question -- triple reward' : 'a different question -- no reward'}.`)
    }
  }

  // 5. Spotty Memory: a new category is off after every question.
  const categories = categoriesForSize(size)
  for (const curse of curses) {
    if (curse.effect.kind !== 'disable_category' || !isLive(curse, now)) continue
    const roll = rollD6()
    await updateCurse(admin, curse.id, {
      state: { ...curse.state, roll, category: categories[(roll - 1) % categories.length] },
    })
  }

  if (notes.length === 0 && Object.keys(update).length === 0) return row
  const { data: saved, error } = await admin
    .from('hide_and_seek_questions')
    .update({ ...update, notes: [...(row.notes ?? []), ...notes] })
    .eq('id', row.id)
    .select()
    .single()
  if (error) throw new HttpError(500, error.message)
  return saved as QuestionRow
}

/** What answering this question pays the hiders, after every card that changes it. */
export function answerReward(
  round: HideAndSeekRound,
  question: QuestionRow,
  curses: ActiveCurse[],
): { draw: number; keep: number; reason: string | null } {
  if (question.is_free) return { draw: 0, keep: 0, reason: 'This question was free.' }
  if (round.draws_blocked) return { draw: 0, keep: 0, reason: "You can't draw any more cards this round." }
  const draw = (question.draw_count + question.draw_bonus) * question.reward_multiplier
  if (draw <= 0) return { draw: 0, keep: 0, reason: 'Your prediction was wrong -- no reward.' }
  const keepAll = curses.some((c) => c.effect.kind === 'keep_all_draws' && isLive(c))
  const keep = keepAll ? draw : Math.min(draw, question.keep_count * question.reward_multiplier)
  return { draw, keep, reason: null }
}
