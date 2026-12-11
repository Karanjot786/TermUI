import { describe, it, expect, vi } from 'vitest';
import { evalCalc } from './calc.js';
import { tokenize, TokenType } from './tokenizer.js';
import { parse } from './parser.js';
import { ThemeEngine, compileRules, createStyleSheet } from './engine.js';

describe('evalCalc', () => {
    it('honours operator precedence, parentheses and unary signs', () => {
        expect(evalCalc('calc(2 + 3 * 4)', {})).toBe(14);
        expect(evalCalc('calc((2 + 3) * 4)', {})).toBe(20);
        expect(evalCalc('calc(-3 + +5)', {})).toBe(2);
        expect(evalCalc('calc(10 / 4 - 0.5)', {})).toBe(2);
        expect(evalCalc('calc(--2)', {})).toBe(2);
    });
    it('substitutes variables, trimming whitespace in var()', () => {
        expect(evalCalc('calc(var( gap ) * 2 + 1)', { gap: '3' })).toBe(7);
        expect(evalCalc('calc(var(w) / 2)', { w: '10px' })).toBe(5);
    });
    it('rejects missing wrapper and empty expression', () => {
        expect(() => evalCalc('1 + 2', {})).toThrow('missing calc() wrapper');
        expect(() => evalCalc('calc(   )', {})).toThrow('empty expression');
    });
    it('rejects division by zero', () => {
        expect(() => evalCalc('calc(1 / 0)', {})).toThrow('Division by zero');
        expect(() => evalCalc('calc(1 / (2 - 2))', {})).toThrow('Division by zero');
    });
    it('rejects missing and non-numeric variables', () => {
        expect(() => evalCalc('calc(var(nope) + 1)', {})).toThrow("Missing variable 'nope'");
        expect(() => evalCalc('calc(var(x) + 1)', { x: 'red' })).toThrow('not a valid number');
    });
    it('rejects malformed tokens and structure', () => {
        expect(() => evalCalc('calc(1.2.3)', {})).toThrow('multiple decimal points');
        expect(() => evalCalc('calc(.)', {})).toThrow("Unexpected token '.'");
        expect(() => evalCalc('calc(var(x + 1)', { x: '1' })).toThrow();
        expect(() => evalCalc('calc(var(x)', { x: '1' })).toThrow();
        expect(() => evalCalc('calc(2 $ 3)', {})).toThrow("Unexpected token '$'");
        expect(() => evalCalc('calc((1 + 2)', {})).toThrow("Expected ')'");
        expect(() => evalCalc('calc(1 +)', {})).toThrow('Unexpected end of expression');
        expect(() => evalCalc('calc(1 + )', {})).toThrow('Unexpected end of expression');
        expect(() => evalCalc('calc(1 2)', {})).toThrow("Unexpected token '2'");
        expect(() => evalCalc('calc(* 2)', {})).toThrow("Unexpected token '*'");
        expect(() => evalCalc('calc(2 *', {})).toThrow();
    });
});

describe('tokenize', () => {
    const types = (src: string) => tokenize(src).map(t => t.type).filter(t => t !== TokenType.EOF);
    it('drops comments from the output and survives an unterminated block comment', () => {
        const toks = tokenize('/* hi */ // there\nBox {}');
        expect(toks.map(t => t.type)).toEqual([TokenType.Ident, TokenType.LBrace, TokenType.RBrace, TokenType.EOF]);
        expect(tokenize('/* never closed').map(t => t.type)).toEqual([TokenType.EOF]);
    });
    it('tracks line and column numbers across newlines', () => {
        const toks = tokenize('a\n  b');
        expect(toks[0]).toMatchObject({ line: 1, col: 1 });
        expect(toks[1]).toMatchObject({ line: 2, col: 3 });
    });
    it('reads pseudo-classes including functional ones with nested parens', () => {
        const toks = tokenize('Box:nth-child(2n+1) {}');
        expect(toks[1]).toMatchObject({ type: TokenType.PseudoClass, value: 'nth-child(2n+1)' });
        expect(tokenize(':is(:hover, :focus(x))')[0].value).toBe('is(:hover, :focus(x))');
    });
    it('treats a colon before a non-letter as a plain Colon', () => {
        expect(types('a: 1')).toEqual([TokenType.Ident, TokenType.Colon, TokenType.Number]);
    });
    it('maps @directives and keeps unknown ones as identifiers', () => {
        expect(types('@theme @mixin @include @keyframes')).toEqual([TokenType.AtTheme, TokenType.AtMixin, TokenType.AtInclude, TokenType.AtKeyframes]);
        expect(tokenize('@media')[0]).toMatchObject({ type: TokenType.Ident, value: '@media' });
    });
    it('reads strings with either quote, escapes and a missing terminator', () => {
        expect(tokenize(`"a\\"b"`)[0]).toMatchObject({ type: TokenType.String, value: 'a"b' });
        expect(tokenize(`'x y'`)[0].value).toBe('x y');
        expect(tokenize(`"open`)[0]).toMatchObject({ type: TokenType.String, value: 'open' });
    });
    it('reads negative numbers, decimals, variables, var() and calc()', () => {
        expect(tokenize('-2.5')[0]).toMatchObject({ type: TokenType.Number, value: '-2.5' });
        expect(tokenize('--primary-bg')[0]).toMatchObject({ type: TokenType.Variable, value: '--primary-bg' });
        expect(tokenize('var( --x )')[0]).toMatchObject({ type: TokenType.Var, value: '--x' });
        expect(tokenize('calc(1 + (2 * 3))')[0]).toMatchObject({ type: TokenType.Calc, value: 'calc(1 + (2 * 3))' });
    });
    it('reads colours, percent, comma and dot', () => {
        expect(types('#fff 50% , .')).toEqual([TokenType.Color, TokenType.Number, TokenType.Percent, TokenType.Comma, TokenType.Dot]);
    });
});

describe('parse', () => {
    const p = (s: string) => parse(tokenize(s));
    it('parses mixins, includes and nested rules', () => {
        const ast = p(`
            @mixin card { border: round; padding: 1 2; }
            Box.panel:focused {
                @include card;
                color: red;
                Text { bold: true; }
                .inner { dim: true }
                :hover { italic: true; }
            }
        `);
        expect(ast.mixins.get('card')!.map(m => m.name)).toEqual(['border', 'padding']);
        const r = ast.rules[0];
        expect(r.selector).toEqual({ widget: 'Box', className: 'panel', pseudo: 'focused' });
        expect(r.includes).toEqual(['card']);
        expect(r.nested).toHaveLength(3);
        expect(r.nested![1].selector).toEqual({ widget: '*', className: 'inner', pseudo: undefined });
        expect(r.nested![2].selector).toEqual({ widget: '*', pseudo: 'hover' });
    });
    it('rule without nested rules has nested undefined', () => {
        expect(p('Box { bold: true }').rules[0].nested).toBeUndefined();
    });
    it('classifies single-token values and falls back to literal for multi-token', () => {
        const props = p('Box { a: var(--x); b: #abc; c: 12; d: "s"; e: ident; f: 1 2 3; g: calc(1 + 2); h: 50% }').rules[0].properties;
        const by = Object.fromEntries(props.map(x => [x.name, x.value]));
        expect(by.a).toEqual({ kind: 'var', name: '--x' });
        expect(by.b).toEqual({ kind: 'color', value: '#abc' });
        expect(by.c).toEqual({ kind: 'number', value: 12 });
        expect(by.d).toEqual({ kind: 'literal', value: 's' });
        expect(by.e).toEqual({ kind: 'literal', value: 'ident' });
        expect(by.f).toEqual({ kind: 'literal', value: '1 2 3' });
        expect(by.g).toEqual({ kind: 'literal', value: 'calc(1 + 2)' });
        expect(by.h).toEqual({ kind: 'literal', value: '50 %' });
    });
    it('multi-token values keep commas, dots and colons', () => {
        const v = p('Box { font: a, b; x: 1 . 2 }').rules[0].properties;
        expect(v[0].value).toEqual({ kind: 'literal', value: 'a , b' });
        expect(v[1].value).toEqual({ kind: 'literal', value: '1 . 2' });
    });
    it('parses keyframes with several frames and skips stray tokens', () => {
        const ast = p('@keyframes pulse { 0% { opacity: 0; ; stray } 100% { opacity: 1 } }');
        expect(ast.keyframes[0].name).toBe('pulse');
        expect(ast.keyframes[0].frames.map(f => f.offset)).toEqual(['0%', '100%']);
        expect(ast.keyframes[0].frames[0].properties).toHaveLength(1);
    });
    it('skips unknown top-level tokens and tolerates comments', () => {
        const ast = p('; /* c */ , Box { bold: true }');
        expect(ast.rules).toHaveLength(1);
    });
    it('theme variables tolerate stray tokens and missing semicolons', () => {
        const ast = p('@theme t { stray; --a: 1 --b: 2; }');
        expect(ast.themes[0].variables['--a']).toBeDefined();
    });
    it('mixins skip non-property tokens', () => {
        const ast = p('@mixin m { ; bold: true; , dim: false }');
        expect(ast.mixins.get('m')!.map(x => x.name)).toEqual(['bold', 'dim']);
    });
    it('throws a located error for a malformed construct', () => {
        expect(() => p('@theme { }')).toThrow(/TSS Parse Error: expected .* at line 1/);
        expect(() => p('Box . { }')).toThrow(/TSS Parse Error/);
        expect(() => p('@keyframes k { x { } }')).toThrow(/TSS Parse Error/);
    });
    it('tolerates EOF in the middle of blocks by erroring only on the closing brace', () => {
        expect(() => p('Box { bold: true')).toThrow(/TSS Parse Error/);
    });
});

describe('ThemeEngine', () => {
    const SRC = `
        @theme default { --fg: red; --bg: #000000; --pad: 2; }
        @theme dark { --fg: cyan; }
        @theme alias { --fg: var(--bg); }
        @mixin base { color: var(--fg); bold: true; }
        Box { @include base; bold: false; background: var(--bg); }
        Box.hot { color: yellow; }
        Box:focus { dim: true; }
        Box { italic: true; }
    `;

    it('switches themes dynamically, notifying listeners and re-resolving styles', () => {
        const e = new ThemeEngine();
        e.load(SRC);
        const fn = vi.fn();
        e.onChange(fn);
        expect(e.activeTheme).toBe('default');
        expect(e.resolveStyle('Box').fg).toEqual({ type: 'named', name: 'red' });
        e.setTheme('dark');
        expect(fn).toHaveBeenCalledTimes(1);
        expect(e.resolveStyle('Box').fg).toEqual({ type: 'named', name: 'cyan' });
        // default theme variables remain as base layer
        expect(e.getVariable('--bg')).toBe('#000000');
        e.setTheme('default');
        expect(e.resolveStyle('Box').fg).toEqual({ type: 'named', name: 'red' });
    });

    it('setTheme to an unknown theme falls back to default values', () => {
        const e = new ThemeEngine();
        e.load(SRC);
        e.setTheme('missing');
        expect(e.activeTheme).toBe('missing');
        expect(e.getVariable('--fg')).toBe('red');
    });

    it('setTheme clears runtime overrides but setVariable survives re-resolution', () => {
        const e = new ThemeEngine();
        e.load(SRC);
        e.setVariable('--fg', 'green');
        expect(e.resolveStyle('Box').fg).toEqual({ type: 'named', name: 'green' });
        e.clearVariable('--fg');
        expect(e.getVariable('--fg')).toBe('red');
        e.setVariable('--fg', 'blue');
        e.setTheme('dark');
        expect(e.getVariable('--fg')).toBe('cyan');
    });

    it('unsubscribes change listeners', () => {
        const e = new ThemeEngine();
        e.load(SRC);
        const fn = vi.fn();
        const off = e.onChange(fn);
        off();
        e.setVariable('--fg', 'x');
        expect(fn).not.toHaveBeenCalled();
    });

    it('lists available themes and is safe before load', () => {
        const e = new ThemeEngine();
        expect(e.availableThemes).toEqual([]);
        expect(e.getKeyframes()).toEqual([]);
        expect(e.resolveStyle('Box')).toEqual({});
        e.setTheme('dark'); // no stylesheet: no throw
        e.load(SRC);
        expect(e.availableThemes).toEqual(['default', 'dark', 'alias']);
    });

    it('resolves rule-level var() lookups and yields empty string for unknown variables', () => {
        const e = new ThemeEngine();
        e.load('@theme default { --w: 7; } Box { width: var(--w); bold: var(--missing); }');
        const rule = e.rules[0].properties;
        expect(rule.width).toBe('7');
        expect(rule.bold).toBe('');
    });

    it('evaluates calc() literals with theme variables', () => {
        const e = new ThemeEngine();
        e.load('@theme default { --n: 4; } Box { width: calc(var(--n) * 2 + 1); }');
        expect(e.resolveStyle('Box').width).toBe(9);
    });

    it('mixin properties are overridden by own declarations and unknown mixins are ignored', () => {
        const e = new ThemeEngine();
        e.load(SRC + ' Text { @include nothing; bold: true; }');
        expect(e.resolveStyle('Box').bold).toBe(false);
        expect(e.resolveStyle('Text').bold).toBe(true);
    });

    it('applies specificity: class beats type, pseudo only when state matches', () => {
        const e = new ThemeEngine();
        e.load(SRC);
        expect(e.resolveStyle('Box', 'hot').fg).toEqual({ type: 'named', name: 'yellow' });
        expect(e.resolveStyle('Box').dim).toBeUndefined();
        expect(e.resolveStyle('Box', undefined, 'focus').dim).toBe(true);
        expect(e.resolveStyle('box').italic).toBe(true); // widget match is case-insensitive
    });

    it('maps every supported property', () => {
        const e = new ThemeEngine();
        e.load(`Box {
            fg: red; bg: blue; border: round; border-color: #ff0000;
            bold: true; dim: true; italic: true; underline: true;
            width: 10; height: 5; flex-grow: 1.5;
        }`);
        const s = e.resolveStyle('Box');
        expect(s).toMatchObject({
            fg: { type: 'named', name: 'red' }, bg: { type: 'named', name: 'blue' }, border: 'round',
            borderColor: { type: 'hex', hex: '#ff0000' }, bold: true, dim: true, italic: true, underline: true,
            width: 10, height: 5, flexGrow: 1.5,
        });
    });

    it('expands 1/2/3/4-value padding and margin shorthands', () => {
        const e = new ThemeEngine();
        e.load(`
            A { padding: 1; margin: 1; }
            B { padding: 1 2; margin: 1 2; }
            C { padding: 1 2 3; margin: 1 2 3; }
            D { padding: 1 2 3 4; margin: 1 2 3 4; }
            E { padding: 1 2 3 4 5; margin: 1 2 3 4 5; }
        `);
        expect(e.resolveStyle('A')).toMatchObject({ padding: 1, margin: 1 });
        expect(e.resolveStyle('B').padding).toEqual({ top: 1, bottom: 1, left: 2, right: 2 });
        expect(e.resolveStyle('C').padding).toEqual({ top: 1, right: 2, bottom: 3, left: 2 });
        expect(e.resolveStyle('C').margin).toEqual({ top: 1, right: 2, bottom: 3, left: 2 });
        expect(e.resolveStyle('D').padding).toEqual({ top: 1, right: 2, bottom: 3, left: 4 });
        expect(e.resolveStyle('D').margin).toEqual({ top: 1, right: 2, bottom: 3, left: 4 });
        expect(e.resolveStyle('B').margin).toEqual({ top: 1, bottom: 1, left: 2, right: 2 });
        expect(e.resolveStyle('E').padding).toBeUndefined();
        expect(e.resolveStyle('E').margin).toBeUndefined();
    });

    it('unparseable colours become undefined', () => {
        const e = new ThemeEngine();
        e.load('Box { color: notacolor; background: #zzz }');
        const s = e.resolveStyle('Box');
        expect(s.fg).toBeUndefined();
        expect(s.bg).toBeUndefined();
    });

    it('loadAll merges themes, rules, mixins and keyframes across sources', () => {
        const e = new ThemeEngine();
        e.loadAll([
            '@theme default { --c: red; } @mixin m { bold: true; } @keyframes k { 0% { a: 1 } }',
            'Box { @include m; color: var(--c); }',
        ]);
        expect(e.resolveStyle('Box')).toMatchObject({ bold: true, fg: { type: 'named', name: 'red' } });
        expect(e.getKeyframes().length).toBe(1);
    });

    it('variables getter returns a copy', () => {
        const e = new ThemeEngine();
        e.load('@theme default { --a: 1; }');
        const v = e.variables;
        v['--a'] = '99';
        expect(e.getVariable('--a')).toBe('1');
    });

    it('nested rules are not resolved (flat matching only)', () => {
        const e = new ThemeEngine();
        e.load('Box { bold: true; Text { dim: true; } }');
        expect(e.rules).toHaveLength(1);
        expect(e.resolveStyle('Text').dim).toBeUndefined();
    });
});

describe('compileRules and createStyleSheet', () => {
    it('compileRules expands mixins', () => {
        const rules = compileRules('@mixin m { bold: true; } Box { @include m; }');
        expect(rules[0].properties).toEqual({ bold: 'true' });
    });
    it('createStyleSheet converts camelCase keys to kebab-case', () => {
        const engine = createStyleSheet({ Box: { borderColor: '#00ff00', flexGrow: 2 } });
        const s = engine.resolveStyle('Box');
        expect(s.borderColor).toEqual({ type: 'hex', hex: '#00ff00' });
        expect(s.flexGrow).toBe(2);
    });
});
