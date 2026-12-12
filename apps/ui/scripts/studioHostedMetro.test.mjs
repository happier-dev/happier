// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

import { createTempFixture } from '../../stack/scripts/testkit/core/temp_fixture.mjs';
import { inspectMetroInstalledDependencies } from './inspectMetroInstalledDependencies.mjs';

const require = createRequire(import.meta.url);
const uiRoot = dirname(import.meta.dirname);
const workspaceRoot = join(uiRoot, '../..');
const Metro = require('metro/private/Server').default;
const run = promisify(execFile);

async function buildDesignArtifact(fixture) {
    // Load the authored manifest with the source runner. Keep its TS hooks out
    // of Metro and Expo's separate Node host, as in a real source export.
    const bundlePath = fixture.path('studio.json');
    await run(process.execPath, [
        '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
        '--input-type=module', '-e', `
            import assert from 'node:assert/strict';
            import { readFile, writeFile } from 'node:fs/promises';
            import { join } from 'node:path';
            import { PLUGIN_MANIFEST } from './packages/plugins/design/src/manifest.ts';
            import { buildUniversalPluginUiArtifacts } from './packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts.ts';
            import { createHostedWebAssetNativePolicyTableV1, deriveGeneratedHostedWebAssetPolicyV1 } from '@happier-dev/protocol/plugins/ui';
            const [manifestPath, outputDir, bundlePath] = process.argv.slice(1);
            await writeFile(manifestPath, JSON.stringify(PLUGIN_MANIFEST));
            const { artifactsRoot, manifest } = await buildUniversalPluginUiArtifacts('./packages/plugins/design', manifestPath, {
                outputDir, exportConditions: ['happier-source', 'import', 'default'],
            });
            const studio = manifest.entries.find(entry => entry.artifactId === 'design-page' && entry.tier === 'hostedWeb');
            assert.ok(studio);
            const policy = deriveGeneratedHostedWebAssetPolicyV1(studio);
            assert.ok(policy);
            const result = createHostedWebAssetNativePolicyTableV1({ ...policy, requestPath: '/' });
            assert.ok(result.ok);
            const routes = new Map(result.table.routes.flatMap(({ outcome }) => outcome.kind === 'content'
                ? [[outcome.resourceId, outcome.contentType.split(';', 1)[0].trim()]] : []));
            const files = Object.fromEntries(await Promise.all(result.resourceBindings.map(async ({ relativePath, resourceId }) => [
                relativePath.slice(policy.assetRootId.length + 1), {
                    mime: routes.get(resourceId),
                    contentBase64: (await readFile(join(artifactsRoot, relativePath))).toString('base64'),
                },
            ])));
            await writeFile(bundlePath, JSON.stringify({
                v: 1, entrypoint: policy.entryPath.slice(policy.assetRootId.length + 1), files,
            }));
        `, fixture.path('design.json'), fixture.path('artifacts'), bundlePath,
    ], { cwd: workspaceRoot });
    return readFile(bundlePath);
}

async function createNarrowMetro(fixture, expoEntry = false) {
    process.env.CI = '1';
    process.env.HAPPIER_UI_METRO_NARROW_WATCH_FOLDERS = '1';
    process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
    let metro;
    let config;
    let bundleOptions;
    if (expoEntry) {
        const expo = createRequire(require.resolve('expo/package.json'));
        const cli = createRequire(expo.resolve('@expo/cli/package.json'));
        const { getConfig } = cli('@expo/config');
        const { loadMetroConfigAsync } = cli('./build/src/start/server/metro/instantiateMetro.js');
        const { getMetroDirectBundleOptionsForExpoConfig } = cli('./build/src/start/server/middleware/metroOptions.js');
        const { exp } = getConfig(uiRoot, { skipSDKVersionRequirement: true });
        ({ config } = await loadMetroConfigAsync(uiRoot, { maxWorkers: 2 }, {
            exp, isExporting: false, getMetroBundler: () => metro.getBundler().getBundler(),
        }));
        bundleOptions = getMetroDirectBundleOptionsForExpoConfig(uiRoot, exp, {
            platform: 'web', mode: 'development', mainModuleName: 'index.ts',
        });
    } else {
        config = await require('metro').loadConfig({ cwd: uiRoot, config: join(uiRoot, 'metro.config.js') });
        config.serializer.customSerializer = null;
    }
    config.watchFolders.push(fixture.root);
    config.maxWorkers = 2;
    config.reporter = { update() {} };
    config.cacheStores = [new (require('metro-cache').FileStore)({ root: fixture.path('transforms') })];
    config.fileMapCacheDirectory = fixture.path('filemap');
    await mkdir(config.fileMapCacheDirectory, { recursive: true });
    metro = new Metro(config, { watch: false });
    if (expoEntry) config.server.enhanceMiddleware((_request, _response, next) => next(), metro);
    return { metro, bundleOptions };
}

test('narrow Expo Metro opens the built Design Studio through the hosted HTML loader', async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-studio-hosted-metro-' });
    const artifact = await buildDesignArtifact(fixture);

    const entryFile = fixture.path('entry.js');
    const loader = join(uiRoot, 'sources/components/plugins/hostedWeb/buildHostedHtmlDocument');
    await writeFile(entryFile, `
        import { buildHostedHtmlDocument } from ${JSON.stringify(loader)};
        (async () => {
            try {
                const artifact = await (await fetch('/studio.json')).json();
                const html = await buildHostedHtmlDocument(artifact, undefined, {
                    pluginAuthored: true, generatedArtifactNonce: 'studio-regression',
                });
                const frame = document.createElement('iframe');
                frame.id = 'studio';
                frame.sandbox = 'allow-scripts';
                frame.srcdoc = html;
                document.body.append(frame);
            } catch (error) {
                document.querySelector('#loader-error').textContent = [error.stack, JSON.stringify(error.issues)].filter(Boolean).join('\\n');
            }
        })();
    `);

    const { metro } = await createNarrowMetro(fixture);
    let code;
    try {
        ({ code } = await metro.build({ ...Metro.DEFAULT_BUNDLE_OPTIONS, entryFile, platform: 'web', dev: true, minify: false, lazy: false }));
    } finally {
        await metro.end();
    }

    const server = createServer((request, response) => {
        switch (request.url) {
            case '/':
                response.writeHead(200, { 'Content-Type': 'text/html' });
                response.end('<!doctype html><output id="loader-error"></output><script src="/metro.js"></script>');
                break;
            case '/metro.js':
                response.writeHead(200, { 'Content-Type': 'text/javascript' });
                response.end(code);
                break;
            case '/studio.json':
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(artifact);
                break;
            default:
                response.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const browser = await chromium.launch({
        executablePath: process.env.HAPPIER_TEST_CHROMIUM_PATH,
        env: { ...process.env, TMPDIR: '/tmp' },
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => document.querySelector('#studio') || document.querySelector('#loader-error').textContent);
    assert.equal(await page.locator('#loader-error').textContent(), '');
    const guest = page.frameLocator('#studio');
    assert.equal(await guest.locator('title').textContent(), 'Design');
    // The guest has no authenticated bridge in this harness. Its own refusal
    // proves that the Studio module survived rewriting and ran in the frame.
    const alert = guest.locator('#status[role="alert"]');
    await alert.waitFor();
    assert.match(await alert.textContent(), /outside a Happier hosted-web surface/);
});

test('the application Metro graph honors installed private dependency versions', async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-app-metro-nearest-' });
    const { metro, bundleOptions } = await createNarrowMetro(fixture, true);
    t.after(() => metro.end());
    const splitBundleOptions = require('metro/private/lib/splitBundleOptions').default;
    const { transformOptions, resolverOptions } = splitBundleOptions({
        ...Metro.DEFAULT_BUNDLE_OPTIONS, ...bundleOptions,
    });
    const graph = await metro.getBundler().buildGraphForEntries([join(uiRoot, 'index.ts')], transformOptions, resolverOptions);
    const { privateDependencies } = inspectMetroInstalledDependencies(graph);
    assert.ok(privateDependencies.length > 0, 'the application graph exercises installed private dependencies');
    const mismatches = privateDependencies.flatMap(({ importer, dependency, nearest, selected }) =>
        nearest.path === selected.path ? [] : [
            `${importer.name}@${importer.version} → ${dependency}: expected ${nearest.version} at ${nearest.path}, selected ${selected.version} at ${selected.path}`,
        ],
    );
    assert.deepEqual(mismatches.sort(), []);
});
