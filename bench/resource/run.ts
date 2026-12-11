// Resource benchmark runner. Each scenario runs in a fresh child process (child.ts).
// Usage: bun bench/resource/run.ts [--quick] [--check] [--soak=<sec>] [--only=idle,soak] [--out=<file>]
// --check: run idle, jsx-typing, counter-tick, startup only and exit 1 if a budget is exceeded.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../..');
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const check = process.argv.includes('--check');
const quick = process.argv.includes('--quick') || check;
const soakSec = Number(arg('soak') ?? (quick ? 10 : 60));
const only = arg('only')?.split(',') ?? (check ? ['idle', 'jsx-typing', 'counter-tick', 'startup'] : undefined);
const want = (s: string) => !only || only.some((o) => s.startsWith(o));

function run(scenario: string): Record<string, any> {
    const args = [join(here, 'child.ts'), scenario, `--duration=${soakSec}`];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: (soakSec + 60) * 1000 });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT:'));
    if (!line) throw new Error(`scenario ${scenario} failed (exit ${r.status})`);
    return JSON.parse(line.slice(7));
}

/** Median of each numeric field across n fresh processes (startup/import are noisy). */
function median(scenario: string, n = 5): Record<string, any> {
    const runs = Array.from({ length: n }, () => run(scenario));
    const out: Record<string, any> = {};
    for (const k of Object.keys(runs[0]!)) {
        const v = runs.map((r) => r[k]).sort((a, b) => a - b);
        out[k] = v[Math.floor(v.length / 2)];
    }
    return { ...out, runs: n };
}

function distSizes() {
    const out: Record<string, { bytes: number; bytesNoMaps: number }> = {};
    const walk = (d: string, f: (p: string, n: number) => void) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            const p = join(d, e.name);
            e.isDirectory() ? walk(p, f) : f(p, statSync(p).size);
        }
    };
    for (const pkg of readdirSync(join(root, 'packages')).sort()) {
        const d = join(root, 'packages', pkg, 'dist');
        if (!existsSync(d)) continue;
        let bytes = 0, bytesNoMaps = 0;
        walk(d, (p, n) => { bytes += n; if (!p.endsWith('.map')) bytesNoMaps += n; });
        out[pkg] = { bytes, bytesNoMaps };
    }
    return out;
}

const results: Record<string, any> = {};
for (const s of ['idle', 'jsx-typing', 'counter-tick', 'big-list', 'big-tree', 'jsx-big-tree']) {
    if (!want(s)) continue;
    process.stderr.write(`running ${s}...\n`);
    results[s] = run(s);
}
if (want('startup')) {
    process.stderr.write('running startup (median of 5)...\n');
    results['startup'] = {
        ...median('startup'),
        imports: Object.fromEntries(['core', 'widgets', 'ui', 'jsx'].map((l) => [l, median(`import-${l}`)])),
    };
}
if (want('soak')) {
    process.stderr.write(`running soak (${soakSec}s)...\n`);
    results['soak'] = run('soak');
}
results['dist'] = distSizes();

const doc = {
    timestamp: new Date().toISOString(),
    quick, soakSec, runtime: `bun ${process.versions.bun}`, platform: `${process.platform}-${process.arch}`,
    results,
};
const outFile = arg('out') ?? join(here, 'results', `${doc.timestamp.replace(/[:.]/g, '-')}.json`);
mkdirSync(join(outFile, '..'), { recursive: true });
writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');

// ── table ──
const R = results;
const rows: Array<[string, string, string]> = [];
const add = (sc: string, m: string, v: unknown) => rows.push([sc, m, String(v)]);
if (R['idle']) {
    const i = R['idle'];
    add('idle', 'wakeups/s (interval|immediate|timeout)', `${i.intervalWakeupsPerSec} | ${i.immediateWakeupsPerSec} | ${i.timeoutWakeupsPerSec}`);
    add('idle', 'bytes written / frames (5s)', `${i.bytesWritten} / ${i.framesFlushed}`);
    add('idle', 'cpu ms (5s) / %', `${i.cpuMs} / ${i.cpuPct}%`);
    add('idle', 'rss / heap MB', `${i.rssMB} / ${i.heapUsedMB}`);
}
for (const s of ['jsx-typing', 'counter-tick', 'big-list', 'big-tree', 'jsx-big-tree']) {
    const r = R[s]; if (!r) continue;
    add(s, 'bytes/step p50 / p95 / mean', `${r.bytesPerStepP50} / ${r.bytesPerStepP95} / ${r.bytesPerStepMean}`);
    add(s, 'ms/step p50 / p95', `${r.msP50} / ${r.msP95}`);
    add(s, 'total cpu ms', r.cpuMs);
    add(s, 'rss / heap MB', `${r.rssMB} / ${r.heapUsedMB}`);
}
if (R['startup']) {
    const s = R['startup'];
    add('startup', 'process start -> first frame ms', s.processStartToFirstFrameMs);
    for (const [l, v] of Object.entries<any>(s.imports)) add('startup', `import @termuijs/${l} ms`, v.importMs);
}
if (R['soak']) {
    const s = R['soak'];
    add('soak', `rss slope MB/min (${s.durationSec}s, ${s.updates} updates)`, s.rssSlopeMBPerMin);
    add('soak', 'rss first -> last MB', `${s.samples[0].rssMB} -> ${s.samples.at(-1).rssMB}`);
}
const kb = (n: number) => (n / 1024).toFixed(1) + ' KB';
for (const [p, d] of Object.entries<any>(R['dist'])) add('dist', p, `${kb(d.bytesNoMaps)} (${kb(d.bytes)} with maps)`);

const w = [0, 1, 2].map((c) => Math.max(...rows.map((r) => r[c]!.length)));
for (const r of rows) console.log(r.map((x, c) => x.padEnd(w[c]!)).join('  '));
console.log(`\nwrote ${outFile}`);

// ── budget gate (--check). Limits have headroom for noisy shared CI runners; see README. ──
if (check) {
    const budgets: Array<[string, number, number, string]> = [
        ['idle total wakeups/s', R['idle'].totalWakeupsPerSec, 2, 'idle.totalWakeupsPerSec'],
        ['jsx-typing bytes/update p50', R['jsx-typing'].bytesPerStepP50, 200, 'jsx-typing.bytesPerStepP50'],
        ['counter-tick bytes/update p50', R['counter-tick'].bytesPerStepP50, 200, 'counter-tick.bytesPerStepP50'],
        ['startup first frame ms', R['startup'].processStartToFirstFrameMs, 150, 'startup.processStartToFirstFrameMs'],
    ];
    let failed = false;
    console.log('\nresource budgets:');
    for (const [name, value, max] of budgets) {
        const ok = typeof value === 'number' && value <= max;
        if (!ok) failed = true;
        console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: ${value} (max ${max})`);
    }
    if (failed) { console.error('resource budget exceeded'); process.exit(1); }
}
