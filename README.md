# Sketchover

Sketchover records a flow in your real web app and lets you redesign it with your AI agent, without touching code. You click through the app once to record its steps. Then the agent opens a frozen copy of those steps, your own DOM and CSS, with a chat panel beside it: you click what you mean and say what you want, and the agent changes the copy using the components of your design system. The result is a `plan.html` to review with people. It starts with a spec that names the components, imports and props, for a coding agent to implement. Everything runs on your machine.

<!-- DEMO PLACEHOLDER: a recording of the whole loop (record a flow, plan with the agent, save the plan) goes here once the UI settles. -->
> **Demo:** coming soon.

## Quickstart

This uses the example app and design system in this repo, so you need Node 24 or later and git.

```sh
git clone https://github.com/gaborm88/Sketchover.git
cd Sketchover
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

1. Chromium opens the app with a small bar at the bottom. Press **Record**, read the warning and press **Accept and record**. If you cannot see the bar, the window is taller than your screen: lower `capture.viewport` in `sketchover.config.ts` (see [Config](#config)).
2. Click **Choose delivery**, pick **Express delivery**, click **Enter your details**, fill in the form and click **Review order**. The bar confirms every step. **Undo step** removes the last one.

   To record what shows on hover, rest the pointer on it: a tooltip or menu that appears gives a step. **Snap (Alt+Shift+S)**, or **Option+Shift+S** on macOS, snaps the page as it is, with the element under the pointer, wherever the focus is.
3. Press **Stop**, name the flow `checkout` and press **Save flow**. Then close the browser. The flow is saved in `.sketchover/flows/checkout/`.

   Or press **Save and plan**: the plan of the flow opens in a new tab, and you can ask your agent to plan it with Sketchover. It joins that plan instead of opening one. Closing the tab, or the browser, ends the plan.

Add the skill for your agent:

```sh
npx skills add gaborm88/Sketchover --skill sketchover
```

Start a new session of your agent in this folder and ask, for example: "Use Sketchover to plan a shorter checkout from the checkout flow." A window opens with the steps and a chat panel. Click an element or drag over an area, write what you want and press **Send**. When you like the plan, ask the agent to save it. The plan is in `.sketchover/plans/<plan>/`: open `plan.html` in a browser and give it to whoever implements it. The spec is at its top.

## The plan window

- **Header.** On the left is the plan's name, then the number and name of the step you look at. Click a name to change it, and press Enter. Escape keeps the old name. **Remove step** takes the step out of the plan, and **Original** and **Plan** switch between the step as recorded and as planned; the O key does too. **Side by side** shows both, and they scroll together.
- **Stage.** The step itself. Click an element to point at it, or drag over an area. Each becomes a numbered mark, listed above the message box. The wheel scrolls the step.
- **Strip.** All steps, with their state: *As recorded*, *Changed* or *Removed*. Click one to show it, or use the left and right arrow keys.
- **Chat.** Write what you want and press **Send**, or Enter. Shift+Enter starts a new line. The top of the panel says whether the agent is listening, working, or away. A message sent while it is away waits for it. Click a mark or a change in the chat to see it on its step. The last change has an **Undo** button; press it again to go further back. The agent gets a message about what you took back.

## Names

| What | Where the name comes from | How to change it |
| --- | --- | --- |
| Flow | You type it when you press **Save flow**. Its folder is the name in lower case, with dashes: `Google search` becomes `.sketchover/flows/google-search/`. | Record it again under another name. |
| Plan | `--name` when the plan opens. Without it, the plan has the flow's name. One flow can have many plans, and opening a plan by its name again continues it. | Edit the name in the plan window. Its folder in `.sketchover/plans/` moves with it. |
| Step | The page's title when it was recorded, so several steps can share a name. | Edit the name in the plan window. It is saved in the flow, so every plan of that flow shows it, in the strip and in `plan.html`. |

**Remove step** removes a step from the plan, not from the flow. The recording keeps it, and **Undo** in the chat brings it back. The agent gets a message that you removed it.

## What is saved

Everything is under `.sketchover/` in your project, which `open` adds to `.gitignore`.

```
.sketchover/
  flows/<flow>/
    flow.json              the steps in order, the viewport and how each was recorded
    assets/                images and fonts the pages used
    steps/<NN>/
      dom.html             the frozen page: your DOM, with its scripts left out
      styles.css           the styles it used
      screenshot.png       a picture of it
      step.json            URL, name and what you clicked or hovered
  plans/<plan>/
    changes.json           the operations of the plan
    chat.json              the chat in the plan window
    steps/<NN>/            changed steps only: dom.html and screenshot.png
    plan.html              written by "save"
  catalog.json             written by "catalog"
```

Each step is saved both as HTML and as a picture. `dom.html` is what the plan window shows and changes, so a step looks and measures like your app. `screenshot.png` is for the strip, for the agent to look at, and for the links in the spec. `plan.html` shows each step as HTML, the original next to the plan, so it works offline and you can select its text.

## Install in your project

Sketchover is not on npm yet, so the first command below does not work until it is published. Until then, use it from a clone, as in the quickstart.

```sh
npm install --save-dev sketchover
npx playwright@1.66.1 install chromium
npx skills add gaborm88/Sketchover --skill sketchover
```

The skill works with any agent that can run shell commands; `npx skills add` asks which agents to add it to. Then add a `sketchover.config.ts` at the root of your project if you have a design system (see below), run your app, and record a flow with `npx sketchover open <url>`.

The first `open` adds `.sketchover/` to your `.gitignore`. Captures can hold customer data, so keep them out of git. See [PRIVACY.md](PRIVACY.md).

## Commands

| Command | What it does |
| --- | --- |
| `sketchover open [<url>] [--no-mask-inputs]` | Opens the app with the recording bar, by default at `app.url` of the config. Close the browser to finish. |
| `sketchover list` | Lists the recorded flows and their plans. |
| `sketchover catalog [--rebuild]` | Writes the design system's components to `.sketchover/catalog.json`. |
| `sketchover plan <flow> [--name <plan>]` | Opens a flow to plan changes, or continues the plan with that name. Runs until the window is closed. |
| `sketchover poll [--timeout <seconds>]` | Waits for the user's messages, at most 240 seconds. |
| `sketchover reply <text> [--ops <file>]` | Answers the user and applies the operations in a JSON file. |
| `sketchover undo` | Takes back the last change of the plan: all operations of one reply, or a removed step. |
| `sketchover validate` | Checks the plan against the design system. |
| `sketchover save [--notes <file>]` | Writes `plan.html`, which starts with the spec, and `changes.json`. |
| `sketchover end` | Closes the plan. |

You run `open`, `list` and, when the design system changes, `catalog`. The agent runs the rest, as the skill tells it.

## Config

`sketchover.config.ts` at the root of the project. Every part is optional.

```ts
export default {
  app: { url: 'http://localhost:5183' },
  ds: { package: 'examples/ui', entry: 'src/index.ts', tokens: 'src/tokens.css' },
  storybook: { url: 'http://localhost:6006' },
  capture: { maskInputs: true, viewport: { width: 1440, height: 900 } },
  spec: { template: 'spec-template.md' },
}
```

| Key | Meaning |
| --- | --- |
| `app.url` | Where your app runs. `sketchover open` uses it when you give no URL. |
| `ds.package` | The design system's package folder, relative to the project. It must be in a git repository. |
| `ds.entry` | The file that exports the components, relative to `ds.package`. |
| `ds.tokens` | The CSS file with the design tokens as custom properties, relative to `ds.package`. |
| `storybook.url` | A served static Storybook build of the design system (`storybook build`, then any static server). Without it, placed components are built from the package and the recordings, and may show as placeholders. |
| `capture.maskInputs` | Masks what is typed into fields. Default `true`. `open --no-mask-inputs` turns it off for one recording. |
| `capture.viewport` | The window size for recording. Steps are planned at the size they were recorded. Default 1440 × 900. The window is this size plus the browser's toolbar, so on a smaller screen, such as 1920 × 1080 at 125%, use a lower height, for example 700. |
| `spec.template` | A Markdown or HTML file, relative to the project, that says what the notes of a spec must cover, such as your sections for rollout or accessibility. The agent writes the notes following it. Without it, the notes have a goal and open questions. The steps, components and checks are always in the spec. |

`catalog` needs `ds.package`, `ds.entry` and `ds.tokens`. Without a `ds` section, plans can still move, copy, remove and rewrite what the app already has.

## How it works

- **Record.** `open` launches Playwright's Chromium with a profile in `~/.sketchover/profile`, so you log in once. Each click, each **Snap**, and each rest of the pointer that shows something new saves a step to `.sketchover/flows/<flow>/steps/`: a screenshot, a snapshot of the DOM, the collected styles, the URL and the element that was clicked or hovered. Hovered elements keep their hover styles in the copy.
- **Catalog.** `catalog` reads the design system's components and props from its package, renders each story through Storybook, and finds where the recorded steps already use the components.
- **Plan.** `plan` serves the recorded steps locally in a window, with the chat panel and a strip of steps. The agent reads the steps and the catalog, and answers with operations such as remove, move, copy from another step, or place a component with props. They apply to the frozen copy, so it looks like your app. Nothing in your source changes.
- **Save.** `save` writes `plan.html` and `changes.json` with the operations. `plan.html` starts with the spec: the agent's notes, the changes, the components and their imports and props, and an acceptance check per step, with links to the screenshots. The original and the plan of every step follow it.

No telemetry: Sketchover sends nothing anywhere. What leaves your machine is what your agent sends to its model.

## Limits

- Chromium only, from Playwright.
- Linux and macOS. Windows is not supported.
- Sketchover never edits your source code. It writes a plan for people and a spec for a coding agent.
- `storybook.url` must point at a static build, not the Storybook dev server.

## Written by AI

The code in this repository was written by AI.

## License

MIT, see [LICENSE](LICENSE).
