// ─────────────────────────────────────────────────────
// @termuijs/core — Event types
// ─────────────────────────────────────────────────────

/**
 * Keyboard event emitted when a key is pressed.
 */
export interface KeyEvent {
    /** Human-readable key name: 'a', 'enter', 'up', 'f1', 'tab', etc. */
    key: string;
    /** Raw byte sequence from stdin */
    raw: Buffer;
    /** Ctrl modifier held */
    ctrl: boolean;
    /** Alt/Meta modifier held */
    alt: boolean;
    /** Shift modifier held */
    shift: boolean;
    /** The widget ID that currently has focus (target of the event) */
    targetId?: string;
    /** Whether propagation has been stopped */
    _propagationStopped?: boolean;
    /** Whether the default action has been prevented */
    _defaultPrevented?: boolean;
    /** Stop this event from bubbling to parent widgets */
    stopPropagation(): void;
    /** Prevent the default action for this event */
    preventDefault(): void;
}

/**
 * Create a KeyEvent with propagation control methods attached.
 */
export function createKeyEvent(base: {
    key: string;
    raw: Buffer;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    targetId?: string;
}): KeyEvent {
    const event: KeyEvent = {
        ...base,
        _propagationStopped: false,
        _defaultPrevented: false,
        stopPropagation() { this._propagationStopped = true; },
        preventDefault() { this._defaultPrevented = true; },
    };
    return event;
}

/**
 * The text a key event inserts into a text field, or null when it is not text.
 * A real terminal reports 0x20 as key 'space', so that maps to ' '. Single
 * graphemes pass through. Ctrl/alt chords and named keys ('enter', 'left') give null.
 */
export function printableChar(event: Pick<KeyEvent, 'key' | 'ctrl' | 'alt'>): string | null {
    if (event.ctrl || event.alt) return null;
    const key = event.key;
    if (!key) return null;
    if (key === 'space') return ' ';
    if (key.length === 1) return key;
    // Multi-code-unit single grapheme (emoji, combining marks)
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    let n = 0;
    for (const _ of seg.segment(key)) { if (++n > 1) return null; }
    return n === 1 ? key : null;
}

/**
 * Mouse event types.
 */
export type MouseEventType =
    | 'mousedown' | 'mouseup' | 'mousemove' | 'scroll'
    | 'dblclick' | 'drag' | 'dragend' | 'mouseenter' | 'mouseleave' | 'click';
export type MouseButton = 'left' | 'middle' | 'right' | 'none';

/**
 * Mouse event emitted when mouse activity is detected.
 */
export interface MouseEvent {
    /** x (column) position, 0-indexed */
    x: number;
    /** y (row) position, 0-indexed */
    y: number;
    /** Which mouse button */
    button: MouseButton;
    /** Type of mouse event */
    type: MouseEventType;
    /** Vertical scroll delta: -1 = up, 1 = down. Set for vertical wheel events. */
    scrollDelta?: number;
    /** Horizontal scroll delta: -1 = left, 1 = right. Set for horizontal wheel events. */
    scrollDeltaX?: number;
    /** Which axis a scroll event used. Set only for type 'scroll'. */
    scrollAxis?: 'vertical' | 'horizontal';
    /** Ctrl modifier held during the mouse event. SGR bit 0b10000. */
    ctrl?: boolean;
    /** Alt/Meta modifier held during the mouse event. SGR bit 0b1000. */
    alt?: boolean;
    /** Shift modifier held during the mouse event. SGR bit 0b100. */
    shift?: boolean;
}

/**
 * Resize event emitted when the terminal is resized.
 */
export interface ResizeEvent {
    cols: number;
    rows: number;
}

/**
 * Focus event emitted when a widget gains or loses focus.
 */
export interface FocusEvent {
    /** Widget ID that is gaining or losing focus */
    targetId: string;
    /** Type of focus event */
    type: 'focus' | 'blur';
    /** Monotonically increasing sequence number for ordering / staleness detection */
    epoch?: number;
}

/**
 * Map of all event types to their data shapes.
 */
export interface EventMap {
    'key': KeyEvent;
    'mouse': MouseEvent;
    'resize': ResizeEvent;
    'focus': FocusEvent;
    'blur': FocusEvent;
    'render': void;
    'mount': void;
    'unmount': void;
    'tick': number; // delta ms
    'paste': string;
}
