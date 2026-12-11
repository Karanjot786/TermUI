# Resource benchmarks

Measures what the micro-benchmarks in `packages/core/src/benchmark` do not: idle CPU wakeups, RSS,
bytes written per frame, startup time and install size.

```sh
bun run bench:resource            # full run (soak 60s)
bun run bench:resource --quick    # soak 10s, for CI
bun run bench:resource --only=idle,startup
bun run bench:resource --soak=120 --out=/tmp/x.json
```

Results go to `bench/resource/results/<timestamp>.json` (gitignored) and a table prints to stdout.
`baseline.json` is a committed reference run. Compare by eye or diff the JSON.
Requires `bun run build` first (children import each package's `dist`).

## How it works

`child.ts` runs one scenario per fresh process, so RSS is per scenario. Before TermUI loads it wraps
`setInterval`/`setTimeout`/`setImmediate` to count callbacks, replaces `process.stdout.write` with a
counting sink (80x24 fake TTY, no pty needed), and fakes `stdin.isTTY`. A "frame" is one write
containing the synchronized-output end marker `ESC[?2026l`.

## Scenarios and metrics

| Scenario | What | Metrics |
|---|---|---|
| idle | static Box+Text, 5s after first frame | wakeups/s per timer kind, bytes, frames, CPU ms and %, RSS, heap |
| jsx-typing | 200 `setState` calls on a JSX text line, awaiting each frame | ms/step p50/p95, bytes/step, CPU |
| counter-tick | 60 counter updates in JSX, 19 static rows around it | bytes/step (a tiny counter should cost tiny bytes) |
| big-list | `VirtualList` with 10k items, 500 `selectNext()` | ms/step p95, bytes/step |
| startup | process start -> first flushed frame (median of 5); import time of core, widgets, ui, jsx (median of 5 each) | ms |
| soak | counter at 10 updates/s for N seconds, RSS sampled (every 5s, 1s in quick mode) | least-squares RSS slope in MB/min after the first sample; ~0 means no leak |
| dist | size of each `packages/*/dist` | bytes, with and without `.map` |

Notes: ms/step includes waiting for the next 30fps frame tick (~33ms floor), so it measures
update-to-pixels latency, not pure CPU. `cpuMs` is the pure CPU figure. `noFrameSteps` counts steps
where no frame was flushed within 250ms.
