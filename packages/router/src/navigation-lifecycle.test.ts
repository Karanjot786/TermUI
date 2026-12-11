import { describe, it, expect, vi } from 'vitest';
import { Router, type NavigateEvent } from './router.js';
import { matchRoute, compilePattern, parseQuery, serializeQuery } from './route.js';

const C = () => ({ type: 'box', props: {}, children: [] } as any);

function make(opts?: ConstructorParameters<typeof Router>[0]) {
    const router = new Router(opts);
    const navs: NavigateEvent[] = [];
    const backs: Array<NavigateEvent | null> = [];
    const errors: Error[] = [];
    router.events.on('navigate', e => navs.push(e));
    router.events.on('back', e => backs.push(e));
    router.events.on('error', e => errors.push(e));
    return { router, navs, backs, errors };
}

describe('beforeEnter guards', () => {
    it('false blocks navigation and leaves history untouched', () => {
        const { router, navs } = make();
        router.addRoute('/', C);
        router.addRoute('/admin', C, undefined, undefined, undefined, { beforeEnter: () => false });
        router.push('/');
        router.push('/admin');
        expect(router.currentPath).toBe('/');
        expect(router.historyLength).toBe(1);
        expect(navs).toHaveLength(1);
    });

    it('a string result redirects, keeping the guarded path out of history', () => {
        const { router } = make();
        router.addRoute('/login', C);
        router.addRoute('/secret', C, undefined, undefined, undefined, { beforeEnter: () => '/login' });
        router.push('/secret');
        expect(router.currentPath).toBe('/login');
    });

    it('guards run for every route in the chain, parent first', () => {
        const { router } = make();
        const calls: string[] = [];
        router.addRoute('/p', C, undefined, [
            { path: 'c', component: C, beforeEnter: () => { calls.push('child'); return true; } } as any,
        ], undefined, { beforeEnter: () => { calls.push('parent'); return true; } });
        router.push('/p/c');
        expect(calls).toEqual(['parent', 'child']);
        expect(router.currentPath).toBe('/p/c');
    });

    it('an async guard fails closed and reports an error', () => {
        const { router, errors } = make();
        router.addRoute('/', C);
        router.addRoute('/slow', C, undefined, undefined, undefined, { beforeEnter: (() => Promise.resolve(true)) as any });
        router.push('/slow');
        expect(router.current).toBeNull();
        expect(errors[0].message).toMatch(/returned a Promise/);
    });

    it('a rejecting async guard does not cause an unhandled rejection', async () => {
        const { router, errors } = make();
        router.addRoute('/x', C, undefined, undefined, undefined, { beforeEnter: (() => Promise.reject(new Error('no'))) as any });
        router.push('/x');
        await new Promise(r => setTimeout(r, 5));
        expect(errors).toHaveLength(1);
    });

    it('thenables are treated as async guards too', () => {
        const { router, errors } = make();
        router.addRoute('/t', C, undefined, undefined, undefined, { beforeEnter: (() => ({ then: () => {} })) as any });
        router.push('/t');
        expect(errors).toHaveLength(1);
    });

    it('a guard that navigates elsewhere makes its own navigation stale', () => {
        const { router, navs } = make();
        router.addRoute('/a', C, undefined, undefined, undefined, {
            beforeEnter: () => { router.push('/b'); return true; },
        });
        router.addRoute('/b', C);
        router.push('/a');
        expect(router.currentPath).toBe('/b');
        expect(navs.map(n => n.match.route.path)).toEqual(['/b']);
    });

    it('guards receive the resolved path and a navigation context with an abort signal', () => {
        const { router } = make();
        const seen: Array<{ to: string; aborted: boolean }> = [];
        router.addRoute('/u/[id]', C, undefined, undefined, undefined, {
            beforeEnter: ((to: string, ctx: any) => { seen.push({ to, aborted: ctx.signal.aborted }); return true; }) as any,
        });
        router.push('/u/9?x=1');
        expect(seen).toEqual([{ to: '/u/9?x=1', aborted: false }]);
    });
});

describe('afterEnter and events', () => {
    it('afterEnter runs once after the navigate event', () => {
        const { router } = make();
        const order: string[] = [];
        router.events.on('navigate', () => order.push('event'));
        router.addRoute('/a', C, undefined, undefined, undefined, { afterEnter: () => { order.push('after'); } });
        router.push('/a');
        expect(order).toEqual(['event', 'after']);
    });

    it('unknown path without notFound emits an error and keeps state', () => {
        const { router, errors } = make();
        router.addRoute('/', C);
        router.push('/');
        router.push('/nope');
        expect(errors[0].message).toBe('No route found for path: /nope');
        expect(router.currentPath).toBe('/');
    });

    it('notFound renders a synthetic route and participates in history', () => {
        const nf = vi.fn((p: string) => ({ type: 'text', props: {}, children: [p] } as any));
        const { router, navs } = make({ notFound: nf });
        router.addRoute('/', C);
        router.push('/');
        router.push('/missing');
        expect(router.currentPath).toBe('/missing');
        expect(router.historyLength).toBe(2);
        expect(navs[1].match.route.path).toBe('/missing');
        expect(navs[1].match.params).toEqual({});
        router.replace('/also-missing');
        expect(router.historyLength).toBe(2);
        expect(router.currentPath).toBe('/also-missing');
    });
});

describe('redirect safety', () => {
    it('detects redirect loops', () => {
        const { router, errors } = make();
        router.addRoute('/a', C, undefined, undefined, undefined, '/b');
        router.addRoute('/b', C, undefined, undefined, undefined, '/a');
        router.push('/a');
        expect(errors[0].message).toMatch(/Redirect loop detected: \/a -> \/b -> \/a/);
        expect(router.current).toBeNull();
    });

    it('caps redirect depth', () => {
        const { router, errors } = make();
        for (let i = 0; i < 15; i++) {
            router.addRoute(`/r${i}`, C, undefined, undefined, undefined, `/r${i + 1}`);
        }
        router.addRoute('/r15', C);
        router.push('/r0');
        expect(errors[0].message).toMatch(/Max redirect depth exceeded/);
    });
});

describe('back / forward / go', () => {
    function seeded() {
        const ctx = make();
        for (const p of ['/', '/a', '/b', '/c']) ctx.router.addRoute(p, C);
        ctx.router.push('/');
        ctx.router.push('/a');
        ctx.router.push('/b');
        ctx.router.push('/c');
        return ctx;
    }

    it('back() and forward() walk history and update flags', () => {
        const { router, backs } = seeded();
        expect(router.canGoBack).toBe(true);
        expect(router.canGoForward).toBe(false);
        router.back();
        expect(router.currentPath).toBe('/b');
        expect(router.canGoForward).toBe(true);
        expect(backs[0]!.direction).toBe('back');
        router.forward();
        expect(router.currentPath).toBe('/c');
        expect(router.canGoForward).toBe(false);
    });

    it('back() at the root and forward() with nothing ahead are no-ops', () => {
        const { router, backs } = make();
        router.addRoute('/', C);
        router.push('/');
        router.back();
        router.forward();
        expect(router.currentPath).toBe('/');
        expect(backs).toHaveLength(0);
    });

    it('push clears the forward stack', () => {
        const { router } = seeded();
        router.back();
        router.back();
        expect(router.canGoForward).toBe(true);
        router.push('/c');
        expect(router.canGoForward).toBe(false);
    });

    it('go(n) moves multiple steps and ignores out-of-range deltas', () => {
        const { router } = seeded();
        router.go(0);
        expect(router.currentPath).toBe('/c');
        router.go(-2);
        expect(router.currentPath).toBe('/a');
        router.go(-10);
        expect(router.currentPath).toBe('/a');
        router.go(2);
        expect(router.currentPath).toBe('/c');
        router.go(5);
        expect(router.currentPath).toBe('/c');
    });

    it('a blocking guard on the previous entry stops back()', () => {
        const { router } = make();
        let allow = true;
        router.addRoute('/g', C, undefined, undefined, undefined, { beforeEnter: () => allow });
        router.addRoute('/h', C);
        router.push('/g');
        router.push('/h');
        allow = false;
        router.back();
        expect(router.currentPath).toBe('/h');
    });

    it('a redirecting guard on back() navigates to the redirect target', () => {
        const { router } = make();
        let mode: boolean | string = true;
        router.addRoute('/g', C, undefined, undefined, undefined, { beforeEnter: () => mode });
        router.addRoute('/h', C);
        router.addRoute('/login', C);
        router.push('/g');
        router.push('/h');
        mode = '/login';
        router.back();
        expect(router.currentPath).toBe('/login');
        expect(router.canGoForward).toBe(true);
    });

    it('a blocking guard on forward() keeps the entry on the forward stack', () => {
        const { router } = make();
        let allow = true;
        router.addRoute('/a', C);
        router.addRoute('/b', C, undefined, undefined, undefined, { beforeEnter: () => allow });
        router.push('/a');
        router.push('/b');
        router.back();
        allow = false;
        router.forward();
        expect(router.currentPath).toBe('/a');
        expect(router.canGoForward).toBe(true);
    });

    it('a redirecting guard on forward() navigates to the target', () => {
        const { router } = make();
        let mode: boolean | string = true;
        router.addRoute('/a', C);
        router.addRoute('/b', C, undefined, undefined, undefined, { beforeEnter: () => mode });
        router.addRoute('/c', C);
        router.push('/a');
        router.push('/b');
        router.back();
        mode = '/c';
        router.forward();
        expect(router.currentPath).toBe('/c');
        expect(router.canGoForward).toBe(false);
    });

    it('back() into an unmatched entry without notFound emits back(null)', () => {
        const { router, backs } = make();
        router.addRoute('/a', C);
        router.addRoute('/b', C);
        router.push('/a');
        // simulate a route that disappeared by pushing to a path then removing coverage
        router.push('/b');
        (router as any)._history[0] = '/ghost';
        router.back();
        expect(backs).toEqual([null]);
    });

    it('back() into an unmatched entry with notFound renders the notFound screen', () => {
        const { router, backs } = make({ notFound: p => ({ type: 'text', props: {}, children: [p] } as any) });
        router.addRoute('/a', C);
        router.addRoute('/b', C);
        router.push('/a');
        router.push('/b');
        (router as any)._history[0] = '/ghost';
        router.back();
        expect(router.currentPath).toBe('/ghost');
        expect(backs.at(-1)!.direction).toBe('back');
        expect(router.canGoForward).toBe(true);
    });

    it('forward() to an unmatched entry errors without notFound', () => {
        const { router, errors } = make();
        router.addRoute('/a', C);
        router.push('/a');
        (router as any)._forwardStack.push('/ghost');
        router.forward();
        expect(errors[0].message).toMatch(/No route found for forward path: \/ghost/);
    });

    it('forward() to an unmatched entry with notFound renders it', () => {
        const { router } = make({ notFound: p => ({ type: 'text', props: {}, children: [p] } as any) });
        router.addRoute('/a', C);
        router.push('/a');
        (router as any)._forwardStack.push('/ghost');
        router.forward();
        expect(router.currentPath).toBe('/ghost');
    });

    it('bounds history to maxHistory, dropping the oldest entries', () => {
        const { router } = make({ maxHistory: 3 });
        router.addRoute('/[n]', C);
        for (let i = 0; i < 6; i++) router.push(`/${i}`);
        expect(router.historyLength).toBe(3);
        expect(router.currentPath).toBe('/5');
        router.back();
        router.back();
        expect(router.currentPath).toBe('/3');
        expect(router.canGoBack).toBe(false);
    });
});

describe('cancelPendingNavigation and initialPath', () => {
    it('aborts the active navigation signal and marks it stale', () => {
        const { router } = make();
        let ctx: any;
        router.addRoute('/a', C, undefined, undefined, undefined, {
            beforeEnter: ((_t: string, c: any) => { ctx = c; router.cancelPendingNavigation(); return true; }) as any,
        });
        router.push('/a');
        expect(ctx.signal.aborted).toBe(true);
        expect(ctx.isStale()).toBe(true);
        expect(router.current).toBeNull();
    });

    it('cancelPendingNavigation with nothing pending is harmless', () => {
        const { router } = make();
        expect(() => router.cancelPendingNavigation()).not.toThrow();
    });

    it('applies initialPath when the first route is registered', () => {
        const { router, navs } = make({ initialPath: '/home' });
        expect(router.currentPath).toBe('/');
        router.addRoute('/home', C);
        expect(router.currentPath).toBe('/home');
        expect(navs).toHaveLength(1);
        router.addRoute('/other', C); // initial path is applied once
        expect(navs).toHaveLength(1);
    });
});

describe('addRoute overloads and helpers', () => {
    it('accepts options as the 4th argument and options-in-meta position', () => {
        const { router } = make();
        const after = vi.fn();
        router.addRoute('/a', C, undefined, { afterEnter: after } as any);
        router.addRoute('/b', C, undefined, undefined, { title: 'B', afterEnter: after } as any);
        router.push('/a');
        router.push('/b');
        expect(after).toHaveBeenCalledTimes(2);
        const b = router.routes.find(r => r.path === '/b')!;
        expect(b.meta).toEqual({ title: 'B' });
    });

    it('addRoutes registers all entries including redirects', () => {
        const { router } = make();
        router.addRoutes([
            { path: '/old', component: C, redirect: '/new' },
            { path: '/new', component: C, meta: { t: 1 } },
        ]);
        router.push('/old');
        expect(router.currentPath).toBe('/new');
        expect(router.current!.meta).toEqual({ t: 1 });
    });

    it('routes getter returns a copy', () => {
        const { router } = make();
        router.addRoute('/a', C);
        router.routes.pop();
        expect(router.routes).toHaveLength(1);
    });

    it('push/replace serialize an options.query, appending with & when a query exists', () => {
        const { router } = make();
        router.addRoute('/s', C);
        router.push('/s', { query: { a: ['1', '2'], b: 'x y' } });
        expect(router.currentPath).toBe('/s?a=1&a=2&b=x+y');
        expect(router.query).toEqual({ a: ['1', '2'], b: 'x y' });
        router.replace('/s?z=1', { query: { q: '2' } });
        expect(router.currentPath).toBe('/s?z=1&q=2');
        router.push('/s', { query: {} });
        expect(router.currentPath).toBe('/s');
    });

    it('isActive matches exact paths and dynamic patterns', () => {
        const { router } = make();
        router.addRoute('/u/[id]', C);
        expect(router.isActive('/u/1')).toBe(false);
        router.push('/u/1');
        expect(router.isActive('/u/1')).toBe(true);
        expect(router.isActive('/u/2')).toBe(true);
        expect(router.isActive('/nope')).toBe(false);
    });

    it('wrapScreen nests layouts around the screen and wraps in an error boundary', () => {
        const { router } = make();
        const Layout = () => C();
        router.addRoute('/p', C, Layout, [{ path: 'c', component: C } as any]);
        router.push('/p/c');
        const screen = router.wrapScreen(router.current!);
        expect(screen).toBeTruthy();
        expect(router.current!.chain).toHaveLength(2);
    });
});

describe('route matching helpers', () => {
    it('catch-all captures the rest of the path, including slashes', () => {
        const routes = [{ path: '/docs/[...slug]', ...compilePattern('/docs/[...slug]'), component: C }];
        const m = matchRoute('/docs/a/b/c?x=1', routes as any)!;
        expect(m.params).toEqual({ slug: 'a/b/c' });
        expect(m.query).toEqual({ x: '1' });
        expect(matchRoute('/docs', routes as any)).toBeNull();
    });

    it('trailing slash is tolerated and static segments are regex-escaped', () => {
        const { pattern } = compilePattern('/a.b/c+d');
        expect(pattern.test('/a.b/c+d/')).toBe(true);
        expect(pattern.test('/aXb/c+d')).toBe(false);
    });

    it('the root pattern matches empty and slash', () => {
        const { pattern, paramNames } = compilePattern('/');
        expect(paramNames).toEqual([]);
        expect(pattern.test('')).toBe(true);
        expect(pattern.test('/')).toBe(true);
    });

    it('relative child paths resolve against the parent, absolute child paths do not', () => {
        const routes: any[] = [{
            path: '/app', component: C,
            children: [
                { path: 'rel', component: C },
                { path: '/abs', component: C },
                { path: '', component: C },
            ],
        }];
        expect(matchRoute('/app/rel', routes)!.chain).toHaveLength(2);
        expect(matchRoute('/abs', routes)!.chain).toHaveLength(2);
    });

    it('merges meta down the chain, child overriding parent', () => {
        const routes: any[] = [{
            path: '/p', component: C, meta: { a: 1, b: 1 },
            children: [{ path: 'c', component: C, meta: { b: 2 } }],
        }];
        expect(matchRoute('/p/c', routes)!.meta).toEqual({ a: 1, b: 2 });
    });

    it('query parse/serialize round-trips repeated keys', () => {
        const q = parseQuery('a=1&a=2&a=3&b=x');
        expect(q).toEqual({ a: ['1', '2', '3'], b: 'x' });
        expect(serializeQuery(q)).toBe('a=1&a=2&a=3&b=x');
        expect(parseQuery('')).toEqual({});
    });
});
