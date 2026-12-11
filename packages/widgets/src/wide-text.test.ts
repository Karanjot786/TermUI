// Wide / combining text must be measured in terminal columns, not code units.
import { describe, it, expect, vi } from 'vitest';
import { Screen, stringWidth } from '@termuijs/core';
import { BarChart } from './data/BarChart.js';
import { HeatMap } from './data/HeatMap.js';
import { KeyValue } from './data/KeyValue.js';
import { Sidebar } from './data/Sidebar.js';
import { Carousel } from './display/Carousel.js';
import { Code } from './display/Code.js';
import { Placeholder } from './display/Placeholder.js';
import { Rule } from './display/Rule.js';
import { Kbd } from './display/Kbd.js';
import { ToolCall } from './display/ToolCall.js';
import { clipWidth, fitWidth, padEndWidth, padStartWidth } from './text.js';

const WIDE = '表表表表'; // 4 chars, 8 columns

function draw(widget: { updateRect(r: any): void; render(s: Screen): void }, w: number, h: number) {
    const screen = new Screen(w + 10, h);
    const writes = vi.spyOn(screen, 'writeString');
    const cells = vi.spyOn(screen, 'setCell');
    widget.updateRect({ x: 0, y: 0, width: w, height: h });
    widget.render(screen);
    return {
        writes: writes.mock.calls.map(c => ({ x: c[0] as number, y: c[1] as number, text: String(c[2]) })),
        cells: cells.mock.calls.map(c => ({ x: c[0] as number, y: c[1] as number, char: (c[2] as any).char as string })),
    };
}

describe('text helpers', () => {
    it('clip/pad by columns', () => {
        expect(stringWidth(clipWidth(WIDE, 5))).toBeLessThanOrEqual(5);
        expect(stringWidth(fitWidth(WIDE, 5))).toBe(5);
        expect(stringWidth(padEndWidth('表', 4))).toBe(4);
        expect(stringWidth(padStartWidth('表', 4))).toBe(4);
    });
});

describe('wide text stays within column budget', () => {
    it('BarChart labels fit bar width', () => {
        const chart = new BarChart([{ bars: [{ value: 5, label: WIDE }] }], {}, { barWidth: 3 });
        const { writes } = draw(chart, 20, 8);
        const labels = writes.filter(w => w.text.includes('表'));
        expect(labels.length).toBeGreaterThan(0);
        for (const l of labels) expect(stringWidth(l.text)).toBeLessThanOrEqual(3);
    });

    it('HeatMap row labels do not overlap cells', () => {
        const map = new HeatMap([[1, 2, 3]], {}, { rowLabels: ['表表表'] });
        const { writes, cells } = draw(map, 30, 3);
        const label = writes.find(w => w.x === 0 && w.text.includes('表'))!;
        const firstCellX = Math.min(...cells.filter(c => c.y === 0 && c.char.trim() && !c.char.includes('\u8868')).map(c => c.x));
        expect(stringWidth(label.text)).toBeLessThanOrEqual(firstCellX);
    });

    it('KeyValue values fit remaining width', () => {
        const kv = new KeyValue([{ key: 'k', value: WIDE }]);
        const { writes } = draw(kv, 8, 2);
        for (const w of writes) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(8);
    });

    it('Sidebar labels fit width', () => {
        const sb = new Sidebar([{ label: WIDE }]);
        const { writes } = draw(sb, 6, 2);
        for (const w of writes) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(6);
    });

    it('Carousel lines are padded to exactly the width', () => {
        const c = new Carousel([WIDE + WIDE], { showDots: true });
        const { writes } = draw(c, 7, 3);
        for (const w of writes) expect(stringWidth(w.text)).toBe(7);
    });

    it('Code language label fits the top edge', () => {
        const code = new Code('x', {}, { language: WIDE });
        const { writes, cells } = draw(code, 8, 4);
        for (const w of writes.filter(w => w.y === 0)) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(7);
        expect(Math.max(...cells.filter(c => c.y === 0).map(c => c.x))).toBeLessThanOrEqual(7);
    });

    it('Placeholder label fits inside the border', () => {
        const p = new Placeholder(WIDE);
        const { writes } = draw(p, 6, 5);
        const label = writes.find(w => w.text.includes('表'))!;
        expect(stringWidth(label.text)).toBeLessThanOrEqual(4);
    });

    it('Rule title is clipped to the width', () => {
        const r = new Rule({}, { title: WIDE });
        const { writes } = draw(r, 6, 1);
        for (const w of writes) expect(stringWidth(w.text)).toBeLessThanOrEqual(6);
    });

    it('Kbd keycap text keeps its full column width', () => {
        const k = new Kbd('é');
        const { writes } = draw(k, 10, 1);
        expect(writes.some(w => stringWidth(w.text) === 3)).toBe(true);
    });

    it('ToolCall status symbol follows a wide tool name', () => {
        const t = new ToolCall({ name: '表表', args: {}, status: 'done' });
        const { writes } = draw(t, 30, 2);
        const header = writes.find(w => w.x === 0)!;
        const symbol = writes.find(w => w.x > 0)!;
        const before = header.text.slice(0, header.text.indexOf(symbol.text));
        expect(symbol.x).toBe(stringWidth(before));
    });
});
