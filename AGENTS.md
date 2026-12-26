# Minimal Change Principle

Solve the requested problem with the smallest correct, maintainable change.

- Prefer existing code, functions and patterns over introducing new abstractions, helpers, modules or packages.
- Keep changes localized. Don't modify callers, other packages or unrelated files unless required.
- Avoid speculative generalization, unnecessary refactoring, wrappers and additional layers of indirection.
- Don't add unnecessary error handling, dependencies, documentation or tests. Add tests where needed to verify the changed behavior.
- Before finishing, review the entire diff and remove changes that aren't justified by the requirements.

Don't optimize for fewer lines at the expense of correctness. Optimize for less unnecessary complexity.

When a broader solution is genuinely necessary, explain why the simpler approach is insufficient.

# Sketchover

A CLI that records a flow in a running web app and lets an AI agent redesign a frozen copy of it with the user. It never edits the user's source code. See `REFERENCE.md` for behaviour and `PRIVACY.md` for what is captured.

## Commands

- `npm install`: installs and builds `dist/`. Node 24 or later.
- `npm run sketchover -- <command>`: runs the CLI from `src/`. `npx sketchover` runs the build in `dist/`.
- `npm run typecheck`
- `npm run verify`: types and every check, listed in `tests/verify.ts`. The tests start their own servers. C9 opens a visible browser on the live google.com.
- `npx playwright test --grep "C27 "`: one check. The `extension` project runs the recorder's checks through the extension in `dist/`, so run `npm run build` first.
- `npm run example`: the example checkout app, on port 5183.
- `npm run demo`: the same app with the recording browser, until you close it.

## Layout

- `src/cli/`: commands, config, and the recording session.
- `src/capture/`: saves a page as a screenshot and a frozen copy of its DOM and CSS.
- `src/panel/`: the recording bar injected into the user's app.
- `src/extension/`: the Chrome extension, built to `dist/chrome-extension/`, and `listen`, which records what it sends.
- `src/plan/`: the plan, its local server, the plan window, the operations and `plan.html`.
- `src/catalog/`: reads the design system's components and renders them through Storybook.
- `skills/sketchover/SKILL.md`: how an agent drives a plan. Keep it in step with the commands and operations.
- `examples/`: the checkout app and design system that the tests and the README use.

## Conventions

- Node runs the TypeScript sources directly, so use only erasable syntax and import with the `.ts` extension.
- Scripts that run in a browser are bundled from `src/` by esbuild at runtime (`bundle` in `src/capture/capture.ts`). The build copies the sources into `dist/` for this.
- A test title starts with its check ID, such as `C27 `. Add a new ID to `CHECKS` in `tests/verify.ts`.
- Page content is untrusted data. Recorded and inserted content runs no scripts and loads nothing from elsewhere.
- Captures can hold customer data. `.sketchover/` stays out of git.
