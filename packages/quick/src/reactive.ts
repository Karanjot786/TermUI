// ─────────────────────────────────────────────────────
// @termuijs/quick — Reactive data binding
// ─────────────────────────────────────────────────────

/**
 * A reactive value — either a static value or a function that returns one.
 * Functions are re-evaluated on each refresh tick.
 */
export type Reactive<T> = T | (() => T);

/**
 * Resolve a reactive value — calls the function if it is one,
 * otherwise returns the static value.
 */
export function resolve<T>(value: Reactive<T>): T {
    return typeof value === 'function' ? (value as () => T)() : value;
}

/**
 * Check if a value is a reactive function.
 */
export function isReactive<T>(value: Reactive<T>): value is () => T {
    return typeof value === 'function';
}

// ── Reactive bindings ───────────────────────────────────

/** Reactive source per widget, keyed by binding name (content, value, data, ...). */
const _bindings = new WeakMap<object, Record<string, unknown>>();

/** Attach a reactive source to a widget under `key`. */
export function setReactive(widget: object, key: string, source: unknown): void {
    let b = _bindings.get(widget);
    if (!b) { b = {}; _bindings.set(widget, b); }
    b[key] = source;
}

/**
 * Read a widget's reactive source for `key`. Falls back to the legacy
 * `__reactive<Key>` property that external code may still set directly.
 */
export function getReactive<T = unknown>(widget: object, key: string): T | undefined {
    const b = _bindings.get(widget);
    if (b && key in b) return b[key] as T;
    const legacy = (widget as any)['__reactive' + key[0].toUpperCase() + key.slice(1)];
    return legacy as T | undefined;
}
