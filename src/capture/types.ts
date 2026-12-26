import type { serializedNodeWithId } from '@rrweb/types'

export type Rect = { x: number; y: number; width: number; height: number }

/** A stylesheet as the page sees it. `rules` is null when the page may not read it (cross-origin). */
export type Sheet = {
  source: string | null
  href: string | null
  base: string
  /** Serialized rules, as Chromium prints them. Only used to detect runtime changes. */
  rules: string | null
  /** The same rules, using the text passed to insertRule() where it is known. */
  runtime: string | null
  /** At-rules to wrap the sheet in, such as `@media print`. */
  conditions: string[]
}

export type PageSnapshot = {
  tree: serializedNodeWithId
  /** Prefix that keeps element IDs of different documents apart. */
  doc: string
  sheets: Sheet[]
  shadowSheets: Record<number, Sheet[]>
  /** Elements whose content only a picture can preserve. */
  pictures: { id: number; box: Rect }[]
  /** Web fonts that arrived too late, so the page shows the next font of the list instead. */
  lateFonts: string[]
  quirks: boolean
  url: string
  title: string
  viewport: { width: number; height: number }
  typed: Typed
  /** Counts DOM changes, to tell whether the page moved between two reads. */
  version: number
}

/** Values the user typed, by field. Held in memory only, to mask them wherever they show up. */
export type Typed = Record<string, string>

export type ElementInfo = {
  type: string
  name: string
  selector: string
  text: string
  box: Rect
  component: string | null
  /** `data-dm-id` of the element in the saved copies, if it was in an earlier step. */
  elementId: string | null
}

export type Interaction = { kind: 'start' | 'click' | 'change' | 'input' | 'snap' | 'hover' | 'page'; element: ElementInfo | null }

export type BarState = {
  mode: 'idle' | 'consent' | 'recording' | 'naming' | 'saving'
  status: string
  failed: boolean
  /** While recording, the bar shows little more than Stop. */
  small?: boolean
}

export type Message =
  | { type: 'hello' | 'record' | 'accept' | 'cancel' | 'snap' | 'undo' | 'stop' | 'resize' }
  /** `plan` opens a plan of the saved flow in a new tab. */
  | { type: 'save'; name: string; plan?: boolean }
  | { type: 'typed'; typed: Typed }
  /** `hover` names a hover step, which a later `hover` message keeps or drops. */
  | { type: 'interaction'; interaction: Interaction; typed: Typed; hover?: string }
  | { type: 'hover'; hover: string; keep: boolean }
