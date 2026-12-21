import type { ReactNode } from 'react'
import './button.css'

export type ButtonProps = {
  /** The text on the button. */
  children: ReactNode
  /** How much the button stands out. */
  variant?: 'primary' | 'secondary'
  /** Fills the width of its container. */
  wide?: boolean
  /** "submit" sends the form the button is in. */
  type?: 'button' | 'submit'
}

/** The main action of a page, or a secondary one next to it. */
export function Button({ children, variant = 'primary', wide = false, type = 'button' }: ButtonProps) {
  return (
    <button type={type} className={`ui-button ui-button--${variant}${wide ? ' ui-button--wide' : ''}`}>
      {children}
    </button>
  )
}
