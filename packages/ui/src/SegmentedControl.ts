// SegmentedControl — single-selection segmented control

import { Widget } from '@termuijs/widgets';
import {
    type Style,
    type Screen,
    type KeyEvent,
    type Color,
    mergeStyles,
    defaultStyle,
    styleToCellAttrs,
    caps,
    stringWidth,
    truncate,
} from '@termuijs/core';

export interface SegmentedControlOptions {
    options: string[];
    value?: string;
    activeColor?: Style['fg'];
    onChange?: (value: string) => void;
}

export class SegmentedControl extends Widget {
    private _options: string[];
    private _selectedIndex = 0;
    private _activeColor: Color;
    private _onChange?: (value: string) => void;

    focusable = true;

    private readonly _keyHandler = (event: KeyEvent): void => { this.handleKey(event); };

    constructor(config: SegmentedControlOptions) {
        super(mergeStyles(defaultStyle(), { height: 1 }));

        this._options = config.options;

        const index = this._options.indexOf(
            config.value ?? this._options[0]
        );

        this._selectedIndex = index >= 0 ? index : 0;

        this._activeColor =
            config.activeColor ??
            { type: 'named', name: 'cyan' };

        this._onChange = config.onChange;
        this.events.on('key', this._keyHandler);
    }

    override mount(): void {
        super.mount();
        this.events.off('key', this._keyHandler);
        this.events.on('key', this._keyHandler);
    }

    get value(): string {
        return this._options[this._selectedIndex];
    }

    private _setIndex(index: number): void {
        if (
            index < 0 ||
            index >= this._options.length ||
            index === this._selectedIndex
        ) {
            return;
        }

        this._selectedIndex = index;
        this._onChange?.(this.value);
        this.markDirty();
    }

    next(): void {
        this._setIndex(this._selectedIndex + 1);
    }

    prev(): void {
        this._setIndex(this._selectedIndex - 1);
    }

    handleKey(event: KeyEvent): void {
        switch (event.key) {
            case 'left':
                this.prev();
                break;

            case 'right':
                this.next();
                break;
            case 'home':
                this._setIndex(0);
                break;
            case 'end':
                this._setIndex(this._options.length - 1);
                break;
        }
    }

    protected _renderSelf(screen: Screen): void {
        const { x, y, width } = this._rect;

        if (width <= 0) {
            return;
        }

        const attrs = styleToCellAttrs(this.style);

        const separator = caps.unicode ? ' │ ' : ' | ';

        let col = x;
        const right = x + width;

        const writeSegment = (
            text: string,
            segmentAttrs = attrs
        ): boolean => {
            const remaining = right - col;

            if (remaining <= 0) {
                return false;
            }

            const visible = truncate(text, remaining, '');

            if (visible.length === 0) {
                return false;
            }

            screen.writeString(col, y, visible, segmentAttrs);
            col += stringWidth(visible);

            return stringWidth(text) <= remaining;
        };

        if (!writeSegment('[ ')) {
            return;
        }

        for (let i = 0; i < this._options.length; i++) {
            const active = i === this._selectedIndex;

            if (!writeSegment(
                this._options[i],
                {
                    ...attrs,
                    fg: active ? this._activeColor : attrs.fg,
                    bold: active,
                }
            )) {
                return;
            }

            if (i < this._options.length - 1) {
                if (!writeSegment(separator)) {
                    return;
                }
            }
        }

        writeSegment(' ]');
    }
}
