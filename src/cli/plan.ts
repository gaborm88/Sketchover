import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { Plan } from '../plan/plan.ts'
import { openSession, PlanServer } from '../plan/server.ts'

/** Runs until the window is closed or `sketchover end`. */
export async function openPlan(cwd: string, flow: string, name: string) {
  for (const folder of [flow, name]) if (!/^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u.test(folder)) throw new Error(`"${folder}" is not a name of a flow or plan`)
  const plan = new Plan(cwd, flow, name)
  await plan.load()
  const server = new PlanServer(plan, cwd)
  await server.start()
  // Tests look at the page with a browser of their own.
  const browser = await chromium.launch({ headless: process.env.DM_HEADLESS === '1' })
  const page = await browser.newPage({ viewport: null })
  // Without a listener, Playwright dismisses the page's confirm() by itself.
  page.on('dialog', () => {})
  await page.goto(server.base)
  const stopped = new Promise((resolve) => ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((signal) => process.once(signal, resolve)))
  console.log(`The plan "${name}" is open. Run "sketchover poll" to wait for messages. Close the window or run "sketchover end" to finish.`)
  if (plan.template) console.log(`The notes of the spec follow the template ${plan.template}. Read it before writing them.`)
  await Promise.race([server.ended, stopped, new Promise((resolve) => page.once('close', resolve))])
  await server.close()
  await browser.close()
}

/** Asks the open session. */
export async function ask(cwd: string, path: string, body?: unknown) {
  const base = await openSession(cwd)
  if (!base) throw new Error('No plan is open in this project. Open one with "sketchover plan <flow>".')
  const response = await fetch(base + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

export async function readOperations(file: string) {
  const operations = JSON.parse(await readFile(file, 'utf8'))
  if (!Array.isArray(operations)) throw new Error(`${file} must hold a list of operations`)
  return operations
}
