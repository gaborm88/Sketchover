import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { mimeOf } from '../capture/assets.ts'
import type { Rect } from '../capture/types.ts'
import type { Catalog } from '../catalog/catalog.ts'
import { describeChange, jsxOf } from './changes.ts'
import { escape, markdown } from './markdown.ts'
import { type Plan, type RecordedStep, reasonFor } from './plan.ts'
import type { Annotation, Report } from './types.ts'

const COLUMN = 680
const STYLE = `
  body { margin: 0 auto; padding: 32px 24px 64px; width: ${2 * COLUMN + 24}px; color: #17181c; background: #f1f2f5; font: 15px/1.5 system-ui, sans-serif; }
  h1 { margin: 0 0 4px; font-size: 26px; }
  h2 { margin: 0 0 2px; font-size: 19px; }
  h3 { margin: 16px 0 4px; font-size: 15px; }
  p { margin: 0; color: #555966; }
  section { margin-top: 40px; }
  ol { margin: 0; padding-left: 22px; }
  .views { display: flex; gap: 24px; margin-top: 12px; }
  figure { margin: 0; }
  figcaption { margin-bottom: 6px; font-weight: 600; }
  .view { position: relative; width: ${COLUMN}px; overflow: hidden; background: #fff; box-shadow: 0 0 0 1px #c9ccd6; }
  .scaled { position: absolute; transform-origin: 0 0; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
  .removed { display: grid; place-items: center; background: none; color: #555966; }
  .mark { position: absolute; box-sizing: border-box; border: 3px solid #2f6fed; }
  .mark b { position: absolute; left: -3px; bottom: 100%; padding: 0 10px; background: #2f6fed; color: #fff; font-size: 24px; }
  .spec { max-width: 960px; margin-bottom: 48px; padding-bottom: 32px; border-bottom: 1px solid #c9ccd6; }
  .spec > pre { white-space: pre-wrap; font: 14px/1.5 ui-monospace, monospace; }
  .notes { padding: 4px 16px; background: #fff; border-radius: 6px; }
  .notes p, .notes li { color: inherit; }
  .notes pre { overflow: auto; }
`
const list = (items: string[]) => `<ol>${items.map((item) => `<li>${escape(item)}</li>`).join('')}</ol>`

type Note = { annotation: Annotation; message: string }
const notesOn = (plan: Plan, step: string): Note[] =>
  plan.messages.flatMap(({ annotations, text }) => annotations.map((annotation) => ({ annotation, message: text }))).filter(({ annotation }) => annotation.step === step)

const changesOn = (plan: Plan, step: string) =>
  plan.operations.map((op, i) => ({ op, applied: plan.result.applied[i]! })).filter(({ applied }) => applied.steps.includes(step))

/** A step as one document that needs no other file. */
async function embed(plan: Plan, step: string, html: string) {
  const css = await readFile(join(plan.flowDir, 'steps', step, 'styles.css'), 'utf8')
  // A style element ends at the first "</style", also inside a CSS string.
  const whole = html.replace('<link rel="stylesheet" href="styles.css">', () => `<style>${css.replaceAll('</', '<\\/')}</style>`)
  const used = new Map<string, string>()
  for (const [, file] of whole.matchAll(/\.\.\/\.\.\/assets\/([\w-]+\.[\w-]+)/g))
    used.set(file!, `data:${mimeOf(file!)};base64,${(await readFile(join(plan.flowDir, 'assets', file!))).toString('base64')}`)
  return whole.replace(/\.\.\/\.\.\/assets\/([\w-]+\.[\w-]+)/g, (_all, file) => used.get(file)!)
}

type Mark = { view: Annotation['view']; box: Rect }

/** Where to draw each annotation. Changes may have moved what was annotated, or removed it from the plan. */
async function marksFor(plan: Plan, step: string, notes: Note[]) {
  const boxesIn = (view: Annotation['view']) =>
    plan.look(step, view, async (page) => {
      const boxes: (Rect | null)[] = []
      for (const { annotation } of notes) {
        const el = page.locator(`[data-dm-id="${annotation.elementId}"]`)
        boxes.push((await el.count()) ? await el.boundingBox() : null)
      }
      return boxes
    })
  const [original, changed] = [await boxesIn('original'), await boxesIn('plan')]
  return notes.map(({ annotation: { kind, view, box } }, i): Mark | null => {
    if (view === 'original') return { view, box }
    const now = changed[i]
    if (!now) return original[i] ? { view: 'original', box: original[i] } : null
    const inside = box.x >= now.x && box.y >= now.y && box.x + box.width <= now.x + now.width && box.y + box.height <= now.y + now.height
    return { view, box: kind === 'area' && inside ? box : now }
  })
}

async function stepHtml(plan: Plan, { step, title, viewport, interaction }: RecordedStep, removed: boolean) {
  const { width, height } = viewport
  const scale = COLUMN / width
  const notes = notesOn(plan, step)
  const marks = notes.length ? await marksFor(plan, step, notes) : []
  const original = await readFile(join(plan.flowDir, 'steps', step, 'dom.html'), 'utf8')
  const view = async (name: Annotation['view'], html: string) => {
    const drawn = marks.map((mark, i) => {
      if (mark?.view !== name) return ''
      const { x, y, width, height } = mark.box
      return `<div class="mark" style="left:${x}px;top:${y}px;width:${width}px;height:${height}px"><b>${i + 1}</b></div>`
    })
    return `<div class="view" style="height:${height * scale}px"><div class="scaled" style="width:${width}px;height:${height}px;transform:scale(${scale})">
<iframe sandbox inert title="${name} of step ${step}" srcdoc="${escape(await embed(plan, step, html))}"></iframe>${drawn.join('')}</div></div>`
  }
  const changes = changesOn(plan, step).map(({ op, applied }) => describeChange(op, applied))
  return `<section id="step-${step}">
<h2>Step ${step}: ${escape(title)}</h2><p>${escape(reasonFor(interaction))}</p>
<div class="views"><figure><figcaption>Original</figcaption>${await view('original', original)}</figure>
<figure><figcaption>Plan</figcaption>${removed ? `<div class="view removed" style="height:${height * scale}px">Removed from the flow</div>` : await view('plan', plan.htmlOf(step) ?? original)}</figure></div>
<h3>Changes</h3>${changes.length ? list(changes) : '<p>None</p>'}
${notes.length ? `<h3>Annotations</h3>${list(notes.map(({ annotation, message }) => `${message} (${annotation.kind} in the ${annotation.view}${annotation.text ? `: "${annotation.text}"` : ''})`))}` : ''}
</section>`
}

const orderOf = (plan: Plan) => plan.result.steps.filter(({ removed }) => !removed).map(({ step }) => step)

export async function planHtml(plan: Plan, notes: string, catalog: Catalog | null) {
  const sections: string[] = []
  for (const { step, removed } of plan.result.steps) sections.push(await stepHtml(plan, plan.steps.find((other) => other.step === step)!, removed))
  return `<!-- The spec of this plan comes first, up to the comment "end of spec". Pictures and copies of the steps follow it. -->
<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'">
<title>Plan: ${escape(plan.name)}</title><style>${STYLE}</style></head><body>
<article class="spec">
${shortLines(specHtml(plan, notes, catalog))}
</article>
<!-- end of spec -->
<h1>Plan: ${escape(plan.name)}</h1>
<p>Changes to the recorded flow ${escape(plan.flow)}. Steps in the plan: ${orderOf(plan).join(', ')}.</p>
${sections.join('\n')}
</body></html>
`
}

const HOW = {
  variant: 'as in the catalog',
  story: 'rendered by its story',
  placeholder: 'shown as a placeholder: it has no story',
}

/** The design system check, or why there was none. */
function checkMd(report: Report | null, plain: (text: string) => string) {
  if (!report) return 'Not checked: the project has no design system in sketchover.config.ts, or no catalog from "sketchover catalog".\n'
  const at = ({ operation, step, element }: Report['problems'][number]) =>
    [operation && `operation ${operation}`, step && `step ${step}`, element].filter(Boolean).join(', ')
  return [
    report.ok ? 'Passed.' : `Failed, with ${report.problems.length} problem${report.problems.length > 1 ? 's' : ''}:`,
    ...(report.problems.length ? ['', ...report.problems.map((problem) => `- ${plain(`${at(problem)}: ${problem.message}`)}`)] : []),
    ...(report.newComponents.length
      ? ['', 'New components, which the design system does not have:', '', ...report.newComponents.map(({ component, steps }) => `- ${plain(component)}, in steps ${steps.join(', ')}`)]
      : []),
    '',
  ].join('\n')
}

const MAX_LINE = 1000

/** Tools that read a file by lines cut long ones. A comment breaks a line and changes nothing that shows, also in code. */
function shortLines(html: string) {
  const inside = (line: string, at: number, open: string, close: string) => line.lastIndexOf(open, at - 1) > line.lastIndexOf(close, at - 1)
  return html
    .split('\n')
    .map((line) => {
      const parts: string[] = []
      while (line.length > MAX_LINE) {
        let at = MAX_LINE - 8
        while (at > 0 && (inside(line, at, '<', '>') || inside(line, at, '&', ';'))) at--
        if (at === 0) break
        parts.push(line.slice(0, at))
        line = line.slice(at)
      }
      return [...parts, line].join('<!--\n-->')
    })
    .join('\n')
}

/** Everything a coding agent needs to build the plan, without pictures. */
function specHtml(plan: Plan, notes: string, catalog: Catalog | null) {
  const order = orderOf(plan)
  // Texts of the app are not Markdown. A masked value is not what the app shows.
  const plain = (text: string) => text.replace(/[\\<*_`[\]]/g, '\\$&')
  const quoted = (texts: string[]) => texts.map((text) => plain(JSON.stringify(text))).join(', ')
  const unmasked = (texts: string[]) => texts.filter((text) => !text.includes('***'))
  const steps = plan.result.steps.map(({ step, removed, ...texts }) => {
    const [shows, gone] = [unmasked(texts.shows), unmasked(texts.gone)]
    const { title, url, viewport, interaction } = plan.steps.find((other) => other.step === step)!
    const changes = changesOn(plan, step)
    const components = new Set(changes.flatMap(({ applied: { target, to, source } }) => [target, to, source].flatMap((ref) => ref?.component ?? [])))
    const importOf = (name: string) => catalog?.components.find((other) => other.name === name)?.import
    const involved = [...components].map((name) => (importOf(name) ? `${plain(name)} from ${code(importOf(name)!)}` : plain(name)))
    const placed = removed
      ? []
      : plan.result.steps.find((other) => other.step === step)!.placed.map(({ id, component, props }) => {
          const rendered = plan.result.applied[Number(/^op(\d+)-/.exec(id)![1]) - 1]?.rendered
          return `- ${code(jsxOf(component, props))} from ${code(rendered?.import ?? importOf(component) ?? '')}${rendered ? `, ${HOW[rendered.how]}` : ''}`
        })
    const checks = removed
      ? [`The flow has no such step. Its steps are ${order.join(', ')}.`]
      : [
          `At ${viewport.width} × ${viewport.height} it looks like the ${changes.length ? 'plan' : 'original'} of step ${step} in plan.html.`,
          ...(shows.length ? [`It shows ${quoted(shows)}.`] : []),
          ...(gone.length ? [`It no longer shows ${quoted(gone)}.`] : []),
        ]
    const link = (name: string, file: string) => `<a href="${escape(encodeURI(relative(plan.dir, file)))}">${name}</a>`
    const pictures = changes.length && !removed ? `\nScreenshots: ${link('original', join(plan.flowDir, 'steps', step, 'screenshot.png'))}, ${link('plan', plan.screenshotOf(step))}\n` : ''
    return `${text(`### Step ${step}: ${plain(title)}

${plain(reasonFor(interaction))}, at ${url}
`)}${pictures}${text(`
${changes.length ? changes.map(({ op, applied }, i) => `${i + 1}. ${plain(describeChange(op, applied))}`).join('\n') : 'No changes.'}
${placed.length ? `\nComponents placed:\n\n${placed.join('\n')}\n` : ''}${components.size ? `\nComponents involved: ${involved.join(', ')}\n` : ''}
Acceptance check:

${checks.map((check) => `- [ ] ${check}`).join('\n')}
`)}`
  })
  const added = new Map<string, string[]>()
  for (const [i, op] of plan.operations.entries()) {
    if (!('html' in op)) continue
    const component = `### ${plain(op.component.trim())}\n\n${fence(op.html)}\n`
    added.set(component, [...(added.get(component) ?? []), ...plan.result.applied[i]!.steps])
  }
  const tokens = plan.operations.flatMap((op) =>
    op.op === 'setToken' ? [`- ${code(op.token)}: ${code(catalog?.tokens[op.token] ?? '')} becomes ${code(op.value)}, in every step`] : [],
  )
  // The parts sketchover writes are Markdown, shown as they are. Only the notes are rendered.
  return `<pre>${text(`# Plan: ${plan.name}

Changes to the recorded flow ${plan.flow}. Steps in the plan: ${order.join(', ')}. Pictures of the steps follow this spec, and changes.json next to this file holds the exact operations.
`)}</pre>
${notes.trim() && `<div class="notes">\n${markdown(notes)}\n</div>\n`}<pre>${text('## Steps\n\n')}${steps.join(text('\n'))}${text(`
## Design system changes

${tokens.join('\n') || 'None.'}

## Design system check

${checkMd(plan.check, plain)}
## New components needed

${[...added].map(([component, steps]) => `${component}\nUsed in step ${[...new Set(steps)].join(', ')}.\n`).join('\n') || 'None.\n'}`)}</pre>`
}

/** Text in a pre element. Quotes stay, so that the JSX reads as it is. */
const text = (source: string) => source.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

/** Inline code that may hold backticks. */
function code(text: string) {
  const ticks = '`'.repeat(Math.max(1, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)))
  return ticks.length > 1 || text.startsWith('`') || text.endsWith('`') ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`
}

function fence(code: string) {
  const ticks = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(([run]) => run.length + 1)))
  return `${ticks}html\n${code}\n${ticks}`
}
