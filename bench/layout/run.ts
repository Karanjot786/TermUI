// Layout computation: two git refs, interleaved runs, median layouts/s per node count.
// Usage: bun bench/layout/run.ts [--runs=5] [--before=v0.2.0] [--after=v0.3.0] [--out=<file>]
// Each ref is checked out into a temporary git worktree; the benchmark file is
// packages/core/src/benchmark/layout-computation.ts at that ref, run as is.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..', '..');
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const runs = Number(arg('runs') ?? 5);
const refs = { before: arg('before') ?? 'v0.2.0', after: arg('after') ?? 'v0.3.0' };
const outFile = arg('out') ?? join(here, 'baseline.json');
const BENCH = 'packages/core/src/benchmark/layout-computation.ts';

const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
};

const tmp = mkdtempSync(join(tmpdir(), 'termui-layout-'));
const trees = { before: join(tmp, 'before'), after: join(tmp, 'after') };
const commits = { before: git('rev-parse', '--short', `${refs.before}^{commit}`), after: git('rev-parse', '--short', `${refs.after}^{commit}`) };

type Row = { nodeCount: number; layoutsPerSec: number };
const samples: Record<'before' | 'after', Map<number, number[]>> = { before: new Map(), after: new Map() };

function once(side: 'before' | 'after'): void {
    const r = spawnSync(process.execPath, [join(trees[side], BENCH)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000 });
    const line = r.stdout.split('\n').find((l) => l.startsWith('BENCH_RESULT_JSON:'));
    if (!line) throw new Error(`${side} failed (exit ${r.status})`);
    const payload = JSON.parse(line.slice('BENCH_RESULT_JSON:'.length)) as { results: Row[] };
    for (const { nodeCount, layoutsPerSec } of payload.results) {
        const list = samples[side].get(nodeCount) ?? [];
        list.push(layoutsPerSec);
        samples[side].set(nodeCount, list);
    }
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;

try {
    for (const side of ['before', 'after'] as const) git('worktree', 'add', '--detach', trees[side], refs[side]);
    for (let i = 0; i < runs; i++) {
        process.stderr.write(`run ${i + 1}/${runs}\n`);
        for (const side of i % 2 ? (['after', 'before'] as const) : (['before', 'after'] as const)) once(side);
    }
} finally {
    for (const side of ['before', 'after'] as const) spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', trees[side]]);
    rmSync(tmp, { recursive: true, force: true });
}

const results = [...samples.before.keys()].sort((a, b) => a - b).map((nodeCount) => {
    const before = Math.round(median(samples.before.get(nodeCount)!));
    const after = Math.round(median(samples.after.get(nodeCount)!));
    return { nodeCount, before, after, ratio: Math.round((after / before) * 100) / 100 };
});

const doc = {
    timestamp: new Date().toISOString(),
    runtime: `bun ${process.versions.bun}`,
    platform: `${process.platform}-${process.arch}`,
    machine: `${cpus()[0]?.model ?? 'unknown'}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB, Darwin ${release()}`,
    commits: { before: `${refs.before} (${commits.before})`, after: `${refs.after} (${commits.after})` },
    runs,
    results,
};
mkdirSync(join(outFile, '..'), { recursive: true });
writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');
console.table(results);
