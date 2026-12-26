#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { buildCatalog } from '../catalog/catalog.ts'
import { listen } from '../extension/receiver.ts'
import { readConfig } from './config.ts'
import { ask, listFlows, openPlan, readOperations } from './plan.ts'
import { Session } from './session.ts'

const USAGE = `Usage:
  sketchover open [<url>] [--no-mask-inputs] Record a flow, by default at app.url in sketchover.config.ts
  sketchover listen [--no-mask-inputs]       Record what the browser extension sends, until you stop it
  sketchover list                            List the recorded flows and their plans
  sketchover catalog [--rebuild]             List the design system's components in .sketchover/catalog.json
  sketchover plan <flow> [--name <plan>]     Open a flow to plan changes, or continue a plan
  sketchover poll [--timeout <seconds>]      Wait for messages from the user, at most 240 seconds
  sketchover reply <text> [--ops <file>]     Answer the user and apply the operations in a JSON file
  sketchover undo                            Take back the last change of the plan
  sketchover validate                        Check the plan against the design system
  sketchover save [--notes <file>]           Write plan.html, with the spec, and changes.json
  sketchover end                             Close the plan

  --rebuild         Build the catalog even if the package and the stories did not change.
  --no-mask-inputs  Save what is typed into fields. By default it is masked, or as capture.maskInputs in sketchover.config.ts says.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    'mask-inputs': { type: 'boolean' },
    rebuild: { type: 'boolean', default: false },
    name: { type: 'string' },
    timeout: { type: 'string', default: '90' },
    ops: { type: 'string' },
    notes: { type: 'string' },
  },
})
const [command, argument, ...extra] = positionals
const cwd = process.cwd()
/** Built by `npm run build`, also when the CLI runs from src. */
const EXTENSION_DIR = join(import.meta.dirname, '../../dist/chrome-extension')
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))

async function record(url: string) {
  const session = await Session.open({ url, cwd, maskInputs: values['mask-inputs'] })
  console.log('Recording bar is open. Close the browser to finish.')
  const unsaved = await session.closed()
  if (unsaved) console.log(`The recording was not saved before closing. Kept as .sketchover/flows/${unsaved}`)
}

async function receive() {
  const receiver = await listen({
    cwd,
    maskInputs: values['mask-inputs'],
    unsaved: (flow) => console.log(`A recording was not saved before its tabs closed. Kept as .sketchover/flows/${flow}`),
  }).catch((error) => {
    throw error.code === 'EADDRINUSE' ? new Error('"sketchover listen" is already running. Stop it before you start it for another project.') : error
  })
  console.log(`Listening for the Sketchover extension. Flows are saved in ${join(cwd, '.sketchover', 'flows')}`)
  console.log(`The extension is the folder ${EXTENSION_DIR}. Load it once in Chrome: chrome://extensions, Developer mode, Load unpacked.`)
  console.log('Press Ctrl+C to stop.')
  await new Promise((resolve) => ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((signal) => process.once(signal, resolve)))
  await receiver.close()
}

try {
  const timeout = Number(values.timeout)
  if (extra.length) throw new Error(USAGE)
  if (['open', 'listen', 'plan', 'catalog'].includes(command!) && !existsSync(chromium.executablePath())) {
    // A bare "npx playwright install" can fetch a newer Playwright, whose Chromium is another build.
    const { version } = createRequire(import.meta.url)('playwright/package.json')
    throw new Error(`Playwright's Chromium is missing. Install it with:\n  npx playwright@${version} install chromium`)
  }
  if (command === 'open') {
    const url = argument ?? (await readConfig(cwd)).app?.url
    if (!url) throw new Error('Give the URL of your app, or set app.url in sketchover.config.ts')
    if (!URL.canParse(url)) throw new Error(`"${url}" is not a URL, such as http://localhost:3000`)
    await record(url)
  } else if (command === 'listen' && !argument) await receive()
  else if (command === 'list' && !argument) console.log(await listFlows(cwd))
  else if (command === 'catalog' && !argument) print(await buildCatalog(cwd, await readConfig(cwd), values.rebuild, () => chromium.launch()))
  else if (command === 'plan' && argument) await openPlan(cwd, argument, values.name ?? argument)
  else if (command === 'poll' && timeout > 0 && timeout <= 240) console.log(JSON.stringify(await ask(cwd, `poll?timeout=${timeout}`)))
  else if (command === 'reply' && argument) print(await ask(cwd, 'reply', { text: argument, operations: values.ops ? await readOperations(values.ops) : [] }))
  else if (command === 'undo' && !argument) print(await ask(cwd, 'undo', {}))
  else if (command === 'validate' && !argument) {
    const report = await ask(cwd, 'validate', {})
    print(report)
    if (!report.ok) process.exitCode = 1
  } else if (command === 'save') print(await ask(cwd, 'save', { notes: values.notes ? await readFile(values.notes, 'utf8') : '' }))
  else if (command === 'end') await ask(cwd, 'end', {})
  else throw new Error(USAGE)
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}
