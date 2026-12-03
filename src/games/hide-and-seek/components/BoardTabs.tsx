import { useEffect, useRef } from 'react'

export interface BoardTab<K extends string> {
  key: K
  label: string
  // A small dot on the tab, e.g. "you can ask a question now".
  dot?: boolean
}

interface BoardTabsProps<K extends string> {
  tabs: BoardTab<K>[]
  active: K
  onChange: (key: K) => void
}

// Tabs that split the board into pages. The bar sticks to the top of the
// screen, and switching tabs (by tap or by the board, e.g. after asking)
// from further down the page jumps back up so the new tab starts at its top.
export function BoardTabs<K extends string>({ tabs, active, onChange }: BoardTabsProps<K>) {
  // Marks where the bar sits before it sticks.
  const anchorRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef(active)

  useEffect(() => {
    if (shownRef.current === active) return
    shownRef.current = active
    const anchor = anchorRef.current
    if (anchor && anchor.getBoundingClientRect().top < 0) anchor.scrollIntoView({ block: 'start' })
  }, [active])

  return (
    <>
      <div ref={anchorRef} />
      <div className="sticky top-0 z-20 bg-canvas py-2">
        <div role="tablist" className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl border border-border bg-surface p-1">
          {tabs.map((tab) => {
            const selected = tab.key === active
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onChange(tab.key)}
                className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  selected ? 'bg-accent text-accent-ink' : 'text-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                {tab.label}
                {tab.dot && <span className={`h-2 w-2 rounded-full ${selected ? 'bg-accent-ink' : 'bg-accent'}`} />}
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}
