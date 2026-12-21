import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { transform } from 'esbuild'

export type Config = {
  app?: { url: string }
  ds?: { package?: string; entry?: string; tokens?: string }
  storybook?: { url: string }
  capture?: { maskInputs?: boolean; viewport?: { width: number; height: number } }
  /** A Markdown or HTML file, relative to the project, that says what the notes of a spec must cover. */
  spec?: { template?: string }
}

export const CONFIG_FILE = 'sketchover.config.ts'

/** The project's config, turned into ESM so that it loads whatever the project's module type. Empty when the project has none. */
export async function readConfig(cwd: string): Promise<Config> {
  const file = join(cwd, CONFIG_FILE)
  if (!existsSync(file)) return {}
  const { code } = await transform(await readFile(file, 'utf8'), { loader: 'ts', format: 'esm', sourcefile: file })
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default
}

/** The design system settings, or an error that names the missing ones. */
export function dsOf(config: Config, command: string) {
  const { package: folder, entry, tokens } = config.ds ?? {}
  const missing = Object.entries({ 'ds.package': folder, 'ds.entry': entry, 'ds.tokens': tokens }).filter(([, value]) => typeof value !== 'string')
  if (missing.length) throw new Error(`${command} needs ${missing.map(([name]) => name).join(', ')} in ${CONFIG_FILE}`)
  return { package: folder!, entry: entry!, tokens: tokens! }
}
