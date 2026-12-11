// ─────────────────────────────────────────────────────
// @termuijs/widgets — Partial repaint (renderDirty) equals a full repaint
// ─────────────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { Screen, computeLayout, cellsEqual, Pos, type Color } from '@termuijs/core';
import { Widget } from './Widget.js';
import { Box } from '../display/Box.js';
import { Text } from '../display/Text.js';
import { ScrollView } from '../layout/ScrollView.js';

const COLS = 44;
const ROWS = 20;

/** Small deterministic PRNG (mulberry32) so failures replay. */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const WORDS = ['a', 'hello', 'world!!', '日本語', 'x漢字y', '👋🏽 hi', '', 'longer text here', '==========', 'ok'];
const COLORS: Color[] = [
    { type: 'none' },
    { type: 'named', name: 'blue' },
    { type: 'named', name: 'red' },
    { type: 'rgb', r: 10, g: 200, b: 30 },
];

function diffCells(a: Screen, b: Screen): string | null {
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const x = a.peekBack()[r][c], y = b.peekBack()[r][c];
            if (!cellsEqual(x, y)) return `(${c},${r}) partial=${JSON.stringify(x)} full=${JSON.stringify(y)}`;
        }
    }
    return null;
}

function buildTree(pick: <T>(xs: readonly T[]) => T) {
    const root = new Box({ flexDirection: 'column', width: '100%', height: '100%', border: 'single' });
    const rows: Box[] = [];
    const texts: Text[] = [];
    for (let r = 0; r < 4; r++) {
        const row = new Box({ flexDirection: 'row', height: 2, bg: pick(COLORS) });
        for (let c = 0; c < 3; c++) {
            const t = new Text(pick(WORDS), { width: 12, fg: pick(COLORS) });
            row.addChild(t);
            texts.push(t);
        }
        rows.push(row);
        root.addChild(row);
    }
    // Absolutely placed box overlapping the rows, painted above them.
    const overlay = new Box({ x: Pos.center(), y: Pos.center(), width: 16, height: 4, border: 'round', bg: { type: 'named', name: 'magenta' }, zIndex: 1 });
    const overlayText = new Text('overlay', { width: 10 });
    overlay.addChild(overlayText);
    texts.push(overlayText);
    root.addChild(overlay);
    // Custom render(): children move with the scroll offset.
    const scroll = new ScrollView({ height: 5, border: 'single' }, { contentHeight: 6 });
    for (let i = 0; i < 6; i++) {
        const t = new Text(`scroll line ${i}`, { height: 1, flexShrink: 0 });
        scroll.addChild(t);
        texts.push(t);
    }
    root.addChild(scroll);
    return { root, rows, texts, overlay, scroll };
}

function runRandom(seed: number, frames: number): { partial: number; full: number } {
    const rand = rng(seed);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const { root, rows, texts, overlay, scroll } = buildTree(pick);
    const partialScreen = new Screen(COLS, ROWS);
    const fullScreen = new Screen(COLS, ROWS);
    let partial = 0, full = 0;

    for (let f = 0; f < frames; f++) {
        if (f > 0) {
            const n = 1 + Math.floor(rand() * 3);
            for (let k = 0; k < n; k++) {
                const op = rand();
                const t = pick(texts);
                if (op < 0.4) t.setContent(pick(WORDS));
                else if (op < 0.5) pick(rows).setStyle({ bg: pick(COLORS) });
                else if (op < 0.58) t.setStyle({ fg: pick(COLORS) });
                else if (op < 0.64) t.setStyle({ visible: t.style.visible === false });
                else if (op < 0.7) t.setStyle({ width: 10 + Math.floor(rand() * 4) });
                else if (op < 0.78) {
                    const row = pick(rows);
                    const old = row.children[Math.floor(rand() * row.children.length)];
                    if (old) {
                        const next = new Text(pick(WORDS), { width: (old.style.width as number) ?? 12, fg: pick(COLORS) });
                        row.replaceChild(old, next);
                        texts.splice(texts.indexOf(old as Text), 1, next);
                    }
                } else if (op < 0.84) overlay.setStyle({ zIndex: overlay.style.zIndex === 1 ? -1 : 1 });
                else if (op < 0.9) scroll.scrollBy(rand() < 0.5 ? -1 : 1);
                else if (op < 0.94) {
                    const row = pick(rows);
                    if (row.children.length > 1 && rand() < 0.5) {
                        const old = row.children[row.children.length - 1] as Text;
                        texts.splice(texts.indexOf(old), 1);
                        row.removeChild(old);
                    } else {
                        const t2 = new Text(pick(WORDS), { width: 6 });
                        row.addChild(t2);
                        texts.push(t2);
                    }
                } else overlay.setStyle({ bg: pick(COLORS) });
            }
        }

        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();

        // Half the frames simulate a flush: the back buffer is two frames old, so
        // the App restores it from the front buffer before painting on top.
        if (f > 0 && rand() < 0.5) {
            partialScreen.swap();
            partialScreen.copyFrontToBack();
        }
        if (root.renderDirty(partialScreen)) partial++;
        else {
            partialScreen.clear();
            root.render(partialScreen);
            full++;
        }
        fullScreen.clear();
        root.render(fullScreen);
        root.clearDirty();

        const diff = diffCells(partialScreen, fullScreen);
        if (diff) throw new Error(`seed ${seed}, frame ${f}: ${diff}`);
    }
    return { partial, full };
}

describe('Widget.renderDirty (partial repaint)', () => {
    it('matches a forced full repaint cell for cell over random updates', () => {
        let partial = 0, full = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const r = runRandom(seed, 60);
            partial += r.partial;
            full += r.full;
        }
        // The partial path must actually run, not just fall back.
        expect(partial).toBeGreaterThan(full);
    }, 30_000); // 2400 frames; ~2.5s under coverage, slower on a loaded CI box

    it('repaints only the changed widget when nothing moved', () => {
        const { root, texts } = buildTree(<T,>(xs: readonly T[]) => xs[1]!);
        const screen = new Screen(COLS, ROWS);
        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();
        root.render(screen);
        root.clearDirty();

        const calls = new Map<Widget, number>();
        for (const t of texts) {
            const orig = (t as any)._renderSelf.bind(t);
            (t as any)._renderSelf = (s: Screen) => { calls.set(t, (calls.get(t) ?? 0) + 1); orig(s); };
        }
        texts[4]!.setContent('changed');
        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();
        expect(root.renderDirty(screen)).toBe(true);
        expect(calls.get(texts[4]!)).toBe(1);
        // Same-row neighbours do not overlap texts[4], so they were skipped.
        expect(calls.get(texts[3]!)).toBeUndefined();
        expect(calls.get(texts[0]!)).toBeUndefined();
    });

    it('focus changes and setA11y reach the root and repaint the widget', () => {
        const { root, texts } = buildTree(<T,>(xs: readonly T[]) => xs[1]!);
        const screen = new Screen(COLS, ROWS);
        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();
        root.render(screen);
        root.clearDirty();

        texts[2]!.isFocused = true;
        expect(root.isDirty).toBe(true);
        root.clearDirty();
        texts[2]!.isFocused = true; // unchanged: no repaint
        expect(root.isDirty).toBe(false);
        texts[3]!.setA11y({ role: 'status' });
        expect(root.isDirty).toBe(true);
    });

    it('falls back when the layout changed', () => {
        const { root, texts } = buildTree(<T,>(xs: readonly T[]) => xs[0]!);
        const screen = new Screen(COLS, ROWS);
        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();
        root.render(screen);
        root.clearDirty();
        texts[0]!.setStyle({ width: 5 });
        computeLayout(root.getLayoutNode(), COLS, ROWS);
        root.syncLayout();
        expect(root.renderDirty(screen)).toBe(false);
    });

    it('falls back on the first frame and for overflow: visible', () => {
        const root = new Box({ width: 10, height: 3 });
        const screen = new Screen(10, 3);
        computeLayout(root.getLayoutNode(), 10, 3);
        root.syncLayout();
        expect(root.renderDirty(screen)).toBe(false); // never painted
        root.render(screen);
        root.clearDirty();
        root.setStyle({ overflow: 'visible' });
        computeLayout(root.getLayoutNode(), 10, 3);
        root.syncLayout();
        expect(root.renderDirty(screen)).toBe(false);
    });
});
