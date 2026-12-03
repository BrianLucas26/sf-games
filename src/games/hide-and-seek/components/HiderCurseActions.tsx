import { useState } from 'react'
import { Button } from '@/components/Button'
import { formatCountdown, secondsUntil } from '@/lib/time'
import { HIDE_AND_SEEK_QUESTIONS } from '../../../../content/hide-and-seek/questions'
import { cardAction, peekDeck, type PeekedCard } from '../api'
import { curseStatus } from '../cardRules'
import {
  isCurseActive,
  type HideAndSeekActiveCurseRow,
  type HideAndSeekGameSize,
  type HideAndSeekHiderPickRow,
  type HideAndSeekRoundRow,
} from '../types'
import { QuestionPicker } from './QuestionPicker'

interface HiderCurseActionsProps {
  gameId: string
  round: HideAndSeekRoundRow
  // Every curse played this round (cleared ones too -- Egg Partner's bonus
  // can be claimed after the egg task is cleared).
  curses: HideAndSeekActiveCurseRow[]
  picks: HideAndSeekHiderPickRow[]
  usedQuestionKeys: Set<string>
  gameSize: HideAndSeekGameSize
  now: number
  onChanged: () => Promise<unknown>
}

function promptFor(key: string) {
  return HIDE_AND_SEEK_QUESTIONS.find((q) => q.id === key)?.prompt.replace('{input}', '___') ?? key
}

function useRunner(onChanged: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

// Prophet: look at the top cards, reorder them, put them back.
function RearrangeDeck({ gameId, curse, onChanged }: { gameId: string; curse: HideAndSeekActiveCurseRow; onChanged: () => Promise<unknown> }) {
  const [cards, setCards] = useState<PeekedCard[] | null>(null)
  const { busy, error, run } = useRunner(onChanged)

  function move(i: number, delta: number) {
    if (!cards) return
    const j = i + delta
    if (j < 0 || j >= cards.length) return
    const next = [...cards]
    ;[next[i], next[j]] = [next[j], next[i]]
    setCards(next)
  }

  return (
    <div className="space-y-2">
      {!cards ? (
        <Button className="w-full py-1.5" disabled={busy} onClick={() => run(async () => setCards((await peekDeck({ gameId, activeCurseId: curse.id })).cards))}>
          Look at the top of the deck
        </Button>
      ) : (
        <>
          <p className="text-xs text-muted">Top of the deck first. Reorder, then put them back.</p>
          <ol className="space-y-1">
            {cards.map((card, i) => (
              <li key={`${card.index}`} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs text-ink">
                <span className="w-4 text-faint">{i + 1}</span>
                <span className="flex-1 truncate">{card.name}</span>
                <button type="button" className="px-1 text-faint hover:text-ink" onClick={() => move(i, -1)} aria-label="Move up">
                  ↑
                </button>
                <button type="button" className="px-1 text-faint hover:text-ink" onClick={() => move(i, 1)} aria-label="Move down">
                  ↓
                </button>
              </li>
            ))}
          </ol>
          <Button
            className="w-full py-1.5"
            disabled={busy}
            onClick={() => run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'rearrange', order: cards.map((c) => c.index) }))}
          >
            Put them back in this order
          </Button>
        </>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

// Empty Mind: pick cards straight out of the draw pile.
function SearchDeck({ gameId, curse, onChanged }: { gameId: string; curse: HideAndSeekActiveCurseRow; onChanged: () => Promise<unknown> }) {
  const [cards, setCards] = useState<PeekedCard[] | null>(null)
  const [picked, setPicked] = useState<number[]>([])
  const { busy, error, run } = useRunner(onChanged)
  const count = curse.effect.kind === 'search_deck' ? curse.effect.count : 3
  const wanted = cards ? Math.min(count, cards.length) : count

  // One row per distinct card, with how many copies are left.
  const grouped = cards
    ? [...new Map(cards.map((c) => [c.key, c])).values()].map((c) => ({
        card: c,
        copies: cards.filter((x) => x.key === c.key).length,
      }))
    : []

  function toggle(card: PeekedCard, copies: number) {
    const mine = picked.filter((i) => cards![i].key === card.key)
    if (picked.length < wanted && mine.length < copies) {
      const next = cards!.find((c) => c.key === card.key && !picked.includes(c.index))
      if (next) setPicked([...picked, next.index])
    } else if (mine.length > 0) {
      setPicked(picked.filter((i) => i !== mine[mine.length - 1]))
    }
  }

  return (
    <div className="space-y-2">
      {!cards ? (
        <Button className="w-full py-1.5" disabled={busy} onClick={() => run(async () => setCards((await peekDeck({ gameId, activeCurseId: curse.id })).cards))}>
          Search the deck
        </Button>
      ) : (
        <>
          <p className="text-xs text-muted">
            Pick {wanted} ({picked.length}/{wanted}). Tap again to put one back.
          </p>
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {grouped.map(({ card, copies }) => {
              const n = picked.filter((i) => cards[i].key === card.key).length
              return (
                <li key={card.key}>
                  <button
                    type="button"
                    onClick={() => toggle(card, copies)}
                    className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs ${
                      n > 0 ? 'border-accent bg-accent/15 text-ink' : 'border-border text-ink hover:border-border-strong'
                    }`}
                  >
                    <span className="truncate">{card.name}</span>
                    <span className="shrink-0 text-faint">{n > 0 ? `${n} picked · ` : ''}x{copies}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <Button
            className="w-full py-1.5"
            disabled={busy || picked.length !== wanted}
            onClick={() =>
              run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'search', keys: picked.map((i) => cards[i].key) }))
            }
          >
            Take these
          </Button>
        </>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

function Predict({
  gameId,
  curse,
  current,
  usedQuestionKeys,
  gameSize,
  onChanged,
}: {
  gameId: string
  curse: HideAndSeekActiveCurseRow
  current: HideAndSeekHiderPickRow | undefined
  usedQuestionKeys: Set<string>
  gameSize: HideAndSeekGameSize
  onChanged: () => Promise<unknown>
}) {
  const [picking, setPicking] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const { busy, error, run } = useRunner(onChanged)

  return (
    <div className="space-y-2">
      <p className="text-xs text-ink">
        {current ? (
          <>
            Your prediction: <span className="font-medium">“{promptFor(current.question_key)}”</span>
          </>
        ) : (
          'No prediction for the next question -- answering pays out normally.'
        )}
      </p>
      {picking ? (
        <>
          <QuestionPicker gameSize={gameSize} excludedKeys={usedQuestionKeys} selected={selected} max={1} onChange={setSelected} />
          <div className="flex gap-2">
            <Button
              className="flex-1 py-1.5"
              disabled={busy || selected.length !== 1}
              onClick={() =>
                run(async () => {
                  await cardAction({ gameId, activeCurseId: curse.id, action: 'predict', questionKey: selected[0] })
                  setPicking(false)
                  setSelected([])
                })
              }
            >
              Predict this
            </Button>
            <Button variant="ghost" className="px-3 py-1.5" onClick={() => setPicking(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button variant="secondary" className="w-full py-1.5" onClick={() => setPicking(true)}>
          {current ? 'Change prediction' : 'Predict the next question'}
        </Button>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

function ActionButtons({
  children,
  error,
}: {
  children: React.ReactNode
  error: string | null
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">{children}</div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

function CurseAction(props: HiderCurseActionsProps & { curse: HideAndSeekActiveCurseRow }) {
  const { gameId, curse, round, picks, usedQuestionKeys, gameSize, now, onChanged } = props
  const { busy, error, run } = useRunner(onChanged)
  const effect = curse.effect
  const state = curse.state

  switch (effect.kind) {
    case 'rearrange_deck':
      return state.pending ? <RearrangeDeck gameId={gameId} curse={curse} onChanged={onChanged} /> : null
    case 'search_deck':
      return state.pending ? <SearchDeck gameId={gameId} curse={curse} onChanged={onChanged} /> : null
    case 'predict_questions':
      return (
        <Predict
          gameId={gameId}
          curse={curse}
          current={picks.find((p) => p.kind === 'prediction' && !p.resolved_at)}
          usedQuestionKeys={usedQuestionKeys}
          gameSize={gameSize}
          onChanged={onChanged}
        />
      )
    case 'trap_question': {
      const trap = picks.find((p) => p.kind === 'trap' && p.active_curse_id === curse.id)
      if (!trap) return null
      return (
        <p className="text-xs text-ink">
          {trap.resolved_at ? 'Sprung on: ' : 'Your trap: '}
          <span className="font-medium">“{promptFor(trap.question_key)}”</span>
        </p>
      )
    }
    case 'guess_or_freeze':
      if (state.stage !== 'guessing' || !isCurseActive(curse, now)) return null
      return (
        <ActionButtons error={error}>
          <Button className="flex-1 py-1.5" disabled={busy} onClick={() => run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'long_shot', verdict: 'correct' }))}>
            They guessed right
          </Button>
          <Button variant="secondary" className="flex-1 py-1.5" disabled={busy} onClick={() => run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'long_shot', verdict: 'wrong' }))}>
            Wrong -- freeze them
          </Button>
        </ActionButtons>
      )
    case 'penalty_bonus':
      if (state.claimed || state.fizzled) return null
      return (
        <ActionButtons error={error}>
          <Button
            variant="secondary"
            className="flex-1 py-1.5"
            disabled={busy}
            onClick={() => {
              if (confirm(`Claim +${effect.minutes} minutes? Only if the seekers actually broke ${curse.name}.`)) {
                run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'claim_penalty' }))
              }
            }}
          >
            They broke it -- claim +{effect.minutes} min
          </Button>
        </ActionButtons>
      )
    case 'sniper': {
      if (state.stage !== 'window') return null
      const windowOpen = curse.expires_at ? secondsUntil(curse.expires_at) > 0 : false
      if (round.found_claimed_at) return null
      return (
        <ActionButtons error={error}>
          <Button
            className="flex-1 py-1.5"
            disabled={busy || windowOpen}
            onClick={() => run(() => cardAction({ gameId, activeCurseId: curse.id, action: 'sniper_reward' }))}
          >
            {windowOpen && curse.expires_at
              ? `Seekers have ${formatCountdown(secondsUntil(curse.expires_at))}`
              : `They missed -- draw & keep ${effect.reward}`}
          </Button>
        </ActionButtons>
      )
    }
    default:
      return null
  }
}

const HAS_ACTION = new Set(['rearrange_deck', 'search_deck', 'predict_questions', 'trap_question', 'guess_or_freeze', 'penalty_bonus', 'sniper'])

// The hiders' follow-ups to curses they've already cast: reordering or
// searching the deck, predicting questions, calling a Long Shot guess,
// claiming an Egg Partner / Lemon Phylactery bonus, collecting a Sniper
// reward. Each one renders only while it has something to do.
//
// Also the only place curses hidden from the seekers show up (the shared
// curse list leaves them out), so those stay listed all round with what they
// did.
export function HiderCurseActions(props: HiderCurseActionsProps) {
  const needsAction = props.curses.filter((c) => {
    if (!HAS_ACTION.has(c.effect.kind) || c.state.fizzled) return false
    if (c.effect.kind === 'penalty_bonus') return !c.state.claimed
    if (c.effect.kind === 'predict_questions') return isCurseActive(c, props.now)
    if (c.effect.kind === 'search_deck' || c.effect.kind === 'rearrange_deck') return c.state.pending === true
    if (c.effect.kind === 'guess_or_freeze') return c.state.stage === 'guessing' && isCurseActive(c, props.now)
    if (c.effect.kind === 'sniper') return c.state.stage === 'window' && !props.round.found_claimed_at
    return true
  })
  const relevant = props.curses.filter((c) => needsAction.includes(c) || (c.hidden_from_seekers && !c.state.fizzled))
  if (relevant.length === 0 || props.round.status !== 'active') return null

  return (
    <div className="rounded-xl border border-accent/40 bg-accent/[0.06] p-4">
      <h3 className="text-xs font-medium tracking-wide text-accent uppercase">Your curses in play</h3>
      <ul className="mt-3 space-y-3">
        {relevant.map((curse) => (
          <li key={curse.id} className="space-y-1.5">
            <p className="flex items-start justify-between gap-2 text-sm font-medium text-ink">
              <span>{curse.name}</span>
              {curse.hidden_from_seekers && (
                <span className="shrink-0 text-[11px] font-normal text-faint">
                  {isCurseActive(curse, props.now) ? 'Hidden from seekers' : 'Done · hidden from seekers'}
                </span>
              )}
            </p>
            {needsAction.includes(curse) ? (
              <CurseAction {...props} curse={curse} />
            ) : (
              <p className="text-xs text-muted">{curseStatus(curse) ?? curse.description}</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
