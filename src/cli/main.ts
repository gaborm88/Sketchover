#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { Session } from './session.ts'

const USAGE = `Usage: dm open <url> [--no-mask-inputs]

  --no-mask-inputs  Save what is typed into fields. By default it is masked.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: { 'mask-inputs': { type: 'boolean', default: true } },
})
const [command, url] = positionals
if (command !== 'open' || !url || !URL.canParse(url)) {
  console.error(USAGE)
  process.exit(1)
}

const session = await Session.open({ url, cwd: process.cwd(), maskInputs: values['mask-inputs'] })
console.log('Recording bar is open. Close the browser to finish.')
const unsaved = await session.closed()
if (unsaved) console.log(`The recording was not saved before closing. Kept as .designmode/flows/${unsaved}`)
