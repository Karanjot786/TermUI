// ─────────────────────────────────────────────────────
// @termuijs/core — Layout Engine: intrinsic (content) sizing
// ─────────────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { computeLayout, createLayoutNode, type LayoutNode } from './LayoutEngine.js';
import type { Style } from '../style/Style.js';

function makeNode(id: string, style: Partial<Style> = {}, children: LayoutNode[] = []): LayoutNode {
    return createLayoutNode(id, {
        flexDirection: 'column',
        justifyContent: 'flex-start',
        alignItems: 'stretch',
        flexGrow: 0,
        flexShrink: 1,
        visible: true,
        ...style,
    }, children);
}

function leaf(id: string, w: number, h: number, style: Partial<Style> = {}): LayoutNode {
    const n = makeNode(id, style);
    n.measure = () => ({ width: w, height: h });
    return n;
}

describe('LayoutEngine — intrinsic (content) sizing', () => {
    it('gives an auto-height column child the height of its content', () => {
        // The @termuijs/jsx render() shape: root Box (100%x100%) > user Box > Text
        const user = makeNode('user', {}, [leaf('a', 5, 1), leaf('b', 5, 1)]);
        const root = makeNode('root', { width: '100%', height: '100%' }, [user]);
        computeLayout(root, 40, 8);
        expect(user.computed.height).toBe(2);
        expect(user.computed.width).toBe(40); // cross axis still stretches
        expect(user.children[0].computed).toEqual({ x: 0, y: 0, width: 40, height: 1 });
        expect(user.children[1].computed).toEqual({ x: 0, y: 1, width: 40, height: 1 });
    });

    it('adds padding, border, gap and margins to a container content size', () => {
        const user = makeNode('user', { padding: 1, border: 'single', gap: 1 }, [
            leaf('a', 3, 2),
            leaf('b', 3, 1, { margin: { top: 1 } }),
        ]);
        const root = makeNode('root', {}, [user]);
        computeLayout(root, 40, 20);
        // 2 + 1 (gap) + 1 (margin) + 1 = 5 content, + 2 padding + 2 border
        expect(user.computed.height).toBe(9);
    });

    it('sizes auto-width row children to their content width', () => {
        const row = makeNode('row', { flexDirection: 'row', height: 1 }, [leaf('a', 5, 1), leaf('b', 3, 1)]);
        computeLayout(row, 40, 1);
        expect(row.children[0].computed).toMatchObject({ x: 0, width: 5 });
        expect(row.children[1].computed).toMatchObject({ x: 5, width: 3 });
    });

    it('uses the max child height for a row container in a column', () => {
        const row = makeNode('row', { flexDirection: 'row' }, [leaf('a', 5, 1), leaf('b', 3, 4)]);
        const root = makeNode('root', {}, [row]);
        computeLayout(root, 40, 20);
        expect(row.computed.height).toBe(4);
    });

    it('passes the stretched width to measure so wrapped text gets its line count', () => {
        const text = makeNode('t');
        text.measure = (w) => ({ width: 20, height: Math.ceil(20 / Math.max(1, w)) });
        const box = makeNode('box', { padding: { left: 1, right: 1 } }, [text]);
        const root = makeNode('root', {}, [box]);
        computeLayout(root, 12, 20);
        // inner width 10 → 2 lines
        expect(box.computed.height).toBe(2);
    });

    it('keeps explicit sizes and gives flexGrow children only the free space', () => {
        const header = makeNode('header', {}, [leaf('h', 5, 1)]);
        const body = makeNode('body', { flexGrow: 1 }, [leaf('b', 5, 3)]);
        const footer = makeNode('footer', { height: 2 });
        const root = makeNode('root', {}, [header, body, footer]);
        computeLayout(root, 40, 10);
        expect(header.computed).toMatchObject({ y: 0, height: 1 });
        expect(body.computed).toMatchObject({ y: 1, height: 7 });
        expect(footer.computed).toMatchObject({ y: 8, height: 2 });
    });

    it('shrinks content-sized children when content overflows', () => {
        const a = makeNode('a', {}, [leaf('x', 1, 6)]);
        const b = makeNode('b', {}, [leaf('y', 1, 6)]);
        const root = makeNode('root', {}, [a, b]);
        computeLayout(root, 10, 8);
        expect(a.computed.height + b.computed.height).toBe(8);
    });

    it('leaves without a measure function still measure as zero', () => {
        const empty = makeNode('empty');
        const root = makeNode('root', {}, [empty]);
        computeLayout(root, 10, 8);
        expect(empty.computed.height).toBe(0);
    });

    it('re-measures an invalidated subtree and reuses the memo while clean', () => {
        let calls = 0;
        let h = 1;
        const t = makeNode('t');
        t.measure = () => { calls++; return { width: 1, height: h }; };
        const box = makeNode('box', {}, [t]);
        const root = makeNode('root', {}, [box]);
        computeLayout(root, 10, 10);
        expect(box.computed.height).toBe(1);
        const after = calls;

        // Clean tree, new container height: the memo is reused, nothing re-measured.
        computeLayout(root, 10, 9);
        expect(calls).toBe(after);

        h = 3;
        t._dirty = true; box._dirty = true; root._dirty = true;
        computeLayout(root, 10, 9);
        expect(box.computed.height).toBe(3);
    });

    it('measures each node once per pass in a deep tree (no repeated deep walks)', () => {
        let calls = 0;
        let node: LayoutNode = makeNode('leaf');
        node.measure = () => { calls++; return { width: 1, height: 1 }; };
        for (let i = 0; i < 20; i++) node = makeNode(`n${i}`, {}, [node]);
        const root = makeNode('root', {}, [node]);
        computeLayout(root, 10, 10);
        expect(calls).toBe(1);
    });
});
