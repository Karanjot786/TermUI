import { describe, it, expect } from 'vitest';
import { Screen } from '@termuijs/core';
import { Text } from '@termuijs/widgets';
import type { VNode } from './vnode.js';
import { reconcile } from './reconciler.js';

const h = (type: any, props: Record<string, any> = {}, children: VNode[] = []): VNode =>
    ({ type, props, children }) as any;

describe('<Text> with nested elements', () => {
    it('flattens nested <Text> children into the content, never [object Object]', () => {
        const w = reconcile(h('text', { dim: true }, ['Press ', h('text', { bold: true }, ['i']), ' to open.'])) as Text;
        expect(w).toBeInstanceOf(Text);
        expect(JSON.stringify(Object.values(w as any))).not.toContain('object Object');
        expect(JSON.stringify(Object.values(w as any))).toContain('Press i to open.');
        void Screen;
    });
});
