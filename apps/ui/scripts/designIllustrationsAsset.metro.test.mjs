import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(uiRoot, '../..');
const sourceIllustrationsPath = join(repoRoot, 'packages/plugins/design/src/registry/illustrations.json');

test('appRegistrySources ships design illustrations as a packaged .json.bundle asset on ios and resolves cleanly on web', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-illustrations-metro-'));
    let server;
    try {
        const { generateDesignIllustrationsAsset } = await import('./generateDesignIllustrationsAsset.mjs');
        const { assetPaths } = await generateDesignIllustrationsAsset({ uiPackageDir: uiRoot });
        assert.equal(assetPaths.length, 1);
        const expected = JSON.stringify(JSON.parse(await readFile(sourceIllustrationsPath, 'utf8')));
        assert.equal(await readFile(assetPaths[0], 'utf8'), expected);

        // Metro resolves platform extensions (.native.ts) on imports, not literal entryFile paths.
        const probeEntry = join(scratch, 'entry.ts');
        const loaderRelative = relative(scratch, join(uiRoot, 'sources/registries/readDesignIllustrationsCatalog')).replaceAll('\\', '/');
        await writeFile(probeEntry, `export { readDesignIllustrationsCatalogText } from ${JSON.stringify(loaderRelative)};\n`);

        const config = await require('metro').loadConfig({ cwd: uiRoot, config: join(uiRoot, 'metro.config.js') });
        config.maxWorkers = 2;
        config.watchFolders = [...(config.watchFolders ?? []), scratch];
        config.cacheStores = [new (require('metro-cache').FileStore)({ root: join(scratch, 'transforms') })];
        config.fileMapCacheDirectory = join(scratch, 'filemap');
        await mkdir(config.fileMapCacheDirectory, { recursive: true });
        config.reporter = { update() {} };
        const Server = require('metro/private/Server').default;
        server = new Server(config, { watch: false });

        const registrySource = await readFile(join(uiRoot, 'sources/registries/appRegistrySources.ts'), 'utf8');
        assert.equal(registrySource.includes('illustrations.json'), false, 'appRegistrySources must not import illustrations.json directly');
        assert.ok(registrySource.includes('readDesignIllustrationsCatalogText'), 'appRegistrySources must use the platform-split illustrations loader');

        for (const platform of ['ios', 'web']) {
            const result = await server.build({
                ...Server.DEFAULT_BUNDLE_OPTIONS,
                entryFile: probeEntry,
                platform,
                dev: false,
                minify: false,
                lazy: false,
            });
            const graph = [...server.getBundler().getDeltaBundler()._deltaCalculators.keys()].at(-1);
            const paths = [...graph.dependencies.keys()].map(p => p.replaceAll('\\', '/'));
            const jsonModules = paths.filter(p => p.endsWith('/illustrations.json'));
            const bundleAssets = paths.filter(p => p.includes('/illustrations/') && p.endsWith('.json.bundle'));
            const generatedImports = paths.filter(p => p.endsWith('/designIllustrationsAsset.generated.js'));
            console.log(JSON.stringify({
                platform,
                modules: paths.length,
                bytes: Buffer.byteLength(result.code),
                jsonModules: jsonModules.length,
                bundleAssets: bundleAssets.length,
                generatedImports: generatedImports.length,
            }));
            if (platform === 'ios') {
                assert.equal(jsonModules.length, 0, 'ios must not inline illustrations.json into JS');
                assert.equal(bundleAssets.length, 1, 'ios must reference packaged illustrations .json.bundle asset');
            } else {
                assert.equal(generatedImports.length, 0, 'web uses dynamic chunk import and must not require git-ignored designIllustrationsAsset.generated');
            }
        }
    } finally {
        if (server) await server.end();
        await rm(scratch, { recursive: true, force: true });
    }
});
