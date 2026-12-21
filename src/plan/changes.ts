import type { Applied, ElementRef, Operation } from './types.ts'

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

export function nameOf({ tag, text, component, selector }: ElementRef) {
  const name = text ? `${tag} "${text}"` : tag
  if (component) return `${name} in ${component}`
  return selector ? `${name} at ${selector}` : name
}

/** Says in words what an operation did. */
export function describeChange(op: Operation, { steps, target, to, source }: Applied) {
  if (op.op === 'removeStep') return `Removed step ${op.step} from the flow`
  if (op.op === 'moveStep') return `Moved step ${op.step} ${op.position} step ${op.to}`
  if (op.op === 'setToken') return `Set the token ${op.token} to ${op.value}, in every step`
  const what = nameOf(target!)
  const added =
    'from' in op
      ? `a copy of ${nameOf(source!)} from step ${op.from.step}`
      : 'html' in op
        ? `the new component ${oneLine(op.component)}`
        : 'component' in op
          ? jsxOf(op.component, op.props)
          : ''
  const change = {
    setText: () => `Changed the text of ${what} to "${oneLine((op as { text: string }).text)}"`,
    remove: () => `Removed ${what}`,
    move: () => `Moved ${what} ${(op as { position: string }).position} ${nameOf(to!)}`,
    insert: () => `Added ${added} ${(op as { position: string }).position} ${what}`,
    replace: () => `Replaced ${what} with ${added}`,
    setProps: () => `Set the props of ${what}: ${JSON.stringify((op as { props: unknown }).props)}`,
  }[op.op]()
  return op.scope === 'flow' ? `${change}, in steps ${steps.join(', ')}` : change
}

/** A component with its props, as JSX. */
export function jsxOf(name: string, props: Record<string, unknown>) {
  const { children, ...rest } = props
  const attributes = Object.entries(rest).map(([key, value]) => {
    if (value === true) return key
    return typeof value === 'string' && !value.includes('"') ? `${key}="${value}"` : `${key}={${JSON.stringify(value)}}`
  })
  const open = [name, ...attributes].join(' ')
  if (children === undefined) return `<${open} />`
  const text = String(children)
  return `<${open}>${/[{}<>]/.test(text) ? `{${JSON.stringify(text)}}` : text}</${name}>`
}
