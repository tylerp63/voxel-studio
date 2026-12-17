import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Step } from '../types.ts'
import type { Task } from '../useTask.ts'

export function Progress({ step, children }: { step: Step | null; children: ReactNode }) {
  const p = step?.progress ?? null
  return (
    <div role="status" className="lib-progress">
      <span>{step?.note || children}{p !== null && <span className="num"> {Math.round(p * 100)}%</span>}</span>
      <span className="lib-bar" aria-hidden="true"><span style={p === null ? undefined : { width: `${p * 100}%`, animation: 'none' }} /></span>
    </div>
  )
}

/** A button for something that costs credits or minutes. It says what it costs and asks once more before it starts. */
export function Ask({ task, id, label, cost, yes, doing, disabled, onYes }: {
  task: Task; id: string; label: string; cost: ReactNode; yes: string; doing: string; disabled?: boolean; onYes: () => void
}) {
  const [asking, setAsking] = useState(false)
  if (task.running === id) return <Progress step={task.step}>{doing}</Progress>
  return (
    <>
      {asking ? (
        <div className="lib-confirm" role="group" aria-label="Confirm">
          <p>{cost}</p>
          <div className="lib-actions">
            <button type="button" className="primary" disabled={disabled || task.running !== null} onClick={() => { setAsking(false); onYes() }}>{yes}</button>
            <button type="button" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      ) : <div><button type="button" disabled={disabled || task.running !== null} onClick={() => setAsking(true)}>{label}</button></div>}
      {task.running !== null && <p className="dim side-small">Waiting for the other task to finish first.</p>}
      {task.failed?.id === id && <p className="error" role="alert">{task.failed.message}</p>}
    </>
  )
}
