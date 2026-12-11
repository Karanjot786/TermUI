import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { Terminal } from './Terminal.js';
import { ColorDepth } from '../style/Color.js';

function fakeStdout(over: Record<string, unknown> = {}) {
    const e = new EventEmitter();
    const out: any = Object.assign(e, {
        write: vi.fn(() => true),
        columns: 80,
        rows: 24,
    }, over);
    return out as NodeJS.WriteStream & { write: ReturnType<typeof vi.fn> };
}

function fakeStdin(over: Record<string, unknown> = {}) {
    const e = new EventEmitter();
    return Object.assign(e, {
        isTTY: true,
        isRaw: false,
        setRawMode: vi.fn(),
        resume: vi.fn(),
        pause: vi.fn(),
    }, over) as unknown as NodeJS.ReadStream & { setRawMode: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> };
}

const live: Terminal[] = [];
const make = (opts: ConstructorParameters<typeof Terminal>[0] = {}) => {
    const t = new Terminal(opts);
    live.push(t);
    return t;
};
afterEach(() => {
    for (const t of live.splice(0)) t.restore();
    vi.unstubAllEnvs();
});

describe('Terminal sizing and capabilities', () => {
    it('falls back to 80x24 when the stream has no size', () => {
        const t = make({ stdout: fakeStdout({ columns: undefined, rows: undefined }), stdin: fakeStdin() });
        expect([t.cols, t.rows]).toEqual([80, 24]);
    });

    it('uses an explicit colorDepth over detection', () => {
        const t = make({ stdout: fakeStdout(), stdin: fakeStdin(), colorDepth: ColorDepth.Ansi256 });
        expect(t.colorDepth).toBe(ColorDepth.Ansi256);
    });

    it('isInteractive requires a TTY and no CI', () => {
        vi.stubEnv('CI', '');
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin() }).isInteractive()).toBe(true);
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin({ isTTY: false }) }).isInteractive()).toBe(false);
        vi.stubEnv('CI', 'true');
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin() }).isInteractive()).toBe(false);
    });

    it('supportsRawMode needs a TTY with setRawMode', () => {
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin() }).supportsRawMode()).toBe(true);
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin({ isTTY: false }) }).supportsRawMode()).toBe(false);
        expect(make({ stdout: fakeStdout(), stdin: fakeStdin({ setRawMode: undefined }) }).supportsRawMode()).toBe(false);
    });
});

describe('Terminal raw mode', () => {
    it('enters raw mode once and restores the original raw flag on exit', () => {
        const stdin = fakeStdin({ isRaw: true });
        const t = make({ stdout: fakeStdout(), stdin });
        t.enterRawMode();
        t.enterRawMode();
        expect(stdin.setRawMode).toHaveBeenCalledTimes(1);
        expect(stdin.setRawMode).toHaveBeenCalledWith(true);
        expect(stdin.resume).toHaveBeenCalledTimes(1);
        t.exitRawMode();
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(true); // was already raw before
        expect(stdin.pause).toHaveBeenCalledTimes(1);
        t.exitRawMode(); // no-op
        expect(stdin.setRawMode).toHaveBeenCalledTimes(2);
    });

    it('exits to cooked mode when it was cooked before', () => {
        const stdin = fakeStdin({ isRaw: false });
        const t = make({ stdout: fakeStdout(), stdin });
        t.enterRawMode();
        t.exitRawMode();
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
    });

    it('is a no-op when raw mode is unsupported', () => {
        const stdin = fakeStdin({ isTTY: false });
        const t = make({ stdout: fakeStdout(), stdin });
        t.enterRawMode();
        expect(stdin.setRawMode).not.toHaveBeenCalled();
    });
});

describe('Terminal modes are idempotent', () => {
    it('alt screen, mouse and bracketed paste write each sequence once', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.enterAltScreen(); t.enterAltScreen();
        t.enableMouse(); t.enableMouse();
        t.enableBracketedPaste(); t.enableBracketedPaste();
        expect(stdout.write).toHaveBeenCalledTimes(3);
        expect(stdout.write.mock.calls[0][0]).toBe('\x1b[?1049h');
        stdout.write.mockClear();
        t.exitAltScreen(); t.exitAltScreen();
        t.disableMouse(); t.disableMouse();
        t.disableBracketedPaste(); t.disableBracketedPaste();
        expect(stdout.write).toHaveBeenCalledTimes(3);
    });

    it('disable calls before enable write nothing', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.exitAltScreen(); t.disableMouse(); t.disableBracketedPaste();
        expect(stdout.write).not.toHaveBeenCalled();
    });

    it('bracketedPaste option enables it at construction', () => {
        const stdout = fakeStdout();
        make({ stdout, stdin: fakeStdin(), bracketedPaste: true });
        expect(stdout.write).toHaveBeenCalledWith('\x1b[?2004h');
    });
});

describe('Terminal output queue', () => {
    it('ignores empty writes', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.write('');
        t.writeSync('');
        expect(stdout.write).not.toHaveBeenCalled();
    });

    it('pauses on backpressure until drain, preserving order', () => {
        const stdout = fakeStdout();
        let first = true;
        stdout.write.mockImplementation(() => { const ok = !first; first = false; return ok; });
        const t = make({ stdout, stdin: fakeStdin() });
        t.write('one');
        t.write('two');
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['one']);
        stdout.emit('drain');
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['one', 'two']);
    });

    it('after a drain, remaining queued chunks continue via setImmediate in order', async () => {
        const stdout = fakeStdout();
        let first = true;
        stdout.write.mockImplementation(() => { const ok = !first; first = false; return ok; });
        const t = make({ stdout, stdin: fakeStdin() });
        t.write('a');
        t.write('b');
        t.write('c');
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['a']);
        stdout.emit('drain');
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['a', 'b']);
        await new Promise(r => setImmediate(r));
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['a', 'b', 'c']);
    });

    it('writeSync flushes the pending queue first so ordering holds', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.write('a');
        t.write('b');
        t.writeSync('c');
        expect(stdout.write.mock.calls.map(c => c[0])).toEqual(['a', 'b', 'c']);
    });
});

describe('Terminal resize subscriptions', () => {
    afterEach(() => vi.useRealTimers());

    it('unsubscribe stops notifications', () => {
        vi.useFakeTimers();
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin(), resizeDebounceMs: 5 });
        const h = vi.fn();
        const off = t.onResize(h);
        stdout.columns = 100;
        stdout.emit('resize');
        vi.advanceTimersByTime(10);
        expect(h).toHaveBeenCalledWith(100, 24);
        off();
        off();
        stdout.columns = 120;
        stdout.emit('resize');
        vi.advanceTimersByTime(10);
        expect(h).toHaveBeenCalledTimes(1);
        expect(t.cols).toBe(120);
    });

    it('getters update immediately even before the debounce fires', () => {
        vi.useFakeTimers();
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        stdout.rows = 50;
        stdout.emit('resize');
        expect(t.rows).toBe(50);
    });
});

describe('Terminal restore', () => {
    it('writes the restoration sequence once and detaches listeners', () => {
        const stdout = fakeStdout();
        const stdin = fakeStdin();
        const t = make({ stdout, stdin });
        t.enterAltScreen();
        t.enableMouse();
        t.enterRawMode();
        stdout.write.mockClear();
        t.restore();
        const written = stdout.write.mock.calls.map(c => String(c[0])).join('');
        expect(written).toContain('\x1b[?1049l');
        expect(written).toContain('\x1b[?25h');
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        expect(stdout.listenerCount('resize')).toBe(0);
        const count = stdout.write.mock.calls.length;
        t.restore();
        expect(stdout.write.mock.calls.length).toBe(count);
    });

    it('drops queued writes on restore', () => {
        const stdout = fakeStdout();
        stdout.write.mockReturnValueOnce(false);
        const t = make({ stdout, stdin: fakeStdin() });
        t.write('x');
        t.write('queued-never-written');
        t.restore();
        const all = stdout.write.mock.calls.map(c => String(c[0]));
        expect(all).not.toContain('queued-never-written');
    });

    it('onCleanup handlers run on process exit, errors swallowed, then the terminal restores', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        const order: string[] = [];
        t.onCleanup(() => { order.push('a'); throw new Error('ignored'); });
        t.onCleanup(() => order.push('b'));
        const before = process.listeners('exit').length;
        process.emit('exit', 0);
        expect(order).toEqual(['a', 'b']);
        expect(stdout.write.mock.calls.map(c => String(c[0])).join('')).toContain('\x1b[?25h');
        expect(process.listeners('exit').length).toBeLessThan(before);
    });

    it('clipboard helpers delegate to the OSC 52 utilities', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.writeClipboard('hi');
        expect(stdout.write.mock.calls.some(c => String(c[0]).includes('\x1b]52;'))).toBe(true);
    });

    it('cursor and bell helpers write their sequences', () => {
        const stdout = fakeStdout();
        const t = make({ stdout, stdin: fakeStdin() });
        t.hideCursor();
        t.showCursor();
        t.setCursorShape('bar', false);
        const out = stdout.write.mock.calls.map(c => String(c[0]));
        expect(out).toContain('\x1b[?25l');
        expect(out).toContain('\x1b[?25h');
        expect(out).toContain('\x1b[6 q');
    });
});
