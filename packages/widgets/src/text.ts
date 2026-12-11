import { stringWidth, truncate } from '@termuijs/core';

/** Clip `text` to at most `width` terminal columns (no ellipsis). */
export const clipWidth = (text: string, width: number): string =>
    width <= 0 ? '' : truncate(text, width, '');

/** Pad `text` with trailing spaces up to `width` terminal columns (never truncates). */
export const padEndWidth = (text: string, width: number): string =>
    text + ' '.repeat(Math.max(0, width - stringWidth(text)));

/** Pad `text` with leading spaces up to `width` terminal columns (never truncates). */
export const padStartWidth = (text: string, width: number): string =>
    ' '.repeat(Math.max(0, width - stringWidth(text))) + text;

/** Clip to `width` columns, then pad with trailing spaces to exactly `width`. */
export const fitWidth = (text: string, width: number): string =>
    padEndWidth(clipWidth(text, width), width);
