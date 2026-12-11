import { describe, it, expect, vi } from 'vitest';

const handlers = new Map<string, Set<(...a: any[]) => void>>();

vi.mock('@termuijs/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@termuijs/core')>();
    class FakeApp {
        terminal = { cols: 80, rows: 24, onCleanup: () => {} };
        events = {
            on: (name: string, fn: (...a: any[]) => void) => {
                if (!handlers.has(name)) handlers.set(name, new Set());
                handlers.get(name)!.add(fn);
                return () => handlers.get(name)!.delete(fn);
            },
        };
        constructor(public root: unknown) {}
        requestRender() {}
        insertBefore() {}
        mount() { return new Promise<number>(() => {}); }
        unmount() {}
        exit() {}
    }
    return { ...orig, App: FakeApp };
});

import { render } from './render.js';
import { createElement } from './createElement.js';
import { useTerminalSize } from './hooks/useTerminalSize.js';
import { Text } from '@termuijs/widgets';

describe('render() app context', () => {
    it('useTerminalSize subscribes to resize during the first render', () => {
        function Comp() {
            const { cols } = useTerminalSize();
            return new Text(`cols:${cols}`) as any;
        }
        void render(createElement(Comp, {}));
        expect(handlers.get('resize')?.size ?? 0).toBe(1);
    });
});
