import { describe, it, expect } from 'vitest';
import { Screen } from './Screen.js';
import { Renderer, type NativeRenderEngine } from './Renderer.js';
import { ColorDepth } from '../style/Color.js';

function setup() {
    const screen = new Screen(4, 1);
    let written = '';
    const renderer = new Renderer({ colorDepth: ColorDepth.Ansi256, writeSync: (s: string) => { written += s; } } as any, screen, 60, true);
    const calls: { front: Uint32Array; back: Uint32Array }[] = [];
    const engine: NativeRenderEngine = {
        diffEncode: (front, back) => {
            calls.push({ front: front.slice(), back: back.slice() });
            front.set(back);
            return new TextEncoder().encode('<native>');
        },
    };
    renderer.setNativeEngine(engine);
    return { screen, renderer, calls, out: () => written };
}

describe('Renderer native engine path', () => {
    it('packs cells as glyph, fg, bg, attrs and writes the engine output', () => {
        const { screen, renderer, calls, out } = setup();
        screen.setCell(0, 0, { char: 'A', bold: true, underline: true, fg: { type: 'ansi256', code: 196 } });
        screen.setCell(1, 0, { char: '世', width: 2 });
        screen.setCell(2, 0, { char: '', width: 0 });
        renderer.renderNow();
        expect(out()).toBe('<native>');
        const b = calls[0].back;
        expect([b[0], b[1] >>> 24, b[1] & 0xff, b[2], b[3]]).toEqual(['A'.codePointAt(0), 1, 196, 0, 1 | 8 | (1 << 8)]);
        expect([b[4], (b[7] >> 8) & 3]).toEqual(['世'.codePointAt(0), 2]);
        expect(b[8]).toBe(0); // continuation cell
        // First native frame after setup: front is a "matches nothing" sentinel, forcing a full paint.
        expect(calls[0].front[0]).toBe(0xFFFFFFFF);
    });

    it('interns multi-codepoint graphemes when the engine supports it', () => {
        const { screen, renderer, calls } = setup();
        const interned: string[] = [];
        (renderer as any)._native.internGrapheme = (g: string) => { interned.push(g); return 0x8000_0000 | (interned.length - 1); };
        screen.setCell(0, 0, { char: '👋🏽', width: 2 });
        screen.setCell(1, 0, { char: '', width: 0 });
        renderer.renderNow();
        screen.setCell(0, 0, { char: '👋🏽', width: 2 });
        screen.setCell(2, 0, { char: 'z' });
        renderer.renderNow();
        expect(calls).toHaveLength(2);
        expect(calls[1].back[0]).toBe(0x8000_0000);
        expect(interned).toEqual(['👋🏽']); // interned once, then reused
    });

    it('falls back to TypeScript for multi-codepoint graphemes, then resyncs', () => {
        const { screen, renderer, calls, out } = setup();
        screen.setCell(0, 0, { char: '👋🏽', width: 2 });
        renderer.renderNow();
        expect(calls).toHaveLength(0);
        expect(out()).toContain('👋🏽');

        screen.setCell(0, 0, { char: 'x' });
        renderer.renderNow();
        expect(calls).toHaveLength(1);
        expect(calls[0].front[0]).toBe(0xFFFFFFFF);
    });
});
