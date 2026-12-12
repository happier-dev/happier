import { createRequire } from 'node:module';
import { defineConfig, mergeConfig } from 'vitest/config';

import websiteConfig from './vite.config.ts';

const requireWebsite = createRequire(import.meta.url);

export default defineConfig(env => mergeConfig(websiteConfig(env), {
    resolve: {
        // Use the browser entry so Vite can apply the site's React aliases to its imports.
        alias: [{ find: /^react-native$/, replacement: requireWebsite.resolve('react-native-web/dist/index.js') }],
    },
    test: {
        server: {
            deps: {
                // Keep native web components on the same React aliases as the website renderer.
                inline: [/react-native-web/, /react-native-svg/],
            },
        },
    },
}));
