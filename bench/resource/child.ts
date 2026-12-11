// Runs ONE scenario in this (fresh) process and prints `RESULT:<json>` to fd 1.
// Usage: bun child.ts <scenario> [--duration=<sec>]
// Everything below the "shim" section must run before TermUI is imported.
import { writeSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Workspace packages are not hoisted to the root, so import their built dist by path.
const pkg = (n: string): Promise<any> =>
    import(pathToFileURL(fileURLToPath(new URL(`../../packages/${n}/dist/index.js`, import.meta.url))).href);

const scenario = process.argv[2] ?? '';
const durationArg = process.argv.find((a) => a.startsWith('--duration='));
const SOAK_SEC = durationArg ? Number(durationArg.split('=')[1]) : 60;

// ── shim: timer counters + counting stdout sink + fake TTY ──
const wake = { interval: 0, timeout: 0, immediate: 0 };
const g = globalThis as any;
const wrap = (name: 'setInterval' | 'setTimeout' | 'setImmediate', key: keyof typeof wake) => {
    const orig = g[name];
    g[name] = (fn: (...a: any[]) => void, ...rest: any[]) =>
        orig((...a: any[]) => { wake[key]++; return fn(...a); }, ...rest);
};
wrap('setInterval', 'interval');
wrap('setTimeout', 'timeout');
wrap('setImmediate', 'immediate');

const SYNC_END = '\x1b[?2026l';
let bytes = 0, writes = 0, frames = 0;
let firstFrameMs = -1;
let frameWaiter: (() => void) | null = null;
const out = process.stdout as any;
out.isTTY = true;
Object.defineProperty(out, 'columns', { value: 80, configurable: true });
Object.defineProperty(out, 'rows', { value: 24, configurable: true });
out.write = (chunk: any, enc?: any, cb?: any) => {
    const s = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    bytes += Buffer.byteLength(s);
    if (process.env['BENCH_DUMP']) writeSync(2, JSON.stringify(s).slice(0, 6000) + '\n'); // debug: show raw frames
    writes++;
    if (s.includes(SYNC_END)) {
        frames++;
        if (firstFrameMs < 0) firstFrameMs = process.uptime() * 1000;
        const w = frameWaiter; frameWaiter = null; w?.();
    }
    (typeof enc === 'function' ? enc : cb)?.();
    return true;
};
const inp = process.stdin as any;
inp.isTTY = true;
inp.setRawMode = () => inp;
process.env['TERM'] = 'xterm-256color';
// Pin the TypeScript renderer so budgets measure one stable renderer whether or not
// @termuijs/engine is installed. Compare renderers with `bun run bench:engine`.
process.env['TERMUI_NATIVE'] = '0';
delete process.env['CI'];
delete process.env['NO_COLOR'];

// ── helpers ──
const sleep = (ms: number) => new Promise<void>((r) => g.setTimeout(r, ms));
/** Resolves when the next frame is flushed, or after timeout (no frame = no change). */
const nextFrame = (timeoutMs = 250) =>
    new Promise<boolean>((resolve) => {
        const t = setTimeout(() => { frameWaiter = null; resolve(false); }, timeoutMs);
        frameWaiter = () => { clearTimeout(t); resolve(true); };
    });
const pct = (a: number[], p: number) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : 0;
};
const mem = () => {
    (globalThis as any).Bun?.gc?.(true);
    const m = process.memoryUsage();
    return { rssMB: +(m.rss / 1048576).toFixed(1), heapUsedMB: +(m.heapUsed / 1048576).toFixed(1) };
};
const cpuMs = (c: NodeJS.CpuUsage) => (c.user + c.system) / 1000;
const done = (o: unknown) => { writeSync(1, 'RESULT:' + JSON.stringify(o) + '\n'); process.exit(0); };

/** Run fn(i) `n` times, awaiting a frame after each; record ms and bytes per step. */
async function steps(n: number, fn: (i: number) => void) {
    const ms: number[] = [], by: number[] = [];
    let noFrame = 0;
    const cpu0 = process.cpuUsage();
    for (let i = 0; i < n; i++) {
        const b0 = bytes, t0 = performance.now();
        const f = nextFrame();
        fn(i);
        if (!(await f)) noFrame++;
        ms.push(performance.now() - t0);
        by.push(bytes - b0);
    }
    const r = (x: number) => +x.toFixed(2);
    return {
        steps: n, noFrameSteps: noFrame,
        msP50: r(pct(ms, 0.5)), msP95: r(pct(ms, 0.95)),
        bytesPerStepP50: pct(by, 0.5), bytesPerStepP95: pct(by, 0.95),
        bytesPerStepMean: Math.round(by.reduce((a, b) => a + b, 0) / n),
        cpuMs: r(cpuMs(process.cpuUsage(cpu0))),
    };
}

// ── apps ──
async function mountCoreStatic() {
    const { App } = await pkg('core');
    const { Box, Text } = await pkg('widgets');
    const root = new Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
    root.addChild(new Text('TermUI idle benchmark'));
    root.addChild(new Text('Nothing changes here.'));
    const app = new App(root, { skipFallback: true } as any);
    void app.mount();
    return app;
}

async function mountJsxCounter(withField: boolean) {
    const jsx = await pkg('jsx');
    const { createElement: h, useState, render } = jsx;
    const setters: { set: (fn: (n: number) => any) => void } = { set: () => {} };
    const filler = Array.from({ length: 18 }, (_, i) => h('Text', null, `static row ${i} ${'.'.repeat(40)}`));
    function Counter() {
        const [n, setN] = useState(0);
        setters.set = setN as any;
        return h('Box', { flexDirection: 'column' },
            h('Text', null, withField ? `> ${'x'.repeat(n % 60)}_` : `Count: ${n}`),
            ...filler);
    }
    void render(h(Counter, null));
    return (n: number) => setters.set(() => n);
}

// ── scenarios ──
const scenarios: Record<string, () => Promise<unknown>> = {
    async idle() {
        const app = await mountCoreStatic();
        await nextFrame(2000);
        await sleep(500);
        const w0 = { ...wake }, b0 = bytes, wr0 = writes, f0 = frames, c0 = process.cpuUsage(), t0 = performance.now();
        await sleep(5000);
        const sec = (performance.now() - t0) / 1000;
        const cpu = cpuMs(process.cpuUsage(c0));
        const dw = (k: keyof typeof wake) => +((wake[k] - w0[k]) / sec).toFixed(1);
        const res = {
            windowSec: +sec.toFixed(2),
            intervalWakeupsPerSec: dw('interval'), timeoutWakeupsPerSec: dw('timeout'), immediateWakeupsPerSec: dw('immediate'),
            totalWakeupsPerSec: +(dw('interval') + dw('timeout') + dw('immediate')).toFixed(1),
            bytesWritten: bytes - b0, writes: writes - wr0, framesFlushed: frames - f0,
            cpuMs: +cpu.toFixed(1), cpuPct: +((cpu / 1000 / sec) * 100).toFixed(2), ...mem(),
        };
        app.exit();
        return res;
    },
    async 'jsx-typing'() {
        const set = await mountJsxCounter(true);
        await nextFrame(2000);
        const r = await steps(200, (i) => set(i + 1));
        return { ...r, ...mem() };
    },
    async 'counter-tick'() {
        const set = await mountJsxCounter(false);
        await nextFrame(2000);
        const r = await steps(60, (i) => set(i + 1));
        return { ...r, ...mem() };
    },
    async 'big-list'() {
        const { App } = await pkg('core');
        const { Box, VirtualList } = await pkg('widgets');
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const list = new VirtualList({ totalItems: 10_000, renderItem: (i) => `Item #${i} ${'lorem ipsum '.repeat(3)}`, springScroll: false, style: { flexGrow: 1 } });
        root.addChild(list);
        const app = new App(root, { skipFallback: true } as any);
        void app.mount();
        await nextFrame(2000);
        const r = await steps(500, () => list.selectNext());
        const res = { ...r, finalSelected: list.selectedIndex, ...mem() };
        app.exit();
        return res;
    },
    // ~180 widgets on screen, one small Text changes per step: CPU should track the change, not the tree.
    async 'big-tree'() {
        const { App } = await pkg('core');
        const { Box, Text } = await pkg('widgets');
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
        const cells: any[] = [];
        for (let r = 0; r < 22; r++) {
            const row = new Box({ flexDirection: 'row', height: 1 });
            for (let c = 0; c < 6; c++) {
                const t = new Text(`r${r}c${c} 0000`, { width: 13 });
                row.addChild(t);
                cells.push(t);
            }
            root.addChild(row);
        }
        const app = new App(root, { skipFallback: true } as any);
        void app.mount();
        await nextFrame(2000);
        const r = await steps(300, (i) => cells[(i * 37) % cells.length].setContent(`upd ${String(i).padStart(4, '0')}`));
        const res = { ...r, ...mem() };
        app.exit();
        return res;
    },
    // Same shape in JSX: each row is a component; one row's state changes per step.
    async 'jsx-big-tree'() {
        const jsx = await pkg('jsx');
        const { createElement: h, useState, render } = jsx;
        const setters: Array<(n: number) => void> = [];
        function Row({ r }: { r: number }) {
            const [n, setN] = useState(0);
            setters[r] = setN as any;
            return h('Box', { flexDirection: 'row', height: 1 },
                ...Array.from({ length: 6 }, (_, c) => h('Text', { width: 13 }, `r${r}c${c} ${String(c === 0 ? n : 0).padStart(4, '0')}`)));
        }
        void render(h('Box', { flexDirection: 'column', border: 'single' }, ...Array.from({ length: 22 }, (_, r) => h(Row, { r }))));
        await nextFrame(2000);
        const r = await steps(300, (i) => setters[(i * 7) % 22]!(i + 1));
        return { ...r, ...mem() };
    },
    async startup() {
        const t0 = performance.now();
        const app = await mountCoreStatic();
        if (firstFrameMs < 0) await nextFrame(3000);
        const res = { processStartToFirstFrameMs: +firstFrameMs.toFixed(1), importAndMountMs: +(performance.now() - t0).toFixed(1), ...mem() };
        app.exit();
        return res;
    },
    async soak() {
        const set = await mountJsxCounter(false);
        await nextFrame(2000);
        const every = Math.min(5, Math.max(1, SOAK_SEC / 12)) * 1000;
        const samples: Array<{ tSec: number; rssMB: number; heapUsedMB: number }> = [];
        const t0 = performance.now();
        let n = 0;
        const tick = g.setInterval(() => set(++n), 100); // 10 updates/s
        while (performance.now() - t0 < SOAK_SEC * 1000) {
            await sleep(every);
            samples.push({ tSec: +((performance.now() - t0) / 1000).toFixed(1), ...mem() });
        }
        clearInterval(tick);
        // least-squares slope over samples after the first (warm-up), MB/min
        const pts = samples.slice(1);
        const mx = pts.reduce((a, p) => a + p.tSec, 0) / pts.length, my = pts.reduce((a, p) => a + p.rssMB, 0) / pts.length;
        const slope = pts.reduce((a, p) => a + (p.tSec - mx) * (p.rssMB - my), 0) / (pts.reduce((a, p) => a + (p.tSec - mx) ** 2, 0) || 1);
        return { durationSec: SOAK_SEC, updates: n, rssSlopeMBPerMin: +(slope * 60).toFixed(3), samples };
    },
};

for (const lib of ['core', 'widgets', 'ui', 'jsx']) {
    scenarios[`import-${lib}`] = async () => {
        const t0 = performance.now();
        await pkg(lib);
        return { importMs: +(performance.now() - t0).toFixed(1), ...mem() };
    };
}

const fn = scenarios[scenario];
if (!fn) { writeSync(2, `unknown scenario: ${scenario}\n`); process.exit(2); }
fn().then(done, (e) => { writeSync(2, String(e?.stack ?? e) + '\n'); process.exit(1); });
