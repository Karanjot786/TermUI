// ─────────────────────────────────────────────────────
// @termuijs/widgets — Safety net: every widget's partial repaint equals a full repaint
//
// A frame repaints only widgets that called markDirty(). A widget that changes
// what it draws without marking itself dirty stays stale on screen. This test
// mounts each exported widget, drives its keys, focus, zero-argument mutators
// and timers, and after every step compares the partially repainted buffer
// with a forced full repaint, cell for cell.
// ─────────────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Screen, computeLayout, cellsEqual, createKeyEvent, caps } from '@termuijs/core';
import * as Exports from './index.js';
import { Widget } from './base/Widget.js';
import { Box } from './display/Box.js';
import { Text } from './display/Text.js';

const COLS = 48;
const ROWS = 16;

const WORDS = Array.from({ length: 30 }, (_, i) => `item ${i}`);
const COLUMNS = [{ header: 'Name', key: 'name' }, { header: 'Age', key: 'age' }];
const ROWS_DATA = () => WORDS.map((w, i) => ({ name: w, age: String(i) }));
const noop = (): void => {};
const tree = () => [
    { label: 'root', expanded: true, children: [{ label: 'a', children: [{ label: 'a1' }] }, { label: 'b' }] },
    { label: 'other', children: [{ label: 'c' }] },
];

/** Constructor arguments for widgets that need more than their defaults to show anything. */
const ARGS: Record<string, () => unknown[]> = {
    Accordion: () => [[{ title: 'First', content: 'first body' }, { title: 'Second', content: 'second body' }]],
    Alert: () => ['heads up'],
    Badge: () => ['new'],
    Banner: () => ['banner text'],
    BarChart: () => [[{ bars: [{ value: 5, label: 'a' }, { value: 3, label: 'b' }] }]],
    BigText: () => ['12'],
    BrailleCanvas: () => [{ width: 20, height: 4 }],
    Breadcrumbs: () => [['home', 'docs', 'api']],
    Button: () => ['Press'],
    Callout: () => ['callout text'],
    Carousel: () => [['one', 'two', 'three']],
    Chart: () => [{ showAxes: true, series: [{ label: 'a', color: 'red', data: [1, 3, 2, 5] }] }],
    ChatMessage: () => [{ role: 'user', content: 'hello there' }],
    ChatThread: () => [{}, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]],
    Checkbox: () => ['check me'],
    Code: () => ['const a = 1;\nconst b = 2;'],
    Collapsible: () => ['Section', 'line one\nline two'],
    CommandPalette: () => [{ commands: WORDS.slice(0, 8).map(w => ({ id: w, label: w, action: noop })), onClose: noop }],
    ContextMenu: () => [WORDS.slice(0, 5).map(w => ({ label: w, value: w })), 2, 2],
    DataGrid: () => [COLUMNS, ROWS_DATA()],
    DiffView: () => [{ lines: [{ type: 'context', content: 'same' }, { type: 'add', content: 'added' }, { type: 'remove', content: 'removed' }] }],
    DirectoryTree: () => [{ tree: tree() }],
    Dock: () => [[{ widget: new Text('docked'), edge: 'top', size: 1 }]],
    DraggableWidget: () => [{ id: 'drag' }],
    DroppableWidget: () => [{ id: 'drop', onDrop: noop }],
    EmptyState: () => ['Nothing here'],
    Gauge: () => ['cpu', {}, { value: 40 }],
    Gradient: () => ['gradient text'],
    HeatMap: () => [[[1, 2, 3], [4, 5, 6]]],
    Highlight: () => ['hello world', 'world'],
    JSONView: () => [{ data: { a: 1, b: [1, 2, { c: 'x' }], d: { e: true } } }],
    Kbd: () => ['ctrl+c'],
    KeyValue: () => [[{ key: 'a', value: '1' }, { key: 'b', value: '2' }]],
    LineChart: () => [[1, 4, 2, 8, 3]],
    Link: () => ['docs', {}, { url: 'https://example.com' }],
    List: () => [WORDS],
    Markdown: () => [{ content: '# Title\n\n- one\n- two' }],
    MultiProgress: () => [{ items: [{ label: 'build', value: 0.3 }, { label: 'test', value: 0.6 }] }],
    OrderedList: () => [[{ text: 'one' }, { text: 'two', children: [{ text: 'nested' }] }]],
    Panel: () => [{}, { title: 'Panel' }],
    Placeholder: () => ['placeholder'],
    ProgressBar: () => [{}, { value: 30 }],
    RangeInput: () => ['volume'],
    Scrollbar: () => [{}, { contentLength: 40, viewportLength: 10 }],
    Sidebar: () => [[{ label: 'Home', active: true }, { label: 'Settings' }]],
    Sparkline: () => ['load', {}, { data: [1, 5, 2, 8, 3, 9, 4] }],
    Spinner: () => [{}, { label: 'loading' }],
    SplitPane: () => [new Text('left'), new Text('right')],
    Stack: () => [[new Text('one'), new Text('two')]],
    Stat: () => ['users', '42'],
    StatusMessage: () => ['saved'],
    Stepper: () => [[{ label: 'one', status: 'done' }, { label: 'two', status: 'active' }, { label: 'three' }]],
    StreamingText: () => [{ text: 'streaming text appears here' }],
    Table: () => [COLUMNS, ROWS_DATA()],
    Tag: () => ['tag'],
    Text: () => ['hello'],
    Timeline: () => [[{ title: 'one', time: '1m' }, { title: 'two' }]],
    Timer: () => [{ duration: 5000 }],
    ToolApproval: () => [{ name: 'bash', args: { command: 'ls' }, status: 'pending', collapsed: false }],
    ToolCall: () => [{ name: 'read', args: { path: 'a' }, status: 'running' }],
    Tooltip: () => [{ text: 'tip', visible: true }],
    Tree: () => [{ nodes: tree() }],
    TreeTable: () => [[{ header: 'A', key: 'a' }, { header: 'B', key: 'b' }], [{ a: '1', b: '2' }, { a: '3', b: '4' }]],
    Typewriter: () => ['typing out some text'],
    UnorderedList: () => [[{ text: 'one' }, { text: 'two', children: [{ text: 'nested' }] }]],
    VirtualList: () => [{ totalItems: 50, renderItem: (i: number) => `Item ${i}` }],
};

/** Not exercised: Pty spawns a real shell. */
const SKIP = new Set(['Pty']);

/** Zero-argument mutators worth calling when a widget has them. */
const METHODS = [
    'start', 'next', 'prev', 'previous', 'toggle', 'expand', 'collapse', 'open', 'close', 'show', 'hide',
    'selectNext', 'selectPrev', 'selectPrevious', 'scrollDown', 'scrollUp', 'scrollToBottom', 'scrollToTop',
    'increment', 'decrement', 'nextPage', 'prevPage', 'expandAll', 'collapseAll', 'pause', 'resume',
    'focusNext', 'focusPrev', 'nextStep', 'prevStep', 'complete', 'stop', 'reset', 'clear',
];

const KEYS = ['down', 'down', 'right', 'up', 'left', 'enter', 'space', 'a', 'b', 'backspace', 'tab', 'end', 'home', 'pagedown', 'pageup', 'escape'];

function diffCells(a: Screen, b: Screen): string | null {
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const x = a.peekBack()[r][c], y = b.peekBack()[r][c];
            if (!cellsEqual(x, y)) return `(${c},${r}) partial=${JSON.stringify(x.char)} full=${JSON.stringify(y.char)}`;
        }
    }
    return null;
}

type Ctor = new (...args: unknown[]) => Widget;

function widgetClasses(): [string, Ctor][] {
    const out: [string, Ctor][] = [];
    for (const [name, value] of Object.entries(Exports)) {
        if (typeof value === 'function' && value.prototype instanceof Widget) out.push([name, value as unknown as Ctor]);
    }
    return out.sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Mount `w` between two static siblings and return a step runner that paints a
 * frame both ways (partial on top of the last frame, and full) and compares them.
 */
function harness(w: Widget) {
    const root = new Box({ flexDirection: 'column', width: COLS, height: ROWS });
    root.addChild(new Text('top', { height: 1 }));
    w.setStyle({ flexGrow: 1, flexShrink: 1 });
    root.addChild(w);
    root.addChild(new Text('bottom', { height: 1 }));
    root.mount();
    const partial = new Screen(COLS, ROWS);
    const full = new Screen(COLS, ROWS);
    let painted = false;
    const failures: string[] = [];
    const stats = { partial: 0, full: 0 };

    return {
        frame(step: string): void {
            computeLayout(root.getLayoutNode(), COLS, ROWS);
            root.syncLayout();
            // The back buffer holds the frame before last after a flush: restore it like the App does.
            if (painted) { partial.swap(); partial.copyFrontToBack(); }
            if (painted && root.renderDirty(partial)) stats.partial++;
            else {
                stats.full++;
                partial.clear();
                root.render(partial);
            }
            full.clear();
            root.render(full);
            root.clearDirty();
            painted = true;
            const d = diffCells(partial, full);
            if (d) failures.push(`${step}: ${d}`);
        },
        failures,
        stats,
        destroy(): void {
            root.unmount();
            root.destroy();
        },
    };
}

function exercise(name: string, make: () => Widget): string[] {
    const w = make();
    const h = harness(w);
    h.frame('first frame');
    h.frame('idle');

    const anyW = w as unknown as Record<string, unknown>;
    w.focusable = true;
    w.isFocused = true;
    h.frame('focus');

    for (let i = 0; i < 8; i++) {
        vi.advanceTimersByTime(130);
        h.frame(`timers +${(i + 1) * 130}ms`);
    }

    const handleKey = anyW.handleKey;
    if (typeof handleKey === 'function') {
        for (const key of KEYS) {
            try {
                handleKey.call(w, createKeyEvent({ key, raw: Buffer.from(key), ctrl: false, alt: false, shift: false }));
            } catch { /* some widgets reject unexpected keys */ }
            h.frame(`key ${key}`);
        }
    }

    for (const m of METHODS) {
        const fn = anyW[m];
        if (typeof fn !== 'function' || fn.length > 0) continue;
        try { fn.call(w); } catch { /* missing optional input */ }
        h.frame(`${m}()`);
        vi.advanceTimersByTime(260);
        h.frame(`${m}() +260ms`);
    }

    const call = CALLS[name];
    if (call) {
        call(w);
        h.frame('argument mutator');
    }

    w.isFocused = false;
    h.frame('blur');
    vi.advanceTimersByTime(2000);
    h.frame('timers +2000ms');
    h.destroy();
    // The partial path must actually have run, or the comparison proves nothing.
    if (h.stats.partial === 0) h.failures.push('never painted partially');
    return h.failures.map(f => `${name} ${f}`);
}

/** Mutators that take arguments, called with a representative value. */
const CALLS: Record<string, (w: Widget) => void> = {
    Spinner: w => (w as Exports.Spinner).tick(500),
    Text: w => (w as Exports.Text).setContent('changed'),
    List: w => (w as Exports.List).setItems(['x', 'y']),
    Gauge: w => (w as Exports.Gauge).setValue(90),
    ProgressBar: w => (w as Exports.ProgressBar).setValue(80),
    Collapsible: w => (w as Exports.Collapsible).setTitle('Renamed'),
};

describe('partial repaint safety net (widgets)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'] });
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        vi.spyOn(caps, 'motion', 'get').mockReturnValue(true);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const classes = widgetClasses();

    it('finds the exported widgets', () => {
        expect(classes.length).toBeGreaterThan(60);
    });

    for (const [name, Cls] of classes.filter(([n]) => !SKIP.has(n))) {
        it(`${name}: partial repaint matches a full repaint`, () => {
            // A widget added to the package needs an ARGS entry if its defaults throw.
            const failures = exercise(name, () => new Cls(...(ARGS[name]?.() ?? [])));
            expect(failures.slice(0, 3)).toEqual([]);
        });
    }
});
