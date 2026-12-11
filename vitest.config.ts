import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const pkgs = fileURLToPath(new URL('./packages/', import.meta.url));

export default defineConfig({
    esbuild: {
        jsx: 'automatic',
        jsxImportSource: '@termuijs/jsx',
    },
    resolve: {
        // registry/ is not a workspace member; resolve @termuijs/* to the package
        // folders (same package.json entry points workspace links use).
        alias: [{ find: /^@termuijs\/([a-z-]+)$/, replacement: `${pkgs}$1` }],
    },
    test: {
        globals: true,
        environment: 'node',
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