import { useState } from 'react'
import { Button } from '@/components/Button'
import { TextInput } from '@/components/Field'
import { formatCost, HIDE_AND_SEEK_QUESTIONS } from '../../../../content/hide-and-seek/questions'
import { answerQuestion } from '../api'
import { rewardPreview } from '../cardRules'
import type { HideAndSeekActiveCurseRow, HideAndSeekQuestionRow, HideAndSeekRole, HideAndSeekRoundRow } from '../types'

interface QuestionLogProps {
  gameId: string
  // All of this round's questions, oldest first -- Q-numbers come from this
  // order, so they match the map's ask points whatever `show` filters to.
  questions: HideAndSeekQuestionRow[]
  show?: 'all' | 'pending' | 'answered' | 'latest'
  myRole: HideAndSeekRole | null
  round: HideAndSeekRoundRow
  // This round's curses, for the reward preview (Divine Blessing keeps all).
  curses: HideAndSeekActiveCurseRow[]
  now: number
  playerNames: Record<string, string>
  onAnswered: () => Promise<unknown>
}

interface AnswerFormProps {
  gameId: string
  question: HideAndSeekQuestionRow
  round: HideAndSeekRoundRow
  curses: HideAndSeekActiveCurseRow[]
  now: number
  onAnswered: () => Promise<unknown>
}

function AnswerForm({ gameId, question, round, curses, now, onAnswered }: AnswerFormProps) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Display only -- looked up live since the asked row doesn't snapshot it.
  const minutes = HIDE_AND_SEEK_QUESTIONS.find((q) => q.id === question.question_key)?.minutes
  const reward = rewardPreview(round, question, curses, now)

  async function submit(answer: string) {
    if (!answer.trim()) return
    setBusy(true)
    setError(null)
    try {
      await answerQuestion({ gameId, questionId: question.id, answer })
      await onAnswered()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to answer.')
      setBusy(false)
    }
  }

  return (
    <div className="mt-2.5 space-y-2">
      {question.answer_options ? (
        <div className="flex flex-wrap gap-2">
          {question.answer_options.map((option) => (
            <Button key={option} className="flex-1" disabled={busy} onClick={() => submit(option)}>
              {option}
            </Button>
          ))}
        </div>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit(text)
          }}
        >
          <TextInput value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder="Your answer" />
          <Button type="submit" disabled={busy || !text.trim()}>
            Send
          </Button>
        </form>
      )}
      <p className="text-xs text-faint">
        {minutes !== undefined && `You have ${minutes} minutes to answer. `}
        {reward.reason && `${reward.reason} `}
        {reward.draw > 0 && `Answering earns you a card draw (${formatCost({ draw: reward.draw, keep: reward.keep })}).`}
      </p>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

// Answers this short sit in a badge beside the question; longer free-text
// answers (Tentacles) get their own line.
const BADGE_ANSWER = 14

function Badge({ tone, children }: { tone: 'answer' | 'waiting' | 'muted'; children: React.ReactNode }) {
  const tones = {
    answer: 'bg-accent/15 font-medium text-ink',
    waiting: 'border border-accent/40 text-accent',
    muted: 'bg-surface-hover text-muted',
  }
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs whitespace-nowrap ${tones[tone]}`}>{children}</span>
}

// Every question asked this round with its answer, newest first. For the
// hiders, the unanswered one (there's at most one) gets the answer controls
// inline. `latest` shows just the most recent question, for the seekers'
// phone layout where the full log sits below the map.
export function QuestionLog({ gameId, questions, show = 'all', myRole, round, curses, now, playerNames, onAnswered }: QuestionLogProps) {
  const numbered = questions
    .map((q, i) => ({ q, n: i + 1 }))
    .filter(({ q }) => (show === 'pending' ? !q.answered_at : show === 'answered' ? Boolean(q.answered_at) : true))
  const shown = show === 'latest' ? numbered.slice(-1) : numbered

  if (shown.length === 0) {
    if (show === 'pending' || show === 'latest') return null
    return (
      <div className="rounded-xl border border-border bg-surface p-4">
        <h3 className="text-xs font-medium tracking-wide text-faint uppercase">Questions</h3>
        <p className="mt-2 text-sm text-muted">No {show === 'answered' ? 'answered ' : ''}questions yet this round.</p>
      </div>
    )
  }

  const title = show === 'pending' ? 'The seekers asked' : show === 'latest' ? 'Latest question' : 'Questions'

  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <h3 className="text-xs font-medium tracking-wide text-faint uppercase">{title}</h3>
      <ol className="mt-3 space-y-2">
        {[...shown].reverse().map(({ q, n }) => {
          const pending = !q.answered_at
          const asker = q.asked_by_player_id ? playerNames[q.asked_by_player_id] : null
          const longAnswer = !pending && !q.vetoed && (q.answer ?? '').length > BADGE_ANSWER
          const answering = pending && myRole === 'hider'
          return (
            <li
              key={q.id}
              className={`rounded-lg border px-3 py-2.5 ${pending ? 'border-accent/40 bg-accent/[0.06]' : 'border-border'}`}
            >
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 w-6 shrink-0 font-display text-xs text-faint">Q{n}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink">{q.prompt}</p>
                  <p className="mt-0.5 text-xs text-faint">
                    {new Date(q.asked_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    {asker ? ` · ${asker}` : ''}
                    {q.asked_from_lat !== null ? ' · on the map' : ''}
                    {/* What a question pays the hiders is their business. */}
                    {q.is_free && myRole === 'hider' ? ' · free question' : ''}
                  </p>
                </div>
                {q.vetoed ? (
                  <Badge tone="muted">Vetoed</Badge>
                ) : pending ? (
                  !answering && <Badge tone="waiting">Waiting…</Badge>
                ) : (
                  !longAnswer && <Badge tone="answer">{q.answer}</Badge>
                )}
              </div>
              {longAnswer && (
                <p className="mt-1.5 ml-8.5 text-sm text-ink">
                  <span className="text-muted">Answer: </span>
                  <span className="font-medium">{q.answer}</span>
                </p>
              )}
              {q.notes.length > 0 && (
                <ul className="mt-1.5 ml-8.5 space-y-0.5">
                  {q.notes.map((note, i) => (
                    <li key={i} className="text-xs text-accent">
                      {note}
                    </li>
                  ))}
                </ul>
              )}
              {q.vetoed && <p className="mt-1 ml-8.5 text-xs text-muted">No answer, and the question stays used.</p>}
              {answering && !q.vetoed && (
                <AnswerForm gameId={gameId} question={q} round={round} curses={curses} now={now} onAnswered={onAnswered} />
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
