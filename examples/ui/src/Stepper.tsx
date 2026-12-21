import './stepper.css'

export type StepperProps = {
  /** How many steps the flow has. */
  steps: number
  /** The step the user is on, counted from 1. */
  current?: number
  /** A name under each step. */
  labels?: string[]
  /** "compact" leaves out the labels' space and uses smaller circles. */
  variant?: 'default' | 'compact'
  /** Shows the number of each step in its circle. */
  numbered?: boolean
  /** A heading above the steps, such as "Checkout". */
  title?: string
}

/** Shows where the user is in a flow of steps. */
export function Stepper({ steps, current = 1, labels = [], variant = 'default', numbered = true, title }: StepperProps) {
  return (
    <nav className={`ui-stepper ui-stepper--${variant}`} aria-label={title ?? 'Progress'}>
      {title && <p className="ui-stepper__title">{title}</p>}
      <ol className="ui-stepper__steps">
        {Array.from({ length: steps }, (_, i) => (
          <li key={i} className={`ui-stepper__step${i + 1 < current ? ' is-done' : ''}${i + 1 === current ? ' is-current' : ''}`}>
            <span className="ui-stepper__dot">{numbered ? i + 1 : ''}</span>
            {labels[i] && variant === 'default' && <span className="ui-stepper__label">{labels[i]}</span>}
          </li>
        ))}
      </ol>
    </nav>
  )
}
