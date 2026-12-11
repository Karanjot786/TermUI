# termui-engine (experimental)

Native render core for TermUI, in Rust via napi, published as `@termuijs/engine`. `App` uses it automatically when that package is installed (`TERMUI_NATIVE=0` opts out); see [docs/performance.md](../../docs/performance.md).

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

Results (200x50, 300 frames, best of several runs on a busy Apple Silicon laptop; TS = current renderer with SGR deltas):

| scenario | TS ms/frame | Rust ms/frame | TS bytes/frame | Rust bytes/frame |
|---|---|---|---|---|
| typing (1 row changes) | 1.0 | 0.10 | 43 | 37 |
| scroll (all rows shift) | 1.2 | 0.12 | 10835 | 252 |
| runs (long same-glyph runs flip) | 3.1 | 0.09 | 10374 | 756 |
| full repaint, many colors | 2.0 | 0.29 | 104365 | 76126 |

- Scrolled bands (up or down) are detected with sampled row signatures confirmed by an exact
  row compare, and shifted by the terminal (DECSTBM + SU/SD), so only exposed rows are painted.
  Detection is skipped when fewer than 3 rows changed, and a full repaint finds no matching
  signatures, so it costs O(rows) (earlier full-row hashing added ~0.13 ms to repaints).
- Runs of one narrow ASCII glyph+style use REP (`ESC [ n b`) when shorter than the literal text;
  default-styled blank runs use ECH (`ESC [ n X`) when cheaper. Wide and non-ASCII glyphs never use REP.
- Cursor moves pick the shortest of CUP, CUF, CUB, CR+CUF and CR/LF steps down (never CUB from
  the pending-wrap column; LF only moves down within the screen so it can't scroll).
- Multi-codepoint graphemes are interned (bounded table, ids above any Unicode scalar).

Next: layer compositing + hit grid, then a packed `Screen` in TS that writes into these buffers,
behind a flag.
