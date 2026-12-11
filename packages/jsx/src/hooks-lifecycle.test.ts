import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { timerPoolUnsubscribeAll } from '@termuijs/motion';
import {
    createFiber, setCurrentFiber, clearCurrentFiber, currentFiber,
    useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useReducer,
    useImperativeHandle, useKeymap, useInterval, useAsync, useId, useMotion, useInsertBefore,
    runEffects, runLayoutEffects, destroyFiber, scheduleRender, flushPendingUpdates,
    setRequestRender, getRequestRender, setInsertBefore, registerCleanup, resetHooksGlobals,
    collectInputHandlers, type Fiber,
} from './hooks.js';

/** Minimal component harness: re-runs `body` against one persistent fiber. */
function harness<T>(body: () => T) {
    const fiber = createFiber();
    let last!: T;
    const render = () => {
        setCurrentFiber(fiber);
        try {
            last = body();
        } finally {
            clearCurrentFiber();
        }
        return last;
    };
    render();
    return { fiber, render, get value() { return last; } };
}

const key = (k: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean }> = {}) =>
    ({ key: k, ctrl: false, alt: false, shift: false, raw: Buffer.alloc(0), ...mods }) as any;

describe('hook guards', () => {
    afterEach(() => clearCurrentFiber());
    it('throws a helpful error when a hook runs outside a component', () => {
        expect(() => useState(1)).toThrow(/inside a functional component/);
        expect(() => currentFiber()).toThrow();
        expect(() => useMotion()).toThrow();
    });
});

describe('useState', () => {
    beforeEach(() => setRequestRender(() => {}));
    afterEach(() => { resetHooksGlobals(); clearCurrentFiber(); });

    it('lazy initializer runs once; updater functions get the previous value', () => {
        const init = vi.fn(() => 5);
        const h = harness(() => useState(init));
        h.render();
        expect(init).toHaveBeenCalledTimes(1);
        h.value[1](v => v + 1);
        h.render();
        expect(h.value[0]).toBe(6);
    });

    it('Object.is-equal updates do not dirty the fiber', () => {
        const h = harness(() => useState(1));
        h.fiber.isDirty = false;
        h.value[1](1);
        expect(h.fiber.isDirty).toBe(false);
        h.value[1](NaN);
        h.fiber.isDirty = false;
        h.render();
        h.value[1](NaN);
        expect(h.fiber.isDirty).toBe(false);
    });
});

describe('scheduling', () => {
    afterEach(() => { resetHooksGlobals(); clearCurrentFiber(); });

    it('batches many setState calls into one targeted render request', async () => {
        const spy = vi.fn();
        setRequestRender(spy);
        const h = harness(() => useState(0));
        h.value[1](1);
        h.value[1](2);
        h.value[1](3);
        expect(spy).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(spy).toHaveBeenCalledTimes(1);
        const dirty = spy.mock.calls[0][0] as Set<Fiber>;
        expect(dirty.has(h.fiber)).toBe(true);
    });

    it('scheduleRender() without a fiber asks for a full render (undefined dirty set)', async () => {
        const spy = vi.fn();
        setRequestRender(spy);
        scheduleRender();
        await Promise.resolve();
        expect(spy).toHaveBeenCalledWith(undefined);
    });

    it('keeps pending work until a renderer is installed', async () => {
        const f = createFiber();
        scheduleRender(f);
        await Promise.resolve();
        const spy = vi.fn();
        setRequestRender(spy);
        flushPendingUpdates();
        expect(spy).toHaveBeenCalledTimes(1);
        expect((spy.mock.calls[0][0] as Set<Fiber>).has(f)).toBe(true);
    });

    it('flushPendingUpdates is a no-op when nothing is pending', () => {
        const spy = vi.fn();
        setRequestRender(spy);
        flushPendingUpdates();
        expect(spy).not.toHaveBeenCalled();
    });

    it('get/setRequestRender round-trips and resetHooksGlobals clears it', () => {
        const fn = () => {};
        setRequestRender(fn);
        expect(getRequestRender()).toBe(fn);
        resetHooksGlobals();
        expect(getRequestRender()).toBeNull();
    });

    it('resetHooksGlobals runs registered cleanups once and tolerates throwing ones', () => {
        const a = vi.fn();
        const b = vi.fn(() => { throw new Error('x'); });
        const c = vi.fn();
        registerCleanup(a);
        registerCleanup(b);
        const unregister = registerCleanup(c);
        unregister();
        unregister(); // idempotent
        resetHooksGlobals();
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(1);
        expect(c).not.toHaveBeenCalled();
        resetHooksGlobals();
        expect(a).toHaveBeenCalledTimes(1);
    });
});

describe('useEffect / useLayoutEffect', () => {
    beforeEach(() => setRequestRender(() => {}));
    afterEach(() => { resetHooksGlobals(); clearCurrentFiber(); });

    it('re-runs only when deps change, running the previous cleanup first', () => {
        const log: string[] = [];
        let dep = 1;
        const h = harness(() => useEffect(() => { log.push(`run${dep}`); return () => log.push(`clean${dep}`); }, [dep]));
        runEffects(h.fiber);
        h.render();
        runEffects(h.fiber);
        expect(log).toEqual(['run1']);
        dep = 2;
        h.render();
        runEffects(h.fiber);
        expect(log).toEqual(['run1', 'clean2', 'run2']); // cleanup closes over the latest render's dep
    });

    it('without deps it runs after every render', () => {
        const fn = vi.fn();
        const h = harness(() => useEffect(fn));
        runEffects(h.fiber);
        h.render();
        runEffects(h.fiber);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('a changed deps length counts as a change', () => {
        const fn = vi.fn();
        let deps: unknown[] = [1];
        const h = harness(() => useEffect(fn, deps));
        runEffects(h.fiber);
        deps = [1, 2];
        h.render();
        runEffects(h.fiber);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('a throwing effect is logged and not retried until deps change', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const h = harness(() => useEffect(() => { throw new Error('boom'); }, []));
        runEffects(h.fiber);
        runEffects(h.fiber);
        expect(err).toHaveBeenCalledTimes(1);
        err.mockRestore();
    });

    it('useLayoutEffect mirrors effect semantics and is run by runLayoutEffects only', () => {
        const log: string[] = [];
        let dep = 1;
        const h = harness(() => {
            useLayoutEffect(() => { log.push(`l${dep}`); return () => log.push(`c${dep}`); }, [dep]);
            useEffect(() => { log.push('e'); }, []);
        });
        runLayoutEffects(h.fiber);
        expect(log).toEqual(['l1']);
        dep = 2;
        h.render();
        runLayoutEffects(h.fiber);
        expect(log).toEqual(['l1', 'c2', 'l2']);
        runEffects(h.fiber);
        expect(log.at(-1)).toBe('e');
    });

    it('useLayoutEffect without deps re-runs each render; errors are logged', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        let n = 0;
        const h = harness(() => useLayoutEffect(() => { n++; if (n === 2) throw new Error('bad'); }));
        runLayoutEffects(h.fiber);
        h.render();
        runLayoutEffects(h.fiber);
        expect(n).toBe(2);
        expect(err).toHaveBeenCalledTimes(1);
        err.mockRestore();
    });

    it('destroyFiber runs effect and layout cleanups, swallowing their errors', () => {
        const a = vi.fn();
        const h = harness(() => {
            useEffect(() => () => { a(); throw new Error('ignored'); }, []);
            useLayoutEffect(() => a, []);
        });
        runEffects(h.fiber);
        runLayoutEffects(h.fiber);
        expect(() => destroyFiber(h.fiber)).not.toThrow();
        expect(a).toHaveBeenCalledTimes(2);
        expect(h.fiber.hooks).toEqual([]);
    });

    it('useInsertBefore registers the line through the renderer and removes it on change', () => {
        const removers: Array<ReturnType<typeof vi.fn>> = [];
        const insert = vi.fn(() => { const r = vi.fn(); removers.push(r); return r; });
        setInsertBefore(insert);
        let line = 'one';
        const h = harness(() => useInsertBefore(line));
        runEffects(h.fiber);
        line = 'two';
        h.render();
        runEffects(h.fiber);
        expect(insert.mock.calls.map(c => c[0])).toEqual(['one', 'two']);
        expect(removers[0]).toHaveBeenCalled();
        setInsertBefore(null);
    });
});

describe('memo-style hooks', () => {
    afterEach(() => { clearCurrentFiber(); });

    it('useMemo recomputes only on dep changes', () => {
        const factory = vi.fn((n: number) => n * 2);
        let dep = 1;
        const h = harness(() => useMemo(() => factory(dep), [dep]));
        h.render();
        expect(factory).toHaveBeenCalledTimes(1);
        dep = 2;
        h.render();
        expect(factory).toHaveBeenCalledTimes(2);
        expect(h.value).toBe(4);
    });

    it('useCallback keeps identity across equal deps', () => {
        let dep = 1;
        const h = harness(() => useCallback(() => dep, [dep]));
        const first = h.value;
        h.render();
        expect(h.value).toBe(first);
        dep = 2;
        h.render();
        expect(h.value).not.toBe(first);
    });

    it('useRef persists a mutable box', () => {
        const h = harness(() => useRef(0));
        h.value.current = 9;
        h.render();
        expect(h.value.current).toBe(9);
    });

    it('useImperativeHandle assigns the handle, ignoring a missing ref', () => {
        const ref = { current: null as null | { n: number } };
        harness(() => useImperativeHandle(ref, () => ({ n: 1 }), []));
        expect(ref.current).toEqual({ n: 1 });
        expect(() => harness(() => useImperativeHandle(null, () => ({ n: 1 }), []))).not.toThrow();
        expect(() => harness(() => useImperativeHandle(undefined, () => ({ n: 1 }), []))).not.toThrow();
    });

    it('useId is stable per component and unique across components', () => {
        const a = harness(() => useId());
        const b = harness(() => useId());
        const first = a.value;
        a.render();
        expect(a.value).toBe(first);
        expect(b.value).not.toBe(first);
    });

    it('useMotion reports reduced motion from caps without consuming a hook slot', () => {
        const h = harness(() => useMotion());
        expect(typeof h.value.reduced).toBe('boolean');
        expect(h.fiber.hooks).toHaveLength(0);
    });
});

describe('useReducer', () => {
    beforeEach(() => setRequestRender(() => {}));
    afterEach(() => { resetHooksGlobals(); clearCurrentFiber(); });

    it('dispatch applies the reducer and ignores no-op results', () => {
        const reducer = (s: number, a: 'inc' | 'noop') => (a === 'inc' ? s + 1 : s);
        const h = harness(() => useReducer(reducer, 0));
        h.fiber.isDirty = false;
        h.value[1]('noop');
        expect(h.fiber.isDirty).toBe(false);
        h.value[1]('inc');
        h.render();
        expect(h.value[0]).toBe(1);
        expect(h.fiber.isDirty).toBe(true);
    });
});

describe('useKeymap', () => {
    afterEach(() => { clearCurrentFiber(); vi.restoreAllMocks(); });

    it('fires the matching binding and requires exact modifier equality', () => {
        const plain = vi.fn();
        const ctrl = vi.fn();
        const h = harness(() => useKeymap([
            { key: 's', action: plain },
            { key: 's', ctrl: true, action: ctrl },
        ]));
        h.fiber.onInput!(key('s'));
        h.fiber.onInput!(key('s', { ctrl: true }));
        h.fiber.onInput!(key('s', { alt: true }));
        h.fiber.onInput!(key('s', { shift: true }));
        expect(plain).toHaveBeenCalledTimes(1);
        expect(ctrl).toHaveBeenCalledTimes(1);
    });

    it('chains unhandled keys to an earlier useKeymap/handler in the same component', () => {
        const first = vi.fn();
        const second = vi.fn();
        const h = harness(() => {
            useKeymap([{ key: 'a', action: first }]);
            useKeymap([{ key: 'b', action: second }]);
        });
        h.fiber.onInput!(key('a'));
        h.fiber.onInput!(key('b'));
        h.fiber.onInput!(key('c'));
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('uses the latest bindings after a re-render (no stale closures)', () => {
        let n = 0;
        const h = harness(() => { const v = n; useKeymap([{ key: 'x', action: () => { n = v + 10; } }]); });
        n = 1;
        h.render();
        h.fiber.onInput!(key('x'));
        expect(n).toBe(11);
    });

    it('warns about duplicates inside one call and across calls in one render', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        harness(() => useKeymap([{ key: 'a', action() {} }, { key: 'a', action() {} }]));
        expect(warn.mock.calls[0][0]).toMatch(/more than once in the same useKeymap call/);
        warn.mockClear();
        harness(() => {
            useKeymap([{ key: 'z', action() {} }]);
            useKeymap([{ key: 'z', action() {} }]);
        });
        expect(warn.mock.calls[0][0]).toMatch(/same component/);
    });

    it('does not warn for the same key with different modifiers', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        harness(() => useKeymap([{ key: 'a', action() {} }, { key: 'a', shift: true, action() {} }]));
        expect(warn).not.toHaveBeenCalled();
    });

    it('collectInputHandlers gathers handlers from the fiber tree', () => {
        const parent = createFiber();
        const child = createFiber(parent);
        const grand = createFiber(child);
        parent.onInput = () => {};
        grand.onInput = () => {};
        parent.childFibers = new Map([['0:C', { fiber: child, component: () => null as any }]]);
        child.childFibers = new Map([['0:D', { fiber: grand, component: () => null as any }]]);
        expect(collectInputHandlers(parent)).toHaveLength(2);
        expect(collectInputHandlers(createFiber())).toEqual([]);
    });
});

describe('useInterval', () => {
    beforeEach(() => { vi.useFakeTimers(); setRequestRender(() => {}); timerPoolUnsubscribeAll(); });
    afterEach(() => { timerPoolUnsubscribeAll(); resetHooksGlobals(); vi.useRealTimers(); clearCurrentFiber(); });

    it('moves to the new rate when delayMs changes and always calls the latest callback', () => {
        const calls: string[] = [];
        let delay = 100;
        let tag = 'a';
        const h = harness(() => { const t = tag; useInterval(() => calls.push(t), delay); });
        vi.advanceTimersByTime(100);
        tag = 'b';
        delay = 300;
        h.render();
        vi.advanceTimersByTime(300);
        expect(calls[0]).toBe('a');
        expect(calls.at(-1)).toBe('b');
        const before = calls.length;
        vi.advanceTimersByTime(100);
        expect(calls.length).toBe(before); // old 100ms cadence is gone
        destroyFiber(h.fiber);
        vi.advanceTimersByTime(1000);
        expect(calls.length).toBe(before);
    });
});

describe('useAsync', () => {
    beforeEach(() => setRequestRender(() => {}));
    afterEach(() => { resetHooksGlobals(); clearCurrentFiber(); });

    function mount(fn: () => Promise<any>, deps: any[] = []) {
        let currentFn = fn;
        const h = harness(() => useAsync(() => currentFn(), deps));
        runEffects(h.fiber);
        const settle = async () => { await Promise.resolve(); await Promise.resolve(); flushPendingUpdates(); h.render(); };
        return { h, settle, setFn: (f: () => Promise<any>) => { currentFn = f; } };
    }

    it('starts loading, then exposes data', async () => {
        const { h, settle } = mount(() => Promise.resolve('ok'));
        h.render();
        expect(h.value).toMatchObject({ loading: true, data: null, error: null });
        await settle();
        expect(h.value).toMatchObject({ loading: false, data: 'ok', error: null });
    });

    it('wraps non-Error rejections in an Error', async () => {
        const { h, settle } = mount(() => Promise.reject('plain string'));
        await settle();
        expect(h.value.error).toBeInstanceOf(Error);
        expect(h.value.error!.message).toBe('plain string');
        expect(h.value.loading).toBe(false);
    });

    it('keeps Error instances as is', async () => {
        const e = new Error('real');
        const { h, settle } = mount(() => Promise.reject(e));
        await settle();
        expect(h.value.error).toBe(e);
    });

    it('ignores a stale response that resolves after a newer refetch', async () => {
        let resolveOld!: (v: string) => void;
        const calls: Array<(v: string) => void> = [];
        const fn = () => new Promise<string>(res => { calls.push(res); });
        const { h, settle } = mount(fn);
        resolveOld = calls[0];
        h.value.refetch();
        calls[1]('new');
        await settle();
        resolveOld('old');
        await settle();
        expect(h.value.data).toBe('new');
    });

    it('refetch clears a previous error and re-enters loading', async () => {
        let fail = true;
        const { h, settle } = mount(() => (fail ? Promise.reject(new Error('e')) : Promise.resolve(1)));
        await settle();
        expect(h.value.error).not.toBeNull();
        fail = false;
        h.value.refetch();
        h.render();
        flushPendingUpdates();
        h.render();
        expect(h.value.error).toBeNull();
        expect(h.value.loading).toBe(true);
        await settle();
        expect(h.value.data).toBe(1);
    });
});
