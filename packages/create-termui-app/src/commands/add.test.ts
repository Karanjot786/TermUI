import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAddCommand, termuijsAddCommand } from './add.js';

describe('create-termui-app add', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        process.exitCode = 0;
    });

    it('builds the equivalent termuijs add command', () => {
        expect(termuijsAddCommand({ component: ' Badge ', dir: 'src/ui', dryRun: true, yes: true }))
            .toBe('npx termuijs add Badge --dir src/ui --dry-run --yes');
        expect(termuijsAddCommand({ component: '' })).toBe('npx termuijs add');
    });

    it('points to termuijs add and exits non-zero', async () => {
        const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        await runAddCommand({ component: 'Badge' });
        expect(String(write.mock.calls[0]?.[0])).toContain('npx termuijs add Badge');
        expect(process.exitCode).toBe(1);
    });
});
