#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { ask, openPlan, readOperations } from './plan.ts'
import { Session } from './session.ts'

const USAGE = `Usage:
  dm open <url> [--no-mask-inputs]     Record a flow
  dm plan <flow> [--name <plan>]       Open a flow to plan changes, or continue a plan
  dm poll [--timeout <seconds>]        Wait for messages from the user, at most 240 seconds
  dm reply <text> [--ops <file>]       Answer the user and apply the operations in a JSON file
  dm save [--notes <file>]             Write plan.html and spec.md
  dm end                               Close the plan

  --no-mask-inputs  Save what is typed into fields. By default it is masked.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    'mask-inputs': { type: 'boolean', default: true },
    name: { type: 'string' },
    timeout: { type: 'string', default: '90' },
    ops: { type: 'string' },
    notes: { type: 'string' },
  },
})
const [command, argument, ...extra] = positionals
const cwd = process.cwd()
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))

async function record(url: string) {
  const session = await Session.open({ url, cwd, maskInputs: values['mask-inputs'] })
  console.log('Recording bar is open. Close the browser to finish.')
  const unsaved = await session.closed()
  if (unsaved) console.log(`The recording was not saved before closing. Kept as .designmode/flows/${unsaved}`)
}

try {
  const timeout = Number(values.timeout)
  if (extra.length) throw new Error(USAGE)
  if (command === 'open' && argument && URL.canParse(argument)) await record(argument)
  else if (command === 'plan' && argument) await openPlan(cwd, argument, values.name ?? argument)
  else if (command === 'poll' && timeout > 0 && timeout <= 240) console.log(JSON.stringify(await ask(cwd, `poll?timeout=${timeout}`)))
  else if (command === 'reply' && argument) print(await ask(cwd, 'reply', { text: argument, operations: values.ops ? await readOperations(values.ops) : [] }))
  else if (command === 'save') print(await ask(cwd, 'save', { notes: values.notes ? await readFile(values.notes, 'utf8') : '' }))
  else if (command === 'end') await ask(cwd, 'end', {})
  else throw new Error(USAGE)
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}
