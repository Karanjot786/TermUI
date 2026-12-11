// Wide / combining text must be measured in terminal columns, not code units.
import { describe, it, expect, vi } from 'vitest';
import { Screen, stringWidth } from '@termuijs/core';
import { CommandPalette } from './CommandPalette.js';
import { Divider } from './Divider.js';
import { EditablePrompt } from './EditablePrompt.js';
import { Form } from './Form.js';
import { KeyboardShortcuts } from './KeyboardShortcuts.js';
import { Listbar } from './Listbar.js';
import { MenuBar } from './MenuBar.js';

const WIDE = '表表表表'; // 4 chars, 8 columns

function draw(widget: { updateRect(r: any): void; render(s: Screen): void }, w: number, h: number) {
    const screen = new Screen(w + 10, h);
    const writes = vi.spyOn(screen, 'writeString');
    widget.updateRect({ x: 0, y: 0, width: w, height: h });
    widget.render(screen);
    return writes.mock.calls.map(c => ({ x: c[0] as number, y: c[1] as number, text: String(c[2]) }));
}

describe('ui wide text stays within column budget', () => {
    it('Divider title line is exactly the width', () => {
        const writes = draw(new Divider({ title: WIDE }), 20, 1);
        expect(stringWidth(writes[0].text)).toBe(20);
    });

    it('Form label and value are clipped to the width', () => {
        const form = new Form([{ name: 'n', label: WIDE, placeholder: WIDE } as any]);
        for (const w of draw(form, 6, 4).filter(w => w.y < 2)) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(6);
    });

    it('EditablePrompt message is clipped to the width', () => {
        const p = new EditablePrompt({ message: WIDE, choices: [{ type: 'text', name: 'a', message: WIDE }] });
        for (const w of draw(p, 6, 4)) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(6);
    });

    it('KeyboardShortcuts descriptions fit the column', () => {
        const ks = new KeyboardShortcuts([{ key: 'a', description: WIDE }], { columns: 1 });
        for (const w of draw(ks, 10, 4)) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(10);
    });

    it('Listbar advances by display width between items', () => {
        const lb = new Listbar([{ label: WIDE }, { label: 'b' }], {}, { separator: '|' });
        const writes = draw(lb, 40, 1);
        const second = writes.find(w => w.text === 'b')!;
        expect(second.x).toBe(stringWidth(WIDE) + stringWidth('|'));
    });

    it('MenuBar clips labels and positions the next menu by display width', () => {
        const mb = new MenuBar([{ label: WIDE, items: [] }, { label: 'b', items: [] }]);
        const writes = draw(mb, 40, 2);
        const second = writes.find(w => w.text.trim() === 'b')!;
        expect(second.x).toBe(stringWidth(`  ${WIDE}  `));
        const narrow = draw(new MenuBar([{ label: WIDE, items: [] }]), 6, 2);
        for (const w of narrow) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(6);
    });

    it('CommandPalette rows stay inside the box', () => {
        const cp = new CommandPalette([{ id: '1', label: WIDE + WIDE, shortcut: 'ctrl+k' }]);
        cp.show();
        for (const ch of WIDE) cp.insertChar(ch);
        const writes = draw(cp, 30, 12);
        expect(writes.length).toBeGreaterThan(0);
        for (const w of writes) expect(w.x + stringWidth(w.text)).toBeLessThanOrEqual(30);
    });
});
