import { describe, it, expect, vi, afterEach } from 'vitest';
import { FocusManager } from './FocusManager.js';

const f = (id: string, tabIndex = 0, focusable = true) => ({ id, tabIndex, focusable });

function setup(items: Array<ReturnType<typeof f>>, start = true) {
    const fm = new FocusManager();
    const log: string[] = [];
    fm.on('focus', e => log.push(`+${e.targetId}`));
    fm.on('blur', e => log.push(`-${e.targetId}`));
    for (const i of items) fm.register(i);
    if (start) fm.start();
    return { fm, log };
}

describe('FocusManager registration and ordering', () => {
    it('queues focus events until start() and replays them once', () => {
        const { fm, log } = setup([f('a'), f('b')], false);
        expect(log).toEqual([]);
        fm.start();
        expect(log).toEqual(['+a']);
        fm.start(); // idempotent
        expect(log).toEqual(['+a']);
    });

    it('orders by tabIndex, then insertion order, without changing the focused widget', () => {
        const { fm } = setup([f('a', 5), f('b', 5)]);
        expect(fm.currentId).toBe('a');
        fm.register(f('z', 1));
        expect(fm.currentId).toBe('a'); // the focused widget does not change when sorting
        fm.focusWidget('z');
        fm.focusNext();
        expect(fm.currentId).toBe('a');
        fm.focusNext();
        expect(fm.currentId).toBe('b');
        fm.focusNext();
        expect(fm.currentId).toBe('z'); // wraps
    });

    it('does not auto-focus a non-focusable first registrant', () => {
        const { fm } = setup([f('x', 0, false)]);
        expect(fm.currentId).toBeNull();
        fm.register(f('y'));
        expect(fm.currentId).toBe('y');
    });

    it('unregistering an unknown id is a no-op', () => {
        const { fm, log } = setup([f('a')]);
        fm.unregister('nope');
        expect(fm.currentId).toBe('a');
        expect(log).toEqual(['+a']);
    });

    it('removing the focused widget blurs it and focuses its successor', () => {
        const { fm, log } = setup([f('a'), f('b'), f('c')]);
        fm.focusWidget('b');
        log.length = 0;
        fm.unregister('b');
        expect(log).toEqual(['-b', '+c']);
        expect(fm.currentId).toBe('c');
    });

    it('removing the focused last widget falls back to the previous one', () => {
        const { fm } = setup([f('a'), f('b')]);
        fm.focusWidget('b');
        fm.unregister('b');
        expect(fm.currentId).toBe('a');
    });

    it('removing the only widget leaves nothing focused', () => {
        const { fm, log } = setup([f('a')]);
        fm.unregister('a');
        expect(fm.currentId).toBeNull();
        expect(log).toEqual(['+a', '-a']);
    });

    it('skips non-focusable successors when choosing the next focus', () => {
        const { fm } = setup([f('a'), f('b', 0, false), f('c')]);
        fm.unregister('a');
        expect(fm.currentId).toBe('c');
    });

    it('removing an earlier widget keeps the same widget focused and silent', () => {
        const { fm, log } = setup([f('a'), f('b'), f('c')]);
        fm.focusWidget('c');
        log.length = 0;
        fm.unregister('a');
        expect(fm.currentId).toBe('c');
        expect(log).toEqual([]);
    });

    it('removal before start() is queued in order with the original focus', () => {
        const { fm, log } = setup([f('a'), f('b')], false);
        fm.unregister('a');
        fm.start();
        expect(log).toEqual(['+a', '-a', '+b']);
    });
});

describe('Tab cycling', () => {
    it('focusNext/focusPrev wrap and skip non-focusable widgets', () => {
        const { fm } = setup([f('a'), f('b', 0, false), f('c')]);
        fm.focusNext();
        expect(fm.currentId).toBe('c');
        fm.focusNext();
        expect(fm.currentId).toBe('a');
        fm.focusPrev();
        expect(fm.currentId).toBe('c');
    });

    it('does nothing when no widgets or only non-focusable widgets exist', () => {
        const empty = new FocusManager();
        empty.focusNext();
        empty.focusPrev();
        expect(empty.currentId).toBeNull();
        const { fm } = setup([f('x', 0, false), f('y', 0, false)]);
        fm.focusNext();
        fm.focusPrev();
        expect(fm.currentId).toBeNull();
    });

    it('focusPrev with nothing focused starts from the end', () => {
        const { fm } = setup([f('a', 0, false), f('b'), f('c')]);
        fm.clearFocus();
        fm.focusPrev();
        expect(fm.currentId).toBe('c');
    });

    it('focusWidget ignores unknown and non-focusable ids', () => {
        const { fm } = setup([f('a'), f('b', 0, false)]);
        fm.focusWidget('b');
        fm.focusWidget('missing');
        expect(fm.currentId).toBe('a');
        expect(fm.isFocused('a')).toBe(true);
        expect(fm.isFocused('b')).toBe(false);
    });

    it('clearFocus emits a blur once and is silent when nothing is focused', () => {
        const { fm, log } = setup([f('a')]);
        fm.clearFocus();
        fm.clearFocus();
        expect(log).toEqual(['+a', '-a']);
        expect(fm.currentId).toBeNull();
    });

    it('assigns strictly increasing epochs to events', () => {
        const fm = new FocusManager();
        const epochs: number[] = [];
        fm.on('focus', e => epochs.push(e.epoch!));
        fm.on('blur', e => epochs.push(e.epoch!));
        fm.register(f('a'));
        fm.register(f('b'));
        fm.start();
        fm.focusNext();
        fm.focusNext();
        expect(epochs).toEqual([...epochs].sort((x, y) => x - y));
        expect(new Set(epochs).size).toBe(epochs.length);
    });
});

describe('focus traps', () => {
    afterEach(() => vi.restoreAllMocks());

    it('limits Tab to trap members and restores previous focus on release', () => {
        const { fm } = setup([f('a'), f('b'), f('m1'), f('m2')]);
        fm.registerContainerMembers('modal', ['m1']);
        fm.registerContainerMembers('modal', ['m2']);
        fm.focusWidget('b');
        fm.trap('modal');
        expect(fm.isTrapped).toBe(true);
        expect(fm.currentTrapId).toBe('modal');
        expect(fm.currentId).toBe('m1');
        fm.focusNext();
        expect(fm.currentId).toBe('m2');
        fm.focusNext();
        expect(fm.currentId).toBe('m1');
        fm.release('modal');
        expect(fm.isTrapped).toBe(false);
        expect(fm.currentTrapId).toBeNull();
        expect(fm.currentId).toBe('b');
    });

    it('a trap without registered members does not restrict focus', () => {
        const { fm } = setup([f('a'), f('b')]);
        fm.trap('ghost');
        fm.focusNext();
        expect(fm.currentId).toBe('b');
    });

    it('nested traps release in LIFO order, warning on misuse', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { fm } = setup([f('a'), f('m'), f('n')]);
        fm.release('nothing');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('empty trap stack'));
        fm.registerContainerMembers('outer', ['m']);
        fm.registerContainerMembers('inner', ['n']);
        fm.trap('outer');
        fm.trap('inner');
        expect(fm.currentId).toBe('n');
        fm.release('outer');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('LIFO'));
        expect(fm.currentTrapId).toBe('inner');
        fm.release('inner');
        expect(fm.currentId).toBe('m');
        fm.release('outer');
        expect(fm.currentId).toBe('a');
    });

    it('unregisterContainerMembers drops the restriction', () => {
        const { fm } = setup([f('a'), f('m')]);
        fm.registerContainerMembers('c', ['m']);
        fm.unregisterContainerMembers('c');
        fm.trap('c');
        fm.focusNext();
        expect(fm.currentId).toBe('m'); // not confined to the (forgotten) container
    });

    it('trap() on a container with no focusable members keeps current focus', () => {
        const { fm } = setup([f('a'), f('m', 0, false)]);
        fm.registerContainerMembers('c', ['m']);
        fm.trap('c');
        expect(fm.currentId).toBe('a');
    });
});

describe('focus groups', () => {
    it('moves within a group with wraparound in both directions', () => {
        const { fm } = setup([f('a'), f('b'), f('c'), f('outside')]);
        fm.registerGroup('g', ['a', 'b', 'c']);
        expect(fm.focusNextInGroup()).toBe(true);
        expect(fm.currentId).toBe('b');
        fm.focusNextInGroup();
        fm.focusNextInGroup();
        expect(fm.currentId).toBe('a');
        expect(fm.focusPrevInGroup()).toBe(true);
        expect(fm.currentId).toBe('c');
    });

    it('returns false when nothing is focused or the widget is in no group', () => {
        const { fm } = setup([f('a'), f('b')]);
        expect(fm.focusNextInGroup()).toBe(false);
        expect(fm.focusPrevInGroup()).toBe(false);
        fm.registerGroup('g', ['b']);
        expect(fm.focusNextInGroup()).toBe(false); // 'a' is focused, not in a group
        fm.clearFocus();
        expect(fm.focusNextInGroup()).toBe(false);
        expect(fm.focusPrevInGroup()).toBe(false);
    });

    it('unregisterGroup removes arrow navigation', () => {
        const { fm } = setup([f('a'), f('b')]);
        fm.registerGroup('g', ['a', 'b']);
        fm.unregisterGroup('g');
        expect(fm.focusNextInGroup()).toBe(false);
    });
});

describe('spatial navigation', () => {
    function grid() {
        const ctx = setup([f('tl'), f('tr'), f('bl'), f('br'), f('far')]);
        const r = (x: number, y: number) => ({ x, y, width: 10, height: 2 });
        ctx.fm.setRect('tl', r(0, 0));
        ctx.fm.setRect('tr', r(20, 0));
        ctx.fm.setRect('bl', r(0, 5));
        ctx.fm.setRect('br', r(20, 5));
        ctx.fm.setRect('far', r(0, 40));
        return ctx;
    }

    it('moves in each direction to the nearest widget', () => {
        const { fm } = grid();
        expect(fm.focusRight()).toBe(true);
        expect(fm.currentId).toBe('tr');
        expect(fm.focusDown()).toBe(true);
        expect(fm.currentId).toBe('br');
        expect(fm.focusLeft()).toBe(true);
        expect(fm.currentId).toBe('bl');
        expect(fm.focusUp()).toBe(true);
        expect(fm.currentId).toBe('tl');
    });

    it('prefers the aligned neighbour over a farther one', () => {
        const { fm } = grid();
        fm.focusDown();
        expect(fm.currentId).toBe('bl');
        fm.focusDown();
        expect(fm.currentId).toBe('far');
    });

    it('returns false at the edge, without focus, or without a rect', () => {
        const { fm } = grid();
        expect(fm.focusLeft()).toBe(false);
        expect(fm.focusUp()).toBe(false);
        fm.clearFocus();
        expect(fm.focusRight()).toBe(false);
        const { fm: fm2 } = setup([f('a'), f('b')]);
        expect(fm2.focusDown()).toBe(false); // current has no rect
        fm2.setRect('a', { x: 0, y: 0, width: 1, height: 1 });
        expect(fm2.focusDown()).toBe(false); // other has no rect
    });

    it('ignores non-focusable targets and cleans up rects on unregister', () => {
        const { fm } = setup([f('a'), f('b', 0, false), f('c')]);
        fm.setRect('a', { x: 0, y: 0, width: 2, height: 1 });
        fm.setRect('b', { x: 0, y: 3, width: 2, height: 1 });
        fm.setRect('c', { x: 0, y: 6, width: 2, height: 1 });
        fm.focusDown();
        expect(fm.currentId).toBe('c');
        fm.unregister('c');
        fm.focusWidget('a');
        expect(fm.focusDown()).toBe(false);
    });

    it('respects an active trap', () => {
        const { fm } = setup([f('a'), f('b'), f('c')]);
        const r = (y: number) => ({ x: 0, y, width: 2, height: 1 });
        fm.setRect('a', r(0));
        fm.setRect('b', r(3));
        fm.setRect('c', r(6));
        fm.registerContainerMembers('t', ['a', 'c']);
        fm.trap('t');
        fm.focusDown();
        expect(fm.currentId).toBe('c'); // b is outside the trap
    });
});
