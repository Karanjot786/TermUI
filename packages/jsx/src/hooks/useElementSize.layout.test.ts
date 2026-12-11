import { describe, it, expect, vi } from 'vitest';

interface DrivenRoot { getLayoutNode(): unknown; syncLayout(): void; render(s: unknown): void; clearDirty(): void }
let lastRoot: DrivenRoot | null = null;

vi.mock('@termuijs/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@termuijs/core')>();
    class FakeApp {
        terminal = { cols: 80, rows: 24, onCleanup: () => {} };
        events = { on: () => () => {} };
        constructor(root: DrivenRoot) { lastRoot = root; }
        requestRender() {}
        insertBefore() {}
        mount() { return new Promise<number>(() => {}); }
        unmount() {}
        exit() {}
    }
    return { ...orig, App: FakeApp };
});

import { Screen, computeLayout } from '@termuijs/core';
import { render } from '../render.js';
import { createElement } from '../createElement.js';
import { useElementSize } from './useElementSize.js';

/** Lay the tree out at cols x rows, let hook updates flush, and return the first screen row. */
async function layoutAndRead(cols: number, rows: number): Promise<string> {
    const root = lastRoot!;
    let screen = new Screen(cols, rows);
    // A few frames the way the App runs them: layout, paint, clear dirty flags, then let hook updates flush.
    for (let i = 0; i < 3; i++) {
        computeLayout(root.getLayoutNode() as Parameters<typeof computeLayout>[0], cols, rows);
        root.syncLayout();
        screen = new Screen(cols, rows);
        root.render(screen);
        root.clearDirty();
        await new Promise((r) => setTimeout(r, 0));
    }
    return screen.peekBack()[0].map((c) => c.char).join('').trim();
}

describe('useElementSize', () => {
    it('reports the laid-out size and follows later size changes', async () => {
        function Sized() {
            const [ref, { width, height }] = useElementSize();
            return createElement('box', { ref, width: '100%', height: '100%' }, createElement('text', null, `${width}x${height}`));
        }
        void render(createElement(Sized, {}));
        expect(await layoutAndRead(40, 10)).toBe('40x10');
        expect(await layoutAndRead(25, 6)).toBe('25x6');
    });
});
