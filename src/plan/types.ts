import type { Rect } from '../capture/types.ts'

type Place = 'before' | 'after' | 'into'
/** A recorded element of any step, or markup that becomes a new component. */
type Source = { from: { step: string; element: string } } | { html: string; component: string }

export type ElementOperation = { step: string; target: string; scope?: 'step' | 'flow' } & (
  | { op: 'setText'; text: string }
  | { op: 'remove' }
  | { op: 'move'; position: Place; to: string }
  | ({ op: 'insert'; position: Place } & Source)
  | ({ op: 'replace' } & Source)
)
export type Operation =
  | ElementOperation
  | { op: 'removeStep'; step: string }
  | { op: 'moveStep'; step: string; position: 'before' | 'after'; to: string }

export type ElementRef = {
  id: string
  tag: string
  text: string
  component: string | null
  /** Where the element is in the recorded page. Null for elements the plan added. */
  selector: string | null
}

/** What one operation did. */
export type Applied = {
  steps: string[]
  target?: ElementRef
  to?: ElementRef
  source?: ElementRef
  /** ID of the element that was added. */
  added?: string
}

export type Replay = {
  /**
   * All recorded steps, in the order of the plan. `html` is null for a step that looks as recorded.
   * `shows` and `gone` are the texts that only the plan and only the recording have.
   */
  steps: { step: string; removed: boolean; html: string | null; shows: string[]; gone: string[] }[]
  applied: Applied[]
}

export type Annotation = {
  kind: 'element' | 'area'
  step: string
  view: 'original' | 'plan'
  /** The element, or the smallest one around the area. */
  elementId: string | null
  selector: string
  text: string
  component: string | null
  box: Rect
}

export type ChatMessage = {
  id: number
  from: 'user' | 'agent'
  text: string
  annotations: Annotation[]
  /** Descriptions of the changes that came with an agent's message. */
  changes: string[]
  /** Set once the agent has replied to a user's message. */
  answered: boolean
}

export type PlanState = {
  plan: string
  flow: string
  agent: 'waiting' | 'working' | 'away'
  messages: ChatMessage[]
  steps: {
    step: string
    title: string
    detail: string
    viewport: { width: number; height: number }
    removed: boolean
    /** How many operations changed the step. */
    version: number
  }[]
}
