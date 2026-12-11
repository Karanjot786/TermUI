# Resource benchmarks

Measures what the micro-benchmarks in `packages/core/src/benchmark` do not: idle CPU wakeups, RSS,
bytes written per frame, startup time and install size.

```sh
bun run bench:resource            # full run (soak 60s)
bun run bench:resource --quick    # soak 10s, for CI
bun run bench:resource --only=idle,startup
bun run bench:resource --check    # CI budget gate, see below
bun run bench:resource --soak=120 --out=/tmp/x.json
```

Results go to `bench/resource/results/<timestamp>.json` (gitignored) and a table prints to stdout.
`baseline.json` is a committed reference run. Compare by eye or diff the JSON.
Requires `bun run build` first (children import each package's `dist`).

## How it works

`child.ts` runs one scenario per fresh process, so RSS is per scenario. Before TermUI loads it wraps
`setInterval`/`setTimeout`/`setImmediate` to count callbacks, replaces `process.stdout.write` with a
counting sink (80x24 fake TTY, no pty needed), fakes `stdin.isTTY`, and sets `TERMUI_NATIVE=0` so
every run measures the TypeScript renderer (`bun run bench:engine` compares renderers). A "frame" is one write
containing the synchronized-output end marker `ESC[?2026l`.

## Scenarios and metrics

| Scenario | What | Metrics |
|---|---|---|
| idle | static Box+Text, 5s after first frame | wakeups/s per timer kind, bytes, frames, CPU ms and %, RSS, heap |
| jsx-typing | 200 `setState` calls on a JSX text line, awaiting each frame | ms/step p50/p95, bytes/step, CPU |
| counter-tick | 60 counter updates in JSX, 19 static rows around it | bytes/step (a tiny counter should cost tiny bytes) |
| big-list | `VirtualList` with 10k items, 500 `selectNext()` | ms/step p95, bytes/step |
| big-tree | ~155 widgets (22 rows x 6 `Text`), 300 single-`Text` updates | CPU per update should track the change, not the tree (partial repaint) |
| jsx-big-tree | same shape in JSX, one row component's state changes per step | same, through the dirty-fiber + `replaceChild` path |
| startup | process start -> first flushed frame (median of 5); import time of core, widgets, ui, jsx (median of 5 each) | ms |
| soak | counter at 10 updates/s for N seconds, RSS sampled (every 5s, 1s in quick mode) | least-squares RSS slope in MB/min after the first sample; ~0 means no leak |
| dist | size of each `packages/*/dist` | bytes, with and without `.map` |

Notes: ms/step includes waiting for the next 30fps frame tick (~33ms floor), so it measures
update-to-pixels latency, not pure CPU. `cpuMs` is the pure CPU figure. `noFrameSteps` counts steps
where no frame was flushed within 250ms.

## Budget gate (`--check`)

`--check` implies `--quick` and runs only idle, jsx-typing, counter-tick and startup, then exits 1 if
any budget is exceeded. CI runs it as the `resource-budget` job in `.github/workflows/ci.yml`.

| Metric | Budget | Typical local value | Why this limit |
|---|---|---|---|
| idle `totalWakeupsPerSec` | <= 2 | ~0.2 | An idle app must not poll. A regression to a render timer shows as 30+ |
| jsx-typing `bytesPerStepP50` | <= 200 | ~33 | Diffed updates; a full repaint is ~2100 bytes |
| counter-tick `bytesPerStepP50` | <= 200 | ~31 | Same, for a tiny counter among static rows |
| startup `processStartToFirstFrameMs` | <= 150 | ~40 | Median of 5 runs; wide headroom for slow shared runners |

Wakeups and bytes are deterministic counts, so their limits sit 10x above normal and only trip on real
regressions. Startup is the only timing metric, hence the wide margin. Change the limits in the
`budgets` array at the bottom of `run.ts`.
