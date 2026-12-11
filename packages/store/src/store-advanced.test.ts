import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, batch, type Middleware } from './store.js';

const flush = () => new Promise<void>(r => setTimeout(r, 0));

describe('createStore middleware', () => {
    it('lets middleware transform the update before it is applied', () => {
        const clamp: Middleware<{ n: number }> = (_prev, update, next) => {
            next({ ...update, n: Math.min(update.n ?? 0, 10) });
        };
        const s = createStore({ n: 0 }, { middleware: [clamp] });
        s.setState({ n: 99 });
        expect(s.getState().n).toBe(10);
    });

    it('a middleware that never calls next blocks the update and listeners', () => {
        const block: Middleware<{ n: number }> = () => { /* swallow */ };
        const s = createStore({ n: 1 }, { middleware: [block] });
        const l = vi.fn();
        s.subscribe(l);
        s.setState({ n: 2 });
        expect(s.getState().n).toBe(1);
        expect(l).not.toHaveBeenCalled();
    });

    it('runs middlewares in order and passes the previous state', () => {
        const order: string[] = [];
        const seen: number[] = [];
        const a: Middleware<{ n: number }> = (prev, u, next) => { order.push('a'); seen.push(prev.n); next(u); };
        const b: Middleware<{ n: number }> = (prev, u, next) => { order.push('b'); seen.push(prev.n); next({ n: (u.n ?? 0) + 1 }); };
        const s = createStore({ n: 5 }, { middleware: [a, b] });
        s.setState({ n: 7 });
        expect(order).toEqual(['a', 'b']);
        expect(seen).toEqual([5, 5]);
        expect(s.getState().n).toBe(8);
    });

    it('throws when next() is called twice by the same middleware', () => {
        const twice: Middleware<{ n: number }> = (_p, u, next) => { next(u); next(u); };
        const s = createStore({ n: 0 }, { middleware: [twice] });
        expect(() => s.setState({ n: 1 })).toThrow('next() called multiple times');
    });

    it('function updaters go through middleware too', () => {
        const log: Array<Partial<{ n: number }>> = [];
        const spy: Middleware<{ n: number }> = (_p, u, next) => { log.push(u); next(u); };
        const s = createStore({ n: 1 }, { middleware: [spy] });
        s.setState(st => ({ n: st.n + 1 }));
        expect(log).toEqual([{ n: 2 }]);
        expect(s.getState().n).toBe(2);
    });
});

describe('setState semantics', () => {
    it('does not notify when the value is unchanged (Object.is)', () => {
        const s = createStore({ n: 1, o: { a: 1 } });
        const l = vi.fn();
        s.subscribe(l);
        s.setState({ n: 1 });
        s.setState({ o: s.getState().o });
        expect(l).not.toHaveBeenCalled();
    });

    it('treats NaN to NaN as unchanged and 0 to -0 as changed', () => {
        const s = createStore({ n: NaN });
        const l = vi.fn();
        s.subscribe(l);
        s.setState({ n: NaN });
        expect(l).not.toHaveBeenCalled();
        s.setState({ n: 0 });
        s.setState({ n: -0 });
        expect(l).toHaveBeenCalledTimes(2);
    });

    it('passes (state, prevState) to listeners', () => {
        const s = createStore({ n: 1 });
        const l = vi.fn();
        s.subscribe(l);
        s.setState({ n: 2 });
        expect(l).toHaveBeenCalledWith({ n: 2 }, { n: 1 });
    });

    it('supports a creator that uses get() inside actions', () => {
        const s = createStore<{ n: number; inc(): void; double(): number }>((set, get) => ({
            n: 2,
            inc: () => set(st => ({ n: st.n + 1 })),
            double: () => get().n * 2,
        }));
        s.getState().inc();
        expect(s.getState().double()).toBe(6);
    });
});

describe('subscribeOnce', () => {
    it('fires once and unsubscribes', () => {
        const s = createStore({ n: 0 });
        const l = vi.fn();
        s.subscribeOnce(l);
        s.setState({ n: 1 });
        s.setState({ n: 2 });
        expect(l).toHaveBeenCalledTimes(1);
    });

    it('the returned unsubscribe before any change prevents the call', () => {
        const s = createStore({ n: 0 });
        const l = vi.fn();
        const off = s.subscribeOnce(l);
        off();
        s.setState({ n: 1 });
        expect(l).not.toHaveBeenCalled();
        off(); // idempotent
    });

    it('re-arms itself when the listener throws, and rethrows to the caller', () => {
        const s = createStore({ n: 0 });
        let calls = 0;
        s.subscribeOnce(() => {
            calls++;
            if (calls === 1) throw new Error('boom');
        });
        expect(() => s.setState({ n: 1 })).toThrow('boom');
        s.setState({ n: 2 });
        expect(calls).toBe(2);
        s.setState({ n: 3 });
        expect(calls).toBe(2);
    });
});

describe('destroy', () => {
    it('removes all listeners', () => {
        const s = createStore({ n: 0 });
        const l = vi.fn();
        s.subscribe(l);
        s.destroy();
        s.setState({ n: 1 });
        expect(l).not.toHaveBeenCalled();
    });

    it('drops a pending batch commit for the store', async () => {
        const s = createStore({ n: 0 });
        batch(() => s.setState({ n: 5 }));
        s.destroy();
        await flush();
        expect(s.getState().n).toBe(0);
    });
});

describe('computed', () => {
    it('notifies only when the derived value changes and stops after dispose', () => {
        const s = createStore({ a: 1, b: 1 });
        const c = s.computed(st => st.a > 1);
        const l = vi.fn();
        c.subscribe(l);
        s.setState({ b: 2 });
        expect(l).not.toHaveBeenCalled();
        s.setState({ a: 2 });
        expect(l).toHaveBeenCalledWith(true);
        expect(c.get()).toBe(true);
        c.dispose();
        s.setState({ a: 0 });
        expect(c.get()).toBe(true);
        expect(l).toHaveBeenCalledTimes(1);
    });

    it('computed unsubscribe stops one listener only', () => {
        const s = createStore({ a: 1 });
        const c = s.computed(st => st.a);
        const l1 = vi.fn();
        const l2 = vi.fn();
        const off1 = c.subscribe(l1);
        c.subscribe(l2);
        off1();
        s.setState({ a: 2 });
        expect(l1).not.toHaveBeenCalled();
        expect(l2).toHaveBeenCalledWith(2);
    });
});

describe('batch', () => {
    it('coalesces listener calls into one microtask notification', async () => {
        const s = createStore({ x: 0, y: 0 });
        const l = vi.fn();
        s.subscribe(l);
        batch(() => {
            s.setState({ x: 1 });
            s.setState({ y: 2 });
        });
        expect(l).not.toHaveBeenCalled();
        expect(s.getState()).toEqual({ x: 1, y: 2 }); // pending state is visible
        await flush();
        expect(l).toHaveBeenCalledTimes(1);
        expect(l.mock.calls[0][0]).toEqual({ x: 1, y: 2 });
        expect(l.mock.calls[0][1]).toEqual({ x: 0, y: 0 });
    });

    it('function updaters inside a batch see pending changes', async () => {
        const s = createStore({ n: 0 });
        batch(() => {
            s.setState(st => ({ n: st.n + 1 }));
            s.setState(st => ({ n: st.n + 1 }));
        });
        await flush();
        expect(s.getState().n).toBe(2);
    });

    it('mutate inside a batch is deferred and merged', async () => {
        const s = createStore({ list: [1], n: 0 });
        const l = vi.fn();
        s.subscribe(l);
        batch(() => {
            s.mutate(d => { d.list.push(2); });
            s.mutate(d => { d.n = 3; });
            s.mutate(() => { /* no-op: no change */ });
        });
        expect(l).not.toHaveBeenCalled();
        await flush();
        expect(s.getState()).toEqual({ list: [1, 2], n: 3 });
        expect(l).toHaveBeenCalledTimes(1);
    });

    it('returns the callback result and supports nesting', async () => {
        const s = createStore({ n: 0 });
        const l = vi.fn();
        s.subscribe(l);
        const out = batch(() => {
            batch(() => s.setState({ n: 1 }));
            s.setState({ n: 2 });
            return 'ok';
        });
        expect(out).toBe('ok');
        await flush();
        expect(l).toHaveBeenCalledTimes(1);
        expect(s.getState().n).toBe(2);
    });

    it('a throwing batch discards its own changes and rethrows', async () => {
        const s = createStore({ n: 0 });
        const l = vi.fn();
        s.subscribe(l);
        expect(() => batch(() => {
            s.setState({ n: 9 });
            throw new Error('nope');
        })).toThrow('nope');
        await flush();
        expect(s.getState().n).toBe(0);
        expect(l).not.toHaveBeenCalled();
    });

    it('a throwing batch keeps earlier completed batches pending', async () => {
        const s = createStore({ a: 0, b: 0 });
        batch(() => s.setState({ a: 1 }));
        expect(() => batch(() => {
            s.setState({ b: 2 });
            throw new Error('x');
        })).toThrow('x');
        await flush();
        expect(s.getState()).toEqual({ a: 1, b: 0 });
    });

    it('rolls back to the previous state when a listener throws during the commit', async () => {
        const s = createStore({ n: 0 });
        const errors: unknown[] = [];
        const handler = (e: unknown) => { errors.push(e); };
        process.once('uncaughtException', handler);
        s.subscribe(() => { throw new Error('listener failed'); });
        batch(() => s.setState({ n: 1 }));
        await flush();
        process.off('uncaughtException', handler);
        expect(s.getState().n).toBe(0);
    });
});

describe('reset and getInitialState', () => {
    it('restores nested, cyclic and exotic initial values', () => {
        const cyc: any = { name: 'c' };
        cyc.self = cyc;
        const s = createStore({
            d: new Date(1000),
            re: /ab+/gi,
            m: new Map([['k', { v: 1 }]]),
            st: new Set([1, 2]),
            buf: new Uint8Array([1, 2]).buffer,
            arr: [{ a: 1 }],
            cyc,
        });
        s.setState({ d: new Date(5), re: /x/, m: new Map(), st: new Set(), arr: [] });
        s.reset();
        const st = s.getState();
        expect(st.d.getTime()).toBe(1000);
        expect(st.re.source).toBe('ab+');
        expect(st.re.flags).toBe('gi');
        expect(st.m.get('k')).toEqual({ v: 1 });
        expect([...st.st]).toEqual([1, 2]);
        expect(new Uint8Array(st.buf)[1]).toBe(2);
        expect(st.arr).toEqual([{ a: 1 }]);
    });

    it('getInitialState returns an independent copy and omits functions', () => {
        const s = createStore({ n: 1, inc: () => {}, nested: { x: 1 } });
        const a = s.getInitialState();
        expect('inc' in a).toBe(false);
        (a.nested as any).x = 99;
        expect(s.getInitialState().nested.x).toBe(1);
    });
});

describe('useStore without the JSX layer', () => {
    it('throws a clear error when hooks are not published', () => {
        const g = globalThis as any;
        const saved = g.__termuijs_hooks;
        delete g.__termuijs_hooks;
        try {
            const s = createStore({ n: 0 });
            expect(() => s()).toThrow(/inside a @termuijs\/jsx component/);
        } finally {
            if (saved) g.__termuijs_hooks = saved;
        }
    });
});

describe('persist', () => {
    let dir: string;
    let prevXdg: string | undefined;
    let prevPlatform: PropertyDescriptor | undefined;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'termui-store-'));
        prevXdg = process.env.XDG_CONFIG_HOME;
        process.env.XDG_CONFIG_HOME = dir;
        prevPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
        if (prevPlatform) Object.defineProperty(process, 'platform', prevPlatform);
        if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = prevXdg;
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    const file = (name: string) => join(dir, 'termuijs-stores', name);

    it('rejects keys with path separators or odd characters', () => {
        expect(() => createStore({ n: 0 }, { persist: { key: '../evil' } })).toThrow(/Persist key/);
        expect(() => createStore({ n: 0 }, { persist: { key: 'a b' } })).toThrow(/Persist key/);
    });

    it('rejects file paths that escape the persist directory', () => {
        expect(() => createStore({ n: 0 }, { persist: { file: '../escape.json' } })).toThrow(/must be within/);
        expect(() => createStore({ n: 0 }, { persist: { file: '/etc/passwd' } })).toThrow(/must be within/);
    });

    it('writes state (without functions) after the debounce and rehydrates it', () => {
        const a = createStore({ n: 1, f: () => 1 }, { persist: { key: 'k1', debounceMs: 50 } });
        a.setState({ n: 2 });
        a.setState({ n: 3 });
        expect(existsSync(file('k1.json'))).toBe(false);
        vi.advanceTimersByTime(60);
        expect(JSON.parse(readFileSync(file('k1.json'), 'utf8'))).toEqual({ n: 3 });

        const b = createStore({ n: 0 }, { persist: { key: 'k1' } });
        expect(b.getState().n).toBe(3);
        // reset goes back to the pre-hydration initial value
        b.reset();
        expect(b.getState().n).toBe(0);
    });

    it('accepts a relative file name inside the persist directory', () => {
        const s = createStore({ n: 0 }, { persist: { file: 'sub/dir/state.json', debounceMs: 1 } });
        s.setState({ n: 4 });
        vi.advanceTimersByTime(5);
        expect(JSON.parse(readFileSync(file('sub/dir/state.json'), 'utf8'))).toEqual({ n: 4 });
    });

    it('ignores a corrupt persisted file and keeps defaults', () => {
        mkdirSync(join(dir, 'termuijs-stores'), { recursive: true });
        writeFileSync(file('bad.json'), '{not json');
        const s = createStore({ n: 7 }, { persist: { key: 'bad' } });
        expect(s.getState().n).toBe(7);
    });

    it('destroy cancels a pending write', () => {
        const s = createStore({ n: 0 }, { persist: { key: 'cancel', debounceMs: 50 } });
        s.setState({ n: 1 });
        s.destroy();
        vi.advanceTimersByTime(100);
        expect(existsSync(file('cancel.json'))).toBe(false);
    });

    it('persists after mutate and after a batch commit', async () => {
        vi.useRealTimers();
        const s = createStore({ n: 0, list: [] as number[] }, { persist: { key: 'mut', debounceMs: 1 } });
        s.mutate(d => { d.list.push(1); });
        await new Promise(r => setTimeout(r, 30));
        expect(JSON.parse(readFileSync(file('mut.json'), 'utf8')).list).toEqual([1]);
        batch(() => s.setState({ n: 5 }));
        await new Promise(r => setTimeout(r, 30));
        expect(JSON.parse(readFileSync(file('mut.json'), 'utf8')).n).toBe(5);
    });

    it('warns instead of throwing when the write fails', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // Make the target a directory so writeFileSync fails with EISDIR.
        mkdirSync(file('dirfile.json'), { recursive: true });
        const s = createStore({ n: 0 }, { persist: { file: 'dirfile.json', debounceMs: 1 } });
        s.setState({ n: 1 });
        vi.advanceTimersByTime(5);
        expect(warn).toHaveBeenCalled();
    });
});
