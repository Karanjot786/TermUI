// ─────────────────────────────────────────────────────
// @termuijs/widgets — Base Widget class
// ─────────────────────────────────────────────────────

import {
    type Screen,
    type Style,
    type LayoutNode,
    type ContentSize,
    type Rect,
    type KeyEvent,
    type MouseEvent as TermMouseEvent,
    defaultStyle,
    mergeStyles,
    createLayoutNode,
    EventEmitter,
    normalizeEdges,
    getBorderChars,
    styleToCellAttrs,
    containsPoint,
    caps,
    stripAnsiEscapes,
    sanitizeForDisplay,
    truncate,
    type A11yProps,
    emitA11y,
} from '@termuijs/core';
import { animateRect, type SpringConfig, type SpringPresetName } from '@termuijs/motion';

/**
 * Event map for widgets.
 */
export interface WidgetEvents {
    key: KeyEvent;
    mouse: TermMouseEvent;
    click: TermMouseEvent;
    mouseenter: TermMouseEvent;
    mouseleave: TermMouseEvent;
    focus: void;
    blur: void;
    mount: void;
    unmount: void;
    /** The widget's width or height changed (after layout or during a layout transition). */
    resize: Rect;
}

export interface RenderStats {
    renderCount: number;
    lastDurationMs: number;
    totalDurationMs: number;
}

let _widgetIdCounter = 0;

/** True while renderDirty() repaints regions: render() then skips widgets clipped away entirely. */
let _partialPaint = false;

/** Reset the widget ID counter (for testing only). */
export function _resetWidgetIdCounter(): void {
    _widgetIdCounter = 0;
}

/**
 * Base class for all TermUI widgets.
 *
 * CONSTRUCTOR SIGNATURE CONVENTION:
 * - Simple display widgets: (content?, style?: Partial<Style>, opts?: SpecificOptions)
 * - Data widgets:           (data, style?: Partial<Style>, opts?: SpecificOptions)
 * - Compound UI widgets:    (options: SpecificOptions, style?: Partial<Style>)
 *
 * FOCUSABLE PATTERN:
 * Set `focusable = true` as a class field initializer, OR in the constructor
 * body after calling `super()`. Do NOT set it inside `_renderSelf()`.
 *
 * STYLE MERGE PATTERN:
 * All widgets should call `super(mergeStyles(defaultStyle(), { ...defaults }, style))`
 * to produce consistent base styles. For widgets that accept `style` as the
 * second parameter, pass it directly through to `super()`.
 *
 * Provides:
 * - Unique ID generation
 * - Style management and merging
 * - Layout node generation with rect sync
 * - Border/padding rendering into the screen buffer
 * - Child management
 * - Focus support
 * - Event emission
 */
export abstract class Widget {
    /** Unique widget identifier */
    readonly id: string;

    /** Widget's style */
    protected _style: Style;

    /** Child widgets */
    protected _children: Widget[] = [];

    /** Parent widget (null for root) */
    parent: Widget | null = null;

    /** Computed layout rectangle */
    protected _rect: Rect = { x: 0, y: 0, width: 0, height: 0 };

    /** Reference to the layout node (set during getLayoutNode) */
    private _layoutNode: LayoutNode | null = null;

    /** Error from last render call, null if no error */
    protected _renderError: Error | null = null;

    /** Whether this widget can receive focus */
    focusable = false;

    /** Tab index for focus ordering */
    tabIndex = 0;

    /** Event emitter for this widget */
    readonly events = new EventEmitter<WidgetEvents>();

    private _isFocused = false;

    /** Whether the widget is currently focused. Changing it repaints the widget (focus styles, cursor). */
    get isFocused(): boolean { return this._isFocused; }
    set isFocused(value: boolean) {
        if (this._isFocused === value) return;
        this._isFocused = value;
        this.markDirty();
    }

    /** Optional callback for mouse click events */
    onClick?: (event: TermMouseEvent) => void;
    /** Optional callback for mouse enter events */
    onMouseEnter?: (event: TermMouseEvent) => void;
    /** Optional callback for mouse leave events */
    onMouseLeave?: (event: TermMouseEvent) => void;

    /** Extended description shown on hover/focus */
    tooltip?: string;

    /**
     * Dirty flag — true when this widget needs re-rendering.
     * Newly created widgets start dirty.
     */
    protected _dirty = true;
    /** This widget's own output changed (markDirty was called on it), not just a descendant's. */
    private _needsPaint = true;
    /** Rect as of the last painted frame (set by clearDirty), used to detect layout changes. */
    private _paintedRect: Rect | null = null;
    /**
     * Set by the App on the root widget. Called when the tree first becomes dirty
     * after a render so a frame is scheduled; unused on non-root widgets.
     */
    onDirty: (() => void) | null = null;
    /** Idempotency guard — true once unmount() has completed */
    private _unmounted = false;
    /** Render profiling statistics */
    private _renderStats: RenderStats = {
        renderCount: 0,
        lastDurationMs: 0,
        totalDurationMs: 0,
    };

    /** Accessibility annotation props */
    protected _a11y?: A11yProps;

    /** Enable animated layout transitions for size/position changes */
    public layoutTransition: Partial<SpringConfig> | SpringPresetName | boolean = false;
    private _layoutCancel: (() => void) | null = null;
    private _targetRect: Rect | null = null;

    /**
     * Whether to automatically strip ANSI escape sequences from text content
     * before rendering.  Defaults to `true` for security — set to `false` only
     * when the widget displays trusted, internally-generated formatted text.
     */
    protected sanitizeContent = true;

    constructor(style: Partial<Style> = {}) {
        this.id = `widget_${++_widgetIdCounter}`;
        this._style = mergeStyles(defaultStyle(), style);
    }

    /** Check if this widget is currently active (focused) */
    isActive(): boolean {
        return this.isFocused;
    }

    getRenderStats(): RenderStats {
        return { ...this._renderStats };
    }

    getAverageRenderDuration(): number {
        return this._renderStats.renderCount === 0
            ? 0
            : this._renderStats.totalDurationMs /
                this._renderStats.renderCount;
    }

    /** Get the current style */
    get style(): Style { return this._style; }

    /** Get the z-index stacking order */
    get zIndex(): number {
        return this._style.zIndex ?? 0;
    }

    /** Set the z-index stacking order */
    set zIndex(value: number) {
        this.setStyle({ zIndex: value });
    }

    get a11y(): A11yProps | undefined { return this._a11y; }

    public setA11y(props: A11yProps): this {
        this._a11y = props;
        this.markDirty();
        return this;
    }

    /** Update the style (merge with existing) */
    setStyle(style: Partial<Style>): void {
        this._style = mergeStyles(this._style, style);
        this.markDirty();
    }

    /** Get the computed rect after layout */
    get rect(): Rect { return this._rect; }

    /** Add a child widget */
    addChild(child: Widget): void {
        child.parent = this;
        this._children.push(child);
        this.markDirty();
        // Propagate any dirty state the child accumulated before being added
        // to the tree (e.g., Pty output that arrived before mount).
        if (child._dirty) {
            this.markDirty();
        }
    }

    /** Remove a child widget */
    removeChild(child: Widget): void {
        const idx = this._children.indexOf(child);
        if (idx >= 0) {
            this._children.splice(idx, 1);
            child.destroy();
            this.markDirty();
        }
    }

    /**
     * Replace `oldChild` with `newChild` at the same position, destroying the old one.
     * Returns false (and changes nothing) when `oldChild` is not a child of this widget.
     */
    replaceChild(oldChild: Widget, newChild: Widget): boolean {
        const idx = this._children.indexOf(oldChild);
        if (idx < 0) return false;
        if (oldChild === newChild) return true;
        newChild.parent = this;
        this._children[idx] = newChild;
        // The new child repaints where the old one was painted; if its rect differs,
        // renderDirty() sees a layout change and the App repaints in full.
        newChild._paintedRect = oldChild._paintedRect;
        newChild._needsPaint = true;
        oldChild.destroy();
        this._invalidate();
        return true;
    }

    /** Remove all children */
    clearChildren(): void {
        const children = [...this._children];
        this._children = [];
        for (const child of children) {
            child.destroy();
        }
        this.markDirty();
    }

    /**
     * Destroy this widget and all its descendants.
     * Cleans up event handlers, cancels active animations, removes parent references, and clears children.
     */
    destroy(): void {
        this._layoutCancel?.();
        this._layoutCancel = null;
        this._targetRect = null;
        this.unmount();
        const children = [...this._children];
        this._children = [];
        for (const child of children) {
            child.destroy();
        }
        this.parent = null;
    }

    /** Get all children */
    get children(): ReadonlyArray<Widget> { return this._children; }

    /**
     * Build the LayoutNode tree for this widget.
     * Stores a reference so we can sync computed rects back via syncLayout().
     */
    getLayoutNode(): LayoutNode {
        const childNodes = this._children
            .filter(c => c.style.visible !== false)
            .map(c => c.getLayoutNode());

        if (this._layoutNode) {
            this._layoutNode.style = this._style;
            this._layoutNode.children = childNodes;
        } else {
            this._layoutNode = createLayoutNode(this.id, this._style, childNodes);
            const measure = this.measureContent;
            if (measure) {
                this._layoutNode.measure = (innerWidth: number) => measure.call(this, innerWidth);
            }
        }
        return this._layoutNode;
    }

    /**
     * Natural size of this widget's own content (excluding padding and border),
     * given `innerWidth` columns to lay it out in. The layout engine uses it as the
     * base size of a widget with no explicit width/height (CSS `flex-basis: auto`).
     * Leaf widgets that draw text override this; widgets without it measure as the
     * sum/max of their children.
     */
    protected measureContent?(innerWidth: number): ContentSize;

    /**
     * After computeLayout() has been called, sync the computed rects
     * from the layout tree back into widget `_rect` fields.
     * This MUST be called after computeLayout() and before render().
     */
    syncLayout(): void {
        if (this._layoutNode) {
            this._applyRect({ ...this._layoutNode.computed });
        }

        // Sync children (match visible children to layout node children)
        const visibleChildren = this._children.filter(c => c.style.visible !== false);
        for (let i = 0; i < visibleChildren.length; i++) {
            visibleChildren[i].syncLayout();
        }
    }

    /**
     * Render this widget (and children) into the screen buffer.
     * Automatically pushes a clip region if overflow is hidden (default).
     */
    render(screen: Screen): void {
        if (this._style.visible === false) return;

        // Push clip region if overflow is hidden (default style)
        const shouldClip = this._style.overflow !== 'visible';
        if (shouldClip) {
            screen.pushClip(this._rect);
            // Partial repaint: nothing of this subtree lands in the repainted region.
            const clip = screen.activeClip;
            if (_partialPaint && clip && (clip.width <= 0 || clip.height <= 0)) {
                screen.popClip();
                return;
            }
        }

        emitA11y(this._a11y, (data: string) => screen.writeAnsi(data), 'start');

        // Render own content with error isolation
        try {
            const start = performance.now();
            this._renderSelf(screen);
            const duration = performance.now() - start;
            this._renderStats.renderCount++;
            this._renderStats.lastDurationMs = duration;
            this._renderStats.totalDurationMs += duration;
            this._renderError = null;
            this._dirty = false;
        } catch (err) {
            this._renderError = err instanceof Error ? err : new Error(String(err));
            // Keep widget dirty so it will be retried on the next frame
            this._dirty = true;
            // Visual fallback in dev mode — show a red placeholder with widget name
            if (process.env.NODE_ENV !== 'production') {
                const { x, y, width } = this._rect;
                if (width > 2) {
                    const label = `Error: ${this.constructor.name}`;
                    const truncated = truncate(label, Math.max(3, width - 2), '');
                    screen.writeString(x + 1, y, truncated, {
                        fg: { type: 'named', name: 'red' },
                    });
                }
            }
        }

        // Render border
        this._renderBorder(screen);

        // Render children
        const sortedChildren = [...this._children].sort((a, b) => {
            const az = a.style.zIndex ?? 0;
            const bz = b.style.zIndex ?? 0;
            return az - bz;
        });
        for (const child of sortedChildren) {
            child.render(screen);
        }

        // Pop clip region
        if (shouldClip) {
            screen.popClip();
        }

        emitA11y(this._a11y, (data: string) => screen.writeAnsi(data), 'end');
    }

    /**
     * Override this to render the widget's own content.
     * The rect is available as `this._rect`.
     */
    protected abstract _renderSelf(screen: Screen): void;

    /**
     * Update the widget with previous props/state.
     * Subclasses override this with a specific type parameter
     * to receive typed previous state instead of `any`.
     *
     * @example
     * ```ts
     * update(previousProps: MyWidgetProps): void {
     *   if (previousProps.label !== this.props.label) {
     *     this.markDirty();
     *   }
     * }
     * ```
     */
    update<T = unknown>(_previousProps: T): void {
        this.markDirty();
    }

    /**
     * Update the computed rect from layout results.
     */
    updateRect(rect: Rect): void {
        this._applyRect(rect);
    }

    private _applyRect(newRect: Rect): void {
        const { width, height } = this._rect;
        this._applyRectNow(newRect);
        this._emitResize(width, height);
    }

    private _emitResize(width: number, height: number): void {
        if (this._rect.width !== width || this._rect.height !== height) this.events.emit('resize', this._rect);
    }

    private _applyRectNow(newRect: Rect): void {
        if (this._rect.width === 0 && this._rect.height === 0) {
            // First render, do not animate
            this._rect = newRect;
            return;
        }

        if (!this.layoutTransition) {
            if (this._layoutCancel) {
                this._layoutCancel();
                this._layoutCancel = null;
                this._targetRect = null;
            }
            this._rect = newRect;
            return;
        }
        
        // If target is same, ignore
        if (this._targetRect && 
            this._targetRect.x === newRect.x && 
            this._targetRect.y === newRect.y && 
            this._targetRect.width === newRect.width && 
            this._targetRect.height === newRect.height) {
            return;
        }
        
        if (this._rect.x === newRect.x && 
            this._rect.y === newRect.y && 
            this._rect.width === newRect.width && 
            this._rect.height === newRect.height) {
            return;
        }
        
        if (this._layoutCancel) {
            this._layoutCancel();
        }
        
        this._targetRect = { ...newRect };
        
        const config = typeof this.layoutTransition === 'boolean' 
            ? 'default' 
            : this.layoutTransition;
            
        this._layoutCancel = animateRect(this._rect, newRect, {
            config,
            onFrame: (rect) => {
                const { width, height } = this._rect;
                this._rect = rect;
                this.markDirty();
                this._emitResize(width, height);
            },
            onComplete: () => {
                this._layoutCancel = null;
                this._targetRect = null;
            }
        });
    }

    /**
     * Mark this widget as needing re-render.
     * Propagates up to parent so the render loop can detect changes.
     */
    markDirty(): void {
        this._needsPaint = true;
        this._invalidate();
    }

    /** Mark this widget and its ancestors dirty (and their layout) without repainting this widget itself. */
    private _invalidate(): void {
        for (let w: Widget | null = this; w && !w._dirty; w = w.parent) {
            w._dirty = true;
            if (w._layoutNode) w._layoutNode._dirty = true;
            if (!w.parent) w.onDirty?.();
        }
    }

    /**
     * Marks the widget as dirty without invalidating the layout node.
     * Used for performance optimizations like memoized scrolling.
     */
    protected _markDirtyNoLayout(): void {
        this._needsPaint = true;
        for (let w: Widget | null = this; w && !w._dirty; w = w.parent) {
            w._dirty = true;
            if (!w.parent) w.onDirty?.();
        }
    }

    /**
     * Clear the dirty flag after rendering.
     * Widgets with a render error stay dirty so they are retried on the next frame.
     */
    clearDirty(): void {
        if (this._renderError) {
            this._dirty = true;
            this._needsPaint = true;
            return;
        }
        this._dirty = false;
        this._needsPaint = false;
        const p = this._paintedRect, r = this._rect;
        if (p) { p.x = r.x; p.y = r.y; p.width = r.width; p.height = r.height; }
        else this._paintedRect = { x: r.x, y: r.y, width: r.width, height: r.height };
        for (const child of this._children) {
            child.clearDirty();
            // If child remains dirty due to render error, keep ancestor dirty too
            if (child._dirty) {
                this._dirty = true;
            }
        }
    }

    /**
     * Repaint only what changed since the last frame into a back buffer that still
     * holds that frame: for each changed widget, clear its rect and re-render the
     * tree clipped to it, in normal paint order (so ancestors' backgrounds and
     * overlapping siblings are included). Returns false, without touching the
     * screen, when that is not provably equal to a full repaint; the caller must
     * then clear and render() everything. Call on the root after layout.
     */
    renderDirty(screen: Screen): boolean {
        const regions: Rect[] = [];
        if (!this._collectDirty(regions) || regions.length > 16) return false;
        _partialPaint = true;
        try {
            for (const r of regions) {
                if (r.width <= 0 || r.height <= 0) continue;
                screen.clearRect(r);
                screen.pushClip(r);
                try { this.render(screen); } finally { screen.popClip(); }
            }
        } finally {
            _partialPaint = false;
        }
        return true;
    }

    /** Collect regions to repaint; false if the layout changed or a region can't be bounded. */
    private _collectDirty(regions: Rect[]): boolean {
        if (this._style.visible === false) {
            // Hidden since the last frame: its old area must be cleared.
            if (this._needsPaint && this._paintedRect) regions.push(this._paintedRect);
            return true;
        }
        // overflow: visible can paint outside the rect, so the rect does not bound it.
        if (this._style.overflow === 'visible') return false;
        const p = this._paintedRect, r = this._rect;
        if (!p || p.x !== r.x || p.y !== r.y || p.width !== r.width || p.height !== r.height) return false;
        if (!this._dirty && !this._needsPaint) return this._collectClean();
        // A custom render() may move children (scroll offsets, centering), so repaint it whole.
        let target = this._needsPaint || this.render !== Widget.prototype.render;
        if (!target) {
            target = true;
            for (const c of this._children) if (c._dirty) { target = false; break; }
        }
        if (target) {
            regions.push(p);
            return true;
        }
        for (const c of this._children) if (!c._collectDirty(regions)) return false;
        return true;
    }

    /** A clean subtree must not have moved or gained unbounded painting. */
    private _collectClean(): boolean {
        if (this._style.visible === false) return true;
        if (this._style.overflow === 'visible') return false;
        const p = this._paintedRect, r = this._rect;
        if (!p || p.x !== r.x || p.y !== r.y || p.width !== r.width || p.height !== r.height) return false;
        for (const c of this._children) if (!c._collectClean()) return false;
        return true;
    }

    /** Check if this widget (or any child) needs re-rendering */
    get isDirty(): boolean { return this._dirty; }

    /** Get the last render error, if any */
    get renderError(): Error | null { return this._renderError; }

    /**
     * Sanitize text content by stripping ANSI escape sequences.
     *
     * When `sanitizeContent` is `true` (default), all ANSI escapes and
     * control characters are stripped. When `false` (e.g. `Text` with
     * `raw: true`), SGR formatting is preserved but cursor movement, screen
     * clears, and OSC sequences (title, clipboard, hyperlinks) are still
     * stripped — content is never passed through completely unsanitized.
     *
     * Subclasses can override to customize behavior.
     */
    protected sanitize(text: string): string {
        if (this.sanitizeContent) {
            return stripAnsiEscapes(text);
        }
        return sanitizeForDisplay(text, /* allowFormatting */ true);
    }

    /**
     * Render the border around this widget, including focus ring if focused.
     */
    protected _renderBorder(screen: Screen): void {
        const border = this._style.border;
        const hasBorder = border && border !== 'none';
        const showFocusRing = this.isFocused && this.focusable
            && this._style.focusRingStyle !== 'none';

        if (!hasBorder && !showFocusRing) return;

        const { x, y, width, height } = this._rect;
        if (width < 2 || height < 2) return;

        if (hasBorder) {
            const useAscii =
                (this._style.asciiOnly ?? false) || !caps.unicode;

            const chars = getBorderChars(
                border,
                undefined,
                useAscii
            );

            if (!chars) return;

            const attrs = styleToCellAttrs(this._style);
            const borderFg = this._style.borderColor ?? attrs.fg;

            // Use focus ring color when focused, otherwise normal border color
            const fg = showFocusRing
                ? (this._style.focusRingColor ?? { type: 'named' as const, name: 'cyan' as const })
                : borderFg;
            const cellStyle = { fg };

            // Top edge
            screen.setCell(x, y, { char: chars.topLeft, ...cellStyle });
            for (let c = 1; c < width - 1; c++) {
                screen.setCell(x + c, y, { char: chars.top, ...cellStyle });
            }
            screen.setCell(x + width - 1, y, { char: chars.topRight, ...cellStyle });

            // Bottom edge
            screen.setCell(x, y + height - 1, { char: chars.bottomLeft, ...cellStyle });
            for (let c = 1; c < width - 1; c++) {
                screen.setCell(x + c, y + height - 1, { char: chars.bottom, ...cellStyle });
            }
            screen.setCell(x + width - 1, y + height - 1, { char: chars.bottomRight, ...cellStyle });

            // Left and right edges
            for (let r = 1; r < height - 1; r++) {
                screen.setCell(x, y + r, { char: chars.left, ...cellStyle });
                screen.setCell(x + width - 1, y + r, { char: chars.right, ...cellStyle });
            }
        } else if (showFocusRing) {
            // No border — render corner bracket focus indicators
            const fg = this._style.focusRingColor ?? { type: 'named' as const, name: 'cyan' as const };
            const cellStyle = { fg, bold: true };

            const useAscii = (this._style.asciiOnly ?? false) || !caps.unicode;
            const corner = useAscii ? '+' : '┌';
            const horizontal = useAscii ? '-' : '─';
            const vertical = useAscii ? '|' : '│';

            // Top-left corner
            screen.setCell(x, y, { char: corner, ...cellStyle });
            if (width > 2) screen.setCell(x + 1, y, { char: horizontal, ...cellStyle });

            // Top-right corner
            screen.setCell(x + width - 1, y, { char: corner, ...cellStyle });
            if (width > 2) screen.setCell(x + width - 2, y, { char: horizontal, ...cellStyle });

            // Bottom-left corner
            screen.setCell(x, y + height - 1, { char: corner, ...cellStyle });
            if (width > 2) screen.setCell(x + 1, y + height - 1, { char: horizontal, ...cellStyle });

            // Bottom-right corner
            screen.setCell(x + width - 1, y + height - 1, { char: corner, ...cellStyle });
            if (width > 2) screen.setCell(x + width - 2, y + height - 1, { char: horizontal, ...cellStyle });

            // Short vertical marks if tall enough
            if (height > 2) {
                screen.setCell(x, y + 1, { char: vertical, ...cellStyle });
                screen.setCell(x + width - 1, y + 1, { char: vertical, ...cellStyle });
                screen.setCell(x, y + height - 2, { char: vertical, ...cellStyle });
                screen.setCell(x + width - 1, y + height - 2, { char: vertical, ...cellStyle });
            }
        }
    }

    /**
     * Get the inner content area (after border + padding).
     */
    protected _getContentRect(): Rect {
        const padding = normalizeEdges(this._style.padding);
        const border = this._style.border && this._style.border !== 'none' ? 1 : 0;

        return {
            x: this._rect.x + padding.left + border,
            y: this._rect.y + padding.top + border,
            width: Math.max(0, this._rect.width - padding.left - padding.right - border * 2),
            height: Math.max(0, this._rect.height - padding.top - padding.bottom - border * 2),
        };
    }

    /**
     * Check if a point hits this widget.
     */
    hitTest(x: number, y: number): boolean {
        return containsPoint(this._rect, x, y);
    }

    /** Lifecycle: called when the widget is mounted */
    mount(): void {
        this._unmounted = false;
        this.events.emit('mount', undefined as any); // as any: EventEmitter payload typed as never for void events; cast required
        for (const child of this._children) {
            child.mount();
        }
    }

    /** Lifecycle: called when the widget is unmounted */
    unmount(): void {
        if (this._unmounted) return;
        this._unmounted = true;
        this._layoutCancel?.();
        this._layoutCancel = null;
        this._targetRect = null;
        for (const child of this._children) {
            child.unmount();
        }
        this.events.emit('unmount', undefined as any); // as any: EventEmitter payload typed as never for void events; cast required
        this.events.removeAll();
    }
}
