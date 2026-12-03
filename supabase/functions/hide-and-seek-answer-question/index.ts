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
  answerReward,
  drawIntoOffer,
  loadGameSize,
  loadRoundCurses,
  type QuestionRow,
} from '../_shared/hideAndSeekCards.ts'

const MAX_ANSWER_LENGTH = 500

// Hiders answer the pending question, which pays out its reward: draw N cards
// from the round's deck into a pending offer the hiders then keep K of
// (hide-and-seek-keep-curses). answerReward() folds in every card that
// changes the payout (free questions, Empty Mind, Overflowing Chalice,
// Soothsayer, Divine Blessing). The conditional update on answered_at is the
// atomic guard -- a double-tap can't answer (and draw) twice.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const user = await getRequestUser(req)
    if (!user) return json({ error: 'Sign in (anonymously) first.' }, 401)

    const admin = createServiceRoleClient()
    if (!(await checkRateLimit(admin, `user:${user.id}`, 'hide-and-seek-answer-question', 20))) {
      return json({ error: 'Too many requests -- slow down.' }, 429)
    }

    const body = await readBody<{ game_id: string; question_id: string; answer: string }>(req)
    const { game_id, question_id } = body
    const answer = typeof body.answer === 'string' ? body.answer.trim() : ''
    if (!game_id || !question_id) return json({ error: 'game_id and question_id are required.' }, 400)
    if (!answer) return json({ error: 'Answer is required.' }, 400)
    if (answer.length > MAX_ANSWER_LENGTH) {
      return json({ error: `Answers are limited to ${MAX_ANSWER_LENGTH} characters.` }, 400)
    }

    const ctx = await loadRoundContext(admin, game_id, user.id)
    requireRole(ctx, 'hider')
    requireActiveRound(ctx.round)

    const { data: question } = await admin
      .from('hide_and_seek_questions')
      .select('*')
      .eq('id', question_id)
      .eq('round_id', ctx.round.id)
      .maybeSingle()
    if (!question) return json({ error: 'Question not found.' }, 404)
    if (question.vetoed) return json({ error: 'That question was vetoed.' }, 409)
    if (question.answer_options && !question.answer_options.includes(answer)) {
      return json({ error: `Answer must be one of: ${question.answer_options.join(', ')}.` }, 400)
    }

    const { data: answered, error: answerError } = await admin
      .from('hide_and_seek_questions')
      .update({ answer, answered_by_player_id: ctx.player.id, answered_at: new Date().toISOString() })
      .eq('id', question_id)
      .is('answered_at', null)
      .select()
      .maybeSingle()
    if (answerError) return json({ error: answerError.message }, 500)
    if (!answered) return json({ error: 'That question was already answered.' }, 409)

    const curses = await loadRoundCurses(admin, ctx.round.id)
    const reward = answerReward(ctx.round, answered as QuestionRow, curses)
    if (reward.draw === 0) return json({ question: answered, offer: null, reason: reward.reason })

    const offer = await drawIntoOffer(admin, {
      gameId: game_id,
      round: ctx.round,
      count: reward.draw,
      keepCount: reward.keep,
      questionId: question_id,
      size: await loadGameSize(admin, game_id),
    })
    return json({ question: answered, offer })
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    return json({ error: err instanceof Error ? err.message : 'Unexpected error' }, 500)
  }
})
