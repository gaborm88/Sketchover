import { defineConfig } from '@playwright/test'
import { DEV_URL, PROD_URL } from './tests/helpers.ts'

const example = 'npx vite'
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  outputDir: 'test-results/output',
  fullyParallel: true,
  workers: 2,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  webServer: [
    { command: `${example} examples/checkout --port ${new URL(DEV_URL).port} --strictPort`, url: DEV_URL },
    {
      command: `${example} build examples/checkout --outDir ../../test-results/example --emptyOutDir && ${example} preview examples/checkout --outDir ../../test-results/example --port ${new URL(PROD_URL).port} --strictPort`,
      url: PROD_URL,
    },
    {
      // Tests serve the build themselves, to count and stop the requests for it.
      command: 'npm run build-storybook -w @example/ui -- --output-dir ../../test-results/storybook --quiet && npx vite preview examples/ui --outDir ../../test-results/storybook --port 6006 --strictPort',
      url: 'http://localhost:6006/index.json',
      env: { STORYBOOK_DISABLE_TELEMETRY: '1' },
    },
  ],
})
