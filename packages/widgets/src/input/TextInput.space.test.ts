// Regression: a real terminal reports 0x20 as key 'space'. Text inputs must insert ' '.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { InputParser, type KeyEvent } from '@termuijs/core';
import { TextInput } from './TextInput.js';
import { createMockStdin } from '../../../../tests/helpers/mock-stdin.js';

describe('TextInput fed by real InputParser bytes', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('inserts a typed space: "a b" -> value "a b"', () => {
        const stdin = createMockStdin();
        const parser = new InputParser(stdin);
        const input = new TextInput();
        const keys: KeyEvent[] = [];
        parser.onKey(k => { keys.push(k); input.handleKey(k); });
        parser.start();
        stdin.emit('data', Buffer.from('a b', 'utf8'));
        vi.advanceTimersByTime(20);
        expect(keys.map(k => k.key)).toEqual(['a', 'space', 'b']);
        expect(input.value).toBe('a b');
    });
});
