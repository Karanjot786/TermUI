// LinearPrompt — screen-reader-friendly linear prompt rendering
import { Widget } from '@termuijs/widgets';
import { type Style, type Screen, type KeyEvent, mergeStyles, defaultStyle, styleToCellAttrs, truncate } from '@termuijs/core';

export interface LinearPromptOption {
    label: string;
    value: string;
    disabled?: boolean;
}

export interface LinearPromptOptions {
    question: string;
    activeColor?: Style['fg'];
    onSelect?: (option: LinearPromptOption, index: number) => void;
}

export class LinearPrompt extends Widget {
    private _options: LinearPromptOption[];
    private _selectedIndex = 0;
    private _question: string;
    private _activeColor: Style['fg'];
    private _onSelect?: (option: LinearPromptOption, index: number) => void;
    focusable = true;

    private readonly _keyHandler = (event: KeyEvent): void => { this.handleKey(event); };

    constructor(options: LinearPromptOption[], config: LinearPromptOptions) {
        super(mergeStyles(defaultStyle(), { height: options.length + 2 }));
        this._options = options;
        this._question = config.question;
        this._activeColor = config.activeColor ?? { type: 'named', name: 'cyan' };
        this._onSelect = config.onSelect;
        this.events.on('key', this._keyHandler);
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
    }

    get selectedOption(): LinearPromptOption | undefined {
        return this._options[this._selectedIndex];
    }

    get selectedIndex(): number {
        return this._selectedIndex;
    }

    selectNext(): void {
        let n = this._selectedIndex + 1;
        while (n < this._options.length && this._options[n]?.disabled) n++;
        if (n < this._options.length) {
            this._selectedIndex = n;
            this.markDirty();
        }
    }

    selectPrev(): void {
        let n = this._selectedIndex - 1;
        while (n >= 0 && this._options[n]?.disabled) n--;
        if (n >= 0) {
            this._selectedIndex = n;
            this.markDirty();
        }
    }

    confirm(): void {
        const opt = this._options[this._selectedIndex];
        if (opt && !opt.disabled) {
            this._onSelect?.(opt, this._selectedIndex);
            this.markDirty();
        }
    }

    handleKey(event: KeyEvent): void {
        switch (event.key) {
            case 'down':
                this.selectNext();
                break;

            case 'up':
                this.selectPrev();
                break;

            case 'enter':
                this.confirm();
                break;

            case 'tab':
                this.selectNext();
                break;

            case 'shift+tab':
                // Note: shift+tab is not directly supported in most terminals,
                // but we handle it for completeness if the platform provides it
                this.selectPrev();
                break;
        }
    }

    protected _renderSelf(screen: Screen): void {
        const { x, y, width, height } = this._rect;
        if (width <= 0 || height <= 0) return;

        const attrs = styleToCellAttrs(this.style);
        let currentY = y;

        // Render question
        screen.writeString(x, currentY, truncate(this._question, width, ''), attrs);
        currentY++;

        // Render options sequentially without positioning codes
        for (let i = 0; i < this._options.length && currentY < y + height; i++) {
            const opt = this._options[i];
            const isSel = i === this._selectedIndex;
            const marker = isSel ? '> ' : '  ';

            screen.writeString(
                x,
                currentY,
                truncate(marker + opt.label, width, ''),
                {
                    ...attrs,
                    fg: opt.disabled
                        ? { type: 'named', name: 'brightBlack' }
                        : isSel
                        ? this._activeColor
                        : attrs.fg,
                    bold: isSel,
                    dim: opt.disabled,
                }
            );

            currentY++;
        }
    }
}
