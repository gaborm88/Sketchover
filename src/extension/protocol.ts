// What the extension and "sketchover listen" say to each other.
import type { BarState, Message, Rect } from '../capture/types.ts'

export const PORT = 47615
/** Follows from "key" in manifest.json, wherever the extension is loaded from. */
export const EXTENSION_ID = 'okilgencbgaafjnlnccdfblhkihnahmh'

/** From the extension. */
export type TabEvent =
  | { type: 'message'; tab: number; message: Message }
  /** The page is about to be replaced, has been replaced, or has its new document. */
  | { type: 'navigating' | 'navigated' | 'loaded'; tab: number }
  /** A click opened a tab in front of the one it was in. */
  | { type: 'opened'; tab: number; from: number }
  | { type: 'closed'; tab: number }

/** To the extension, which answers each with a result. */
export type Commands = {
  call: { tab: number; method: keyof Window['dmPage']; args: unknown[] }
  /** The page as PNG, then each area of it, in base64. */
  screenshots: { tab: number; viewport: { width: number; height: number }; areas: Rect[] }
  load: { tab: number; url: string }
  open: { url: string }
  close: { tab: number }
}
export type Command = { [K in keyof Commands]: { id: number; name: K } & Commands[K] }[keyof Commands]
export type LoadedFile = { body: string; mime: string } | null

export const OFFLINE: BarState = { mode: 'idle', status: 'Sketchover is not running. Run "npx sketchover listen" in your project, then press Record.', failed: true }
