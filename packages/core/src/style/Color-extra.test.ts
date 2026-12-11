import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    ColorDepth,
    parseColor,
    colorToRgb,
    colorToAnsiFg,
    colorToAnsiBg,
    detectColorDepth,
    relativeLuminance,
    contrastRatio,
    wcagLevel,
    validateThemeContrast,
    packColor,
    type Color,
} from './Color.js';
import { adjustForContrast } from './contrast.js';

const ENV_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'COLORTERM', 'TERM', 'TERM_PROGRAM'] as const;

describe('detectColorDepth precedence', () => {
    const saved: Record<string, string | undefined> = {};
    let ttyDesc: PropertyDescriptor | undefined;
    beforeEach(() => {
        for (const k of ENV_KEYS) {
            saved[k] = process.env[k];
            delete process.env[k];
        }
        ttyDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    });
    afterEach(() => {
        for (const k of ENV_KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        if (ttyDesc) Object.defineProperty(process.stdout, 'isTTY', ttyDesc);
        else delete (process.stdout as { isTTY?: boolean }).isTTY;
    });
    const setTty = (v: boolean) => Object.defineProperty(process.stdout, 'isTTY', { value: v, configurable: true });

    it('NO_COLOR wins over FORCE_COLOR and COLORTERM', () => {
        process.env.NO_COLOR = '1';
        process.env.FORCE_COLOR = '3';
        process.env.COLORTERM = 'truecolor';
        expect(detectColorDepth()).toBe(ColorDepth.None);
    });
    it('maps FORCE_COLOR levels 0..3+', () => {
        const cases: Array<[string, ColorDepth]> = [
            ['0', ColorDepth.None], ['1', ColorDepth.Basic], ['2', ColorDepth.Ansi256], ['3', ColorDepth.TrueColor], ['9', ColorDepth.TrueColor],
        ];
        for (const [v, want] of cases) {
            process.env.FORCE_COLOR = v;
            expect(detectColorDepth()).toBe(want);
        }
    });
    it('falls through when FORCE_COLOR is not numeric', () => {
        process.env.FORCE_COLOR = 'yes';
        process.env.COLORTERM = '24bit';
        expect(detectColorDepth()).toBe(ColorDepth.TrueColor);
    });
    it('COLORTERM truecolor and 24bit give true colour', () => {
        process.env.COLORTERM = 'truecolor';
        expect(detectColorDepth()).toBe(ColorDepth.TrueColor);
        process.env.COLORTERM = '24bit';
        expect(detectColorDepth()).toBe(ColorDepth.TrueColor);
    });
    it('TERM=dumb disables colour even on a TTY', () => {
        setTty(true);
        process.env.TERM = 'dumb';
        expect(detectColorDepth()).toBe(ColorDepth.None);
    });
    it('TERM containing 256 gives 256 colours', () => {
        process.env.TERM = 'xterm-256color';
        expect(detectColorDepth()).toBe(ColorDepth.Ansi256);
        process.env.TERM = 'screen-256';
        expect(detectColorDepth()).toBe(ColorDepth.Ansi256);
    });
    it('iTerm and Hyper imply true colour', () => {
        process.env.TERM_PROGRAM = 'iTerm.app';
        expect(detectColorDepth()).toBe(ColorDepth.TrueColor);
        process.env.TERM_PROGRAM = 'Hyper';
        expect(detectColorDepth()).toBe(ColorDepth.TrueColor);
    });
    it('plain TTY is basic, non-TTY is none', () => {
        process.env.TERM = 'xterm';
        setTty(true);
        expect(detectColorDepth()).toBe(ColorDepth.Basic);
        setTty(false);
        expect(detectColorDepth()).toBe(ColorDepth.None);
    });
});

describe('colour downgrading', () => {
    const red: Color = { type: 'rgb', r: 255, g: 0, b: 0 };
    it('none colour or depth None yields empty string', () => {
        expect(colorToAnsiFg({ type: 'none' }, ColorDepth.TrueColor)).toBe('');
        expect(colorToAnsiBg({ type: 'none' }, ColorDepth.TrueColor)).toBe('');
        expect(colorToAnsiFg(red, ColorDepth.None)).toBe('');
        expect(colorToAnsiBg(red, ColorDepth.None)).toBe('');
    });
    it('unknown depth yields empty string', () => {
        expect(colorToAnsiFg(red, 99 as ColorDepth)).toBe('');
        expect(colorToAnsiBg(red, 99 as ColorDepth)).toBe('');
    });
    it('true colour emits 24-bit sequences', () => {
        expect(colorToAnsiFg(red, ColorDepth.TrueColor)).toBe('\x1b[38;2;255;0;0m');
        expect(colorToAnsiBg(red, ColorDepth.TrueColor)).toBe('\x1b[48;2;255;0;0m');
    });
    it('256 colours use the cube for saturated colours', () => {
        expect(colorToAnsiFg(red, ColorDepth.Ansi256)).toBe('\x1b[38;5;196m');
        expect(colorToAnsiBg(red, ColorDepth.Ansi256)).toBe('\x1b[48;5;196m');
    });
    it('256 colours prefer the grayscale ramp for neutral greys', () => {
        const grey: Color = { type: 'rgb', r: 128, g: 128, b: 128 };
        const m = colorToAnsiFg(grey, ColorDepth.Ansi256).match(/38;5;(\d+)m/);
        expect(Number(m![1])).toBeGreaterThanOrEqual(232);
    });
    it('256 colours prefer a standard colour when it is exact', () => {
        const white: Color = { type: 'named', name: 'brightWhite' };
        const m = colorToAnsiFg(white, ColorDepth.Ansi256).match(/38;5;(\d+)m/);
        // pure white is exact in the cube (231) and in the standard palette (15)
        expect([15, 231]).toContain(Number(m![1]));
    });
    it('repeat conversions are stable (cache hit)', () => {
        const c: Color = { type: 'rgb', r: 12, g: 200, b: 99 };
        expect(colorToAnsiFg(c, ColorDepth.Ansi256)).toBe(colorToAnsiFg(c, ColorDepth.Ansi256));
    });
    it('basic depth picks low (30-37) and bright (90-97) codes', () => {
        expect(colorToAnsiFg({ type: 'rgb', r: 170, g: 0, b: 0 }, ColorDepth.Basic)).toBe('\x1b[31m');
        expect(colorToAnsiFg({ type: 'rgb', r: 255, g: 85, b: 85 }, ColorDepth.Basic)).toBe('\x1b[91m');
        expect(colorToAnsiBg({ type: 'rgb', r: 0, g: 0, b: 170 }, ColorDepth.Basic)).toBe('\x1b[44m');
        expect(colorToAnsiBg({ type: 'rgb', r: 85, g: 255, b: 255 }, ColorDepth.Basic)).toBe('\x1b[106m');
    });
});

describe('packColor', () => {
    it('is 0 for none or depth None', () => {
        expect(packColor({ type: 'none' }, ColorDepth.TrueColor)).toBe(0);
        expect(packColor({ type: 'rgb', r: 1, g: 2, b: 3 }, ColorDepth.None)).toBe(0);
    });
    it('packs kind 2 for true colour', () => {
        expect(packColor({ type: 'rgb', r: 1, g: 2, b: 3 }, ColorDepth.TrueColor)).toBe(((2 << 24) | 0x010203) >>> 0);
    });
    it('packs kind 1 + index for 256 and basic depths', () => {
        expect(packColor({ type: 'rgb', r: 255, g: 0, b: 0 }, ColorDepth.Ansi256)).toBe(((1 << 24) | 196) >>> 0);
        expect(packColor({ type: 'rgb', r: 170, g: 0, b: 0 }, ColorDepth.Basic)).toBe(((1 << 24) | 1) >>> 0);
    });
});

describe('WCAG helpers', () => {
    it('relative luminance extremes', () => {
        expect(relativeLuminance(parseColor('#000000'))).toBe(0);
        expect(relativeLuminance(parseColor('#ffffff'))).toBeCloseTo(1, 5);
    });
    it('uses the linear branch for very dark channels', () => {
        // 10/255 = 0.0392 <= 0.03928 -> sRGB / 12.92
        expect(relativeLuminance({ type: 'rgb', r: 10, g: 10, b: 10 })).toBeCloseTo(10 / 255 / 12.92, 6);
    });
    it('black on white is 21:1 and is symmetric', () => {
        const k = parseColor('#000');
        const w = parseColor('#fff');
        expect(contrastRatio(k, w)).toBeCloseTo(21, 3);
        expect(contrastRatio(w, k)).toBeCloseTo(21, 3);
        expect(contrastRatio(w, w)).toBeCloseTo(1, 6);
    });
    it('wcagLevel thresholds for normal text', () => {
        expect(wcagLevel(7)).toBe('AAA');
        expect(wcagLevel(6.99)).toBe('AA');
        expect(wcagLevel(4.5)).toBe('AA');
        expect(wcagLevel(4.49)).toBe('A');
        expect(wcagLevel(3)).toBe('A');
        expect(wcagLevel(2.99)).toBe('fail');
    });
    it('wcagLevel thresholds for large text', () => {
        expect(wcagLevel(4.5, true)).toBe('AAA');
        expect(wcagLevel(3, true)).toBe('AA');
        expect(wcagLevel(2.9, true)).toBe('fail');
    });
});

describe('validateThemeContrast', () => {
    it('returns nothing without a bg', () => {
        expect(validateThemeContrast({ fg: '#000' })).toEqual([]);
    });
    it('skips missing keys and passes strong pairs', () => {
        expect(validateThemeContrast({ bg: '#000000', fg: '#ffffff' })).toEqual([]);
    });
    it('reports failing pairs with rounded ratio and level', () => {
        const out = validateThemeContrast({ bg: '#ffffff', fg: '#000000', muted: '#eeeeee', primary: '#777777' });
        const byPair = Object.fromEntries(out.map(f => [f.pair, f]));
        expect(byPair['fg on bg']).toBeUndefined();
        expect(byPair['muted on bg'].level).toBe('fail');
        expect(byPair['muted on bg'].required).toBe('AA');
        expect(byPair['muted on bg'].ratio).toBe(Math.round(byPair['muted on bg'].ratio * 100) / 100);
        // #777 on white is ~4.48:1 -> level A, below AA
        expect(byPair['primary on bg'].level).toBe('A');
    });
    it('checks error/success/warning too', () => {
        const bg = '#ffffff';
        const out = validateThemeContrast({ bg, error: '#fafafa', success: '#fafafa', warning: '#fafafa' });
        expect(out.map(f => f.pair).sort()).toEqual(['error on bg', 'success on bg', 'warning on bg']);
    });
});

describe('adjustForContrast', () => {
    it('returns none colours unchanged', () => {
        const none: Color = { type: 'none' };
        const red: Color = { type: 'rgb', r: 200, g: 0, b: 0 };
        expect(adjustForContrast(none, red)).toBe(none);
        expect(adjustForContrast(red, none)).toBe(red);
    });
    it('returns the original when it already passes', () => {
        const fg = parseColor('#ffffff');
        expect(adjustForContrast(fg, parseColor('#000000'))).toBe(fg);
    });
    it('darkens a light grey on white to reach 4.5:1 and preserves hex type', () => {
        const bg = parseColor('#ffffff');
        const out = adjustForContrast(parseColor('#cccccc'), bg);
        expect(out.type).toBe('hex');
        expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(4.5);
    });
    it('lightens a dark colour on a dark background and preserves rgb type', () => {
        const bg = parseColor('#000000');
        const out = adjustForContrast({ type: 'rgb', r: 20, g: 20, b: 60 }, bg);
        expect(out.type).toBe('rgb');
        expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(4.5);
    });
    it('falls back to black or white when the target is unreachable via hue', () => {
        const bg = parseColor('#808080');
        const out = adjustForContrast({ type: 'rgb', r: 130, g: 130, b: 130 }, bg, 21);
        expect(out).toEqual(expect.objectContaining({ type: 'rgb' }));
        const [r, g, b] = colorToRgb(out);
        expect([r, g, b].every(v => v === 0) || [r, g, b].every(v => v === 255)).toBe(true);
    });
    it('honours a custom target ratio', () => {
        const bg = parseColor('#ffffff');
        const out = adjustForContrast(parseColor('#999999'), bg, 7);
        expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(7);
    });
    it('handles saturated colours (hue branches r, g, b)', () => {
        const bg = parseColor('#ffffff');
        for (const c of ['#ffaaaa', '#aaffaa', '#aaaaff', '#ff00ff']) {
            const out = adjustForContrast(parseColor(c), bg);
            expect(contrastRatio(out, bg)).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe('colorToRgb tolerates loose input', () => {
    it('parses color strings passed where a Color object is expected', () => {
        expect(colorToRgb('cyan' as any)).toEqual(colorToRgb({ type: 'named', name: 'cyan' }));
        expect(colorToRgb('#ff0000' as any)).toEqual([255, 0, 0]);
    });
    it('does not throw on malformed colors (packColor / colorToAnsiFg)', () => {
        expect(() => packColor('cyan' as any, ColorDepth.TrueColor)).not.toThrow();
        expect(packColor('cyan' as any, ColorDepth.TrueColor)).toBe(packColor({ type: 'named', name: 'cyan' }, ColorDepth.TrueColor));
        expect(() => colorToAnsiFg({ type: 'named', name: 'nope' } as any, ColorDepth.TrueColor)).not.toThrow();
        expect(() => colorToRgb({} as any)).not.toThrow();
    });
});
