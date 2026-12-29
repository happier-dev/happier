import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, loadConfigFromFile } from 'vite';
import { expect, it } from 'vitest';

it('loads the headline and the page in one Home boot wave, and each scene only when it comes near', async () => {
    const mode = 'development';
    // The workspace packages come from their sources, for the configuration and for the build.
    await import(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href);
    const loaded = await loadConfigFromFile({ command: 'build', mode, isSsrBuild: false, isPreview: false },
        resolve('vite.config.ts'));
    if (!loaded) throw new Error('The Website build config did not load');
    const config = loaded.config;
    const result = await build({
        ...config,
        configFile: false,
        mode,
        logLevel: 'error',
        resolve: { ...config.resolve, conditions: ['happier-source', 'module', 'browser', 'development|production'] },
        build: {
            ...config.build,
            write: false,
            rolldownOptions: {
                ...config.build?.rolldownOptions,
                input: { home: resolve("src/entries/home.tsx") },
                // The Store preview is a separate route and owns its generated viewer graph.
                external: [/\/storeCommunityPreview\.js$/],
            },
        },
    });
    const builds = Array.isArray(result) ? result : [result];
    const chunks = builds.flatMap(output => 'output' in output ? output.output : [])
        .filter(chunk => chunk.type === 'chunk');
    const home = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/src/entries/home.tsx'));
    if (!home) throw new Error('The Home entry did not build');
    const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
    const modules = ['/r11/pages/headline.js', '/r11/pages/home.js'];
    const parents = new Set(chunks.filter(chunk => Object.keys(chunk.modules).some(id =>
        id.endsWith('/r11/components/R11PageBootIsland.tsx'))).flatMap(chunk => chunk.dynamicImports));
    const staticModules = (file: string, seen = new Set<string>()): string[] => {
        if (seen.has(file)) return [];
        seen.add(file);
        const chunk = byName.get(file);
        return chunk ? [...Object.keys(chunk.modules), ...chunk.imports.flatMap(imported => staticModules(imported, seen))] : [];
    };
    expect(staticModules(home.fileName).filter(id => modules.some(module => id.endsWith(module)))).toEqual([]);
    const bootWaves = [...parents].map(file => modules.filter(module =>
        staticModules(file).some(id => id.endsWith(module)))).filter(wave => wave.length > 0);
    expect(bootWaves).toEqual([modules]);
    const boot = [...parents].filter(file => staticModules(file).some(id => id.endsWith('/r11/pages/home.js')));
    expect(boot.flatMap(file => staticModules(file)).filter(id => id.includes('/r11/home/scenes/'))).toEqual([]);
    expect(chunks.filter(chunk => chunk.facadeModuleId?.includes('/r11/home/scenes/'))).toHaveLength(readdirSync('src/r11/home/scenes').filter(file => file.endsWith('.js')).length);
}, 60_000); // builds the whole Home entry
