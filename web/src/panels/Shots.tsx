import { useEffect, useState } from 'react'
import { stamp } from '../clips.ts'
import type { Engine } from '../engine.ts'
import { overlaps } from '../pacing.ts'
import type { OpenProject, Timeline } from '../types.ts'
import type { Task } from '../useTask.ts'
import { Ask } from './Ask.tsx'

export interface PlanShot { start: number; end: number; text: string }

export function Shots({ project, timeline, engine, task, onShow, onRender, onOriginal }: {
  project: OpenProject
  timeline: Timeline
  engine: Engine
  task: Task
  onShow: (s: PlanShot) => void
  onRender: (s: PlanShot) => void
  onOriginal: (s: PlanShot) => void
}) {
  const { fps } = project.video
  const clean = timeline.captions !== null
  const [current, setCurrent] = useState(-1)                 // the shot under the playhead
  useEffect(() => engine.onTick((_, __, { second }) => {
    setCurrent(project.shots.findIndex(s => second >= s.start / fps - 1e-6 && second < s.end / fps - 1e-6))
  }), [engine, project.shots, fps])
  if (!project.shots.length)
    return <section className="side" aria-label="Shots"><h2>Shots</h2><p className="dim">The shot plan of this project no longer matches the finished video, so single shots cannot be rendered.</p>
      {timeline.shots.some(x => x.clean === clean) && <button type="button" onClick={() => onOriginal({ start: 0, end: Infinity, text: '' })}>Take out my re-rendered shots</button>}</section>
  return (
    <section className="side" aria-label="Shots">
      <h2>Shots</h2>
      <p className="dim">Change a scene in the Minecraft engine, then render only that shot here. If the scene did not change, the picture comes out the same.</p>
      <ol className="side-list">
        {project.shots.map((s, i) => {
          const mine = timeline.shots.filter(x => overlaps(x, s))
          const used = mine.some(x => x.clean === clean)
          const here = i === current
          const id = `shot ${s.start}`
          return (
            <li key={s.start} className="side-block" aria-current={here || undefined}>
              <button type="button" className="side-row" onClick={() => onShow(s)}>
                <span className="num dim">{i + 1}</span><span className="side-text">{s.text || `Shot ${i + 1}`}</span><span className="num dim">{stamp(timeline, s.start / fps)}</span>
              </button>
              {used && <p className="side-good side-small">Uses your new version. <button type="button" className="quiet" onClick={() => onOriginal(s)}>Use original</button></p>}
              {!used && mine.length > 0 && <p className="dim side-small">There is a new version, made {clean ? 'with the old captions in it' : 'without captions'}. Render it again to use it now.</p>}
              {(here || task.running === id || task.failed?.id === id) && (
                <Ask task={task} id={id} label={used ? 'Render again' : 'Render this shot'} yes="Render" doing="Rendering the shot" onYes={() => onRender(s)}
                  cost={<>This uses your graphics card for about {Math.round((10 + (s.end - s.start) * 0.1) / 5) * 5} seconds. Your finished video stays as it is.</>} />
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
