// Widgets must not emit box-drawing / block glyphs when caps.unicode is false.
// Covers GitHub issues #3431-#3434.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Screen, caps } from '@termuijs/core';
import { Chart } from './data/Chart.js';
import { LineChart } from './data/LineChart.js';
import { LayoutDebug } from './display/LayoutDebug.js';
import { Markdown } from './display/Markdown.js';
import { Placeholder } from './display/Placeholder.js';
import { SplitPane } from './layout/SplitPane.js';
import { Table } from './data/Table.js';
import { TreeTable } from './data/TreeTable.js';
import { Sidebar } from './data/Sidebar.js';
import { ScrollView } from './layout/ScrollView.js';

const FANCY = /[─-╿▀-▟▶▼◀▲]/;

afterEach(() => vi.restoreAllMocks());

function paint(widget: { updateRect(r: any): void; render(s: Screen): void }, w = 40, h = 12): string {
    const screen = new Screen(w, h);
    widget.updateRect({ x: 0, y: 0, width: w, height: h });
    widget.render(screen);
    return screen.back.map(row => row.map(c => c.char).join('')).join('\n');
}

function expectAscii(make: () => { updateRect(r: any): void; render(s: Screen): void }) {
    vi.spyOn(caps, 'unicode', 'get').mockReturnValue(true);
    expect(FANCY.test(paint(make()))).toBe(true); // sanity: glyphs present with unicode
    vi.restoreAllMocks();
    vi.spyOn(caps, 'unicode', 'get').mockReturnValue(false);
    expect(paint(make())).not.toMatch(FANCY);
}

describe('ASCII fallbacks when caps.unicode is false', () => {
    it('Chart axes', () => {
        expectAscii(() => new Chart({ showAxes: true, series: [{ label: 'a', color: 'red', data: [1, 3, 2, 5] }] }));
    });

    it('LineChart axes and ticks', () => {
        expectAscii(() => new LineChart([1, 4, 2, 8, 3], {}, { showYAxis: true, showXAxis: true }));
    });

    it('LayoutDebug grid', () => {
        expectAscii(() => new LayoutDebug({ visible: true, showGrid: true, gridSize: 4 }));
    });

    it('Markdown blockquote', () => {
        expectAscii(() => new Markdown({ content: '> quoted text' }));
    });

    it('SplitPane vertical divider', () => {
        expectAscii(() => new SplitPane(new Placeholder('a'), new Placeholder('b'), {}, { direction: 'vertical' }));
    });

    it('Table separators', () => {
        expectAscii(() => new Table([{ header: 'A', key: 'a' }, { header: 'B', key: 'b' }], [{ a: '1', b: '2' }]));
    });

    it('TreeTable separators', () => {
        expectAscii(() => new TreeTable([{ header: 'A', key: 'a' }, { header: 'B', key: 'b' }], [{ a: '1', b: '2' }]));
    });

    it('Sidebar active marker', () => {
        expectAscii(() => new Sidebar([{ label: 'Home', active: true }]));
    });

    it('ScrollView scrollbar', () => {
        expectAscii(() => new ScrollView({ border: 'single' }, { contentHeight: 50, showScrollbar: true }));
    });
});
