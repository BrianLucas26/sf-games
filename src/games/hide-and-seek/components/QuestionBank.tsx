import { useMemo, useState } from 'react'
import { Button } from '@/components/Button'
import { TextInput } from '@/components/Field'
import {
  CATEGORY_PROMPTS,
  formatCost,
  questionsForSize,
  type HideAndSeekQuestion,
} from '../../../../content/hide-and-seek/questions'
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

// Labels this short fit three (or five) to a row.
const SHORT_LABEL = 12

interface Category {
  name: string
  prompt: string | null
  // Shown once in the header when every question in the category shares it.
  cost: string | null
  minutes: number | null
  groups: { name: string | null; questions: HideAndSeekQuestion[] }[]
  questions: HideAndSeekQuestion[]
  compact: boolean
}

function buildCategories(questions: HideAndSeekQuestion[]): Category[] {
  const byName = new Map<string, HideAndSeekQuestion[]>()
  for (const q of questions) byName.set(q.category, [...(byName.get(q.category) ?? []), q])

  return [...byName.entries()].map(([name, list]) => {
    const groups: Category['groups'] = []
    for (const q of list) {
      const name = q.group ?? null
      const last = groups[groups.length - 1]
      if (last && last.name === name) last.questions.push(q)
      else groups.push({ name, questions: [q] })
    }
    const costs = new Set(list.map((q) => formatCost(q.cost)))
    const minutes = new Set(list.map((q) => q.minutes))
    return {
      name,
      prompt: CATEGORY_PROMPTS[name] ?? null,
      cost: costs.size === 1 ? [...costs][0] : null,
      minutes: minutes.size === 1 ? [...minutes][0] : null,
      groups,
      questions: list,
      compact: list.every((q) => (q.label ?? q.prompt).length <= SHORT_LABEL),
    }
  })
}

// The seekers' question bank for this game's size. One category at a time
// (picked from a row of pills), its prompt shown once with the options as
// short labels underneath, split into sub-groups where the content has them.
// Picking one opens a panel pinned to the bottom of the screen with the full
// question and the Ask button -- a second, explicit tap, so a stray tap on a
// phone can't burn a question.
export function QuestionBank({ gameId, gameSize, askedKeys, lockedReason, locks, onAsked }: QuestionBankProps) {
  const categories = useMemo(() => buildCategories(questionsForSize(gameSize)), [gameSize])
  const [categoryName, setCategoryName] = useState(categories[0]?.name ?? '')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [confirmed, setConfirmed] = useState<Set<AskConfirmation>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const category = categories.find((c) => c.name === categoryName) ?? categories[0]

  function select(key: string | null) {
    setSelectedKey(key)
    setInput('')
    setConfirmed(new Set())
    setError(null)
  }

  // Why one question can't be asked right now, beyond the board-wide lock.
  function blockedReason(q: HideAndSeekQuestion): string | null {
    if (askedKeys.has(q.id)) return 'Asked'
    const banned = locks.banned.get(q.id)
    if (banned) return banned
    if (locks.disabledCategory?.category === q.category) return `Off: ${locks.disabledCategory.by}`
    return null
  }

  const leftIn = (c: Category) => c.questions.filter((q) => !blockedReason(q)).length

  // Drop the selection if a teammate asks it (or a curse takes it) meanwhile.
  const selected = category?.questions.find((q) => q.id === selectedKey && !blockedReason(q)) ?? null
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

  if (!category) return null
  const categoryOff = locks.disabledCategory?.category === category.name ? locks.disabledCategory : null

  return (
    <div className="space-y-3">
      {lockedReason && (
        <p className="rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-muted">{lockedReason}</p>
      )}

      {/* Category pills -- they wrap, so every category stays in view on a phone. */}
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Question categories">
        {categories.map((c) => {
          const active = c.name === category.name
          const left = leftIn(c)
          return (
            <button
              key={c.name}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setCategoryName(c.name)
                select(null)
              }}
              className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-medium transition-colors ${
                active ? 'border-accent bg-accent/15 text-ink' : 'border-border-strong text-muted hover:text-ink'
              }`}
            >
              {c.name}
              <span className={`text-xs tabular-nums ${left === 0 ? 'text-faint' : active ? 'text-accent' : 'text-faint'}`}>
                {left}
              </span>
            </button>
          )
        })}
      </div>

      <section className="rounded-xl border border-border bg-surface p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="font-display text-base font-semibold text-ink">{category.name}</h3>
          <span className="shrink-0 text-xs text-faint">
            {[category.cost, category.minutes !== null && `${category.minutes} min to answer`].filter(Boolean).join(' · ')}
          </span>
        </div>
        {category.prompt && <p className="mt-1 text-sm text-muted">{category.prompt}</p>}
        {categoryOff && (
          <p className="mt-2 rounded-lg border border-danger/40 bg-danger/[0.06] px-3 py-2 text-xs text-danger">
            Off right now: {categoryOff.by}.
          </p>
        )}

        <div className="mt-3 space-y-3">
          {category.groups.map((group, i) => (
            <div key={group.name ?? i}>
              {group.name && (
                <p className="mb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{group.name}</p>
              )}
              <div className={`grid gap-1.5 ${category.compact ? 'grid-cols-3 sm:grid-cols-5 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'}`}>
                {group.questions.map((q) => {
                  const blocked = blockedReason(q)
                  const isSelected = selected?.id === q.id
                  return (
                    <button
                      key={q.id}
                      type="button"
                      disabled={blocked !== null}
                      title={blocked ?? q.prompt.replace('{input}', '___')}
                      onClick={() => select(isSelected ? null : q.id)}
                      className={`min-h-11 rounded-lg border px-2.5 py-2 text-left text-sm leading-snug transition-colors ${
                        blocked
                          ? 'cursor-not-allowed border-border text-faint opacity-50'
                          : isSelected
                            ? 'border-accent bg-accent/15 text-ink ring-1 ring-accent'
                            : 'border-border text-ink hover:border-border-strong hover:bg-surface-hover'
                      }`}
                    >
                      <span className={blocked === 'Asked' ? 'line-through' : ''}>{q.label ?? q.prompt}</span>
                      {blocked !== 'Asked' && locks.banned.has(q.id) && <span className="block text-[11px]">Banned</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      {selected && (
        <div className="sticky bottom-0 z-10 rounded-t-xl border border-accent/50 bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-12px_32px_rgba(0,0,0,0.25)]">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-ink">{selected.prompt.replace('{input}', '___')}</p>
            <button
              type="button"
              onClick={() => select(null)}
              className="-mt-1 -mr-1 shrink-0 px-1 text-lg leading-none text-faint hover:text-ink"
              aria-label="Close"
            >
              ×
            </button>
          </div>
          {selected.description && <p className="mt-1 text-xs text-muted">{selected.description}</p>}
          <p className="mt-1 text-xs text-faint">
            {formatCost(selected.cost)} for the hiders · {selected.minutes} min to answer
          </p>

          <div className="mt-3 space-y-2">
            {selected.input && (
              <TextInput
                aria-label={selected.input.label}
                value={input}
                maxLength={selected.input.maxLength}
                placeholder={selected.input.placeholder}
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
              <p className="text-xs text-faint">{locks.needsLocation}: your location is checked against the circles on the map.</p>
            )}
            {lockedReason && <p className="text-xs text-muted">{lockedReason}</p>}
            <Button
              className="w-full"
              disabled={busy || Boolean(lockedReason) || unconfirmed.length > 0 || (Boolean(selected.input) && !input.trim())}
              onClick={() => ask(selected)}
            >
              {busy ? 'Asking…' : 'Ask this question'}
            </Button>
            {error && <p className="text-xs text-danger">{error}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
