import { useMemo, useState } from 'react'
import { Button } from '@/components/Button'
import { TextInput } from '@/components/Field'
import { formatCost, questionsForSize, type HideAndSeekQuestion } from '../../../../content/hide-and-seek-questions'
import { askQuestion, type AskConfirmation } from '../api'
import type { AskLocks } from '../cardRules'
import { getCurrentLngLat } from '../map/location'
import type { HideAndSeekGameSize } from '../types'

interface QuestionBankProps {
  gameId: string
  gameSize: HideAndSeekGameSize
  askedKeys: Set<string>
  // Why asking is locked right now (hiding period, pending answer, curse, ...), or null.
  lockedReason: string | null
  // Per-question locks and ask-time checkboxes from the curses in play.
  locks: AskLocks
  onAsked: () => Promise<unknown>
}

// How long to wait for a GPS fix before asking without one -- location is a
// convenience for the hiders, not worth stalling the question over.
const LOCATION_TIMEOUT_MS = 5000

// The seekers' question bank for this game's size, grouped by category. A
// question grays out once asked this round (or once a curse takes it off the
// table). Tapping one expands it; a second explicit tap asks it, so a stray
// tap on a phone can't burn a question.
export function QuestionBank({ gameId, gameSize, askedKeys, lockedReason, locks, onAsked }: QuestionBankProps) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [confirmed, setConfirmed] = useState<Set<AskConfirmation>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const available = useMemo(() => questionsForSize(gameSize), [gameSize])

  const categories = useMemo(() => {
    const groups = new Map<string, HideAndSeekQuestion[]>()
    for (const q of available) {
      groups.set(q.category, [...(groups.get(q.category) ?? []), q])
    }
    return [...groups.entries()]
  }, [available])

  function select(key: string | null) {
    setSelectedKey(key)
    setInput('')
    setConfirmed(new Set())
  }

  // Why one question can't be asked right now, beyond the board-wide lock.
  function blockedReason(q: HideAndSeekQuestion): string | null {
    if (askedKeys.has(q.id)) return 'Asked'
    const banned = locks.banned.get(q.id)
    if (banned) return banned
    if (locks.disabledCategory?.category === q.category) return `Off: ${locks.disabledCategory.by}`
    return null
  }

  const unconfirmed = locks.confirmations.filter((c) => !confirmed.has(c.key))

  async function ask(question: HideAndSeekQuestion) {
    setBusy(true)
    setError(null)
    try {
      const location = await getCurrentLngLat(LOCATION_TIMEOUT_MS)
      if (!location && locks.needsLocation) {
        throw new Error(`${locks.needsLocation} needs your location to check where you're asking from. Turn on location and try again.`)
      }
      await askQuestion({
        gameId,
        questionKey: question.id,
        input: question.input ? input : undefined,
        location,
        confirmations: [...confirmed],
      })
      select(null)
      await onAsked()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ask question.')
    } finally {
      setBusy(false)
    }
  }

  const remaining = available.filter((q) => !blockedReason(q)).length

  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium tracking-wide text-faint uppercase">Question bank</h3>
        <span className="text-xs text-faint">{remaining} left</span>
      </div>
      {lockedReason && (
        <p className="mt-2 rounded-lg border border-border-strong bg-canvas px-3 py-2 text-xs text-muted">{lockedReason}</p>
      )}

      <div className="mt-3 space-y-4">
        {categories.map(([category, questions]) => (
          <div key={category}>
            <p className="mb-1.5 text-xs font-medium text-muted">{category}</p>
            <ul className="space-y-1.5">
              {questions.map((q) => {
                const blocked = blockedReason(q)
                const asked = blocked !== null
                const selected = selectedKey === q.id && !asked
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      disabled={asked}
                      onClick={() => select(selected ? null : q.id)}
                      className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                        asked
                          ? 'cursor-not-allowed border-border text-faint opacity-50'
                          : selected
                            ? 'border-accent bg-accent/[0.06] text-ink'
                            : 'border-border text-ink hover:border-border-strong hover:bg-surface-hover'
                      }`}
                    >
                      <span className="flex items-start justify-between gap-3">
                        <span className={blocked === 'Asked' ? 'line-through' : ''}>{q.prompt.replace('{input}', '___')}</span>
                        <span className="shrink-0 text-right text-xs text-muted">{blocked ?? formatCost(q.cost)}</span>
                      </span>
                    </button>
                    {selected && (
                      <div className="mt-1.5 space-y-2 px-1">
                        {q.description && <p className="text-xs text-muted">{q.description}</p>}
                        <p className="text-xs text-faint">Hiders have {q.minutes} minutes to answer.</p>
                        {q.input && (
                          <TextInput
                            aria-label={q.input.label}
                            value={input}
                            maxLength={q.input.maxLength}
                            placeholder={q.input.placeholder}
                            onChange={(e) => setInput(e.target.value)}
                          />
                        )}
                        {locks.confirmations.map((c) => (
                          <label key={c.key} className="flex items-start gap-2 text-xs text-ink">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={confirmed.has(c.key)}
                              onChange={(e) => {
                                const next = new Set(confirmed)
                                if (e.target.checked) next.add(c.key)
                                else next.delete(c.key)
                                setConfirmed(next)
                              }}
                            />
                            <span>
                              {c.label} <span className="text-faint">({c.by})</span>
                            </span>
                          </label>
                        ))}
                        {locks.needsLocation && (
                          <p className="text-xs text-faint">
                            {locks.needsLocation}: your location is checked against the circles on the map.
                          </p>
                        )}
                        <Button
                          className="w-full"
                          disabled={
                            busy ||
                            Boolean(lockedReason) ||
                            unconfirmed.length > 0 ||
                            (Boolean(q.input) && !input.trim())
                          }
                          onClick={() => ask(q)}
                        >
                          {busy ? 'Asking…' : 'Ask this question'}
                        </Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>

      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </div>
  )
}
