// Passes the page's messages to the worker, which a page cannot reach itself.
import type { Message } from '../capture/types.ts'

const bridged = globalThis as { sketchoverBridge?: true }
// Fails when the extension was reloaded after the page.
const send = async (message: Message) => chrome.runtime.sendMessage(message)
const forward = (message: Message) => void send(message).catch(() => {})

if (!bridged.sketchoverBridge) {
  bridged.sketchoverBridge = true
  addEventListener('sketchover-message', (event) => forward(JSON.parse((event as CustomEvent<string>).detail)))
  // A page that comes back with the Back button shows the bar as it was when the user left.
  addEventListener('pageshow', (event) => event.persisted && forward({ type: 'hello' }))
}
forward({ type: 'hello' })
