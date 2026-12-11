# termui-engine (prototype)

Native render core for TermUI, in Rust via napi. Not wired into the packages yet.

- Cells are shared `Uint32Array`s owned by JS (zero-copy), 4 x u32 per cell:
  glyph, fg, bg, attrs (see `src/lib.rs`).
- One call per frame: `diffEncode(front, back, cols, rows)` diffs the buffers, emits
  ANSI only for changed cells with minimal SGR and cursor bytes, updates `front`,
  and returns the frame bytes (empty when nothing changed), wrapped in DEC 2026.

```sh
cargo test --release        # unit tests
cargo build --release
bun crates/engine/bench.ts  # vs the current TypeScript Screen+Renderer
```

First results (200x50, 300 frames, Apple Silicon):

| scenario | TS ms/frame | Rust ms/frame | TS bytes/frame | Rust bytes/frame |
|---|---|---|---|---|
| typing (1 row changes) | 0.98 | 0.09 | 43 | 37 |
| scroll (all rows shift) | 1.40 | 0.20 | 11031 | 10693 |
| full repaint, many colors | 2.10 | 0.26 | 144361 | 76363 |

Next: grapheme interning for multi-codepoint glyphs, hardware scroll (DECSTBM),
ECH/REP run compression, layer compositing + hit grid, then a packed `Screen`
in TS that writes into these buffers, behind a flag.
