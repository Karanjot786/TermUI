/**
 * SGR correctness: replay the renderer's output through a tiny style interpreter
 * and check every cell ends up with exactly the style that was drawn. Guards the
 * delta encoding (no reset before every cell) against style bleed.
 */
import { describe, it, expect } from 'vitest';
import { Screen } from './Screen.js';
import { Renderer } from './Renderer.js';
import { ColorDepth, type Color } from '../style/Color.js';

interface Style { bold: boolean; dim: boolean; fg: string; bg: string }
const DEFAULT: Style = { bold: false, dim: false, fg: 'd', bg: 'd' };

function replay(out: string, cols: number, rows: number): { ch: string; s: Style }[][] {
    const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: ' ', s: { ...DEFAULT } })));
    let pen = { ...DEFAULT }, r = 0, c = 0, i = 0;
    while (i < out.length) {
        if (out[i] === '\x1b' && out[i + 1] === '[') {
            let j = i + 2;
            while (j < out.length && /[0-9;?]/.test(out[j])) j++;
            const params = out.slice(i + 2, j), fin = out[j];
            if (fin === 'H') { const [a, b] = params.split(';').map(Number); r = (a || 1) - 1; c = (b || 1) - 1; }
            else if (fin === 'C') c += Number(params || 1);
            else if (fin === 'm' && !params.startsWith('?')) {
                const p = params === '' ? [0] : params.split(';').map(Number);
                for (let k = 0; k < p.length; k++) {
                    const n = p[k];
                    if (n === 0) pen = { ...DEFAULT };
                    else if (n === 1) pen.bold = true;
                    else if (n === 2) pen.dim = true;
                    else if (n === 39) pen.fg = 'd';
                    else if (n === 49) pen.bg = 'd';
                    else if (n === 38 || n === 48) { const v = p[k + 1] === 5 ? `5:${p[k + 2]}` : `2:${p[k + 2]},${p[k + 3]},${p[k + 4]}`; k += p[k + 1] === 5 ? 2 : 4; if (n === 38) pen.fg = v; else pen.bg = v; }
                    else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) pen.fg = `b:${n}`;
                    else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) pen.bg = `b:${n}`;
                }
            }
            i = j + 1;
            continue;
        }
        if (r < rows && c < cols) grid[r][c] = { ch: out[i], s: { ...pen } };
        c++; i++;
    }
    return grid;
}

describe('Renderer SGR delta encoding', () => {
    it('every cell keeps exactly the style it was drawn with', () => {
        const cols = 8, rows = 2;
        const screen = new Screen(cols, rows);
        let out = '';
        const renderer = new Renderer({ colorDepth: ColorDepth.Ansi256, writeSync: (s: string) => { out += s; } } as any, screen, 60, true);
        const red: Color = { type: 'ansi256', code: 196 };
        const blue: Color = { type: 'ansi256', code: 21 };
        const none: Color = { type: 'none' };
        const cells: { ch: string; bold?: boolean; dim?: boolean; fg: Color; bg: Color }[][] = [
            [
                { ch: 'a', bold: true, fg: red, bg: none },
                { ch: 'b', bold: true, fg: blue, bg: none },
                { ch: 'c', fg: blue, bg: none },             // bold turns off
                { ch: 'd', fg: none, bg: red },              // fg back to default
                { ch: 'e', dim: true, fg: none, bg: none },  // bg back to default
                { ch: 'f', fg: red, bg: blue },
                { ch: 'g', fg: red, bg: blue },
                { ch: 'h', fg: none, bg: none },
            ],
            // second row starts with the style the first row ended on
            Array.from({ length: cols }, (_, k) => ({ ch: String.fromCharCode(105 + k), bold: k % 2 === 0, fg: k < 4 ? red : none, bg: none })),
        ];
        cells.forEach((row, y) => row.forEach((cl, x) => screen.setCell(x, y, { char: cl.ch, bold: !!cl.bold, dim: !!cl.dim, fg: cl.fg, bg: cl.bg })));
        renderer.renderNow();

        const want = (c: Color) => (c.type === 'none' ? 'd' : `5:${(c as any).code}`);
        const grid = replay(out, cols, rows);
        cells.forEach((row, y) => row.forEach((cl, x) => {
            expect(grid[y][x]).toEqual({ ch: cl.ch, s: { bold: !!cl.bold, dim: !!cl.dim, fg: want(cl.fg), bg: want(cl.bg) } });
        }));
    });

    it('switching colors does not reset before every cell', () => {
        const screen = new Screen(8, 1);
        let out = '';
        const renderer = new Renderer({ colorDepth: ColorDepth.Ansi256, writeSync: (s: string) => { out += s; } } as any, screen, 60, true);
        for (let x = 0; x < 8; x++) screen.setCell(x, 0, { char: 'x', fg: { type: 'ansi256', code: 16 + x * 20 } });
        renderer.renderNow();
        // One reset when the frame's style is first established, one at frame end.
        expect(out.split('\x1b[0m').length - 1).toBeLessThanOrEqual(2);
    });
});
