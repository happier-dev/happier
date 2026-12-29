import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEVCONTAINER_PLUGIN } from '@happier-dev/plugins-devcontainer/manifest';
import { LANG_WEB_PLUGIN } from '@happier-dev/plugins-lang-web/manifest';
import {
    projectManagedJavaScriptPackageInstallableDescriptor, resolveExecutableManagedDependenciesRegistry,
} from '@/plugins/projection/registry/managedDependencyExecutables';
import type { ResolvedInstallableContribution } from '@/plugins/projection/registry/types';
import { createV2ManagedDependencySourceModel } from '@/plugins/runtime/invocation/services/managedDependencySourceModel';
import { createStablePluginManagedDependenciesHost } from '@/plugins/runtime/invocation/services/managedDependencies';
import { createProductionManagedDependencySourceAdapter } from '@/plugins/runtime/invocation/services/managedDependencySourceAdapters';
import { createInstallableCapabilitiesFromContributions } from '@/capabilities/registry/installables';
import { createCapabilitiesService } from '@/capabilities/service';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { InstallableDependencyDescriptorSchema } from '@happier-dev/protocol/installables';
import { PluginManagedDependencyContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/managedDependencies';
import { getRuntimeInstallableAdapterForDescriptor } from '../registry';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';

const descriptor = InstallableDependencyDescriptorSchema.parse({
    id: 'dep.acme.language', key: 'dep.acme.language', kind: 'dep', version: '1', capabilityId: 'dep.acme.language',
    display: { name: 'External language server' }, description: 'Fixture language server',
    source: { kind: 'managed_package', packageName: '@acme/language', version: '1.2.3', packageManager: 'managed_js_runtime' },
    binary: { commands: ['language-server'], systemFirst: false, managedFallback: true },
    defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'off' },
    consent: { install: 'not_required', update: 'required' }, stability: { experimental: false, supported: true },
});

describe('managed JavaScript package executable', () => {
    it('offers the stable npm release for Dev Containers and each web language server', async () => {
        const registry = vi.fn(async () => Response.json({ version: '99.0.0' }));
        vi.stubGlobal('fetch', registry);
        try {
            for (const { manifest } of [DEVCONTAINER_PLUGIN, LANG_WEB_PLUGIN]) {
                const dependencies = (manifest.contributes.managedDependencies ?? []).flatMap(rawDefinition => {
                    const definition = PluginManagedDependencyContributionV2Schema.parse(rawDefinition);
                    return definition.sources.flatMap(source => source.kind === 'managedJavaScriptPackage' ? [{ definition, source }] : []);
                });
                expect(dependencies).toHaveLength(manifest.id === DEVCONTAINER_PLUGIN.manifest.id ? 1 : 3);
                for (const { definition, source } of dependencies) {
                    const projected = projectManagedJavaScriptPackageInstallableDescriptor({
                        definition, source, pluginId: manifest.id, manifestPath: manifest.id,
                    });
                    if (!projected) throw new Error('Expected a managed dependency on this host');
                    const adapter = await getRuntimeInstallableAdapterForDescriptor(projected, { ownerId: manifest.id });
                    await withTempDir('happier-managed-js-channel-', async home => {
                        expect(await adapter.detectCapabilityStatus?.({ env: { HAPPIER_HOME_DIR: home, PATH: '' }, includeLatestVersion: true }))
                            .toMatchObject({ installed: false, availableVersion: '99.0.0' });
                    });
                }
            }
        } finally { vi.unstubAllGlobals(); }
    });

    it('reports the JSON language server update from one registry lookup per requested check', async () => {
        await withTempDir('happier-managed-js-stable-', async home => {
            const manifest = LANG_WEB_PLUGIN.manifest;
            const declaration = manifest.contributes.managedDependencies?.find(entry => entry.id === 'json-executable');
            const definition = PluginManagedDependencyContributionV2Schema.parse(declaration);
            const [source] = definition.sources;
            if (source?.kind !== 'managedJavaScriptPackage') throw new Error('Expected the managed JSON language server');
            const contribution: ResolvedInstallableContribution = {
                provenance: 'first_party', source: { kind: 'bundled' },
                pluginId: manifest.id, manifestPath: '/bundled/lang-web/plugin.json', daemonEntryPath: null,
                sourceSpec: { kind: 'bundled', locator: '@happier-dev/plugins-lang-web', trustPolicy: 'local_trusted', installPolicy: 'copy' },
                definition,
            };
            const contributions = [contribution];
            const env = { HAPPIER_HOME_DIR: home, HAPPIER_JS_RUNTIME_PATH: process.execPath, PATH: '' };
            const platform = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
            const host = createStablePluginManagedDependenciesHost({
                installablesRegistry: resolveExecutableManagedDependenciesRegistry(contributions),
                sourceModel: createV2ManagedDependencySourceModel({ platform, architecture: process.arch, contributions }),
                getSettings: () => ({}), env,
                resolveAdapter: async () => { throw new Error('Expected a declared managed dependency source'); },
                resolveSourceAdapter: input => createProductionManagedDependencySourceAdapter({ ...input, env }),
                removeManagedInstall: async () => {},
            });
            const capabilities = await createInstallableCapabilitiesFromContributions({
                installables: contributions,
                readManagedDependencyStatus: (dependency, _context, includeLatestVersion) =>
                    host.bind(dependency.pluginId).status(dependency.localId, { includeLatestVersion }),
            });
            const service = createCapabilitiesService({ capabilities,
                checklists: { [CHECKLIST_IDS.MACHINE_DETAILS]: [], [CHECKLIST_IDS.NEW_SESSION]: [] },
                buildContext: async () => ({ cliSnapshot: null }),
            });
            const descriptor = projectManagedJavaScriptPackageInstallableDescriptor({
                definition, source, pluginId: manifest.id, manifestPath: contribution.manifestPath,
            });
            const executable = descriptor?.binary.commands[0];
            if (!descriptor || !executable) throw new Error('Expected the managed package executable');
            const id = descriptor.capabilityId;
            const detect = async (includeLatestVersion: boolean) => (await service.detect({
                requests: [{ id, params: { includeLatestVersion, onlyIfInstalled: true } }],
            })).results[id];
            const packageRoot = join(home, 'tools', 'providers', id, 'current', 'workspace', 'node_modules', source.packageName);
            await mkdir(packageRoot, { recursive: true });
            await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
                name: source.packageName, version: '1.2.3', bin: { [executable]: 'server.cjs' },
            }));
            await writeFile(join(packageRoot, 'server.cjs'), 'process.exit(0);');
            const registry = vi.fn(async () => Response.json({ version: '1.3.0' }));
            vi.stubGlobal('fetch', registry);
            try {
                const unchecked = await detect(false);
                expect(unchecked).toMatchObject({ ok: true, data: { state: 'ready', installed: true, installedVersion: '1.2.3' } });
                expect(unchecked).not.toHaveProperty('data.latestVersionCheck');
                expect(registry).not.toHaveBeenCalled();
                expect(await detect(true)).toMatchObject({ ok: true, data: {
                    state: 'updateAvailable', installedVersion: '1.2.3', availableVersion: '1.3.0',
                    latestVersionCheck: { ok: true, latestVersion: '1.3.0' },
                } });
                expect(registry).toHaveBeenCalledExactlyOnceWith(
                    'https://registry.npmjs.org/vscode-langservers-extracted/latest', expect.anything(),
                );
                registry.mockResolvedValueOnce(new Response(null, { status: 503 }));
                const failed = await detect(true);
                expect(failed).toMatchObject({ ok: true, data: {
                    state: 'ready', installedVersion: '1.2.3', latestVersionCheck: { ok: false, errorMessage: expect.any(String) },
                } });
                expect(failed).not.toHaveProperty('data.availableVersion');
                registry.mockResolvedValueOnce(Response.json({}));
                expect(await detect(true)).toMatchObject({ ok: true, data: {
                    state: 'ready', installedVersion: '1.2.3', latestVersionCheck: { ok: false, errorMessage: expect.any(String) },
                } });
                expect(registry).toHaveBeenCalledTimes(3);
            } finally { vi.unstubAllGlobals(); }
        });
    });

    it('carries an exact dependency pin from the declaration and rejects a different installed dependency', async () => {
        const definition = PluginManagedDependencyContributionV2Schema.parse({
            id: 'tool', title: 'Pinned tool', executable: 'tool',
            sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.pin-test', packageName: '@fixture/tool',
                version: '1.2.3', dependencyPins: { '@fixture/engine': '0.6.0' } }],
        });
        const [source] = definition.sources;
        if (source?.kind !== 'managedJavaScriptPackage') throw new Error('Expected the managed source');
        const projected = projectManagedJavaScriptPackageInstallableDescriptor({
            definition, source, pluginId: 'fixture.tool', manifestPath: '/fixture/plugin.json',
        });
        if (!projected) throw new Error('Expected an installable');
        const adapter = await getRuntimeInstallableAdapterForDescriptor(projected, { ownerId: 'fixture.tool' });
        await withTempDir('happier-managed-js-pin-', async home => {
            const env = { HAPPIER_HOME_DIR: home, HAPPIER_JS_RUNTIME_PATH: process.execPath, PATH: '' };
            const workspace = join(home, 'tools', 'providers', projected.key, 'current', 'workspace');
            const tool = join(workspace, 'node_modules', '@fixture', 'tool');
            const engine = join(tool, 'node_modules', '@fixture', 'engine');
            await mkdir(engine, { recursive: true });
            await writeFile(join(tool, 'tool.cjs'), '');
            await writeFile(join(tool, 'package.json'), JSON.stringify({ name: '@fixture/tool', version: '1.2.3', bin: 'tool.cjs' }));
            const installEngine = (version: string) => writeFile(join(engine, 'package.json'), JSON.stringify({ name: '@fixture/engine', version }));
            await installEngine('0.6.1');
            expect(await adapter.resolveLaunchCommand?.({ env })).toMatchObject({ ok: false });
            await installEngine('0.6.0');
            expect(await adapter.resolveLaunchCommand?.({ env })).toMatchObject({ ok: true, args: [await realpath(join(tool, 'tool.cjs'))] });
        });
    });

    it('runs the exact installed package entry with empty PATH, without a shell launcher or acquisition on read', async () => {
        await withTempDir('happier-managed-js-package-', async home => {
            const adapter = await getRuntimeInstallableAdapterForDescriptor(descriptor, { ownerId: 'acme.language' });
            const env = { HAPPIER_HOME_DIR: home, HAPPIER_JS_RUNTIME_PATH: process.execPath, PATH: '' };
            expect(await adapter.resolveLaunchCommand?.({ env })).toMatchObject({ ok: false });
            expect(await adapter.detectCapabilityStatus?.({ env })).toMatchObject({ installed: false, installedVersion: null });
            const packageRoot = join(home, 'tools', 'providers', descriptor.key, 'current', 'workspace', 'node_modules', '@acme', 'language');
            await mkdir(packageRoot, { recursive: true });
            await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@acme/language', version: '1.2.3', bin: { 'language-server': 'server.cjs' } }));
            // A real process/framing boundary. The entry is intentionally not executable.
            await writeFile(join(packageRoot, 'server.cjs'), `let input=Buffer.alloc(0);process.stdin.on('data',chunk=>{input=Buffer.concat([input,chunk]);for(;;){const end=input.indexOf('\\r\\n\\r\\n');if(end<0)return;const length=Number(/Content-Length: (\\d+)/i.exec(input.subarray(0,end).toString())[1]);if(input.length<end+4+length)return;const request=JSON.parse(input.subarray(end+4,end+4+length));input=input.subarray(end+4+length);if(request.id===undefined)continue;const result=request.method==='initialize'?{capabilities:{hoverProvider:true}}:{contents:'managed package'};const body=JSON.stringify({jsonrpc:'2.0',id:request.id,result});process.stdout.write('Content-Length: '+Buffer.byteLength(body)+'\\r\\n\\r\\n'+body);}});`);
            const launch = await adapter.resolveLaunchCommand?.({ env });
            expect(launch).toMatchObject({ ok: true, command: process.execPath, args: [await realpath(join(packageRoot, 'server.cjs'))] });
            // The capability service forwards this producer output unchanged to Machine Tools.
            expect(await adapter.detectCapabilityStatus?.({ env })).toMatchObject({
                installed: true, installedVersion: '1.2.3', version: '1.2.3', availableVersion: '1.2.3',
                sourceKind: 'managed_package',
            });
            if (!launch?.ok) throw new Error('Installed package must be launchable');
            const executable = { kind: 'managedDependency', id: 'server' } as const;
            const service = createStablePluginExecService({
                resolveExecutable: async () => launch, resolvePath: async () => home, environment: env,
                signal: new AbortController().signal, isOccurrenceCurrent: () => true });
            const client = await service.clients.spawn({ kind: 'jsonRpc', framing: 'contentLength',
                launch: { executable, cwd: home } });
            try {
                expect(await client.client.request('initialize', {})).toMatchObject({ capabilities: { hoverProvider: true } });
            } finally { await client.dispose(); }
            await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@acme/language', version: '9.0.0', bin: { 'language-server': 'server.cjs' } }));
            expect(await adapter.resolveLaunchCommand?.({ env })).toMatchObject({ ok: false });
            expect(await adapter.detectCapabilityStatus?.({ env })).toMatchObject({ installed: false, installedVersion: null });
        });
    });
});
