// The page's side of the bridge. The answer to a message comes as a call of dmPage.render.
import type { Message } from '../capture/types.ts'

window.dmSend = (message: Message) => {
  dispatchEvent(new CustomEvent('sketchover-message', { detail: JSON.stringify(message) }))
  return new Promise(() => {})
}
