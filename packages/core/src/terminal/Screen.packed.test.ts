import { describe, it, expect } from 'vitest';
import { Screen, type Cell } from './Screen.js';
import { LayerManager } from './LayerManager.js';
import { ColorDepth, packColor, type Color } from '../style/Color.js';

/**
 * Reference: how Renderer packed the back buffer every frame before Screen kept
 * a write-time mirror (Renderer._packBack). The mirror must match it cell for cell.
 */
function referencePack(screen: Screen, depth: ColorDepth, intern: (g: string) => number): Uint32Array | null {
    const back = screen.peekBack() as Cell[][];
    const out = new Uint32Array(screen.cols * screen.rows * 4);
    let o = 0;
    for (let r = 0; r < screen.rows; r++) {
        for (let c = 0; c < screen.cols; c++, o += 4) {
            const cell = back[r][c];
            const width = cell.width ?? 1;
            let cp = 0;
            if (width !== 0) {
                const ch = cell.char || ' ';
                cp = ch.codePointAt(0)!;
                if (ch.length > (cp > 0xFFFF ? 2 : 1)) {
                    const id = intern(ch);
                    if (id === 0) return null;
                    cp = id >>> 0;
                } else if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) {
                    cp = 0x20;
                }
            }
            out[o] = cp;
            out[o + 1] = packColor(cell.fg, depth);
            out[o + 2] = packColor(cell.bg, depth);
            out[o + 3] = (cell.bold ? 1 : 0) | (cell.dim ? 2 : 0) | (cell.italic ? 4 : 0)
                | (cell.underline ? 8 : 0) | (cell.inverse ? 16 : 0) | (cell.strikethrough ? 32 : 0)
                | ((width & 3) << 8);
        }
    }
    return out;
}

function makeInterner() {
    const ids = new Map<string, number>();
    return (g: string) => {
        let id = ids.get(g);
        if (id === undefined) ids.set(g, id = 0x8000_0000 | ids.size);
        return id;
    };
}

const red: Color = { type: 'named', name: 'red' };
const teal: Color = { type: 'hex', hex: '#1abc9c' };
const pink: Color = { type: 'rgb', r: 255, g: 105, b: 180 };
const c196: Color = { type: 'ansi256', code: 196 };

function paint(screen: Screen): void {
    screen.setCell(0, 0, { char: 'A', bold: true, underline: true, fg: c196 });
    screen.setCell(1, 0, { char: 'b', italic: true, dim: true, fg: red, bg: teal });
    screen.setCell(2, 0, { char: '\x07' }); // control char: packs as a space
    screen.writeString(0, 1, 'hi 世界!', { fg: pink, strikethrough: true });
    screen.writeString(0, 2, 'wave 👋🏽 ok', { bg: red, inverse: true });
    screen.writeString(0, 3, '🇯🇵 flag', { fg: teal });
    screen.pushClip({ x: 2, y: 4, width: 3, height: 1 });
    screen.writeString(0, 4, 'clipped text', { fg: c196 });
    screen.popClip();
    screen.pushTranslateY(1);
    screen.writeString(-2, 4, 'xyshifted');
    screen.popTranslateY();
}

describe('Screen packed back-buffer mirror', () => {
    for (const depth of [ColorDepth.TrueColor, ColorDepth.Ansi256, ColorDepth.Basic]) {
        it(`matches a full re-pack of the cells (depth ${depth})`, () => {
            const screen = new Screen(16, 7);
            const intern = makeInterner();
            screen.setPacking({ depth, intern });
            screen.clear();
            paint(screen);

            // Layer compositing writes cells directly, then syncs them.
            const layers = new LayerManager(16, 7);
            layers.createLayer('top', 10);
            layers.writeString('top', 10, 6, '世x', { fg: red, bold: true });
            layers.composite(screen);

            // Backdrop filter goes through setCell with a partial (dim only).
            screen.applyBackdropFilter({ x: 0, y: 0, width: 4, height: 2 });
            screen.flushBackdropFilters();

            const mirror = screen.packBack();
            expect(mirror).not.toBeNull();
            expect(Array.from(mirror!)).toEqual(Array.from(referencePack(screen, depth, intern)!));
        });
    }

    it('stays in sync across swap, clear and resize', () => {
        const screen = new Screen(12, 5);
        const intern = makeInterner();
        screen.setPacking({ depth: ColorDepth.TrueColor, intern });
        const check = () => expect(Array.from(screen.packBack()!)).toEqual(Array.from(referencePack(screen, ColorDepth.TrueColor, intern)!));

        paint(screen);
        check();
        screen.swap();
        check(); // the old front, untouched
        screen.writeString(3, 3, 'new', { fg: pink });
        check();
        screen.invalidate();
        screen.swap();
        check(); // invalidated front cells ('\0') pack as blanks
        screen.clear();
        check();
        screen.resize(20, 3);
        screen.writeString(0, 2, '世界 👋🏽', { bg: teal });
        check();
    });

    it('stays in sync across clearRect and copyFrontToBack (partial repaints)', () => {
        const screen = new Screen(12, 5);
        const intern = makeInterner();
        screen.setPacking({ depth: ColorDepth.TrueColor, intern });
        const check = () => expect(Array.from(screen.packBack()!)).toEqual(Array.from(referencePack(screen, ColorDepth.TrueColor, intern)!));

        paint(screen);
        screen.clearRect({ x: 1, y: 1, width: 4, height: 2 });
        check();
        screen.clearRect({ x: -3, y: 3, width: 40, height: 9 }); // clipped to the screen
        check();
        const frame = screen.peekBack().map((row) => row.map((c) => ({ ...c })));
        screen.swap();
        screen.writeString(0, 0, 'stale', { fg: red });
        screen.copyFrontToBack();
        check();
        expect(screen.peekBack().map((row) => row.map((c) => ({ ...c })))).toEqual(frame);
    });

    it('re-packs after direct mutation through `back`', () => {
        const screen = new Screen(6, 2);
        screen.setPacking({ depth: ColorDepth.TrueColor });
        screen.clear();
        screen.writeString(0, 0, 'abc');
        screen.packBack();
        screen.back[0][1].inverse = true; // e.g. a widget drawing its cursor
        const packed = screen.packBack()!;
        expect(packed[4 + 3] & 16).toBe(16);
    });

    it('returns null when a grapheme cannot be interned', () => {
        const screen = new Screen(6, 1);
        screen.setPacking({ depth: ColorDepth.TrueColor, intern: () => 0 });
        screen.writeString(0, 0, '👋🏽');
        expect(screen.packBack()).toBeNull();
        screen.clear();
        expect(screen.packBack()).not.toBeNull();
    });

    it('does nothing when packing is off', () => {
        const screen = new Screen(4, 1);
        screen.writeString(0, 0, 'abcd');
        expect(screen.packBack()).toBeNull();
    });
});
