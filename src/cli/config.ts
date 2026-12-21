import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type Config = {
  app?: { url: string }
  ds?: { package?: string; entry?: string; tokens?: string }
  storybook?: { url: string }
  capture?: { maskInputs?: boolean; viewport?: { width: number; height: number } }
}

export const CONFIG_FILE = 'designmode.config.ts'

/** The project's config. Node runs it as TypeScript. Empty when the project has none. */
export async function readConfig(cwd: string): Promise<Config> {
  const file = join(cwd, CONFIG_FILE)
  return existsSync(file) ? (await import(pathToFileURL(file).href)).default : {}
}

/** The design system settings, or an error that names the missing ones. */
export function dsOf(config: Config, command: string) {
  const { package: folder, entry, tokens } = config.ds ?? {}
  const missing = Object.entries({ 'ds.package': folder, 'ds.entry': entry, 'ds.tokens': tokens }).filter(([, value]) => typeof value !== 'string')
  if (missing.length) throw new Error(`${command} needs ${missing.map(([name]) => name).join(', ')} in ${CONFIG_FILE}`)
  return { package: folder!, entry: entry!, tokens: tokens! }
}
