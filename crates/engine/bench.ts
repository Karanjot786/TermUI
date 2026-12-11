// Head-to-head: current TypeScript Screen+Renderer vs the Rust prototype engine.
// Same frames, same cells; measures CPU time per frame (fill + diff/encode) and bytes out.
// Usage: cargo build --release (in this dir), then: bun crates/engine/bench.ts
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Screen, Renderer } from '../../packages/core/dist/index.js';

const here = new URL('.', import.meta.url).pathname;
copyFileSync(`${here}target/release/libtermui_engine.dylib`, `${here}target/release/termui_engine.node`);
const native = createRequire(import.meta.url)(`${here}target/release/termui_engine.node`) as {
    diffEncode(front: Uint32Array, back: Uint32Array, cols: number, rows: number): Buffer;
};

const COLS = 200, ROWS = 50, FRAMES = 300;
const PALETTE = [1, 2, 3, 4, 5, 6, 7, 196, 46, 21];
const text = 'lorem ipsum dolor sit amet consectetur adipiscing elit ';

type Frame = (f: number, set: (x: number, y: number, ch: string, fg: number) => void) => void;
const scenarios: Record<string, Frame> = {
    // one row changes (a text field being typed into)
    typing: (f, set) => {
        for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) set(x, y, text[(x + y) % text.length], 7);
        const s = `> ${'x'.repeat(f % 80)}_`;
        for (let x = 0; x < s.length; x++) set(x, 2, s[x], 2);
    },
    // every row shifts by one (a scrolling log)
    scroll: (f, set) => {
        for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) set(x, y, text[(x + y + f) % text.length], PALETTE[(y + f) % PALETTE.length]);
    },
    // long runs of one glyph (rules, progress bars, padding) that flip every frame
    runs: (f, set) => {
        for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) set(x, y, (x < 120) === (f % 2 === 0) ? '=' : ' ', 7);
    },
    // everything changes, many colors (worst case)
    repaint: (f, set) => {
        for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) set(x, y, String.fromCharCode(33 + ((x * 7 + y * 13 + f) % 90)), PALETTE[(x + y + f) % PALETTE.length]);
    },
};

function runTs(frame: Frame, engine: unknown = null) {
    const screen = new Screen(COLS, ROWS);
    let bytes = 0;
    const terminal: any = { colorDepth: 8 /* ColorDepth.Ansi256 */, writeSync: (s: string) => { bytes += Buffer.byteLength(s); } };
    const renderer = new Renderer(terminal, screen, 60, true);
    if (engine) renderer.setNativeEngine(engine as never);
    const set = (x: number, y: number, ch: string, fg: number) => screen.setCell(x, y, { char: ch, fg: { type: 'ansi256', code: fg } });
    frame(0, set); renderer.renderNow(); bytes = 0;
    const t = performance.now();
    for (let f = 1; f <= FRAMES; f++) { screen.clear(); frame(f, set); renderer.renderNow(); }
    return { ms: (performance.now() - t) / FRAMES, bytes: bytes / FRAMES };
}

function runRust(frame: Frame) {
    const n = COLS * ROWS * 4;
    const front = new Uint32Array(n), back = new Uint32Array(n);
    const blank = () => { for (let i = 0; i < n; i += 4) { back[i] = 32; back[i + 1] = 0; back[i + 2] = 0; back[i + 3] = 1 << 8; } };
    const set = (x: number, y: number, ch: string, fg: number) => {
        const o = (y * COLS + x) * 4;
        back[o] = ch.codePointAt(0)!; back[o + 1] = (1 << 24) | fg; back[o + 2] = 0; back[o + 3] = 1 << 8;
    };
    blank(); frame(0, set); native.diffEncode(front, back, COLS, ROWS);
    let bytes = 0;
    const t = performance.now();
    for (let f = 1; f <= FRAMES; f++) { blank(); frame(f, set); bytes += native.diffEncode(front, back, COLS, ROWS).length; }
    return { ms: (performance.now() - t) / FRAMES, bytes: bytes / FRAMES };
}

console.log(`${COLS}x${ROWS}, ${FRAMES} frames each (ms = fill + diff + encode per frame)`);
console.log('scenario   TS ms/frame  TS+engine ms  Rust ms/frame  speedup   TS bytes/frame  Rust bytes/frame');
for (const [name, frame] of Object.entries(scenarios)) {
    runTs(frame); runTs(frame, native); runRust(frame); // warm up
    const ts = runTs(frame), te = runTs(frame, native), rs = runRust(frame);
    console.log(`${name.padEnd(10)} ${ts.ms.toFixed(3).padStart(10)} ${te.ms.toFixed(3).padStart(13)} ${rs.ms.toFixed(3).padStart(13)} ${(ts.ms / rs.ms).toFixed(1).padStart(8)}x ${Math.round(ts.bytes).toString().padStart(15)} ${Math.round(rs.bytes).toString().padStart(17)}`);
}
