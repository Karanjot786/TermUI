/** Structurally identical to `NativeRenderEngine` in @termuijs/core. */
export interface NativeRenderEngine {
    diffEncode(front: Uint32Array, back: Uint32Array, cols: number, rows: number): Uint8Array;
    internGrapheme?(grapheme: string): number;
    clearGraphemes?(): void;
}

/** Load the native engine, or `null` when no binary is available. Never throws. */
export function loadEngine(options?: { require?: (id: string) => unknown }): NativeRenderEngine | null;

/** napi-rs platform suffix (e.g. `darwin-arm64`), or `null` when unsupported. */
export function platformTriple(platform?: string, arch?: string, musl?: boolean): string | null;
