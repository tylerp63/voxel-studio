import { clockLabel, suggest } from '../doctor.ts'
import type { Suggestion } from '../doctor.ts'
import type { Timeline, Word } from '../types.ts'

export function Doctor({ timeline, words, hidden, onDismiss, onShow, onApply }: {
  timeline: Timeline
  words: Word[]
  hidden: ReadonlySet<string>
  onDismiss: (id: string) => void
  onShow: (card: Suggestion) => void
  onApply: (card: Suggestion) => void
}) {
  const cards = suggest(timeline, words).filter(c => !hidden.has(c.id))

  return (
    <section className="doc" aria-label="Suggested edits">
      <header className="doc-head">
        <h2>Suggested edits</h2>
      </header>
      <p className="dim doc-lead">These checks look at the opening, piled-up sounds, copies of the same sound, fast captions, and long pauses. Apply shows up only when the change is exact. You can undo it.</p>
      {cards.length === 0 && <p className="doc-empty">Nothing left to flag on this video.</p>}
      {cards.map(card => (
        <article key={card.id} className="doc-card">
          <h3>{card.title}</h3>
          <p>{card.detail}</p>
          <p className="dim num">{clockLabel(card.at)}</p>
          <div className="doc-actions">
            <button type="button" onClick={() => onShow(card)}>Show me</button>
            {card.apply && <button type="button" className="primary" onClick={() => onApply(card)}>Apply</button>}
            <button type="button" onClick={() => onDismiss(card.id)}>Dismiss</button>
          </div>
        </article>
      ))}
    </section>
  )
}
