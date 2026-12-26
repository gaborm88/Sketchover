// Serves the example app for as long as the recording browser is open.
import { spawn } from 'node:child_process'
import { createServer } from 'vite'

const server = await createServer({ root: `${import.meta.dirname}/checkout`, server: { port: 5183 } })
await server.listen()
spawn(process.execPath, ['src/cli/main.ts', 'open', server.resolvedUrls!.local[0]!], { stdio: 'inherit' }).on('exit', async (code) => {
  process.exitCode = code ?? 1
  await server.close()
})
