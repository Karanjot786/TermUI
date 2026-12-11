// Select — single-item dropdown selector
import { Widget } from '@termuijs/widgets';
import { type Style, type Screen, type KeyEvent, mergeStyles, defaultStyle, styleToCellAttrs, caps, truncate } from '@termuijs/core';
import { firstEnabledIndex, nextEnabledIndex, previousEnabledIndex } from './navigation.js';

export interface SelectOption { label: string; value: string; disabled?: boolean; }
export interface SelectOptions {
    placeholder?: string;
    activeColor?: Style['fg'];
    onSelect?: (option: SelectOption, index: number) => void;
    signal?: AbortSignal;
}

export class Select extends Widget {
    private _options: SelectOption[];
    private _selectedIndex = -1;
    private _isOpen = false;
    private _placeholder: string;
    private _activeColor: Style['fg'];
    private _onSelect?: (option: SelectOption, index: number) => void;
    private _closedHeight: number;
    private _onComplete?: (option: SelectOption) => void;
    focusable = true;
    private readonly _keyHandler = (event: KeyEvent): void => { this.handleKey(event); };
    public signal?: AbortSignal;

    constructor(options: SelectOption[], config: SelectOptions = {}, style?: Partial<Style>) {
        super(mergeStyles(mergeStyles(defaultStyle(), { height: 1 }), style ?? {}));
        this._closedHeight = typeof this._style.height === 'number' ? this._style.height : 1;
        this._options = options;
        this._selectedIndex = firstEnabledIndex(options, option => Boolean(option.disabled));
        this._placeholder = config.placeholder ?? 'Select...';
        this._activeColor = config.activeColor ?? { type: 'named', name: 'cyan' };
        this._onSelect = config.onSelect;
        this.signal = config.signal;
        this.events.on('key', this._keyHandler);
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
    }

    handleKey(event: KeyEvent): void {
        switch (event.key) {
            case 'down': if (this._isOpen) this.selectNext(); else this.open(); break;
            case 'up': if (this._isOpen) this.selectPrev(); else this.open(); break;
            case 'enter':
            case 'space': if (this._isOpen) this.confirm(); else this.open(); break;
            case 'escape': if (this._isOpen) this.close(); break;
        }
    }

    get selectedOption(): SelectOption | undefined { return this._selectedIndex >= 0 ? this._options[this._selectedIndex] : undefined; }
    get selectedIndex(): number { return this._selectedIndex; }
    get isOpen(): boolean { return this._isOpen; }
    open(): void { this._isOpen = true; this._expandHeight(); this.markDirty(); }
    close(): void { this._isOpen = false; this._restoreHeight(); this.markDirty(); }
    toggle(): void {
        this._isOpen = !this._isOpen;
        if (this._isOpen) { this._expandHeight(); } else { this._restoreHeight(); }
        this.markDirty();
    }

    private _expandHeight(): void {
        this.updateRect({ ...this._rect, height: this._closedHeight + this._options.length });
    }
    private _restoreHeight(): void {
        this.updateRect({ ...this._rect, height: this._closedHeight });
    }

    selectNext(): void {
        const next = nextEnabledIndex(this._options, this._selectedIndex, option => Boolean(option.disabled));
        if (next !== this._selectedIndex) {
            this._selectedIndex = next;
            this.markDirty();
        }
    }
    selectPrev(): void {
        const prev = previousEnabledIndex(this._options, this._selectedIndex, option => Boolean(option.disabled));
        if (prev !== this._selectedIndex) {
            this._selectedIndex = prev;
            this.markDirty();
        }
    }
    confirm(): void {
        const opt = this._options[this._selectedIndex];
        if (opt && !opt.disabled) { 
            this._onSelect?.(opt, this._selectedIndex); 
            this._onComplete?.(opt);
            this._isOpen = false; 
            this._restoreHeight(); 
            this.markDirty(); 
        }
    }

    onComplete(cb: (option: SelectOption) => void): void {
        this._onComplete = cb;
    }

    protected _renderSelf(screen: Screen): void {
        const { x, y, width } = this._rect;
        if (width <= 0) return;
        const attrs = styleToCellAttrs(this.style);
        const sel = this.selectedOption;
        const label = sel ? sel.label : this._placeholder;
        const prefix = this._isOpen ? (caps.unicode ? '▼ ' : 'v ') : (caps.unicode ? '▶ ' : '> ');
        screen.writeString(x, y, truncate(prefix + label, width, ''), { ...attrs, fg: this._activeColor });
        if (this._isOpen) {
            for (let i = 0; i < this._options.length; i++) {
                const o = this._options[i];
                const isSel = i === this._selectedIndex;
                const m = isSel ? (caps.unicode ? '● ' : '* ') : '  ';
                screen.writeString(x, y + 1 + i, truncate(m + o.label, width, ''), {
                    ...attrs,
                    fg: o.disabled ? { type: 'named' as const, name: 'brightBlack' as const } : isSel ? this._activeColor : attrs.fg,
                    bold: isSel, dim: o.disabled,
                });
            }
        }
    }
}
