// ─────────────────────────────────────────────────────
// @termuijs/widgets — SplitPane layout widget
// ─────────────────────────────────────────────────────

import {
    type Screen,
    type Style,
    type KeyEvent,
    caps,
    styleToCellAttrs,
} from '@termuijs/core';
import { Widget } from '../base/Widget.js';

export type SplitDirection = 'horizontal' | 'vertical';

export interface SplitPaneOptions {
    ratio?: number;
    minSize?: number;
    direction?: SplitDirection;
    persistent?: boolean;
}

/**
 * SplitPane — two-pane resizable layout widget.
 */
export class SplitPane extends Widget {
    private _ratio: number;
    private readonly _minSize: number;
    private _direction: SplitDirection;
    private readonly _persistent: boolean;
    private readonly _keyHandler = (event: KeyEvent): void => this.handleKey(event);

    constructor(
        left: Widget,
        right: Widget,
        style: Partial<Style> = {},
        opts: SplitPaneOptions = {},
    ) {
        super(style);

        this._ratio = opts.ratio ?? 0.5;
        this._minSize = opts.minSize ?? 1;
        this._direction = opts.direction ?? 'horizontal';
        this._persistent = opts.persistent ?? false;

        this.focusable = true;
        this.addChild(left);
        this.addChild(right);
        this.events.on('key', this._keyHandler);
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
    }

    getRatio(): number {
        return this._ratio;
    }

    setRatio(ratio: number): void {
        const content = this._getContentRect();

        const totalSize =
            this._direction === 'horizontal'
                ? content.width
                : content.height;

        const newRatio =
            totalSize > 0 ? this._clampRatio(ratio, totalSize) : ratio;

        if (newRatio !== this._ratio) {
            this._ratio = newRatio;
            this.markDirty();
        }
    }

    handleKey(event: KeyEvent): void {
        if (!event.shift) return;

        const content = this._getContentRect();

        const totalSize =
            this._direction === 'horizontal'
                ? content.width
                : content.height;

        if (totalSize <= 0) return;

        const step = 1 / totalSize;

        if (
            (this._direction === 'horizontal' &&
                event.key === 'left') ||
            (this._direction === 'vertical' &&
                event.key === 'up')
        ) {
            this.setRatio(this._ratio - step);
        } else if (
            (this._direction === 'horizontal' &&
                event.key === 'right') ||
            (this._direction === 'vertical' &&
                event.key === 'down')
        ) {
            this.setRatio(this._ratio + step);
        }
    }

    private _dragging = false;

    /**
     * Grabbing a divider that renders exactly one cell wide is hard to hit
     * with a mouse, so accept a click within this many cells of the
     * rendered divider position as a valid grab.
     */
    private static readonly DIVIDER_HIT_TOLERANCE = 1;

    handleMouse(event: import('@termuijs/core').MouseEvent): void {
        const { x, y, width, height } = this._getContentRect();
        if (width <= 0 || height <= 0) return;

        if (this._direction === 'horizontal') {
            const dividerX = x + Math.floor(this._ratio * width);

            if (event.type === 'mousedown' && event.button === 'left') {
                if (Math.abs(event.x - dividerX) <= SplitPane.DIVIDER_HIT_TOLERANCE) {
                    this._dragging = true;
                }
            } else if ((event.type === 'mousemove' || event.type === 'drag') && this._dragging) {
                const newRatio = (event.x - x) / width;
                this.setRatio(newRatio);
            } else if (event.type === 'mouseup' || event.type === 'dragend') {
                this._dragging = false;
            }
        } else {
            const dividerY = y + Math.floor(this._ratio * height);

            if (event.type === 'mousedown' && event.button === 'left') {
                if (Math.abs(event.y - dividerY) <= SplitPane.DIVIDER_HIT_TOLERANCE) {
                    this._dragging = true;
                }
            } else if ((event.type === 'mousemove' || event.type === 'drag') && this._dragging) {
                const newRatio = (event.y - y) / height;
                this.setRatio(newRatio);
            } else if (event.type === 'mouseup' || event.type === 'dragend') {
                this._dragging = false;
            }
        }
    }

    saveLayout(): string {
        if (!this._persistent) {
            return '';
        }

        return JSON.stringify({
            ratio: this._ratio,
            direction: this._direction,
        });
    }

    loadLayout(data: string): void {
        try {
            const layout = JSON.parse(data);

            let changed = false;

            if (
                typeof layout.ratio === 'number' &&
                layout.ratio !== this._ratio
            ) {
                const content = this._getContentRect();
                const totalSize = this._direction === 'horizontal' ? content.width : content.height;
                this._ratio = totalSize > 0
                    ? this._clampRatio(layout.ratio, totalSize)
                    : layout.ratio;
                changed = true;
            }

            if (
                layout.direction === 'horizontal' ||
                layout.direction === 'vertical'
            ) {
                if (layout.direction !== this._direction) {
                    this._direction = layout.direction;
                    changed = true;
                }
            }

            if (changed) {
                this.markDirty();
            }
        } catch {
            // Ignore malformed layout data
        }
    }

    override syncLayout(): void {
        super.syncLayout();
        this._positionChildren();
    }

    protected _renderSelf(screen: Screen): void {
        const { x, y, width, height } = this._getContentRect();

        if (width <= 0 || height <= 0) {
            return;
        }

        const dividerChar = caps.unicode ? '│' : '|';
        const attrs = styleToCellAttrs(this._style);

        if (this._direction === 'horizontal') {
            const firstSize = Math.floor(this._ratio * width);
            const dividerX = x + firstSize;

            for (let row = 0; row < height; row++) {
                screen.setCell(dividerX, y + row, {
                    char: dividerChar,
                    ...attrs,
                });
            }
        } else {
            const firstSize = Math.floor(this._ratio * height);
            const dividerY = y + firstSize;

            for (let col = 0; col < width; col++) {
                screen.setCell(col + x, dividerY, {
                    char: caps.unicode ? '─' : '-',
                    ...attrs,
                });
            }
        }
    }

    private _clampRatio(
        ratio: number,
        totalSize: number,
    ): number {
        const minRatio = this._minSize / totalSize;
        const maxRatio = 1 - this._minSize / totalSize;

        return Math.max(minRatio, Math.min(maxRatio, ratio));
    }

    private _positionChildren(): void {
        const left = this._children[0];
        const right = this._children[1];

        if (!left || !right) {
            return;
        }

        const { x, y, width, height } = this._getContentRect();

        if (width <= 0 || height <= 0) {
            return;
        }

        if (this._direction === 'horizontal') {
            const firstWidth = Math.floor(this._ratio * width);

            left.updateRect({
                x,
                y,
                width: firstWidth,
                height,
            });

            right.updateRect({
                x: x + firstWidth + 1,
                y,
                width: Math.max(0, width - firstWidth - 1),
                height,
            });
        } else {
            const firstHeight = Math.floor(this._ratio * height);

            left.updateRect({
                x,
                y,
                width,
                height: firstHeight,
            });

            right.updateRect({
                x,
                y: y + firstHeight + 1,
                width,
                height: Math.max(0, height - firstHeight - 1),
            });
        }
    }
}