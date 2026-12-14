import { useMemo, type ReactNode } from 'react'
import { qrShape } from '../lib/qr'

/** A scannable code, drawn as a path so it stays sharp at any size and needs no canvas. */
export function QrCode ({ text, label, className }: { text: string, label: string, className?: string }): ReactNode {
  const { size, path } = useMemo(() => qrShape(text), [text])
  return (
    <svg
      role='img'
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering='crispEdges'
      className={className}
    >
      <rect width={size} height={size} fill='#fff' />
      <path d={path} fill='#000' />
    </svg>
  )
}
