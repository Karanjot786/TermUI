// ─────────────────────────────────────────────────────
// @termuijs/core — Screen buffer (double-buffered cell grid)
// ─────────────────────────────────────────────────────

import { type Color, type ColorDepth, colorToRgb, packColor } from '../style/Color.js';
import { stringWidth, segmenter, isPrintableAscii } from '../utils/unicode.js';
import { stripAnsiControl } from '../utils/ansi.js';
import { stripAnsiEscapes, sanitizeForDisplay } from './sanitize.js';
import { caps } from './env-caps.js';

const EMPTY_COLOR: Color = Object.freeze({ type: 'none' } as const);

/**
 * A single cell in the terminal grid.
 */
export interface Cell {
    /** The character displayed (single grapheme cluster) */
    char: string;
    /** Foreground color */
    fg: Color;
    /** Background color */
    bg: Color;
    /** Bold text */
    bold: boolean;
    /** Italic text */
    italic: boolean;
    /** Underline text */
    underline: boolean;
    /** Dim text */
    dim: boolean;
    /** Strikethrough text */
    strikethrough: boolean;
    /** Inverse colors */
    inverse: boolean;
    /**
     * Visual width of this cell.
     * - 1 for normal characters
     * - 2 for wide chars (CJK/emoji) — the next cell is a "continuation" cell
     * - 0 for continuation cells (second half of a wide char)
     */
    width: number;
    /** Optional OSC 8 hyperlink target for this cell. */
    link?: string;
    /** DevTools Widget ID for Inspector Mode */
    debugWidgetId?: string;
}

/** Create a blank cell with default attributes */
export function emptyCell(): Cell {
    return {
        char: ' ',
        fg: EMPTY_COLOR,
        bg: EMPTY_COLOR,
        bold: false,
        italic: false,
        underline: false,
        dim: false,
        strikethrough: false,
        inverse: false,
        width: 1,
        link: undefined,
        debugWidgetId: undefined,
    };
}

/** Reset a cell in-place to default attributes (avoids allocation). */
export function resetCell(cell: Cell): void {
    cell.char = ' ';
    cell.fg = EMPTY_COLOR;
    cell.bg = EMPTY_COLOR;
    cell.bold = false;
    cell.italic = false;
    cell.underline = false;
    cell.dim = false;
    cell.strikethrough = false;
    cell.inverse = false;
    cell.width = 1;
    cell.link = undefined;
    cell.debugWidgetId = undefined;
}

/** Check if two cells are visually identical */
export function cellsEqual(a: Cell, b: Cell): boolean {
    return (
        a.char === b.char &&
        a.bold === b.bold &&
        a.italic === b.italic &&
        a.underline === b.underline &&
        a.dim === b.dim &&
        a.strikethrough === b.strikethrough &&
        a.inverse === b.inverse &&
        a.width === b.width &&
        a.link === b.link &&
        colorsEqual(a.fg, b.fg) &&
        colorsEqual(a.bg, b.bg)
    );
}

function colorsEqual(a: Color, b: Color): boolean {
    if (a === b) return true; // colors are usually shared (theme) objects
    if (a.type !== b.type) return false;
    switch (a.type) {
        case 'none': return true;
        case 'named': return a.name === (b as typeof a).name;
        case 'ansi256': return a.code === (b as typeof a).code;
        case 'rgb': return a.r === (b as typeof a).r && a.g === (b as typeof a).g && a.b === (b as typeof a).b;
        case 'hex': return a.hex.toLowerCase() === (b as typeof a).hex.toLowerCase();
    }
}

/** ASCII hex digit char code -> 0-15, branch-free-ish (no string allocation). */
function hexDigit(code: number): number {
    // '0'-'9' = 48-57, 'A'-'F' = 65-70, 'a'-'f' = 97-102
    return code >= 97 ? code - 87 : code >= 65 ? code - 55 : code - 48;
}

function hashColor(color: Color, hash: number): number {
    switch (color.type) {
        case 'none':    return ((hash << 3) - hash) | 0;
        case 'named':   return ((hash << 5) - hash + color.name.charCodeAt(0) * 256 + color.name.charCodeAt(color.name.length - 1)) | 0;
        case 'ansi256': return ((hash << 7) - hash + color.code) | 0;
        case 'rgb':     return ((hash << 9) - hash + color.r * 65536 + color.g * 256 + color.b) | 0;
        case 'hex':     {
            // '#rrggbb' — decode the 3 byte pairs directly via charCodeAt instead of
            // looping over the string (this runs per-cell in the render hot path).
            const s = color.hex;
            const r = (hexDigit(s.charCodeAt(1)) << 4) | hexDigit(s.charCodeAt(2));
            const g = (hexDigit(s.charCodeAt(3)) << 4) | hexDigit(s.charCodeAt(4));
            const b = (hexDigit(s.charCodeAt(5)) << 4) | hexDigit(s.charCodeAt(6));
            return ((hash << 9) - hash + r * 65536 + g * 256 + b) | 0;
        }
    }
}

/**
 * Double-buffered 2D cell grid for the terminal.
 *
 * - `front` = what's currently displayed on screen
 * - `back` = what we're building for the next frame
 *
 * After rendering, the renderer diffs `front` vs `back` and only emits
 * changes, then swaps the buffers.
 */
export class Screen {
    private _cols: number;
    private _rows: number;
    private _previousLines: string[] = [];
    private _lastRenderedHeight = 0;

     get lastRenderedHeight(): number {
     return this._lastRenderedHeight;
     }
     set lastRenderedHeight(value: number) {
     this._lastRenderedHeight = value;
     }
    private _previousStyleLines: string[] = [];
    private _front: Cell[][];
    private _back: Cell[][];

    // ── Packed mirror (native render engines) ─────────────────────────────
    // When enabled, every write to the back buffer is also packed into a
    // Uint32Array (4 x u32 per cell: glyph, fg, bg, attrs), so a native engine
    // can diff it without re-packing every Cell object each frame. A buffer
    // whose Cell objects may have been changed behind Screen's back (anything
    // that read `back`/`front` directly) is marked stale and re-packed in full.
    private _pack: PackOptions | null = null;
    private _pBack: Uint32Array | null = null;
    private _pFront: Uint32Array | null = null;
    private _pBackStale = true;
    private _pFrontStale = true;
    private _graphemes = new Map<string, number>();
    private _fgMemo: Color | null = null;
    private _fgMemoVal = 0;
    private _bgMemo: Color | null = null;
    private _bgMemoVal = 0;

    /**
     * Render epoch counter. Incremented on every swap so downstream consumers
     * (e.g. Renderer._flush) can detect and skip stale frames from a previous
     * epoch, preventing double-swap corruption.
     */
    private _epoch = 0;

    /** True while swap() is executing to prevent re-entrant double-swap corruption. */
    private _swapping = false;

    /** The epoch captured at the start of the current flush cycle. */
    private _flushEpoch = -1;
    /** Bumped whenever the front buffer stops matching the terminal (invalidate, resize). */
    invalidations = 0;

    /**
     * Stack of clipping regions. When non-empty, setCell/writeString
     * only write to cells within the topmost clip rectangle.
     */
    private _clipStack: Array<{ x: number; y: number; width: number; height: number }> = [];

    private _translateYStack: number[] = [];
    private _translateY = 0;

    /**
     * Queue of raw ANSI/OSC sequences to be emitted verbatim after the
     * current frame is flushed to the terminal.  Populated by writeAnsi()
     * (e.g. from VTE a11y escape sequences) and drained by Renderer._flush()
     * via drainAnsiQueue() so that all output travels through the same
     * Terminal.writeSync pipeline instead of bypassing it with
     * process.stdout.write.
     */
    private _ansiQueue: string[] = [];

    constructor(cols: number, rows: number) {
        this._cols = cols;
        this._rows = rows;
        this._front = this._createGrid(cols, rows);
        this._back = this._createGrid(cols, rows);
    }

    /**
     * What's currently displayed. Mutating these cells directly is allowed but
     * makes the next native frame re-pack the whole buffer; prefer setCell.
     */
    get front(): Cell[][] {
        this._pFrontStale = true;
        return this._front;
    }
    set front(grid: Cell[][]) {
        this._pFrontStale = true;
        this._front = grid;
    }

    /**
     * The frame being built. Mutating these cells directly is allowed but makes
     * the next native frame re-pack the whole buffer; prefer setCell/writeString,
     * or call syncCell() after a direct change.
     */
    get back(): Cell[][] {
        this._pBackStale = true;
        return this._back;
    }
    set back(grid: Cell[][]) {
        this._pBackStale = true;
        this._back = grid;
    }

    /** Read-only view of the back buffer that keeps the packed mirror valid. Do not mutate. */
    peekBack(): readonly (readonly Readonly<Cell>[])[] {
        return this._back;
    }

    /** Read-only view of the front buffer that keeps the packed mirror valid. Do not mutate. */
    peekFront(): readonly (readonly Readonly<Cell>[])[] {
        return this._front;
    }

    /**
     * Keep a packed Uint32Array mirror of the back buffer for a native engine.
     * `intern` maps a multi-codepoint grapheme to a glyph id (0 = can't).
     * Pass null to stop packing.
     */
    setPacking(options: PackOptions | null): void {
        this._pack = options;
        this._graphemes.clear();
        this._fgMemo = this._bgMemo = null;
        if (!options) {
            this._pBack = this._pFront = null;
            return;
        }
        const n = this._cols * this._rows * PACK_STRIDE;
        this._pBack = new Uint32Array(n);
        this._pFront = new Uint32Array(n);
        this._pBackStale = this._pFrontStale = true;
    }

    /**
     * The packed back buffer (4 x u32 per cell), re-packing it in full first if
     * it may be out of date. Returns null when packing is off or a cell can't be
     * represented (a multi-codepoint grapheme the engine couldn't intern).
     */
    packBack(): Uint32Array | null {
        const out = this._pBack;
        if (!out) return null;
        if (this._pBackStale) {
            const back = this._back;
            for (let r = 0, o = 0; r < this._rows; r++) {
                const row = back[r];
                for (let c = 0; c < this._cols; c++, o += PACK_STRIDE) {
                    if (!this._packCell(row[c], out, o)) return null;
                }
            }
            this._pBackStale = false;
        }
        return out;
    }

    /** Re-pack one back-buffer cell after changing its Cell object directly. */
    syncCell(col: number, row: number): void {
        if (this._pBack && col >= 0 && col < this._cols && row >= 0 && row < this._rows) {
            if (!this._packCell(this._back[row][col], this._pBack, (row * this._cols + col) * PACK_STRIDE)) {
                this._pBackStale = true;
            }
        }
    }

    /** Pack a cell into out[o..o+4]. False when its grapheme can't be represented. */
    private _packCell(cell: Cell, out: Uint32Array, o: number): boolean {
        const width = cell.width ?? 1;
        let cp = 0;
        if (width !== 0) {
            const ch = cell.char || ' ';
            cp = ch.length === 1 ? ch.charCodeAt(0) : ch.codePointAt(0)!;
            if (ch.length > (cp > 0xFFFF ? 2 : 1)) {
                // Multi-codepoint grapheme: use the engine's interned glyph id.
                let id = this._graphemes.get(ch);
                if (id === undefined) {
                    id = this._pack!.intern?.(ch) ?? 0;
                    if (id === 0) return false;
                    this._graphemes.set(ch, id);
                }
                cp = id >>> 0;
            } else if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) {
                cp = 0x20; // control characters are never drawn
            }
        }
        out[o] = cp;
        const fg = cell.fg, bg = cell.bg;
        if (fg !== this._fgMemo) {
            this._fgMemo = fg;
            this._fgMemoVal = !fg || fg.type === 'none' ? 0 : packColor(fg, this._pack!.depth);
        }
        if (bg !== this._bgMemo) {
            this._bgMemo = bg;
            this._bgMemoVal = !bg || bg.type === 'none' ? 0 : packColor(bg, this._pack!.depth);
        }
        out[o + 1] = this._fgMemoVal;
        out[o + 2] = this._bgMemoVal;
        out[o + 3] = (cell.bold ? 1 : 0) | (cell.dim ? 2 : 0) | (cell.italic ? 4 : 0)
            | (cell.underline ? 8 : 0) | (cell.inverse ? 16 : 0) | (cell.strikethrough ? 32 : 0)
            | ((width & 3) << 8);
        return true;
    }

    /** Retrieve a read-only copy of the cell at (x, y) from the back buffer. */
    getCell(x: number, y: number): Readonly<Cell> | undefined {
        x = Math.floor(x);
        y = Math.floor(y);
        if (!(x >= 0 && x < this._cols && y >= 0 && y < this._rows)) return undefined;
        return this._back[y][x];
    }

    /** Serialize a back-buffer row to a plain string (skips continuation cells). */
    getLine(row: number): string {
        if (row < 0 || row >= this._rows) return '';
        return this._back[row]
            .filter(cell => cell.width !== 0)
            .map(cell => cell.char || ' ')
            .join('');
    }

    /**
     * Serialize the style attributes of a back-buffer row into a
     * fingerprint string. When the characters are identical but the
     * styles differ (color, bold, italic, etc.), this fingerprint
     * changes, allowing the diff renderer to detect style-only updates.
     */
    getStyleLine(row: number): string {
        if (row < 0 || row >= this._rows) return '';
        let hash = 0;
        for (const cell of this._back[row]) {
            if (cell.width === 0) continue;
            
            hash = hashColor(cell.fg, hash);
            hash = hashColor(cell.bg, hash);
            
            const bits =
                (cell.bold ? 1 : 0) |
                (cell.italic ? 2 : 0) |
                (cell.underline ? 4 : 0) |
                (cell.dim ? 8 : 0) |
                (cell.strikethrough ? 16 : 0) |
                (cell.inverse ? 32 : 0);
                
            hash = ((hash << 7) - hash + bits) | 0;
            
            if (cell.link) {
                for (let i = 0; i < cell.link.length; i++)
                    hash = ((hash << 5) - hash + cell.link.charCodeAt(i)) | 0;
            }
        }
        return String(hash);
    }

    /** Return the saved line string for the given row (empty before first saveLines call). */
    getPreviousLine(row: number): string {
        return this._previousLines[row] ?? '';
    }

    /** Return the saved style fingerprint for the given row. */
    getPreviousStyleLine(row: number): string {
        return this._previousStyleLines[row] ?? '';
    }

    /** Snapshot the current back-buffer line strings for use by diffRenderer. */
    saveLines(): void {
        this._previousLines = [];
        this._previousStyleLines = [];
        for (let r = 0; r < this._rows; r++) {
            this._previousLines.push(this.getLine(r));
            this._previousStyleLines.push(this.getStyleLine(r));
        }
    }

    get cols(): number { return this._cols; }
    get rows(): number { return this._rows; }

    /**
     * Push a clipping region onto the stack.
     * All subsequent setCell/writeString calls will be constrained
     * to cells within this rectangle. Clips are intersected with
     * any parent clip already on the stack (nested clipping).
     */
    pushClip(region: { x: number; y: number; width: number; height: number }): void {
        // Convert region from absolute to the current visual coordinate space.
        // setCell applies _translateY before checking the clip stack, so stored
        // clip regions must be in the same visual space for the check to be correct.
        const adjustedRegion = {
            x: region.x,
            y: region.y + this._translateY,
            width: region.width,
            height: region.height,
        };
        if (this._clipStack.length > 0) {
            // Intersect with the current clip
            const parent = this._clipStack[this._clipStack.length - 1];
            const x = Math.max(adjustedRegion.x, parent.x);
            const y = Math.max(adjustedRegion.y, parent.y);
            const right = Math.min(adjustedRegion.x + adjustedRegion.width, parent.x + parent.width);
            const bottom = Math.min(adjustedRegion.y + adjustedRegion.height, parent.y + parent.height);
            if (right <= x || bottom <= y) {
                // Fully clipped — push a zero-size region
                this._clipStack.push({ x: 0, y: 0, width: 0, height: 0 });
            } else {
                this._clipStack.push({ x, y, width: right - x, height: bottom - y });
            }
        } else {
            this._clipStack.push({ ...adjustedRegion });
        }
    }

    /**
     * Pop the most recent clipping region from the stack.
     */
    popClip(): void {
        this._clipStack.pop();
    }

    /**
     * Get the current active clip region, or null if no clip is active.
     */
    get activeClip(): { x: number; y: number; width: number; height: number } | null {
        return this._clipStack.length > 0
            ? this._clipStack[this._clipStack.length - 1]
            : null;
    }

    pushTranslateY(offset: number): void {
        this._translateYStack.push(offset);
        this._translateY += offset;
    }

    popTranslateY(): void {
        const offset = this._translateYStack.pop() ?? 0;
        this._translateY -= offset;
    }

    /**
     * Write a cell to the back buffer at position (col, row).
     */
    setCell(col: number, row: number, cell: Partial<Cell>): void {
        // Floor to integers — layout engine may produce fractional values
        col = Math.floor(col);
        row = Math.floor(row);
        // Apply Y translation before bounds/clip checks
        row += this._translateY;
        // Use positive range check (NaN fails >= 0, preventing NaN indices)
        if (!(col >= 0 && col < this._cols && row >= 0 && row < this._rows)) return;

        // Enforce clip region
        if (this._clipStack.length > 0) {
            const clip = this._clipStack[this._clipStack.length - 1];
            if (col < clip.x || col >= clip.x + clip.width ||
                row < clip.y || row >= clip.y + clip.height) {
                return; // Outside active clip — silently discard
            }
        }

        const existing = this._back[row][col];
        Object.assign(existing, cell);
        if (cell.char !== undefined) {
            const sanitizedChar = stripAnsiControl(cell.char);
            if (sanitizedChar !== cell.char) existing.char = sanitizedChar;
        }
        if (this._pBack && !this._packCell(existing, this._pBack, (row * this._cols + col) * PACK_STRIDE)) {
            this._pBackStale = true;
        }
    }

    /**
     * Write one already-sanitized glyph at a column of an absolute (translated)
     * row: same bounds/clip rules as setCell, without a per-call style object.
     */
    private _put(col: number, row: number, char: string, width: number, style: object): void {
        if (!(col >= 0 && col < this._cols)) return;
        if (this._clipStack.length > 0) {
            const clip = this._clipStack[this._clipStack.length - 1];
            if (col < clip.x || col >= clip.x + clip.width ||
                row < clip.y || row >= clip.y + clip.height) {
                return;
            }
        }
        const existing = this._back[row][col];
        existing.char = char;
        existing.width = width;
        Object.assign(existing, style);
        if (this._pBack && !this._packCell(existing, this._pBack, (row * this._cols + col) * PACK_STRIDE)) {
            this._pBackStale = true;
        }
    }

    /**
     * Write a string to the back buffer starting at (col, row).
     * Applies the provided style attributes to each character.
     */
    writeString(
        col: number,
        row: number,
        str: string,
        style: Partial<Omit<Cell, 'char' | 'width'>> = {},
    ): void {
        row = Math.floor(row);
        col = Math.floor(col);
        const absoluteRow = row + this._translateY;
        if (!(absoluteRow >= 0 && absoluteRow < this._rows)) return;

        // Strip ANSI control sequences from user-supplied content to prevent escape injection
        const safeStr = stripAnsiEscapes(str);
        let x = col;

        // Fast path: printable ASCII is one cell per character, no segmentation.
        if (isPrintableAscii(safeStr)) {
            const start = Math.max(0, -x);
            const end = Math.min(safeStr.length, this._cols - x);
            for (let i = start; i < end; i++) {
                this._put(x + i, absoluteRow, safeStr[i], 1, style);
            }
            return;
        }
        
        const segments = segmenter.segment(safeStr);
        for (const { segment } of segments) {
            if (x >= this._cols) break;

            let finalChar = segment;
            // Measure the visual width with the shared unicode utility
            let width = stringWidth(segment);

            // Advance past off-screen-left cells by the real width
            if (x < 0) { x += width; continue; }

            // Fallback for terminals without wide-character support
            if (width > 1 && !caps.unicode) {
                finalChar = '*'; // safe single-cell substitute
                width = 1;
            }

            // Skip zero-width characters (combining marks) so they do not overwrite
            if (width === 0) continue;

            this._put(x, absoluteRow, stripAnsiControl(finalChar), width, style);

            // Mark continuation cells for wide characters
            for (let i = 1; i < width; i++) {
                if (x + i < this._cols) {
                    this._put(x + i, absoluteRow, '', 0, style);
                }
            }

            x += width;
        }
    }

    /**
     * Write a string to the back buffer.
     *
     * TermUI's cell grid does not interpret inline ANSI codes — colors and
     * attributes are applied via the `style` param / cell attrs, not via
     * escape sequences embedded in `str`. Any escape sequences in `str`
     * (including SGR) would only render as visible garbage characters, so
     * this method currently delegates to `writeString`, which strips all of
     * them — identical behavior to calling `writeString` directly. It exists
     * as a distinct, forward-compatible entry point in case formatted-string
     * support is added later; it does not currently preserve SGR.
     */
    writeFormattedString(
        col: number,
        row: number,
        str: string,
        style: Partial<Omit<Cell, 'char' | 'width'>> = {},
    ): void {
        // Delegate to writeString — the cell grid cannot interpret inline
        // ANSI codes, so all text paths must be sanitized.
        this.writeString(col, row, str, style);
    }

    /**
     * Clear the back buffer to all empty cells.
     */
    clear(): void {
        this._clipStack = [];
        const back = this._back;
        for (let r = 0; r < this._rows; r++) {
            const row = back[r];
            for (let c = 0; c < this._cols; c++) {
                resetCell(row[c]);
            }
        }
        if (this._pBack) {
            fillBlank(this._pBack);
            this._pBackStale = false;
            this._fgMemo = this._bgMemo = null; // once a frame, in case a color object was mutated
        }
    }

    /** Clear a rectangle of the back buffer (clipped to the screen) to empty cells. */
    clearRect(rect: { x: number; y: number; width: number; height: number }): void {
        const x0 = Math.max(0, Math.floor(rect.x)), x1 = Math.min(this._cols, Math.floor(rect.x + rect.width));
        const y0 = Math.max(0, Math.floor(rect.y)), y1 = Math.min(this._rows, Math.floor(rect.y + rect.height));
        const p = this._pBack;
        for (let r = y0; r < y1; r++) {
            const row = this._back[r];
            for (let c = x0; c < x1; c++) {
                resetCell(row[c]);
                if (p) {
                    const o = (r * this._cols + c) * PACK_STRIDE;
                    p[o] = 0x20; p[o + 1] = 0; p[o + 2] = 0; p[o + 3] = 1 << 8;
                }
            }
        }
    }

    /**
     * Copy the front buffer (the frame on screen) into the back buffer, so the next
     * frame can be painted incrementally on top of the last one after a swap.
     */
    copyFrontToBack(): void {
        for (let r = 0; r < this._rows; r++) {
            const src = this._front[r], dst = this._back[r];
            for (let c = 0; c < this._cols; c++) {
                const a = src[c], b = dst[c];
                b.char = a.char; b.fg = a.fg; b.bg = a.bg; b.bold = a.bold; b.italic = a.italic;
                b.underline = a.underline; b.dim = a.dim; b.strikethrough = a.strikethrough;
                b.inverse = a.inverse; b.width = a.width; b.link = a.link; b.debugWidgetId = a.debugWidgetId;
            }
        }
        if (this._pBack && this._pFront) {
            this._pBack.set(this._pFront);
            this._pBackStale = this._pFrontStale;
        }
    }

    /** Current render epoch — incremented after each swap. */
    get epoch(): number {
        return this._epoch;
    }

    /** The epoch captured at the start of the current flush cycle. */
    get flushEpoch(): number {
        return this._flushEpoch;
    }
    set flushEpoch(value: number) {
        this._flushEpoch = value;
    }

    /**
     * Swap front and back buffers. Called after rendering diffs.
     * Uses mutual exclusion to prevent double-swap corruption when
     * _flush() is called concurrently (e.g. from duplicate setImmediate
     * callbacks).
     */
    swap(): void {
        if (this._swapping) return;
        this._swapping = true;
        try {
            const temp = this._front;
            this._front = this._back;
            this._back = temp;
            const p = this._pFront;
            this._pFront = this._pBack;
            this._pBack = p;
            const stale = this._pFrontStale;
            this._pFrontStale = this._pBackStale;
            this._pBackStale = stale;
            this._epoch++;
        } finally {
            this._swapping = false;
        }
    }

    /**
     * Resize the screen. Clears both buffers.
     */
    resize(cols: number, rows: number): void {
        this.invalidations++;
        this._cols = cols;
        this._rows = rows;
        this._front = this._createGrid(cols, rows);
        this._back = this._createGrid(cols, rows);
        if (this._pack) {
            const n = cols * rows * PACK_STRIDE;
            this._pBack = fillBlank(new Uint32Array(n));
            this._pFront = fillBlank(new Uint32Array(n));
            this._pBackStale = this._pFrontStale = false;
        }
        this._previousLines = [];
        this._previousStyleLines = [];
        this._clipStack = [];
        this._translateYStack = [];
        this._translateY = 0;
        this._ansiQueue = [];
        this._flushEpoch = -1;
        this._swapping = false;
        this._backdropFilters = [];
    }

    /**
     * Clear the front buffer (marks everything as "needs redraw").
     * Mutates cells in-place to avoid GC pressure from object allocation.
     */
    invalidate(): void {
        this.invalidations++;
        for (let r = 0; r < this._rows; r++) {
            const row = this._front[r];
            for (let c = 0; c < this._cols; c++) {
                resetCell(row[c]);
                row[c].char = '\0'; // force diff
            }
        }
        // '\0' packs as a blank cell; the renderer tracks invalidations itself.
        if (this._pFront) {
            fillBlank(this._pFront);
            this._pFrontStale = false;
        }
    }

    /**
     * Export current screen as ANSI snapshot text.
     */
    exportANSI(): string {
        const lines: string[] = [];

        for (let r = 0; r < this._rows; r++) {
            lines.push(this.getLine(r));
        }

        return lines.join('\n');
    }

    /**
     * Export current screen as SVG.
     */
    exportSVG(): string {
        const bgElements: string[] = [];
        const textElements: string[] = [];

        for (let r = 0; r < this._rows; r++) {
            for (let c = 0; c < this._cols; c++) {
                const cell = this._back[r][c];
                if (cell.width === 0) {
                    continue;
                }

                // Resolve colors (considering inverse)
                let fg = cell.fg;
                let bg = cell.bg;
                if (cell.inverse) {
                    fg = cell.bg;
                    bg = cell.fg;
                }

                let fgHex = '#ffffff';
                if (fg.type !== 'none') {
                    fgHex = rgbToHex(colorToRgb(fg));
                } else if (cell.inverse) {
                    fgHex = '#000000';
                }

                let bgHex: string | null = null;
                if (bg.type !== 'none') {
                    bgHex = rgbToHex(colorToRgb(bg));
                } else if (cell.inverse) {
                    bgHex = '#ffffff';
                }

                // Draw background
                if (bgHex) {
                    const rectWidth = cell.width * 8;
                    bgElements.push(
                        `    <rect x="${c * 8}" y="${r * 16}" width="${rectWidth}" height="16" fill="${bgHex}" />`
                    );
                }

                // Draw text
                const char = cell.char;
                if (char && char !== ' ' && char !== '\0') {
                    const escaped = escapeXml(char);
                    const attrs: string[] = [];
                    
                    if (cell.bold) attrs.push('font-weight="bold"');
                    if (cell.italic) attrs.push('font-style="italic"');
                    
                    const decors: string[] = [];
                    if (cell.underline) decors.push('underline');
                    if (cell.strikethrough) decors.push('line-through');
                    if (decors.length > 0) {
                        attrs.push(`text-decoration="${decors.join(' ')}"`);
                    }
                    
                    if (cell.dim) {
                        attrs.push('opacity="0.6"');
                    }

                    const attrStr = attrs.length > 0 ? ' ' + attrs.join(' ') : '';
                    textElements.push(
                        `    <text x="${c * 8}" y="${r * 16 + 12}" fill="${fgHex}" font-family="monospace" font-size="14"${attrStr}>${escaped}</text>`
                    );
                }
            }
        }

        const lines = [
            `<svg xmlns="http://www.w3.org/2000/svg" width="${this._cols * 8}" height="${this._rows * 16}" xml:space="preserve">`,
            `    <rect width="${this._cols * 8}" height="${this._rows * 16}" fill="#121212" />`,
            ...bgElements,
            ...textElements,
            `</svg>`
        ];

        return lines.join('\n');
    }

    /**
     * Buffer a raw ANSI/OSC escape sequence to be written to the terminal
     * after the current frame is flushed.  Call this instead of
     * process.stdout.write() so that the sequence stays in the same
     * output pipeline as the rest of the rendered frame.
     */
    writeAnsi(seq: string): void {
        this._ansiQueue.push(seq);
    }

    /**
     * Return and clear all buffered ANSI sequences accumulated since the
     * last drain.  Called by Renderer._flush() after the frame is written.
     */
    drainAnsiQueue(): string {
        if (this._ansiQueue.length === 0) return '';
        const out = this._ansiQueue.join('');
        this._ansiQueue = [];
        return out;
    }

    private _createGrid(cols: number, rows: number): Cell[][] {
        const grid: Cell[][] = [];
        for (let r = 0; r < rows; r++) {
            const row: Cell[] = [];
            for (let c = 0; c < cols; c++) {
                row.push(emptyCell());
            }
            grid.push(row);
        }
        return grid;
    }

    private _backdropFilters: Array<{ x: number; y: number; width: number; height: number; }> = [];

    /**
     * Schedules a backdrop filter to be applied during the compositing pass.
     * The excluded rectangle will NOT be dimmed.
     */
    applyBackdropFilter(excludeRect: { x: number; y: number; width: number; height: number; }): void {
        this._backdropFilters.push({ ...excludeRect });
    }

    /**
     * Applies all scheduled backdrop filters in a render-order-independent way,
     * dimming any cell that falls outside of ALL scheduled exclude rectangles.
     * Called automatically by the App render loop. Returns true if any filter was applied.
     */
    flushBackdropFilters(): boolean {
        if (this._backdropFilters.length === 0) return false;

        for (let y = 0; y < this._rows; y++) {
            for (let x = 0; x < this._cols; x++) {
                let exclude = false;
                for (const rect of this._backdropFilters) {
                    if (x >= rect.x && x < rect.x + rect.width &&
                        y >= rect.y && y < rect.y + rect.height) {
                        exclude = true;
                        break;
                    }
                }
                if (!exclude) {
                    this.setCell(x, y, { dim: true });
                }
            }
        }
        
        this._backdropFilters = [];
        return true;
    }

}

/** u32 values per packed cell: glyph, fg, bg, attrs. */
export const PACK_STRIDE = 4;

/** Options for Screen's packed back-buffer mirror (see Screen.setPacking). */
export interface PackOptions {
    /** Color depth colors are packed at. */
    depth: ColorDepth;
    /** Glyph id for a multi-codepoint grapheme, or 0 when it can't be represented. */
    intern?: (grapheme: string) => number;
}

/** A blank packed buffer of the last size used; copied in with one memcpy per clear. */
let blankTemplate = new Uint32Array(0);

/** Fill a packed buffer with blank cells (space, default colors, width 1). */
function fillBlank(buf: Uint32Array): Uint32Array {
    if (blankTemplate.length !== buf.length) {
        blankTemplate = new Uint32Array(buf.length);
        for (let i = 0; i < buf.length; i += PACK_STRIDE) {
            blankTemplate[i] = 0x20;
            blankTemplate[i + 3] = 1 << 8;
        }
    }
    buf.set(blankTemplate);
    return buf;
}

function escapeXml(str: string): string {
    return str.replace(/[&<>"']/g, (m) => {
        switch (m) {
            case '&': return '&amp;';
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '"': return '&quot;';
            case "'": return '&apos;';
            default: return m;
        }
    });
}

function rgbToHex(rgb: [number, number, number]): string {
    const [r, g, b] = rgb;
    return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
}
