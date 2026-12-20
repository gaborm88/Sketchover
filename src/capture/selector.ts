export function selectorOf(el: Element): string {
  const root = el.getRootNode() as Document | ShadowRoot
  const unique = (selector: string) => root.querySelectorAll(selector).length === 1
  const path: string[] = []
  for (let node: Element | null = el; node; node = node.parentElement) {
    const id = node.id && `#${CSS.escape(node.id)}`
    const testId = node.getAttribute('data-testid')
    const own = [id, testId && `[data-testid=${CSS.escape(testId)}]`].find((selector) => selector && unique(selector))
    if (own) return [own, ...path].join(' > ')
    const twins = [...(node.parentNode?.children ?? [])].filter((other) => other.localName === node!.localName)
    path.unshift(twins.length > 1 ? `${node.localName}:nth-of-type(${twins.indexOf(node) + 1})` : node.localName)
  }
  return path.join(' > ')
}
