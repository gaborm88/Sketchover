import type { Rect } from '../capture/types.ts'

type Position = 'before' | 'after' | 'into'
/** What a component source became, so that replaying it needs no Storybook. */
export type Rendered = { how: 'variant' | 'story' | 'placeholder'; import: string; html: string; css: string; fonts: string; block: boolean }
/** A recorded element of any step, markup that becomes a new component, or a component of the design system. */
type Source =
  | { from: { step: string; element: string } }
  | { html: string; component: string }
  | { component: string; props: Record<string, unknown>; rendered?: Rendered }

export type ElementOperation = { step: string; target: string; scope?: 'step' | 'flow' } & (
  | { op: 'setText'; text: string }
  | { op: 'remove' }
  | { op: 'move'; position: Position; to: string }
  | ({ op: 'insert'; position: Position } & Source)
  | ({ op: 'replace' } & Source)
  | { op: 'setProps'; props: Record<string, unknown>; rendered?: Rendered }
)
export type Operation =
  | ElementOperation
  | { op: 'removeStep'; step: string }
  | { op: 'moveStep'; step: string; position: 'before' | 'after'; to: string }
  | { op: 'setToken'; token: string; value: string }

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
  rendered?: Rendered
}

/** A design system component placed in a step, with all its props. */
export type Placed = { id: string; component: string; props: Record<string, unknown> }

export type Problem = { operation?: number; step?: string; element?: string; message: string }
/** What `sketchover validate` finds. Elements from "html" are new components, which is no failure. */
export type Report = { ok: boolean; problems: Problem[]; newComponents: { component: string; operation: number; steps: string[] }[] }

export type Replay = {
  /**
   * All recorded steps, in the order of the plan. `html` is null for a step that looks as recorded.
   * `shows` and `gone` are the texts that only the plan and only the recording have.
   */
  steps: { step: string; removed: boolean; html: string | null; shows: string[]; gone: string[]; placed: Placed[] }[]
  applied: Applied[]
  /** Only when asked for, without the checks that need the catalog's components. */
  report?: Omit<Report, 'ok'>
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

/** A step, and the element in it that changed. */
export type Place = { step: string; element: string | null }

export type ChatMessage = {
  id: number
  from: 'user' | 'agent'
  text: string
  annotations: Annotation[]
  /** Descriptions of the changes that came with an agent's message. */
  changes: string[]
  /** Where each change is, to show it. Null for a change of every step. */
  places?: (Place | null)[]
  /** Set once the changes were taken back. */
  undone?: boolean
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
    /** Counts how often its files changed while the plan is open, so that the page loads them again. */
    revision: number
  }[]
  /** The last design system check, if there was one. */
  check: Report | null
}
