import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { PlayIcon, PlusIcon, StopIcon } from './icons.tsx'
import { scrollTopToReveal, windowRange } from './logic.ts'
import type { SoundRow } from './logic.ts'
import './panels.css'

export const ROW_H = 40

interface Props {
  label: string
  rows: SoundRow[]
  selectedKey: string | null
  playingKey: string | null
  addLabel: string
  emptyText: string
  /** Select the row and play it. */
  onSelect: (row: SoundRow) => void
  onToggle: (row: SoundRow) => void
  onAdd: (row: SoundRow) => void
}

/** A list that only draws the rows in view. Rows have a fixed height. */
export function SoundList({ label, rows, selectedKey, playingKey, addLabel, emptyText, onSelect, onToggle, onAdd }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(400)
  const selected = selectedKey === null ? -1 : rows.findIndex(r => r.key === selectedKey)

  const empty = rows.length === 0
  useLayoutEffect(() => {
    const el = box.current
    if (empty || !el) return
    setViewH(el.clientHeight)
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [empty])

  useEffect(() => {
    const el = box.current
    if (el && selected >= 0) el.scrollTop = scrollTopToReveal(selected, ROW_H, el.scrollTop, el.clientHeight)
  }, [selected])

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const handled = () => { e.preventDefault(); e.stopPropagation() }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      handled()
      const next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, selected + 1) : Math.max(0, selected - 1)
      if (rows[next]) onSelect(rows[next])
    } else if (e.key === 'Enter' && rows[selected]) {
      handled()
      onAdd(rows[selected])
    } else if (e.key === ' ' && rows[selected]) {
      handled()
      onToggle(rows[selected])
    }
  }

  if (empty) return <p className="lib-empty dim">{emptyText}</p>

  const { start, end } = windowRange(scrollTop, viewH, ROW_H, rows.length)
  const keepFocus = (e: { preventDefault: () => void }) => { e.preventDefault(); box.current?.focus() }

  return (
    <div
      ref={box}
      className="lib-list"
      role="listbox"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={selected >= 0 ? `lib-row-${selected}` : undefined}
      onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div className="lib-spacer" style={{ height: rows.length * ROW_H }}>
        {rows.slice(start, end).map((row, k) => {
          const i = start + k
          const playing = playingKey === row.key
          return (
            <div
              key={row.key}
              id={`lib-row-${i}`}
              role="option"
              aria-selected={i === selected}
              className="lib-row"
              style={{ top: i * ROW_H, height: ROW_H }}
              onClick={() => onSelect(row)}
            >
              <button
                type="button"
                tabIndex={-1}
                className="lib-play quiet"
                aria-label={`${playing ? 'Stop' : 'Play'} ${row.name}`}
                onMouseDown={keepFocus}
                onClick={e => { e.stopPropagation(); onToggle(row) }}
              >
                {playing ? <StopIcon /> : <PlayIcon />}
              </button>
              <span className="lib-text">
                <span className="lib-name">{row.name}</span>
                {row.sub && <span className="lib-sub dim">{row.sub}</span>}
              </span>
              <button
                type="button"
                tabIndex={-1}
                className="lib-add"
                aria-label={`${addLabel} ${row.name}`}
                onMouseDown={keepFocus}
                onClick={e => { e.stopPropagation(); onAdd(row) }}
              >
                {addLabel === 'Add' && <PlusIcon />}{addLabel}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
