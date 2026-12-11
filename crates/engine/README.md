# termui-engine (experimental)

Native render core for TermUI, in Rust via napi. Experimental. Opt in with `Renderer.setNativeEngine()`; see [docs/performance.md](../../docs/performance.md).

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

Results (200x50, 300 frames, Apple Silicon; TS = current renderer with SGR deltas):

| scenario | TS ms/frame | Rust ms/frame | TS bytes/frame | Rust bytes/frame |
|---|---|---|---|---|
| typing (1 row changes) | 0.98 | 0.10 | 43 | 37 |
| scroll (all rows shift) | 1.17 | 0.20 | 10835 | 252 |
| full repaint, many colors | 1.91 | 0.39 | 104365 | 76363 |

Scrolled bands are detected with row hashes (verified exactly) and shifted by the
terminal (DECSTBM + SU), so only newly exposed rows are painted. Multi-codepoint
graphemes are interned (bounded table, ids above any Unicode scalar).

Next: scroll-down detection, ECH/REP run compression, layer compositing + hit grid, then a packed `Screen`
in TS that writes into these buffers, behind a flag.
