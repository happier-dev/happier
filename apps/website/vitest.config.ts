import { createRequire, registerHooks } from 'node:module';
import { defineConfig, mergeConfig } from 'vitest/config';

import { generatedFilesPlugin } from '../../scripts/testing/vitestGeneratedFiles';

// The workspace packages come from their sources, so a test needs nothing built. The site's own configuration reads
// some of them too, so it loads after this.
registerHooks({ resolve: (specifier, context, next) => next(specifier, { ...context, conditions: ['happier-source', ...context.conditions] }) });
await import(new URL('../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href);
const { default: websiteConfig } = await import(new URL('./vite.config.ts', import.meta.url).href) as typeof import('./vite.config.ts');

const requireWebsite = createRequire(import.meta.url);

export default defineConfig(env => mergeConfig(websiteConfig(env), {
    plugins: [generatedFilesPlugin],
    ssr: { resolve: { conditions: ['happier-source', 'module', 'node', 'development|production'] } },
    resolve: {
        conditions: ['happier-source', 'module', 'browser', 'development|production'],
        // Use the browser entry so Vite can apply the site's React aliases to its imports.
        alias: [{ find: /^react-native$/, replacement: requireWebsite.resolve('react-native-web/dist/index.js') }],
    },
    test: {
        testTimeout: 60_000, // the first test of a file translates the sources it loads
        server: {
            deps: {
                // Keep native web components on the same React aliases as the website renderer.
                inline: [/react-native-web/, /react-native-svg/, /@happier-dev\//],
            },
        },
    },
}));
