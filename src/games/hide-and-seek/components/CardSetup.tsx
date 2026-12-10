// The host's optional deck setup in the lobby: which curse sets are in, whether
// curses that cost money are left out, and how many copies of each power-up.
// Stored in games.settings as HideAndSeekDeckSettings; time bonuses always stay in.
import { useState, type ReactNode } from 'react'
import { HIDE_AND_SEEK_CURSES } from '../../../../content/hide-and-seek/curses'
import {
  CURSE_EXPANSIONS,
  curseIncluded,
  MAX_POWERUP_COPIES,
  powerupCopies,
  type HideAndSeekDeckSettings,
} from '../../../../content/hide-and-seek/deck'
import { HIDE_AND_SEEK_POWERUPS, type HideAndSeekPowerup } from '../../../../content/hide-and-seek/powerups'
import { HIDE_AND_SEEK_TIME_BONUSES } from '../../../../content/hide-and-seek/time-bonuses'

// "Anonymous Benefactor, Egg Partner, ..." -- the curses the money option leaves out.
const MONEY_CURSE_NAMES = HIDE_AND_SEEK_CURSES.filter((c) => c.costsMoney)
  .map((c) => c.name.replace(/^Curse of (the )?/, ''))
  .join(', ')

export function CardSetup({
  settings,
  onChange,
}: {
  settings: HideAndSeekDeckSettings
  onChange: (next: HideAndSeekDeckSettings) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)

  const curseCount = HIDE_AND_SEEK_CURSES.filter((c) => curseIncluded(c, settings))
    .reduce((sum, c) => sum + (c.copies ?? 1), 0)

  const excludeMoney = settings.exclude_money_curses === true

  // A set's count follows the money option, so it always says what that box adds.
  function curseCountFor(id: string): number {
    return HIDE_AND_SEEK_CURSES.filter((c) => c.expansion === id && !(excludeMoney && c.costsMoney))
      .reduce((sum, c) => sum + (c.copies ?? 1), 0)
  }

  const powerupCount = HIDE_AND_SEEK_POWERUPS.reduce(
    (sum, p) => sum + powerupCopies(p, settings),
    0,
  )

  const bonusCount = HIDE_AND_SEEK_TIME_BONUSES.reduce((sum, b) => sum + b.copies, 0)

  const enabled: string[] = settings.curse_expansions ?? CURSE_EXPANSIONS.map((e) => e.id)

  const hasPowerupChanges = settings.powerup_copies != null && Object.keys(settings.powerup_copies).length > 0

  const isStandard = settings.curse_expansions === undefined && !excludeMoney && !hasPowerupChanges

  function toggleExpansion(id: string, on: boolean): void {
    const next = CURSE_EXPANSIONS.map((e) => e.id).filter((x) => (x === id ? on : enabled.includes(x)))
    onChange({ ...settings, curse_expansions: next.length === CURSE_EXPANSIONS.length ? undefined : next })
  }

  function toggleMoney(on: boolean): void {
    onChange({ ...settings, exclude_money_curses: on ? true : undefined })
  }

  function setCopies(powerup: HideAndSeekPowerup, n: number): void {
    const copies = { ...(settings.powerup_copies ?? {}) }
    if (n === powerup.copies) {
      delete copies[powerup.id]
    } else {
      copies[powerup.id] = n
    }
    onChange({ ...settings, powerup_copies: Object.keys(copies).length > 0 ? copies : undefined })
  }

  function resetPowerups(): void {
    onChange({ ...settings, powerup_copies: undefined })
  }

  return (
    <div className="rounded-lg border border-border-strong">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover"
      >
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="text-xs font-medium tracking-wide text-muted uppercase">Card setup</span>
            <span
              className={`rounded-full px-1.5 py-px text-[10px] font-medium tracking-wide uppercase ${
                isStandard ? 'bg-surface-hover text-faint' : 'bg-accent/15 text-accent'
              }`}
            >
              {isStandard ? 'Standard' : 'Custom'}
            </span>
          </span>
          <span className="mt-0.5 block text-sm text-ink">
            {curseCount} curses · {powerupCount} power-ups
          </span>
        </span>
        <svg
          className={`h-4 w-4 shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {open && (
        <div className="space-y-5 border-t border-border px-3 pt-4 pb-3">
          {/* Curses section */}
          <section>
            <h4 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Curses</h4>
            <div className="grid grid-cols-2 gap-2">
              {CURSE_EXPANSIONS.map((exp) => {
                const checked = enabled.includes(exp.id)
                return (
                  <label
                    key={exp.id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                      checked ? 'border-accent/60 bg-accent/10' : 'border-border-strong hover:bg-surface-hover'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-accent"
                      checked={checked}
                      onChange={(e) => toggleExpansion(exp.id, e.target.checked)}
                    />
                    <span>
                      <span className="block text-sm font-medium text-ink">{exp.label}</span>
                      <span className="block text-xs text-faint">{curseCountFor(exp.id)} curses</span>
                    </span>
                  </label>
                )
              })}
            </div>
            <label
              className={`mt-2 flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                excludeMoney ? 'border-accent/60 bg-accent/10' : 'border-border-strong hover:bg-surface-hover'
              }`}
            >
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={excludeMoney}
                onChange={(e) => toggleMoney(e.target.checked)}
              />
              <span>
                <span className="block text-sm font-medium text-ink">Leave out curses that cost money</span>
                <span className="block text-xs text-faint">{MONEY_CURSE_NAMES}</span>
              </span>
            </label>
            {curseCount === 0 && (
              <p className="mt-2 text-xs text-faint">
                No curses: the hiders will only draw time bonuses and power-ups.
              </p>
            )}
          </section>

          {/* Power-ups section */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-medium tracking-wide text-muted uppercase">Power-ups</h4>
              {hasPowerupChanges && (
                <button type="button" className="text-xs text-muted hover:text-ink" onClick={resetPowerups}>
                  Reset to defaults
                </button>
              )}
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border-strong">
              {HIDE_AND_SEEK_POWERUPS.map((p) => {
                const n = powerupCopies(p, settings)
                return (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0" title={p.description}>
                      <span className={`block text-sm ${n === 0 ? 'text-faint line-through' : 'text-ink'}`}>{p.name}</span>
                      {n !== p.copies && <span className="block text-xs text-faint">Default {p.copies}</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <StepButton label={`One fewer ${p.name}`} disabled={n <= 0} onClick={() => setCopies(p, n - 1)}>
                        −
                      </StepButton>
                      <span className="w-7 text-center text-sm text-ink tabular-nums">{n}</span>
                      <StepButton label={`One more ${p.name}`} disabled={n >= MAX_POWERUP_COPIES} onClick={() => setCopies(p, n + 1)}>
                        +
                      </StepButton>
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>

          <p className="text-xs text-faint">
            Deck: {curseCount} curses · {bonusCount} time bonuses · {powerupCount} power-ups. Time bonuses always stay in.
          </p>
        </div>
      )}
    </div>
  )
}

function StepButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-8 w-8 items-center justify-center rounded-md border border-border-strong text-base leading-none text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  )
}
