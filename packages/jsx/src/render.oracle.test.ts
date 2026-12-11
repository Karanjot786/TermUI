/**
 * Terminal oracle: replays the renderer's real output bytes through a minimal
 * terminal emulator and checks the emulated screen matches what the renderer
 * believes is on screen (its front buffer). A mismatch means the diff renderer
 * left stale cells behind — the bug that `screen.invalidate()` in render.ts papers over.
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { App, Screen, Pos, stringWidth, type NativeRenderEngine } from '@termuijs/core';
import { Box, Text } from '@termuijs/widgets';
import { createElement } from './createElement.js';
import { reconcile } from './reconciler.js';

const COLS = 30;
const ROWS = 6;

/** Minimal VT emulator: cursor moves, text, erase; ignores styles and modes. */
class VirtualTerminal {
    grid: string[][] = Array.from({ length: ROWS }, () => Array(COLS).fill(' '));
    row = 0;
    col = 0;
    top = 0;
    bottom = ROWS - 1;
    last = '';

    feed(data: string): void {
        const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        let i = 0;
        while (i < data.length) {
            const ch = data[i];
            if (ch === '\x1b') {
                i = this._escape(data, i);
                continue;
            }
            if (ch === '\r') { this.col = 0; i++; continue; }
            if (ch === '\n') { this.row = Math.min(ROWS - 1, this.row + 1); i++; continue; }
            // take one grapheme
            const g = seg.segment(data.slice(i, i + 16))[Symbol.iterator]().next().value!.segment;
            this._put(g);
            i += g.length;
        }
    }

    private _put(g: string): void {
        const w = stringWidth(g);
        if (this.row < ROWS && this.col < COLS) {
            this.grid[this.row][this.col] = g;
            if (w === 2 && this.col + 1 < COLS) this.grid[this.row][this.col + 1] = '';
        }
        this.col += Math.max(1, w);
        this.last = g;
    }

    private _escape(s: string, i: number): number {
        const next = s[i + 1];
        if (next === '[') {
            let j = i + 2;
            while (j < s.length && /[0-9;?<=>]/.test(s[j])) j++;
            const params = s.slice(i + 2, j);
            const final = s[j];
            const nums = params.replace(/^\?/, '').split(';').map((n) => parseInt(n, 10));
            if (final === 'H' || final === 'f') {
                this.row = (nums[0] || 1) - 1;
                this.col = (nums[1] || 1) - 1;
            } else if (final === 'J' && nums[0] === 2) {
                for (const r of this.grid) r.fill(' ');
            } else if (final === 'K') {
                for (let c = this.col; c < COLS; c++) this.grid[this.row][c] = ' ';
            } else if (final === 'C') this.col += nums[0] || 1;
            else if (final === 'D') this.col = Math.max(0, this.col - (nums[0] || 1));
            else if (final === 'A') this.row = Math.max(0, this.row - (nums[0] || 1));
            else if (final === 'B') this.row = Math.min(ROWS - 1, this.row + (nums[0] || 1));
            else if (final === 'G') this.col = (nums[0] || 1) - 1;
            else if (final === 'r') {
                // DECSTBM: set scroll region (no params = full screen), cursor home
                this.top = params ? (nums[0] || 1) - 1 : 0;
                this.bottom = params ? (nums[1] || ROWS) - 1 : ROWS - 1;
                this.row = 0; this.col = 0;
            } else if (final === 'S') {
                // SU: scroll the region up n lines, blank lines enter at the bottom
                const n = nums[0] || 1;
                for (let k = 0; k < n; k++) {
                    this.grid.splice(this.top, 1);
                    this.grid.splice(this.bottom, 0, Array(COLS).fill(' '));
                }
            } else if (final === 'b') {
                // REP: repeat the last printed character n times
                for (let k = 0; k < (nums[0] || 1); k++) if (this.last) this._put(this.last);
            } else if (final === 'X') {
                // ECH: erase n characters from the cursor, cursor does not move
                const n = nums[0] || 1;
                for (let c = this.col; c < Math.min(COLS, this.col + n); c++) this.grid[this.row][c] = ' ';
            } else if (final === 'T') {
                // SD: scroll the region down n lines, blank lines enter at the top
                const n = nums[0] || 1;
                for (let k = 0; k < n; k++) {
                    this.grid.splice(this.bottom, 1);
                    this.grid.splice(this.top, 0, Array(COLS).fill(' '));
                }
            }
            return j + 1;
        }
        if (next === ']') {
            let j = i + 2;
            while (j < s.length && s[j] !== '\x07' && !(s[j] === '\x1b' && s[j + 1] === '\\')) j++;
            return s[j] === '\x07' ? j + 1 : j + 2;
        }
        return i + 2;
    }

    text(): string[] {
        return this.grid.map((r) => r.join('').replace(/\s+$/, ''));
    }
}

function frontText(app: App): string[] {
    const front = (app.screen as any).front as { char: string; width?: number }[][];
    return front.map((row) => row.map((c) => (c.width === 0 ? '' : c.char || ' ')).join('').replace(/\s+$/, ''));
}

async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 60));
}

// The Rust engine prototype, when built locally (cargo build --release in crates/engine
// and run its bench once, which creates the .node file). Skipped otherwise (e.g. CI).
const enginePath = new URL('../../../crates/engine/target/release/termui_engine.node', import.meta.url).pathname;
const loaded: NativeRenderEngine | null = existsSync(enginePath) ? createRequire(import.meta.url)(enginePath) : null;
let nativeFrames = 0;
let internCalls = 0;
const native: NativeRenderEngine | null = loaded && {
    diffEncode: (front, back, cols, rows) => { nativeFrames++; return loaded.diffEncode(front, back, cols, rows); },
    internGrapheme: (g) => { internCalls++; return loaded.internGrapheme!(g); },
};

function mountApp(engine: NativeRenderEngine | null, rootBox: Box) {
    const vt = new VirtualTerminal();
    const stdin: any = Object.assign(new EventEmitter(), {
        isTTY: true, isRaw: false, setRawMode() {}, resume() {}, pause() {},
    });
    const stdout: any = Object.assign(new EventEmitter(), {
        columns: COLS, rows: ROWS, isTTY: true,
        write: (d: string | Uint8Array) => { vt.feed(typeof d === 'string' ? d : Buffer.from(d).toString('utf8')); return true; },
    });
    const app = new App(rootBox, { screenMode: 'alternate', skipFallback: true, forceFallback: false, stdout, stdin } as any);
    app.renderer.setNativeEngine(engine); // null pins the TS renderer even if a native engine was auto-loaded
    // Terminal.writeSync goes through stdout.write in this harness
    (app.terminal as any).writeSync = (d: string) => stdout.write(d);
    const mounted = app.mount();
    return { app, vt, stdout, mounted };
}

async function run(engine: NativeRenderEngine | null, frames: ReturnType<typeof createElement>[]): Promise<{ vt: string[]; front: string[] }[]> {
    const rootBox = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
    rootBox.addChild(reconcile(frames[0]));
    const { app, vt, mounted } = mountApp(engine, rootBox);
    await settle();

    const results = [{ vt: vt.text(), front: frontText(app) }];
    for (const el of frames.slice(1)) {
        // Mirror render.ts: replace the root's child and request a frame — but NO screen.invalidate().
        rootBox.clearChildren();
        rootBox.addChild(reconcile(el));
        rootBox.markDirty();
        app.requestRender();
        await settle();
        results.push({ vt: vt.text(), front: frontText(app) });
    }
    app.exit(0);
    await mounted.catch(() => {});
    return results;
}

const text = (s: string) => createElement('text', null, s);
const box = (props: Record<string, unknown>, ...children: any[]) =>
    createElement('box', { flexGrow: 1, flexDirection: 'column', ...props }, ...children);

for (const [label, engine] of [['typescript', null], ['rust', native]] as const) {
describe.skipIf(label === 'rust' && !engine)(`terminal oracle (${label}): diff renderer leaves no stale cells`, () => {
    it('long text replaced by short text', async () => {
        const frames = await run(engine, [
            box({ flexDirection: 'column' }, text('AAAAAAAAAAAAAAAAAAAA'), text('BBBBBBBBBBBBBBB')),
            box({ flexDirection: 'column' }, text('x')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[1].vt[0]).toBe('x');
        expect(frames[1].vt[1]).toBe('');
    });

    it('auto-height (non-growing) box shows its content', async () => {
        // Regression: a Box with no height and flexGrow 0 used to lay out at height 0
        // under the root, so the screen stayed blank.
        const frames = await run(engine, [
            createElement('box', { flexDirection: 'column' }, text('hello'), text('world')),
            createElement('box', { flexDirection: 'column' }, text('bye')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[0].vt.slice(0, 2)).toEqual(['hello', 'world']);
        expect(frames[1].vt.slice(0, 2)).toEqual(['bye', '']);
    });

    it('wide characters replaced by ASCII', async () => {
        const frames = await run(engine, [
            box({}, text('日本語テキスト')),
            box({}, text('ab')),
            box({}, text('漢字')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[1].vt[0]).toBe('ab');
    });

    it('switching tabs back and forth leaves no stale content', async () => {
        const tab = (active: string, body: any) => box({},
            box({ flexDirection: 'row', height: 1, flexGrow: 0 }, text(active === 'a' ? '[A] B  C' : active === 'b' ? ' A [B] C' : ' A  B [C]')),
            body,
        );
        const frames = await run(engine, [
            tab('a', box({ border: 'single', padding: 1 }, text('Alpha content line'), text('second'))),
            tab('b', box({}, text('日本語 beta'))),
            tab('c', box({ border: 'double', width: 12 }, text('c'))),
            tab('a', box({ border: 'single', padding: 1 }, text('Alpha content line'), text('second'))),
            tab('b', box({}, text('short'))),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[4].vt[1]).toBe('short');
        expect(frames[4].vt.slice(2).every((r) => r === '')).toBe(true);
    });

    it('multi-codepoint emoji render and clear cleanly', async () => {
        const frames = await run(engine, [
            box({}, text('hi 👋🏽 🇮🇳 👨‍👩‍👧 ok')),
            box({}, text('plain')),
            box({}, text('👋🏽👋🏽')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[1].vt[0]).toBe('plain');
    });

    it('a scrolling list matches line for line', async () => {
        const lines = (from: number) => box({}, ...Array.from({ length: ROWS }, (_, i) => text(`log line ${from + i}`)));
        const frames = await run(engine, [lines(0), lines(1), lines(2), lines(5)]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[3].vt[0]).toBe('log line 5');
    });

    it('scrolling back up through a list matches line for line', async () => {
        const lines = (from: number) => box({}, ...Array.from({ length: ROWS }, (_, i) => text(`log line ${from + i}`)));
        const frames = await run(engine, [lines(10), lines(9), lines(8), lines(5), lines(0)]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[4].vt[0]).toBe('log line 0');
    });

    it('long runs of one character (REP) and blanks (ECH) render exactly', async () => {
        const frames = await run(engine, [
            box({}, text('=============================='), text('ab' + ' '.repeat(20) + 'cd'), text('---------- ok ----------')),
            box({}, text('xxxxxxxxxxxxxxxxxxxx   yyyyyyyyyyyy'), text('        z'), text('zzzzzzzzzz')),
            box({}, text('=====           ======'), text('q')),
            box({}, text('日日日日日日日日日日日日'), text('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')),
            box({}, text('a')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[0].vt[0]).toBe('='.repeat(30));
        expect(frames[4].vt.slice(1).every((r) => r === '')).toBe(true);
    });

    it('cursor moves backward on a row and down by small steps stay exact', async () => {
        const frames = await run(engine, [
            box({}, text('a.b.c.d.e.f.g.h'), text('1.2.3.4.5.6.7.8'), text('x.y.z'), text('')),
            box({}, text('A.b.C.d.E.f.G.h'), text('1.2.3.4.5.6.7.8'), text('x.Y.z'), text('tail')),
            box({}, text('A.b.C.d.E.f.G.H'), text(''), text('X.Y.Z'), text('tail2')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
    });

    it('bordered box swapped for plain text', async () => {
        const frames = await run(engine, [
            box({ border: 'single', width: 20, height: 4 }, text('inside')),
            box({}, text('plain')),
        ]);
        for (const f of frames) expect(f.vt).toEqual(f.front);
        expect(frames[1].vt.slice(1).every((r) => r === '')).toBe(true);
    });
});
}

/** What a forced full repaint of the current tree draws, as text rows. */
function fullRepaintText(app: App, root: Box): string[] {
    const s = new Screen(app.screen.cols, app.screen.rows);
    root.render(s);
    app.layers.composite(s);
    return s.peekBack().map((row) => row.map((c) => (c.width === 0 ? '' : c.char || ' ')).join('').replace(/\s+$/, ''));
}

/**
 * Mount `root`, then apply each step (a widget mutation; markDirty schedules the
 * frame) and check after every frame: the terminal shows the front buffer, and
 * the front buffer equals a full repaint. Returns how many frames were partial.
 */
async function runSteps(engine: NativeRenderEngine | null, root: Box, steps: Array<(ctx: { app: App; stdout: EventEmitter & { columns: number; rows: number } }) => void>): Promise<{ partial: number; screens: string[][] }> {
    const { app, vt, stdout, mounted } = mountApp(engine, root);
    let partial = 0;
    const renderDirty = root.renderDirty.bind(root);
    root.renderDirty = (screen) => { const ok = renderDirty(screen); if (ok) partial++; return ok; };
    await settle();
    const screens: string[][] = [];
    const check = () => {
        const { cols, rows } = app.screen;
        const front = frontText(app);
        const seen = vt.text().slice(0, rows).map((r) => [...new Intl.Segmenter().segment(r)].map((g) => g.segment).join('').slice(0, cols).replace(/\s+$/, ''));
        expect(seen).toEqual(front);
        expect(front).toEqual(fullRepaintText(app, root));
        screens.push(front);
    };
    check();
    for (const step of steps) {
        step({ app, stdout });
        await settle();
        check();
    }
    app.exit(0);
    await mounted.catch(() => {});
    return { partial, screens };
}

for (const [label, engine] of [['typescript', null], ['rust', native]] as const) {
describe.skipIf(label === 'rust' && !engine)(`terminal oracle (${label}): partial repaints equal full repaints`, () => {
    it('updating one sibling repaints only that widget, correctly', async () => {
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const row = new Box({ flexDirection: 'row', height: 1 });
        const cells = ['aaaa', 'bbbb', 'cccc'].map((t) => new Text(t, { width: 8, height: 1 }));
        for (const c of cells) row.addChild(c);
        root.addChild(row);
        root.addChild(new Text('static line', { height: 1 }));
        const { partial, screens } = await runSteps(engine, root, [
            () => cells[1].setContent('日本'),
            () => cells[1].setContent('x'),
            () => cells[0].setContent('wide 漢字!'),
            () => cells[2].setContent(''),
        ]);
        expect(partial).toBe(4);
        expect(screens[2][0]).toBe('aaaa    x       cccc');
        expect(screens[4][0].startsWith('wide')).toBe(true);
    });

    it('a nested update inside bordered, coloured boxes', async () => {
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const outer = new Box({ border: 'single', padding: 1, bg: { type: 'named', name: 'blue' }, flexGrow: 1 });
        const inner = new Box({ border: 'round', flexDirection: 'column', bg: { type: 'named', name: 'red' } });
        const leaf = new Text('leaf one', { height: 1 });
        inner.addChild(leaf);
        outer.addChild(inner);
        root.addChild(outer);
        const { partial } = await runSteps(engine, root, [
            () => leaf.setContent('leaf two!'),
            () => leaf.setContent('l'),
            () => inner.setStyle({ bg: { type: 'named', name: 'green' } }),
        ]);
        expect(partial).toBe(3);
    });

    it('a widget under an overlapping sibling and under an overlay layer', async () => {
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const lines = Array.from({ length: ROWS }, (_, i) => new Text(`row ${i} ${'.'.repeat(20)}`, { height: 1 }));
        for (const l of lines) root.addChild(l);
        const pop = new Box({ x: Pos.center(), y: Pos.center(), width: 12, height: 3, border: 'single', zIndex: 1 });
        const popText = new Text('popup', { height: 1 });
        pop.addChild(popText);
        root.addChild(pop);
        const { partial, screens } = await runSteps(engine, root, [
            () => lines[2].setContent('row 2 changed under the popup'),
            () => popText.setContent('pop!'),
            () => pop.setStyle({ zIndex: -1 }), // now painted below the rows
            () => lines[2].setContent('row 2 again'),
            ({ app }) => { app.addOverlay('toast', 10); app.layers.writeString('toast', 0, 0, 'TOAST'); lines[0].setContent('row 0 under toast'); },
            () => lines[1].setContent('row 1 while the layer exists'),
            ({ app }) => { app.removeOverlay('toast'); lines[0].setContent('row 0 back'); },
            () => lines[1].setContent('row 1 after the layer'),
        ]);
        // Frames with a layer present (and the one after it) repaint fully.
        expect(partial).toBeGreaterThanOrEqual(4);
        expect(screens[8][0]).toBe('row 0 back');
    });

    it('overlay layer changes alone (no widget dirty) repaint the screen', async () => {
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%' });
        const lines = Array.from({ length: ROWS }, (_, i) => new Text(`row ${i} ${'.'.repeat(20)}`, { height: 1 }));
        for (const l of lines) root.addChild(l);
        const { screens } = await runSteps(engine, root, [
            ({ app }) => { app.addOverlay('toast', 10); app.layers.writeString('toast', 2, 1, 'TOAST_MESSAGE'); },
            ({ app }) => { app.layers.clearLayer('toast'); app.layers.writeString('toast', 4, 3, 'MOVED'); },
            ({ app }) => { app.removeOverlay('toast'); },
            () => lines[0].setContent('row 0 changed'),
            // A screen invalidation with a clean tree (as useSubprocess does) repaints everything.
            ({ app }) => { app.screen.invalidate(); app.requestRender(); },
        ]);
        expect(screens[1][1]).toContain('TOAST_MESSAGE');
        expect(screens[2][1]).not.toContain('TOAST');
        expect(screens[2][3]).toContain('MOVED');
        expect(screens[3].join('\n')).not.toContain('MOVED');
        expect(screens[5][0]).toBe('row 0 changed');
    });

    it('updates after a resize', async () => {
        const root = new Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
        const a = new Text('alpha', { height: 1 });
        const b = new Text('beta', { height: 1 });
        root.addChild(a);
        root.addChild(b);
        const { partial, screens } = await runSteps(engine, root, [
            () => a.setContent('alpha 2'),
            ({ stdout }) => { stdout.columns = 24; stdout.rows = 5; stdout.emit('resize'); },
            () => b.setContent('beta 2'),
            () => a.setContent('a3'),
        ]);
        expect(partial).toBe(3); // every update but the resize frame
        expect(screens[4][1]).toBe('│a3                    │');
    });
});
}

describe.skipIf(!native)('terminal oracle (rust): engine actually rendered', () => {
    it('the native engine encoded frames instead of falling back to TypeScript', () => {
        expect(nativeFrames).toBeGreaterThan(10);
        expect(internCalls).toBeGreaterThan(0); // emoji frames went through the engine, not TS
    });
});
