// Tabs — tabbed container with keyboard switching
import { Widget } from '@termuijs/widgets';
import { type Style, type Screen, type KeyEvent, mergeStyles, defaultStyle, styleToCellAttrs, caps, stringWidth, truncate } from '@termuijs/core';

export interface Tab { label: string; content: Widget; }
export interface TabsOptions {
    activeColor?: Style['fg'];
    inactiveColor?: Style['fg'];
    border?: Style['border'];
}

export class Tabs extends Widget {
    private _tabs: Tab[] = [];
    private _activeIndex = 0;
    private _activeColor: NonNullable<Style['fg']>;
    private _inactiveColor: NonNullable<Style['fg']>;
    private _contentMounted = false;
    private readonly _keyHandler = (event: KeyEvent): void => this.handleKey(event);
    focusable = true;

    constructor(tabs: Tab[], options: TabsOptions = {}) {
        super(mergeStyles(defaultStyle(), { flexGrow: 1, border: options.border ?? 'single' }));
        this._tabs = tabs;
        // Tab content is painted by hand, not a child; the parent link lets its markDirty() reach Tabs.
        for (const tab of tabs) tab.content.parent = this;
        this._activeColor = options.activeColor ?? { type: 'named', name: 'cyan' };
        this._inactiveColor = options.inactiveColor ?? { type: 'named', name: 'brightBlack' };
        this.events.on('key', this._keyHandler);
    }

    get activeIndex(): number { return this._activeIndex; }
    selectTab(i: number): void {
        if (i < 0 || i >= this._tabs.length || i === this._activeIndex) return;
        const previous = this.activeContent;
        if (this._contentMounted) previous?.unmount();
        this._activeIndex = i;
        if (this._contentMounted) this.activeContent?.mount();
        this.markDirty();
    }
    nextTab(): void {
        if (this._tabs.length === 0) return;
        this.selectTab((this._activeIndex + 1) % this._tabs.length);
    }
    prevTab(): void {
        if (this._tabs.length === 0) return;
        this.selectTab((this._activeIndex - 1 + this._tabs.length) % this._tabs.length);
    }
    get activeContent(): Widget | undefined { return this._tabs[this._activeIndex]?.content; }

    handleKey(event: KeyEvent): void {
        let handled = false;

        if (event.key === 'left' || (event.key === 'tab' && event.shift)) {
            this.prevTab();
            handled = true;
        } else if (event.key === 'right' || event.key === 'tab') {
            this.nextTab();
            handled = true;
        }

        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
        if (!this._contentMounted) {
            this.activeContent?.mount();
            this._contentMounted = true;
        }
    }

    override unmount(): void {
        if (this._contentMounted) {
            this.activeContent?.unmount();
            this._contentMounted = false;
        }
        super.unmount();
    }

    override destroy(): void {
        super.destroy();
        for (const tab of this._tabs) tab.content.destroy();
        this._tabs = [];
    }

    protected _renderSelf(screen: Screen): void {
        const { x, y, width, height } = this._rect;
        if (width <= 0 || height <= 0) return;
        const attrs = styleToCellAttrs(this.style);
        let col = x;
        const right = x + width;
        const writeSegment = (text: string, segmentAttrs = attrs): boolean => {
            const remaining = right - col;
            if (remaining <= 0) return false;
            const visible = truncate(text, remaining, '');
            if (visible.length === 0) return false;
            screen.writeString(col, y, visible, segmentAttrs);
            col += stringWidth(visible);
            return stringWidth(text) <= remaining;
        };
        for (let i = 0; i < this._tabs.length; i++) {
            const tab = this._tabs[i];
            const isActive = i === this._activeIndex;
            const label = isActive ? ` ${caps.unicode ? '●' : '*'} ${tab.label} ` : `   ${tab.label} `;
            if (!writeSegment(label, {
                ...attrs,
                fg: isActive ? this._activeColor : this._inactiveColor,
                bold: isActive, dim: !isActive,
            })) {
                break;
            }
            if (i < this._tabs.length - 1 && !writeSegment(caps.unicode ? '│' : '|', { ...attrs, dim: true })) break;
        }
        if (height > 1) screen.writeString(x, y + 1, '─'.repeat(width), { ...attrs, dim: true });

        // Render active tab content below the separator
        if (height > 2) {
            const content = this.activeContent;
            if (content) {
                content.updateRect({ x, y: y + 2, width, height: height - 2 });
                content.render(screen);
            }
        }
    }
}
