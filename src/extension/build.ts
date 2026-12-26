// Writes the extension as a folder that Chrome can load.
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundle } from '../capture/capture.ts'

const out = process.argv[2]!
await mkdir(out, { recursive: true })
await copyFile(join(import.meta.dirname, 'manifest.json'), join(out, 'manifest.json'))
for (const script of ['worker', 'page', 'bridge']) await writeFile(join(out, `${script}.js`), await bundle(join(import.meta.dirname, `${script}.ts`)))
