import { describe, it, expect } from 'vitest';
import { wordWrap, truncate, stringWidth, segmentWidth, stripAnsi } from './unicode.js';

const ESC = '\x1b';

describe('segmentWidth edge ranges', () => {
    it('treats C0/C1 control characters as zero width', () => {
        expect(segmentWidth('\x01')).toBe(0);
        expect(segmentWidth('\x7f')).toBe(0);
        expect(segmentWidth('\x9f')).toBe(0);
    });
    it('treats combining marks and ZWJ/BOM as zero width', () => {
        expect(segmentWidth('́')).toBe(0);
        expect(segmentWidth('‍')).toBe(0);
        expect(segmentWidth('﻿')).toBe(0);
        expect(segmentWidth('️')).toBe(0);
    });
    it('covers each wide range', () => {
        for (const ch of ['一', '㐀', '豈', '가', '゠', '　', 'あ', 'Ａ', '￠', '\u{20000}', '\u{2a700}', '\u{2f800}']) {
            expect(segmentWidth(ch)).toBe(2);
        }
    });
    it('covers each emoji range', () => {
        for (const ch of ['\u{1F600}', '\u{1F300}', '\u{1F680}', '\u{1F900}', '☀', '✀', '\u{1F1E0}']) {
            expect(segmentWidth(ch)).toBe(2);
        }
    });
    it('a base letter plus combining mark stays one column', () => {
        expect(segmentWidth('é')).toBe(1);
    });
    it('multi-codepoint cluster with non-combining tail is wide', () => {
        expect(segmentWidth('\u{1F468}‍\u{1F469}')).toBe(2);
    });
});

describe('stringWidth with ANSI', () => {
    it('ignores SGR sequences in non-ASCII strings', () => {
        expect(stringWidth(`${ESC}[31m中${ESC}[0m`)).toBe(2);
    });
});

describe('truncate', () => {
    it('returns empty for non-positive width', () => {
        expect(truncate('hello', 0)).toBe('');
        expect(truncate('hello', -3)).toBe('');
    });
    it('returns the input when it fits', () => {
        expect(truncate('hi', 5)).toBe('hi');
    });
    it('truncates plain ASCII with ellipsis', () => {
        expect(truncate('hello world', 6)).toBe('hello…');
    });
    it('when the ellipsis alone does not fit, slices the ellipsis', () => {
        expect(truncate('hello', 1, '...')).toBe('.');
    });
    it('appends reset when ANSI present and ellipsis does not fit', () => {
        expect(truncate(`${ESC}[31mhello`, 1, '...')).toBe(`.${ESC}[0m`);
    });
    it('keeps ANSI codes and appends reset', () => {
        const out = truncate(`${ESC}[31mhello world${ESC}[0m`, 6);
        expect(out).toBe(`${ESC}[31mhello…${ESC}[0m`);
        expect(stringWidth(out)).toBe(6);
    });
    it('does not split a wide character', () => {
        const out = truncate('中文字符', 4);
        expect(out).toBe('中…');
        expect(stringWidth(out)).toBeLessThanOrEqual(4);
    });
});

describe('wordWrap', () => {
    it('is identity for non-positive width', () => {
        expect(wordWrap('a b c', 0)).toBe('a b c');
    });
    it('wraps at word boundaries', () => {
        expect(wordWrap('aaa bbb ccc', 7)).toBe('aaa bbb\nccc');
    });
    it('preserves existing newlines including CRLF', () => {
        expect(wordWrap('ab\r\ncd\nef', 10)).toBe('ab\ncd\nef');
    });
    it('hard-breaks words longer than the width', () => {
        expect(wordWrap('abcdefgh', 3)).toBe('abc\ndef\ngh');
    });
    it('flushes the current line before hard-breaking a long word', () => {
        const lines = wordWrap('ab cdefgh', 3).split('\n');
        expect(lines.map(l => l.trimEnd())).toEqual(['ab', 'cde', 'fgh']);
    });
    it('drops whitespace that would overflow the line', () => {
        const out = wordWrap('aa      bb', 4);
        for (const line of out.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(4);
        expect(stripAnsi(out).replace(/\s+/g, '')).toBe('aabb');
    });
    it('keeps wide characters within width when hard-breaking', () => {
        expect(wordWrap('中文字符', 4)).toBe('中文\n字符');
    });
    it('carries bold state across wrapped lines, closing and reopening it', () => {
        const out = wordWrap(`${ESC}[1maaa bbb${ESC}[0m`, 3);
        const lines = out.split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[0]).toBe(`${ESC}[1maaa${ESC}[0m`);
        expect(lines[1].startsWith(`${ESC}[1m`)).toBe(true);
        expect(stripAnsi(lines[1])).toBe('bbb');
    });
    it('carries fg/bg and every attribute across lines', () => {
        const attrs = `${ESC}[1;2;3;4;5;7;9;31;42m`;
        const lines = wordWrap(`${attrs}xx yy`, 2).split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[0]).toBe(`${attrs}xx${ESC}[0m`);
        expect(lines[1]).toBe(`${attrs}yy${ESC}[0m`);
    });
    it('state carries into the next logical line', () => {
        const [a, b] = wordWrap(`${ESC}[31mone\ntwo`, 10).split('\n');
        expect(a).toBe(`${ESC}[31mone${ESC}[0m`);
        expect(b).toBe(`${ESC}[31mtwo${ESC}[0m`);
    });
    it('reset codes (0 and empty) clear carried state', () => {
        expect(wordWrap(`${ESC}[1mone${ESC}[0m\ntwo`, 10).split('\n')[1]).toBe('two');
        expect(wordWrap(`${ESC}[1mone${ESC}[m\ntwo`, 10).split('\n')[1]).toBe('two');
    });
    it('individual attribute-off codes clear state', () => {
        const input = `${ESC}[1;2;3;4;5;7;9mx${ESC}[22;23;24;25;27;29mx\ny`;
        expect(wordWrap(input, 10).split('\n')[1]).toBe('y');
    });
    it('fg/bg default codes 39/49 clear colours', () => {
        expect(wordWrap(`${ESC}[31;42mx${ESC}[39;49mx\ny`, 10).split('\n')[1]).toBe('y');
    });
    it('tracks bright colours and 256/truecolor in state', () => {
        expect(wordWrap(`${ESC}[91;101mx\ny`, 10).split('\n')[1]).toBe(`${ESC}[91;101my${ESC}[0m`);
        expect(wordWrap(`${ESC}[38;5;200;48;5;17mx\ny`, 10).split('\n')[1]).toBe(`${ESC}[38;5;200;48;5;17my${ESC}[0m`);
        expect(wordWrap(`${ESC}[38;2;1;2;3;48;2;4;5;6mx\ny`, 10).split('\n')[1]).toBe(`${ESC}[38;2;1;2;3;48;2;4;5;6my${ESC}[0m`);
    });
    it('does not record a colour for truncated extended colour sequences', () => {
        for (const seq of ['[38;5m', '[48;5m', '[38;2;1;2m', '[48;2;1;2m', '[38;9m', '[48;9m']) {
            const next = wordWrap(`${ESC}${seq}x\ny`, 10).split('\n')[1];
            expect(next).not.toMatch(/[34]8;/);
            expect(stripAnsi(next)).toBe('y');
        }
    });
    it('ignores non-SGR escape sequences and non-numeric params', () => {
        const out = wordWrap(`${ESC}[2Kx${ESC}[;1mx\ny`, 10);
        expect(out.split('\n')[1]).toBe(`${ESC}[1my${ESC}[0m`);
    });
    it('hard-breaks a styled long word, closing style at each break', () => {
        const lines = wordWrap(`${ESC}[31mabcdef${ESC}[0m`, 3).split('\n');
        expect(lines.map(stripAnsi)).toEqual(['abc', 'def']);
        expect(lines[0].endsWith(`${ESC}[0m`)).toBe(true);
        expect(lines[1].startsWith(`${ESC}[31m`)).toBe(true);
    });
    it('long word containing an SGR in the middle updates state', () => {
        const lines = wordWrap(`abc${ESC}[32mdefghi`, 3).split('\n');
        expect(lines.map(stripAnsi)).toEqual(['abc', 'def', 'ghi']);
        expect(lines[2].startsWith(`${ESC}[32m`)).toBe(true);
    });
});
