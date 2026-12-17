import { useCallback, useRef, useState } from 'react'
import type { Step } from './types.ts'

/** One slow thing at a time: the server also does them one by one. It goes on when you switch to another tab. */
export interface Task {
  /** What is running now, or null. */
  running: string | null
  step: Step | null
  failed: { id: string; message: string } | null
  run: (id: string, work: (onStep: (s: Step) => void) => Promise<void>) => void
}

export function useTask(): Task {
  const [running, setRunning] = useState<string | null>(null)
  const [step, setStep] = useState<Step | null>(null)
  const [failed, setFailed] = useState<Task['failed']>(null)
  const busy = useRef(false)
  const run = useCallback<Task['run']>((id, work) => {
    if (busy.current) return
    busy.current = true
    setRunning(id)
    setStep(null)
    setFailed(null)
    work(setStep)
      .catch((x: unknown) => setFailed({ id, message: x instanceof Error ? x.message : String(x) }))
      .finally(() => { busy.current = false; setRunning(null) })
  }, [])
  return { running, step, failed, run }
}
