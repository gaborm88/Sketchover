export default {
  app: { url: 'http://localhost:5183' },
  ds: { package: 'examples/ui', entry: 'src/index.ts', tokens: 'src/tokens.css' },
  storybook: { url: 'http://localhost:6006' },
  capture: { maskInputs: true, viewport: { width: 1440, height: 900 } },
}
