import { useState } from 'react'
import { Button } from '@/components/Button'
import { formatCountdown, secondsUntil } from '@/lib/time'
import { clearCurse } from '../api'
import { curseStatus } from '../cardRules'
import { isCurseActive, isCurseClearable, type HideAndSeekActiveCurseRow, type HideAndSeekRole } from '../types'
import { CurseTags } from './CurseHand'

interface ActiveCursesProps {
  gameId: string
  // Every curse played this round, live or not -- the ended ones go in the history.
  // Curses hidden from the seekers are left out here; the hiders see those in
  // HiderCurseActions.
  curses: HideAndSeekActiveCurseRow[]
  roundActive: boolean
  myRole: HideAndSeekRole | null
  now: number
  onChanged: () => Promise<unknown>
}

// On a phone, descriptions longer than this start clamped to two lines, with a "More" toggle.
const LONG_DESCRIPTION = 120

function endedLabel(curse: HideAndSeekActiveCurseRow): string {
  if (curse.state.fizzled) return `Fizzled (rolled ${curse.state.roll})`
  if (curse.cleared_at) return 'Cleared'
  return 'Ran out'
}

// Curses on the seekers. Timed ones count down and end on their own; task
// curses wait for a seeker to tap "Curse cleared"; round-long ones just stand.
// Ended and fizzled curses collapse into a history underneath. Rendered by
// the board on a ticking `now`, so the countdowns stay live.
export function ActiveCurses({ gameId, curses: played, roundActive, myRole, now, onChanged }: ActiveCursesProps) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  function toggleExpanded(id: string) {
    const next = new Set(expanded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExpanded(next)
  }

  // Both teams see the same list: only the curses the seekers have to deal with.
  const curses = played.filter((c) => !c.hidden_from_seekers)

  const live = roundActive ? curses.filter((c) => isCurseActive(c, now)) : []
  const ended = curses.filter((c) => !live.includes(c)).reverse()
  if (curses.length === 0) return null

  // Curse of the Long Shot: frozen seekers can't work on clearing other curses.
  const frozenBy = live.find((c) => c.effect.kind === 'guess_or_freeze' && c.state.stage === 'frozen')

  async function markCleared(curse: HideAndSeekActiveCurseRow) {
    setBusyId(curse.id)
    setError(null)
    try {
      await clearCurse({ gameId, activeCurseId: curse.id })
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear curse.')
    } finally {
      setBusyId(null)
    }
  }

  const history = ended.length > 0 && (
    <details className={live.length > 0 ? 'mt-3' : ''}>
      <summary className="cursor-pointer text-xs text-faint">
        {ended.length} earlier curse{ended.length === 1 ? '' : 's'} this round
      </summary>
      <ul className="mt-2 space-y-1.5">
        {ended.map((curse) => {
          const status = curseStatus(curse)
          return (
            <li key={curse.id} className="rounded-lg border border-border px-3 py-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <span className="text-ink">{curse.name}</span>
                <span className="shrink-0 text-faint">{endedLabel(curse)}</span>
              </div>
              {status && !curse.state.fizzled && <p className="mt-0.5 text-muted">{status}</p>}
            </li>
          )
        })}
      </ul>
    </details>
  )

  if (live.length === 0) {
    return <div className="rounded-xl border border-border bg-surface px-4 py-3">{history}</div>
  }

  return (
    <div className="rounded-xl border border-danger/40 bg-danger/[0.06] p-4">
      <h3 className="text-xs font-medium tracking-wide text-danger uppercase">
        {myRole === 'seeker' ? "You're cursed" : 'Curses on the seekers'}
      </h3>
      <ul className="mt-3 space-y-2.5">
        {live.map((curse) => {
          const status = curseStatus(curse)
          return (
            <li key={curse.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium text-ink">{curse.name}</span>
                {curse.expires_at ? (
                  <span className="font-display text-sm tabular-nums text-danger">
                    {formatCountdown(secondsUntil(curse.expires_at))}
                  </span>
                ) : (
                  <CurseTags
                    clearMode={curse.clear_mode}
                    durationMinutes={curse.duration_minutes}
                    blocksQuestions={curse.blocks_questions}
                  />
                )}
              </div>
              {curse.description.length > LONG_DESCRIPTION ? (
                <p className="mt-1 text-xs text-muted">
                  <span className={expanded.has(curse.id) ? '' : 'line-clamp-2 sm:line-clamp-none'}>{curse.description}</span>
                  <button
                    type="button"
                    className="mt-0.5 font-medium text-ink underline-offset-2 hover:underline sm:hidden"
                    onClick={() => toggleExpanded(curse.id)}
                  >
                    {expanded.has(curse.id) ? 'Less' : 'More'}
                  </button>
                </p>
              ) : (
                <p className="mt-1 text-xs text-muted">{curse.description}</p>
              )}

              {status && <p className="mt-1.5 text-xs font-medium text-ink">{status}</p>}

              {curse.benchmark_value && (
                <p className="mt-1.5 text-sm text-ink">
                  <span className="text-muted">The hiders' mark: </span>
                  <span className="font-medium">{curse.benchmark_value}</span>
                </p>
              )}

              {curse.notes && (
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-xs text-faint">Fine print</summary>
                  <p className="mt-1 text-xs text-muted">{curse.notes}</p>
                </details>
              )}

              {curse.blocks_questions && (
                <p className="mt-1.5 text-xs text-danger">
                  {curse.expires_at ? 'No questions until this runs out.' : 'No questions until this is cleared.'}
                </p>
              )}

              {myRole === 'seeker' && isCurseClearable(curse) && (
                <Button
                  variant="secondary"
                  className="mt-2 w-full py-1.5"
                  disabled={busyId !== null || Boolean(frozenBy)}
                  title={frozenBy ? `Frozen by ${frozenBy.name} -- no progress on curses until it runs out.` : undefined}
                  onClick={() => markCleared(curse)}
                >
                  {busyId === curse.id ? 'Clearing…' : frozenBy ? 'Frozen' : 'Curse cleared'}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {history}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </div>
  )
}
