import { describe, it, expect, vi } from 'vitest';
import { LayerManager } from './LayerManager.js';
import { Screen } from './Screen.js';

const cellAt = (s: Screen, x: number, y: number) => s.peekBack()[y][x];

describe('LayerManager layer lifecycle', () => {
    it('createLayer is idempotent and keeps the original zIndex', () => {
        const lm = new LayerManager(5, 3);
        const a = lm.createLayer('x', 10);
        const b = lm.createLayer('x', 99);
        expect(b).toBe(a);
        expect(b.zIndex).toBe(10);
        expect(lm.hasLayer('x')).toBe(true);
        expect(lm.cols).toBe(5);
        expect(lm.rows).toBe(3);
    });

    it('removeLayer notifies only when something was removed', () => {
        const lm = new LayerManager(5, 3);
        const dirty = vi.fn();
        lm.onDirty = dirty;
        lm.removeLayer('ghost');
        expect(dirty).not.toHaveBeenCalled();
        lm.createLayer('x', 1);
        lm.removeLayer('x');
        expect(dirty).toHaveBeenCalledTimes(1);
        expect(lm.getLayer('x')).toBeUndefined();
    });

    it('onDirty fires once per dirty cycle, not per cell', () => {
        const lm = new LayerManager(10, 2);
        lm.createLayer('o', 1);
        const dirty = vi.fn();
        lm.onDirty = dirty;
        lm.writeString('o', 0, 0, 'hello');
        expect(dirty).toHaveBeenCalledTimes(1);
        expect(lm.hasDirtyLayers()).toBe(true);
    });

    it('showing or hiding a layer asks for a frame, once per change', () => {
        const lm = new LayerManager(4, 2);
        const layer = lm.createLayer('o', 1);
        const dirty = vi.fn();
        lm.onDirty = dirty;
        layer.visible = false;
        layer.visible = false; // unchanged
        expect(dirty).toHaveBeenCalledTimes(1);
        layer.visible = true;
        expect(dirty).toHaveBeenCalledTimes(2);
    });

    it('hasDirtyLayers ignores invisible layers', () => {
        const lm = new LayerManager(5, 2);
        const layer = lm.createLayer('o', 1);
        lm.setCell('o', 0, 0, { char: 'x' });
        layer.visible = false;
        expect(lm.hasDirtyLayers()).toBe(false);
        layer.visible = true;
        expect(lm.hasDirtyLayers()).toBe(true);
    });
});

describe('LayerManager writes', () => {
    it('ignores writes to unknown layers and out-of-range or NaN coordinates', () => {
        const lm = new LayerManager(4, 2);
        lm.createLayer('o', 1);
        lm.setCell('none', 0, 0, { char: 'x' });
        lm.writeString('none', 0, 0, 'x');
        lm.setCell('o', -1, 0, { char: 'x' });
        lm.setCell('o', 4, 0, { char: 'x' });
        lm.setCell('o', 0, 2, { char: 'x' });
        lm.setCell('o', NaN, 0, { char: 'x' });
        lm.writeString('o', 0, -1, 'x');
        lm.writeString('o', 0, 2, 'x');
        expect(lm.getLayer('o')!.dirtyRegion).toBeNull();
    });

    it('floors fractional coordinates', () => {
        const lm = new LayerManager(4, 2);
        lm.createLayer('o', 1);
        lm.setCell('o', 1.9, 0.9, { char: 'q' });
        expect(lm.getLayer('o')!.cells[0][1].char).toBe('q');
    });

    it('clips strings at the right edge and skips columns left of 0', () => {
        const lm = new LayerManager(4, 1);
        lm.createLayer('o', 1);
        lm.writeString('o', 2, 0, 'abcd');
        expect(lm.getLayer('o')!.cells[0].map(c => c.char)).toEqual([' ', ' ', 'a', 'b']);
        lm.clearLayer('o');
        lm.writeString('o', -2, 0, 'abcd');
        expect(lm.getLayer('o')!.cells[0].map(c => c.char)).toEqual(['c', 'd', ' ', ' ']);
    });

    it('a wide character straddling the left edge is dropped without shifting later text', () => {
        const lm = new LayerManager(4, 1);
        lm.createLayer('o', 1);
        lm.writeString('o', -1, 0, '中a');
        const chars = lm.getLayer('o')!.cells[0].map(c => c.char);
        // the glyph is dropped (never half-drawn); the following text keeps its true column
        expect(chars.slice(0, 2)).toEqual([' ', 'a']);
    });

    it('a wide character at the last column writes the glyph but no continuation', () => {
        const lm = new LayerManager(3, 1);
        lm.createLayer('o', 1);
        lm.writeString('o', 2, 0, '中');
        const cells = lm.getLayer('o')!.cells[0];
        expect(cells[2].char).toBe('中');
        expect(cells[2].width).toBe(2);
    });

    it('expands the dirty rect over disjoint writes', () => {
        const lm = new LayerManager(10, 6);
        lm.createLayer('o', 1);
        lm.setCell('o', 6, 4, { char: 'a' });
        lm.setCell('o', 2, 1, { char: 'b' });
        expect(lm.getLayer('o')!.dirtyRegion).toEqual({ x: 2, y: 1, width: 5, height: 4 });
    });
});

describe('LayerManager clearing', () => {
    it('clearLayer blanks cells, dirties the whole layer, and notifies', () => {
        const lm = new LayerManager(3, 2);
        lm.createLayer('o', 1);
        lm.setCell('o', 0, 0, { char: 'x' });
        const dirty = vi.fn();
        lm.onDirty = dirty;
        lm.clearLayer('o');
        expect(lm.getLayer('o')!.cells[0][0].char).toBe(' ');
        expect(lm.getLayer('o')!.dirtyRegion).toEqual({ x: 0, y: 0, width: 3, height: 2 });
        expect(dirty).toHaveBeenCalledTimes(1);
        lm.clearLayer('missing'); // no throw, no notify
        expect(dirty).toHaveBeenCalledTimes(1);
    });

    it('clearAll clears every layer', () => {
        const lm = new LayerManager(3, 1);
        lm.createLayer('a', 1);
        lm.createLayer('b', 2);
        lm.setCell('a', 0, 0, { char: 'x' });
        lm.setCell('b', 1, 0, { char: 'y' });
        lm.clearAll();
        expect(lm.getLayer('a')!.cells[0][0].char).toBe(' ');
        expect(lm.getLayer('b')!.cells[0][1].char).toBe(' ');
    });
});

describe('LayerManager compositing', () => {
    it('leaves transparent cells alone and overwrites opaque ones', () => {
        const screen = new Screen(5, 1);
        screen.writeString(0, 0, 'abcde');
        const lm = new LayerManager(5, 1);
        lm.createLayer('o', 1);
        lm.setCell('o', 1, 0, { char: 'X' });
        lm.composite(screen);
        expect(screen.peekBack()[0].map(c => c.char).join('')).toBe('aXcde');
    });

    it('a styled space is opaque (it hides what is below)', () => {
        const screen = new Screen(3, 1);
        screen.writeString(0, 0, 'abc');
        const lm = new LayerManager(3, 1);
        lm.createLayer('o', 1);
        lm.setCell('o', 1, 0, { char: ' ', bg: { type: 'named', name: 'red' } });
        lm.composite(screen);
        expect(cellAt(screen, 1, 0).char).toBe(' ');
        expect(cellAt(screen, 1, 0).bg).toEqual({ type: 'named', name: 'red' });
    });

    it('every text attribute makes an otherwise empty cell opaque', () => {
        for (const attr of ['bold', 'italic', 'underline', 'dim', 'strikethrough', 'inverse'] as const) {
            const screen = new Screen(2, 1);
            screen.writeString(0, 0, 'ab');
            const lm = new LayerManager(2, 1);
            lm.createLayer('o', 1);
            lm.setCell('o', 0, 0, { char: ' ', [attr]: true });
            lm.composite(screen);
            expect(cellAt(screen, 0, 0).char, attr).toBe(' ');
        }
        // fg set on a space also counts
        const screen = new Screen(2, 1);
        screen.writeString(0, 0, 'ab');
        const lm = new LayerManager(2, 1);
        lm.createLayer('o', 1);
        lm.setCell('o', 0, 0, { char: ' ', fg: { type: 'named', name: 'red' } });
        lm.composite(screen);
        expect(cellAt(screen, 0, 0).char).toBe(' ');
    });

    it('skips invisible and clean layers', () => {
        const screen = new Screen(3, 1);
        screen.writeString(0, 0, 'abc');
        const lm = new LayerManager(3, 1);
        const hidden = lm.createLayer('hidden', 1);
        lm.setCell('hidden', 0, 0, { char: 'H' });
        hidden.visible = false;
        lm.createLayer('clean', 2);
        lm.composite(screen);
        expect(screen.peekBack()[0].map(c => c.char).join('')).toBe('abc');
    });

    it('composites a wide glyph and its continuation atomically', () => {
        const screen = new Screen(4, 1);
        screen.writeString(0, 0, 'abcd');
        const lm = new LayerManager(4, 1);
        lm.createLayer('o', 1);
        lm.writeString('o', 1, 0, '中');
        lm.composite(screen);
        const row = screen.peekBack()[0];
        expect(row[1].char).toBe('中');
        expect(row[2].width).toBe(0);
        expect(row[3].char).toBe('d');
    });

    it('does not read past a dirty region larger than the screen after a shrink', () => {
        const screen = new Screen(2, 1);
        const lm = new LayerManager(4, 3);
        lm.createLayer('o', 1);
        lm.setCell('o', 3, 2, { char: 'z' });
        // composite onto a smaller screen: rows/cols missing in the screen are skipped
        expect(() => lm.composite(screen)).not.toThrow();
    });
});

describe('LayerManager hit grid', () => {
    it('clips regions to the grid and treats negative z-ordering correctly', () => {
        const lm = new LayerManager(4, 2);
        lm.clearHitGrid();
        lm.setHitRegion('big', -2, -2, 20, 20);
        expect(lm.hitTest(0, 0)).toBe('big');
        expect(lm.hitTest(3, 1)).toBe('big');
        lm.setHitRegion('under', 0, 0, 2, 2, -5);
        expect(lm.hitTest(0, 0)).toBe('big'); // lower z loses
    });

    it('floors fractional geometry and queries', () => {
        const lm = new LayerManager(6, 2);
        lm.clearHitGrid();
        lm.setHitRegion('w', 1.7, 0.2, 2.9, 1.9, 1);
        expect(lm.hitTest(1.1, 0.9)).toBe('w');
        expect(lm.hitTest(2.5, 0)).toBe('w');
        expect(lm.hitTest(3.5, 0)).toBeNull();
    });

    it('resize reallocates the hit grid, losing old ownership', () => {
        const lm = new LayerManager(4, 2);
        lm.clearHitGrid();
        lm.setHitRegion('w', 0, 0, 4, 2);
        lm.resize(8, 4);
        expect(lm.hitTest(0, 0)).toBeNull();
        expect(lm.hitTest(7, 3)).toBeNull();
        expect(lm.cols).toBe(8);
        lm.setHitRegion('w', 6, 3, 1, 1);
        expect(lm.hitTest(6, 3)).toBe('w');
    });
});
