// TS vs native render engine on real App + widget scenarios. Each (scenario, mode)
// runs in fresh processes (child.ts), interleaved, and the median of --runs is kept.
// Usage: bun bench/engine/run.ts [--runs=5] [--only=dashboard,typing] [--out=<file>]
// Requires `bun run build` and a native binary (cd packages/engine && bun run build:native).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const runs = Number(arg('runs') ?? 5);
const all = ['list-scroll', 'log-scroll', 'dashboard', 'typing', 'resize', 'startup'];
const only = arg('only')?.split(',') ?? all;
const modes = ['ts', 'native'] as const;

function run(scenario: string, mode: string): Record<string, any> {
    const r = spawnSync(process.execPath, [join(here, 'child.ts'), scenario, mode], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000,
    });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT:'));
    if (!line) throw new Error(`${scenario}/${mode} failed (exit ${r.status})`);
    return JSON.parse(line.slice(7));
}

const median = (rs: Record<string, any>[]) => {
    const o: Record<string, any> = {};
    for (const k of Object.keys(rs[0]!)) {
        const v = rs.map((r) => r[k]);
        o[k] = typeof v[0] === 'number' ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : v[0];
    }
    return o;
};

const results: Record<string, Record<string, any>> = {};
for (const s of only) {
    process.stderr.write(`${s} x${runs}...\n`);
    const acc: Record<string, Record<string, any>[]> = { ts: [], native: [] };
    for (let i = 0; i < runs; i++) for (const m of i % 2 ? [...modes].reverse() : modes) acc[m]!.push(run(s, m));
    results[s] = { ts: median(acc['ts']!), native: median(acc['native']!) };
}

const doc = { timestamp: new Date().toISOString(), runs, runtime: `bun ${process.versions.bun}`, platform: `${process.platform}-${process.arch}`, results };
const outFile = arg('out') ?? join(here, 'results', `${doc.timestamp.replace(/[:.]/g, '-')}.json`);
mkdirSync(join(outFile, '..'), { recursive: true });
writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');

const rows: string[][] = [['scenario (ts / native)', 'flush ms p50', 'flush ms p95', 'paint ms p50', 'paint+flush p50', 'cpu ms/frame', 'bytes/frame', 'rss MB']];
const pair = (r: any, k: string) => `${r.ts[k]} / ${r.native[k]}`;
for (const [s, r] of Object.entries(results)) {
    if (s === 'startup') {
        rows.push([s, `first frame ms ${pair(r, 'firstFrameMs')}`, `new App() ms ${pair(r, 'appCtorMs')}`, '', '', '', '', pair(r, 'rssMB')]);
        continue;
    }
    rows.push([s, pair(r, 'flushMsP50'), pair(r, 'flushMsP95'), pair(r, 'paintMsP50'), pair(r, 'frameMsP50'),
        pair(r, 'cpuMsPerFrame'), pair(r, 'bytesPerFrame'), pair(r, 'rssMB')]);
}
if (Object.values(results).some((r) => r.native.autoLoaded === false)) {
    console.log('note: App did not auto-load the engine; the harness wired it by hand.');
}
const w = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
for (const r of rows) console.log(r.map((x, c) => x.padEnd(w[c]!)).join('  '));
console.log(`\nwrote ${outFile}`);
