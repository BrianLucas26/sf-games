import { corsHeaders } from '../_shared/cors.ts'
import { json } from '../_shared/response.ts'
import { createServiceRoleClient } from '../_shared/supabaseAdmin.ts'
import { getRequestUser } from '../_shared/getRequestUser.ts'
import { checkRateLimit } from '../_shared/rateLimit.ts'
import {
  HttpError,
  loadRoundContext,
  readBody,
  requireActiveRound,
  requireRole,
  requireSeekingStarted,
  shuffle,
  type HideAndSeekRound,
} from '../_shared/hideAndSeek.ts'
import {
  bannedQuestionKeys,
  categoriesForSize,
  drawIntoOffer,
  handCardFields,
  loadGameSize,
  loadHand,
  loadRoundCurses,
  loadRoundQuestions,
  pickRandomQuestion,
  randomizedFields,
  usedQuestionKeys,
  vetoedFields,
  type HandCardRow,
} from '../_shared/hideAndSeekCards.ts'
import { SMALLEST_TIME_BONUS_ID, type ResolvedCard } from '../../../content/hide-and-seek/deck.ts'
import { questionsForSize } from '../../../content/hide-and-seek/questions.ts'
import { describeDiscard, rollD6, type DiscardFilter, type HideAndSeekGameSize } from '../../../content/hide-and-seek/rules.ts'

const MAX_BENCHMARK_LENGTH = 60

interface PlayBody {
  game_id: string
  card_id: string
  // Cards from hand paying a discard cost (or Discard N, Draw M).
  discard_card_ids: string[]
  benchmark_value: string
  // The hiders confirm an `external` casting cost was done.
  cost_confirmed: boolean
  // Drained Brain's banned questions, Gilded Inquiry's trap question.
  question_keys: string[]
  // Duplicate's target.
  target_card_id: string
}

function matchesFilter(card: HandCardRow, of: DiscardFilter): boolean {
  switch (of) {
    case 'any':
      return true
    case 'curse':
    case 'powerup':
    case 'time_bonus':
      return card.card_type === of
    case 'smallest_time_bonus':
      return card.card_key === SMALLEST_TIME_BONUS_ID
    case 'veto':
    case 'randomize':
      return card.card_type === 'powerup' && card.effect?.kind === of
  }
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// Hiders play a card from their hand.
//
// CURSES: the casting cost is paid here (content/hide-and-seek/rules.ts,
// CastingCost). Discards are checked against the real hand, dice are rolled
// by the app, and "free question" / "stop drawing" / "shrink zone" costs
// change the round. An `external` cost (a photo, a distance, a physical task)
// is one the app can't see, so the hiders confirm it (cost_confirmed). Then
// the curse becomes a public hide_and_seek_active_curses row carrying its
// effect and starting state -- the ask/answer functions and
// hide-and-seek-card-action read those to make the effect happen.
//
// POWER-UPS: carried out on the spot (veto/randomize the pending question,
// discard & draw, expand, duplicate, move).
//
// TIME BONUSES can't be played; they count when the round ends.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const user = await getRequestUser(req)
    if (!user) return json({ error: 'Sign in (anonymously) first.' }, 401)

    const admin = createServiceRoleClient()
    if (!(await checkRateLimit(admin, `user:${user.id}`, 'hide-and-seek-play-card', 20))) {
      return json({ error: 'Too many requests -- slow down.' }, 429)
    }

    const body = await readBody<PlayBody>(req)
    const { game_id, card_id } = body
    if (!game_id || !card_id) return json({ error: 'game_id and card_id are required.' }, 400)

    const ctx = await loadRoundContext(admin, game_id, user.id)
    requireRole(ctx, 'hider')
    requireActiveRound(ctx.round)

    const size = await loadGameSize(admin, game_id)
    const hand = await loadHand(admin, ctx.round.id, ctx.player.team_id)
    const card = hand.find((c) => c.id === card_id)
    if (!card) return json({ error: "That card isn't in your hand." }, 404)
    const otherHeld = hand.filter((c) => c.id !== card_id)

    if (card.card_type === 'time_bonus') {
      return json({ error: "Time bonuses can't be played -- keep them in your hand until the round ends." }, 400)
    }
    if (card.card_type === 'powerup') {
      return json(await playPowerup(admin, { gameId: game_id, round: ctx.round, size, card, otherHeld, body }))
    }
    return json(await playCurse(admin, { gameId: game_id, round: ctx.round, playerId: ctx.player.id, size, card, otherHeld, body }))
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    return json({ error: err instanceof Error ? err.message : 'Unexpected error' }, 500)
  }
})

type Admin = ReturnType<typeof createServiceRoleClient>

// Flips a still-held card to `status` -- the atomic guard against a double-tap.
async function spendCard(admin: Admin, cardId: string, status: 'played' | 'discarded') {
  const { data } = await admin
    .from('hide_and_seek_hand_cards')
    .update({ status })
    .eq('id', cardId)
    .eq('status', 'held')
    .select('id')
    .maybeSingle()
  if (!data) throw new HttpError(409, 'That card was already played.')
}

async function discardCards(admin: Admin, ids: string[]) {
  if (ids.length === 0) return
  const { error } = await admin.from('hide_and_seek_hand_cards').update({ status: 'discarded' }).in('id', ids)
  if (error) throw new HttpError(500, error.message)
}

async function updateRound(admin: Admin, roundId: string, fields: Record<string, unknown>) {
  if (Object.keys(fields).length === 0) return
  const { error } = await admin.from('hide_and_seek_rounds').update(fields).eq('id', roundId)
  if (error) throw new HttpError(500, error.message)
}

function uniqueIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string'))] : []
}

// --- Curses ------------------------------------------------------------------------

async function playCurse(admin: Admin, params: {
  gameId: string
  round: HideAndSeekRound
  playerId: string
  size: HideAndSeekGameSize
  card: HandCardRow
  otherHeld: HandCardRow[]
  body: Partial<PlayBody>
}) {
  const { gameId, round, playerId, size, card, otherHeld, body } = params
  const cost = card.cost ?? { kind: 'external' }
  const effect = card.effect ?? { kind: 'none' }
  const discardIds = uniqueIds(body.discard_card_ids)
  const benchmarkValue = typeof body.benchmark_value === 'string' ? body.benchmark_value.trim() : ''

  if (card.benchmark_label && !benchmarkValue) {
    throw new HttpError(400, `Enter the ${card.benchmark_label} before casting this curse.`)
  }
  if (benchmarkValue.length > MAX_BENCHMARK_LENGTH) {
    throw new HttpError(400, `Keep that under ${MAX_BENCHMARK_LENGTH} characters.`)
  }

  // --- Validate the cost (nothing is spent until everything checks out). ---
  let toDiscard: string[] = []
  const roundFields: Record<string, unknown> = {}
  switch (cost.kind) {
    case 'none':
    case 'roll':
      break
    case 'external':
      if (body.cost_confirmed !== true) throw new HttpError(400, 'Confirm you paid the casting cost first.')
      break
    case 'discard': {
      const count = Number(cost.count)
      const of = cost.of as DiscardFilter
      const eligible = otherHeld.filter((c) => matchesFilter(c, of))
      if (eligible.length < count) {
        throw new HttpError(400, `${describeDiscard(count, of)} to cast this -- you only hold ${eligible.length}.`)
      }
      if (discardIds.length !== count || !discardIds.every((id) => eligible.some((c) => c.id === id))) {
        throw new HttpError(400, `Choose exactly ${count} to discard: ${describeDiscard(count, of).toLowerCase()}.`)
      }
      toDiscard = discardIds
      break
    }
    case 'discard_hand':
      toDiscard = otherHeld.map((c) => c.id)
      break
    case 'discard_bonus_minutes': {
      const minutes = Number(cost.minutes)
      const chosen = otherHeld.filter((c) => c.card_type === 'time_bonus' && discardIds.includes(c.id))
      if (chosen.length !== discardIds.length) throw new HttpError(400, 'Only time bonuses can pay this cost.')
      const total = chosen.reduce((sum, c) => sum + (c.bonus_minutes ?? 0), 0)
      if (total < minutes) throw new HttpError(400, `Discard time bonuses worth at least ${minutes} minutes (you picked ${total}).`)
      // Whole cards only, but no card that isn't needed to reach the total.
      const smallest = Math.min(...chosen.map((c) => c.bonus_minutes ?? 0))
      if (total - smallest >= minutes) throw new HttpError(400, `You picked more time bonuses than this costs -- ${minutes} minutes is enough.`)
      toDiscard = discardIds
      break
    }
    case 'free_question':
      roundFields.free_questions = round.free_questions + 1
      break
    case 'stop_drawing':
      roundFields.draws_blocked = true
      break
    case 'shrink_zone':
      roundFields.zone_factor = round.zone_factor * Number(cost.factor)
      break
    default:
      throw new HttpError(500, `Unknown casting cost: ${cost.kind}`)
  }

  // --- Validate the choices the effect needs. ---
  const roundQuestions = await loadRoundQuestions(admin, round.id)
  const used = usedQuestionKeys(roundQuestions)
  const bank = questionsForSize(size)
  const questionKeys = uniqueIds(body.question_keys)
  const pending = roundQuestions.find((q) => !q.answered_at)

  if (effect.kind === 'ban_questions') {
    const count = Number(effect.count)
    const picked = questionKeys.map((key) => bank.find((q) => q.id === key))
    if (picked.length !== count || picked.some((q) => !q)) throw new HttpError(400, `Pick ${count} questions to ban.`)
    if (new Set(picked.map((q) => q!.category)).size !== count) {
      throw new HttpError(400, `The ${count} questions must all be from different categories.`)
    }
    if (questionKeys.some((key) => used.has(key))) throw new HttpError(400, "You can't ban a question that's already been asked.")
    if (pending && questionKeys.includes(pending.question_key)) {
      throw new HttpError(400, "You can't ban the question waiting for your answer.")
    }
  }
  if (effect.kind === 'trap_question') {
    if (questionKeys.length !== 1 || !bank.some((q) => q.id === questionKeys[0])) {
      throw new HttpError(400, 'Pick one question to set your trap on.')
    }
    if (used.has(questionKeys[0])) throw new HttpError(400, 'Pick a question the seekers haven’t asked yet.')
  }

  // --- Pay. ---
  await spendCard(admin, card.id, 'played')
  await discardCards(admin, toDiscard)

  const now = new Date()
  const nowIso = now.toISOString()
  const base = {
    game_id: gameId,
    round_id: round.id,
    curse_key: card.card_key,
    name: card.name,
    description: card.description,
    casting_cost: card.casting_cost ?? '',
    notes: card.notes,
    clear_mode: card.clear_mode ?? 'round',
    blocks_questions: card.blocks_questions,
    hidden_from_seekers: card.hidden_from_seekers,
    duration_minutes: card.duration_minutes,
    benchmark_value: benchmarkValue || null,
    played_by_player_id: playerId,
    played_at: nowIso,
    effect,
  }

  // A die-roll cost can fizzle: the card is spent, but nothing happens.
  const roll = cost.kind === 'roll' ? rollD6() : null
  if (roll !== null && (cost.fizzleOn as number[]).includes(roll)) {
    const { data: fizzled, error } = await admin
      .from('hide_and_seek_active_curses')
      .insert({ ...base, state: { roll, fizzled: true }, cleared_at: nowIso })
      .select()
      .single()
    if (error) throw new HttpError(500, error.message)
    return { curse: fizzled, roll, fizzled: true, discarded: toDiscard.length }
  }

  // --- The effect's starting state and any immediate change it makes. ---
  let state: Record<string, unknown> = roll !== null ? { roll } : {}
  let expiresAt: string | null = null
  let clearedAt: string | null = null
  const timed = card.clear_mode === 'timer' || card.clear_mode === 'deadline'
  if (timed && card.duration_minutes) {
    expiresAt = new Date(now.getTime() + card.duration_minutes * 60_000).toISOString()
  }

  switch (effect.kind) {
    case 'ban_questions':
      state = { ...state, banned_keys: questionKeys }
      break
    case 'disable_category': {
      const categories = categoriesForSize(size)
      const categoryRoll = rollD6()
      state = { ...state, roll: categoryRoll, category: categories[(categoryRoll - 1) % categories.length] }
      break
    }
    case 'next_questions':
      state = { ...state, remaining: Number(effect.count) }
      break
    case 'penalty_bonus':
      state = { ...state, claimed: false }
      break
    case 'guess_or_freeze':
      state = { ...state, stage: 'guessing' }
      expiresAt = new Date(now.getTime() + Number(effect.guessMinutes) * 60_000).toISOString()
      break
    case 'sniper':
      state = { ...state, stage: 'window' }
      expiresAt = new Date(now.getTime() + Number(effect.windowSeconds) * 1000).toISOString()
      break
    case 'search_deck':
    case 'rearrange_deck':
      // Stays up until the hiders finish it in hide-and-seek-card-action.
      state = { ...state, pending: true }
      break
    case 'remove_smallest_bonuses': {
      const { data: deck } = await admin
        .from('hide_and_seek_decks')
        .select('draw_pile, removed_keys')
        .eq('round_id', round.id)
        .single()
      const pile: string[] = deck?.draw_pile ?? []
      const kept = pile.filter((key) => key !== SMALLEST_TIME_BONUS_ID)
      await admin
        .from('hide_and_seek_decks')
        .update({
          draw_pile: shuffle(kept),
          removed_keys: [...new Set([...(deck?.removed_keys ?? []), SMALLEST_TIME_BONUS_ID])],
        })
        .eq('round_id', round.id)
      state = { ...state, removed: pile.length - kept.length }
      clearedAt = nowIso
      break
    }
    case 'double_hide_time': {
      let end = now.getTime()
      if (round.found_claimed_at) end = Math.min(end, new Date(round.found_claimed_at).getTime())
      const seconds = Math.max(0, Math.floor((end - new Date(round.hiding_ends_at).getTime()) / 1000))
      roundFields.award_seconds = round.award_seconds + seconds
      state = { ...state, seconds }
      clearedAt = nowIso
      break
    }
    case 'zone_multiplier':
      roundFields.zone_factor = Number(roundFields.zone_factor ?? round.zone_factor) * Number(effect.factor)
      break
  }

  await updateRound(admin, round.id, roundFields)

  const { data: active, error } = await admin
    .from('hide_and_seek_active_curses')
    .insert({ ...base, state, expires_at: expiresAt, cleared_at: clearedAt })
    .select()
    .single()
  if (error) throw new HttpError(500, error.message)

  if (effect.kind === 'trap_question') {
    const { error: pickError } = await admin.from('hide_and_seek_hider_picks').insert({
      game_id: gameId,
      round_id: round.id,
      team_id: round.hider_team_id,
      active_curse_id: active.id,
      kind: 'trap',
      question_key: questionKeys[0],
    })
    if (pickError) throw new HttpError(500, pickError.message)
  }

  return { curse: active, roll, fizzled: false, discarded: toDiscard.length }
}

// --- Power-ups -----------------------------------------------------------------------

async function playPowerup(admin: Admin, params: {
  gameId: string
  round: HideAndSeekRound
  size: HideAndSeekGameSize
  card: HandCardRow
  otherHeld: HandCardRow[]
  body: Partial<PlayBody>
}) {
  const { gameId, round, size, card, otherHeld, body } = params
  const action = card.effect ?? { kind: 'none' }

  switch (action.kind) {
    case 'veto':
    case 'randomize': {
      const roundQuestions = await loadRoundQuestions(admin, round.id)
      const pending = roundQuestions.find((q) => !q.answered_at)
      if (!pending) throw new HttpError(400, `Play ${card.name} while a question is waiting for your answer.`)

      let fields: Record<string, unknown>
      if (action.kind === 'veto') {
        fields = { ...vetoedFields(), notes: [...pending.notes, `The hiders played ${card.name}: no answer, no reward.`] }
      } else {
        const curses = await loadRoundCurses(admin, round.id)
        const exclude = new Set([...usedQuestionKeys(roundQuestions), ...bannedQuestionKeys(curses)])
        const next = pickRandomQuestion(size, exclude, pending.category)
        if (!next) throw new HttpError(400, 'There are no unasked questions left to swap in.')
        fields = {
          ...randomizedFields(pending, next),
          notes: [...pending.notes, `The hiders played ${card.name}: swapped from “${pending.prompt}”.`],
        }
      }

      await spendCard(admin, card.id, 'played')
      const { data: question } = await admin
        .from('hide_and_seek_questions')
        .update(fields)
        .eq('id', pending.id)
        .is('answered_at', null)
        .select()
        .maybeSingle()
      if (!question) throw new HttpError(409, 'That question was answered first.')
      return { question }
    }

    case 'discard_draw':
    case 'draw_expand': {
      if (round.draws_blocked) throw new HttpError(400, "You can't draw any more cards this round.")
      const discardCount = action.kind === 'discard_draw' ? Number(action.discard) : 0
      const drawCount = action.kind === 'discard_draw' ? Number(action.draw) : 1
      const discardIds = uniqueIds(body.discard_card_ids)
      if (discardIds.length !== discardCount || !discardIds.every((id) => otherHeld.some((c) => c.id === id))) {
        throw new HttpError(
          400,
          otherHeld.length < discardCount
            ? `You need ${plural(discardCount, 'other card')} in hand to play this.`
            : `Choose exactly ${plural(discardCount, 'card')} to discard.`,
        )
      }

      await spendCard(admin, card.id, 'played')
      await discardCards(admin, discardIds)
      if (action.kind === 'draw_expand') {
        await updateRound(admin, round.id, { extra_hand_limit: round.extra_hand_limit + 1 })
      }
      const offer = await drawIntoOffer(admin, {
        gameId,
        round,
        count: drawCount,
        keepCount: drawCount,
        questionId: null,
        size,
      })
      return { offer }
    }

    case 'duplicate': {
      const target = otherHeld.find((c) => c.id === body.target_card_id)
      if (!target) throw new HttpError(400, 'Pick another card in your hand to copy.')
      const copy = handCardFields({
        key: target.card_key,
        cardType: target.card_type,
        name: target.name,
        description: target.description,
        castingCost: target.casting_cost,
        notes: target.notes,
        clear: target.clear_mode,
        blocksQuestions: target.blocks_questions,
        hiddenFromSeekers: target.hidden_from_seekers,
        durationMinutes: target.duration_minutes,
        benchmarkLabel: target.benchmark_label,
        cost: target.cost,
        effect: target.effect,
        bonusMinutes: target.bonus_minutes,
      } as ResolvedCard)
      // Stays in hand -- it IS the copied card now.
      const { data: duplicated } = await admin
        .from('hide_and_seek_hand_cards')
        .update(copy)
        .eq('id', card.id)
        .eq('status', 'held')
        .select()
        .maybeSingle()
      if (!duplicated) throw new HttpError(409, 'That card was already played.')
      return { card: duplicated }
    }

    case 'move': {
      requireSeekingStarted(round)
      if (round.hiders_moving_since) throw new HttpError(400, "You're already moving -- set your new zone first.")
      await spendCard(admin, card.id, 'played')
      await updateRound(admin, round.id, { hiders_moving_since: new Date().toISOString() })
      await admin.from('hide_and_seek_hiding_zones').delete().eq('round_id', round.id)
      return { moving: true }
    }

    default:
      throw new HttpError(500, `Unknown power-up: ${action.kind}`)
  }
}
