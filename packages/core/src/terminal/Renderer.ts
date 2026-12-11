// ─────────────────────────────────────────────────────
// @termuijs/core — Differential Renderer
// ─────────────────────────────────────────────────────

import type { Terminal } from './Terminal.js';
import { type Cell, cellsEqual, type Screen } from './Screen.js';
import { type Color, type ColorDepth, colorToAnsiFg, colorToAnsiBg, packColor } from '../style/Color.js';
import { moveTo, beginSyncUpdate, endSyncUpdate, reset as ansiReset, stripAnsiControl } from '../utils/ansi.js';
import { RenderHook } from '../renderer/render-hook.js';

/**
 * Render frame statistics.
 */
export interface FrameStats {
    /** Number of cells that differed and were redrawn this frame. */
    cellsChanged: number;
    /** Total bytes written to the terminal this frame. */
    bytesWritten: number;
    /** Wall-clock duration of the flush in milliseconds. */
    durationMs: number;
}

/**
 * A native diff/encode engine (e.g. the Rust `termui-engine` addon). Cells are
 * 4 x u32 per cell (glyph, fg, bg, attrs); `diffEncode` diffs `back` against
 * `front`, updates `front`, and returns the frame bytes (empty when unchanged).
 */
export interface NativeRenderEngine {
    diffEncode(front: Uint32Array, back: Uint32Array, cols: number, rows: number): Uint8Array;
    /**
     * Intern a multi-codepoint grapheme (emoji with modifiers, ZWJ sequences, flags)
     * and return its glyph value, or 0 when the engine's table is full. Optional:
     * without it, frames containing such graphemes render through TypeScript.
     */
    internGrapheme?(grapheme: string): number;
}

const STRIDE = 4;

/**
 * Differential renderer — compares front/back screen buffers and
 * outputs only the changed cells. Uses synchronized output (CSI 2026)
 * for atomic, flicker-free updates.
 */
export class Renderer {
    private _terminal: Terminal;
    private _screen: Screen;
    private _fps: number;
    /** Pending one-shot frame timer; null when idle (no timer runs while idle). */
    private _frameTimer: ReturnType<typeof setTimeout> | null = null;
    private _running = false;
    private _lastFlushAt = 0;
    private _renderRequested = false;
    private _colorDepth: ColorDepth;
    private _diffRenderer: boolean;
    private _callbacks = new Set<(stats: FrameStats) => void>();
    private _native: NativeRenderEngine | null = null;
    private _nFront: Uint32Array | null = null;
    private _nBack: Uint32Array | null = null;
    private _nInvalidations = -1;
    /** Glyph values the engine assigned to multi-codepoint graphemes. */
    private _nGraphemes = new Map<string, number>();
    private _errorCallbacks = new Set<(error: unknown) => void>();
    /** True while flushes keep failing; the streak is reported once. */
    private _failing = false;
    
    /** The stdout interceptor hook for buffering external logs */
    public readonly hook: RenderHook;

    constructor(terminal: Terminal, screen: Screen, fps = 30, diffRenderer = true) {
        this._terminal = terminal;
        this._screen = screen;
        this._fps = fps;
        this._colorDepth = terminal.colorDepth;
        this._diffRenderer = diffRenderer;
        this.hook = new RenderHook();
    }

    /**
     * Use a native engine for diff + encode (experimental). Pass null to go back to
     * the TypeScript path. Frames the engine can't represent (multi-codepoint
     * graphemes) still render through TypeScript.
     */
    setNativeEngine(engine: NativeRenderEngine | null): void {
        this._native = engine;
        this._nGraphemes.clear();
        this._nFront = this._nBack = null;
        this._nInvalidations = -1;
    }

    /**
     * Pack the back buffer into the native cell format. Returns false when a cell
     * can't be represented (multi-codepoint grapheme), so the frame falls back to TS.
     */
    private _packBack(): boolean {
        const { back, cols, rows } = this._screen;
        const n = cols * rows * STRIDE;
        if (!this._nBack || this._nBack.length !== n) {
            this._nBack = new Uint32Array(n);
            this._nFront = new Uint32Array(n);
            this._nInvalidations = -1;
        }
        if (this._nInvalidations !== this._screen.invalidations) {
            this._nFront!.fill(0xFFFFFFFF); // matches nothing: next frame repaints fully
            this._nInvalidations = this._screen.invalidations;
        }
        const out = this._nBack;
        const depth = this._colorDepth;
        let o = 0;
        for (let r = 0; r < rows; r++) {
            const row = back[r];
            for (let c = 0; c < cols; c++, o += STRIDE) {
                const cell = row[c];
                const width = cell.width ?? 1;
                let cp = 0;
                if (width !== 0) {
                    const ch = cell.char || ' ';
                    cp = ch.codePointAt(0)!;
                    if (ch.length > (cp > 0xFFFF ? 2 : 1)) {
                        // Multi-codepoint grapheme: use the engine's interned glyph id.
                        let id = this._nGraphemes.get(ch);
                        if (id === undefined) {
                            id = this._native?.internGrapheme?.(ch) ?? 0;
                            if (id === 0) return false; // no interner or table full: TS renders this frame
                            this._nGraphemes.set(ch, id);
                        }
                        cp = id >>> 0;
                    } else if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) {
                        cp = 0x20; // control characters are never drawn
                    }
                }
                out[o] = cp;
                out[o + 1] = packColor(cell.fg, depth);
                out[o + 2] = packColor(cell.bg, depth);
                out[o + 3] = (cell.bold ? 1 : 0) | (cell.dim ? 2 : 0) | (cell.italic ? 4 : 0)
                    | (cell.underline ? 8 : 0) | (cell.inverse ? 16 : 0) | (cell.strikethrough ? 32 : 0)
                    | ((width & 3) << 8);
            }
        }
        return true;
    }

    /** Change the rendering frame rate cap */
    setFPS(fps: number): void {
        this._fps = fps;
    }

    /**
     * Start rendering. Frames are scheduled on demand by requestFrame(), capped
     * at the configured fps; no timer runs while nothing is requested.
     */
    start(): void {
        this._running = true;
        if (this._renderRequested) this._schedule();
    }

    /** Stop rendering and cancel any pending frame. */
    stop(): void {
        this._running = false;
        if (this._frameTimer) {
            clearTimeout(this._frameTimer);
            this._frameTimer = null;
        }
    }

    /** Arm a single frame timer, respecting the fps cap. */
    private _schedule(): void {
        if (!this._running || this._frameTimer) return;
        const interval = 1000 / this._fps;
        const wait = Math.max(0, this._lastFlushAt + interval - performance.now());
        this._frameTimer = setTimeout(() => {
            this._frameTimer = null;
            if (!this._renderRequested) return;
            this._renderRequested = false;
            this._lastFlushAt = performance.now();
            this._flush();
        }, wait);
    }

    /** Request a render on the next frame */
    requestFrame(): void {
        this._renderRequested = true;
        this._schedule();
    }

    /** Force an immediate render (bypass frame rate) */
    renderNow(): void {
        this._flush();
    }

    /** Register a per-frame profiling callback. Returns an unsubscribe function. */
    onFrame(cb: (stats: FrameStats) => void): () => void {
        this._callbacks.add(cb);
        return () => {
            this._callbacks.delete(cb);
        };
    }

    /**
     * Register a listener for flush/write errors. Returns an unsubscribe function.
     * With no listener, the first error of a failure streak goes to console.error.
     */
    onError(cb: (error: unknown) => void): () => void {
        this._errorCallbacks.add(cb);
        return () => {
            this._errorCallbacks.delete(cb);
        };
    }

    /**
     * Full-screen clear and redraw (first render or after resize).
     */
    fullRender(): void {
        this._screen.invalidate();
        this._terminal.writeSync('\x1b[2J\x1b[H');
        this._flush();
    }

    /** ANSI sequence to save cursor position */
    private static _CURSOR_SAVE = '\x1b[s';
    /** ANSI sequence to restore cursor position */
    private static _CURSOR_RESTORE = '\x1b[u';

    /**
     * Core diff and flush: compare front vs back buffer,
     * emit only changed cells.
     */
    private _flush(): void {
        // Capture the current epoch; if swap() has already been called by a
        // duplicate callback, skip this flush to prevent buffer corruption.
        const epoch = this._screen.epoch;
        if (this._screen.flushEpoch === epoch) return;
        this._screen.flushEpoch = epoch;

        const start = this._callbacks.size > 0 ? performance.now() : 0;

        // 1. Grab any logs that console.log() caught while we were rendering
        const bufferedLogs = this.hook.flush();
        
        if (bufferedLogs) {
            // Force a full redraw of the UI underneath the new logs so it doesn't get corrupted
            this._screen.invalidate();
        }

        try {
            // Native engine path: pack cells, let the engine diff + encode the frame.
            if (this._native && this._diffRenderer) {
                if (this._packBack()) {
                    const { cols, rows } = this._screen;
                    const bytes = this._native.diffEncode(this._nFront!, this._nBack!, cols, rows);
                    const output = bytes.length ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8') : '';
                    if (output) this._terminal.writeSync(output);
                    if (bufferedLogs) {
                        this._terminal.writeSync(Renderer._CURSOR_SAVE + bufferedLogs + Renderer._CURSOR_RESTORE);
                    }
                    const ansiQueue = this._screen.drainAnsiQueue();
                    if (ansiQueue) this._terminal.writeSync(ansiQueue);
                    this._emitStats(start, bufferedLogs, output);
                    this._screen.swap();
                    this._failing = false;
                    return;
                }
                // Not representable natively: render this frame in TS and resync next time.
                this._nInvalidations = -1;
            }

            const { front, back, cols, rows } = this._screen;
            let output = beginSyncUpdate;

            if (this._diffRenderer) {
                // SGR state persists across cursor moves, so track it for the whole frame
                // (the previous frame ended with a reset).
                this._lastStyleState = null;
                for (let r = 0; r < rows; r++) {
                    output += this._renderDiffLine(r, front, back, cols);
                }

                output += ansiReset;
                output += endSyncUpdate;

                // Write frame content first (inside synchronized update), then
                // buffered logs with cursor save/restore to prevent flicker
                this._terminal.writeSync(output);
                if (bufferedLogs) {
                    this._terminal.writeSync(Renderer._CURSOR_SAVE + bufferedLogs + Renderer._CURSOR_RESTORE);
                }

                // Flush any post-frame raw ANSI sequences (e.g. VTE a11y OSC)
                const ansiQueue = this._screen.drainAnsiQueue();
                if (ansiQueue) this._terminal.writeSync(ansiQueue);

                // No saveLines() here: only the non-diff path below reads saved lines,
                // and building a string per row every frame was ~20% of update CPU.
                this._emitStats(start, bufferedLogs, output);
                this._screen.swap();
                this._failing = false;
                return;
            }

            for (let r = 0; r < rows; r++) {
                if (this._screen.getLine(r) === this._screen.getPreviousLine(r)
                    && this._screen.getStyleLine(r) === this._screen.getPreviousStyleLine(r)) continue;
                output += moveTo(0, r);
                output += this._renderLine(r);
            }

            output += ansiReset;
            output += endSyncUpdate;

            this._terminal.writeSync(output);
            if (bufferedLogs) {
                this._terminal.writeSync(Renderer._CURSOR_SAVE + bufferedLogs + Renderer._CURSOR_RESTORE);
            }

            // Flush any post-frame raw ANSI sequences (e.g. VTE a11y OSC)
            const ansiQueue = this._screen.drainAnsiQueue();
            if (ansiQueue) this._terminal.writeSync(ansiQueue);

            this._emitStats(start, bufferedLogs, output);
            this._screen.saveLines();
            this._screen.swap();
            this._failing = false;
        } catch (err) {
            if (bufferedLogs) {
                this.hook.requeue(bufferedLogs);
            }
            // Reset flushEpoch so the next render attempt isn't skipped by the epoch guard
            // (a throwing flush must not permanently freeze rendering).
            this._screen.flushEpoch = -1;
            // Reset style state to prevent color bleed on retry.
            this._lastStyleState = null;

            // stdout closed: nothing can be drawn anymore, stop instead of retrying.
            if ((err as NodeJS.ErrnoException | null)?.code === 'EPIPE') {
                this._renderRequested = false;
                this.stop();
                return;
            }

            // Report once per failure streak, then retry on the next frame (fps-capped).
            if (!this._failing) {
                this._failing = true;
                if (this._errorCallbacks.size === 0) {
                    console.error('[termui] render flush failed:', err);
                }
                for (const cb of [...this._errorCallbacks]) {
                    try { cb(err); } catch { /* listener errors must not break rendering */ }
                }
            }
            this._renderRequested = true;
            this._schedule();
        }
    }

    /** The last rendered style state for the current row (to suppress redundant ANSI reset/apply). */
    private _lastStyleState: {
        bold: boolean;
        dim: boolean;
        italic: boolean;
        underline: boolean;
        strikethrough: boolean;
        inverse: boolean;
        fg: Color;
        bg: Color;
    } | null = null;

    private _stylesEqual(cell: Cell): boolean {
        const last = this._lastStyleState;
        if (!last) return false;

        return last.bold === cell.bold &&
            last.dim === cell.dim &&
            last.italic === cell.italic &&
            last.underline === cell.underline &&
            last.strikethrough === cell.strikethrough &&
            last.inverse === cell.inverse &&
            this._colorsEqual(last.fg, cell.fg) &&
            this._colorsEqual(last.bg, cell.bg);
    }

    private _colorsEqual(a: Color, b: Color): boolean {
        if (a.type !== b.type) return false;

        if (a.type === 'none') return true;
        if (a.type === 'named' && b.type === 'named') return a.name === b.name;
        if (a.type === 'ansi256' && b.type === 'ansi256') return a.code === b.code;
        if (a.type === 'rgb' && b.type === 'rgb') return a.r === b.r && a.g === b.g && a.b === b.b;
        if (a.type === 'hex' && b.type === 'hex') return a.hex.toLowerCase() === b.hex.toLowerCase();
        return false;
    }

    /**
     * Generate the ANSI escape sequence to render a single cell.
     * Skips ansiReset + re-apply when the adjacent cell has identical style.
     */
    private _renderCell(cell: Cell): string {
        let seq = '';

        if (!this._stylesEqual(cell)) {
            // Emit only what changed. A reset is needed only to turn an attribute off
            // (or when the terminal state is unknown); otherwise add attributes and
            // switch colors in place instead of resetting before every cell.
            const last = this._lastStyleState;
            const reset = !last
                || (last.bold && !cell.bold) || (last.dim && !cell.dim)
                || (last.italic && !cell.italic) || (last.underline && !cell.underline)
                || (last.strikethrough && !cell.strikethrough) || (last.inverse && !cell.inverse);
            const base = reset ? null : last;
            if (reset) seq += ansiReset;
            if (cell.bold && !base?.bold) seq += '\x1b[1m';
            if (cell.dim && !base?.dim) seq += '\x1b[2m';
            if (cell.italic && !base?.italic) seq += '\x1b[3m';
            if (cell.underline && !base?.underline) seq += '\x1b[4m';
            if (cell.strikethrough && !base?.strikethrough) seq += '\x1b[9m';
            if (cell.inverse && !base?.inverse) seq += '\x1b[7m';
            if (!base || !this._colorsEqual(base.fg, cell.fg)) {
                // After a reset the fg is already default; otherwise switching to 'none' needs 39.
                seq += cell.fg.type === 'none' ? (base ? '\x1b[39m' : '') : colorToAnsiFg(cell.fg, this._colorDepth);
            }
            if (!base || !this._colorsEqual(base.bg, cell.bg)) {
                seq += cell.bg.type === 'none' ? (base ? '\x1b[49m' : '') : colorToAnsiBg(cell.bg, this._colorDepth);
            }
            this._lastStyleState = {
                bold: cell.bold,
                dim: cell.dim,
                italic: cell.italic,
                underline: cell.underline,
                strikethrough: cell.strikethrough,
                inverse: cell.inverse,
                fg: cell.fg,
                bg: cell.bg,
            };
        }

        // Write the character (sanitized to prevent escape injection)
        const ch = cell.char;
        const code = ch.length === 1 ? ch.charCodeAt(0) : -1;
        seq += code >= 0x20 && code < 0x7f ? ch : (stripAnsiControl(ch) || ' ');
        return seq;
    }

    /**
     * If a span starts at a width-0 continuation cell (the second half of a
     * wide character), adjust backward to the preceding cell so the cursor
     * is placed at a valid column boundary.
     */
    private static _adjustSpanStart(col: number, row: Cell[]): number {
        while (col > 0 && row[col].width === 0) {
            col--;
        }
        return col;
    }

    /**
     * Render only the changed spans within a single row (cell-level granularity).
     * Uses moveTo to position the cursor at the start of each changed span.
     */
    private _renderDiffLine(row: number, front: Cell[][], back: Cell[][], cols: number): string {
        let output = '';
        let spanStart = -1;

        for (let c = 0; c < cols; c++) {
            const changed = !cellsEqual(front[row][c], back[row][c]);
            // Skip continuation cells (right half of wide chars) if they haven't changed.
            // If they have changed, we must process them so we can adjust the span start back to the primary cell.
            if (back[row][c].width === 0 && !changed) continue;
            if (changed && spanStart === -1) {
                spanStart = c; // start a new changed span
            } else if (!changed && spanStart !== -1) {
                // flush the span
                const adjustedStart = Renderer._adjustSpanStart(spanStart, back[row]);
                output += moveTo(adjustedStart, row);
                for (let sc = adjustedStart; sc < c; sc++) {
                    const cell = back[row][sc];
                    if (cell.width === 0) continue;
                    output += this._renderCell(cell);
                }
                spanStart = -1;
            }
        }

        // flush trailing span
        if (spanStart !== -1) {
            const adjustedStart = Renderer._adjustSpanStart(spanStart, back[row]);
            output += moveTo(adjustedStart, row);
            for (let sc = adjustedStart; sc < cols; sc++) {
                const cell = back[row][sc];
                if (cell.width === 0) continue;
                output += this._renderCell(cell);
            }
        }

        return output;
    }

    private _renderLine(row: number): string {
        let output = '';
        for (let c = 0; c < this._screen.cols; c++) {
            const cell = this._screen.back[row][c];
            if (cell.width === 0) continue;
            output += this._renderCell(cell);
        }
        return output;
    }

    private _emitStats(start: number, bufferedLogs: string | null, output: string): void {
        if (this._callbacks.size === 0) return;

        const durationMs = performance.now() - start;
        const { front, back, cols, rows } = this._screen;
        let cellsChanged = 0;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                if (!cellsEqual(front[r][c], back[r][c])) {
                    cellsChanged++;
                }
            }
        }

        const bytesWritten = (bufferedLogs ? Buffer.byteLength(bufferedLogs) : 0) + Buffer.byteLength(output);

        const stats: FrameStats = {
            cellsChanged,
            bytesWritten,
            durationMs: Math.max(0, durationMs),
        };

        for (const cb of this._callbacks) {
            try {
                cb(stats);
            } catch {
                // Callback errors must not break rendering
            }
        }
    }
}
