// @happier-test-preparation source
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
} from '@happier-dev/protocol/plugins/ui';
import { generateBundledPluginUiArtifacts } from '../generateBundledPluginUiArtifacts.mjs';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const uiRoot = join(repoRoot, 'apps/ui');
const srcRoot = join(uiRoot, 'sources');

const WEB_RESOLVE_EXTS = ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'];
const STATIC_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const STATIC_REQUIRE_RE = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;

function resolveLocalModule(fromFile, specifier) {
    let base;
    if (specifier.startsWith('@/')) base = join(srcRoot, specifier.slice(2));
    else if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
    else return null;

    if (existsSync(base) && statSync(base).isFile()) return base;
    for (const ext of WEB_RESOLVE_EXTS) {
        if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
    }
    if (existsSync(base) && statSync(base).isDirectory()) {
        for (const ext of WEB_RESOLVE_EXTS) {
            const idx = join(base, `index${ext}`);
            if (existsSync(idx) && statSync(idx).isFile()) return idx;
        }
    }
    return null;
}

function collectColdBootStaticGraph() {
    const seeds = [
        join(uiRoot, 'index.ts'),
        join(srcRoot, 'app/_layout.tsx'),
        join(srcRoot, 'app/(app)/_layout.tsx'),
        join(srcRoot, 'app/(app)/index.tsx'),
    ].filter((file) => existsSync(file));

    const parent = new Map();
    const externalImporters = new Map();
    for (const seed of seeds) parent.set(seed, null);
    const queue = [...seeds];

    for (let i = 0; i < queue.length; i += 1) {
        const current = queue[i];
        // Dev-only Tauri MCP bridge is eliminated by Metro prod DCE.
        if (current.endsWith('installTauriMcpWebviewDriverScripts.ts')) continue;
        // Never traverse into prebuilt asset bundles.
        if (current.endsWith('.bundle')) continue;
        let text;
        try {
            text = readFileSync(current, 'utf8');
        } catch {
            continue;
        }
        const specs = [
            ...[...text.matchAll(STATIC_IMPORT_RE)].map((match) => match[1]),
            ...[...text.matchAll(STATIC_REQUIRE_RE)].map((match) => match[1]),
        ];
        for (const spec of specs) {
            const resolved = resolveLocalModule(current, spec);
            if (!resolved) {
                if (!externalImporters.has(spec)) externalImporters.set(spec, []);
                externalImporters.get(spec).push(current);
                continue;
            }
            if (!parent.has(resolved)) {
                parent.set(resolved, current);
                queue.push(resolved);
            }
        }
    }

    const formatChain = (target) => {
        if (!parent.has(target)) return null;
        const chain = [];
        let cursor = target;
        while (cursor) {
            chain.push(relative(repoRoot, cursor));
            cursor = parent.get(cursor);
        }
        return chain.reverse().join(' -> ');
    };

    return { reachable: parent, externalImporters, formatChain };
}

test('generatedBundledPluginUiArtifacts is not statically reachable from Web/Tauri cold-boot entry', () => {
    const { formatChain } = collectColdBootStaticGraph();
    const candidates = [
        join(srcRoot, 'sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js'),
        join(srcRoot, 'sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.d.ts'),
    ];
    for (const target of candidates) {
        const chain = formatChain(target);
        assert.equal(
            chain,
            null,
            `generatedBundledPluginUiArtifacts must stay off the static cold-boot entry graph; reached via:\n${chain}`,
        );
    }
});

test('yaml is not statically reachable from Web/Tauri cold-boot entry', () => {
    const { externalImporters, formatChain } = collectColdBootStaticGraph();
    const importers = externalImporters.get('yaml') ?? [];
    assert.deepEqual(
        importers.map((importer) => formatChain(importer)),
        [],
        'yaml must stay off the static cold-boot entry graph',
    );
});

test('generated inventory externalizes brand marks into lazy .bundle assets and performs zero eager asset requires', async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-w7i-brand-split-'));
    try {
        const pluginRoot = join(fixtureRoot, 'packages/plugins/fixture');
        const artifactRoot = join(pluginRoot, 'dist/happier-plugin-ui');
        const brandBytes = new Uint8Array(await readFile(join(repoRoot, 'packages/plugins/inspector/assets/brand.png')));
        const entryBytes = new TextEncoder().encode('module.exports = { ok: true };\n');
        const entryRelativePath = 'react-native/fixture-card/entry.cjs.bundle';
        const entryDigest = computePluginUiArtifactSha256DigestV1(entryBytes);
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await mkdir(join(pluginRoot, 'assets'), { recursive: true });
        await mkdir(join(artifactRoot, 'react-native/fixture-card'), { recursive: true });
        await mkdir(join(fixtureRoot, 'apps/ui'), { recursive: true });
        await mkdir(join(fixtureRoot, 'apps/cli'), { recursive: true });
        await writeFile(join(pluginRoot, 'assets/brand.png'), brandBytes);
        await writeFile(join(artifactRoot, entryRelativePath), entryBytes);
        await writeFile(join(artifactRoot, 'ui-artifacts.json'), JSON.stringify({
            version: 2,
            entries: [{
                artifactId: 'fixture-card',
                tier: 'reactNative',
                entry: entryRelativePath,
                digest: computePluginUiArtifactSha256DigestV1(new TextEncoder().encode(`${entryRelativePath}\0${entryBytes.byteLength}\0`)),
                files: [{ relativePath: entryRelativePath, digest: entryDigest, byteSize: entryBytes.byteLength }],
                builtWith: { bundler: 'esbuild', version: '0.27.2' },
                executable: { exports: ['activate'] },
                hostUiApiRange: '^1.0.0',
            }],
        }));
        const graphDigest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entryRelativePath, bytes: entryBytes }]);
        await writeFile(join(artifactRoot, 'ui-artifacts.json'), JSON.stringify({
            version: 2,
            entries: [{
                artifactId: 'fixture-card',
                tier: 'reactNative',
                entry: entryRelativePath,
                digest: graphDigest,
                files: [{ relativePath: entryRelativePath, digest: entryDigest, byteSize: entryBytes.byteLength }],
                builtWith: { bundler: 'esbuild', version: '0.27.2' },
                executable: { exports: ['activate'] },
                hostUiApiRange: '^1.0.0',
            }],
        }));
        await writeFile(join(fixtureRoot, 'apps/ui/package.json'), JSON.stringify({
            dependencies: { '@happier-dev/plugins-fixture': '0.0.0' },
        }));
        await writeFile(join(fixtureRoot, 'apps/cli/package.json'), JSON.stringify({
            bundledDependencies: ['@happier-dev/plugins-fixture'],
        }));
        await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
            name: '@happier-dev/plugins-fixture',
            version: '0.0.0',
        }));
        await writeFile(join(pluginRoot, '.happier-plugin/plugin.json'), JSON.stringify({
            schemaVersion: 2,
            id: 'happier.fixture',
            version: '0.0.0',
            displayName: 'Fixture',
            runtime: { apiVersion: 1 },
            brand: { iconResourceId: 'brand-icon', monochrome: true },
            contributes: {
                resources: [{ id: 'brand-icon', kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' }],
                ui: {
                    renderers: [{ id: 'fixture', kind: 'reactNative', artifact: 'fixture-card' }],
                    views: [{ id: 'fixture', container: 'appPage', target: { kind: 'app' }, renderer: 'fixture', title: 'Fixture' }],
                },
            },
        }));

        const result = await generateBundledPluginUiArtifacts({ repoRoot: fixtureRoot, publicationMode: 'artifact' });
        const output = await readFile(result.outputPath, 'utf8');

        assert.doesNotMatch(output, /decodeBase64\(/, 'generated inventory must not inline base64 PNG payloads');
        assert.doesNotMatch(output, /bytes:\s*Uint8Array\.from/, 'generated inventory must not inline numeric byte arrays');
        assert.doesNotMatch(
            output,
            /^const BUNDLED_PLUGIN_UI_APP_ASSET_\d+ = require\(/m,
            'generated inventory must wrap every asset require in a lazy thunk',
        );

        const eagerRequires = [];
        const evaluated = runInNewContext(
            `${output
                .replace(/^import \{[^}]+\} from .+;$/gm, '')
                .replaceAll('export const ', 'const ')}\n({ BUNDLED_PLUGIN_BRAND_MARKS, BUNDLED_PLUGIN_UI_APP_ARTIFACTS })`,
            {
                require: (specifier) => {
                    eagerRequires.push(specifier);
                    return specifier;
                },
                readBundledPluginUiAppArtifactAssetBytes: async (assetPath) => new Uint8Array(await readFile(assetPath)),
                readBundledPluginUiDeclarationAsset: async () => ({}),
                readBundledPluginUiTargetedDeclarationAsset: async () => ({}),
                Uint8Array,
            },
        );

        assert.deepEqual(eagerRequires, [], 'evaluating generated inventory must trigger 0 eager asset requires');
        assert.equal(evaluated.BUNDLED_PLUGIN_BRAND_MARKS.length, 1);
        const [mark] = evaluated.BUNDLED_PLUGIN_BRAND_MARKS;
        assert.equal(mark.bytes, undefined, 'brand mark must not pin raw Uint8Array bytes eagerly on module load');
        assert.equal(typeof mark.loadBytes, 'function', 'brand mark must expose demand-loaded loadBytes()');

        const loadedBytes = await mark.loadBytes();
        assert.equal(eagerRequires.length, 1, 'calling loadBytes() registers exactly the requested brand asset');
        assert.deepEqual(loadedBytes, brandBytes);
        assert.equal(computePluginUiArtifactSha256DigestV1(loadedBytes), mark.digest);

        const artifactAsset = evaluated.BUNDLED_PLUGIN_UI_APP_ARTIFACTS[0].files[0].asset;
        assert.ok(artifactAsset.endsWith(entryRelativePath));
        assert.equal(eagerRequires.length, 2, 'accessing artifact .asset lazily registers that asset');
    } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
    }
});
