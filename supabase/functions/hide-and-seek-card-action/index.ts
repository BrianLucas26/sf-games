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
} from '../_shared/hideAndSeek.ts'
import {
  createOffer,
  drawIntoOffer,
  isLive,
  loadGameSize,
  loadRoundCurses,
  loadRoundQuestions,
  updateCurse,
  usedQuestionKeys,
} from '../_shared/hideAndSeekCards.ts'
import { resolveCard } from '../../../content/hide-and-seek/deck.ts'
import { questionsForSize } from '../../../content/hide-and-seek/questions.ts'

// Ends a curse that was waiting on the hiders (Prophet, Empty Mind). The
// conditional update is the double-tap guard: only one call gets to act.
async function finishPending(
  admin: ReturnType<typeof createServiceRoleClient>,
  curseId: string,
  state: Record<string, unknown>,
  nowIso: string,
) {
  const { data } = await admin
    .from('hide_and_seek_active_curses')
    .update({ state: { ...state, pending: false }, cleared_at: nowIso })
    .eq('id', curseId)
    .is('cleared_at', null)
    .select('id')
    .maybeSingle()
  if (!data) throw new HttpError(409, "You've already done that.")
}

type CardAction ='deck_peek' | 'rearrange' | 'search' | 'predict' | 'long_shot' | 'claim_penalty' | 'sniper_reward'

interface ActionBody {
  game_id: string
  action: CardAction
  active_curse_id: string
  // rearrange: new order of the top cards, as indexes into what deck_peek returned.
  order: number[]
  // search: the card keys to take out of the deck.
  keys: string[]
  // predict: the question the hiders think comes next.
  question_key: string
  // long_shot: was the seekers' guess right?
  verdict: 'correct' | 'wrong'
}

// The hiders' follow-ups to curses they've already cast -- the parts of a
// curse that happen after it's played:
//   deck_peek / rearrange  Prophet: see the top cards, then put them back in a new order.
//   deck_peek / search     Empty Mind: see the draw pile, then take cards out of it.
//   predict                Soothsayer: guess the seekers' next question.
//   long_shot              Long Shot: the seekers' guess was right (curse ends) or
//                          wrong (they're frozen for the card's time).
//   claim_penalty          Egg Partner / Lemon Phylactery: the seekers broke the
//                          rule -- add the card's minutes to this round's time.
//   sniper_reward          Sniper: the window passed without a find -- draw & keep
//                          the reward, and the hand limit is gone.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const user = await getRequestUser(req)
    if (!user) return json({ error: 'Sign in (anonymously) first.' }, 401)

    const admin = createServiceRoleClient()
    if (!(await checkRateLimit(admin, `user:${user.id}`, 'hide-and-seek-card-action', 30))) {
      return json({ error: 'Too many requests -- slow down.' }, 429)
    }

    const body = await readBody<ActionBody>(req)
    const { game_id, action, active_curse_id } = body
    if (!game_id || !action || !active_curse_id) {
      return json({ error: 'game_id, action, and active_curse_id are required.' }, 400)
    }

    const ctx = await loadRoundContext(admin, game_id, user.id)
    requireRole(ctx, 'hider')
    requireActiveRound(ctx.round)

    const curses = await loadRoundCurses(admin, ctx.round.id)
    const curse = curses.find((c) => c.id === active_curse_id)
    if (!curse) return json({ error: 'Curse not found.' }, 404)
    if (curse.state?.fizzled === true) return json({ error: 'That curse fizzled.' }, 400)
    const size = await loadGameSize(admin, game_id)
    const now = new Date()
    const nowIso = now.toISOString()

    switch (action) {
      case 'deck_peek':
      case 'rearrange':
      case 'search': {
        const kind = curse.effect.kind
        if (kind !== 'rearrange_deck' && kind !== 'search_deck') return json({ error: "That curse doesn't touch the deck." }, 400)
        if (curse.state.pending !== true) return json({ error: "You've already done that." }, 409)

        const { data: deck } = await admin.from('hide_and_seek_decks').select('draw_pile').eq('round_id', ctx.round.id).single()
        const pile: string[] = deck?.draw_pile ?? []
        const count = Number(curse.effect.count)

        if (action === 'deck_peek') {
          const shown = kind === 'rearrange_deck' ? pile.slice(0, count) : pile
          return json({
            cards: shown.map((key, index) => {
              const card = resolveCard(key, size)
              return { index, key, name: card?.name ?? key, card_type: card?.cardType ?? null, description: card?.description ?? '' }
            }),
          })
        }

        if (action === 'rearrange') {
          if (kind !== 'rearrange_deck') return json({ error: 'Wrong action for this curse.' }, 400)
          const top = pile.slice(0, count)
          const order = Array.isArray(body.order) ? body.order : []
          const isPermutation =
            order.length === top.length && [...order].sort((a, b) => a - b).every((n, i) => n === i)
          if (!isPermutation) return json({ error: 'Send every top card exactly once.' }, 400)
          await finishPending(admin, curse.id, curse.state, nowIso)
          await admin
            .from('hide_and_seek_decks')
            .update({ draw_pile: [...order.map((i) => top[i]), ...pile.slice(count)] })
            .eq('round_id', ctx.round.id)
          return json({ ok: true })
        }

        // search
        if (kind !== 'search_deck') return json({ error: 'Wrong action for this curse.' }, 400)
        const keys = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string') : []
        const wanted = Math.min(count, pile.length)
        if (keys.length !== wanted) return json({ error: `Pick ${wanted} cards.` }, 400)
        const remaining = [...pile]
        for (const key of keys) {
          const i = remaining.indexOf(key)
          if (i === -1) return json({ error: "One of those cards isn't in the deck." }, 400)
          remaining.splice(i, 1)
        }
        await finishPending(admin, curse.id, curse.state, nowIso)
        await admin.from('hide_and_seek_decks').update({ draw_pile: remaining }).eq('round_id', ctx.round.id)
        // Into the hand through the normal keep step, so the hand limit applies.
        const offer = await createOffer(admin, {
          gameId: game_id,
          round: ctx.round,
          keys,
          keepCount: keys.length,
          questionId: null,
          size,
        })
        return json({ offer })
      }

      case 'predict': {
        if (curse.effect.kind !== 'predict_questions' || !isLive(curse)) {
          return json({ error: "That curse doesn't take predictions." }, 400)
        }
        const key = body.question_key
        if (!key || !questionsForSize(size).some((q) => q.id === key)) return json({ error: 'Unknown question.' }, 400)
        const used = usedQuestionKeys(await loadRoundQuestions(admin, ctx.round.id))
        if (used.has(key)) return json({ error: "That question's already been asked." }, 400)
        // One open prediction at a time -- a new one replaces the old.
        await admin
          .from('hide_and_seek_hider_picks')
          .delete()
          .eq('round_id', ctx.round.id)
          .eq('kind', 'prediction')
          .is('resolved_at', null)
        const { error } = await admin.from('hide_and_seek_hider_picks').insert({
          game_id,
          round_id: ctx.round.id,
          team_id: ctx.round.hider_team_id,
          active_curse_id: curse.id,
          kind: 'prediction',
          question_key: key,
        })
        if (error) return json({ error: error.message }, 500)
        return json({ ok: true })
      }

      case 'long_shot': {
        if (curse.effect.kind !== 'guess_or_freeze') return json({ error: 'Wrong action for this curse.' }, 400)
        if (curse.state.stage !== 'guessing' || !isLive(curse, now.getTime())) {
          return json({ error: "The seekers' guessing window is over." }, 400)
        }
        if (body.verdict === 'correct') {
          await updateCurse(admin, curse.id, { state: { ...curse.state, stage: 'correct' }, cleared_at: nowIso })
        } else if (body.verdict === 'wrong') {
          const freezeMinutes = curse.duration_minutes ?? 0
          await updateCurse(admin, curse.id, {
            state: { ...curse.state, stage: 'frozen' },
            expires_at: new Date(now.getTime() + freezeMinutes * 60_000).toISOString(),
          })
        } else {
          return json({ error: "verdict must be 'correct' or 'wrong'." }, 400)
        }
        return json({ ok: true })
      }

      case 'claim_penalty': {
        if (curse.effect.kind !== 'penalty_bonus') return json({ error: 'Wrong action for this curse.' }, 400)
        if (curse.state.claimed === true) return json({ error: 'You already claimed this bonus.' }, 409)
        const seconds = Math.round(Number(curse.effect.minutes) * 60)
        // Mark it claimed first -- the conditional update is the double-tap guard.
        const { data: claimed } = await admin
          .from('hide_and_seek_active_curses')
          .update({ state: { ...curse.state, claimed: true } })
          .eq('id', curse.id)
          .eq('state->>claimed', 'false')
          .select('id')
          .maybeSingle()
        if (!claimed) return json({ error: 'You already claimed this bonus.' }, 409)
        const { data: round } = await admin.from('hide_and_seek_rounds').select('award_seconds').eq('id', ctx.round.id).single()
        await admin
          .from('hide_and_seek_rounds')
          .update({ award_seconds: (round?.award_seconds ?? 0) + seconds })
          .eq('id', ctx.round.id)
        return json({ ok: true, seconds })
      }

      case 'sniper_reward': {
        if (curse.effect.kind !== 'sniper') return json({ error: 'Wrong action for this curse.' }, 400)
        if (curse.state.stage !== 'window') return json({ error: 'You already collected this.' }, 409)
        if (curse.expires_at && now < new Date(curse.expires_at)) {
          return json({ error: "The seekers' window isn't over yet." }, 400)
        }
        if (ctx.round.found_claimed_at) return json({ error: 'The seekers have claimed a find.' }, 400)
        const reward = Number(curse.effect.reward)
        const { data: collected } = await admin
          .from('hide_and_seek_active_curses')
          .update({ state: { ...curse.state, stage: 'rewarded', rewarded: true } })
          .eq('id', curse.id)
          .eq('state->>stage', 'window')
          .select('id')
          .maybeSingle()
        if (!collected) return json({ error: 'You already collected this.' }, 409)
        const offer = await drawIntoOffer(admin, {
          gameId: game_id,
          round: ctx.round,
          count: reward,
          keepCount: reward,
          questionId: null,
          size,
        })
        return json({ offer })
      }

      default:
        return json({ error: 'Unknown action.' }, 400)
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    return json({ error: err instanceof Error ? err.message : 'Unexpected error' }, 500)
  }
})
