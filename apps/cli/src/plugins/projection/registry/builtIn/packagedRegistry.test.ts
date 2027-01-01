import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { digestBuildInputRecordManifest, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '@happier-dev/cli-common/packageBuildOutputTargets';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { expect, it } from 'vitest';

import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../sources/generatedBundledPluginManifests';

it('opens and validates zero individual bundled declarations during a default package launch', async () => {
    const source = dirname(fileURLToPath(import.meta.url));
    const cliRoot = resolve(source, '../../../../..');
    const storage = fs.mkdtempSync(join(tmpdir(), 'happier-packaged-contributions-'));
    const root = join(storage, 'package');
    const output = join(root, 'package-dist');
    try {
        fs.mkdirSync(root);
        fs.writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '0.0.0-test' }));
        fs.cpSync(join(cliRoot, 'assets/bundled-plugin-manifests'), join(root, 'assets/bundled-plugin-manifests'), { recursive: true });
        const failurePath = join(root, '.project/tmp/bundled-plugin-publication/failures.json');
        fs.mkdirSync(dirname(failurePath), { recursive: true });
        fs.writeFileSync(failurePath, '[]');
        fs.symlinkSync(join(cliRoot, '../../node_modules'), join(storage, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
        for (const locator of BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS) {
            const plugin = join(root, 'node_modules', locator.sourceSpec.locator);
            fs.mkdirSync(plugin, { recursive: true });
            fs.writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: locator.sourceSpec.locator, version: '0.0.0-test' }));
        }
        const sample = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(locator => locator.pluginId === 'happier.telemetry')!;
        const uiRoot = join(root, 'node_modules', sample.sourceSpec.locator, 'dist/happier-plugin-ui');
        fs.mkdirSync(uiRoot, { recursive: true });
        fs.writeFileSync(join(uiRoot, 'ui-artifacts.json'), JSON.stringify({ version: 2, entries: [] }));
        const manifest = createPluginManifestV2Fixture({ id: sample.pluginId, contributes: { resources: [{
            id: 'environment-open-issues', source: 'dynamic', kind: 'config', scope: 'global', contentType: 'application/json',
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        }] } });
        fs.writeFileSync(join(uiRoot, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD),
            JSON.stringify({ version: 2, manifest, manifestDigest: digestBuildInputRecordManifest(manifest) }));

        const commandPreload = join(cliRoot, 'src/terminal/lent/commandPreload.ts');
        const producer = join(source, 'writePackagedRegistry.ts');
        const builder = join(source, '../createResolvedContributionRegistry.ts');
        const counters: string[] = [];
        const counterKey = Symbol.for('happier.test.bundled-declaration-builds');
        Reflect.set(globalThis, counterKey, counters);
        await build({
            absWorkingDir: cliRoot,
            entryPoints: { snapshot: join(source, 'snapshot.ts'), createResolvedContributionRegistry: builder,
                locators: join(source, 'locators.ts'), commandPreload,
                processRoleCatalog: join(cliRoot, 'src/processes/classification/processRoleCatalog.ts'),
                ...(fs.existsSync(producer) ? { writePackagedRegistry: producer } : {}) },
            outdir: output,
            outExtension: { '.js': '.mjs' },
            splitting: true, bundle: true, platform: 'node', format: 'esm', packages: 'external',
            plugins: [{
                name: 'defer-plugin-activation',
                setup(build) {
                    build.onResolve({ filter: /.*/ }, ({ kind, path, importer }) =>
                        kind === 'dynamic-import' && importer !== commandPreload ? { path, external: true } : undefined);
                    // Count execution of the genuine builders in the compiled entry point.
                    build.onLoad({ filter: /[/\\](resolveBuiltInContributions|createResolvedContributionRegistry)\.ts$/ }, ({ path }) => {
                        const name = path.endsWith('resolveBuiltInContributions.ts')
                            ? 'ResolvedBuiltInContributionInputs' : 'ResolvedContributionRegistry';
                        const text = fs.readFileSync(path, 'utf8');
                        const hook = 'globalThis[Symbol.for("happier.test.bundled-declaration-builds")].push('
                            + JSON.stringify(name) + ');';
                        const signature = new RegExp('\\): ' + name + ' \\{');
                        if (!signature.test(text)) throw new Error('Missing contribution builder instrumentation: ' + path);
                        return { contents: text.replace(signature, '$&' + hook), loader: 'ts', resolveDir: dirname(path) };
                    });
                },
            }],
            tsconfig: 'tsconfig.json',
        });
        fs.writeFileSync(join(output, '.build-manifest.json'), JSON.stringify({ fingerprint: '89abcdef01234567' }));
        const loader = join(storage, 'native-import.cjs');
        fs.writeFileSync(loader, 'module.exports = (specifier) => import(specifier);');
        const load = createRequire(import.meta.url)(loader) as (specifier: string) => Promise<unknown>;
        const importEntry = (entry: string) => load(pathToFileURL(join(output, entry)).href);
        const registryAsset = 'assets/bundled-plugin-manifests/resolved-registry.v3.json';
        const registryPath = join(root, registryAsset);
        const fieldsPath = join(root, 'assets/bundled-plugin-manifests/resolved-registry-fields.v2.jsonl');
        if (fs.existsSync(producer)) {
            const writer = await importEntry('writePackagedRegistry.mjs') as {
                writePackagedRegistry(runtimeRoot: string): void;
            };
            fs.writeFileSync(failurePath, JSON.stringify([{
                packageName: sample.sourceSpec.locator, pluginId: sample.pluginId, requiredByHost: true,
                diagnostic: { code: 'plugin_package_build_failed', message: 'Retained installed package' },
            }]));
            writer.writePackagedRegistry(root);
            expect(fs.existsSync(registryPath)).toBe(false);
            fs.writeFileSync(failurePath, '[]');
            writer.writePackagedRegistry(root);
            const bytes = fs.readFileSync(registryPath);
            console.info('packaged contribution registry bytes', {
                raw: bytes.length, gzip: gzipSync(bytes).length, deflate: deflateRawSync(bytes).length,
            });
        }
        const { getResolvedContributionRegistry } = await importEntry('snapshot.mjs') as typeof import('./snapshot');
        const { createMergedContributionRegistry, createResolvedContributionRegistry } = await importEntry('createResolvedContributionRegistry.mjs') as typeof import('../createResolvedContributionRegistry');
        const { loadCurrentBundledPluginLocatorResult } = await importEntry('locators.mjs') as typeof import('./locators');
        const { readProcessRoleCatalog, projectProcessRoleCatalog } = await importEntry('processRoleCatalog.mjs') as
            typeof import('@/processes/classification/processRoleCatalog');
        counters.length = 0;
        const paths: string[] = [];
        let graphOpens = 0;
        let fieldsOpens = 0;
        const originalOpen = fs.openSync;
        const originalRead = fs.readFileSync;
        fs.openSync = (...args: Parameters<typeof originalOpen>) => {
            if (args[0] === fieldsPath) fieldsOpens += 1;
            else if (String(args[0]).includes('bundled-plugin-manifests') && args[0] !== registryPath) {
                paths.push(String(args[0]));
            }
            return originalOpen(...args);
        };
        fs.readFileSync = ((...args: Parameters<typeof originalRead>) => {
            if (args[0] === registryPath) graphOpens += 1;
            return originalRead(...args);
        }) as typeof originalRead;
        syncBuiltinESMExports();
        try {
            const scoped = loadCurrentBundledPluginLocatorResult({ pluginIds: [sample.pluginId] });
            expect(scoped.loadedPlugins.map(plugin => plugin.pluginId)).toEqual([sample.pluginId]);
            expect(graphOpens).toBe(0);
            expect(fieldsOpens).toBe(0);
            paths.length = 0;
            counters.length = 0;
            const { preloadTypedCommand } = await importEntry('commandPreload.mjs') as typeof import('@/terminal/lent/commandPreload');
            await preloadTypedCommand();
            expect(graphOpens).toBe(0);
            await preloadTypedCommand('standby');
            expect(graphOpens).toBe(1);
            expect(fieldsOpens).toBe(0);
            const roles = readProcessRoleCatalog();
            const bundled = loadCurrentBundledPluginLocatorResult();
            const registry = getResolvedContributionRegistry({ pluginEnablementById: {} });
            expect(paths).toHaveLength(0);
            expect(counters).toEqual([]);
            expect(graphOpens).toBe(1);
            expect(fieldsOpens).toBe(0);
            expect(bundled.loadedPlugins[0]).toBe(registry.pluginDeclarations?.[0]);
            expect(loadCurrentBundledPluginLocatorResult({ pluginIds: [sample.pluginId] }).loadedPlugins[0])
                .toBe(bundled.loadedPlugins.find(plugin => plugin.pluginId === sample.pluginId));
            const declaredAction = bundled.loadedPlugins.flatMap(plugin => plugin.manifest.contributes.actions)
                .find(action => Object.getOwnPropertyDescriptor(action, 'inputSchema')?.get);
            expect(declaredAction).toBeDefined();
            const schema = declaredAction?.inputSchema;
            expect(schema).toEqual(expect.any(Object));
            expect(fieldsOpens).toBe(1);
            expect(declaredAction?.inputSchema).toBe(schema);
            expect(fieldsOpens).toBe(1);
            expect(bundled.loadedPlugins.map(plugin => plugin.pluginId))
                .toEqual(registry.pluginDeclarations?.map(plugin => plugin.pluginId));
            expect(roles.agentExecutables.length).toBeGreaterThan(0);
            expect(roles).toEqual(projectProcessRoleCatalog(registry));
            expect(registry.pluginDeclarations).toHaveLength(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.length);
            expect(paths).toHaveLength(0);
            expect(counters).toEqual([]);
            expect(registry.pluginDeclarations?.find(plugin => plugin.pluginId === sample.pluginId)
                ?.readCompiledAccountResourceIds?.()).toEqual(['environment-open-issues']);
            const merged = createMergedContributionRegistry({}, registry);
            expect(counters).toEqual([]);
            expect(merged.actionsById).toBe(registry.actionsById);
            expect(registry.actions?.length).toBeGreaterThan(0);
            const action = registry.actions![0]!;
            expect(registry.resolveActionContribution?.(action.identity!)).toEqual({ status: 'available', action });
            // Assign the first real occurrence set. Cold declarations have no occurrences.
            const occurrenceIdsByPluginId = Object.fromEntries((registry.pluginDeclarations ?? []).map(
                row => [row.pluginId, createPluginRuntimeOccurrenceId(row.pluginId)] as const,
            ));

            const committed = createResolvedContributionRegistry({ ...registry, occurrenceIdsByPluginId });
            const candidates = committed.pluginContributionPoints!.flatMap(point => point.definition.protocols.map(protocol => ({
                point, protocol, request: { targetPluginId: point.pluginId, pointId: point.definition.id, protocol },
            })));
            const samplePoint = candidates.find(({ request }) =>
                committed.readAdmittedTargetedContributions?.(request)?.contributions.some(c => c.operations.length > 0));
            expect(samplePoint).toBeDefined();

            const { request, point, protocol } = samplePoint!;
            const operation = committed.readAdmittedTargetedContributions!(request)!.contributions.find(c => c.operations.length)!.operations[0]!;
            const beforeAdmission = fieldsOpens;
            // The schema bytes enter the process at parser demand, once.
            expect(operation.targetProtocol.resultSchema.safeParse).toBeTypeOf('function');
            expect(fieldsOpens).toBe(beforeAdmission + 1);
            expect(operation.targetProtocol.resultSchema.safeParse).toBeTypeOf('function');
            expect(fieldsOpens).toBe(beforeAdmission + 1);
            const surface = candidates.flatMap(({ request }) =>
                committed.readAdmittedTargetedContributions!(request)?.contributions.flatMap(c => c.surfaces) ?? [])[0];
            expect(surface).toBeDefined();
            expect(surface!.inputValidation.validate).toBeTypeOf('function');
            expect(surface!.inputValidation.validate).toBe(surface!.inputValidation.validate);
            const changed = createResolvedContributionRegistry({ ...registry, occurrenceIdsByPluginId,
                pluginContributionPoints: registry.pluginContributionPoints!.map(row => row !== point ? row : {
                    ...row, definition: { ...row.definition, protocols: row.definition.protocols.map(p => p !== protocol ? p : {
                        ...p, operations: { ...p.operations, [operation.role]: {
                            ...p.operations[operation.role]!,
                            // Deliberately outside the schema type: the registry must refuse it.
                            resultSchema: { unsupported: true } as never,
                        } },
                    }) },
                }),
            });
            expect(changed.readAdmittedTargetedContributions!(request)?.contributions ?? []).toHaveLength(0);
            expect(Object.values(changed.pluginDiagnosticsByPluginId ?? {}).flat().some(diagnostic =>
                diagnostic.code === 'target_semantics_unavailable')).toBe(true);
            counters.length = 0;
            const withdrawn = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS[0]!.pluginId;
            const disabled = getResolvedContributionRegistry({ pluginEnablementById: {
                [withdrawn]: { enabled: false, machineEnabled: false, accountEnabled: true },
            } });
            expect(paths.length).toBeGreaterThan(0);
            expect(disabled.pluginDeclarations?.some(plugin => plugin.pluginId === withdrawn)).toBe(false);
            expect(counters).toEqual(['ResolvedBuiltInContributionInputs', 'ResolvedContributionRegistry']);

            const readFallback = async (
                directory: string,
                fingerprint?: string,
                damage?: 'truncated-index' | 'unrestorable-index' | 'missing-sidecar',
            ) => {
                const fallback = join(storage, directory);
                const fallbackOutput = join(fallback, 'package-dist');
                fs.mkdirSync(fallback);
                fs.copyFileSync(join(root, 'package.json'), join(fallback, 'package.json'));
                fs.cpSync(output, fallbackOutput, { recursive: true });
                fs.cpSync(join(root, '.project'), join(fallback, '.project'), { recursive: true });
                fs.symlinkSync(join(root, 'node_modules'), join(fallback, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
                fs.mkdirSync(dirname(join(fallback, registryAsset)), { recursive: true });
                for (const locator of BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS) {
                    const path = 'manifestRelativePath' in locator ? locator.manifestRelativePath : undefined;
                    if (path) fs.copyFileSync(join(root, path), join(fallback, path));
                }
                if (fingerprint) {
                    fs.writeFileSync(join(fallbackOutput, '.build-manifest.json'), JSON.stringify({ fingerprint }));
                    const stagedIndex = join(fallback, registryAsset);
                    if (damage === 'truncated-index') {
                        fs.writeFileSync(stagedIndex, '[');
                    } else if (damage === 'unrestorable-index') {
                        const [inputs] = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
                        fs.writeFileSync(stagedIndex, JSON.stringify([inputs, {}]));
                    } else {
                        fs.copyFileSync(registryPath, stagedIndex);
                    }
                    if (damage !== 'missing-sidecar') {
                        fs.copyFileSync(fieldsPath, join(dirname(stagedIndex), basename(fieldsPath)));
                    }
                }
                const entry = await load(pathToFileURL(join(fallbackOutput, 'snapshot.mjs')).href) as typeof import('./snapshot');
                counters.length = 0;
                const current = entry.getResolvedContributionRegistry({ pluginEnablementById: {} });
                expect(counters).toEqual(['ResolvedBuiltInContributionInputs', 'ResolvedContributionRegistry']);
                return current;
            };
            const older = await readFallback('missing-graph');
            expect(older.pluginDeclarations?.map(plugin => plugin.pluginId)).toEqual(registry.pluginDeclarations?.map(plugin => plugin.pluginId));
            expect(older.actions?.map(row => row.identity)).toEqual(registry.actions?.map(row => row.identity));
            const liveMerged = createMergedContributionRegistry({}, older);
            expect(merged.pluginDeclarations?.map(plugin => plugin.pluginId)).toEqual(liveMerged.pluginDeclarations?.map(plugin => plugin.pluginId));
            expect(merged.actions?.map(action => action.identity)).toEqual(liveMerged.actions?.map(action => action.identity));
            expect(merged.unavailablePlugins).toEqual(liveMerged.unavailablePlugins);
            const liveSchema = older.pluginDeclarations?.flatMap(plugin => plugin.manifest.contributes.actions)
                .find(action => action.id === declaredAction?.id)?.inputSchema;
            expect(schema).toEqual(liveSchema);
            const differentBuild = await readFallback('different-build', '99abcdef01234567');
            expect(differentBuild.actions?.map(row => row.identity)).toEqual(older.actions?.map(row => row.identity));

            const identities = (value: typeof older) => ({
                plugins: value.pluginDeclarations?.map(plugin => plugin.pluginId),
                actions: value.actions?.map(action => action.identity),
            });
            for (const damage of ['truncated-index', 'unrestorable-index', 'missing-sidecar'] as const) {
                await expect.soft(
                    readFallback(damage, '89abcdef01234567', damage).then(identities),
                    damage,
                ).resolves.toEqual(identities(older));
            }

            counters.length = 0;
            const outside = getResolvedContributionRegistry({ pluginEnablementById: {
                'com.example.outside': { enabled: true, machineEnabled: true, accountEnabled: true },
            } });
            expect(counters).toEqual(['ResolvedBuiltInContributionInputs', 'ResolvedContributionRegistry']);
            expect(outside.actions?.map(row => row.identity)).toEqual(registry.actions?.map(row => row.identity));

        } finally {
            fs.openSync = originalOpen;
            fs.readFileSync = originalRead;
            syncBuiltinESMExports();
        }
    } finally {
        Reflect.deleteProperty(globalThis, Symbol.for('happier.test.bundled-declaration-builds'));
        fs.rmSync(storage, { recursive: true, force: true });
    }
}, 120_000);
