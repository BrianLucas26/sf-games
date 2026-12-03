import { useState } from 'react'
import { Button } from '@/components/Button'
import { TextInput } from '@/components/Field'
import { SMALLEST_TIME_BONUS_ID } from '../../../../content/hide-and-seek/deck'
import { CARD_TYPE_LABEL, describeDiscard, type DiscardFilter } from '../../../../content/hide-and-seek/rules'
import { keepCurses, playCard } from '../api'
import type {
  CurseClearMode,
  HideAndSeekCardType,
  HideAndSeekCurseOfferRow,
  HideAndSeekGameSize,
  HideAndSeekHandCardRow,
  HideAndSeekQuestionRow,
} from '../types'
import { QuestionPicker } from './QuestionPicker'

interface CurseHandProps {
  gameId: string
  // This round only, already filtered by the board.
  cards: HideAndSeekHandCardRow[]
  offers: HideAndSeekCurseOfferRow[]
  questions: HideAndSeekQuestionRow[]
  // Effective limit (Infinity under Open Mind / a won Sniper).
  handLimit: number
  gameSize: HideAndSeekGameSize
  roundActive: boolean
  seeking: boolean
  moving: boolean
  drawsBlocked: boolean
  // Question keys the seekers can no longer ask (asked, randomized away, banned).
  usedQuestionKeys: Set<string>
  // Tiny Home's multiplier on held time bonuses.
  bonusMultiplier: number
  onChanged: () => Promise<unknown>
}

function clearLabel(clearMode: CurseClearMode, durationMinutes: number | null): string {
  switch (clearMode) {
    case 'timer':
      return durationMinutes ? `${durationMinutes} min` : 'Timed'
    case 'deadline':
      return durationMinutes ? `${durationMinutes} min or until cleared` : 'Until cleared'
    case 'round':
      return 'Rest of the round'
    case 'task':
      return 'Until the seekers clear it'
    case 'questions':
      return 'Next few questions'
    case 'instant':
      return 'One-off'
  }
}

export function CurseTags({
  clearMode,
  durationMinutes,
  blocksQuestions,
  hiddenFromSeekers = false,
}: {
  clearMode: CurseClearMode
  durationMinutes: number | null
  blocksQuestions: boolean
  hiddenFromSeekers?: boolean
}) {
  return (
    <span className="flex flex-wrap justify-end gap-1">
      <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] whitespace-nowrap text-muted">
        {clearLabel(clearMode, durationMinutes)}
      </span>
      {blocksQuestions && (
        <span className="rounded-full bg-danger/10 px-2 py-0.5 text-[11px] whitespace-nowrap text-danger">
          Blocks questions
        </span>
      )}
      {hiddenFromSeekers && (
        <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] whitespace-nowrap text-accent">
          Hidden from seekers
        </span>
      )}
    </span>
  )
}

const TYPE_BADGE: Record<HideAndSeekCardType, string> = {
  curse: 'bg-danger/10 text-danger',
  powerup: 'bg-accent/15 text-accent',
  time_bonus: 'bg-surface-hover text-ink',
}

function CardBody({ card }: { card: HideAndSeekHandCardRow }) {
  return (
    <>
      <span className="flex items-start justify-between gap-2">
        <span className="font-medium text-ink">{card.name}</span>
        {card.card_type === 'curse' && card.clear_mode ? (
          <CurseTags
            clearMode={card.clear_mode}
            durationMinutes={card.duration_minutes}
            blocksQuestions={card.blocks_questions}
            hiddenFromSeekers={card.hidden_from_seekers}
          />
        ) : (
          <span className={`rounded-full px-2 py-0.5 text-[11px] whitespace-nowrap ${TYPE_BADGE[card.card_type]}`}>
            {CARD_TYPE_LABEL[card.card_type]}
          </span>
        )}
      </span>
      <span className="mt-1 block text-xs text-muted">{card.description}</span>
      {card.card_type === 'curse' && card.casting_cost && (
        <span className="mt-2 block border-t border-border pt-1.5 text-xs">
          <span className="font-medium tracking-wide text-faint uppercase">Casting cost</span>
          <span className="mt-0.5 block text-ink">{card.casting_cost}</span>
          <span className="mt-0.5 block text-faint">{costHowTo(card)}</span>
        </span>
      )}
    </>
  )
}

function matchesFilter(card: HideAndSeekHandCardRow, of: DiscardFilter): boolean {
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

// How the app collects this curse's cost, in one line under the card's own text.
function costHowTo(card: HideAndSeekHandCardRow): string {
  const cost = card.cost
  if (!cost) return ''
  switch (cost.kind) {
    case 'none':
      return 'Free to cast.'
    case 'external':
      return "Do this yourselves, then confirm it in the app."
    case 'discard':
      return `${describeDiscard(cost.count, cost.of)} from your hand -- picked when you cast.`
    case 'discard_hand':
      return 'Your whole hand is discarded when you cast.'
    case 'discard_bonus_minutes':
      return `Pick time bonuses worth at least ${cost.minutes} minutes when you cast.`
    case 'roll':
      return `The app rolls the die when you cast (no effect on ${cost.fizzleOn.join(' or ')}).`
    case 'free_question':
      return "The app makes the seekers' next question free."
    case 'stop_drawing':
      return 'The app stops your draws for the rest of the round.'
    case 'shrink_zone':
      return `The app shrinks your hiding zone to ${Math.round(cost.factor * 100)}%.`
  }
}

interface PlayContext {
  otherHeld: HideAndSeekHandCardRow[]
  pendingQuestion: HideAndSeekQuestionRow | undefined
  seeking: boolean
  moving: boolean
  drawsBlocked: boolean
}

// Why a held card can't be played right now, or null if it can. Only costs
// the app can check block play; external costs are confirmed in the sheet.
function unplayableReason(card: HideAndSeekHandCardRow, ctx: PlayContext): string | null {
  if (card.card_type === 'time_bonus') return 'Counts when the round ends'

  if (card.card_type === 'powerup') {
    switch (card.effect?.kind) {
      case 'veto':
      case 'randomize':
        return ctx.pendingQuestion ? null : 'Play while a question is waiting for your answer'
      case 'discard_draw':
        if (ctx.drawsBlocked) return "You can't draw any more this round"
        return ctx.otherHeld.length < card.effect.discard ? `Needs ${card.effect.discard} other card${card.effect.discard === 1 ? '' : 's'} in hand` : null
      case 'draw_expand':
        return ctx.drawsBlocked ? "You can't draw any more this round" : null
      case 'duplicate':
        return ctx.otherHeld.length === 0 ? 'Nothing else in hand to copy' : null
      case 'move':
        if (!ctx.seeking) return 'Only once seeking has started'
        return ctx.moving ? "You're already moving" : null
      default:
        return null
    }
  }

  const cost = card.cost
  if (cost?.kind === 'discard') {
    const eligible = ctx.otherHeld.filter((c) => matchesFilter(c, cost.of)).length
    if (eligible < cost.count) return `Casting cost: ${describeDiscard(cost.count, cost.of).toLowerCase()}`
  }
  if (cost?.kind === 'discard_bonus_minutes') {
    const minutes = ctx.otherHeld.filter((c) => c.card_type === 'time_bonus').reduce((s, c) => s + (c.bonus_minutes ?? 0), 0)
    if (minutes < cost.minutes) return `Casting cost: ${cost.minutes} min of time bonuses`
  }
  return null
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function PickList({
  cards,
  selected,
  onToggle,
  tone = 'danger',
}: {
  cards: HideAndSeekHandCardRow[]
  selected: string[]
  onToggle: (id: string) => void
  tone?: 'danger' | 'accent'
}) {
  return (
    <ul className="space-y-1.5">
      {cards.map((other) => {
        const isSelected = selected.includes(other.id)
        return (
          <li key={other.id}>
            <button
              type="button"
              onClick={() => onToggle(other.id)}
              className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                isSelected
                  ? tone === 'danger'
                    ? 'border-danger bg-danger/10 line-through'
                    : 'border-accent bg-accent/15'
                  : 'border-border bg-surface hover:border-border-strong'
              }`}
            >
              {other.name}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

// Everything it takes to play one card: paying the cost (discards, time
// bonuses, a confirmation), and any choice the card needs (questions to ban
// or trap, a card to copy). The server re-checks all of it.
function PlaySheet({
  gameId,
  card,
  ctx,
  gameSize,
  usedQuestionKeys,
  onDone,
  onCancel,
}: {
  gameId: string
  card: HideAndSeekHandCardRow
  ctx: PlayContext
  gameSize: HideAndSeekGameSize
  usedQuestionKeys: Set<string>
  onDone: (message: string | null) => Promise<unknown>
  onCancel: () => void
}) {
  const [discardIds, setDiscardIds] = useState<string[]>([])
  const [questionKeys, setQuestionKeys] = useState<string[]>([])
  const [targetId, setTargetId] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [benchmark, setBenchmark] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const cost = card.card_type === 'curse' ? card.cost : null
  const effect = card.effect

  // --- What has to be picked before casting. ---
  let discardPool: HideAndSeekHandCardRow[] = []
  let discardNeeded = 0
  let discardsReady = true
  let discardHint: string | null = null

  if (cost?.kind === 'discard') {
    discardPool = ctx.otherHeld.filter((c) => matchesFilter(c, cost.of))
    discardNeeded = cost.count
    discardsReady = discardIds.length === cost.count
    discardHint = `${describeDiscard(cost.count, cost.of)} (${discardIds.length}/${cost.count}).`
  } else if (cost?.kind === 'discard_bonus_minutes') {
    discardPool = ctx.otherHeld.filter((c) => c.card_type === 'time_bonus')
    discardNeeded = discardPool.length
    const chosen = discardPool.filter((c) => discardIds.includes(c.id))
    const total = chosen.reduce((s, c) => s + (c.bonus_minutes ?? 0), 0)
    const smallest = Math.min(...chosen.map((c) => c.bonus_minutes ?? 0))
    discardsReady = total >= cost.minutes && total - smallest < cost.minutes
    discardHint =
      total >= cost.minutes && !discardsReady
        ? `That's more than you need -- ${cost.minutes} minutes is enough.`
        : `Pick time bonuses worth at least ${cost.minutes} minutes (${total} picked).`
  } else if (card.card_type === 'powerup' && effect?.kind === 'discard_draw') {
    discardPool = ctx.otherHeld
    discardNeeded = effect.discard
    discardsReady = discardIds.length === effect.discard
    discardHint = `Discard ${plural(effect.discard, 'card')} (${discardIds.length}/${effect.discard}).`
  }

  const needsQuestions =
    card.card_type === 'curse' && effect?.kind === 'ban_questions'
      ? effect.count
      : card.card_type === 'curse' && effect?.kind === 'trap_question'
        ? 1
        : 0
  const questionsReady = questionKeys.length === needsQuestions
  const needsTarget = card.card_type === 'powerup' && effect?.kind === 'duplicate'
  const targetReady = !needsTarget || targetId !== null
  const confirmReady = cost?.kind !== 'external' || confirmed
  const benchmarkReady = !card.benchmark_label || benchmark.trim().length > 0
  const ready = discardsReady && questionsReady && targetReady && confirmReady && benchmarkReady

  // Banned questions can't include the one waiting for an answer.
  const excludedForPicker = new Set([
    ...usedQuestionKeys,
    ...(ctx.pendingQuestion ? [ctx.pendingQuestion.question_key] : []),
  ])

  function toggleDiscard(id: string) {
    setDiscardIds((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : ids.length < discardNeeded ? [...ids, id] : ids,
    )
  }

  async function cast() {
    setBusy(true)
    setError(null)
    try {
      const result = await playCard({
        gameId,
        cardId: card.id,
        discardCardIds: discardIds,
        benchmarkValue: benchmark.trim() || null,
        costConfirmed: confirmed,
        questionKeys,
        targetCardId: targetId,
      })
      const message =
        result.fizzled === true
          ? `Rolled a ${result.roll} -- ${card.name} has no effect.`
          : typeof result.roll === 'number'
            ? `Rolled a ${result.roll} -- ${card.name} is on.`
            : null
      await onDone(message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to play card.')
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 space-y-2.5 rounded-lg border border-accent/40 bg-accent/[0.06] p-3">
      {cost?.kind === 'discard_hand' && (
        <p className="text-xs text-danger">
          This discards your whole hand
          {ctx.otherHeld.length > 0 ? ` (${plural(ctx.otherHeld.length, 'other card')})` : ' -- you hold nothing else'}.
        </p>
      )}
      {cost?.kind === 'roll' && (
        <p className="text-xs text-muted">
          The app rolls a die when you cast. On a {cost.fizzleOn.join(' or ')} the curse is spent with no effect.
        </p>
      )}
      {cost?.kind === 'free_question' && <p className="text-xs text-muted">The seekers' next question will be free -- you draw nothing for it.</p>}
      {cost?.kind === 'stop_drawing' && <p className="text-xs text-danger">You won't draw any more cards this round.</p>}
      {cost?.kind === 'shrink_zone' && (
        <p className="text-xs text-danger">Your hiding zone shrinks to {Math.round(cost.factor * 100)}% of its radius.</p>
      )}

      {discardHint && (
        <div className="space-y-1.5">
          <p className={`text-xs ${discardPool.length < discardNeeded && cost?.kind !== 'discard_bonus_minutes' ? 'text-danger' : 'text-muted'}`}>
            {discardHint}
          </p>
          <PickList cards={discardPool} selected={discardIds} onToggle={toggleDiscard} />
        </div>
      )}

      {needsQuestions > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted">
            {effect?.kind === 'ban_questions'
              ? `Pick ${needsQuestions} questions from different categories. The seekers can't ask them for the rest of the round.`
              : "Secretly pick one question. If the seekers ask it, it's vetoed and you draw extra cards."}
          </p>
          <QuestionPicker
            gameSize={gameSize}
            excludedKeys={excludedForPicker}
            selected={questionKeys}
            max={needsQuestions}
            distinctCategories={effect?.kind === 'ban_questions'}
            onChange={setQuestionKeys}
          />
        </div>
      )}

      {needsTarget && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted">Pick the card to copy.</p>
          <PickList
            cards={ctx.otherHeld}
            selected={targetId ? [targetId] : []}
            onToggle={(id) => setTargetId((current) => (current === id ? null : id))}
            tone="accent"
          />
        </div>
      )}

      {card.card_type === 'powerup' && (effect?.kind === 'veto' || effect?.kind === 'randomize') && ctx.pendingQuestion && (
        <p className="text-xs text-muted">
          {effect.kind === 'veto' ? 'Vetoes' : 'Swaps out'}: “{ctx.pendingQuestion.prompt}”
        </p>
      )}
      {card.card_type === 'powerup' && effect?.kind === 'move' && (
        <p className="text-xs text-muted">
          Your zone is cleared. The seekers can't ask questions until you set a new one on the map.
        </p>
      )}

      {card.benchmark_label && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">{card.benchmark_label} -- the seekers have to match this</span>
          <TextInput value={benchmark} maxLength={60} onChange={(e) => setBenchmark(e.target.value)} />
        </label>
      )}

      {cost?.kind === 'external' && (
        <label className="flex items-start gap-2 text-xs text-ink">
          <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>We've done the casting cost ourselves: {card.casting_cost}</span>
        </label>
      )}

      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || !ready} onClick={cast}>
          {busy ? 'Playing…' : card.card_type === 'curse' ? 'Cast curse' : 'Play card'}
        </Button>
        <Button variant="ghost" className="px-3" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

function OfferPicker({
  gameId,
  offer,
  offered,
  held,
  handLimit,
  sourcePrompt,
  onChanged,
}: {
  gameId: string
  offer: HideAndSeekCurseOfferRow
  offered: HideAndSeekHandCardRow[]
  held: HideAndSeekHandCardRow[]
  handLimit: number
  sourcePrompt: string | null
  onChanged: () => Promise<unknown>
}) {
  const [keepIds, setKeepIds] = useState<string[]>([])
  const [discardIds, setDiscardIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Mirrors hide-and-seek-keep-curses: a keep-2 draw can't exceed a hand limit of 1.
  const keepCount = Math.min(offer.keep_count, handLimit, offered.length)
  const mustDiscard = Math.max(0, held.length + keepCount - handLimit)
  const ready = keepIds.length === keepCount && discardIds.length === mustDiscard

  function toggle(list: string[], setList: (ids: string[]) => void, id: string, max: number) {
    if (list.includes(id)) setList(list.filter((x) => x !== id))
    else if (max === 1) setList([id])
    else if (list.length < max) setList([...list, id])
  }

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      await keepCurses({ gameId, offerId: offer.id, keepCardIds: keepIds, discardCardIds: discardIds })
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to keep cards.')
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2.5 rounded-lg border border-accent/40 bg-accent/[0.06] p-3">
      <p className="text-sm text-ink">
        {keepCount === offered.length ? `You drew ${offered.length} -- keep them all.` : `You drew ${offered.length} -- keep ${keepCount}.`}
        {sourcePrompt && <span className="block text-xs text-muted">For answering “{sourcePrompt}”</span>}
      </p>
      <ul className="space-y-1.5">
        {offered.map((card) => {
          const selected = keepIds.includes(card.id)
          return (
            <li key={card.id}>
              <button
                type="button"
                onClick={() => toggle(keepIds, setKeepIds, card.id, keepCount)}
                className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                  selected ? 'border-accent bg-accent/15' : 'border-border bg-surface hover:border-border-strong'
                }`}
              >
                <CardBody card={card} />
              </button>
            </li>
          )
        })}
      </ul>

      {mustDiscard > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-danger">
            Your hand is full ({handLimit} max) -- pick {mustDiscard} from your hand to discard.
          </p>
          <ul className="space-y-1.5">
            {held.map((card) => {
              const selected = discardIds.includes(card.id)
              return (
                <li key={card.id}>
                  <button
                    type="button"
                    onClick={() => toggle(discardIds, setDiscardIds, card.id, mustDiscard)}
                    className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                      selected ? 'border-danger bg-danger/10 line-through' : 'border-border bg-surface hover:border-border-strong'
                    }`}
                  >
                    <CardBody card={card} />
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <Button className="w-full" disabled={!ready || busy} onClick={submit}>
        {busy ? 'Saving…' : keepCount === 1 ? 'Keep this card' : 'Keep these cards'}
      </Button>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

const SECTIONS: { type: HideAndSeekCardType; title: string }[] = [
  { type: 'powerup', title: 'Power-ups' },
  { type: 'curse', title: 'Curses' },
  { type: 'time_bonus', title: 'Time bonuses' },
]

// The hiders' hand: resolve pending draws (oldest first), then play held
// cards whenever it suits them. Tapping a card selects it and reveals its
// play button; tapping it again deselects. Time bonuses just sit here and
// count when the round ends.
export function CurseHand({
  gameId,
  cards,
  offers,
  questions,
  handLimit,
  gameSize,
  roundActive,
  seeking,
  moving,
  drawsBlocked,
  usedQuestionKeys,
  bonusMultiplier,
  onChanged,
}: CurseHandProps) {
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)

  function toggleSelected(id: string) {
    setSelectedCardId((current) => (current === id ? null : id))
    setPlaying(false)
  }

  const held = cards.filter((c) => c.status === 'held')
  const pendingOffers = roundActive ? offers.filter((o) => !o.resolved_at) : []
  const currentOffer = pendingOffers[0]
  const pendingQuestion = questions.find((q) => !q.answered_at)
  const bankedMinutes = held.filter((c) => c.card_type === 'time_bonus').reduce((s, c) => s + (c.bonus_minutes ?? 0), 0)
  const limitLabel = Number.isFinite(handLimit) ? String(handLimit) : 'no limit'

  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium tracking-wide text-faint uppercase">Your hand</h3>
        <span className="text-xs text-faint">
          {held.length} / {limitLabel}
        </span>
      </div>
      {bankedMinutes > 0 && (
        <p className="mt-1 text-sm text-ink">
          <span className="font-display tabular-nums">+{Math.floor(bankedMinutes * bonusMultiplier)} min</span>{' '}
          <span className="text-muted">
            banked in time bonuses{bonusMultiplier !== 1 ? ` (x${bonusMultiplier})` : ''} -- added if you still hold them when the round ends.
          </span>
        </p>
      )}
      {drawsBlocked && <p className="mt-1 text-xs text-danger">You can't draw any more cards this round.</p>}
      {flash && (
        <p className="mt-2 rounded-lg border border-border-strong bg-canvas px-3 py-2 text-xs text-ink">
          {flash}{' '}
          <button type="button" className="text-faint hover:text-ink" onClick={() => setFlash(null)}>
            Dismiss
          </button>
        </p>
      )}

      {currentOffer && (
        <div className="mt-3">
          <OfferPicker
            key={currentOffer.id}
            gameId={gameId}
            offer={currentOffer}
            offered={cards.filter((c) => c.offer_id === currentOffer.id && c.status === 'offered')}
            held={held}
            handLimit={handLimit}
            sourcePrompt={questions.find((q) => q.id === currentOffer.question_id)?.prompt ?? null}
            onChanged={onChanged}
          />
          {pendingOffers.length > 1 && (
            <p className="mt-1.5 text-xs text-faint">
              +{pendingOffers.length - 1} more draw{pendingOffers.length > 2 ? 's' : ''} waiting after this one.
            </p>
          )}
        </div>
      )}

      {held.length === 0 && !currentOffer ? (
        <p className="mt-2 text-sm text-muted">
          No cards yet -- you draw some every time you answer one of the seekers' questions.
        </p>
      ) : (
        SECTIONS.map(({ type, title }) => {
          const section = held.filter((c) => c.card_type === type)
          if (section.length === 0) return null
          return (
            <div key={type} className="mt-3">
              <p className="mb-1.5 text-xs font-medium text-muted">{title}</p>
              <ul className="space-y-2">
                {section.map((card) => {
                  const selected = selectedCardId === card.id
                  const ctx: PlayContext = {
                    otherHeld: held.filter((c) => c.id !== card.id),
                    pendingQuestion,
                    seeking,
                    moving,
                    drawsBlocked,
                  }
                  const reason = unplayableReason(card, ctx)
                  return (
                    <li
                      key={card.id}
                      className={`rounded-lg border text-sm transition-colors ${
                        selected ? 'border-accent bg-accent/[0.06]' : 'border-border hover:border-border-strong'
                      }`}
                    >
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleSelected(card.id)}
                        className="block w-full p-3 text-left"
                      >
                        <CardBody card={card} />
                      </button>
                      {(card.notes || (selected && roundActive)) && (
                        <div className="px-3 pb-3">
                          {card.notes && (
                            <details>
                              <summary className="cursor-pointer text-xs text-faint">Fine print</summary>
                              <p className="mt-1 text-xs text-muted">{card.notes}</p>
                            </details>
                          )}
                          {selected &&
                            roundActive &&
                            (playing ? (
                              <PlaySheet
                                gameId={gameId}
                                card={card}
                                ctx={ctx}
                                gameSize={gameSize}
                                usedQuestionKeys={usedQuestionKeys}
                                onDone={async (message) => {
                                  setSelectedCardId(null)
                                  setPlaying(false)
                                  setFlash(message)
                                  await onChanged()
                                }}
                                onCancel={() => setPlaying(false)}
                              />
                            ) : card.card_type === 'time_bonus' ? (
                              <p className="mt-2 text-center text-xs text-faint">{reason}</p>
                            ) : (
                              <>
                                {/* The tooltip sits on a wrapper: disabled buttons don't get hover events. */}
                                <span title={reason ?? undefined} className={`mt-2 block ${reason ? 'cursor-not-allowed' : ''}`}>
                                  <Button
                                    className="w-full py-1.5 disabled:pointer-events-none"
                                    disabled={reason !== null}
                                    onClick={() => setPlaying(true)}
                                  >
                                    Play card
                                  </Button>
                                </span>
                                {reason && <p className="mt-1 text-center text-xs text-faint">{reason}</p>}
                              </>
                            ))}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })
      )}
    </div>
  )
}
