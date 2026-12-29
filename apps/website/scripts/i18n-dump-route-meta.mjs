/**
 * Dump the English route metadata as JSON, for per-locale AUTHORING.
 *
 * Route titles and descriptions are the one part of this site that cannot be
 * translated. The English is written at 143-155 characters against a 155
 * ceiling and 47-58 against a 60 ceiling, so a Spanish or Russian rendering
 * overflows before it starts — measured: 0 of 8 descriptions survive a 25%
 * expansion. They have to be re-authored to fit, which is a writing job, not a
 * translation job, and it is why they live in `Route.i18n` rather than in the
 * string catalogue.
 *
 * Loads the route table rather than parsing it, for the same reason the string
 * extractor does: several titles are built from `AGENTS.length` and friends, and
 * a static read would capture the template instead of the sentence. Vite loads
 * it, as in the site's own build, so the pages may use what only Vite knows.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, defaultServerConditions } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src/i18n/generated/routeMeta.en.json');

const vite = await createServer({
    root: ROOT, appType: 'custom', logLevel: 'error', cacheDir: join(ROOT, 'node_modules/.vite-route-meta'),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
    // The workspace packages may not be built yet.
    ssr: { resolve: { conditions: ['happier-source', ...defaultServerConditions] } },
});

try {
    const { ROUTES } = await vite.ssrLoadModule('/src/routes.tsx');
    const meta = {};
    for (const route of ROUTES) {
        if (!route.locales?.some(locale => locale !== 'en')) continue;
        meta[route.path] = {
            title: route.title,
            description: route.description,
            ogTitle: route.ogTitle,
            ogDescription: route.ogDescription,
            ogImageAlt: route.ogImageAlt,
        };
    }

    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

    console.log(`${Object.keys(meta).length} routes -> src/i18n/generated/routeMeta.en.json\n`);
    console.log('route                                title  desc');
    for (const [path, m] of Object.entries(meta)) {
        console.log(
            `  ${path.padEnd(34)} ${String(m.title.length).padStart(4)}  ${String(m.description.length).padStart(4)}`,
        );
    }
} finally {
    await vite.close();
}

if (process.argv.includes('--write-locales')) await import('./i18n-apply-route-meta.mjs');
