import { describe, it, expect, vi, afterEach } from 'vitest';
import { caps, prefersReducedMotion, shouldUseColor, prefersHighContrast } from './env-caps.js';

describe('caps environment handling', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('background: TERM_BACKGROUND beats COLORFGBG', () => {
        vi.stubEnv('TERM_BACKGROUND', 'dark');
        vi.stubEnv('COLORFGBG', '0;15');
        expect(caps.background).toBe('dark');
        vi.stubEnv('TERM_BACKGROUND', 'light');
        vi.stubEnv('COLORFGBG', '15;0');
        expect(caps.background).toBe('light');
    });

    it('background: COLORFGBG uses the last field and the <8 dark boundary', () => {
        vi.stubEnv('TERM_BACKGROUND', '');
        vi.stubEnv('COLORFGBG', '15;default;7');
        expect(caps.background).toBe('dark');
        vi.stubEnv('COLORFGBG', '0;8');
        expect(caps.background).toBe('light');
    });

    it('background: unparseable COLORFGBG or nothing set defaults to dark', () => {
        vi.stubEnv('TERM_BACKGROUND', '');
        vi.stubEnv('COLORFGBG', 'default');
        expect(caps.background).toBe('dark');
        vi.stubEnv('COLORFGBG', '');
        expect(caps.background).toBe('dark');
    });

    it('keybindingMode accepts vim and emacs, defaulting for anything else', () => {
        vi.stubEnv('TERMUI_KEYBINDINGS', 'vim');
        expect(caps.keybindingMode).toBe('vim');
        vi.stubEnv('TERMUI_KEYBINDINGS', 'emacs');
        expect(caps.keybindingMode).toBe('emacs');
        vi.stubEnv('TERMUI_KEYBINDINGS', 'VIM');
        expect(caps.keybindingMode).toBe('default');
        vi.stubEnv('TERMUI_KEYBINDINGS', '');
        expect(caps.keybindingMode).toBe('default');
    });

    it('color is off for NO_COLOR (even when empty) and TERM=dumb', () => {
        vi.stubEnv('NO_COLOR', '');
        expect(caps.color).toBe(false);
        expect(shouldUseColor()).toBe(false);
    });

    it('color is off for TERM=dumb', () => {
        vi.stubEnv('TERM', 'dumb');
        expect(caps.color).toBe(false);
    });

    it('color follows detected depth otherwise', () => {
        vi.stubEnv('FORCE_COLOR', '2');
        expect(caps.color).toBe(true);
        expect(shouldUseColor()).toBe(true);
    });

    it('prefersHighContrast only for HIGH_CONTRAST=1', () => {
        vi.stubEnv('HIGH_CONTRAST', '1');
        expect(prefersHighContrast()).toBe(true);
        vi.stubEnv('HIGH_CONTRAST', 'true');
        expect(prefersHighContrast()).toBe(false);
        vi.stubEnv('HIGH_CONTRAST', '');
        expect(prefersHighContrast()).toBe(false);
    });

    it('prefersReducedMotion mirrors caps.motion', () => {
        expect(prefersReducedMotion()).toBe(!caps.motion);
    });
});
