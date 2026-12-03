import { callFunction } from '@/lib/functions'
import type { GameRow } from '@/types/database'
import type {
  HideAndSeekActiveCurseRow,
  HideAndSeekCardType,
  HideAndSeekCurseOfferRow,
  HideAndSeekHidingZoneRow,
  HideAndSeekMapMarkRow,
  HideAndSeekQuestionRow,
  HideAndSeekRoundRow,
  MarkData,
} from './types'

export function startHideAndSeek(gameId: string) {
  return callFunction<{ game: GameRow }>('hide-and-seek-start', { game_id: gameId })
}

export function startNextRound(gameId: string) {
  return callFunction<{ round?: HideAndSeekRoundRow }>('hide-and-seek-start-round', { game_id: gameId })
}

export function askQuestion(params: {
  gameId: string
  questionKey: string
  input?: string
  location: [number, number] | null
  // What the seekers vouch for when a curse asks (Urban Explorer, Freewheeler).
  confirmations: AskConfirmation[]
}) {
  return callFunction<{ question: HideAndSeekQuestionRow }>('hide-and-seek-ask-question', {
    game_id: params.gameId,
    question_key: params.questionKey,
    input: params.input,
    lng: params.location?.[0],
    lat: params.location?.[1],
    confirmations: params.confirmations,
  })
}

export type AskConfirmation = 'not_on_transit' | 'on_moving_transit'

export function answerQuestion(params: { gameId: string; questionId: string; answer: string }) {
  return callFunction<{ question: HideAndSeekQuestionRow; offer: HideAndSeekCurseOfferRow | null }>(
    'hide-and-seek-answer-question',
    { game_id: params.gameId, question_id: params.questionId, answer: params.answer },
  )
}

export function keepCurses(params: { gameId: string; offerId: string; keepCardIds: string[]; discardCardIds: string[] }) {
  return callFunction<{ ok: true }>('hide-and-seek-keep-curses', {
    game_id: params.gameId,
    offer_id: params.offerId,
    keep_card_ids: params.keepCardIds,
    discard_card_ids: params.discardCardIds,
  })
}

export interface PlayCardResult {
  curse?: HideAndSeekActiveCurseRow
  roll?: number | null
  fizzled?: boolean
  offer?: HideAndSeekCurseOfferRow | null
  question?: HideAndSeekQuestionRow
}

export function playCard(params: {
  gameId: string
  cardId: string
  discardCardIds?: string[]
  benchmarkValue?: string | null
  costConfirmed?: boolean
  questionKeys?: string[]
  targetCardId?: string | null
}) {
  return callFunction<PlayCardResult>('hide-and-seek-play-card', {
    game_id: params.gameId,
    card_id: params.cardId,
    discard_card_ids: params.discardCardIds ?? [],
    benchmark_value: params.benchmarkValue ?? null,
    cost_confirmed: params.costConfirmed ?? false,
    question_keys: params.questionKeys ?? [],
    target_card_id: params.targetCardId ?? null,
  })
}

export interface PeekedCard {
  index: number
  key: string
  name: string
  card_type: HideAndSeekCardType | null
  description: string
}

export function peekDeck(params: { gameId: string; activeCurseId: string }) {
  return callFunction<{ cards: PeekedCard[] }>('hide-and-seek-card-action', {
    game_id: params.gameId,
    action: 'deck_peek',
    active_curse_id: params.activeCurseId,
  })
}

export function cardAction(
  params: { gameId: string; activeCurseId: string } & (
    | { action: 'rearrange'; order: number[] }
    | { action: 'search'; keys: string[] }
    | { action: 'predict'; questionKey: string }
    | { action: 'long_shot'; verdict: 'correct' | 'wrong' }
    | { action: 'claim_penalty' }
    | { action: 'sniper_reward' }
  ),
) {
  return callFunction<{ ok?: true; offer?: HideAndSeekCurseOfferRow | null }>('hide-and-seek-card-action', {
    game_id: params.gameId,
    active_curse_id: params.activeCurseId,
    action: params.action,
    order: 'order' in params ? params.order : undefined,
    keys: 'keys' in params ? params.keys : undefined,
    question_key: 'questionKey' in params ? params.questionKey : undefined,
    verdict: 'verdict' in params ? params.verdict : undefined,
  })
}

export function setHidingZone(params: { gameId: string; at: [number, number] }) {
  return callFunction<{ zone: HideAndSeekHidingZoneRow }>('hide-and-seek-set-zone', {
    game_id: params.gameId,
    lng: params.at[0],
    lat: params.at[1],
  })
}

export function clearCurse(params: { gameId: string; activeCurseId: string }) {
  return callFunction<{ curse: HideAndSeekActiveCurseRow }>('hide-and-seek-clear-curse', {
    game_id: params.gameId,
    active_curse_id: params.activeCurseId,
  })
}

export function foundAction(params: { gameId: string; action: 'claim' | 'confirm' | 'reject' }) {
  return callFunction<{ round: HideAndSeekRoundRow }>('hide-and-seek-found', {
    game_id: params.gameId,
    action: params.action,
  })
}

export function resolveRound(gameId: string) {
  return callFunction<{ skipped: boolean }>('hide-and-seek-resolve-round', { game_id: gameId })
}

export function addMapMark(params: { gameId: string; mark: MarkData }) {
  return callFunction<{ mark: HideAndSeekMapMarkRow }>('hide-and-seek-map-marks', {
    game_id: params.gameId,
    op: 'add',
    kind: params.mark.kind,
    data: params.mark.data,
  })
}

export function deleteMapMark(params: { gameId: string; markId: string }) {
  return callFunction<{ ok: true }>('hide-and-seek-map-marks', {
    game_id: params.gameId,
    op: 'delete',
    mark_id: params.markId,
  })
}

export function clearMapMarks(gameId: string) {
  return callFunction<{ ok: true }>('hide-and-seek-map-marks', { game_id: gameId, op: 'clear' })
}
