# Sketchover

Redesign a flow in your web app with your AI agent, without touching code. Record the steps once, then point at what you want changed on a frozen copy, and the agent changes it using your design system's components. You get a `plan.html` to review, with a spec for a coding agent. Your source is never edited.

![Recording a search for “banana” on Wikipedia, then asking the agent to make it an 80s arcade](assets/demo.gif)

<sub>Demo content from Wikipedia, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).</sub>

## Try it

You need Node 24 or later and git.

```sh
git clone https://github.com/gaborm88/Sketchover.git
cd Sketchover
npm install
npx playwright@1.66.1 install chromium   # add --with-deps if Chromium won't start on Linux
npx skills add gaborm88/Sketchover --skill sketchover
npm run demo                             # opens the example app for recording
```

In the browser that opens, press **Record**, click through the checkout, press **Stop**, name the flow `checkout`, save it and close the browser. **Snap** (Alt+Shift+S, or Option+Shift+S on macOS) records the page as it is.

Closing the browser stops the example app. Start a new agent session in the same terminal and ask: "Use Sketchover to plan a shorter checkout from the checkout flow." Click or drag on a step, say what you want, and ask the agent to save when you're happy. The result is in `.sketchover/plans/<plan>/plan.html`.

Storybook is optional. Without it, a component from the example design system may show as a placeholder. To have them rendered, ask the agent to build and serve the Storybook in `examples/ui`.

## Use it on your app

Sketchover is not on npm yet, so use it from the clone for now. With your app running, one command in the Sketchover folder is all it takes:

```sh
npx sketchover open <url>
```

Or record in your own Chrome, where you are already logged in. Leave this running:

```sh
npx sketchover listen
```

Load the extension once: open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and choose `dist/chrome-extension` in the Sketchover folder. Then open your app, click the Sketchover icon to show the recording bar, and end with **Save and plan**.

For your design system, edit `sketchover.config.ts` and run `npx sketchover catalog`. Every part is optional:

```ts
export default {
  app: { url: 'http://localhost:5183' },   // used by `open` without a URL
  ds: {
    package: 'examples/ui',                // relative to the project, in a git repository
    entry: 'src/index.ts',                 // exports the components
    tokens: 'src/tokens.css',              // design tokens as custom properties
  },
  storybook: { url: 'http://localhost:6006' }, // a static build, not the dev server
  capture: {
    maskInputs: true,                      // hide what is typed into fields
    viewport: { width: 1440, height: 900 }, // lower the height if the recording bar is off screen
  },
  spec: { template: 'spec-template.md' },  // what the spec's notes must cover
}
```

`npx sketchover list` shows your recorded flows and plans. See [REFERENCE.md](REFERENCE.md) for the plan window, commands, config and saved files.

## Privacy

Everything runs on your machine and Sketchover sends no telemetry, but your agent sends what it reads to its model. Recordings are saved in `.sketchover/`, which `open` and `listen` add to `.gitignore`. They can hold customer data, so see [PRIVACY.md](PRIVACY.md).

## Limits

Chromium only, and the extension needs Chrome 140 or later. Linux and macOS, not Windows.

## License

[MIT](LICENSE). The code in this repository was written by AI.
