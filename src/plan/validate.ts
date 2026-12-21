// Runs in the plan's engine: checks the elements made from "html" against the design system.
import type { FromHtml } from './operations.ts'
import type { Problem, Report } from './types.ts'

/** What a token must stand for in a "style" attribute, and a word that the names of such tokens have. */
const KINDS: [string, RegExp, string][] = [
  ['color', /(^|-)color$|^fill$|^stroke$/, 'color'],
  ['spacing', /^(margin|padding)-(top|right|bottom|left)$|gap$/, 'space'],
  ['radius', /radius$/, 'radius'],
  ['font size', /^font-size$/, 'font-size'],
]
const KEYWORD = /^(inherit|initial|unset|revert|revert-layer|auto|normal|none|transparent|currentcolor|0(px|rem|em|%)?)$/i

/** Class names that the selectors of a stylesheet use. */
function classesIn(css: string) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const names = new Set<string>()
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) for (const [, name] of rule.selectorText.matchAll(/\.((?:\\.|[\w-])+)/g)) names.add(name!.replace(/\\(.)/g, '$1'))
      if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
    }
  }
  walk(sheet.cssRules)
  return names
}

/** Finds the tokens whose value a property computes the same as a literal. */
function tokenFinder(tokens: Record<string, string>) {
  const holder = document.createElement('div')
  const probe = document.createElement('div')
  holder.append(probe)
  document.body.append(holder)
  for (const [name, value] of Object.entries(tokens)) holder.style.setProperty(name, value)
  const computed = (property: string, value: string) => {
    probe.style.cssText = ''
    probe.style.setProperty(property, value)
    return getComputedStyle(probe).getPropertyValue(property)
  }
  return (property: string, value: string, word: string) => {
    const literal = computed(property, value)
    // A token of another kind makes the property invalid, which computes to its initial value.
    const invalid = computed(property, 'var(--dm-no-such-token)')
    const equal = Object.keys(tokens).filter((token) => computed(property, `var(${token})`) === literal && literal !== invalid)
    const named = equal.filter((token) => token.includes(word))
    return named.length ? named : equal
  }
}

function literalsIn(el: Element, tokens: Record<string, string>, find: ReturnType<typeof tokenFinder>) {
  const style = el.getAttribute('style') ?? ''
  const messages = new Set<string>()
  for (const [, used] of style.matchAll(/var\(\s*(--[\w-]+)/g)) if (!(used! in tokens)) messages.add(`"style" uses ${used}, which is no token of the design system`)
  for (const declaration of style.split(';')) {
    const probe = document.createElement('div')
    probe.style.cssText = declaration
    for (const property of probe.style) {
      const kind = KINDS.find(([, test]) => test.test(property))
      const value = probe.style.getPropertyValue(property)
      if (!kind || !value || value.includes('var(') || KEYWORD.test(value)) continue
      const named = find(property, value, kind[2])
      // As written, unless it holds more values than this property takes.
      const text = declaration.slice(declaration.indexOf(':') + 1).trim()
      const written = CSS.supports(property, text) ? text : value
      const literal = `the ${kind[0]} ${written} in "${declaration.trim()}" is a literal`
      messages.add(
        named.length
          ? `${literal}; use var(${named.join(') or var(')}), which ${named.length > 1 ? 'have' : 'has'} that value`
          : `${literal}, and no token has that value`,
      )
    }
  }
  return [...messages]
}

export async function reportOn(steps: { step: string; plan: Document }[], fromHtmls: FromHtml[], tokens: Record<string, string>): Promise<Omit<Report, 'ok'>> {
  const find = tokenFinder(tokens)
  const problems: Problem[] = []
  const newComponents = fromHtmls.map(({ operation, component }) => ({ component, operation, steps: [] as string[] }))
  for (const { step, plan } of steps) {
    const made = fromHtmls.map(({ id }) => [...plan.querySelectorAll(`[data-dm-id^="${id}-"]`)])
    if (!made.flat().length) continue
    const css = await fetch(`original/steps/${step}/styles.css`).then((response) => (response.ok ? response.text() : ''))
    const classes = classesIn([css, ...[...plan.querySelectorAll('style')].map(({ textContent }) => textContent)].join('\n'))
    for (const [i, elements] of made.entries()) {
      if (elements.length) newComponents[i]!.steps.push(step)
      for (const el of elements) {
        const at = { operation: fromHtmls[i]!.operation, step, element: el.getAttribute('data-dm-id')! }
        for (const name of el.classList) if (!classes.has(name)) problems.push({ ...at, message: `the class "${name}" is in no stylesheet of step ${step}` })
        for (const message of literalsIn(el, tokens, find)) problems.push({ ...at, message })
      }
    }
  }
  // An element that a later operation replaced or removed is no longer in the plan.
  return { problems, newComponents: newComponents.filter(({ steps }) => steps.length) }
}
