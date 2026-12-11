'use strict';
// Safe loader for the TermUI native render engine. Never throws: returns null
// when no prebuilt binary matches this platform, so callers keep the TS renderer.
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

function isMusl() {
    if (process.platform !== 'linux') return false;
    try {
        const report = process.report && process.report.getReport();
        const parsed = typeof report === 'string' ? JSON.parse(report) : report;
        if (parsed && parsed.header) return !parsed.header.glibcVersionRuntime;
    } catch { /* fall through */ }
    try {
        return readFileSync('/usr/bin/ldd', 'utf8').includes('musl');
    } catch {
        return false;
    }
}

/** napi-rs platform suffix for this machine, or null when unsupported. */
function platformTriple(platform = process.platform, arch = process.arch, musl = isMusl()) {
    const key = `${platform}-${arch}`;
    switch (key) {
        case 'darwin-x64': return 'darwin-x64';
        case 'darwin-arm64': return 'darwin-arm64';
        case 'linux-x64': return musl ? 'linux-x64-musl' : 'linux-x64-gnu';
        case 'linux-arm64': return musl ? 'linux-arm64-musl' : 'linux-arm64-gnu';
        case 'win32-x64': return 'win32-x64-msvc';
        case 'win32-arm64': return 'win32-arm64-msvc';
        default: return null;
    }
}

function valid(m) {
    return m && typeof m.diffEncode === 'function' ? m : null;
}

/**
 * Load the native engine. Order: env override, local build in this package,
 * the per-platform optional dependency, the crate's cargo output (dev checkout).
 * @param {{ require?: (id: string) => any }} [options] test hook
 */
function loadEngine(options) {
    if (process.env.TERMUI_NATIVE === '0') return null;
    const req = (options && options.require) || require;
    const suffix = platformTriple();
    const candidates = [];
    if (process.env.TERMUI_ENGINE_PATH) candidates.push(process.env.TERMUI_ENGINE_PATH);
    if (suffix) {
        candidates.push(join(__dirname, `termui-engine.${suffix}.node`));
        candidates.push(`@termuijs/engine-${suffix}`);
    }
    candidates.push(join(__dirname, '..', '..', 'crates', 'engine', 'target', 'release', 'termui_engine.node'));
    for (const id of candidates) {
        try {
            if (id.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(id)) {
                if (!existsSync(id) && !(options && options.require)) continue;
            }
            const m = valid(req(id));
            if (m) return m;
        } catch { /* try next */ }
    }
    return null;
}

module.exports = { loadEngine, platformTriple };
