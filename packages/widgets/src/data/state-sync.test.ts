// ─────────────────────────────────────────────────────
// @termuijs/widgets — External ListState / TableState changes repaint the widget
// ─────────────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { Screen } from '@termuijs/core';
import { List } from '../input/List.js';
import { Table } from './Table.js';
import { useListState } from './ListState.js';
import { useTableState } from './TableState.js';

function paint(w: List | Table, cols = 30, rows = 8): string {
    const screen = new Screen(cols, rows);
    w.updateRect({ x: 0, y: 0, width: cols, height: rows });
    w.render(screen);
    w.clearDirty();
    return screen.peekBack().map(r => r.map(c => c.char).join('')).join('\n');
}

describe('external state objects notify their widget', () => {
    it('ListState.selectNext / setItems mark the List dirty and show the change', () => {
        const items = ['apple', 'banana', 'cherry'].map(v => ({ label: v, value: v }));
        const state = useListState({ items });
        const list = new List({ items, state });
        paint(list);
        expect(list.isDirty).toBe(false);

        state.selectNext();
        expect(list.isDirty).toBe(true);
        expect(list.selectedIndex).toBe(1);
        paint(list);

        state.setItems([{ label: 'durian', value: 'd' }]);
        expect(list.isDirty).toBe(true);
        expect(list.selectedIndex).toBe(0);
        expect(paint(list)).toContain('durian');
    });

    it('TableState.setRows marks the Table dirty and shows the new rows', () => {
        const state = useTableState({ rows: [{ name: 'one' }] });
        const table = new Table({ columns: [{ header: 'Name', key: 'name' }], rows: state.rows, state });
        expect(paint(table)).toContain('one');

        state.setRows([{ name: 'two' }]);
        expect(table.isDirty).toBe(true);
        expect(paint(table)).toContain('two');
    });

    it('destroy() stops listening', () => {
        const items = [{ label: 'a', value: 'a' }, { label: 'b', value: 'b' }];
        const state = useListState({ items });
        const list = new List({ items, state });
        paint(list);
        list.destroy();
        state.selectNext();
        expect(list.selectedIndex).toBe(0);
    });
});
