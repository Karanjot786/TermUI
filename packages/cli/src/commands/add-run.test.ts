import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const resolveComponent = vi.fn();
const execFileSync = vi.fn();

vi.mock('../registry.js', () => ({ resolveComponent: (...a: unknown[]) => resolveComponent(...a) }));
vi.mock('node:child_process', () => ({ execFileSync: (...a: unknown[]) => execFileSync(...a) }));

const { runAdd, planComponentFiles } = await import('./add.js');

const comp = (name: string, deps: string[] = [], files = [{ path: `${name}.ts`, content: `// ${name}` }]) => ({
    name, files, dependencies: deps,
});

describe('runAdd', () => {
    let cwd: string;
    let log: ReturnType<typeof vi.spyOn>;
    const prevAgent = process.env.npm_config_user_agent;

    beforeEach(() => {
        cwd = mkdtempSync(join(tmpdir(), 'runadd-'));
        vi.spyOn(process, 'cwd').mockReturnValue(cwd);
        log = vi.spyOn(console, 'log').mockImplementation(() => {});
        resolveComponent.mockReset();
        execFileSync.mockReset();
        process.env.npm_config_user_agent = 'pnpm/9.0.0';
    });
    afterEach(() => {
        vi.restoreAllMocks();
        rmSync(cwd, { recursive: true, force: true });
        if (prevAgent === undefined) delete process.env.npm_config_user_agent;
        else process.env.npm_config_user_agent = prevAgent;
    });

    const args = (over: Record<string, unknown> = {}) =>
        ({ components: ['spinner'], dryRun: false, yes: false, ...over }) as any;

    it('writes files to the default dir and installs the union of dependencies once', async () => {
        resolveComponent.mockImplementation(async (slug: string) =>
            slug === 'a' ? comp('A', ['zod', 'chalk']) : comp('B', ['chalk', 'ansi']));
        await runAdd(args({ components: ['a', 'b'] }));
        expect(existsSync(join(cwd, 'src/components/a/A.ts'))).toBe(true);
        expect(readFileSync(join(cwd, 'src/components/b/B.ts'), 'utf-8')).toBe('// B');
        expect(execFileSync).toHaveBeenCalledTimes(1);
        expect(execFileSync).toHaveBeenCalledWith('pnpm', ['install', 'ansi', 'chalk', 'zod'], { stdio: 'inherit' });
    });

    it('honours --dir and uses the detected package manager verb', async () => {
        process.env.npm_config_user_agent = 'bun/1.1.0';
        resolveComponent.mockResolvedValue(comp('S', ['dep']));
        await runAdd(args({ dir: 'lib/ui' }));
        expect(existsSync(join(cwd, 'lib/ui/spinner/S.ts'))).toBe(true);
        expect(execFileSync).toHaveBeenCalledWith('bun', ['add', 'dep'], { stdio: 'inherit' });
    });

    it('skips the install step when there are no dependencies', async () => {
        resolveComponent.mockResolvedValue(comp('S'));
        await runAdd(args());
        expect(execFileSync).not.toHaveBeenCalled();
    });

    it('refuses to overwrite an existing component directory without --yes', async () => {
        mkdirSync(join(cwd, 'src/components/spinner'), { recursive: true });
        resolveComponent.mockResolvedValue(comp('S'));
        await expect(runAdd(args())).rejects.toThrow(/already exists\. Re-run with --yes/);
        expect(execFileSync).not.toHaveBeenCalled();
    });

    it('--yes overwrites existing files', async () => {
        resolveComponent.mockResolvedValue(comp('S', [], [{ path: 'x.ts', content: 'new' }]));
        await runAdd(args());
        resolveComponent.mockResolvedValue(comp('S', [], [{ path: 'x.ts', content: 'newer' }]));
        await runAdd(args({ yes: true }));
        expect(readFileSync(join(cwd, 'src/components/spinner/x.ts'), 'utf-8')).toBe('newer');
    });

    it('--dry-run writes nothing, labels create vs overwrite, and prints the install plan', async () => {
        mkdirSync(join(cwd, 'src/components/spinner'), { recursive: true });
        resolveComponent.mockResolvedValue(comp('S', ['dep'], [{ path: 'new.ts', content: 'x' }]));
        await runAdd(args({ dryRun: true }));
        expect(existsSync(join(cwd, 'src/components/spinner/new.ts'))).toBe(false);
        expect(execFileSync).not.toHaveBeenCalled();
        const out = log.mock.calls.map(c => String(c[0])).join('\n');
        expect(out).toMatch(/would add S/);
        expect(out).toMatch(/\+ create /);
        expect(out).toMatch(/would install: pnpm install dep/);
    });

    it('--dry-run marks existing files as overwrite with ~', async () => {
        const dir = join(cwd, 'src/components/spinner');
        mkdirSync(dir, { recursive: true });
        await import('node:fs').then(fs => fs.writeFileSync(join(dir, 'old.ts'), 'old'));
        resolveComponent.mockResolvedValue(comp('S', [], [{ path: 'old.ts', content: 'x' }]));
        await runAdd(args({ dryRun: true }));
        const out = log.mock.calls.map(c => String(c[0])).join('\n');
        expect(out).toMatch(/~ overwrite /);
    });

    it('propagates registry failures before touching the filesystem', async () => {
        resolveComponent.mockRejectedValue(new Error('registry down'));
        await expect(runAdd(args())).rejects.toThrow('registry down');
        expect(existsSync(join(cwd, 'src'))).toBe(false);
    });

    it('rejects a registry file that tries to escape the component directory', async () => {
        resolveComponent.mockResolvedValue(comp('S', [], [{ path: '../../evil.ts', content: 'x' }]));
        await expect(runAdd(args())).rejects.toThrow(/outside/);
        expect(existsSync(join(cwd, 'evil.ts'))).toBe(false);
    });
});

describe('planComponentFiles absolute paths', () => {
    it('rejects an absolute file path', () => {
        const root = mkdtempSync(join(tmpdir(), 'plan-'));
        expect(() => planComponentFiles(root, 's', [{ path: '/etc/passwd', content: '' }])).toThrow(/outside|Refusing/);
    });
});
