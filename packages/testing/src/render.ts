// ─────────────────────────────────────────────────────
// @termuijs/testing — Test Renderer
//
// Renders a JSX component tree into an in-memory
// screen buffer for testing. Supports querying the
// rendered output and simulating user interactions.
// ─────────────────────────────────────────────────────

import { Screen, type KeyEvent, type MouseEvent } from "@termuijs/core";
import { Box, Text, Widget, _resetWidgetIdCounter } from "@termuijs/widgets";
import {
    reconcile,
    reRenderComponent,
    rerenderDirtyFibers,
    flushPendingUpdates,
    unmountAll,
    setRequestRender,
    getRequestRender,
    collectInputHandlers,
    destroyFiber,
    resetHooksGlobals,
    type VNode,
} from "@termuijs/jsx";

/**
 * The result of rendering a component tree for testing.
 */
export interface TestInstance {
    /** The root Box container wrapping the component output */
    container: Box;
    /** The in-memory screen buffer */
    screen: Screen;

    /** Get all rendered text as a single string */
    toString(): string;

    /** Get the last rendered frame as an array of strings (one per row) */
    lastFrame(): string[];

    /**
     * Find a widget whose text content includes the given string.
     * Returns null if not found.
     */
    getByText(text: string): Widget | null;

    /**
     * Find all widgets whose text content includes the given string.
     */
    getAllByText(text: string): Widget[];

    /**
     * Find a widget whose role prop matches the given string.
     * Returns null if not found.
     */
    getByRole(role: string): Widget | null;

    /**
     * Find a widget whose label prop matches the given string.
     * Returns null if not found.
     */
    getByLabelText(label: string): Widget | null;

    /**
     * Find a widget whose testId metadata matches the given string.
     * Returns null if not found.
     */
    getByTestId(testId: string): Widget | null;

    /**
     * Find all widgets of a specific type (by constructor).
     */
    getAllByType<T extends Widget>(type: new (...args: any[]) => T): T[]; // any[] is required to accept widget constructors with varying signatures

    /**
     * Find the first widget whose text content includes the given string.
     * Returns null instead of throwing when nothing matches.
     */
    queryByText(text: string): Widget | null;

    /**
     * Find a widget whose text content includes the given string.
     * Throws if nothing matches.
     */
    findByText(text: string): Widget;
    
    /**
     * Find all widgets having the specified accessibility role.
     */
    queryAllByRole(role: string): Widget[];

    /**
     * Find the first widget whose testId metadata matches the given string.
     * Returns null instead of throwing when nothing matches.
     */
    queryByTestId(testId: string): Widget | null;

    /**
     * Find all widgets whose testId metadata matches the given string.
     * Returns empty array instead of throwing when nothing matches.
     */
    queryAllByTestId(testId: string): Widget[];

    /**
     * Find the first widget of a specific type (by constructor).
     * Returns null instead of throwing when nothing matches.
     */
    queryByType<T extends Widget>(type: new (...args: any[]) => T): T | null; // any[] is required to accept widget constructors with varying signatures

    /**
     * Find all widgets whose text content includes the given string.
     * Returns empty array instead of throwing when nothing matches.
     */
    queryAllByText(text: string): Widget[];
    /**
     * Find all widgets of a specific type (by constructor).
     * Returns empty array instead of throwing when nothing matches.
     */
    queryAllByType<T extends Widget>(type: new (...args: any[]) => T): T[]; // any[] is required to accept widget constructors with varying signatures

    /**
     * Simulate a key press event. This dispatches to useInput handlers.
     */
    fireKey(
        key: string,
        modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean },
    ): void;

    pressKey(
        key: string,
        modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean },
    ): void;

    pressKeys(
        keys: string[],
        modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean },
    ): void;

    getOutput(): string;

    /** Simulate a mouse event at (x, y). */
    fireMouse(x: number, y: number, init?: Partial<MouseEvent>): void;

    /** Simulate a full click (mousedown + mouseup) at (x, y). */
    click(x: number, y: number): void;

    /**
     * Type a string — fires each character as a key event.
     */
    typeText(text: string): void;

    /**
     * Simulate a terminal resize. Re-renders the widget tree at the new dimensions.
     */
    fireResize(cols: number, rows: number): void;

    /**
     * Force a re-render of the component tree.
     */
    rerender(element?: VNode): void;

    /**
     * Wait for an assertion to pass within a timeout.
     * Retries fn every interval ms until it stops throwing or the timeout elapses.
     */
    waitFor(
        fn: () => void,
        opts?: { timeout?: number; interval?: number },
    ): Promise<void>;

    /**
     * Render the current screen buffer to a plain string.
     * Each non-empty row is joined with newlines.
     */
    renderToString(): string;

    /**
     * Unmount and clean up all component instances.
     */
    unmount(): void;
}

/**
 * Options for test rendering.
 */
export interface TestRenderOptions {
    /** Terminal width in columns (default: 80) */
    width?: number;
    /** Terminal height in rows (default: 24) */
    height?: number;
}

/**
 * A scoped render helper for tests that share default render options.
 */
export interface Fixture {
    /** Render a tree with the fixture defaults; tracked for auto-unmount. */
    render(element: VNode, options?: TestRenderOptions): TestInstance;
    /** Unmount every instance this fixture created. Call in afterEach. */
    cleanup(): void;
}

// ── Helpers ──

/** Recursively walk a widget tree, collecting matching widgets */
function walkWidgets(
    root: Widget,
    predicate: (w: Widget) => boolean,
): Widget[] {
    const result: Widget[] = [];
    const stack: Widget[] = [root];
    while (stack.length > 0) {
        const w = stack.pop()!;
        if (predicate(w)) result.push(w);
        // Push children in reverse so we process left-to-right
        const children: Widget[] = (w as any)._children ?? []; // as any: Widget._children is private; accessed for test renderer tree walk
        for (let i = children.length - 1; i >= 0; i--) {
            stack.push(children[i]);
        }
    }
    return result;
}

/** Extract text content from a Text widget */
function getTextContent(widget: Widget): string {
    if (widget instanceof Text) {
        return (widget as any)._content ?? ""; // as any: Text._content is private; accessed for test renderer content inspection
    }
    return "";
}

function getWidgetMetadata(widget: Widget, key: string): unknown {
    const direct = Reflect.get(widget, key);
    if (direct !== undefined) return direct;

    const props = Reflect.get(widget, "props");
    if (props && typeof props === "object" && key in props) {
        return (props as Record<string, unknown>)[key];
    }

    const a11y = Reflect.get(widget, "a11y") ?? Reflect.get(widget, "accessibility");
    if (a11y && typeof a11y === "object" && key in a11y) {
        return (a11y as Record<string, unknown>)[key];
    }

    return undefined;
}

/** Render the widget tree to the screen buffer */
function renderToScreen(container: Box, screen: Screen): void {
    // Set the root rect to fill the screen
    (container as any)._rect = { // as any: Widget private fields accessed by test renderer; no public inspection API
        x: 0,
        y: 0,
        width: screen.cols,
        height: screen.rows,
    };

    // Simple vertical stacking layout for testing
    assignRects(container, 0, 0, screen.cols, screen.rows);

    // Clear and render
    screen.clear();
    (container as any)._renderSelf?.(screen); // as any: Widget private fields accessed by test renderer; no public inspection API
    renderChildren(container, screen);
}

/**
 * Simplified layout: divides height equally among children using integer division.
 * Does NOT match ConstraintLayout's real output — do not assert pixel-perfect
 * coordinates in tests using this renderer. Only assert cell content (text, chars).
 */
function assignRects(
    widget: Widget,
    x: number,
    y: number,
    width: number,
    height: number,
): void {
    (widget as any)._rect = { x, y, width, height }; // as any: Widget private fields accessed by test renderer; no public inspection API
    const children: Widget[] = (widget as any)._children ?? []; // as any: Widget private fields accessed by test renderer; no public inspection API
    if (children.length === 0) return;
    const childHeight = Math.max(1, Math.floor(height / children.length));
    let currentY = y;
    for (const child of children) {
        assignRects(child, x, currentY, width, childHeight);
        currentY += childHeight;
    }
}

function renderChildren(parent: Widget, screen: Screen): void {
    const children: Widget[] = (parent as any)._children ?? []; // as any: Widget private fields accessed by test renderer; no public inspection API
    for (const child of children) {
        (child as any)._renderSelf?.(screen); // as any: Widget private fields accessed by test renderer; no public inspection API
        renderChildren(child, screen);
    }
}

/** Read all screen rows as strings */
function readScreenLines(screen: Screen): string[] {
    const lines: string[] = [];
    for (let row = 0; row < screen.rows; row++) {
        let line = "";
        for (let col = 0; col < screen.cols; col++) {
            const cell = screen.back[row]?.[col];
            line += cell?.char ?? " ";
        }
        lines.push(line.trimEnd());
    }
    return lines;
}

// ── Main API ──

/**
 * Render a JSX component tree into an in-memory test instance.
 *
 * ```tsx
 * import { render } from '@termuijs/testing';
 * import { useState, useInput } from '@termuijs/jsx';
 *
 * function Counter() {
 *     const [count, setCount] = useState(0);
 *     useInput((key) => { if (key === '+') setCount(c => c + 1); });
 *     return <Text>Count: {count}</Text>;
 * }
 *
 * const t = render(<Counter />);
 * expect(t.getByText('Count: 0')).toBeTruthy();
 * t.fireKey('+');
 * expect(t.getByText('Count: 1')).toBeTruthy();
 * t.unmount();
 * ```
 */
export function render(
    element: VNode,
    options: TestRenderOptions = {},
): TestInstance {
    const width = options.width ?? 80;
    const height = options.height ?? 24;
    const screenRef = { current: new Screen(width, height) };

    let currentElement = element;

    // Build the initial widget tree
    let rootWidget = reconcile(currentElement);

    // Wrap in a root container
    const container = new Box({
        flexDirection: "column",
        width: "100%",
        height: "100%",
    });
    container.addChild(rootWidget);

    // Save caller's render callback so we can restore it on unmount
    const prevRender = getRequestRender();

    // Set up re-render callback — use fiber-preserving reRenderComponent
    setRequestRender((dirty) => {
        // Same targeted re-render as @termuijs/jsx render(): only dirty components.
        if (dirty && dirty.size > 0 && rerenderDirtyFibers(dirty, rootWidget)) {
            renderToScreen(container, screenRef.current);
            return;
        }
        const instances: Map<Widget, any> = (globalThis as any) // as any: set by @termuijs/jsx reconciler at runtime; not in globalThis type
            .__termuijs_instances;
        const rootInstance = instances?.get(rootWidget);
        if (rootInstance) {
            const newRoot = reRenderComponent(rootInstance);
            container.clearChildren();
            container.addChild(newRoot);
            rootWidget = newRoot;
        } else {
            const newRoot = reconcile(currentElement);
            container.clearChildren();
            container.addChild(newRoot);
            rootWidget = newRoot;
        }
        renderToScreen(container, screenRef.current);
    });

    // Initial render
    renderToScreen(container, screenRef.current);

    const instance: TestInstance = {
        container,
        screen: screenRef.current,

        toString(): string {
            return readScreenLines(screenRef.current)
                .filter((l) => l.length > 0)
                .join("\n");
        },

        lastFrame(): string[] {
            return readScreenLines(screenRef.current);
        },

        getByText(text: string): Widget | null {
            // Check widget tree for Text widgets
            const matches = walkWidgets(container, (w) => {
                if (w instanceof Text) {
                    return getTextContent(w).includes(text);
                }
                return false;
            });
            if (matches.length > 0) return matches[0];

            // Fallback: check screen buffer
            const screenText = readScreenLines(screenRef.current).join("\n");
            if (screenText.includes(text)) {
                return container;
            }
            return null;
        },

        getByRole(role: string): Widget | null {
            const matches = walkWidgets(container, (w) => getWidgetMetadata(w, "role") === role);
            return matches.length > 0 ? matches[0] : null;
        },

        getByLabelText(label: string): Widget | null {
            const matches = walkWidgets(container, (w) => getWidgetMetadata(w, "label") === label);
            return matches.length > 0 ? matches[0] : null;
        },

        getByTestId(testId: string): Widget | null {
            const matches = walkWidgets(container, (w) => getWidgetMetadata(w, "testId") === testId);
            return matches.length > 0 ? matches[0] : null;
        },

        getAllByText(text: string): Widget[] {
            return walkWidgets(container, (w) => {
                if (w instanceof Text) {
                    return getTextContent(w).includes(text);
                }
                return false;
            });
        },

        getAllByType<T extends Widget>(type: new (...args: any[]) => T): T[] { // any[]: required to accept widget constructors with varying signatures
            return walkWidgets(container, (w) => w instanceof type) as T[];
        },

        queryByText(text: string): Widget | null {
            const matches = walkWidgets(container, (w) => {
                if (w instanceof Text) {
                    return getTextContent(w).includes(text);
                }
                return false;
            });
            return matches.length > 0 ? matches[0] : null;
        },

        findByText(text: string): Widget {
            const widget = this.queryByText(text);
        
            if (!widget) {
                throw new Error(
                    `Unable to find widget with text "${text}"`,
                );
            }
        
            return widget;
        },

        queryAllByRole(role: string): Widget[] {
            return walkWidgets(container, (widget) => {
                return getWidgetMetadata(widget, "role") === role;
            });
        },

        queryByTestId(testId: string): Widget | null {
            const matches = instance.queryAllByTestId(testId);
            return matches.length > 0 ? matches[0] : null;
        },

        queryAllByTestId(testId: string): Widget[] {
            return walkWidgets(container, (widget) => getWidgetMetadata(widget, "testId") === testId);
        },

        queryByType<T extends Widget>(type: new (...args: any[]) => T): T | null {
            const matches = walkWidgets(container, (w) => w instanceof type) as T[];
            return matches.length > 0 ? matches[0] : null;
        },

        queryAllByText(text: string): Widget[] {
            return instance.getAllByText(text);
        },
        queryAllByType<T extends Widget>(type: new (...args: any[]) => T): T[] { // any[]: required to accept widget constructors with varying signatures
            return instance.getAllByType(type);
        },

        fireKey(rawKey: string, modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean }): void {
            // A real terminal reports 0x20 as key 'space' (see core KeyMap), never ' '.
            const key = rawKey === ' ' ? 'space' : rawKey;
            const event: KeyEvent = {
                key,
                ctrl: modifiers?.ctrl ?? false,
                shift: modifiers?.shift ?? false,
                alt: modifiers?.alt ?? false,
                raw: Buffer.from(rawKey),
                stopPropagation() {
                    this._propagationStopped = true;
                },
                preventDefault() {
                    this._defaultPrevented = true;
                },
            };

        

            const instances: Map<Widget, any> = (globalThis as any)
                .__termuijs_instances;
            const rootInstance = instances?.get(rootWidget);
            if (rootInstance?.fiber) {
                for (const handler of collectInputHandlers(
                    rootInstance.fiber,
                )) {
                    handler(event);
                }
                // Flush the state updates the handlers scheduled, synchronously, through
                // the same (targeted) re-render path a real app uses.
                flushPendingUpdates();
            }
        },

        pressKey(key: string, modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean }): void {
            instance.fireKey(key, modifiers);
        },

        pressKeys(keys: string[], modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean }): void {
            for (const key of keys) {
                instance.fireKey(key, modifiers);
            }
        },

        fireMouse(x: number, y: number, init?: Partial<MouseEvent>) {
            // Normalize the mouse event
            const event = {
                ...init,
                x,
                y,
                type: init?.type ?? 'mousedown',
                button: init?.button ?? 'left',
                stopPropagation() {
                    this._propagationStopped = true;
                },
                preventDefault() {
                    this._defaultPrevented = true;
                },
            } as MouseEvent & {
                _propagationStopped?: boolean;
                _defaultPrevented?: boolean;
                stopPropagation(): void;
                preventDefault(): void;
            };

            // Hit-test the widget tree
            let target: Widget | undefined;
            let targetDepth = -1;

            const getDepth = (widget: Widget): number => {
                let depth = 0;
                let current = widget.parent;

                while (current) {
                    depth++;
                    current = current.parent;
                }

                return depth;
            };

            walkWidgets(rootWidget, (w) => {
                if (!w.hitTest(x, y)) {
                    return false;
                }

                const depth = getDepth(w);

                if (depth > targetDepth) {
                    target = w;
                    targetDepth = depth;
                }

                return false;
            });

            let current: Widget | null | undefined = target;
            while (current) {
                // Dispatch to the widget
                if (typeof (current as any).handleMouse === 'function') { // as any: handleMouse not on Widget base type but implemented on interactive subclasses
                    (current as any).handleMouse(event); // as any: handleMouse not on Widget base type but implemented on interactive subclasses
                } else {
                    current.events.emit('mouse', event);
                }

                if (event._propagationStopped) break;
                current = current.parent;
            }

            // Re-render and flush any sync state updates
            const instances: Map<Widget, any> = (globalThis as any).__termuijs_instances;
            const rootInstance = instances?.get(rootWidget);
            if (rootInstance) {
                const newRoot = reRenderComponent(rootInstance);
                container.clearChildren();
                container.addChild(newRoot);
                rootWidget = newRoot;
            }
            renderToScreen(container, screenRef.current);
        },

        click(x: number, y: number) {
            this.fireMouse(x, y, { type: 'mousedown' });
            this.fireMouse(x, y, { type: 'mouseup' });
        },

        typeText(text: string): void {
            for (const char of text) {
                instance.fireKey(char);
            }
        },

        rerender(el?: VNode): void {
            if (el) {
                // New element provided: reconcile fresh so new props take effect.
                // reRenderComponent re-uses stored props and would ignore the new element.
                currentElement = el;
                const newRoot = reconcile(currentElement);
                container.clearChildren();
                container.addChild(newRoot);
                rootWidget = newRoot;
                renderToScreen(container, screenRef.current);
            } else {
                // No new element: re-render existing fiber, preserving state.
                const instances: Map<Widget, any> = (globalThis as any)
                    .__termuijs_instances;
                const rootInstance = instances?.get(rootWidget);
                if (rootInstance) {
                    const newRoot = reRenderComponent(rootInstance);
                    container.clearChildren();
                    container.addChild(newRoot);
                    rootWidget = newRoot;
                    renderToScreen(container, screenRef.current);
                } else {
                    console.warn(
                        "[testing] rerender() called but no fiber instance or element available",
                    );
                }
            }
        },

        async waitFor(
            fn: () => void,
            opts = { timeout: 1000, interval: 10 },
        ): Promise<void> {
            const timeout = opts.timeout ?? 1000;
            const interval = opts.interval ?? 10;
            const deadline = Date.now() + timeout;
            let lastError: unknown;
            while (Date.now() < deadline) {
                try {
                    fn();
                    return;
                } catch (err) {
                    lastError = err;
                    await new Promise((r) => setTimeout(r, interval));
                }
            }
            // Wrap with timeout context
            const msg =
                lastError instanceof Error
                    ? lastError.message
                    : String(lastError);
            throw new Error(`waitFor timed out after ${timeout}ms: ${msg}`);
        },

        renderToString(): string {
            return this.toString();
        },

        getOutput(): string {
            return this.renderToString();
        },

        fireResize(cols: number, rows: number): void {
            screenRef.current = new Screen(cols, rows);
            instance.screen = screenRef.current;
            renderToScreen(container, screenRef.current);
        },

        unmount(): void {
            // Restore the caller's render callback (don't leave a stale test callback)
            setRequestRender(prevRender);
            // Destroy only this test's root fiber — don't wipe the whole app
            const instances: Map<Widget, any> = (globalThis as any)
                .__termuijs_instances;
            const rootInstance = instances?.get(rootWidget);
            if (rootInstance?.fiber) {
                destroyFiber(rootInstance.fiber);
            }
            instances?.delete(rootWidget);
            // Reset module globals to prevent cross-test pollution
            resetHooksGlobals();
            // Reset widget ID counter to prevent ID bloat across tests
            _resetWidgetIdCounter();
        },
    };

    return instance;
}

/**
 * Create a render fixture with default options merged into every render().
 * Tracks each TestInstance so cleanup() unmounts them all.
 */
export function createFixture(defaults: TestRenderOptions = {}): Fixture {
    const instances: TestInstance[] = [];

    return {
        render(element: VNode, options: TestRenderOptions = {}): TestInstance {
            // Auto-cleanup previous renders to prevent cross-test state leakage
            if (instances.length > 0) {
                for (const inst of instances) {
                    inst.unmount();
                }
                instances.length = 0;
            }
            const instance = render(element, { ...defaults, ...options });
            instances.push(instance);
            return instance;
        },

        cleanup(): void {
            for (const instance of instances) {
                instance.unmount();
            }
            instances.length = 0;
        },
    };
}
