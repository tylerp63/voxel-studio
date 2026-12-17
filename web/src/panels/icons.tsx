import type { ReactNode } from 'react'

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export const PlayIcon = () => <Svg><path d="M4.5 2.5v11l9-5.5z" fill="currentColor" /></Svg>
export const StopIcon = () => <Svg><rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor" /></Svg>
export const PlusIcon = () => <Svg><path d="M8 3v10M3 8h10" /></Svg>
export const SwapIcon = () => <Svg><path d="M2.5 5.5h10l-3-3M13.5 10.5h-10l3 3" /></Svg>
export const CopyIcon = () => <Svg><rect x="5.5" y="5.5" width="8" height="8" rx="1" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></Svg>
export const MuteIcon = () => <Svg><path d="M2.5 6v4h2.5l3.5 3V3L5 6z" fill="currentColor" /><path d="M11 6l3.5 4M14.5 6L11 10" /></Svg>
export const TrashIcon = () => <Svg><path d="M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.6 8.5h5.8l.6-8.5" /></Svg>
