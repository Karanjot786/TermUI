import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { App, Screen } from '@termuijs/core';
import { Widget } from '@termuijs/widgets';
import { Select } from './Select.js';

class Root extends Widget {
    protected _renderSelf(_screen: Screen): void {}
}

describe('Select through the App key dispatch path', () => {
    it('reacts to real key input when focused', async () => {
        const stdin: any = Object.assign(new EventEmitter(), {
            isTTY: true, isRaw: false, setRawMode() {}, resume() {}, pause() {},
        });
        const stdout: any = {
            columns: 20, rows: 6, isTTY: true, write: () => true, on() {}, off() {}, once() {},
        };
        const onSelect = vi.fn();
        const select = new Select(
            [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }],
            { onSelect },
        );
        const root = new Root();
        root.addChild(select);
        const app = new App(root, {
            forceFallback: false, skipFallback: true, screenMode: 'main', stdout, stdin,
        } as any);
        app.focus.register({ id: select.id, tabIndex: 0, focusable: true });

        const mounted = app.mount();
        await new Promise(r => setImmediate(r));

        stdin.emit('data', Buffer.from('\x1b[B')); // down: opens
        expect(select.isOpen).toBe(true);
        stdin.emit('data', Buffer.from('\x1b[B')); // down: moves to B
        stdin.emit('data', Buffer.from('\r')); // enter: confirms
        // The input parser may briefly buffer keys before emitting them.
        await new Promise(r => setTimeout(r, 30));
        expect(onSelect).toHaveBeenCalledWith({ label: 'B', value: 'b' }, 1);
        expect(select.isOpen).toBe(false);

        app.exit(0);
        await mounted.catch(() => {});
    });
});
