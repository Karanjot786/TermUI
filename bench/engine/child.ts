// Runs ONE engine-benchmark scenario in this (fresh) process, on the TS or the
// native renderer, and prints `RESULT:<json>` to fd 1.
// Usage: bun child.ts <scenario> <ts|native> [--cols=120] [--rows=40]
// Real App + Renderer + widgets; stdout is a counting sink posing as a TTY.
import { writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pkg = (n: string): Promise<any> =>
    import(pathToFileURL(fileURLToPath(new URL(`../../packages/${n}/dist/index.js`, import.meta.url))).href);

const scenario = process.argv[2] ?? '';
const mode = process.argv[3] === 'native' ? 'native' : 'ts';
const num = (k: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
let COLS = num('cols', 120), ROWS = num('rows', 40);

// TS runs must not pick the engine up on their own (it may be on by default).
if (mode === 'ts') process.env['TERMUI_NATIVE'] = '0';
else delete process.env['TERMUI_NATIVE'];

// ── shim: counting stdout sink + fake TTY ──
const SYNC_END = '\x1b[?2026l';
let bytes = 0, frames = 0, firstFrameMs = -1;
let frameWaiter: (() => void) | null = null;
const out = process.stdout as any;
out.isTTY = true;
Object.defineProperty(out, 'columns', { get: () => COLS, configurable: true });
Object.defineProperty(out, 'rows', { get: () => ROWS, configurable: true });
out.write = (chunk: any, enc?: any, cb?: any) => {
    const s = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    bytes += Buffer.byteLength(s);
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
inp.resume = () => inp;
inp.pause = () => inp;
process.env['TERM'] = 'xterm-256color';
process.env['COLORTERM'] = 'truecolor';
delete process.env['CI'];
delete process.env['NO_COLOR'];

// ── helpers ──
const nextFrame = (timeoutMs = 500) =>
    new Promise<boolean>((resolve) => {
        const t = setTimeout(() => { frameWaiter = null; resolve(false); }, timeoutMs);
        frameWaiter = () => { clearTimeout(t); resolve(true); };
    });
const pct = (a: number[], p: number) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : 0;
};
const r3 = (x: number) => +x.toFixed(3);
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const done = (o: unknown) => { writeSync(1, 'RESULT:' + JSON.stringify(o) + '\n'); process.exit(0); };

/** App constructor time: includes the engine lookup + dlopen when it auto-loads. */
let appCtorMs = 0;
/** Whether App picked the engine up by itself (the default) or the harness had to wire it. */
let autoLoaded = false;

/** Per-frame timings: flush = Renderer diff+encode+write; paint = Screen.clear + widget render (packing included). */
const T = { flush: [] as number[], paint: [] as number[] };

/** Mount `root` in a real App; ensure the engine (native mode) and time every paint and flush. */
async function mount(root: any, extra: Record<string, unknown> = {}) {
    const { App } = await pkg('core');
    const t0 = performance.now();
    const app = new App(root, { skipFallback: true, fps: 1000, resizeDebounceMs: 0, ...extra } as any);
    appCtorMs = performance.now() - t0;
    const r = app.renderer as any;
    autoLoaded = r._native != null;
    if (mode === 'native' && !autoLoaded) {
        // Older core without default loading: wire it by hand.
        const engine = createRequire(import.meta.url)('../../packages/engine/index.js').loadEngine();
        if (!engine) throw new Error('native engine not available (build it: cd packages/engine && bun run build:native)');
        r.setNativeEngine(engine);
    }
    if (mode === 'ts' && autoLoaded) throw new Error('TS run picked up the native engine');
    const flush = r._flush.bind(r);
    r._flush = () => { const t = performance.now(); flush(); T.flush.push(performance.now() - t); };
    const s = app.screen as any, clear = s.clear.bind(s), request = r.requestFrame.bind(r);
    let paintStart = -1;
    s.clear = () => { paintStart = performance.now(); clear(); };
    r.requestFrame = () => { if (paintStart >= 0) T.paint.push(performance.now() - paintStart); paintStart = -1; request(); };
    void app.mount();
    await nextFrame(3000);
    return { app };
}

/** Run fn(i) n times, awaiting one frame per step. Per-frame flush time, total CPU, bytes. */
async function steps(n: number, fn: (i: number) => void, warmup = 20) {
    for (let i = 0; i < warmup; i++) { const f = nextFrame(); fn(i); await f; }
    (globalThis as any).Bun?.gc?.(true);
    T.flush.length = T.paint.length = 0;
    const by: number[] = [];
    let noFrame = 0;
    const b0 = bytes;
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    for (let i = warmup; i < warmup + n; i++) {
        const bs = bytes;
        const f = nextFrame();
        fn(i);
        if (!(await f)) noFrame++;
        by.push(bytes - bs);
    }
    const wall = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const m = process.memoryUsage();
    return {
        steps: n, noFrameSteps: noFrame,
        flushMsMean: r3(mean(T.flush)), flushMsP50: r3(pct(T.flush, 0.5)), flushMsP95: r3(pct(T.flush, 0.95)),
        paintMsMean: r3(mean(T.paint)), paintMsP50: r3(pct(T.paint, 0.5)),
        frameMsP50: r3(pct(T.paint, 0.5) + pct(T.flush, 0.5)),
        cpuMsPerFrame: r3((cpu.user + cpu.system) / 1000 / n),
        wallMsPerFrame: r3(wall / n),
        bytesPerFrame: Math.round((bytes - b0) / n), bytesP50: pct(by, 0.5),
        rssMB: +(m.rss / 1048576).toFixed(1),
    };
}

// deterministic PRNG
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 0x100000000);

async function dashboardRoot() {
    const W = await pkg('widgets');
    const color = (name: string) => ({ type: 'named', name });
    const root = new W.Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'rounded' });
    const header = new W.Text('TermUI Dashboard  (bench)', { bold: true, fg: color('cyan'), height: 1 });
    root.addChild(header);
    const top = new W.Box({ flexDirection: 'row', height: 8 });
    const gauges = ['CPU', 'MEM', 'DISK', 'NET'].map((l, i) =>
        new W.Gauge(l, { flexGrow: 1, height: 1 }, { color: color(['green', 'yellow', 'magenta', 'blue'][i]!) }));
    const gbox = new W.Box({ flexDirection: 'column', flexGrow: 1, border: 'single' });
    for (const g of gauges) gbox.addChild(g);
    const sparks = ['load', 'rx', 'tx'].map((l) => new W.Sparkline(l, { flexGrow: 1, height: 2 }));
    const sbox = new W.Box({ flexDirection: 'column', flexGrow: 1, border: 'single' });
    for (const s of sparks) sbox.addChild(s);
    top.addChild(gbox);
    top.addChild(sbox);
    root.addChild(top);
    const bars = [0, 1, 2].map(() => new W.ProgressBar({ height: 1 }, {}));
    for (const b of bars) root.addChild(b);
    const cols = [
        { key: 'pid', header: 'PID', width: 8 }, { key: 'name', header: 'Name', width: 24 },
        { key: 'cpu', header: 'CPU%', width: 8 }, { key: 'mem', header: 'MEM%', width: 8 },
        { key: 'state', header: 'State', width: 10 },
    ];
    const mkRows = () => Array.from({ length: 30 }, (_, i) => ({
        pid: String(1000 + i), name: `process-${i}`, cpu: (rand() * 100).toFixed(1),
        mem: (rand() * 50).toFixed(1), state: rand() > 0.8 ? 'sleeping' : 'running',
    }));
    const table = new W.Table(cols, mkRows(), { flexGrow: 1 });
    root.addChild(table);
    const status = new W.Text('', { height: 1, fg: color('brightBlack') });
    root.addChild(status);
    const update = (i: number) => {
        for (const g of gauges) g.setValue(Math.round(rand() * 100));
        for (const s of sparks) s.pushValue(rand() * 100);
        for (const b of bars) b.setValue(Math.round(rand() * 100));
        table.setRows(mkRows());
        status.setContent(`tick ${i}  uptime ${(i / 10).toFixed(1)}s`);
    };
    return { root, update };
}

const scenarios: Record<string, () => Promise<unknown>> = {
    /** VirtualList cursor moving down 10k items (scrolls one row per step once past the viewport). */
    async 'list-scroll'() {
        const W = await pkg('widgets');
        const root = new W.Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const list = new W.VirtualList({ totalItems: 10_000, renderItem: (i: number) => `Item #${i} ${'lorem ipsum '.repeat(4)}`, springScroll: false, style: { flexGrow: 1 } });
        root.addChild(list);
        const { app } = await mount(root);
        const res = await steps(400, () => list.selectNext());
        app.exit();
        return res;
    },
    /** Log viewer: colored log lines, viewport scrolls by one line every step (all rows shift). */
    async 'log-scroll'() {
        const W = await pkg('widgets');
        const root = new W.Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
        const lv = new W.LogView({ flexGrow: 1 }, { autoScroll: true });
        const lvls = ['INFO', 'WARN', 'ERROR', 'DEBUG'];
        lv.setLines(Array.from({ length: 50 }, (_, i) => `2026-12-11T10:00:${String(i % 60).padStart(2, '0')} ${lvls[i % 4]} request ${i} handled in ${(i * 7) % 300}ms`));
        root.addChild(lv);
        const { app } = await mount(root);
        const res = await steps(400, (i) => lv.appendLine(`2026-12-11T10:01:${String(i % 60).padStart(2, '0')} ${lvls[i % 4]} request ${i + 50} handled in ${(i * 13) % 300}ms`));
        app.exit();
        return res;
    },
    /** Dashboard: gauges, sparklines, progress bars, a 30-row table, status line, all updating each frame. */
    async dashboard() {
        const { root, update } = await dashboardRoot();
        const { app } = await mount(root);
        const res = await steps(300, update);
        app.exit();
        return res;
    },
    /** Typing into a focused TextInput through stdin -> InputParser -> key bubble. */
    async typing() {
        const W = await pkg('widgets');
        const root = new W.Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
        for (let i = 0; i < 20; i++) root.addChild(new W.Text(`static row ${i} ${'.'.repeat(60)}`, { height: 1 }));
        const input = new W.TextInput({ width: 80 }, { placeholder: 'type here' });
        root.addChild(input);
        const { app } = await mount(root);
        app.focus.register(input);
        app.focus.focusWidget(input.id);
        // No spaces: the 'space' key does not reach TextInput.insertChar (separate bug).
        const text = 'the-quick-brown-fox-jumps-over-the-lazy-dog-';
        const res = await steps(400, (i) => {
            // a backspace every 10 keys, like real typing
            process.stdin.emit('data', Buffer.from(i % 10 === 9 ? '\x7f' : text[i % text.length]!));
        });
        if (input.value.length < 10) throw new Error(`typing did not reach the input: ${JSON.stringify(input.value)}`);
        app.exit();
        return res;
    },
    /** Full resize: alternate between two sizes; every frame is a full repaint of the dashboard. */
    async resize() {
        const { root, update } = await dashboardRoot();
        const { app } = await mount(root);
        const sizes = [[COLS, ROWS], [COLS - 20, ROWS - 10]] as const;
        const res = await steps(100, (i) => {
            [COLS, ROWS] = sizes[i % 2]!;
            update(i);
            process.stdout.emit('resize');
        }, 6);
        app.exit();
        return res;
    },
    /** Process start -> first frame, and the engine load cost (require + dlopen). */
    async startup() {
        const W = await pkg('widgets');
        const root = new W.Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
        root.addChild(new W.Text('startup'));
        const { app } = await mount(root);
        const m = process.memoryUsage();
        const res = { firstFrameMs: +firstFrameMs.toFixed(1), appCtorMs: r3(appCtorMs), rssMB: +(m.rss / 1048576).toFixed(1) };
        app.exit();
        return res;
    },
};

const fn = scenarios[scenario];
if (!fn) { writeSync(2, `unknown scenario: ${scenario}\n`); process.exit(2); }
fn().then((r) => done({ scenario, mode, autoLoaded, cols: COLS, rows: ROWS, frames, ...(r as object) }),
    (e) => { writeSync(2, String(e?.stack ?? e) + '\n'); process.exit(1); });
