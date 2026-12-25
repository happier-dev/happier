import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** Ignored files that App and Server sources import, and the script that writes each. */
const WRITTEN_BY: Readonly<Record<string, string>> = {
    'apps/server/sources/app/account/profile/render/publicProfileRenderer.generated.mjs': 'apps/server/scripts/buildPublicProfileRenderer.mjs',
    'apps/server/sources/app/api/routes/share/publicShareViewerBundle.generated.ts': 'apps/server/scripts/buildPublicShareViewer.mjs',
    'apps/ui/sources/components/plugins/hostedWeb/guestBootstrap.generated.ts': 'apps/ui/scripts/prepareUiBrowserBundles.mjs',
    'apps/ui/sources/components/stream/renderers/webview/bundle.generated.ts': 'apps/ui/scripts/prepareUiBrowserBundles.mjs',
    'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.js': 'apps/ui/scripts/prepareUiBrowserBundles.mjs',
};
const files = new Map(Object.entries(WRITTEN_BY).map(([file, script]) => [resolve(repoRoot, file), script]));
const withoutExtension = (path: string) => path.replace(/\.[cm]?[jt]s$/u, '');
const running = new Map<string, Promise<unknown>>();

/**
 * Writes such a file when a test loads it and it is missing, from the sources beside it. A fresh copy
 * of a commit has none of them; tests that don't load one don't wait for it.
 */
export const generatedFilesPlugin = {
    name: 'happier-vitest-generated-files',
    enforce: 'pre' as const,
    // At 50 MB, Vitest's transformation of this file needs more memory than Node's default heap.
    config: () => ({ test: { server: { deps: { external: [/publicShareViewerBundle\.generated\.ts$/u] } } } }),
    async resolveId(id: string, importer?: string) {
        if (!id.includes('.generated')) return null;
        const name = withoutExtension(id);
        for (const [file, script] of files) {
            if (basename(withoutExtension(file)) !== basename(name)) continue;
            const found = name.startsWith('@/') ? withoutExtension(file).endsWith(name.slice(1))
                : resolve(importer ? dirname(importer) : repoRoot, name) === withoutExtension(file);
            if (!found) continue;
            if (!existsSync(file)) {
                if (!running.has(script)) running.set(script, promisify(execFile)(process.execPath, [resolve(repoRoot, script)], { cwd: repoRoot }));
                await running.get(script);
            }
            return file;
        }
        return null;
    },
};
