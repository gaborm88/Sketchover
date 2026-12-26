// Runs every check and prints one line for each.
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import type { JSONReport, JSONReportSpec, JSONReportSuite } from '@playwright/test/reporter'

const CHECKS = {
  C1: 'Types', C2: 'Fidelity', C3: 'Negative control', C4: 'Interactions', C5: 'Bar', C6: 'Warning', C7: 'Masking', C8: 'Settling', C9: 'Google',
  C10: 'Plan view', C11: 'Loop', C12: 'Operations', C13: 'Copies', C14: 'Flow scope', C15: 'Save', C16: 'Server', C17: 'Untrusted content', C18: 'Resume',
  C19: 'Config', C20: 'Catalog', C21: 'Cache', C22: 'Placing components', C23: 'Props and tokens', C24: 'Validation', C25: 'Spec', C26: 'Offline',
  C27: 'Package', C28: 'Config', C29: 'Chromium', C30: 'Snap shortcut', C31: 'Hover snaps', C32: 'Spec in plan.html', C33: 'Spec template', C34: 'Panel edits', C35: 'Demo', C36: 'Extension',
}
const REPORT = 'test-results/report.json'
const run = (...args: string[]) =>
  spawnSync('npx', args, { stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: REPORT } }).status === 0

const typesPass = run('tsc', '--noEmit')
// The tests of the extension use its build.
spawnSync('npm', ['run', 'build'], { stdio: 'inherit' })

function runTests(...args: string[]) {
  rmSync(REPORT, { force: true })
  run('playwright', 'test', '--reporter=list,json', ...args)
  const specs = (suite: JSONReportSuite): JSONReportSpec[] => [...suite.specs, ...(suite.suites ?? []).flatMap(specs)]
  return (JSON.parse(readFileSync(REPORT, 'utf8')) as JSONReport).suites.flatMap(specs)
}
// The time limit and the live site are tested without other tests competing for the machine.
const results = [...runTests('--grep-invert', 'C8 |C9 |C35 '), ...runTests('--grep', 'C8 |C9 |C35 ', '--workers', '1')]

console.log()
let allPass = true
for (const [id, name] of Object.entries(CHECKS)) {
  const specs = results.filter((spec) => spec.title.startsWith(`${id} `))
  const annotations = specs.flatMap((spec) => spec.tests).flatMap((test) => test.annotations)
  const pass = id === 'C1' ? typesPass : specs.length > 0 && specs.every((spec) => spec.ok && spec.tests.every((test) => test.status === 'expected'))
  const result = pass ? 'PASS' : annotations.some(({ type }) => type === 'blocked') ? 'BLOCKED' : 'FAIL'
  const measured = id === 'C1' ? [typesPass ? '0 errors' : 'errors above'] : annotations.filter(({ type }) => type === 'measure').map(({ description }) => description)
  console.log(`${id} ${result} ${name}: ${measured.join('; ') || 'no measurement'}`)
  allPass &&= pass
}
process.exit(allPass ? 0 : 1)
