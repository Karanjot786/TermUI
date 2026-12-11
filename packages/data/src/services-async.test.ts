import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const execAsync = vi.fn();
const execSync = vi.fn();

vi.mock('./hooks/_exec.js', () => ({
    execFileAsync: (...a: unknown[]) => execAsync(...a),
}));
vi.mock('node:child_process', () => ({
    execFileSync: (...a: unknown[]) => execSync(...a),
}));
vi.mock('node:os', () => ({ platform: vi.fn(() => 'linux') }));

const { services } = await import('./services.js');
const { platform } = await import('node:os');

const NOW = Date.parse('2026-06-10T00:00:00Z');

function show(opts: { active?: string; sub?: string; pid?: number; restarts?: number; since?: string; load?: string; desc?: string }) {
    return [
        `ActiveState=${opts.active ?? 'active'}`,
        `SubState=${opts.sub ?? 'running'}`,
        `MainPID=${opts.pid ?? 0}`,
        `NRestarts=${opts.restarts ?? 0}`,
        `ActiveEnterTimestamp=${opts.since ?? 'n/a'}`,
        ...(opts.load ? [`LoadState=${opts.load}`] : []),
        ...(opts.desc ? [`Description=${opts.desc}`] : []),
        'garbage line without equals',
    ].join('\n');
}

describe('services.listAsync', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        execAsync.mockReset();
        execSync.mockReset();
        (platform as unknown as ReturnType<typeof vi.fn>).mockReturnValue('linux');
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns [] for an empty name list without spawning anything', async () => {
        expect(await services.listAsync([])).toEqual([]);
        expect(execAsync).not.toHaveBeenCalled();
    });

    it('reads systemd units, computing uptime and cpu/mem from ps', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (cmd === 'systemctl' && args[0] === '--version') return { stdout: 'systemd 255' };
            if (cmd === 'systemctl') {
                return {
                    stdout: show({ pid: 42, restarts: 3, since: '2026-06-08 22:30:00 UTC', desc: 'Nginx', sub: 'running' }),
                };
            }
            if (cmd === 'ps') return { stdout: ' 1.5  2.5\n' };
            throw new Error('unexpected ' + cmd);
        });
        const [svc] = await services.listAsync(['nginx']);
        expect(svc).toMatchObject({
            name: 'nginx', active: true, status: 'running', restarts: 3, cpu: 1.5, mem: 2.5, pid: 42, description: 'Nginx',
        });
        // 1 day 1 hour 30 minutes before NOW
        expect(svc.uptimeSeconds).toBe(25 * 3600 + 30 * 60);
        expect(svc.uptime).toBe('1d 1h');
    });

    it('formats uptime as hours/minutes, minutes/seconds, seconds and zero', async () => {
        const cases: Array<[string, string]> = [
            ['2026-06-09 22:15:00 UTC', '1h 45m'],
            ['2026-06-09 23:55:30 UTC', '4m 30s'],
            ['2026-06-09 23:59:30 UTC', '30s'],
        ];
        for (const [since, expected] of cases) {
            execAsync.mockReset();
            execAsync.mockImplementation(async (cmd: string, args: string[]) => {
                if (args[0] === '--version') return { stdout: '' };
                return { stdout: show({ since }) };
            });
            const [svc] = await services.listAsync(['u']);
            expect(svc.uptime).toBe(expected);
        }
        execAsync.mockReset();
        execAsync.mockImplementation(async (_c: string, args: string[]) => ({ stdout: args[0] === '--version' ? '' : show({ since: 'n/a' }) }));
        const [zero] = await services.listAsync(['u']);
        expect(zero.uptime).toBe('0s');
        expect(zero.uptimeSeconds).toBe(0);
    });

    it('inactive units report 0 uptime and a failing ps leaves cpu/mem at 0', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (args[0] === '--version') return { stdout: '' };
            if (cmd === 'systemctl') return { stdout: show({ active: 'inactive', sub: 'dead', pid: 9, since: '2026-06-09 00:00:00 UTC' }) };
            throw new Error('ps blew up');
        });
        const [svc] = await services.listAsync(['db']);
        expect(svc).toMatchObject({ active: false, status: 'dead', uptimeSeconds: 0, cpu: 0, mem: 0, pid: 9 });
        expect(svc.description).toBe('db');
    });

    it('skips not-found units and falls through to PM2', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (cmd === 'systemctl' && args[0] === '--version') return { stdout: '' };
            if (cmd === 'systemctl') return { stdout: show({ load: 'not-found' }) };
            if (cmd === 'pm2') {
                return {
                    stdout: JSON.stringify([
                        { name: 'api', pid: 7, pm2_env: { status: 'online', restart_time: 2, pm_uptime: NOW - 61_000 }, monit: { cpu: 4, memory: 3 * 1024 * 1024 } },
                        { name: 'other', pid: 8 },
                    ]),
                };
            }
            throw new Error('x');
        });
        const out = await services.listAsync(['api']);
        expect(out).toEqual([
            expect.objectContaining({ name: 'api', active: true, status: 'online', restarts: 2, cpu: 4, mem: 3, pid: 7, uptime: '1m 1s' }),
        ]);
    });

    it('PM2 entries without env or monit data get safe defaults', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (args[0] === '--version') throw new Error('no systemd');
            if (cmd === 'pm2') return { stdout: JSON.stringify([{ name: 'bare', pid: 1 }]) };
            throw new Error('x');
        });
        const [svc] = await services.listAsync(['bare']);
        expect(svc).toMatchObject({ active: false, status: 'unknown', restarts: 0, cpu: 0, mem: 0, uptimeSeconds: 0, uptime: '0s' });
    });

    it('falls back to ps aux matching and aggregates cpu/mem across processes', async () => {
        const header = 'USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND';
        const row = (pid: number, cpu: number, mem: number, cmd: string) =>
            `root ${pid} ${cpu} ${mem} 1 1 ? S 00:00 0:00 ${cmd}`;
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (args[0] === '--version') throw new Error('nope');
            if (cmd === 'pm2') throw new Error('not installed');
            if (cmd === 'ps') {
                return { stdout: [header, row(100, 1.25, 2, '/usr/sbin/redis-server *:6379'), row(101, 0.5, 1, '/usr/bin/redis-cli'), row(5, 9, 9, 'unrelated')].join('\n') };
            }
            throw new Error('x');
        });
        const out = await services.listAsync(['redis', 'ghost']);
        expect(out[0]).toMatchObject({ name: 'redis', active: true, status: 'running', cpu: 1.8, mem: 3, pid: 100, uptime: '-' });
        expect(out[1]).toMatchObject({ name: 'ghost', active: false, status: 'stopped', pid: 0 });
    });

    it('returns [] when every fallback fails', async () => {
        execAsync.mockRejectedValue(new Error('nothing works'));
        expect(await services.listAsync(['x'])).toEqual([]);
    });

    it('skips systemd entirely on non-linux platforms', async () => {
        (platform as unknown as ReturnType<typeof vi.fn>).mockReturnValue('darwin');
        execAsync.mockImplementation(async (cmd: string) => {
            if (cmd === 'pm2') return { stdout: '[]' };
            return { stdout: 'USER PID\n' };
        });
        const out = await services.listAsync(['svc']);
        expect(execAsync.mock.calls.some(c => c[0] === 'systemctl')).toBe(false);
        expect(out[0]).toMatchObject({ status: 'stopped' });
    });

    it('does not consult PM2 when systemd resolves everything', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (args[0] === '--version') return { stdout: '' };
            if (cmd === 'systemctl') return { stdout: show({}) };
            throw new Error('x');
        });
        const out = await services.listAsync(['a', 'b']);
        expect(out.map(s => s.name)).toEqual(['a', 'b']);
        expect(execAsync.mock.calls.some(c => c[0] === 'pm2')).toBe(false);
    });

    it('invalid PM2 JSON yields no PM2 results and continues to ps', async () => {
        execAsync.mockImplementation(async (cmd: string, args: string[]) => {
            if (args[0] === '--version') throw new Error('x');
            if (cmd === 'pm2') return { stdout: 'not json' };
            return { stdout: 'H\nroot 1 0 0 0 0 ? S 0 0 0 mydaemon\n' };
        });
        const [svc] = await services.listAsync(['mydaemon']);
        expect(svc).toMatchObject({ status: 'running', pid: 1 });
    });
});
