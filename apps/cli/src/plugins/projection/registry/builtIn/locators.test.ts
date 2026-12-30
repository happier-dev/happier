import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { digestBuildInputRecordManifest, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '@happier-dev/cli-common/packageBuildOutputTargets';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiArtifactsManifestV2 } from '@happier-dev/protocol/plugins/ui';
import { createBundledPluginPublicationFailure } from '../../../../../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';
import { buildResourcesById } from '@/plugins/projection/registry/projection/v2';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectBundledPluginCatalogEntries } from '@/plugins/projection/catalog/installed';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import * as protocolIngestion from '@happier-dev/protocol/plugins/manifest/ingest';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { readPluginManifest } from '@/plugins/manifest/read';
import { resolvePackagedBundledActivationPaths } from '@/plugins/runtime/bundledActivationSource';

import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../sources/generatedBundledPluginManifests';
import { renderBundledDeclarationAsset } from './declarationAssets';
import {
    loadBundledPluginLocatorResult,
    loadBundledPluginLocators,
    readCurrentBundledPluginPublicationFailures,
    projectManagedRuntimePublicationManifest,
    readBundledPluginManifest,
    type BundledPluginLocator,
} from './locators';

function locator(
    overrides: Partial<BundledPluginLocator & Readonly<{ manifest: unknown }>> = {},
): BundledPluginLocator & Readonly<{ manifest: unknown }> {
    return {
        pluginId: 'happier.provider.fixture',
        manifest: {
            schemaVersion: 2,
            id: 'happier.provider.fixture',
            version: '1.0.0',
            displayName: 'Fixture',
            engines: createPluginManifestV2Fixture().engines, runtime: { apiVersion: 1 },
            hostAccess: { required: [], optional: [] },
            contributes: {},
        },
        manifestPath: 'bundled:happier.provider.fixture',
        daemonEntryPath: null,
        sourceSpec: {
            kind: 'bundled',
            locator: '@happier-dev/plugins-fixture',
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
        },
        ...overrides,
    };
}

async function compileLocatorsForLayout(repoRoot: string, output: string): Promise<void> {
    await build({
        absWorkingDir: join(repoRoot, 'apps', 'cli'),
        entryPoints: [fileURLToPath(new URL('./locators.ts', import.meta.url))],
        outdir: dirname(output),
        outExtension: { '.js': '.mjs' },
        splitting: true,
        bundle: true,
        platform: 'node',
        format: 'esm',
        packages: 'external',
        plugins: [{
            name: 'defer-plugin-activation',
            setup(build) {
                // Location and admission are synchronous. Leave the unrelated
                // lazy activation graph to the plugin runtime.
                build.onResolve({ filter: /.*/ }, ({ kind, path }) => kind === 'dynamic-import' ? { path, external: true } : undefined);
            },
        }],
        tsconfig: 'tsconfig.json',
    });
}

async function importCompiledLocators(root: string, entry: string): Promise<typeof import('./locators')> {
    const loader = join(root, 'native-import.cjs');
    writeFileSync(loader, 'module.exports = (specifier) => import(specifier);');
    return createRequire(import.meta.url)(loader)(pathToFileURL(entry).href);
}

describe('bundled plugin locators', () => {
    it('consumes build-admitted files without runtime admission while inline and foreign files still admit', async () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-build-admitted-bundled-'));
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        const bundled = locator({ daemonEntryPath: '@happier-dev/plugins-fixture',
            manifest: createPluginManifestV2Fixture({ id: 'happier.provider.fixture', entrypoints: { daemon: './daemon.js' } }) });
        // The build publisher serializes this admission owner's successful result.
        const built = ingestCanonicalPluginManifest(bundled.manifest, {
            manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource',
        });
        expect(built.ok).toBe(true);
        if (!built.ok) throw new Error('Invalid build fixture');
        const admissions = vi.spyOn(protocolIngestion, 'ingestPluginManifestV2');
        try {
            writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }));
            writeFileSync(join(root, 'bundled.json'), renderBundledDeclarationAsset(JSON.stringify(built.manifest)));
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            const { manifest: _inline, ...metadata } = bundled;
            const result = loadBundledPluginLocatorResult([{ ...metadata, manifestRelativePath: 'bundled.json' }]);
            expect(result.pluginFailures).toEqual([]);
            expect(result.loadedPlugins[0]?.manifest).toEqual(built.manifest);
            expect(admissions.mock.calls).toHaveLength(0);
            const activation = resolvePackagedBundledActivationPaths({ runtimeRoot: root,
                activationTargets: [bundled], metadata: [{ pluginId: bundled.pluginId, packageName: bundled.sourceSpec.locator }],
                locators: [{ ...metadata, manifestRelativePath: 'bundled.json' }],
            });
            expect(activation.entryPathsByPackageName.get(bundled.sourceSpec.locator)).toBe(
                join(root, 'node_modules', '@happier-dev', 'plugins-fixture', 'daemon.js'));
            expect(admissions.mock.calls).toHaveLength(0);

            expect(loadBundledPluginLocatorResult([bundled]).loadedPlugins).toHaveLength(1);
            expect(admissions.mock.calls).toHaveLength(1);
            const overridden = loadBundledPluginLocatorResult([{ ...bundled, manifestRelativePath: 'bundled.json' }]);
            expect(overridden.pluginFailures).toEqual([]);
            expect(overridden.loadedPlugins[0]?.manifest).toEqual(built.manifest);
            expect(admissions.mock.calls).toHaveLength(2);
            const invalid = loadBundledPluginLocatorResult([{ ...bundled, manifestRelativePath: 'bundled.json',
                manifest: { ...built.manifest, unknownRestriction: true } }]);
            expect(invalid.loadedPlugins).toHaveLength(0);
            expect(invalid.pluginFailures).toHaveLength(1);
            expect(admissions.mock.calls).toHaveLength(3);

            const manifestPath = join(root, 'foreign.json');
            for (const sourceProvenance of ['localSource', 'registryCustodied'] as const) {
                writeFileSync(manifestPath, JSON.stringify(createPluginManifestV2Fixture({ entrypoints: {} })));
                expect((await readPluginManifest({ manifestPath, sourceProvenance })).ok).toBe(true);
                writeFileSync(manifestPath, JSON.stringify(createPluginManifestV2Fixture({ unknownRestriction: true })));
                expect((await readPluginManifest({ manifestPath, sourceProvenance })).ok).toBe(false);
            }
            expect(admissions.mock.calls).toHaveLength(7);
            console.info('bundled-runtime-admission-cost', JSON.stringify({ bundled: 0, inline: 3, installedAndDev: 4 }));
        } finally {
            admissions.mockRestore();
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
        }
    });
    it('withdraws invalid Settings while preserving an admitted sibling', () => {
        const bundled = locator();
        const result = loadBundledPluginLocatorResult([{ ...bundled, manifest: createPluginManifestV2Fixture({
            id: bundled.pluginId, entrypoints: {}, contributes: { settings: [{ id: 'preferences', title: 'Preferences', scope: 'daemon',
                target: { kind: 'plugin' }, fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: 'true' }] },
                { id: 'healthy', title: 'Healthy', scope: 'daemon', target: { kind: 'plugin' },
                    fields: [{ id: 'healthyEnabled', title: 'Enabled', schema: { type: 'boolean' }, default: true }] }] },
        }) }]);
        expect(result.pluginFailures).toEqual([]);
        expect(result.loadedPlugins.map(plugin => plugin.pluginId)).toEqual([bundled.pluginId]);
        expect(result.loadedPlugins[0]?.manifest.contributes.settings.map(group => group.id)).toEqual(['healthy']);
        expect(result.loadedPlugins[0]?.admissionDiagnostics).toEqual(expect.arrayContaining([
            expect.objectContaining({ code: 'plugin_contribution_skipped',
                contribution: { pluginId: bundled.pluginId, localId: 'preferences' } }),
        ]));
    });
    it('admits a requested file declaration and isolates an invalid optional manifest', () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-lazy-bundled-declaration-'));
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        const parseObservation = vi.spyOn(JSON, 'parse');
        try {
            writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }));
            const built = ingestCanonicalPluginManifest(readBundledPluginManifest(locator()), {
                manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource',
            });
            expect(built.ok).toBe(true);
            if (!built.ok) throw new Error('Invalid build fixture');
            const declaration = renderBundledDeclarationAsset(JSON.stringify(built.manifest));
            // The second line is the indexed declaration header, followed by its separator.
            const declarationJson = declaration.split('\n')[1]?.replace(/,$/u, '');
            writeFileSync(join(root, 'manifest.json'), declaration);
            // Native executable identity selects the physical runtime asset root.
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            const { manifest: _inline, ...metadata } = locator();
            const fileLocator = { ...metadata, manifestRelativePath: 'manifest.json' };
            // Observe the real JSON decoder: file ingress must not decode,
            // normalize and serialize the whole declaration before admission.
            expect(loadBundledPluginLocators([fileLocator])[0]?.manifest.id).toBe(metadata.pluginId);
            expect(parseObservation.mock.calls.filter(([input]) => input === declarationJson)).toHaveLength(1);
            parseObservation.mockRestore();
            writeFileSync(join(root, 'manifest.json'), renderBundledDeclarationAsset(JSON.stringify({ ...built.manifest, displayName: 'Updated fixture' })));
            expect(loadBundledPluginLocators([fileLocator])[0]?.manifest.displayName).toBe('Updated fixture');
            writeFileSync(join(root, 'manifest.json'), '{invalid');
            const healthyPluginId = 'happier.provider.healthy';
            const healthy = ingestCanonicalPluginManifest(createPluginManifestV2Fixture({
                id: healthyPluginId, entrypoints: {}, contributes: {},
            }), { manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource' });
            expect(healthy.ok).toBe(true);
            if (!healthy.ok) throw new Error('Invalid healthy build fixture');
            writeFileSync(join(root, 'healthy.json'), renderBundledDeclarationAsset(JSON.stringify(healthy.manifest)));
            const healthyLocator = { ...fileLocator, pluginId: healthyPluginId,
                manifestRelativePath: 'healthy.json', manifestPath: `bundled:${healthyPluginId}`,
                sourceSpec: { ...fileLocator.sourceSpec, locator: '@happier-dev/plugins-healthy' } };
            const failed = loadBundledPluginLocatorResult([fileLocator, healthyLocator]);
            expect(failed.loadedPlugins.map(plugin => plugin.pluginId)).toEqual([healthyPluginId]);
            expect(failed.pluginFailures).toEqual([expect.objectContaining({
                pluginId: metadata.pluginId, diagnostic: expect.objectContaining({ code: 'plugin_manifest_invalid' }),
            })]);
        } finally {
            parseObservation.mockRestore();
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
        }
    });
    it('admits source-bundle graphs without an inherited CLI root hint instead of a stale dependency copy', async () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-frozen-source-catalog-'));
        const projectRoot = join(root, 'apps', 'cli');
        const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
        const previousRoot = process.env.HAPPIER_STACK_CLI_ROOT_DIR;
        try {
            mkdirSync(join(projectRoot, 'src/chunks'), { recursive: true });
            writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', type: 'module' }));
            cpSync(join(repoRoot, 'apps/cli/assets/bundled-plugin-manifests'), join(projectRoot, 'assets/bundled-plugin-manifests'), { recursive: true });
            const failurePath = join(projectRoot, '.project/tmp/bundled-plugin-publication/failures.json');
            mkdirSync(dirname(failurePath), { recursive: true });
            writeFileSync(failurePath, JSON.stringify([{
                packageName: '@happier-dev/plugins-inspector', pluginId: 'happier.inspector',
                diagnostic: { code: 'plugin_manifest_invalid', message: 'Captured source declaration is invalid' },
            }]));
            symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
            await compileLocatorsForLayout(repoRoot, join(projectRoot, 'src/chunks', 'locators.mjs'));
            // Stack remote source commands disable the ambient CLI root hint.
            // The executing src module still owns its adjacent published graph.
            delete process.env.HAPPIER_STACK_CLI_ROOT_DIR;
            const compiled = await importCompiledLocators(root, join(projectRoot, 'src/chunks', 'locators.mjs'));
            const loaded = compiled.loadCurrentBundledPluginLocatorResult();
            expect(loaded.pluginFailures).toEqual(expect.arrayContaining([expect.objectContaining({
                pluginId: 'happier.inspector', diagnostic: { code: 'plugin_manifest_invalid', message: 'Captured source declaration is invalid' },
            })]));
            expect(loaded.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.inspector')).toBe(false);
            expect(loaded.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.agent.codex')).toBe(true);
            const retainedPluginRoot = join(root, 'packages/plugins/fixture');
            mkdirSync(join(retainedPluginRoot, 'dist/happier-plugin-ui'), { recursive: true });
            writeFileSync(join(retainedPluginRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/plugins-fixture' }));
            // A copied dependency can predate the published authentication graph.
            const linkedPluginRoot = join(projectRoot, 'node_modules/@happier-dev/plugins-fixture');
            mkdirSync(join(linkedPluginRoot, 'dist/happier-plugin-ui'), { recursive: true });
            writeFileSync(join(linkedPluginRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/plugins-fixture' }));
            writeFileSync(join(linkedPluginRoot, 'dist/happier-plugin-ui/ui-artifacts.json'), JSON.stringify({ version: 2, entries: [] }));
            // Declaration custody needs the real host package root even when
            // this package contributes no executable UI graph.
            const [declarationOnly] = compiled.loadBundledPluginLocators([locator()]);
            expect(declarationOnly?.pluginRootPath).toBe(retainedPluginRoot);
            expect(declarationOnly?.generatedUiArtifactsManifest).toBeUndefined();
            const graph = { version: 2, entries: [{ artifactId: 'panel', tier: 'reactNative',
                entry: 'react-native/panel/entry.cjs.bundle', files: [{ relativePath: 'react-native/panel/entry.cjs.bundle',
                    digest: `sha256:${'1'.repeat(64)}`, byteSize: 12 }], digest: `sha256:${'2'.repeat(64)}`,
                builtWith: { bundler: 'esbuild', version: '0.25.0' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' }] } satisfies PluginUiArtifactsManifestV2;
            writeFileSync(join(retainedPluginRoot, 'dist/happier-plugin-ui/ui-artifacts.json'), JSON.stringify(graph));
            const [retained] = compiled.loadBundledPluginLocators([locator()]);
            expect(retained?.pluginRootPath).toBe(retainedPluginRoot);
            expect(retained?.generatedUiArtifactsManifest).toEqual(graph);

            const resource = { id: 'target-options', source: 'dynamic' as const, type: 'config' as const, scope: 'global' as const,
                execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } };
            const fixture = locator();
            const source = createPluginManifestV2Fixture({ id: fixture.pluginId, entrypoints: {}, contributes: { resources: [{
                id: resource.id, source: resource.source, kind: resource.type, scope: resource.scope,
                execution: resource.execution, contentType: 'application/json',
            }] } });
            const recordPath = join(retainedPluginRoot, 'dist/happier-plugin-ui', WORKSPACE_PACKAGE_BUILD_INPUT_RECORD);
            const raw = JSON.stringify({ version: 2, manifest: source, manifestDigest: digestBuildInputRecordManifest(source) });
            writeFileSync(recordPath, raw);
            const parse = vi.spyOn(JSON, 'parse');
            try {
                const loaded = compiled.loadBundledPluginLocators([{ ...fixture, manifest: source }]);
                expect(loaded[0]?.generatedUiArtifactsManifest).toEqual(graph);
                expect(parse.mock.calls.filter(([value]) => value === raw)).toHaveLength(0);
                writeFileSync(recordPath, '{}');
                const registry = createResolvedContributionRegistry({ pluginDeclarations: loaded, resources: [{
                    pluginId: fixture.pluginId, pluginVersion: '1.0.0', definition: { ...resource, kindVersion: 1 },
                    provenance: 'first_party', source: { kind: 'bundled' },
                }] });
                for (let index = 0; index < 2; index += 1) {
                    const projected = buildResourcesById(registry, [])[`${fixture.pluginId}/${resource.id}`];
                    expect(projected?.accountRuntimeDeclared).toBe(true);
                }
                expect(parse.mock.calls.filter(([value]) => value === raw)).toHaveLength(1);
            } finally {
                parse.mockRestore();
            }

            // Missing emitted assets cannot silently borrow a mutable installed
            // package's graph. Both locations are genuine filesystem boundaries.
            writeFileSync(join(linkedPluginRoot, 'dist/happier-plugin-ui/ui-artifacts.json'), JSON.stringify(graph));
            rmSync(retainedPluginRoot, { recursive: true, force: true });
            expect(compiled.loadBundledPluginLocators([locator()])[0]?.generatedUiArtifactsManifest).toBeUndefined();
        } finally {
            if (previousRoot === undefined) delete process.env.HAPPIER_STACK_CLI_ROOT_DIR;
            else process.env.HAPPIER_STACK_CLI_ROOT_DIR = previousRoot;
            rmSync(root, { recursive: true, force: true });
        }
    });
    it('admits distribution failures for compiled modules in a source checkout', async () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-compiled-source-catalog-'));
        const projectRoot = join(root, 'apps', 'cli');
        const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
        try {
            mkdirSync(join(projectRoot, 'src'), { recursive: true });
            writeFileSync(join(projectRoot, 'package.json'), '{}');
            cpSync(join(repoRoot, 'apps/cli/assets/bundled-plugin-manifests'), join(projectRoot, 'assets/bundled-plugin-manifests'), { recursive: true });
            // Installed third-party packages are the Node execution boundary;
            // compile and execute the real current owner and its internal graph.
            symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'),
                process.platform === 'win32' ? 'junction' : 'dir');
            const failurePath = join(projectRoot, '.project', 'tmp', 'bundled-plugin-publication', 'failures.json');
            mkdirSync(dirname(failurePath), { recursive: true });
            writeFileSync(failurePath, JSON.stringify([{
                packageName: '@happier-dev/plugins-inspector', pluginId: 'happier.inspector',
                diagnostic: { code: 'plugin_package_build_failed', message: 'Current distribution preparation failed' },
            }]));
            await compileLocatorsForLayout(repoRoot, join(projectRoot, 'dist', 'locators.mjs'));
            // The emitted module namespace is an actual external loader boundary.
            const compiled = await importCompiledLocators(root, join(projectRoot, 'dist', 'locators.mjs'));
            const loaded = compiled.loadCurrentBundledPluginLocatorResult();
            expect(loaded.pluginFailures).toEqual(expect.arrayContaining([expect.objectContaining({ pluginId: 'happier.inspector' })]));
            expect(loaded.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.inspector')).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('loads current source declarations without a distribution publication inventory', async () => {
        vi.resetModules();
        const { loadCurrentBundledPluginLocatorResult } = await import('./locators');
        const root = mkdtempSync(join(tmpdir(), 'happier-cold-source-catalog-'));
        const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        try {
            // The filesystem/process identity is the boundary. The executing
            // module remains source, and semantic ingestion stays real.
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            writeFileSync(join(root, 'package.json'), '{}');
            cpSync(join(repoRoot, 'apps/cli/assets/bundled-plugin-manifests'), join(root, 'assets/bundled-plugin-manifests'), { recursive: true });
            const loaded = loadCurrentBundledPluginLocatorResult();
            expect(loaded.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.agent.codex')).toBe(true);
            expect(loaded.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.agent.ohmypi')).toBe(true);
            expect(() => readFileSync(join(root, '.project', 'tmp', 'bundled-plugin-publication', 'failures.json'))).toThrow();
        } finally {
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
            vi.resetModules();
        }
    });

    it('retains the process-admitted bundled catalog when publication files change', async () => {
        // This test admits its own process catalog; do not change the admission state
        // used by the existing publication-failure owner tests in this module.
        vi.resetModules();
        const { loadCurrentBundledPluginLocatorResult } = await import('./locators');
        const root = mkdtempSync(join(tmpdir(), 'happier-admitted-bundled-catalog-'));
        const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        try {
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            writeFileSync(join(root, 'package.json'), '{}');
            cpSync(join(repoRoot, 'apps/cli/assets/bundled-plugin-manifests'), join(root, 'assets/bundled-plugin-manifests'), { recursive: true });
            const failurePath = join(root, '.project', 'tmp', 'bundled-plugin-publication', 'failures.json');
            mkdirSync(dirname(failurePath), { recursive: true });
            writeFileSync(failurePath, '[]');
            const admitted = loadCurrentBundledPluginLocatorResult();
            expect(admitted.loadedPlugins.some((plugin) => plugin.pluginId === 'happier.agent.codex')).toBe(true);
            writeFileSync(join(root, 'package.json'), JSON.stringify({ happier: { managedRuntimePublication: { v: 2 } } }));
            // A running binary's imported declarations and publication are one admitted graph;
            // a later file write cannot replace its reference catalog during installed discovery.
            expect(loadCurrentBundledPluginLocatorResult().loadedPlugins).toEqual(admitted.loadedPlugins);
        } finally {
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
        }
    });
    it.each([
        ['cliproxyapi', 'happier.provider.cliproxyapi'],
    ])('projects an isolated %s publication failure as load_error while keeping a healthy sibling', (packageId, pluginId) => {
        const failure = createBundledPluginPublicationFailure({
            repoRoot: '', packageName: `@happier-dev/plugins-${packageId}`, pluginId,
            error: new Error('plugin publication failed'),
        });
        const result = loadBundledPluginLocatorResult([locator()], [failure]);
        expect(projectBundledPluginCatalogEntries(result)).toEqual(expect.arrayContaining([
            expect.objectContaining({
                pluginId,
                enabled: false,
                manifest: null,
                compatibility: expect.objectContaining({ status: 'load_error' }),
                diagnostics: [failure.diagnostic],
            }),
            expect.objectContaining({
                pluginId: 'happier.provider.fixture', enabled: true,
                compatibility: expect.objectContaining({ status: 'compatible' }),
            }),
        ]));
    });
    it('reads ignored publication failures and leaves out any plugin with an unreadable manifest', () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-bundled-failures-'));
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        try {
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            writeFileSync(join(root, 'package.json'), '{}');
            expect(() => readCurrentBundledPluginPublicationFailures()).toThrow(/publication state is unknown/);
            const failurePath = join(root, '.project', 'tmp', 'bundled-plugin-publication', 'failures.json');
            mkdirSync(dirname(failurePath), { recursive: true });
            writeFileSync(failurePath, JSON.stringify([{
                packageName: '@happier-dev/plugins-inspector', pluginId: 'happier.inspector',
                diagnostic: { code: 'plugin_package_build_failed', message: 'broken optional package' },
            }]));
            expect(readCurrentBundledPluginPublicationFailures()).toEqual([
                expect.objectContaining({ pluginId: 'happier.inspector' }),
            ]);
            writeFileSync(failurePath, '[]\n');
            expect(readCurrentBundledPluginPublicationFailures()).toEqual([
                expect.objectContaining({ pluginId: 'happier.inspector' }),
            ]);
            const badManifest = { ...locator(), manifest: { id: 'invalid' } };
            expect(loadBundledPluginLocatorResult([badManifest]).pluginFailures).toHaveLength(1);
            expect(loadBundledPluginLocatorResult([{
                ...badManifest,
                pluginId: 'happier.agent.codex',
                sourceSpec: { ...badManifest.sourceSpec, locator: '@happier-dev/plugins-codex' },
            }, locator()])).toMatchObject({
                pluginFailures: [{ pluginId: 'happier.agent.codex', diagnostic: { code: 'plugin_manifest_invalid' } }],
                loadedPlugins: [{ pluginId: 'happier.provider.fixture' }],
            });
        } finally {
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
        }
    });
    it('reads publication metadata beside the native executable and fails closed on invalid metadata', () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-native-plugin-metadata-'));
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')!;
        try {
            Object.defineProperty(process, 'execPath', { ...execPathDescriptor, value: join(root, 'happier') });
            writeFileSync(join(root, 'package.json'), JSON.stringify({
                happier: { managedRuntimePublication: { v: 2 } },
            }));
            expect(() => loadBundledPluginLocators([locator()])).toThrow(
                /Invalid CLI managed runtime publication metadata/,
            );
            writeFileSync(join(root, 'package.json'), JSON.stringify({
                happier: { managedRuntimePublication: { v: 1, mode: 'complete', unavailableProviderRefs: [] } },
            }));
            expect(loadBundledPluginLocators([locator()])[0]?.pluginId).toBe('happier.provider.fixture');
        } finally {
            Object.defineProperty(process, 'execPath', execPathDescriptor);
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('loads declarative plugins without manufacturing daemon activation targets', () => {
        expect(loadBundledPluginLocators([locator()])).toEqual([
            expect.objectContaining({
                pluginId: 'happier.provider.fixture',
                daemonEntryPath: null,
                sourceSpec: expect.objectContaining({ kind: 'bundled' }),
            }),
        ]);
    });

    it('loads bundled target schemas from the canonical manifest without semantic sidecars', () => {
        const target = definePlugin({
            id: 'happier.provider.fixture',
            version: '1.0.0',
            contributionPoints: {
                providers: defineContributionProtocol({
                    id: 'fixture-provider',
                    version: 1,
                    operations: {
                        connect: {
                            required: true,
                            input: { kind: 'contributorDefined' },
                            resultSchema: defineProtocolObject({}, { policy: 'closed' }),
                            action: { surfaces: ['plugin'], dangerLevel: 'safe' },
                        },
                    },
                }).point(),
            },
        });

        const [loaded] = loadBundledPluginLocators([locator({
            manifest: target.manifest,
        })]);

        expect(Object.getOwnPropertySymbols(target.manifest.contributes.pluginContributionPoints)).toEqual([]);
        expect(loaded?.manifest.contributes.pluginContributionPoints[0]).not.toHaveProperty('semanticCarrier');
        expect(JSON.stringify(loaded?.manifest)).not.toContain('semanticCarrier');
        expect(loaded).not.toHaveProperty('semanticPointRefs');
    });

    it('loads every generated bundled target contribution point as canonical data only', () => {
        const targetLocators = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.filter((candidate) => {
            const manifest = readBundledPluginManifest(candidate) as {
                contributes?: { pluginContributionPoints?: readonly { id: string }[] };
            };
            return (manifest.contributes?.pluginContributionPoints?.length ?? 0) > 0;
        });

        expect(targetLocators.length).toBeGreaterThan(0);

        for (const candidate of targetLocators) {
            const manifest = readBundledPluginManifest(candidate) as {
                contributes: { pluginContributionPoints: readonly { id: string }[] };
            };
            const [loaded] = loadBundledPluginLocators([candidate]);
            const declaredPointIds = new Set(
                manifest.contributes.pluginContributionPoints.map((point) => point.id),
            );
            const loadedPointIds = new Set(
                loaded?.manifest.contributes.pluginContributionPoints.map((point) => point.id) ?? [],
            );

            expect(loadedPointIds, candidate.pluginId).toEqual(declaredPointIds);
            expect(loaded, candidate.pluginId).not.toHaveProperty('semanticPointRefs');
        }
    });

    it('rejects a locator whose daemon binding disagrees with the ingested manifest', () => {
        expect(() => loadBundledPluginLocators([
            locator({ daemonEntryPath: '@happier-dev/plugins-fixture' }),
        ])).toThrow(/daemon locator does not match its manifest entrypoint/);
    });

    it('rejects duplicate plugin owners before projection', () => {
        expect(() => loadBundledPluginLocators([locator(), locator()])).toThrow(
            /Duplicate bundled plugin locator/,
        );
    });

    it('removes only the source-only artifact managed facet while retaining external provider parity', () => {
        const providerLocator = locator({
            manifest: {
                schemaVersion: 2,
                id: 'happier.provider.fixture',
                version: '1.0.0',
                displayName: 'Fixture',
                engines: createPluginManifestV2Fixture().engines, runtime: { apiVersion: 1 },
                hostAccess: { required: [], optional: [] },
                contributes: {
                    providers: [{
                        id: 'fixture',
                        name: 'Fixture provider',
                        kind: 'aggregator',
                        endpointTemplates: [],
                        managedRuntime: { kind: 'managed', endpointTemplateIds: [] },
                    }],
                },
            },
        });
        const key = 'happier.provider.fixture\u0000fixture';
        const unmatched = new Set([key]);
        const projected = projectManagedRuntimePublicationManifest(
            providerLocator,
            new Set([key]),
            unmatched,
        ) as { contributes: { providers: readonly Record<string, unknown>[] } };

        expect(projected.contributes.providers).toEqual([
            expect.objectContaining({ id: 'fixture', name: 'Fixture provider', kind: 'aggregator' }),
        ]);
        expect(projected.contributes.providers[0]).not.toHaveProperty('managedRuntime');
        expect(unmatched).toEqual(new Set());
        expect(projectManagedRuntimePublicationManifest(providerLocator, new Set(), new Set()))
            .toBe(readBundledPluginManifest(providerLocator));
    });

    it.each([
        ['happier.voice.openai', '@happier-dev/plugins-openai'],
        ['happier.voice.elevenlabs', null],
    ])('keeps the %s manifest and generated daemon locator aligned', (
        pluginId,
        daemonEntryPath,
    ) => {
        const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(
            (candidate) => candidate.pluginId === pluginId,
        );

        expect(locator).toBeDefined();
        expect(loadBundledPluginLocators([locator!])).toEqual([
            expect.objectContaining({
                pluginId,
                daemonEntryPath,
            }),
        ]);
    });

    // The four forge plugins are activated under the `happier.scm.forge.*`
    // identity. The bundled locator table is generated from their manifests, so
    // a source-only id change would leave the daemon resolving an id no
    // manifest owns; asserting both halves here catches that split directly.
    it.each([
        'happier.scm.forge.github',
        'happier.scm.forge.gitlab',
        'happier.scm.forge.bitbucket',
        'happier.scm.forge.azure-devops',
    ])('activates %s under its forge identity', (pluginId) => {
        const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(
            (candidate) => candidate.pluginId === pluginId,
        );

        expect(locator).toBeDefined();
        expect(readBundledPluginManifest(locator!)).toMatchObject({ id: pluginId });
        expect(loadBundledPluginLocators([locator!])).toEqual([
            expect.objectContaining({ pluginId }),
        ]);
    });

    it('retains no forge locator under the retired hosting identity', () => {
        expect(
            BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS
                .filter((candidate) => candidate.pluginId.startsWith('happier.scm.hosting.'))
                .map((candidate) => candidate.pluginId),
        ).toEqual([]);
    });

    it('gives every bundled ACP Agent that passes MCP through a tool delivery the host actually builds', () => {
        // `runHostSessionRuntime` builds a session's MCP servers only when the
        // Agent's `tools.delivery` is `native_mcp`. An Agent whose runtime
        // declares `mcp: { policy: 'pass_through' }` under any other delivery
        // forwards an empty set and advertises tools it never receives — the
        // exact defect Kimi shipped while declaring `shell_bridge`.
        //
        // `projectAgent` flattens the authored `declaration` wrapper away, so a
        // manifest contribution carries `runtime`/`capabilities` directly. Reading
        // a `declaration` here would make every branch below unreachable and the
        // assertion vacuously true.
        type BundledAgentContribution = Readonly<{
            id?: unknown;
            runtime?: Readonly<{
                kind?: unknown;
                definition?: Readonly<{ mcp?: Readonly<{ policy?: unknown }> }>;
            }>;
            capabilities?: Readonly<{ tools?: Readonly<{ delivery?: unknown }> }>;
        }>;

        const agentContributions = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.flatMap((locator) => {
            const manifest = readBundledPluginManifest(locator) as Readonly<{
                contributes?: Readonly<{ agents?: readonly BundledAgentContribution[] }>;
            }>;
            return (manifest.contributes?.agents ?? []).map((agent) => ({ locator, agent }));
        });

        // Guards the reachability of the check itself: bundled Agents exist and at
        // least one of them is a declarative ACP Agent to inspect.
        expect(agentContributions.length).toBeGreaterThan(0);
        expect(
            agentContributions.filter(({ agent }) => agent.runtime?.kind === 'acp').length,
        ).toBeGreaterThan(0);

        const inertPassThroughAgents = agentContributions.flatMap(({ locator, agent }) => {
            if (agent.runtime?.kind !== 'acp') return [];
            if (agent.runtime.definition?.mcp?.policy !== 'pass_through') return [];
            const delivery = agent.capabilities?.tools?.delivery;
            if (delivery === 'native_mcp') return [];
            return [`${locator.pluginId}/${String(agent.id)}:${String(delivery)}`];
        });

        expect(inertPassThroughAgents).toEqual([]);
    });

});
