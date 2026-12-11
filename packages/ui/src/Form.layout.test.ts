import { describe, it, expect } from 'vitest';
import { Screen, computeLayout } from '@termuijs/core';
import { Box, Text } from '@termuijs/widgets';
import { Form } from './Form.js';

function draw(form: Form): string[] {
    const root = new Box({ flexDirection: 'column', padding: 1, gap: 1, width: '100%', height: '100%' } as any);
    root.addChild(new Text('Title'));
    root.addChild(form);
    const screen = new Screen(80, 24);
    computeLayout(root.getLayoutNode(), 80, 24);
    root.syncLayout();
    root.render(screen);
    return screen.back.map((r) => r.map((c) => c.char).join('').trimEnd());
}

describe('Form layout', () => {
    it('puts labels and inputs on their own rows, unclobbered when focused', () => {
        const form = new Form([
            { name: 'username', label: 'Username', type: 'text', required: true },
            { name: 'email', label: 'Email', type: 'text', required: true, placeholder: 'you@x.io' },
        ]);
        form.isFocused = true;
        const lines = draw(form);
        const i = lines.findIndex((l) => l.includes('Username *:'));
        expect(i).toBeGreaterThan(-1);
        expect(lines[i]).toBe(' Username *:');
        expect(lines[i + 1].trim().startsWith('❯')).toBe(true);
        expect(lines[i + 2]).toBe(' Email *:');
        expect(lines[i + 3]).toContain('you@x.io');
        expect(lines[i + 4].trim()).toBe('Submit');
        // no focus-ring corner glyphs scribbled over the fields
        expect(lines.join('\n')).not.toMatch(/[┌┐└┘]/);
    });
});
