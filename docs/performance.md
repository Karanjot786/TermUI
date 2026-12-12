# Performance

How TermUI renders, how to measure it, and the experimental native engine.

## How rendering works

**Event-driven frames.** No timer runs while the app is idle. When a widget becomes dirty, the root widget (`Widget.onDirty`) or the `LayerManager` (`onDirty`) tells the `App`, and the `App` calls `Renderer.requestFrame()`. The renderer schedules one frame, capped by the fps setting. If a flush fails, it retries once per frame. `Renderer.onError()` reports the first error of a failure streak, and rendering stops when stdout is closed (EPIPE).

**Diff renderer.** The `Screen` keeps a front and a back cell buffer. Each frame the renderer compares them and writes only the cells that changed. It emits SGR deltas: it resets attributes only when one turns off, otherwise it adds attributes or switches colors in place. Output is wrapped in DEC 2026 synchronized output. A frame with no changes writes nothing.

**Fast text paths.** Printable ASCII skips `Intl.Segmenter` in `stringWidth`, `truncate`, `splitGraphemes` and `writeString`. This matters most when scrolling long lists.

**Targeted re-render.** In JSX, `setState` marks only its own component dirty. The reconciler re-renders the top-most dirty components and swaps their widgets in place with `Widget.replaceChild()`. It falls back to a root re-render when the root is dirty or a fiber cannot be mapped. A state change in a child does not re-run its parent or siblings.

**No full repaint.** `setState` does not call `screen.invalidate()`. The `App` clears the back buffer and re-renders the tree into it, so the diff is correct.

**Terminal oracle test.** The test replays the renderer's real output bytes through a minimal terminal emulator and asserts that the emulated screen matches the renderer's front buffer. Scenarios include long-to-short text, wide characters, border removal, tab switching, scrolling lists and emoji. When the native engine is built locally, every scenario also runs against it.

## Measured results

From `bun run bench:resource --quick` and the core benchmarks, before and after the 0.2.0 work:

| Metric | Before | After |
|---|---|---|
| Idle wakeups | 59/s | 0.2/s |
| Idle CPU over 5 s | 33.9 ms | 6.9 ms |
| Bytes per update (typing / counter) | 2103 / 2103 | 33 / 31 |
| Startup to first frame | 67.5 ms | about 35 to 40 ms ([sources](#startup-sources)) |
| Big list, 500 scroll steps (CPU) | 4375 ms | 868 ms |
| Full repaint, 200x50 colorful | 144 KB | 104 KB |

<a id="startup-sources"></a>TermUI takes about 35 to 40 ms from process start to first frame. Three runs measure it with different methods, so the number differs by a few milliseconds:

| Source | Startup | What it measures |
|---|---|---|
| `bun run bench:resource --quick` (table above) | 34 ms | process start to first frame, quick run |
| `bench/resource/baseline.json`, `startup.processStartToFirstFrameMs` | 40 ms | process start to first frame, committed baseline |
| `bun run bench:engine`, startup scenario | about 42 ms | first frame with the engine on or off, under load |

The bytes-per-update row was first published as 2195 to 20. Those runs rendered a blank screen: a layout bug gave the scenarios' auto-height `Box` a height of 0. The numbers above were measured with the layout fix applied to 0.1.7 and 0.2.0, with the TypeScript renderer, so the text is on screen.

## How to measure

Build first. The benchmark children import each package's `dist`.

```sh
bun run build
bun run bench:resource                       # full run, 60 s soak
bun run bench:resource --quick               # 10 s soak
bun run bench:resource --only=idle,startup
```

It measures idle CPU wakeups, RSS, bytes per frame, startup time, RSS growth over a soak run and install size. `bench/resource/baseline.json` is a committed reference run. Details are in [bench/resource/README.md](../bench/resource/README.md).

For the micro-benchmarks of core, run `bun run bench`.

To compare the TypeScript renderer with the native engine on the same scenarios:

```sh
bun crates/engine/bench.ts        # synthetic buffers, renderer only
bun run bench:engine              # real App + widgets (bench/engine/run.ts)
```

To compare layout throughput between two releases (git worktrees of `v0.2.0` and `v0.3.0`, interleaved runs, median of 5):

```sh
bun run bench:layout              # writes bench/layout/baseline.json
```

## Native engine

`crates/engine` is a Rust render core built with napi-rs, published as `@termuijs/engine` with prebuilt binaries. Core does not depend on it. When the package is installed, `App` loads it and uses it for every frame. Without it, or when it has no binary for the platform, TermUI uses the TypeScript renderer. Building TermUI never needs Rust.

```sh
bun add @termuijs/engine          # turn it on
TERMUI_NATIVE=0 bun app.ts        # force the TypeScript renderer
```

`app.renderer.setNativeEngine(null)` switches one app back to TypeScript. `loadNativeEngine()` from `@termuijs/core` returns the engine App would use, or null.

Real apps through `App` (120x40, `bun run bench:engine`, median of 7-11 runs, Apple Silicon under load). Paint is layout plus widget render into the `Screen`, which includes packing cells for the engine. Flush is diff, encode and write.

| scenario | paint+flush ms p50 (TS / native) | flush ms p50 | CPU ms/frame | bytes/frame |
|---|---|---|---|---|
| list cursor scroll (VirtualList, 10k items) | 0.47 / 0.45 | 0.13 / 0.08 | 1.09 / 0.90 | 363 / 151 |
| log view scrolling (all rows shift) | 0.47 / 0.37 | 0.18 / 0.05 | 1.11 / 0.68 | 2955 / 131 |
| dashboard (gauges, sparklines, 30-row table) | 1.10 / 1.08 | 0.14 / 0.05 | 1.98 / 1.84 | 1713 / 1393 |
| typing into a TextInput (stdin) | 0.61 / 0.55 | 0.09 / 0.02 | 1.41 / 1.14 | 127 / 122 |
| resize (full repaint every frame) | 0.97 / 0.85 | 0.23 / 0.07 | 3.26 / 3.00 | 7977 / 6127 |

The committed run in `bench/engine/baseline.json` (2026-12-11, Apple M1 8 GB, load about 3) puts the native flush at 2.8 to 4.8x faster than TypeScript (flush ms p50): list scroll 2.8x, dashboard 3.5x, resize 3.5x, typing 3.8x, log scroll 4.8x.

Loading the engine adds about 2 ms to `new App()` (module lookup and dlopen). Time to first frame stays within noise (about 35 to 40 ms either way, see [startup sources](#startup-sources)), and RSS is the same. Packing cells as they are written costs about 0.05 ms per full 120x40 paint; the faster flush more than pays for it.

How it works:

- Cells live in a shared `Uint32Array`, four `u32` per cell: glyph, fg, bg, attrs. Colors are reduced to the terminal's depth with `packColor`.
- One `diffEncode()` call per frame diffs the buffers and returns the frame bytes. It emits only changed cells, with SGR deltas, short cursor moves and DEC 2026 sync. It returns nothing on an idle frame.
- Scrolled bands of at least 3 rows are found with row hashes (shifted by up to 32 lines, verified exactly). The engine emits DECSTBM and SU so the terminal shifts them, then repaints only the exposed rows.
- Multi-codepoint graphemes (emoji with skin tones, flags, ZWJ sequences) are interned in a bounded table of 4096. The renderer falls back to the TypeScript path only when the engine has no interner or the table is full.

To hand an engine to a renderer yourself (for example a `Renderer` built without `App`):

```ts
renderer.setNativeEngine(engine)
```

The `Screen` API does not change. `Screen.invalidations` keeps the native front buffer in sync across invalidate, resize and fallback. Core tests cover packing and fallback with a fake engine, so CI does not need Rust.

Build and test it locally:

```sh
cd crates/engine
cargo test --release
cargo build --release
bun crates/engine/bench.ts
```

Results (200x50, 300 frames, Apple Silicon; TS is the current renderer with SGR deltas):

| scenario | TS ms/frame | Rust ms/frame | TS bytes/frame | Rust bytes/frame |
|---|---|---|---|---|
| typing (1 row changes) | 0.98 | 0.10 | 43 | 37 |
| scroll (all rows shift) | 1.17 | 0.20 | 10835 | 252 |
| full repaint, many colors | 1.91 | 0.39 | 104365 | 76363 |

Not done yet: scroll-down detection, ECH and REP run compression, layer compositing and hit grid, and a packed `Screen` in TypeScript that writes into these buffers. See [crates/engine/README.md](../crates/engine/README.md).
