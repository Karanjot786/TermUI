// Grapheme splitting helper
import { segmenter, isPrintableAscii } from "../utils/unicode.js";

export const splitGraphemes = (str: string): string[] => {
    if (isPrintableAscii(str)) return str.split('');
    return Array.from(segmenter.segment(str), s => s.segment);
};

