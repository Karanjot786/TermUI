// ─────────────────────────────────────────────────────
// @termuijs/core — optional native engine discovery
// ─────────────────────────────────────────────────────

import type { NativeRenderEngine } from './Renderer.js';

/** Shape of the optional `@termuijs/engine` package. */
interface EnginePackage {
    loadEngine?: () => NativeRenderEngine | null;
}

/** undefined until the first lookup; null when the package or a binary is missing. */
let cached: NativeRenderEngine | null | undefined;

/**
 * The native render engine from `@termuijs/engine`, when that optional package is
 * installed and ships a binary for this platform. Core never depends on it: this
 * returns null, without throwing, when it is missing, can't load, or
 * `TERMUI_NATIVE=0` is set. The lookup runs once per process.
 */
export function loadNativeEngine(): NativeRenderEngine | null {
    if (process.env.TERMUI_NATIVE === '0') return null;
    if (cached !== undefined) return cached;
    cached = null;
    try {
        // getBuiltinModule needs Node >= 22.3 or Bun; older runtimes keep the TS renderer.
        const mod = process.getBuiltinModule?.('node:module') as typeof import('node:module') | undefined;
        if (!mod) return null;
        // Resolve from this file (the app's copy of core), then from the app's cwd.
        // The CJS build has __filename; the ESM build has import.meta.url.
        const here = typeof __filename === 'string' ? __filename : import.meta.url;
        for (const from of [here, `${process.cwd()}/package.json`]) {
            try {
                // A dynamic require keeps bundlers from inlining or demanding the package.
                const pkg = mod.createRequire(from)('@termuijs/engine') as EnginePackage;
                cached = typeof pkg.loadEngine === 'function' ? pkg.loadEngine() : null;
                break;
            } catch { /* not resolvable from here */ }
        }
    } catch { /* runtime without native addon support */ }
    return cached;
}

/** Forget the cached lookup (tests). */
export function _resetNativeEngineCache(): void {
    cached = undefined;
}
