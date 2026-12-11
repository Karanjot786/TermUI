import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNativeEngine, _resetNativeEngineCache } from './native-engine.js';
import type { NativeRenderEngine } from './Renderer.js';
import { App, type AppOptions, type RootWidget } from '../app/App.js';

const fakeEngine: NativeRenderEngine = { diffEncode: () => new Uint8Array(0) };

/** Make `require('@termuijs/engine')` return `pkg` (or throw when pkg is an Error). */
function mockEnginePackage(pkg: unknown) {
    const real = process.getBuiltinModule.bind(process);
    const requireCalls: string[] = [];
    vi.spyOn(process, 'getBuiltinModule').mockImplementation(((id: string) => {
        if (id !== 'node:module') return real(id);
        return {
            createRequire: () => (spec: string) => {
                requireCalls.push(spec);
                if (pkg instanceof Error) throw pkg;
                return pkg;
            },
        };
    }) as typeof process.getBuiltinModule);
    return requireCalls;
}

const root: RootWidget = {
    id: 'root',
    getLayoutNode: () => ({ id: 'root', style: {}, children: [], computed: { x: 0, y: 0, width: 10, height: 4 } }),
    syncLayout() {},
    render() {},
    mount() {},
    unmount() {},
};

function appOptions(extra: Partial<AppOptions> = {}): AppOptions {
    const stdout = { columns: 10, rows: 4, isTTY: true, write: () => true, on() {}, off() {}, once() {} };
    const stdin = { isTTY: true, isRaw: false, setRawMode() {}, resume() {}, pause() {}, on() {}, off() {} };
    return {
        skipFallback: true,
        // Test doubles implement the stream members App uses.
        stdout: stdout as unknown as NodeJS.WriteStream,
        // Test doubles implement the stream members App uses.
        stdin: stdin as unknown as NodeJS.ReadStream,
        ...extra,
    };
}

describe('loadNativeEngine', () => {
    beforeEach(() => {
        _resetNativeEngineCache();
        vi.stubEnv('TERMUI_NATIVE', ''); // the test config pins TERMUI_NATIVE=0
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        _resetNativeEngineCache();
    });

    it('returns the engine from @termuijs/engine when it is installed', () => {
        const calls = mockEnginePackage({ loadEngine: () => fakeEngine });
        expect(loadNativeEngine()).toBe(fakeEngine);
        expect(calls).toEqual(['@termuijs/engine']);
    });

    it('looks the package up once per process', () => {
        const calls = mockEnginePackage({ loadEngine: () => fakeEngine });
        loadNativeEngine();
        loadNativeEngine();
        expect(calls).toHaveLength(1);
    });

    it('returns null without throwing when the package is missing', () => {
        const calls = mockEnginePackage(new Error("Cannot find module '@termuijs/engine'"));
        expect(loadNativeEngine()).toBeNull();
        expect(calls).toHaveLength(2); // from core's location, then from the cwd
    });

    it('returns null when the package has no binary for this platform', () => {
        mockEnginePackage({ loadEngine: () => null });
        expect(loadNativeEngine()).toBeNull();
    });

    it('returns null when TERMUI_NATIVE=0', () => {
        vi.stubEnv('TERMUI_NATIVE', '0');
        const calls = mockEnginePackage({ loadEngine: () => fakeEngine });
        expect(loadNativeEngine()).toBeNull();
        expect(calls).toHaveLength(0);
    });

    it('App uses the engine by default when one loads', () => {
        mockEnginePackage({ loadEngine: () => fakeEngine });
        const app = new App(root, appOptions());
        // The packed mirror exists only while a native engine is attached.
        expect(app.screen.packBack()).not.toBeNull();
    });

    it('App keeps the TS renderer when no engine loads', () => {
        mockEnginePackage(new Error('missing'));
        const app = new App(root, appOptions());
        expect(app.screen.packBack()).toBeNull();
    });

    it('App skips the engine for inline mode and the non-diff renderer', () => {
        mockEnginePackage({ loadEngine: () => fakeEngine });
        expect(new App(root, appOptions({ screenMode: 'inline', inlineRows: 2 })).screen.packBack()).toBeNull();
        expect(new App(root, appOptions({ diffRenderer: false })).screen.packBack()).toBeNull();
    });
});
