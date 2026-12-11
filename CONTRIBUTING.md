# Contributing to TermUI

Thanks for your contribution. Bug fixes, new widgets, improved docs, typo fixes. All of it helps.

## Prerequisites

Before you start, make sure you have:

| Requirement | Version | Notes |
|-------------|---------|-------|
| **Bun** | >= 1.3.0 | [Install Bun](https://bun.sh/docs/installation) — `bun --version` to check |
| **Node.js** | >= 22 | Only needed if you consume published `@termuijs/*` packages from npm — [Install Node.js](https://nodejs.org/) |
| **Git** | Latest | `git --version` to check |
| **Terminal** | — | Must support ANSI escape codes (most modern terminals do) |

## Getting started

```bash
git clone https://github.com/Karanjot786/TermUI.git
cd TermUI
bun install
bun run build
bun run test
```

You need **Bun 1.3 or newer**. The project is a Bun workspace monorepo with 15 packages under `packages/`. Node 22+ matters only if you consume published `@termuijs/*` packages from npm. Development is Bun-only.

[DEVELOPMENT.md](./DEVELOPMENT.md) has the longer reference: package layout, command table, coding rules and test patterns. This file covers the contribution process. For how rendering performs and how to measure it, see [docs/performance.md](./docs/performance.md).


## Two-repo layout

Framework code lives here. Docs site lives in a separate repo.

| Repo | Contents | Where to send your PR |
|------|----------|------------------------|
| **TermUI** (this repo) | 15 packages, examples, tests, scaffolding CLI | Bug fixes, new widgets, hooks, refactors, tests |
| **TermUI_Docs** | [termui.io](https://www.termui.io) source: Vite + TanStack + MDX content | Doc typos, new doc pages, website UI changes |

[TermUI_Docs on GitHub](https://github.com/Karanjot786/TermUI_Docs).

## Project structure

```
packages/
  core/              Screen buffer, layout engine, input, events
  widgets/           Box, Text, Table, ProgressBar, Spinner, Gauge, VirtualList
  ui/                Select, Tabs, Modal, Toast, Tree, Form, CommandPalette
  jsx/               TSX runtime with hooks
  store/             Global state management
  tss/               Terminal Style Sheets
  router/            Screen routing
  motion/            Spring animations
  data/              System monitoring (CPU, memory, disk, processes)
  testing/           In-memory test renderer
  dev-server/        Hot-reload dev server (uses Bun.spawn)
  quick/             Fluent builder API
  create-termui-app/ Project scaffolding CLI
examples/            Working example apps
```

API docs for each package live on https://www.termui.io. Edit those pages in [TermUI_Docs](https://github.com/Karanjot786/TermUI_Docs).

## First time here? Start here.

Welcome! If this is your first time contributing to TermUI, follow these steps in order.

### 1. Check your Bun version

TermUI uses **Bun 1.3 or newer**. Check yours:

```bash
bun --version
```

If it is older than 1.3, update it:

```bash
curl -fsSL https://bun.sh/install | bash
```

### 2. Fork and clone

Fork the repo on GitHub first. Then clone **your fork** (not the original):

```bash
git clone https://github.com/<your-username>/TermUI.git
cd TermUI
```

### 3. Install and build

```bash
bun install
bun run build
```

Build order matters in a monorepo. Always run `bun run build` from the root — it builds all 15 packages in the correct dependency order automatically.

### 4. Run the tests

```bash
bun run test
```

All 598 tests should pass before you make any changes. If any test fails before you touch anything, open an issue and report it.

### 5. Create your branch

Never work on `main` directly. Create a branch:

```bash
git checkout -b feat/your-feature-name
# or
git checkout -b fix/your-bug-name
```

Branch naming format: `type/short-description`. Example: `fix/empty-list-crash`.

### 6. Make your changes and verify

After your changes, always run all three checks:

```bash
bun run build && bun run test && bun run typecheck
```

All three must pass before you open a PR.

---

## Common setup errors

### `bun: command not found`
Bun is not installed. Install it:
```bash
curl -fsSL https://bun.sh/install | bash
```
Then restart your terminal.

### Build fails with "package not found"
Always run `bun install` from the **root** of the repo, not inside a package folder.

### Tests fail before any changes
This usually means a missing build step. Run:
```bash
bun run build
bun run test
```
If tests still fail, comment on the issue and tag `@Karanjot786`.

### TypeScript errors after adding a widget
Make sure you exported your new widget from the package's `index.ts`. Every new export must be registered there.

---

## PR checklist for first-timers

Before you open your PR, go through this list:

- [ ] I starred the repo ⭐
- [ ] I claimed the issue before starting work
- [ ] My branch name follows `type/short-description` format
- [ ] I ran `bun run build && bun run test && bun run typecheck` — all pass
- [ ] I added a test for my change
- [ ] My PR title follows `type(scope): short description` format
- [ ] I linked the issue in my PR body with `Closes #N`
- [ ] I filled every section of the PR template

## Before you write code

1. **Check existing issues.** Someone might already work on it.
2. **Open an issue first** for anything larger than a small fix. Describe your change and your reason. Saves everyone time if the approach needs discussion.
3. **One pull request per change.** Do not bundle unrelated fixes.

## Using AI coding agents

Using Claude Code, Copilot, Cursor, or another agent is welcome. Most PRs here are written with one. The agent does better work when you set it up right.

1. **Point the agent at the rules.** This repo has [`AGENTS.md`](./AGENTS.md) at the root and one in each major package (`packages/widgets/AGENTS.md`, `packages/ui/AGENTS.md`, and others). Claude Code and Copilot read these automatically. Tell your agent to read the root `AGENTS.md` and the one for the package you are working in before it writes code.
2. **Give it the whole issue.** Issues opened with the **AI-ready task** template carry everything the agent needs: the exact files, the API signature, the acceptance criteria, the test command, and a reference file to copy. Paste the full issue to your agent. Do not summarize it.
3. **Run plan mode first** for anything bigger than a one-line fix. In Claude Code, ask for a plan before edits. Read the plan. Confirm it touches only the files the issue names.
4. **You own the PR, not the agent.** Read the diff before you push. Run `bun run build && bun vitest run && bun run typecheck` yourself. If you do not understand a line the agent wrote, do not submit it. PRs that are clearly generated without understanding get closed.
5. **Keep it surgical.** Agents like to refactor nearby code, reformat files, and add features no one asked for. Reject that. One change per PR. If `bun.lock` shows changes unrelated to your work, revert it with `git checkout origin/main -- bun.lock`.

## Writing code

### Style

- TypeScript strict mode. No `any` without an inline comment explaining why.
- No external runtime dependencies in `@termuijs/core`. The core stays dependency-free.
- Use `node:` prefix for built-in modules. Example: `import { readFileSync } from 'node:fs'`.
- Every state-mutating method on a widget calls `this.markDirty()`.

### Tests

Every package uses [Vitest](https://vitest.dev/). Tests live next to source files. Example: `foo.ts` plus `foo.test.ts`.

```bash
# Run all tests
bun run test

# Run tests for a single package
bun vitest run packages/core

# Run a single test file
bun vitest run packages/widgets/src/data/Gauge.test.ts

# Watch mode
bun run test:watch
```

Add a test when you add a widget or fix a bug. Look at existing tests in the same package for patterns.

### Building

```bash
# Build all packages
bun run build

# Build a single package
cd packages/core && bun run build
```

Each package uses tsup. Output goes to `dist/` with both ESM and CJS formats. Published artifacts run on Node 22+ and Bun.

## Pull request process

1. Fork the repo. Create a branch from `main`. Branch name: `type/short-description`. Example: `fix/empty-list-crash`.
2. **⭐ Star the repo** before you open your PR. The `star-check` job fails otherwise.
3. Make your changes.
4. Run `bun run build && bun run test && bun run typecheck`. All three pass.
5. Write your PR title in the form `type: short description`. Example: `fix: handle empty list in VirtualList`.
6. Link your issue: `Closes #123` in the PR body.

You get a review within 48 hours. Small PRs review faster.

## What reviewers look for

- **Does it break existing tests?** A failing `bun run test` blocks merge.
- **Is there a test for your change?** Bug fixes need a test that would have caught the bug. New features need happy-path coverage and one edge case.
- **Does it match existing style?** Read a few files in the same package first.
- **Are there `markDirty()` calls?** Any widget method you write that changes visible state calls `markDirty()`.
- **Is your commit message clear?** Use: `fix(core): prevent layout overflow on zero-width box` or `feat(widgets): add BarChart widget`.

## Commit / PR title format

```
type(scope): short description

Longer explanation if needed.

Fixes #123
```

**Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `style`, `a11y`, `ci`, `build`, `security`

**Scopes:** `core`, `widgets`, `ui`, `jsx`, `store`, `tss`, `router`, `motion`, `data`, `testing`, `dev-server`, `quick`, `create-termui-app`, `examples` (the `website` scope lives in the separate [TermUI_Docs](https://github.com/Karanjot786/TermUI_Docs) repo)

The CI workflow auto-applies a `type:*` label from your PR title prefix.

## Adding a new widget

1. Create your file in the right package. `packages/widgets/src/` for base widgets. `packages/ui/src/` for compound widgets.
2. Extend the `Widget` base class from `@termuijs/core`.
3. Implement `_renderSelf(screen: Screen)`.
4. Call `this.markDirty()` in every method you write that changes visual state.
5. Add a `caps.unicode` fallback if you use non-ASCII characters.
6. Add a `caps.motion` guard if your widget animates.
7. Export from the package's `index.ts`.
8. Add tests. See `packages/widgets/src/data/Gauge.test.ts` for the pattern.
9. Add a doc page. The doc site lives in a separate repo: [TermUI_Docs](https://github.com/Karanjot786/TermUI_Docs). Create your MDX in `src/content/`. Register it in `src/content/pages.ts`. Open the PR there.

## Adding a new theme

1. Create your `.tss` file in `packages/tss/src/themes/`.
2. Add the theme name to `BUILTIN_THEMES` in `packages/tss/src/themes/index.ts`.
3. Update the theme count in `packages/tss/package.json` and `packages/tss/README.md`.
4. Update the TSS docs page.

---

## Questions?

Open an issue or start a discussion. No question is stupid. The codebase has 15 packages and a lot of moving parts. Ask first, guess later.
