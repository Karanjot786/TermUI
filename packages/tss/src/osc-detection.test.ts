import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@termuijs/jsx', async () => {
    const actual = await vi.importActual<any>('../../jsx/src/index.js');
    const hooks = await vi.importActual<any>('../../jsx/src/hooks.js');
    return { ...actual, ...hooks };
});

import { detectTerminalBackground } from './auto-theme.js';
import { AutoThemeProvider } from './AutoThemeProvider.js';
import { defaultDark, defaultLight } from './tokens.js';
import * as jsxRuntime from '@termuijs/jsx';
import { caps } from '@termuijs/core';

const { createFiber, setCurrentFiber, clearCurrentFiber, runEffects, destroyFiber } = jsxRuntime as any;

const ENV = ['TERM_BACKGROUND', 'COLORFGBG', 'TERM_PROGRAM', 'ITERM_PROFILE'] as const;

interface FakeTty {
    setRawMode: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    restore: () => void;
}

/** Make process.stdin/stdout look like a TTY for the duration of a test. */
function fakeTty(opts: { raw?: boolean; setRawModeThrows?: boolean; writeThrows?: boolean } = {}): FakeTty {
    const saved = {
        inTTY: Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'),
        outTTY: Object.getOwnPropertyDescriptor(process.stdout, 'isTTY'),
        raw: Object.getOwnPropertyDescriptor(process.stdin, 'isRaw'),
        setRawMode: Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode'),
        write: Object.getOwnPropertyDescriptor(process.stdout, 'write'),
    };
    const setRawMode = vi.fn(() => {
        if (opts.setRawModeThrows) throw new Error('no raw mode');
        return process.stdin;
    });
    const write = vi.fn(() => {
        if (opts.writeThrows) throw new Error('EPIPE');
        return true;
    });
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdin, 'isRaw', { value: opts.raw ?? false, configurable: true, writable: true });
    Object.defineProperty(process.stdin, 'setRawMode', { value: setRawMode, configurable: true });
    Object.defineProperty(process.stdout, 'write', { value: write, configurable: true });
    return {
        setRawMode,
        write,
        restore: () => {
            const put = (o: object, k: string, d: PropertyDescriptor | undefined) => {
                if (d) Object.defineProperty(o, k, d);
                else delete (o as any)[k];
            };
            put(process.stdin, 'isTTY', saved.inTTY);
            put(process.stdout, 'isTTY', saved.outTTY);
            put(process.stdin, 'isRaw', saved.raw);
            put(process.stdin, 'setRawMode', saved.setRawMode);
            put(process.stdout, 'write', saved.write);
        },
    };
}

describe('detectTerminalBackground: OSC 11 query', () => {
    const savedEnv: Record<string, string | undefined> = {};
    let tty: FakeTty | undefined;

    beforeEach(() => {
        for (const k of ENV) {
            savedEnv[k] = process.env[k];
            delete process.env[k];
        }
        vi.useFakeTimers();
    });
    afterEach(() => {
        tty?.restore();
        tty = undefined;
        vi.useRealTimers();
        for (const k of ENV) {
            if (savedEnv[k] === undefined) delete process.env[k];
            else process.env[k] = savedEnv[k];
        }
        process.stdin.removeAllListeners('data');
    });

    it('returns unknown without a TTY or env hints', async () => {
        Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
        expect(await detectTerminalBackground()).toBe('unknown');
        delete (process.stdin as any).isTTY;
    });

    it('classifies a dark OSC 11 reply and cleans up', async () => {
        tty = fakeTty();
        const p = detectTerminalBackground();
        expect(tty.write).toHaveBeenCalledWith('\x1b]11;?\x1b\\');
        expect(tty.setRawMode).toHaveBeenCalledWith(true);
        process.stdin.emit('data', Buffer.from('\x1b]11;rgb:0000/0000/0000\x1b\\'));
        await expect(p).resolves.toBe('dark');
        expect(tty.setRawMode).toHaveBeenLastCalledWith(false);
        expect(process.stdin.listenerCount('data')).toBe(0);
    });

    it('classifies a light reply split over two chunks', async () => {
        tty = fakeTty();
        const p = detectTerminalBackground();
        process.stdin.emit('data', '\x1b]11;rgb:ff');
        process.stdin.emit('data', 'ff/ffff/ffff\x07');
        await expect(p).resolves.toBe('light');
    });

    it('does not turn raw mode off when it was already raw', async () => {
        tty = fakeTty({ raw: true });
        const p = detectTerminalBackground();
        process.stdin.emit('data', '\x1b]11;rgb:0000/0000/0000\x07');
        await p;
        expect(tty.setRawMode).not.toHaveBeenCalledWith(false);
    });

    it('ignores unrelated input and times out to unknown', async () => {
        tty = fakeTty();
        const p = detectTerminalBackground();
        process.stdin.emit('data', 'hello');
        vi.advanceTimersByTime(150);
        await expect(p).resolves.toBe('unknown');
        expect(process.stdin.listenerCount('data')).toBe(0);
    });

    it('resolves unknown when writing the query fails', async () => {
        tty = fakeTty({ writeThrows: true });
        await expect(detectTerminalBackground()).resolves.toBe('unknown');
    });
});

describe('AutoThemeProvider OSC detection', () => {
    let tty: FakeTty | undefined;
    const savedEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const k of ENV) {
            savedEnv[k] = process.env[k];
            delete process.env[k];
        }
    });
    afterEach(() => {
        tty?.restore();
        tty = undefined;
        for (const k of ENV) {
            if (savedEnv[k] === undefined) delete process.env[k];
            else process.env[k] = savedEnv[k];
        }
        vi.restoreAllMocks();
        clearCurrentFiber();
        process.stdin.removeAllListeners('data');
    });

    function mount() {
        const fiber = createFiber();
        const render = () => {
            setCurrentFiber(fiber);
            const v = AutoThemeProvider({});
            clearCurrentFiber();
            return v;
        };
        render();
        runEffects(fiber);
        return { fiber, render };
    }

    const tick = () => new Promise<void>(r => setTimeout(r, 0));

    it('falls back to env detection when the terminal never answers', async () => {
        vi.spyOn(caps, 'color', 'get').mockReturnValue(false);
        process.env.TERM_BACKGROUND = 'light';
        tty = fakeTty();
        const { fiber, render } = mount();
        await new Promise(r => setTimeout(r, 400)); // OSC query timeouts (120ms) elapse
        expect(render().props.value).toMatchObject({ Normal: { bg: defaultLight.bg } });
        destroyFiber(fiber);
    });

    it('re-detects on SIGWINCH', () => {
        vi.spyOn(caps, 'color', 'get').mockReturnValue(true);
        let handler: (() => void) | undefined;
        vi.spyOn(process, 'on').mockImplementation(((ev: string, fn: () => void) => {
            if (ev === 'SIGWINCH') handler = fn;
            return process;
        }) as any);
        vi.spyOn(process, 'off').mockImplementation((() => process) as any);
        process.env.TERM_BACKGROUND = 'dark';
        const { fiber, render } = mount();
        process.env.TERM_BACKGROUND = 'light';
        handler!();
        expect(render().props.value).toMatchObject({ Normal: { bg: defaultLight.bg } });
        destroyFiber(fiber);
    });

    it('wraps a single child or no child into an array', () => {
        const fiber = createFiber();
        setCurrentFiber(fiber);
        const child = { type: 'text', props: {}, children: [] } as any;
        expect(AutoThemeProvider({ children: child }).children).toEqual([child]);
        expect(AutoThemeProvider({}).children).toEqual([]);
        expect(AutoThemeProvider({ children: [child, child] }).children).toHaveLength(2);
        clearCurrentFiber();
        destroyFiber(fiber);
    });
});
