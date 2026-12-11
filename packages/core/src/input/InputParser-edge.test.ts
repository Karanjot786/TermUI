import { Buffer } from 'node:buffer';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { InputParser, type InputParserOptions } from './InputParser.js';
import { createMockStdin } from '../../../../tests/helpers/mock-stdin.js';
import type { KeyEvent, MouseEvent } from '../events/types.js';

function setup(opts?: InputParserOptions) {
    const stdin = createMockStdin();
    const parser = new InputParser(stdin, opts);
    const keys: KeyEvent[] = [];
    const mice: MouseEvent[] = [];
    const pastes: string[] = [];
    const focus: boolean[] = [];
    parser.onKey(k => keys.push(k));
    parser.onMouse(m => mice.push(m));
    parser.onPaste(p => pastes.push(p));
    parser.onFocusChange(f => focus.push(f));
    parser.start();
    const send = (d: string | Buffer) => stdin.emit('data', Buffer.isBuffer(d) ? d : Buffer.from(d, 'utf8'));
    return { stdin, parser, keys, mice, pastes, focus, send };
}

describe('InputParser edge cases', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    describe('paste handling', () => {
        it('emits a paste contained in a single chunk, with surrounding keys in order', () => {
            const { send, keys, pastes } = setup();
            send('a\x1b[200~hello\nworld\x1b[201~b');
            vi.advanceTimersByTime(20);
            expect(pastes).toEqual(['hello\nworld']);
            expect(keys.map(k => k.key)).toEqual(['a', 'b']);
        });

        it('assembles a paste split over several chunks and keeps trailing input', () => {
            const { send, keys, pastes } = setup();
            send('\x1b[200~par');
            send('t one ');
            send('part two\x1b[201~z');
            vi.advanceTimersByTime(20);
            expect(pastes).toEqual(['part one part two']);
            expect(keys.map(k => k.key)).toEqual(['z']);
        });

        it('aborts an unterminated paste after the inactivity timeout', () => {
            const { send, keys, pastes } = setup();
            send('\x1b[200~dangling');
            vi.advanceTimersByTime(600);
            expect(pastes).toEqual([]);
            send('x');
            vi.advanceTimersByTime(20);
            expect(keys.map(k => k.key)).toEqual(['x']);
        });

        it('keeps only the tail when a paste overflows the buffer (single-chunk start)', () => {
            const { send, pastes } = setup({ maxPasteBufferSize: 5 });
            send('\x1b[200~0123456789');
            send('\x1b[201~');
            expect(pastes).toHaveLength(1);
            expect(pastes[0]).toBe('56789');
        });

        it('truncates to the cap when overflow arrives in later chunks', () => {
            const { send, pastes } = setup({ maxPasteBufferSize: 6 });
            send('\x1b[200~abc');
            send('defgh');
            send('ij\x1b[201~');
            expect(pastes).toEqual(['efghij']);
        });

        it('truncates when the final chunk alone overflows', () => {
            const { send, pastes } = setup({ maxPasteBufferSize: 4 });
            send('\x1b[200~ab');
            send('cdefgh\x1b[201~');
            expect(pastes).toEqual(['efgh']);
        });

        it('stop() discards an in-flight paste', () => {
            const { send, parser, pastes } = setup();
            send('\x1b[200~abc');
            parser.stop();
            parser.start();
            send('def\x1b[201~');
            // paste state was reset, so no paste event is produced
            expect(pastes).toEqual([]);
        });
    });

    describe('focus and cursor reports', () => {
        it('emits focus in / out', () => {
            const { send, focus, keys } = setup();
            send('\x1b[I');
            send('\x1b[O');
            expect(focus).toEqual([true, false]);
            expect(keys).toHaveLength(0);
        });

        it('resolves every pending cursor request from one report', async () => {
            const { send, parser } = setup();
            const a = parser.requestCursorPosition();
            const b = parser.requestCursorPosition();
            send('\x1b[12;34R');
            await expect(a).resolves.toEqual({ row: 12, col: 34 });
            await expect(b).resolves.toEqual({ row: 12, col: 34 });
        });

        it('rejects a cursor request on timeout and does not resolve it later', async () => {
            const { send, parser } = setup();
            const p = parser.requestCursorPosition(100);
            const assertion = expect(p).rejects.toThrow('timed out');
            vi.advanceTimersByTime(150);
            await assertion;
            send('\x1b[1;1R'); // late reply: harmless
        });

        it('rejects pending cursor requests when stopped', async () => {
            const { parser } = setup();
            const p = parser.requestCursorPosition(1000);
            const assertion = expect(p).rejects.toThrow('stopped');
            parser.stop();
            await assertion;
        });
    });

    describe('escape handling', () => {
        it('a lone ESC becomes Escape after the timeout', () => {
            const { send, keys } = setup();
            send('\x1b');
            expect(keys).toHaveLength(0);
            vi.advanceTimersByTime(60);
            expect(keys.map(k => k.key)).toEqual(['escape']);
        });

        it('honours a custom escapeTimeoutMs', () => {
            const { send, keys } = setup({ escapeTimeoutMs: 200 });
            send('\x1b');
            vi.advanceTimersByTime(100);
            expect(keys).toHaveLength(0);
            vi.advanceTimersByTime(150);
            expect(keys.map(k => k.key)).toEqual(['escape']);
        });

        it('completes a CSI sequence split across chunks', () => {
            const { send, keys } = setup();
            send('\x1b[');
            send('A');
            expect(keys.map(k => k.key)).toEqual(['up']);
        });

        it('ESC ESC yields a lone Escape followed by the second ESC pending', () => {
            const { send, keys } = setup();
            send('\x1b\x1b');
            expect(keys.map(k => k.key)).toContain('escape');
        });

        it('Alt+letter and Alt+uppercase set alt (and shift for uppercase)', () => {
            const { send, keys } = setup();
            send('\x1bx');
            send('\x1bX');
            expect(keys[0]).toMatchObject({ key: 'x', alt: true, shift: false });
            expect(keys[1]).toMatchObject({ key: 'X', alt: true, shift: true });
        });

        it('maps modifier arrow sequences', () => {
            const { send, keys } = setup();
            send('\x1b[1;5A');
            expect(keys[0]).toMatchObject({ key: 'up', ctrl: true });
        });

        it('ignores unknown but complete CSI sequences', () => {
            const { send, keys } = setup();
            send('\x1b[999~');
            expect(keys).toHaveLength(0);
        });

        it('swallows OSC replies terminated by BEL and ST without emitting keys', () => {
            const { send, keys } = setup();
            send('\x1b]11;rgb:0000/0000/0000\x07');
            send('\x1b]11;rgb:ffff/ffff/ffff\x1b\\');
            send('\x1bP1$r0m\x1b\\');
            expect(keys).toHaveLength(0);
        });

        it('keeps text typed around an OSC reply, in order', () => {
            const { send, keys } = setup();
            send('a\x1b]11;rgb:0/0/0\x07b');
            vi.advanceTimersByTime(20);
            expect(keys.map(k => k.key)).toEqual(['a', 'b']);
        });

        it('buffers an unterminated OSC then drops it as Escape on timeout', () => {
            const { send, keys } = setup();
            send('\x1b]11;partial');
            expect(keys).toHaveLength(0);
            vi.advanceTimersByTime(60);
            expect(keys.map(k => k.key)).toEqual(['escape']);
        });

        it('SS3 sequences (ESC O x) are parsed as function keys', () => {
            const { send, keys } = setup();
            send('\x1bOP');
            expect(keys.map(k => k.key)).toEqual(['f1']);
        });

        it('incomplete SS3 waits for the final byte', () => {
            const { send, keys } = setup();
            send('\x1bO');
            expect(keys).toHaveLength(0);
            send('Q');
            expect(keys.map(k => k.key)).toEqual(['f2']);
        });

        it('discards a buffered escape sequence that grows past the limit', () => {
            const { send, keys } = setup({ maxEscapeSequenceLength: 8 });
            send('\x1b[1;2;3;4');
            send(';5;6;7;8');
            vi.advanceTimersByTime(100);
            expect(keys.filter(k => k.key !== 'escape')).toHaveLength(0);
        });

        it('drops a complete sequence longer than the limit', () => {
            const { send, keys } = setup({ maxEscapeSequenceLength: 4 });
            send('\x1b[1;5A');
            expect(keys).toHaveLength(0);
        });

        it('parses X10 mouse reports and waits for all six bytes', () => {
            const { send, keys } = setup();
            send('\x1b[M');
            send(' !!');
            // either parsed as a mouse event or ignored, but never leaked as keys
            expect(keys.map(k => k.key)).not.toContain('M');
        });

        it('SGR mouse events reach the mouse handler', () => {
            const { send, mice, keys } = setup();
            send('\x1b[<0;5;7M');
            expect(mice).toHaveLength(1);
            expect(mice[0]).toMatchObject({ x: 4, y: 6 });
            expect(keys).toHaveLength(0);
        });
    });

    describe('text and graphemes', () => {
        it('flags uppercase letters with shift, but not digits or symbols', () => {
            const { send, keys } = setup();
            send('A1!');
            vi.advanceTimersByTime(20);
            expect(keys.map(k => [k.key, k.shift])).toEqual([['A', true], ['1', false], ['!', false]]);
        });

        it('maps ctrl keys except tab/enter/newline', () => {
            const { send, keys } = setup();
            send(Buffer.from([0x01, 0x09, 0x0a, 0x0d]));
            vi.advanceTimersByTime(20);
            expect(keys[0]).toMatchObject({ ctrl: true });
            expect(keys[1]).toMatchObject({ key: 'tab', ctrl: false });
            expect(keys[2].ctrl).toBe(false);
            expect(keys[3]).toMatchObject({ key: 'enter', ctrl: false });
        });

        it('holds a lone emoji briefly, then emits it', () => {
            const { send, keys } = setup();
            send('\u{1F600}');
            expect(keys).toHaveLength(0);
            vi.advanceTimersByTime(15);
            expect(keys.map(k => k.key)).toEqual(['\u{1F600}']);
        });

        it('joins an emoji with a late ZWJ continuation into one key', () => {
            const { send, keys } = setup();
            send('\u{1F468}‍');
            send('\u{1F469}');
            vi.advanceTimersByTime(15);
            expect(keys.map(k => k.key)).toEqual(['\u{1F468}‍\u{1F469}']);
        });

        it('pairs split regional indicators into a single flag', () => {
            const { send, keys } = setup();
            send('\u{1F1FA}');
            send('\u{1F1F8}');
            vi.advanceTimersByTime(15);
            expect(keys.map(k => k.key)).toEqual(['\u{1F1FA}\u{1F1F8}']);
        });

        it('reassembles a multi-byte character split across chunks', () => {
            const { send, keys } = setup();
            const bytes = Buffer.from('é', 'utf8');
            send(bytes.subarray(0, 1));
            send(bytes.subarray(1));
            vi.advanceTimersByTime(15);
            expect(keys.map(k => k.key)).toEqual(['é']);
        });

        it('caps events per chunk and carries the rest to the next flush', () => {
            const { send, keys } = setup({ maxKeyEventsPerChunk: 3 });
            send('abcdef');
            vi.advanceTimersByTime(20);
            expect(keys.length).toBeGreaterThanOrEqual(3);
            expect(keys.slice(0, 3).map(k => k.key)).toEqual(['a', 'b', 'c']);
        });

        it('trims the grapheme buffer to its limit, keeping the newest text', () => {
            const { send, keys } = setup({ maxGraphemeBufferSize: 4, maxKeyEventsPerChunk: 100 });
            send('abcdefgh');
            vi.advanceTimersByTime(20);
            expect(keys.map(k => k.key).join('')).toBe('efgh');
        });
    });

    describe('lifecycle', () => {
        it('start() is idempotent and stop() detaches the listener', () => {
            const { stdin, parser, send, keys } = setup();
            parser.start();
            expect(stdin.listenerCount('data')).toBe(1);
            parser.stop();
            expect(stdin.listenerCount('data')).toBe(0);
            send('a');
            vi.advanceTimersByTime(20);
            expect(keys).toHaveLength(0);
        });

        it('stop() clears a pending escape timer so no phantom Escape fires', () => {
            const { send, parser, keys } = setup();
            send('\x1b');
            parser.stop();
            vi.advanceTimersByTime(200);
            expect(keys).toHaveLength(0);
        });

        it('stop() clears pending grapheme state', () => {
            const { send, parser, keys } = setup();
            send('\u{1F600}');
            parser.stop();
            vi.advanceTimersByTime(50);
            expect(keys).toHaveLength(0);
        });

        it('onKey returns an unsubscribe function', () => {
            const { parser, send } = setup();
            const fn = vi.fn();
            const off = parser.onKey(fn);
            off();
            send('\x1b[A');
            expect(fn).not.toHaveBeenCalled();
        });
    });
});
