import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test } from 'vitest';

test('the exported Office Action contract has a browser-safe import graph', async () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    await build({
        stdin: { resolveDir: root, contents: "export * from '@happier-dev/plugins-document-previews/office-action-contract';" },
        bundle: true,
        conditions: ['happier-source'],
        platform: 'browser',
        format: 'esm',
        treeShaking: false,
        write: false,
        plugins: [{
            name: 'reject-node-imports',
            setup(builder) {
                builder.onResolve({ filter: /^node:/ }, ({ path, importer }) => ({
                    errors: [{ text: `${importer} imports ${path} in the Office Action contract's browser bundle` }],
                }));
            },
        }],
    });
});
