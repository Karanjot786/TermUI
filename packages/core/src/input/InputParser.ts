// ─────────────────────────────────────────────────────
// @termuijs/core — Input Parser
// ─────────────────────────────────────────────────────

import { Buffer } from 'node:buffer';
import { StringDecoder } from 'node:string_decoder';
import type { KeyEvent, MouseEvent } from '../events/types.js';
import { createKeyEvent } from '../events/types.js';
import { ESCAPE_SEQUENCES, CTRL_KEYS, SPECIAL_KEYS } from './KeyMap.js';
import { parseMouseEvent, isMouseSequence } from './MouseParser.js';
import { EventEmitter } from '../events/EventEmitter.js';
import { splitGraphemes } from './grapheme.js';

/** How long a lone ESC waits for the rest of a sequence before it counts as the Escape key. */
const DEFAULT_ESCAPE_TIMEOUT_MS = 50;
/** How long a possibly-incomplete trailing grapheme (ZWJ, surrogate, flag half) waits for its continuation. */
const GRAPHEME_CONTINUATION_MS = 10;
const DEFAULT_MAX_ESCAPE_SEQUENCE_LENGTH = 4096;
const DEFAULT_MAX_PASTE_BUFFER_SIZE = 1024 * 1024; // 1 MB
const DEFAULT_MAX_GRAPHENE_BUFFER_SIZE = 4096;
const DEFAULT_MAX_KEY_EVENTS_PER_CHUNK = 1000;

export interface CursorPosition {
    row: number;
    col: number;
}

export interface InputParserOptions {
    /**
     * Maximum byte length for an escape sequence buffer.
     * Sequences exceeding this are discarded to prevent memory exhaustion.
     * Default: 4096
     */
    maxEscapeSequenceLength?: number;
    /**
     * Maximum byte length for the paste buffer.
     * Paste content exceeding this is truncated.
     * Default: 1,048,576 (1 MB)
     */
    maxPasteBufferSize?: number;
    /**
     * Maximum byte length for the grapheme buffer.
     * Grapheme content exceeding this is discarded.
     * Default: 4096
     */
    maxGraphemeBufferSize?: number;
    /**
     * Maximum number of key events to emit from a single _processInput call.
     * Prevents event loop starvation from a flood of input data.
     * Default: 1000
     */
    maxKeyEventsPerChunk?: number;
    /**
     * Milliseconds a lone ESC waits for more bytes before it is emitted as the
     * Escape key. Raise it for slow links (e.g. SSH over high latency).
     * Default: 50
     */
    escapeTimeoutMs?: number;
}

interface InputEvents {
    key: KeyEvent;
    mouse: MouseEvent;
    focuschange: boolean;
    paste: string;
}

/**
 * Reads raw stdin bytes and parses them into typed KeyEvent / MouseEvent objects.
 * Handles escape sequences, multi-byte keys, ctrl+key, and SGR mouse events.
 */
export class InputParser {
    private _events = new EventEmitter<InputEvents>();
    private _stdin: NodeJS.ReadStream;
    private _decoder = new StringDecoder('utf8');
    private _graphemeBuffer = '';
    private _graphemeTimeout: ReturnType<typeof setTimeout> | null = null;
    private _handler: ((data: Buffer) => void) | null = null;
    private _escapeTimeout: ReturnType<typeof setTimeout> | null = null;
    private _escapeBuffer: Buffer = Buffer.alloc(0);
    private _isPasting = false;
    private _pasteBuffer = '';
    private _pasteTimeout: ReturnType<typeof setTimeout> | null = null;
    private _cursorRequests: Array<{
        resolve: (position: CursorPosition) => void;
        reject: (error: Error) => void;
        timeout: ReturnType<typeof setTimeout>;
    }> = [];
    private _maxEscapeSequenceLength: number;
    private _maxPasteBufferSize: number;
    private _maxGraphemeBufferSize: number;
    private _maxKeyEventsPerChunk: number;
    private _escapeTimeoutMs: number;

    constructor(stdin: NodeJS.ReadStream, options: InputParserOptions = {}) {
        this._stdin = stdin;
        this._maxEscapeSequenceLength = options.maxEscapeSequenceLength ?? DEFAULT_MAX_ESCAPE_SEQUENCE_LENGTH;
        this._maxPasteBufferSize = options.maxPasteBufferSize ?? DEFAULT_MAX_PASTE_BUFFER_SIZE;
        this._maxGraphemeBufferSize = options.maxGraphemeBufferSize ?? DEFAULT_MAX_GRAPHENE_BUFFER_SIZE;
        this._maxKeyEventsPerChunk = options.maxKeyEventsPerChunk ?? DEFAULT_MAX_KEY_EVENTS_PER_CHUNK;
        this._escapeTimeoutMs = options.escapeTimeoutMs ?? DEFAULT_ESCAPE_TIMEOUT_MS;
    }

    /** Subscribe to key events */
    onKey(handler: (event: KeyEvent) => void): () => void {
        return this._events.on('key', handler);
    }

    /** Subscribe to mouse events */
    onMouse(handler: (event: MouseEvent) => void): () => void {
        return this._events.on('mouse', handler);
    }

    /** Subscribe to terminal focus-in (true) / focus-out (false) reports. */
    onFocusChange(handler: (focused: boolean) => void): () => void {
        return this._events.on('focuschange', handler);
    }

    onPaste(handler: (text: string) => void): () => void {
        return this._events.on('paste', handler);
    }

    requestCursorPosition(timeoutMs = 200): Promise<CursorPosition> {
        return new Promise<CursorPosition>((resolve, reject) => {
            const timeout = setTimeout(() => {
                const idx = this._cursorRequests.findIndex((item) => item.reject === reject);
                if (idx !== -1) {
                    this._cursorRequests.splice(idx, 1);
                }
                reject(new Error('Cursor position request timed out'));
            }, timeoutMs);

            this._cursorRequests.push({ resolve, reject, timeout });
        });
    }

    /** Start listening for input */
    start(): void {
        if (this._handler) return;

        this._handler = (data: Buffer) => {
            this._processInput(data);
        };

        this._stdin.on('data', this._handler);
    }

    /** Stop listening for input */
    stop(): void {
        if (this._handler) {
            this._stdin.off('data', this._handler);
            this._handler = null;
        }
        if (this._escapeTimeout) {
            clearTimeout(this._escapeTimeout);
            this._escapeTimeout = null;
        }
        if (this._graphemeTimeout) {
            clearTimeout(this._graphemeTimeout);
            this._graphemeTimeout = null;
        }
        if (this._pasteTimeout) {
            clearTimeout(this._pasteTimeout);
            this._pasteTimeout = null;
        }
        this._escapeBuffer = Buffer.alloc(0);
        this._graphemeBuffer = '';
        this._isPasting = false;
        this._pasteBuffer = '';
        this._decoder.end();
        for (const req of this._cursorRequests) {
            clearTimeout(req.timeout);
            req.reject(new Error('InputParser stopped'));
        }
        this._cursorRequests = [];
    }

    /**
     * Process a chunk of raw input bytes.
     */
    private _processInput(data: Buffer): void {
        const PASTE_START = '\x1b[200~';
        const PASTE_END = '\x1b[201~';

        if (this._isPasting) {
            const str = this._decoder.write(data);
            const endIdx = str.indexOf(PASTE_END);
            if (endIdx !== -1) {
                const chunk = str.substring(0, endIdx);
                const newLen = this._pasteBuffer.length + chunk.length;
                if (newLen > this._maxPasteBufferSize) {
                    const excess = newLen - this._maxPasteBufferSize;
                    this._pasteBuffer = this._pasteBuffer.slice(excess) + chunk;
                    this._pasteBuffer = this._pasteBuffer.slice(-this._maxPasteBufferSize);
                } else {
                    this._pasteBuffer += chunk;
                }
                const pastedText = this._pasteBuffer;
                this._isPasting = false;
                this._pasteBuffer = '';
                this._clearPasteTimeout();
                this._events.emit('paste', pastedText);

                const remaining = str.substring(endIdx + PASTE_END.length);
                if (remaining.length > 0) {
                    this._processInput(Buffer.from(remaining, 'utf8'));
                }
            } else {
                const newLen = this._pasteBuffer.length + str.length;
                if (newLen > this._maxPasteBufferSize) {
                    const excess = newLen - this._maxPasteBufferSize;
                    this._pasteBuffer = this._pasteBuffer.slice(excess) + str;
                    if (this._pasteBuffer.length > this._maxPasteBufferSize) {
                        this._pasteBuffer = this._pasteBuffer.slice(-this._maxPasteBufferSize);
                    }
                } else {
                    this._pasteBuffer += str;
                }
                this._startPasteTimeout();
            }
            return;
        }

        // Prepend any pending (incomplete) escape bytes from a previous chunk.
        if (this._escapeBuffer.length > 0) {
            const combined = Buffer.concat([this._escapeBuffer, data]);
            this._escapeBuffer = Buffer.alloc(0);
            if (this._escapeTimeout) {
                clearTimeout(this._escapeTimeout);
                this._escapeTimeout = null;
            }
            // Over the limit: discard rather than buffer unbounded input.
            if (combined.length > this._maxEscapeSequenceLength) return;
            data = combined;
        }

        const str = data.toString('utf8');
        
        const startIdx = str.indexOf(PASTE_START);
        if (startIdx !== -1) {
            if (startIdx > 0) {
                const before = str.substring(0, startIdx);
                this._processInput(Buffer.from(before, 'utf8'));
            }

            const afterStart = str.substring(startIdx + PASTE_START.length);
            const endIdx = afterStart.indexOf(PASTE_END);
            
            if (endIdx !== -1) {
                this._events.emit('paste', afterStart.substring(0, endIdx));
                const remaining = afterStart.substring(endIdx + PASTE_END.length);
                if (remaining.length > 0) {
                    this._processInput(Buffer.from(remaining, 'utf8'));
                }
            } else {
                this._isPasting = true;
                this._pasteBuffer = afterStart.length > this._maxPasteBufferSize
                    ? afterStart.slice(-this._maxPasteBufferSize)
                    : afterStart;
                this._startPasteTimeout();
            }
            return;
        }

        if (str.includes('\x1b')) {
            this._consumeWithEscapes(str);
            return;
        }

        this._feedText(data);
    }

    /**
     * Split a chunk containing ESC bytes into text runs and complete escape
     * sequences, handling every complete sequence it holds. A trailing
     * incomplete sequence is buffered until more bytes (or the timeout) arrive.
     */
    private _consumeWithEscapes(str: string): void {
        let pos = 0;
        while (pos < str.length) {
            const esc = str.indexOf('\x1b', pos);
            if (esc === -1) {
                this._feedText(Buffer.from(str.slice(pos), 'utf8'));
                return;
            }
            if (esc > pos) {
                this._feedText(Buffer.from(str.slice(pos, esc), 'utf8'));
            }
            // Keep key order: emit pending text before the escape sequence.
            this._flushGraphemes();
            const end = this._escapeSequenceEnd(str, esc);
            if (end === -1) {
                this._escapeBuffer = Buffer.from(str.slice(esc), 'utf8');
                this._startEscapeTimeout();
                return;
            }
            this._handleEscape(str.slice(esc, end));
            pos = end;
        }
    }

    /**
     * Find the end (exclusive) of the escape sequence starting at `i`,
     * or -1 if the sequence is not complete yet.
     */
    private _escapeSequenceEnd(s: string, i: number): number {
        if (i + 1 >= s.length) return -1;
        const c = s[i + 1];
        if (c === '[') {
            if (s[i + 2] === 'M') {
                // X10 mouse: ESC [ M Cb Cx Cy
                return i + 6 <= s.length ? i + 6 : -1;
            }
            let j = i + 2;
            while (j < s.length && s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x3F) j++;
            if (j >= s.length) return -1;
            const f = s.charCodeAt(j);
            return f >= 0x40 && f <= 0x7E ? j + 1 : j;
        }
        if (c === 'O') return i + 3 <= s.length ? i + 3 : -1;
        if (c === ']' || c === 'P' || c === '_' || c === '^') {
            // OSC / DCS / APC / PM (e.g. a late OSC 11 color reply): runs to BEL or ST.
            // A bare introducer with nothing after it in this chunk is Alt+key.
            if (i + 2 >= s.length) return i + 2;
            for (let j = i + 2; j < s.length; j++) {
                if (c === ']' && s[j] === '\x07') return j + 1;
                if (s[j] === '\x1b') return s[j + 1] === '\\' ? j + 2 : (j + 1 < s.length ? j : -1);
            }
            return -1;
        }
        if (c === '\x1b') return i + 1; // ESC ESC: the first is a lone Escape
        const code = c.charCodeAt(0);
        if (code >= 0xD800 && code <= 0xDBFF) return i + 3 <= s.length ? i + 3 : -1;
        return i + 2; // Alt+key
    }

    private _flushGraphemes(): void {
        if (this._graphemeTimeout) {
            clearTimeout(this._graphemeTimeout);
            this._graphemeTimeout = null;
        }
        this._processGraphemeBuffer(true);
    }

    private _feedText(data: Buffer): void {
        const decoded = this._decoder.write(data);
        const newLen = this._graphemeBuffer.length + decoded.length;
        if (newLen > this._maxGraphemeBufferSize) {
            const excess = newLen - this._maxGraphemeBufferSize;
            this._graphemeBuffer = this._graphemeBuffer.slice(excess) + decoded;
            if (this._graphemeBuffer.length > this._maxGraphemeBufferSize) {
                this._graphemeBuffer = this._graphemeBuffer.slice(-this._maxGraphemeBufferSize);
            }
        } else {
            this._graphemeBuffer += decoded;
        }

        if (this._graphemeTimeout) {
            clearTimeout(this._graphemeTimeout);
            this._graphemeTimeout = null;
        }

        // Emit complete keys now. Only a trailing grapheme that may still be
        // incomplete (ZWJ sequence, split surrogate, half a flag) is held back,
        // and briefly: it is flushed as-is if no continuation arrives.
        if (this._processGraphemeBuffer()) {
            this._graphemeTimeout = setTimeout(() => {
                this._graphemeTimeout = null;
                this._processGraphemeBuffer(true);
            }, GRAPHEME_CONTINUATION_MS);
        }
    }

    /** Emits buffered keys. Returns true when a trailing incomplete grapheme was held back. */
    private _processGraphemeBuffer(force = false): boolean {
        if (!this._graphemeBuffer) return false;

        const graphemes = splitGraphemes(this._graphemeBuffer);
        if (graphemes.length === 0) return false;

        let processCount = Math.min(graphemes.length, this._maxKeyEventsPerChunk);
        let heldIncomplete = false;
        // Check if the last grapheme is potentially incomplete
        const lastGrapheme = graphemes[processCount - 1];
        if (!force && processCount === graphemes.length && this._isPossiblyIncompleteGrapheme(lastGrapheme)) {
            processCount = processCount - 1;
            heldIncomplete = true;
        }

        for (let i = 0; i < processCount; i++) {
            const ch = graphemes[i];
            const code = ch.codePointAt(0)!;
            const raw = Buffer.from(ch, 'utf8');

            // Ctrl+key (0x01-0x1A, excluding tab/enter/backspace)
            if (code >= 0x01 && code <= 0x1A) {
                const keyName = CTRL_KEYS[code];
                const isCtrl = code !== 0x09 && code !== 0x0D && code !== 0x0A;
                this._events.emit('key', createKeyEvent({
                    key: keyName || String.fromCharCode(code + 96),
                    raw,
                    ctrl: isCtrl,
                    alt: false,
                    shift: false,
                }));
                continue;
            }

            // Special keys
            if (code in SPECIAL_KEYS) {
                this._events.emit('key', createKeyEvent({
                    key: SPECIAL_KEYS[code],
                    raw,
                    ctrl: false,
                    alt: false,
                    shift: false,
                }));
                continue;
            }

            // Regular printable character
            if (code >= 0x20) {
                this._events.emit('key', createKeyEvent({
                    key: ch,
                    raw,
                    ctrl: false,
                    alt: false,
                    shift: ch !== ch.toLowerCase() && ch === ch.toUpperCase(),
                }));
            }
        }

        // Update the remaining buffer
        this._graphemeBuffer = graphemes.slice(processCount).join('');
        return heldIncomplete;
    }

    private _isPossiblyIncompleteGrapheme(ch: string): boolean {
        if (!ch) return false;
        // A lone emoji may still get a skin-tone modifier, VS16 or ZWJ in the next chunk.
        if (/^\p{Extended_Pictographic}$/u.test(ch)) return true;
        // ZWJ sequence continuation check
        if (ch.endsWith('\u200D')) return true;
        // Surrogate pair incomplete check (last char is high surrogate)
        const lastCharCode = ch.charCodeAt(ch.length - 1);
        if (lastCharCode >= 0xD800 && lastCharCode <= 0xDBFF) return true;
        
        // Regional Indicator Symbols (flags: U+1F1E6 to U+1F1FF)
        // Check if there's an odd number of regional indicator symbols in this grapheme
        const codePoints = Array.from(ch);
        const lastCpVal = codePoints[codePoints.length - 1].codePointAt(0)!;
        if (lastCpVal >= 0x1F1E6 && lastCpVal <= 0x1F1FF) {
            let riCount = 0;
            for (let i = codePoints.length - 1; i >= 0; i--) {
                const cp = codePoints[i].codePointAt(0)!;
                if (cp >= 0x1F1E6 && cp <= 0x1F1FF) {
                    riCount++;
                } else {
                    break;
                }
            }
            if (riCount % 2 !== 0) {
                return true;
            }
        }
        return false;
    }

    /**
     * Start or restart the escape sequence timeout.
     * Fires when no additional bytes arrive within the window,
     * treating the buffered bytes as a standalone Escape key.
     */
    private _startEscapeTimeout(): void {
        if (this._escapeTimeout) {
            clearTimeout(this._escapeTimeout);
        }
        this._escapeTimeout = setTimeout(() => {
            const remained = this._escapeBuffer;
            this._escapeBuffer = Buffer.alloc(0);
            this._escapeTimeout = null;
            this._events.emit('key', createKeyEvent({
                key: 'escape',
                raw: remained,
                ctrl: false,
                alt: false,
                shift: false,
            }));
        }, this._escapeTimeoutMs);
    }

    /**
     * Start or restart the paste inactivity timeout.
     * If no additional paste data arrives within the timeout,
     * the paste state is aborted to prevent stale state.
     */
    private _startPasteTimeout(): void {
        this._clearPasteTimeout();
        this._pasteTimeout = setTimeout(() => {
            this._isPasting = false;
            this._pasteBuffer = '';
            this._pasteTimeout = null;
        }, 500);
    }

    private _clearPasteTimeout(): void {
        if (this._pasteTimeout) {
            clearTimeout(this._pasteTimeout);
            this._pasteTimeout = null;
        }
    }

    /**
     * Handle one complete escape sequence.
     */
    private _handleEscape(seq: string): void {
        const raw = Buffer.from(seq, 'utf8');
        if (seq.length > this._maxEscapeSequenceLength) return;

        // Terminal replies (OSC/DCS/APC/PM strings) are not keystrokes.
        if (seq.length > 2 && (seq[1] === ']' || seq[1] === 'P' || seq[1] === '_' || seq[1] === '^')) return;

        // Lone Escape (e.g. ESC ESC)
        if (seq === '\x1b') {
            this._events.emit('key', createKeyEvent({ key: 'escape', raw, ctrl: false, alt: false, shift: false }));
            return;
        }

        if (isMouseSequence(seq)) {
            const mouseEvt = parseMouseEvent(seq);
            if (mouseEvt) this._events.emit('mouse', mouseEvt);
            return;
        }

        // Cursor position report
        const cursorMatch = seq.match(/^\x1b\[(\d+);(\d+)R$/);
        if (cursorMatch) {
            const position = { row: parseInt(cursorMatch[1], 10), col: parseInt(cursorMatch[2], 10) };
            for (const request of this._cursorRequests) {
                clearTimeout(request.timeout);
                request.resolve(position);
            }
            this._cursorRequests = [];
            return;
        }

        // Focus tracking sequences
        if (seq === '\x1b[I') {
            this._events.emit('focuschange', true);
            return;
        }
        if (seq === '\x1b[O') {
            this._events.emit('focuschange', false);
            return;
        }

        // Known escape sequences
        if (seq in ESCAPE_SEQUENCES) {
            const keyName = ESCAPE_SEQUENCES[seq];
            this._events.emit('key', createKeyEvent({
                key: keyName.replace(/^(shift|ctrl|alt)\+/, ''),
                raw,
                ctrl: keyName.startsWith('ctrl+'),
                alt: keyName.startsWith('alt+'),
                shift: keyName.startsWith('shift+'),
            }));
            return;
        }

        // Alt+key: ESC followed by a regular character
        if (seq.length >= 2 && seq[1] !== '[' && seq[1] !== 'O') {
            const ch = seq.slice(1);
            this._events.emit('key', createKeyEvent({
                key: ch,
                raw,
                ctrl: false,
                alt: true,
                shift: ch !== ch.toLowerCase() && ch === ch.toUpperCase(),
            }));
        }
        // Otherwise: unknown complete sequence, ignore.
    }
}
