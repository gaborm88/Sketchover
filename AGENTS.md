# Minimal Change Principle

Solve the requested problem with the smallest correct, maintainable change.

- Prefer existing code, functions and patterns over introducing new abstractions, helpers, modules or packages.
- Keep changes localized. Don't modify callers, other packages or unrelated files unless required.
- Avoid speculative generalization, unnecessary refactoring, wrappers and additional layers of indirection.
- Don't add unnecessary error handling, dependencies, documentation or tests. Add tests where needed to verify the changed behavior.
- Before finishing, review the entire diff and remove changes that aren't justified by the requirements.

Don't optimize for fewer lines at the expense of correctness. Optimize for less unnecessary complexity.

When a broader solution is genuinely necessary, explain why the simpler approach is insufficient.
