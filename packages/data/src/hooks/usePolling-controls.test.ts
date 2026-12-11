import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@termuijs/testing';
import { createElement } from '@termuijs/jsx';
import { usePolling, type UsePollingOptions } from './usePolling.js';

let hook: ReturnType<typeof usePolling<any>>;

function Probe(props: { fn: () => Promise<any>; interval: number; options?: UsePollingOptions }) {
    hook = usePolling(props.fn, props.interval, [], props.options);
    return null;
}

const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('usePolling pause / resume / refresh', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('pause stops interval ticks; resume restarts them without remounting', async () => {
        let n = 0;
        const fn = vi.fn(async () => ++n);
        const { unmount } = render(createElement(Probe, { fn, interval: 1000 }));
        await flush();
        expect(fn).toHaveBeenCalledTimes(1);

        hook.pause();
        await flush();
        expect(hook.paused).toBe(true);
        await vi.advanceTimersByTimeAsync(3000);
        expect(fn).toHaveBeenCalledTimes(1);

        hook.resume();
        await flush();
        expect(hook.paused).toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(fn).toHaveBeenCalledTimes(2);
        expect(hook.data).toBe(2);
        unmount();
    });

    it('refresh fetches immediately even while paused', async () => {
        const fn = vi.fn(async () => 'v');
        render(createElement(Probe, { fn, interval: 1000 }));
        await flush();
        hook.pause();
        await flush();
        hook.refresh();
        await flush();
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('a failure after success keeps the previous data and surfaces the error; a later success clears it', async () => {
        let mode: 'ok' | 'fail' = 'ok';
        const fn = vi.fn(async () => {
            if (mode === 'fail') throw 'plain failure';
            return 'good';
        });
        render(createElement(Probe, { fn, interval: 1000 }));
        await flush();
        expect(hook.data).toBe('good');
        mode = 'fail';
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        expect(hook.data).toBe('good');
        expect(hook.error).toBeInstanceOf(Error);
        expect(hook.error!.message).toBe('plain failure');
        expect(hook.loading).toBe(false);
        mode = 'ok';
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        expect(hook.error).toBeNull();
    });
});

describe('usePolling adaptive mode', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('polls on the adaptive schedule instead of a fixed interval', async () => {
        const fn = vi.fn(async () => 'x');
        const { unmount } = render(createElement(Probe, { fn, interval: 99999, options: { adaptive: { baseInterval: 200 } } }));
        await flush();
        expect(fn).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(200);
        expect(fn).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(200);
        expect(fn).toHaveBeenCalledTimes(3);
        unmount();
        await vi.advanceTimersByTimeAsync(2000);
        expect(fn).toHaveBeenCalledTimes(3);
    });

    it('backs off after failures, widening the delay between later ticks', async () => {
        const fn = vi.fn(async () => { throw new Error('down'); });
        const { unmount } = render(createElement(Probe, {
            fn, interval: 1, options: { adaptive: { baseInterval: 100, maxInterval: 1600 } },
        }));
        await flush();
        expect(fn).toHaveBeenCalledTimes(1);
        // the first tick is scheduled before any failure is known (base delay)
        await vi.advanceTimersByTimeAsync(100);
        await flush();
        expect(fn).toHaveBeenCalledTimes(2);
        // after failures the controller's delay is >= 400ms, so 300ms later nothing has fired
        await vi.advanceTimersByTimeAsync(300);
        await flush();
        expect(fn).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(2000); // capped at maxInterval (1600ms)
        await flush();
        expect(fn.mock.calls.length).toBeGreaterThanOrEqual(3);
        unmount();
    });

    it('does not fetch on adaptive ticks while paused', async () => {
        const fn = vi.fn(async () => 'x');
        const { unmount } = render(createElement(Probe, { fn, interval: 1, options: { adaptive: { baseInterval: 100 } } }));
        await flush();
        hook.pause();
        await flush();
        await vi.advanceTimersByTimeAsync(1000);
        expect(fn).toHaveBeenCalledTimes(1);
        unmount();
    });

    it('a manual refresh during an in-flight adaptive request counts as skipped, not a second call', async () => {
        let release!: (v: string) => void;
        const fn = vi.fn(() => new Promise<string>(r => { release = r; }));
        const { unmount } = render(createElement(Probe, { fn, interval: 1, options: { adaptive: { baseInterval: 100 } } }));
        await flush();
        hook.refresh();
        expect(fn).toHaveBeenCalledTimes(1);
        release('done');
        await flush();
        expect(hook.data).toBe('done');
        unmount();
    });
});
