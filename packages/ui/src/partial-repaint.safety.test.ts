// ─────────────────────────────────────────────────────
// @termuijs/ui — Safety net: every component's partial repaint equals a full repaint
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
import * as WidgetExports from '@termuijs/widgets';
import { Widget, Box, Text } from '@termuijs/widgets';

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

const opts = (n: number) => WORDS.slice(0, n).map(w => ({ label: w, value: w }));

/** Embedded content widgets, kept so CALLS can change them after mounting. */
const embedded = new Map<string, Text>();
function embed(owner: string, text: string): Text {
    const t = new Text(text);
    embedded.set(owner, t);
    return t;
}

/** Constructor arguments for components that need more than their defaults to show anything. */
const ARGS: Record<string, () => unknown[]> = {
    AppShell: () => [{ header: new Text('header'), footer: new Text('footer'), sidebar: new Text('sidebar'), main: embed('AppShell', 'main content') }],
    Autocomplete: () => [{}, { items: ['apple', 'banana', 'cherry'] }],
    ButtonGroup: () => [opts(3)],
    CheckboxGroup: () => [{ options: opts(4), defaultValues: ['item 1'] }],
    ColorPicker: () => [{ value: '#ff0000' }],
    Combobox: () => [opts(6)],
    ConfirmDialog: () => [{ message: 'Delete file?' }],
    DatePicker: () => [{ value: new Date('2026-01-15T00:00:00Z') }],
    DateRangePicker: () => [{ value: { start: new Date('2026-01-10T00:00:00Z'), end: new Date('2026-01-20T00:00:00Z') } }],
    Drawer: () => [{ position: 'right', width: 12, title: 'Menu' }],
    EditablePrompt: () => [{ message: 'Edit', choices: [{ type: 'text', name: 'a', message: 'Name' }, { type: 'text', name: 'b', message: 'City' }] }],
    FilePicker: () => [{ startPath: process.cwd() }],
    Form: () => [[{ name: 'a', label: 'Name', type: 'text' }, { name: 'b', label: 'Pick', type: 'select', options: ['x', 'y'] }, { name: 'c', label: 'Ok', type: 'checkbox' }]],
    KeyboardShortcuts: () => [[{ key: 'a', description: 'add' }, { key: 'd', description: 'delete' }]],
    LinearPrompt: () => [opts(4), { question: 'Choose:' }],
    Listbar: () => [[{ label: 'Save', key: 'F1' }, { label: 'Load', key: 'F2' }]],
    MaskedInput: () => [{}, { mask: '__/__/____' }],
    Menu: () => [{ items: WORDS.slice(0, 5).map(label => ({ label })) }],
    MenuBar: () => [[{ label: 'File', items: [{ label: 'Open' }, { label: 'Save' }] }, { label: 'Edit', items: [{ label: 'Copy' }] }]],
    Modal: () => [{ title: 'Dialog', width: 30, height: 8 }],
    MultiSelect: () => [opts(6)],
    Pages: () => [[{ name: 'home', content: embed('Pages', 'home page') }, { name: 'settings', content: new Text('settings page') }]],
    Pagination: () => [3, 10],
    Popover: () => [embed('Popover', 'popover content')],
    RadioGroup: () => [{ options: opts(4), defaultValue: 'item 0' }],
    SegmentedControl: () => [{ options: ['One', 'Two', 'Three'] }],
    Select: () => [opts(6)],
    SortPrompt: () => [WORDS.slice(0, 5)],
    Tabs: () => [[{ label: 'Home', content: embed('Tabs', 'home tab') }, { label: 'Settings', content: new Text('settings tab') }]],
    Transfer: () => [opts(6)],
    TreeSelect: () => [[{ label: 'root', value: 'r', expanded: true, children: [{ label: 'a', value: 'a' }, { label: 'b', value: 'b' }] }]],
    WelcomeScreen: () => [{ title: 'HELLO' }],
    Wizard: () => [[{ title: 'One', render: () => new Text('step one') }, { title: 'Two', render: () => new Text('step two'), validate: () => 'not yet' }]],
};

/** Not exercised: TooltipOverlay needs a running App. */
const SKIP = new Set(['TooltipOverlay']);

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
    const reexported = new Set<unknown>(Object.values(WidgetExports));
    for (const [name, value] of Object.entries(Exports)) {
        // Widgets re-exported from @termuijs/widgets are covered by that package's test.
        if (reexported.has(value)) continue;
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
    const listens = w.events.hasListeners('key');
    if (listens || typeof handleKey === 'function') {
        for (const key of KEYS) {
            const ev = createKeyEvent({ key, raw: Buffer.from(key), ctrl: false, alt: false, shift: false });
            try {
                // Many components subscribe to 'key' events (which call handleKey themselves).
                if (listens) w.events.emit('key', ev);
                else (handleKey as (e: typeof ev) => void).call(w, ev);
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
    const late = LATE_CALLS[name];
    if (late) {
        late();
        h.frame('embedded content change');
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
    Toast: w => (w as Exports.Toast).push('saved'),
    Announcer: w => (w as Exports.Announcer).announce('Saved'),
    TokenUsage: w => (w as Exports.TokenUsage).setUsage(1200, 340),
    Modal: w => { const m = w as Exports.Modal; m.setContent(embed('Modal', 'modal body')); m.show(); },
    AppShell: () => embedded.get('AppShell')?.setContent('main changed'),
    Pages: () => embedded.get('Pages')?.setContent('home changed'),
    Popover: w => { (w as Exports.Popover).open(); },
    Tabs: w => (w as Exports.Tabs).selectTab(0),
};

/** Changes made to embedded content after the previous step painted it. */
const LATE_CALLS: Record<string, () => void> = {
    Modal: () => embedded.get('Modal')?.setContent('modal changed'),
    Popover: () => embedded.get('Popover')?.setContent('CHANGED'),
    Tabs: () => embedded.get('Tabs')?.setContent('tab changed'),
};

describe('partial repaint safety net (ui)', () => {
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
        expect(classes.length).toBeGreaterThan(40);
    });

    for (const [name, Cls] of classes.filter(([n]) => !SKIP.has(n))) {
        it(`${name}: partial repaint matches a full repaint`, () => {
            // A widget added to the package needs an ARGS entry if its defaults throw.
            const failures = exercise(name, () => new Cls(...(ARGS[name]?.() ?? [])));
            expect(failures.slice(0, 3)).toEqual([]);
        });
    }
});
