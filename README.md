# Sketchover

Sketchover records a flow in your real web app and lets you redesign it with your AI agent, without touching code. You click through the app once to record its steps. Then the agent opens a frozen copy of those steps, your own DOM and CSS, with a chat panel beside it: you click what you mean and say what you want, and the agent changes the copy using the components of your design system. The result is a `plan.html` to review with people and a `spec.md` that names the components, imports and props, for a coding agent to implement. Everything runs on your machine.

![Recording the example checkout, planning a change with the agent and saving the plan](.github/demo.gif)

## Quickstart

This uses the example app and design system in this repo, so you need Node 24 or later and git.

```sh
git clone https://github.com/<owner>/sketchover.git
cd sketchover
npm install
npx playwright@1.66.1 install chromium
```

`npm install` also builds the CLI, and in this folder `npx sketchover` runs that build. npm may warn that esbuild has an install script it did not run: Sketchover works without it. On Linux, if Chromium will not start because of missing system libraries, run the last command again with `--with-deps`. If the Playwright version has changed, Sketchover tells you the right install command.

Start the example checkout app and its design system's Storybook, each in its own terminal, and leave them running:

```sh
npm run example
```

```sh
npm run build-storybook -w @example/ui
npm run serve-storybook -w @example/ui
```

The app is at http://localhost:5183 and Storybook is at http://localhost:6006. In a third terminal, list the design system's components. `sketchover.config.ts` in this repo already points at `examples/ui`.

```sh
npx sketchover catalog
```

Record the checkout flow:

```sh
npx sketchover open http://localhost:5183
```

1. Chromium opens the app with a small bar at the bottom. Press **Record**, read the warning and press **Accept and record**.
2. Click **Choose delivery**, pick **Express delivery**, click **Enter your details**, fill in the form and click **Review order**. The bar confirms every step.
3. Press **Stop**, name the flow `checkout` and press **Save flow**. Then close the browser.

Add the skill for your agent:

```sh
npx skills add <owner>/sketchover --skill sketchover
```

Start a new session of your agent in this folder and ask, for example: "Use Sketchover to plan a shorter checkout from the checkout flow." A window opens with the steps and a chat panel. Click an element or drag over an area, write what you want and press **Send**. When you like the plan, ask the agent to save it. The plan is in `.sketchover/plans/<plan>/`: open `plan.html` in a browser and give `spec.md` to whoever implements it.

## Install in your project

```sh
npm install --save-dev sketchover
npx playwright@1.66.1 install chromium
npx skills add <owner>/sketchover --skill sketchover
```

The skill works with any agent that can run shell commands; `npx skills add` asks which agents to add it to. Then add a `sketchover.config.ts` at the root of your project if you have a design system (see below), run your app, and record a flow with `npx sketchover open <url>`.

The first `open` adds `.sketchover/` to your `.gitignore`. Captures can hold customer data, so keep them out of git. See [PRIVACY.md](PRIVACY.md).

## Commands

| Command | What it does |
| --- | --- |
| `sketchover open <url> [--no-mask-inputs]` | Opens the app with the recording bar. Close the browser to finish. |
| `sketchover catalog [--rebuild]` | Writes the design system's components to `.sketchover/catalog.json`. |
| `sketchover plan <flow> [--name <plan>]` | Opens a flow to plan changes, or continues the plan with that name. Runs until the window is closed. |
| `sketchover poll [--timeout <seconds>]` | Waits for the user's messages, at most 240 seconds. |
| `sketchover reply <text> [--ops <file>]` | Answers the user and applies the operations in a JSON file. |
| `sketchover validate` | Checks the plan against the design system. |
| `sketchover save [--notes <file>]` | Writes `plan.html`, `changes.json` and `spec.md`. |
| `sketchover end` | Closes the plan. |

You run `open` and, when the design system changes, `catalog`. The agent runs the rest, as the skill tells it.

## Config

`sketchover.config.ts` at the root of the project. Every part is optional.

```ts
export default {
  app: { url: 'http://localhost:5183' },
  ds: { package: 'examples/ui', entry: 'src/index.ts', tokens: 'src/tokens.css' },
  storybook: { url: 'http://localhost:6006' },
  capture: { maskInputs: true, viewport: { width: 1440, height: 900 } },
}
```

| Key | Meaning |
| --- | --- |
| `app.url` | Where your app runs. For your reference: commands take the URL as an argument. |
| `ds.package` | The design system's package folder, relative to the project. It must be in a git repository. |
| `ds.entry` | The file that exports the components, relative to `ds.package`. |
| `ds.tokens` | The CSS file with the design tokens as custom properties, relative to `ds.package`. |
| `storybook.url` | A served static Storybook build of the design system (`storybook build`, then any static server). Without it, placed components are built from the package and the recordings, and may show as placeholders. |
| `capture.maskInputs` | Masks what is typed into fields. Default `true`. `open --no-mask-inputs` turns it off for one recording. |
| `capture.viewport` | The window size for recording. Steps are planned at the size they were recorded. Default 1440 × 900. |

`catalog` needs `ds.package`, `ds.entry` and `ds.tokens`. Without a `ds` section, plans can still move, copy, remove and rewrite what the app already has.

## How it works

- **Record.** `open` launches Playwright's Chromium with a profile in `~/.sketchover/profile`, so you log in once. Each click, and each **Snap**, saves a step to `.sketchover/flows/<flow>/steps/`: a screenshot, a snapshot of the DOM, the collected styles, the URL and the element that was clicked.
- **Catalog.** `catalog` reads the design system's components and props from its package, renders each story through Storybook, and finds where the recorded steps already use the components.
- **Plan.** `plan` serves the recorded steps locally in a window, with the chat panel and a strip of steps. The agent reads the steps and the catalog, and answers with operations such as remove, move, copy from another step, or place a component with props. They apply to the frozen copy, so it looks like your app. Nothing in your source changes.
- **Save.** `save` writes `plan.html` with the original and the plan of every step, `changes.json` with the operations, and `spec.md` with the changes, the components and their imports and props, and an acceptance check per step.

No telemetry: Sketchover sends nothing anywhere. What leaves your machine is what your agent sends to its model.

## Limits

- Chromium only, from Playwright.
- Linux and macOS. Windows is not supported.
- Sketchover never edits your source code. It writes a plan for people and a spec for a coding agent.
- `storybook.url` must point at a static build, not the Storybook dev server.

## License

MIT, see [LICENSE](LICENSE).
