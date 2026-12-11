import { describe, it, expect } from 'vitest';
import { TerminalTestDriver } from './terminal-driver.js';

const ESC = '\x1b';

describe('TerminalTestDriver cursor and wrapping', () => {
    it('defaults to 80x24 and honours custom size', () => {
        const d = new TerminalTestDriver();
        expect([d.width, d.height]).toEqual([80, 24]);
        const s = new TerminalTestDriver({ width: 5, height: 2 });
        expect([s.width, s.height]).toEqual([5, 2]);
    });

    it('wraps text at the right edge onto the next row', () => {
        const d = new TerminalTestDriver({ width: 3, height: 3 });
        d.write('abcde');
        expect(d.getLine(0)).toBe('abc');
        expect(d.getLine(1)).toBe('de');
        expect([d.cursorX, d.cursorY]).toEqual([2, 1]);
    });

    it('overwrites the last cell repeatedly once the bottom-right is reached', () => {
        const d = new TerminalTestDriver({ width: 2, height: 1 });
        d.write('abcd');
        expect(d.getLine(0)).toBe('cd');
    });

    it('newline moves down and resets x, clamping the cursor at the last row', () => {
        const d = new TerminalTestDriver({ width: 4, height: 2 });
        d.write('ab\ncd');
        expect(d.getLine(0)).toBe('ab');
        expect(d.getLine(1)).toBe('cd');
        d.write('\n\n\nx');
        expect(d.cursorY).toBe(1);
        expect(d.cursorX).toBe(1);
    });

    it('carriage return and tab', () => {
        const d = new TerminalTestDriver({ width: 10, height: 1 });
        d.write('abc\rX');
        expect(d.getLine(0)).toBe('Xbc');
        d.write('\t\t\t');
        expect(d.cursorX).toBe(9); // clamped to the last column
    });

    it('getCell/getLine out of range return blanks', () => {
        const d = new TerminalTestDriver({ width: 2, height: 2 });
        expect(d.getCell(-1, 0)).toEqual({ char: ' ' });
        expect(d.getCell(0, 5)).toEqual({ char: ' ' });
        expect(d.getCell(9, 0)).toEqual({ char: ' ' });
        expect(d.getLine(-1)).toBe('');
        expect(d.getLine(2)).toBe('');
    });

    it('getText trims trailing blanks per line and overall', () => {
        const d = new TerminalTestDriver({ width: 6, height: 4 });
        d.write('hi\nthere');
        expect(d.getText()).toBe('hi\nthere');
    });
});

describe('TerminalTestDriver cursor addressing', () => {
    it('CUP / HVP position 1-based and clamp to the grid', () => {
        const d = new TerminalTestDriver({ width: 5, height: 3 });
        d.write(`${ESC}[2;3HX`);
        expect(d.getCell(2, 1).char).toBe('X');
        d.write(`${ESC}[99;99fY`);
        expect(d.getCell(4, 2).char).toBe('Y');
        d.write(`${ESC}[HZ`);
        expect(d.getCell(0, 0).char).toBe('Z');
        d.write(`${ESC}[;4HW`);
        expect(d.getCell(3, 0).char).toBe('W');
    });

    it('ESC H homes the cursor', () => {
        const d = new TerminalTestDriver({ width: 4, height: 2 });
        d.write('abc\nd');
        d.write(`${ESC}HZ`);
        expect(d.getCell(0, 0).char).toBe('Z');
    });

    it('a lone ESC with no recognised sequence is dropped', () => {
        const d = new TerminalTestDriver({ width: 10, height: 1 });
        d.write(`a${ESC}b`);
        expect(d.getLine(0)).toBe('ab');
    });
});

describe('TerminalTestDriver erase', () => {
    it('ESC[K erases from the cursor to end of line', () => {
        const d = new TerminalTestDriver({ width: 6, height: 2 });
        d.write('abcdef');
        d.write(`${ESC}[1;3H${ESC}[K`);
        expect(d.getLine(0)).toBe('ab');
    });

    it('ESC[2J clears the screen and homes the cursor and style', () => {
        const d = new TerminalTestDriver({ width: 4, height: 2 });
        d.write(`${ESC}[1;31mab`);
        d.write(`${ESC}[2J`);
        expect(d.getText()).toBe('');
        expect([d.cursorX, d.cursorY]).toEqual([0, 0]);
        d.write('c');
        expect(d.getCell(0, 0)).toMatchObject({ char: 'c', fg: undefined, bold: undefined });
    });

    it('clear() resets the grid', () => {
        const d = new TerminalTestDriver({ width: 3, height: 1 });
        d.write('abc');
        d.clear();
        expect(d.getText()).toBe('');
    });
});

describe('TerminalTestDriver SGR', () => {
    it('records named fg/bg colours including bright variants', () => {
        const d = new TerminalTestDriver({ width: 10, height: 1 });
        d.write(`${ESC}[31;44ma${ESC}[91;104mb`);
        expect(d.getCell(0, 0)).toMatchObject({ fg: 'red', bg: 'blue' });
        expect(d.getCell(1, 0)).toMatchObject({ fg: 'brightRed', bg: 'brightBlue' });
    });

    it('tracks bold/dim/italic/underline and their off codes', () => {
        const d = new TerminalTestDriver({ width: 10, height: 1 });
        d.write(`${ESC}[1;2;3;4ma${ESC}[22mb${ESC}[23mc${ESC}[24md`);
        expect(d.getCell(0, 0)).toMatchObject({ bold: true, dim: true, italic: true, underline: true });
        expect(d.getCell(1, 0)).toMatchObject({ bold: undefined, dim: undefined, italic: true, underline: true });
        expect(d.getCell(2, 0)).toMatchObject({ italic: undefined, underline: true });
        expect(d.getCell(3, 0)).toMatchObject({ underline: undefined });
    });

    it('39 and 49 reset only the colours', () => {
        const d = new TerminalTestDriver({ width: 5, height: 1 });
        d.write(`${ESC}[1;31;42m${ESC}[39;49mx`);
        expect(d.getCell(0, 0)).toMatchObject({ fg: undefined, bg: undefined, bold: true });
    });

    it('ESC[m, ESC[0m and a 0 inside a list reset everything', () => {
        const d = new TerminalTestDriver({ width: 5, height: 1 });
        d.write(`${ESC}[1;31ma${ESC}[mb${ESC}[1mc${ESC}[0md${ESC}[1m${ESC}[0;32me`);
        expect(d.getCell(1, 0)).toMatchObject({ fg: undefined, bold: undefined });
        expect(d.getCell(3, 0)).toMatchObject({ bold: undefined });
        expect(d.getCell(4, 0)).toMatchObject({ fg: 'green', bold: undefined });
    });

    it('ignores SGR codes it does not model without throwing', () => {
        const d = new TerminalTestDriver({ width: 3, height: 1 });
        expect(() => d.write(`${ESC}[7;9;53mx`)).not.toThrow();
        expect(d.getCell(0, 0).char).toBe('x');
    });
});

describe('TerminalTestDriver.assertRegion', () => {
    it('passes for a matching region and ignores trailing blanks', () => {
        const d = new TerminalTestDriver({ width: 10, height: 3 });
        d.write('  ab  \n  cd  ');
        expect(() => d.assertRegion(2, 0, 2, 2, 'ab\ncd')).not.toThrow();
        expect(() => d.assertRegion(2, 0, 6, 1, 'ab')).not.toThrow();
    });

    it('fails with a descriptive error naming the row and both texts', () => {
        const d = new TerminalTestDriver({ width: 10, height: 3 });
        d.write('hello\nworld');
        expect(() => d.assertRegion(0, 0, 5, 2, 'hello\nwurld')).toThrow(/row 1[\s\S]*Expected: "wurld"[\s\S]*Received: "world"/);
    });

    it('treats missing expected lines as blank', () => {
        const d = new TerminalTestDriver({ width: 10, height: 2 });
        d.write('a\nb');
        expect(() => d.assertRegion(0, 0, 5, 2, 'a')).toThrow(/row 1/);
    });
});
