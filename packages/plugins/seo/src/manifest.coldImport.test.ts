import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('activates the SEO composition hook without loading the crawl parser', () => {
    // A fresh loader sees the real entry graph, even when other tests have already crawled a site.
    const source = `
        import { registerHooks } from 'node:module';
        import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

        const loaded = new Set();
        registerHooks({ load(url, context, next) { loaded.add(url); return next(url, context); } });
        const entry = await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
        const host = await createPluginTestkit({ manifest: entry.manifest, module: entry });
        try {
            if (!host.registration('hooks', 'seo-project-context')) throw new Error('Missing composition hook');
            console.log(JSON.stringify({
                entryLoaded: [...loaded].some(url => url.endsWith('/seo/src/index.ts')),
                parserModules: [...loaded].filter(url => url.includes('/node_modules/cheerio/')).length,
            }));
        } finally { await host.dispose(); }
    `;
    const output = execFileSync(process.execPath, [
        '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
        '--input-type=module', '-e', source,
    ], { cwd: fileURLToPath(new URL('../../../../', import.meta.url)), encoding: 'utf8' });
    expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({ entryLoaded: true, parserModules: 0 });
}, 60_000);
