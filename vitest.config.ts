import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const pkgs = fileURLToPath(new URL('./packages/', import.meta.url));

export default defineConfig({
    esbuild: {
        jsx: 'automatic',
        jsxImportSource: '@termuijs/jsx',
    },
    plugins: [
        {
            // registry/ is not a workspace member, so its files can't resolve
            // @termuijs/*. Resolve those imports as if made from inside a workspace
            // package. Scoped to registry/ so package tests resolve exactly as before.
            name: 'registry-workspace-resolve',
            enforce: 'pre',
            async resolveId(id, importer) {
                if (!importer || !id.startsWith('@termuijs/') || !importer.includes('/registry/')) return null;
                return this.resolve(id, `${pkgs}ui/src/index.ts`, { skipSelf: true });
            },
        },
    ],
    test: {
        globals: true,
        environment: 'node',
        // Apps pick up the native engine when one is built locally. Pin the TS renderer so
        // byte-level assertions don't depend on the machine; native-path tests opt in.
        env: { TERMUI_NATIVE: '0' },
        bail: 0,
        include: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx', 'scripts/**/*.test.ts', 'registry/components/**/*.test.ts'],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'html', 'lcov'],
            include: ['packages/*/src/**/*.ts'],
            exclude: ['**/*.test.ts', '**/index.ts', '**/node_modules/**', '**/dist/**'],
            thresholds: {
                lines: 80,
                functions: 80,
                branches: 75,
            },
        },
    },
});