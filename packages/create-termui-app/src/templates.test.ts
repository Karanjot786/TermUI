import { describe, it, expect } from 'vitest'
import { generateProject, type ProjectConfig } from './templates.js'

const baseConfig: ProjectConfig = {
    name: 'test-app',
    template: 'empty',
    theme: 'default',
    features: {
        router: false,
        dataProviders: false,
        hotReload: false,
    },
}

describe('generateProject', () => {
    it('generates files for empty template', () => {
        const files = generateProject(baseConfig)
        expect(files.length).toBeGreaterThan(0)
        const paths = files.map((f) => f.path)
        expect(paths).toContain('package.json')
        expect(paths).toContain('tsconfig.json')
    })

    it('package.json contains the project name', () => {
        const files = generateProject(baseConfig)
        const pkg = files.find((f) => f.path === 'package.json')!
        const parsed = JSON.parse(pkg.content)
        expect(parsed.name).toBe('test-app')
    })

    it('generates an entry point file', () => {
        const files = generateProject(baseConfig)
        const paths = files.map((f) => f.path)
        const hasEntry = paths.some(
            (p) => p.includes('index.tsx') || p.includes('index.ts'),
        )
        expect(hasEntry).toBe(true)
    })

    it('dashboard template includes data dependencies', () => {
        const files = generateProject({
            ...baseConfig,
            template: 'dashboard',
            features: { ...baseConfig.features, dataProviders: false },
        })
        const pkg = files.find((f) => f.path === 'package.json')!
        const parsed = JSON.parse(pkg.content)
        const deps = {
            ...parsed.dependencies,
            ...parsed.devDependencies,
        }
        expect('@termuijs/core' in deps).toBe(true)
        expect(parsed.dependencies['@termuijs/data']).toBe('latest')
    })

    it('dashboard template copies static template files', () => {
        const files = generateProject({
            ...baseConfig,
            template: 'dashboard',
            features: { ...baseConfig.features, dataProviders: false },
        })
        const paths = files.map((f) => f.path)
        expect(paths).toContain('src/index.tsx')
        expect(paths).toContain('README.md')

        const entry = files.find((f) => f.path === 'src/index.tsx')!
        expect(entry.content).toContain("title: 'test-app Dashboard'")
        const readme = files.find((f) => f.path === 'README.md')!
        expect(readme.content).toContain('# test-app Dashboard Template')
    })

    it('interactive-tool template generates files', () => {
        const files = generateProject({
            ...baseConfig,
            template: 'interactive-tool',
        })
        expect(files.length).toBeGreaterThan(0)
    })

    it('cli-wrapper template generates files', () => {
        const files = generateProject({
            ...baseConfig,
            template: 'cli-wrapper',
        })
        expect(files.length).toBeGreaterThan(0)
    })
    
    it('file-manager template generates a focused package.json', () => {
        const files = generateProject({
            ...baseConfig,
            template: 'file-manager',
        })

        const paths = files.map((f) => f.path)
        expect(paths).toContain('package.json')
        expect(paths).toContain('src/index.tsx')

        const pkg = files.find((f) => f.path === 'package.json')!
        const parsed = JSON.parse(pkg.content)
        expect(parsed.dependencies['@termuijs/quick']).toBeUndefined()
        expect(parsed.dependencies['@termuijs/motion']).toBeUndefined()
        expect(parsed.dependencies['@termuijs/ui']).toBe('latest')
        expect(parsed.dependencies['@termuijs/widgets']).toBe('latest')
    })

    it('form-wizard template generates files', () => {
    const files = generateProject({
        ...baseConfig,
        template: 'form-wizard',
        features: {
            router: false,
            dataProviders: false,
            hotReload: true,
        },
    })

    const indexFile = files.find(
        (f) => f.path === 'src/index.tsx',
    )

    expect(indexFile).toBeDefined()
    expect(indexFile?.content).toContain('Form Wizard')
})

it('ai-assistant template generates files and contains dependencies', () => {
    const files = generateProject({
        ...baseConfig,
        template: 'ai-assistant',
        features: {
            router: false,
            dataProviders: false,
            hotReload: true,
        },
    })

    const paths = files.map((f) => f.path)
    expect(paths).toContain('package.json')
    expect(paths).toContain('src/index.tsx')

    const pkg = files.find((f) => f.path === 'package.json')!
    const parsed = JSON.parse(pkg.content)
    expect(parsed.dependencies['@termuijs/adapters']).toBe('latest')
    expect(parsed.dependencies['@termuijs/ui']).toBe('latest')
    expect(parsed.dependencies['@anthropic-ai/sdk']).toBe('latest')
    expect(parsed.optionalDependencies['@termuijs/engine']).toBe('latest')

    const indexFile = files.find((f) => f.path === 'src/index.tsx')!
    expect(indexFile.content).toContain("useAI('anthropic'")
    expect(indexFile.content).not.toContain('ClaudeAdapter')
    expect(indexFile.content).toContain('ChatThread')
    expect(indexFile.content).toContain('TokenUsage')
})

it('cli-tool template generates a minimal entry under 15 source lines', () => {
    const files = generateProject({
        ...baseConfig,
        template: 'cli-tool',
    })

    const entry = files.find((f) => f.path === 'src/index.tsx')!
    expect(entry).toBeDefined()
    expect(entry.content).toContain("from '@termuijs/jsx'")
    expect(entry.content).toContain('useKeymap')
    expect(entry.content).toContain("key: 'q'")

    const sourceLines = entry.content
        .split('\n')
        .filter(
            (l) =>
                l.trim() &&
                !l.trim().startsWith('//') &&
                !l.trim().startsWith('/**'),
        )

    expect(sourceLines.length).toBeLessThanOrEqual(15)
})

    it('each generated file has non-empty content', () => {
        const files = generateProject(baseConfig)
        for (const file of files) {
            expect(file.content.length).toBeGreaterThan(0)
        }
    })

    it('tsconfig.json has jsx settings', () => {
        const files = generateProject(baseConfig)
        const tsconfig = files.find((f) => f.path === 'tsconfig.json')!
        expect(tsconfig.content).toContain('jsx')
    })

    it('generates a Vitest starter with config and test dependencies', () => {
        const files = generateProject(baseConfig)

        const pkg = files.find((f) => f.path === 'package.json')!
        const parsed = JSON.parse(pkg.content)
        expect(parsed.scripts.test).toBe('vitest run')
        expect(parsed.devDependencies.vitest).toBeDefined()
        expect(parsed.devDependencies['@termuijs/testing']).toBe('latest')

        const vitestConfig = files.find((f) => f.path === 'vitest.config.ts')
        expect(vitestConfig).toBeDefined()
        expect(vitestConfig?.content).toContain('defineConfig')

        const starterTest = files.find((f) => f.path === 'src/index.test.tsx')
        expect(starterTest).toBeDefined()
        expect(starterTest?.content).toContain('@termuijs/testing')
        expect(starterTest?.content).toContain('describe(')
    })

    it('generates a starter screen when router support is selected', () => {
        const files = generateProject({
            ...baseConfig,
            features: { ...baseConfig.features, router: true },
        })

        const paths = files.map((f) => f.path)
        expect(paths).toContain('screens/index.tsx')

        const config = files.find((f) => f.path === 'termui.config.ts')!
        expect(config.content).toContain("router: { dir: './screens' }")
    })
})
