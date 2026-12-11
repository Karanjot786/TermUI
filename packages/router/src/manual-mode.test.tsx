/**
 * Using the router without RouterView: the app listens for 'navigate' and swaps
 * the screen itself. Navigation must replace the old screen's components only,
 * not destroy the app's own state.
 */
import { describe, it, expect } from 'vitest';
import { useEffect, useInput, useState, type VNode } from '@termuijs/jsx';
import { render } from '@termuijs/testing';
import { Router } from './router.js';

const ScreenA = () => <text>screen A</text>;
const ScreenB = () => <text>screen B</text>;

describe('router without RouterView', () => {
    it('keeps the app state when navigating', async () => {
        const router = new Router();
        router.addRoute('/a', ScreenA);
        router.addRoute('/b', ScreenB);

        function Shell() {
            const [count, setCount] = useState(0);
            const [screen, setScreen] = useState<VNode | null>(null);
            useEffect(() => router.events.on('navigate', (ev) => setScreen(ev.screen)), []);
            useInput((key: string) => {
                if (key === '+') setCount((c: number) => c + 1);
            });
            return (
                <box flexDirection="column">
                    <text>count {count}</text>
                    {screen}
                </box>
            );
        }

        const t = render(<Shell />);
        router.push('/a');
        await Promise.resolve();
        t.pressKey('+');
        expect(t.renderToString()).toContain('count 1');
        expect(t.renderToString()).toContain('screen A');

        router.push('/b');
        await Promise.resolve();
        expect(t.renderToString()).toContain('screen B');
        expect(t.renderToString()).not.toContain('screen A');
        // The app's own state survived navigation.
        expect(t.renderToString()).toContain('count 1');
        t.pressKey('+');
        expect(t.renderToString()).toContain('count 2');
        t.unmount();
    });
});
