import {
    type Screen,
    type KeyEvent,
    type Style,
    caps,
    mergeStyles,
    defaultStyle,
    styleToCellAttrs,
    truncate,
} from '@termuijs/core';
import { Widget } from '@termuijs/widgets';

export interface DisclosureOptions {
    summary: string;
    defaultOpen?: boolean;
    onToggle?: (open: boolean) => void;
}

export class Disclosure extends Widget {
    private _isOpen: boolean;
    private summary: string;
    private onToggleCallback?: (open: boolean) => void;
    private content: Widget;
    private _customStyle: Style;

    private readonly _keyHandler = (event: KeyEvent): void => { this.handleKey(event); };

    constructor(content: Widget, options: DisclosureOptions, style?: Partial<Style>) {
        super();
        
        this.content = content;
        this.summary = options.summary;
        this._isOpen = options.defaultOpen ?? false;
        this.onToggleCallback = options.onToggle;
        
        this._customStyle = mergeStyles(defaultStyle(), style ?? {}) as Style;
        
        this.focusable = true;
        this.events.on('key', this._keyHandler);
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
    }

    get isOpen(): boolean {
        return this._isOpen;
    }

    open(): void {
        if (!this._isOpen) {
            this._isOpen = true;
            this.markDirty();
            this.onToggleCallback?.(true);
        }
    }

    close(): void {
        if (this._isOpen) {
            this._isOpen = false;
            this.markDirty();
            this.onToggleCallback?.(false);
        }
    }

    toggle(): void {
        this._isOpen = !this._isOpen;
        this.markDirty();
        this.onToggleCallback?.(this._isOpen);
    }

    handleKey(event: KeyEvent): void {
        const key = event.key.toLowerCase();
        if (key === 'enter' || key === ' ' || key === 'space') {
            this.toggle();
        }
    }

    protected _renderSelf(screen: Screen): void {
        if (!this.rect || this.rect.width <= 0) return;

        const { x, y, width, height } = this.rect;

        const marker = caps.unicode
            ? (this._isOpen ? '▾' : '▸')
            : (this._isOpen ? 'v' : '>');

        const headerText = `${marker} ${this.summary}`;
        const truncatedHeader = truncate(headerText, width);

        screen.writeString(x, y, truncatedHeader, styleToCellAttrs(this._customStyle));

        if (this._isOpen && this.content) {
            const childRect = {
                x,
                y: y + 1,
                width,
                height: Math.max(0, height - 1),
            };

            this.content.updateRect(childRect);
            this.content.render(screen);
        }
    }
}