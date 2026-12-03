import { useMemo } from 'react'
import { questionsForSize, type HideAndSeekQuestion } from '../../../../content/hide-and-seek/questions'
import type { HideAndSeekGameSize } from '../types'

interface QuestionPickerProps {
  gameSize: HideAndSeekGameSize
  // Already asked (or otherwise off the table) -- shown grayed out.
  excludedKeys: Set<string>
  selected: string[]
  max: number
  // Drained Brain: every pick from a different category.
  distinctCategories?: boolean
  onChange: (keys: string[]) => void
}

// Lets the hiders pick questions from the bank for a curse: Drained Brain's
// bans, Gilded Inquiry's trap, Soothsayer's prediction. Collapsed by category
// so a 70-question bank stays usable on a phone.
export function QuestionPicker({ gameSize, excludedKeys, selected, max, distinctCategories, onChange }: QuestionPickerProps) {
  const categories = useMemo(() => {
    const groups = new Map<string, HideAndSeekQuestion[]>()
    for (const q of questionsForSize(gameSize)) groups.set(q.category, [...(groups.get(q.category) ?? []), q])
    return [...groups.entries()]
  }, [gameSize])

  const byKey = useMemo(() => new Map(questionsForSize(gameSize).map((q) => [q.id, q])), [gameSize])
  const takenCategories = new Set(selected.map((key) => byKey.get(key)?.category))

  function toggle(q: HideAndSeekQuestion) {
    if (selected.includes(q.id)) {
      onChange(selected.filter((k) => k !== q.id))
    } else if (max === 1) {
      onChange([q.id])
    } else if (selected.length < max) {
      onChange([...selected, q.id])
    }
  }

  return (
    <div className="space-y-1.5">
      {categories.map(([category, questions]) => {
        const picked = questions.filter((q) => selected.includes(q.id)).length
        return (
          <details key={category} className="rounded-lg border border-border bg-surface" open={picked > 0}>
            <summary className="flex cursor-pointer items-center justify-between px-3 py-2 text-xs font-medium text-muted">
              {category}
              {picked > 0 && <span className="text-accent">{picked} picked</span>}
            </summary>
            <ul className="space-y-1 px-2 pb-2">
              {questions.map((q) => {
                const isSelected = selected.includes(q.id)
                const blocked =
                  excludedKeys.has(q.id) || (!isSelected && distinctCategories === true && takenCategories.has(q.category))
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => toggle(q)}
                      className={`w-full rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'border-accent bg-accent/15 text-ink'
                          : blocked
                            ? 'cursor-not-allowed border-border text-faint opacity-50'
                            : 'border-border text-ink hover:border-border-strong'
                      }`}
                    >
                      {q.prompt.replace('{input}', '___')}
                    </button>
                  </li>
                )
              })}
            </ul>
          </details>
        )
      })}
    </div>
  )
}
