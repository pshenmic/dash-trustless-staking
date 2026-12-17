import { useEffect, useRef, useState, type ReactNode } from 'react'
import { EMOJI_GROUPS } from '../lib/emojis'
import { cn } from './ui'

/**
 * Smiley trigger with a categorized emoji grid above it. Picking an emoji leaves the panel open so
 * several can be added in a row, and the panel swallows mousedown so the message box keeps focus and
 * its caret while the grid is being used. Closes on outside click, Escape and the trigger again.
 *
 * The panel is absolutely positioned, so it anchors to the nearest positioned ancestor (the chat
 * composer's box) rather than to the trigger — that keeps it inside the card on narrow screens.
 */
export function EmojiPicker ({ onPick }: { onPick: (emoji: string) => void }): ReactNode {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent): void => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') setOpen(false)
        return
      }
      const target = e.target as Node
      if (!(triggerRef.current?.contains(target) ?? false) && !(panelRef.current?.contains(target) ?? false)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type='button'
        aria-label='Insert emoji'
        aria-haspopup='true'
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-full border transition-colors',
          open ? 'border-brand/60 bg-brand-soft text-brand-ink' : 'border-line bg-surface text-muted hover:border-brand/60 hover:text-fg'
        )}
      >
        <svg width='18' height='18' viewBox='0 0 20 20' fill='none' stroke='currentColor' strokeWidth='1.6' aria-hidden>
          <circle cx='10' cy='10' r='7.5' />
          <path d='M6.8 11.6a3.6 3.6 0 0 0 6.4 0' strokeLinecap='round' />
          <circle cx='7.6' cy='8.1' r='0.9' fill='currentColor' stroke='none' />
          <circle cx='12.4' cy='8.1' r='0.9' fill='currentColor' stroke='none' />
        </svg>
      </button>
      {open && (
        <div
          ref={panelRef}
          role='group'
          aria-label='Emoji'
          onMouseDown={e => e.preventDefault()}
          className='absolute right-0 bottom-full z-50 mb-2 max-h-64 w-[19rem] max-w-full overflow-y-auto rounded-2xl border border-line/60 bg-surface p-2 shadow-card'
        >
          {EMOJI_GROUPS.map(group => (
            <div key={group.label} className='mb-1 last:mb-0'>
              <div className='px-1.5 py-1 text-tag font-semibold text-muted'>{group.label}</div>
              <div className='grid grid-cols-8 gap-0.5'>
                {group.emojis.map(([char, name]) => (
                  <button
                    key={char}
                    type='button'
                    title={name}
                    aria-label={name}
                    onClick={() => onPick(char)}
                    className='flex aspect-square items-center justify-center rounded-lg text-lg leading-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:outline-none'
                  >
                    {char}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
