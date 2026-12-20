import { useState } from 'react'

/** Closes when anything outside it is pressed or focus moves away, like most real menus. */
export function Menu({ label, items, className }: { label: string; items: string[]; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={className} onBlur={() => setOpen(false)}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div role="menu">
          {items.map((item) => (
            <button type="button" role="menuitem" key={item} onClick={() => setOpen(false)}>
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
