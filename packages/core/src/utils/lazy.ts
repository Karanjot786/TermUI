/**
 * A stand-in for a Node built-in that loads it on first property access, so
 * importing a module doesn't pay for built-ins it may never use. It does not
 * cache: process.getBuiltinModule is already cached by Node/Bun, and not caching
 * lets tests swap the module by spying on process.getBuiltinModule.
 */
export function lazyBuiltin<T extends object>(id: string): T {
    return new Proxy({} as T, {
        get: (_t, key) => Reflect.get(process.getBuiltinModule(id) as T, key),
        has: (_t, key) => key in (process.getBuiltinModule(id) as T),
    });
}
