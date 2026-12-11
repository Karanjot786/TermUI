// ─────────────────────────────────────────────────────
// @termuijs/data — Reactive hooks for system metrics
// ─────────────────────────────────────────────────────

import { useState, useEffect, useInterval, useRef, useCallback } from '@termuijs/jsx';
import { cpu } from './cpu.js';
import { memory } from './memory.js';
import { disk } from './disk.js';
import type { DiskPartition } from './disk.js';
import { network } from './network.js';
import type { NetworkInterface } from './network.js';
import { processes } from './processes.js';
import type { ProcessInfo } from './processes.js';
import { system } from './system.js';
import { http } from './http.js';
import type { HealthResult, Endpoint } from './http.js';

import { getCache, setCache, isFresh, fetchShared } from './cache.js';

// ── CPU ──────────────────────────────────────────────

export interface CpuMetrics {
    percent: number;
    perCore: number[];
    loadAvg: number[];
    model: string;
    count: number;
    speed: number;
}

function snapshotCpu(): CpuMetrics {
    return {
        percent: cpu.percent,
        perCore: cpu.perCore,
        loadAvg: cpu.loadAvg,
        model: cpu.model,
        count: cpu.count,
        speed: cpu.speed,
    };
}

/**
 * useCpu — reactive CPU metrics updated every `intervalMs` milliseconds.
 */
export function useCpu(intervalMs = 1000): CpuMetrics {
    const [metrics, setMetrics] = useState<CpuMetrics>(() => snapshotCpu());
    useInterval(() => setMetrics(snapshotCpu()), intervalMs);
    return metrics;
}

// ── Memory ───────────────────────────────────────────

export interface MemoryMetrics {
    percent: number;
    used: string;
    free: string;
    total: string;
    raw: { used: number; free: number; total: number };
}

function snapshotMemory(): MemoryMetrics {
    return {
        percent: memory.percent,
        used: memory.used,
        free: memory.free,
        total: memory.total,
        raw: memory.raw,
    };
}

/**
 * useMemory — reactive memory metrics updated every `intervalMs` milliseconds.
 */
export function useMemory(intervalMs = 1000): MemoryMetrics {
    const [metrics, setMetrics] = useState<MemoryMetrics>(() => snapshotMemory());
    useInterval(() => setMetrics(snapshotMemory()), intervalMs);
    return metrics;
}

// ── Disk ─────────────────────────────────────────────

export interface DiskMetrics {
    percent: number;
    partitions: DiskPartition[];
    main: DiskPartition | null;
}

function snapshotDisk(): DiskMetrics {
    return {
        percent: disk.percent,
        partitions: disk.partitions,
        main: disk.main,
    };
}

/**
 * useDisk — reactive disk metrics updated every `intervalMs` milliseconds.
 */
export function useDisk(intervalMs = 5000): DiskMetrics {
    const [metrics, setMetrics] = useState<DiskMetrics>(() => snapshotDisk());
    useInterval(() => setMetrics(snapshotDisk()), intervalMs);
    return metrics;
}

// ── Network ──────────────────────────────────────────

export interface NetworkMetrics {
    interfaces: NetworkInterface[];
    ip: string;
    hostname: string;
}

function snapshotNetwork(): NetworkMetrics {
    return {
        interfaces: network.interfaces,
        ip: network.ip,
        hostname: network.hostname,
    };
}

/**
 * useNetwork — reactive network interface info updated every `intervalMs` milliseconds.
 */
export function useNetwork(intervalMs = 5000): NetworkMetrics {
    const [metrics, setMetrics] = useState<NetworkMetrics>(() => snapshotNetwork());
    useInterval(() => setMetrics(snapshotNetwork()), intervalMs);
    return metrics;
}

// ── Processes ────────────────────────────────────────

/**
 * useTopProcesses — reactive top-N process list sorted by CPU, updated every `intervalMs` ms.
 */
export function useTopProcesses(n = 10, intervalMs = 2000): ProcessInfo[] {
    const [procs, setProcs] = useState<ProcessInfo[]>(() => processes.top(n));
    useInterval(() => setProcs(processes.top(n)), intervalMs);
    return procs;
}

// ── System Info ──────────────────────────────────────

export interface SystemInfo {
    platform: string;
    release: string;
    type: string;
    hostname: string;
    uptime: string;
    uptimeSeconds: number;
    user: string;
    arch: string;
    nodeVersion: string;
}

function snapshotSystem(): SystemInfo {
    return {
        platform: system.platform,
        release: system.release,
        type: system.type,
        hostname: system.hostname,
        uptime: system.uptime,
        uptimeSeconds: system.uptimeSeconds,
        user: system.user,
        arch: system.arch,
        nodeVersion: system.nodeVersion,
    };
}

/**
 * useSystemInfo — static system info snapshot (no polling; values are OS-level constants).
 * Uptime is captured once at mount time.
 */
export function useSystemInfo(): SystemInfo {
    const [info] = useState<SystemInfo>(() => snapshotSystem());
    return info;
}

// ── HTTP Health ──────────────────────────────────────

/**
 * useHttpHealth — reactive HTTP health checks for a list of endpoints,
 * updated every `intervalMs` milliseconds.
 *
 * @param endpoints - Array of { name, url } objects or plain URL strings.
 * @param intervalMs - Poll interval in milliseconds (default 10 000).
 */
export function useHttpHealth(
    endpoints: Array<Endpoint | string>,
    intervalMs = 10_000,
): HealthResult[] {
    const normalised: Endpoint[] = endpoints.map(e =>
        typeof e === 'string' ? { name: e, url: e } : e,
    );

    // Stable string key derived from endpoint identities — avoids the
    // cost of JSON.stringify on every render and prevents spurious
    // effect re-runs when the array reference changes but content is the same.
    const endpointKey = normalised
        .map(e => `${e.name}::${e.url}`)
        .join('|');

    const [results, setResults] = useState<HealthResult[]>([]);

    useEffect(() => {
        const controller = new AbortController();
        let mounted = true;
        setResults([]);

        const check = async () => {
            try {
                const r = await http.checkAll(normalised, controller.signal);
                if (mounted) setResults(r);
            } catch {
                // Ignore errors caused by the cleanup abort or genuine network failures.
                if (!mounted || controller.signal.aborted) return;
            }
        };

        check(); // immediate first fetch

        const id = setInterval(check, intervalMs);
        return () => {
            mounted = false;
            controller.abort();
            clearInterval(id);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [endpointKey, intervalMs]);

    return results;
}


// WebSocket

export type WebSocketState = 'connecting' | 'open' | 'closed' | 'error'

export interface UseWebSocketReturn {
    message: string | null;
    state: WebSocketState;
    send: (data: Parameters<WebSocket['send']>[0]) => void;
}

/**
 * useWebSocket — reactive WebSocket connection hook.
 *
 * Connects to the provided `url` and returns the latest text message,
 * the connection `state`, and a `send` function to transmit data.
 *
 * The hook automatically attempts to reconnect on close using
 * exponential backoff (capped at ~10s) and resets retries on open.
 * It cleans up the socket and any pending reconnect timers on unmount.
 *
 * @param url - WebSocket URL to connect to (e.g. `wss://example.com/socket`).
 */
export function useWebSocket(url: string): UseWebSocketReturn {
    const [message, setMessage] = useState<string | null>(null)
    const [state, setState] = useState<WebSocketState>('connecting')

    const socketRef = useRef<WebSocket | null>(null)
    const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const retryCountRef = useRef(0)
    const generationRef = useRef(0)

    useEffect(() => {
        let isMounted = true;
        const thisGeneration = ++generationRef.current;
        retryCountRef.current = 0;
        setMessage(null);

        function connect() {
            if (socketRef.current) {
                socketRef.current.onopen = null;
                socketRef.current.onmessage = null;
                socketRef.current.onclose = null;
                socketRef.current.onerror = null;
                if (socketRef.current.readyState === WebSocket.OPEN ||
                    socketRef.current.readyState === WebSocket.CONNECTING) {
                    socketRef.current.close();
                }
            }

            const socket = new WebSocket(url);
            socketRef.current = socket;
            setState('connecting')

            socket.onopen = () => {
                if (!isMounted || thisGeneration !== generationRef.current) return;
                setState('open');
                retryCountRef.current = 0;
            }

            socket.onmessage = (e) => {
                if (!isMounted || thisGeneration !== generationRef.current) return;
                setMessage(e.data)
            }

            socket.onclose = () => {
                if (!isMounted || thisGeneration !== generationRef.current) return;
                setState('closed')

                if (reconnectTimeoutRef.current) {
                    clearTimeout(reconnectTimeoutRef.current);
                    reconnectTimeoutRef.current = null;
                }

                const timeout = Math.min(1000 * Math.pow(2, retryCountRef.current), 10000);
                retryCountRef.current += 1;

                reconnectTimeoutRef.current = setTimeout(() => {
                    if (!isMounted || thisGeneration !== generationRef.current) return;
                    connect();
                }, timeout)
            }

            socket.onerror = () => {
                if (!isMounted || thisGeneration !== generationRef.current) return;
                setState('error')
                socket.close();
            }
        }

        connect();

        return () => {
            isMounted = false;
            generationRef.current += 1;
            if (reconnectTimeoutRef.current) {
                clearTimeout(reconnectTimeoutRef.current)
                reconnectTimeoutRef.current = null;
            }
            if (socketRef.current) {
                socketRef.current.onopen = null;
                socketRef.current.onmessage = null;
                socketRef.current.onclose = null;
                socketRef.current.onerror = null;
                socketRef.current.close();
                socketRef.current = null;
            }
        }
    }, [url])

    const send = useCallback((data: Parameters<WebSocket['send']>[0]) => {
        if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
            socketRef.current.send(data)
        }
        // no-op when disconnected
    }, [])

    return { message, state, send }
}

// ── Fetch ────────────────────────────────────────────

export interface UseFetchOptions {
    staleTime?: number;

    /** Max retry attempts after the first failure. Default 0. */
    retry?: number;

    /** Base backoff in ms. Delay = retryDelay * 2 ** attempt */
    retryDelay?: number;

    /** An arbitrary key that, when changed, triggers a refetch. */
    key?: unknown;
}

export interface UseFetchResult<T> {
    data: T | null;
    error: Error | null;
    loading: boolean;
}

// Ref-counted AbortControllers keyed by cache key. Multiple useFetch
// instances requesting the same key share one in-flight fetch (via
// fetchShared); the underlying request is only aborted once every
// subscriber for that key has released it (unmounted or moved on to a
// different url/key).
interface SharedAbortEntry {
    controller: AbortController;
    refCount: number;
}

const sharedAbortControllers = new Map<string, SharedAbortEntry>();

function acquireAbortController(key: string): AbortController {
    let entry = sharedAbortControllers.get(key);
    if (!entry) {
        entry = { controller: new AbortController(), refCount: 0 };
        sharedAbortControllers.set(key, entry);
    }
    entry.refCount += 1;
    return entry.controller;
}

function releaseAbortController(key: string): void {
    const entry = sharedAbortControllers.get(key);
    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
        entry.controller.abort();
        sharedAbortControllers.delete(key);
    }
}

/**
 * Test-only helper to reset the module-scoped shared abort controller
 * registry between test cases. Not part of the public API — not re-exported
 * from index.ts. A test that misses an unmount/cleanup step could otherwise
 * leave a stale refCount behind for later cases in the same process.
 */
export function __resetSharedAbortControllersForTests(): void {
    for (const entry of sharedAbortControllers.values()) {
        entry.controller.abort();
    }
    sharedAbortControllers.clear();
}

function stringifyFetchCacheKey(key: unknown): string {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(key, (_property, value) => {
        if (typeof value === 'bigint') {
            return `${value.toString()}n`;
        }

        if (typeof value === 'object' && value !== null) {
            if (seen.has(value)) {
                return '[Circular]';
            }
            seen.add(value);
        }

        return value;
    });

    return serialized ?? String(key);
}

function getFetchCacheKey(url: string, key: unknown): string {
    return key === undefined ? url : `${url}::${stringifyFetchCacheKey(key)}`;
}

/**
 * useFetch — reactive fetch hook with caching.
 *
 * @param url - The URL to fetch.
 * @param options - Options including `staleTime` in milliseconds.
 */
export function useFetch<T = unknown>(url: string, options?: UseFetchOptions): UseFetchResult<T> {
    const staleTime = options?.staleTime ?? 0;
    const retry = options?.retry ?? 0;
    const retryDelay = options?.retryDelay ?? 300;
    const cacheKey = getFetchCacheKey(url, options?.key);
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [data, setData] = useState<T | null>(() => {
        if (isFresh(cacheKey)) {
            return getCache<T>(cacheKey)?.data ?? null;
        }
        return null;
    });

    const [error, setError] = useState<Error | null>(null);
    const [loading, setLoading] = useState<boolean>(() => !isFresh(cacheKey));

    useEffect(() => {
        let isMounted = true;

        /**
         * Clear any pending retry timer.
         * Used to cancel scheduled retry attempts during cleanup or when a
         * request succeeds to avoid leaking timers.
         */
        const clearRetryTimer = () => {
            if (retryTimerRef.current !== null) {
                clearTimeout(retryTimerRef.current);
                retryTimerRef.current = null;
            }
        };

        if (isFresh(cacheKey)) {
            const entry = getCache<T>(cacheKey);
            if (entry) {
                if (isMounted) {
                    clearRetryTimer();
                    setData(entry.data);
                    setError(null);
                    setLoading(false);
                }
                return () => {
                    isMounted = false;
                    clearRetryTimer();
                };
            }
        }

        // Don't show the previous url's data/error while the new one loads.
        setData(null);
        setError(null);
        setLoading(true);

        const controller = acquireAbortController(cacheKey);

        /**
         * Attempt the fetch and, on failure, schedule a retry using
         * exponential backoff. `attempt` is zero-based and controls the
         * backoff multiplier `retryDelay * 2 ** attempt`.
         */
        const fetchWithRetry = (attempt: number) => {
            fetchShared<T>(cacheKey, () => fetch(url, { signal: controller.signal })
                .then(res => {
                    if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
                    return res.json() as Promise<T>;
                })
            )
            .then(json => {
                if (!isMounted) return;
                clearRetryTimer();
                setCache(cacheKey, json, staleTime);
                setData(json);
                setError(null);
                setLoading(false);
            })
            .catch(err => {
                if (!isMounted) return;

                // The request was aborted because this hook instance unmounted
                // or moved on to a different url/key. There is nothing left to
                // report — the cleanup below already handles this case.
                if (err instanceof Error && err.name === 'AbortError') return;

                if (attempt < retry) {
                    clearRetryTimer();
                    retryTimerRef.current = setTimeout(() => {
                        retryTimerRef.current = null;

                        if (!isMounted) return;

                        fetchWithRetry(attempt + 1);
                    }, retryDelay * 2 ** attempt);
                    return;
                }

                clearRetryTimer();
                setError(err instanceof Error ? err : new Error(String(err)));
                setLoading(false);
            });
        };

        fetchWithRetry(0);

        return () => {
            isMounted = false;
            clearRetryTimer();
            releaseAbortController(cacheKey);
        };
    }, [url, staleTime, retry, retryDelay, cacheKey]);

    return { data, error, loading };
}

// ── Infinite Query ────────────────────────────────────

export interface InfiniteQueryOptions<T, P> {
    /** Called with a page param; resolves to one page of data. */
    queryFn: (pageParam: P, signal?: AbortSignal) => Promise<T>;
    /** Param used for the very first page fetch. */
    initialPageParam: P;
    /**
     * Given the last fetched page and all pages so far, return the param
     * for the next page, or `undefined` to signal no more pages.
     */
    getNextPageParam: (lastPage: T, allPages: T[]) => P | undefined;
}

export interface UseInfiniteQueryResult<T> {
    pages: T[];
    error: Error | null;
    loading: boolean;
    hasNextPage: boolean;
    fetchNextPage: () => void;
}

/**
 * useInfiniteQuery — paged fetch hook.
 *
 * Fetches the first page on mount using `initialPageParam`.
 * Subsequent pages are appended by calling `fetchNextPage()`.
 * `hasNextPage` becomes false when `getNextPageParam` returns `undefined`.
 */
export function useInfiniteQuery<T, P = number>(
    options: InfiniteQueryOptions<T, P>,
): UseInfiniteQueryResult<T> {
    const { queryFn, initialPageParam, getNextPageParam } = options;

    const [pages, setPages] = useState<T[]>([]);
    const [error, setError] = useState<Error | null>(null);
    const [loading, setLoading] = useState<boolean>(true);

    // Per-run AbortController for the initial-page effect.
    // Each effect run creates a fresh controller and aborts the previous one on
    // cleanup, so stale promise callbacks see `signal.aborted === true` and bail.
    const abortControllerRef = useRef<AbortController | null>(null);
    const pageAbortControllerRef = useRef<AbortController | null>(null);

    // Generation counter for fetchNextPage: incremented when the main effect
    // re-runs (queryFn / initialPageParam changed), so any in-flight
    // fetchNextPage response belonging to the old generation is discarded.
    const generationRef = useRef(0);

    // Guard against rapid double-clicks or fast-scrolling triggering duplicate fetches.
    const loadingRef = useRef(false);

    // Fetch the first page on mount (re-runs if queryFn / initialPageParam change).
    useEffect(() => {
        // Abort any previous in-flight fetch from the last effect run.
        abortControllerRef.current?.abort();
        pageAbortControllerRef.current?.abort();
        const controller = new AbortController();
        abortControllerRef.current = controller;

        // Invalidate any in-flight fetchNextPage from the old generation.
        generationRef.current += 1;

        setPages([]);
        setError(null);
        setLoading(true);
        loadingRef.current = true;

        queryFn(initialPageParam, controller.signal)
            .then(page => {
                if (controller.signal.aborted) return;
                setPages([page]);
                setError(null);
                setLoading(false);
                loadingRef.current = false;
            })
            .catch(err => {
                if (controller.signal.aborted) return;
                setError(err instanceof Error ? err : new Error(String(err)));
                setLoading(false);
                loadingRef.current = false;
            });

        return () => {
            generationRef.current += 1;
            controller.abort();
            pageAbortControllerRef.current?.abort();
            pageAbortControllerRef.current = null;
        };
    }, [queryFn, initialPageParam]);

    // Derive next param and hasNextPage from current pages snapshot.
    const nextParam = pages.length > 0
        ? getNextPageParam(pages[pages.length - 1], pages)
        : undefined;

    const hasNextPage = nextParam !== undefined;

    const fetchNextPage = useCallback(() => {
        // No-op while a fetch is in flight or when there is no next page.
        if (loadingRef.current || nextParam === undefined) return;

        loadingRef.current = true;

        // Capture the current generation; if the main effect re-runs before
        // this promise settles, the generation will have changed and we skip.
        const myGeneration = generationRef.current;
        const controller = new AbortController();
        pageAbortControllerRef.current = controller;

        setLoading(true);
        queryFn(nextParam, controller.signal)
            .then(page => {
                if (myGeneration !== generationRef.current || controller.signal.aborted) return;
                if (pageAbortControllerRef.current === controller) {
                    pageAbortControllerRef.current = null;
                }
                loadingRef.current = false;
                setPages(prev => [...prev, page]);
                setError(null);
                setLoading(false);
            })
            .catch(err => {
                if (pageAbortControllerRef.current === controller) {
                    pageAbortControllerRef.current = null;
                }
                if (myGeneration !== generationRef.current || controller.signal.aborted) return;
                loadingRef.current = false;
                setError(err instanceof Error ? err : new Error(String(err)));
                setLoading(false);
            });
    }, [nextParam, queryFn]);

    return { pages, error, loading, hasNextPage, fetchNextPage };
}
