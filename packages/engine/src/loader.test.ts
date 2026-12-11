import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadEngine, platformTriple } from '../index.js';

const nodeFile = fileURLToPath(new URL('../../../crates/engine/target/release/termui_engine.node', import.meta.url));

describe('loadEngine', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('returns null (never throws) when no binary can be loaded', () => {
        const engine = loadEngine({
            require: () => {
                throw new Error('Cannot find module');
            },
        });
        expect(engine).toBeNull();
    });

    it('returns null when the module lacks diffEncode', () => {
        expect(loadEngine({ require: () => ({}) })).toBeNull();
    });

    it('maps platforms to napi suffixes', () => {
        expect(platformTriple('darwin', 'arm64', false)).toBe('darwin-arm64');
        expect(platformTriple('linux', 'x64', true)).toBe('linux-x64-musl');
        expect(platformTriple('linux', 'arm64', false)).toBe('linux-arm64-gnu');
        expect(platformTriple('win32', 'x64', false)).toBe('win32-x64-msvc');
        expect(platformTriple('freebsd', 'x64', false)).toBeNull();
    });

    it('returns null when TERMUI_NATIVE=0', () => {
        vi.stubEnv('TERMUI_NATIVE', '0');
        expect(loadEngine({ require: () => ({ diffEncode() {} }) })).toBeNull();
    });

    it.skipIf(!existsSync(nodeFile))('loads a working engine from the local cargo build', () => {
        vi.stubEnv('TERMUI_NATIVE', ''); // the test config pins TERMUI_NATIVE=0
        const engine = loadEngine({ require: createRequire(import.meta.url) });
        expect(engine).not.toBeNull();
        const cols = 2;
        const rows = 1;
        const front = new Uint32Array(cols * rows * 4);
        const back = new Uint32Array(cols * rows * 4);
        back[0] = 65;
        const out = engine!.diffEncode(front, back, cols, rows);
        expect(out.length).toBeGreaterThan(0);
        expect(Buffer.from(out).toString('utf8')).toContain('A');
        expect(engine!.diffEncode(front, back, cols, rows).length).toBe(0);
    });
});
