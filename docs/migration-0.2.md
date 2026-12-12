# Migration to 0.2.0

0.2.0 removes unused modules, raises the Node floor, and changes one router default. This page lists every breaking change with before and after.

## Node 22.3 or newer

Node 18 and 20 are end of life. Core loads `fs`, `path` and `os` on demand with `process.getBuiltinModule`, which needs Node 22.3 or newer. Every package declares `"node": ">=22.3"` in `engines` (0.3.1 tightened this from `>=22`, which let Node 22.0 to 22.2 install and then fail).

Before: Node 18 and 20 worked.
After: use Node 22.3 or newer, or Bun 1.3 or newer.

## `@termuijs/core`: removed exports

These had no consumers in any package, example or registry component, and were not documented on the docs site.

| Removed | Notes |
|---|---|
| `HotkeyManager`, `HotkeyHandler` | Use `ChordMatcher` (still exported) or `useKeymap` from `@termuijs/jsx`. |
| `LiveRender` | Use `App`, which owns the `Renderer`. |
| `Scheduler`, `scheduler` | Use `setTimeout` and `setInterval`, or `@termuijs/motion` for animation. |
| `CommandHistory`, `CommandHistoryOptions` | Keep your own array of entries. |
| `History`, `createHistory`, `HistoryOptions` | Same. |
| `createTestScreen`, `testScreenToString`, `testScreenSetCell`, `testScreenGetCell`, `testScreenClear`, `testScreenSetString`, `TestScreen` | Use `Screen` directly, or `@termuijs/testing`. |

`ChordMatcher` and `MouseGestures` stay.

Before:

```ts
import { HotkeyManager, createTestScreen } from '@termuijs/core'
```

After:

```ts
import { ChordMatcher, Screen } from '@termuijs/core'
import { render } from '@termuijs/testing'
```

## `@termuijs/jsx`: removed hooks

| Removed | Notes |
|---|---|
| `useHistory`, `UseHistoryActions`, `UseHistoryState` | Keep undo state in `useState`. |
| `usePrevious` | Store the value in `useRef` and update it in `useEffect`. |
| `useFeedback`, `triggerFeedback`, `AUDIBLE_FEEDBACK_TYPES`, `FeedbackType`, `FeedbackOptions` | Write to stdout directly (for example the bell character `\x07`). |
| `useViewMeta`, `ViewMeta`, `ViewMetaCursor`, `ViewMetaMouseMode` | No replacement. |
| `useTypeahead` | Handle keys with `useInput` and match against your items. |

`usePackageManager`, `detectPackageManager` and `getPackageManagerCommands` were removed in an earlier commit and then restored, because the registry build ships them. They are unchanged.

`usePrevious` before and after:

```ts
// before
const prev = usePrevious(value)

// after
const ref = useRef(value)
useEffect(() => { ref.current = value })
const prev = ref.current
```

## `@termuijs/tss`: `resolveImports` removed

The importer module was unused and undocumented. `resolveImports(source, basePath)` expanded `@import` lines in a stylesheet. Resolve those files yourself and concatenate them before calling `parse`.

```ts
// before
import { parse, tokenize, resolveImports } from '@termuijs/tss'
const sheet = parse(tokenize(resolveImports(source, basePath)))

// after
import { readFileSync } from 'node:fs'
import { parse, tokenize } from '@termuijs/tss'
const sheet = parse(tokenize([readFileSync('styles/base.tss', 'utf8'), source].join('\n')))
```

## `@termuijs/router`: `autoUnmount` defaults to false

`Router.autoUnmount` used to default to `true`. Apps that listened for `navigate` themselves, without `RouterView`, lost every component (including the root that held their state) on each navigation. The reconciler already destroys the old screen's components when the screen is swapped, so the default is now `false`. `RouterView` restores the previous value on unmount instead of forcing `true`.

Before: navigation unmounted all components unless you set `autoUnmount: false`.
After: navigation keeps app state. Set `autoUnmount: true` if you relied on the old behavior.

## `create-termui-app add`

`create-termui-app add` no longer installs components. It prints the equivalent `npx termuijs add` command and exits with a non-zero code.

```bash
# before
npx create-termui-app add spinner

# after
npx termuijs add spinner
```

## Removed examples

`examples/data-grid`, `examples/chat-app`, `examples/02-simple-button` and `examples/calculator` are gone. They were a stub, a duplicate of `ChatThread` in `@termuijs/ui`, and two hand-rolled buttons. Use `examples/showcase` and `examples/widget-gallery` for widgets, and `ChatThread` from `@termuijs/ui` for chat UIs.

## Behavior changes that are not API breaks

- Input: a lone Escape key now waits 50 ms (was 500 ms). Set `escapeTimeoutMs` on the input parser to change it.
- Rendering is event-driven. No timer runs while the app is idle. See [performance.md](./performance.md).
- JSX state updates re-render only the components whose state changed.
- `EventEmitter` now delivers an `emit()` of an event made from inside a handler of that same event.
- `stripAnsiControl` removes OSC, DCS, PM and APC payloads, not only their introducers.
