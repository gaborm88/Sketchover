// A small part of Markdown: headings, paragraphs, lists, emphasis, inline code, code blocks and links.
// Everything else shows as the text it is. Nothing it makes can run or load anything.

export const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*?)(?:[ \t]+#+)?[ \t]*$/
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/
/** Links that open a page or a file, when clicked. */
const SAFE_LINK = /^(?:https?:|mailto:|[^:]*(?:[/?#]|$))/i

export function markdown(text: string) {
  return blocks(text.replace(/[\uE000\uE001]/g, '\uFFFD').replace(/\r\n?/g, '\n').split('\n'), false)
}

function blocks(lines: string[], tight: boolean): string {
  const out: string[] = []
  let paragraph: string[] = []
  const end = () => {
    if (paragraph.length) out.push(tight ? inline(paragraph.join('\n')) : `<p>${inline(paragraph.join('\n'))}</p>`)
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = FENCE.exec(line)
    const heading = HEADING.exec(line)
    const item = ITEM.exec(line)
    if (!line.trim()) end()
    else if (fence) {
      end()
      const code: string[] = []
      const closing = new RegExp(`^ {0,3}${fence[1]![0] === '`' ? '`' : '~'}{${fence[1]!.length},}[ \\t]*$`)
      for (i++; i < lines.length && !closing.test(lines[i]!); i++) code.push(lines[i]!)
      out.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`)
    } else if (heading) {
      end()
      out.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`)
    } else if (item && (paragraph.length === 0 || item[3])) {
      end()
      const ordered = /\d/.test(item[2]!)
      const items: { indent: number; lines: string[] }[] = []
      let blank = false
      let loose = false
      for (; i < lines.length; i++) {
        const next = lines[i]!
        const marker = ITEM.exec(next)
        const last = items.at(-1)
        if (marker && /\d/.test(marker[2]!) === ordered && (!last || marker[1]!.length < last.indent)) {
          loose ||= blank
          items.push({ indent: marker[0].length, lines: [next.slice(marker[0].length)] })
          blank = false
        } else if (!next.trim()) blank = true
        // More of the item, such as a list inside it.
        else if (last && next.startsWith(' '.repeat(last.indent))) {
          if (blank) last.lines.push('')
          loose ||= blank && !ITEM.test(next.slice(last.indent))
          last.lines.push(next.slice(last.indent))
          blank = false
        } else if (last && !blank && !FENCE.test(next) && !HEADING.test(next) && !ITEM.test(next)) last.lines.push(next)
        else break
      }
      i--
      const start = ordered && Number.parseInt(item[2]!) !== 1 ? ` start="${Number.parseInt(item[2]!)}"` : ''
      const tag = ordered ? 'ol' : 'ul'
      out.push(`<${tag}${start}>\n${items.map((it) => `<li>${blocks(it.lines, !loose)}</li>`).join('\n')}\n</${tag}>`)
    } else paragraph.push(line.trim())
  }
  end()
  return out.join('\n')
}

/** Code, escaped characters and links are set aside first, so that emphasis cannot reach into them. */
function inline(text: string): string {
  const kept: string[] = []
  const keep = (html: string) => `\uE000${kept.push(html) - 1}\uE001`
  let out = ''
  for (let i = 0; i < text.length; ) {
    const char = text[i]!
    if (char === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
      out += keep(escape(text[i + 1]!))
      i += 2
    } else if (char === '`') {
      const ticks = /^`+/.exec(text.slice(i))![0]
      const close = text.slice(i + ticks.length).search(new RegExp(`(?<!\`)${ticks}(?!\`)`))
      if (close < 0) {
        out += ticks
        i += ticks.length
        continue
      }
      let code = text.slice(i + ticks.length, i + ticks.length + close).replace(/\n/g, ' ')
      if (/^ .*\S.* $/.test(code)) code = code.slice(1, -1)
      out += keep(`<code>${escape(code)}</code>`)
      i += ticks.length * 2 + close
    } else if (char === '[') {
      const link = /^\[((?:[^\\\]`[]|\\.|`[^`]*`)*)\]\(([^\s()<>]*)\)/.exec(text.slice(i))
      // A longer link stays text, so that a line of the spec can break before its tag.
      if (link && SAFE_LINK.test(link[2]!) && escape(link[2]!).length <= 500) {
        out += keep(`<a href="${escape(link[2]!)}">${inline(link[1]!)}</a>`)
        i += link[0].length
      } else {
        out += char
        i++
      }
    } else {
      out += char
      i++
    }
  }
  return escape(out)
    .replace(/(\*\*|__)(?=\S)([^]*?\S)\1/g, '<strong>$2</strong>')
    .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*|(?<![\p{L}\p{N}])_(?=[^\s_])([^_]*?[^\s_])_(?![\p{L}\p{N}])/gu, (_all, star, under) => `<em>${star ?? under}</em>`)
    .replace(/\uE000(\d+)\uE001/g, (_all, n) => kept[Number(n)]!)
}
