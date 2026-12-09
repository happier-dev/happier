import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DATABASE_CAPTURE_RESOURCE_REF_V1 } from '@happier-dev/database-protocol';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createMachineLiveStreamCaptureRegistry } from '@/daemon/peer/mediation/stream/captureRegistry';
import { logger } from '@/ui/logger';
import { evaluateManifestPluginDevelopmentCandidate } from '@/plugins/authoring/sourceModule';
import { resolveLocalPathPluginSource } from '@/plugins/discovery/sources/localPath';
import { bindPluginRuntimeSourceAuthority } from '@/plugins/runtime/sourceAuthority';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

it('reads capture-view through the placed daemon Resource producer', async () => {
    const { pluginId, contributionId: localId } = DATABASE_CAPTURE_RESOURCE_REF_V1;
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { resources: [{
            id: localId, source: 'dynamic', kind: 'config', contentType: 'application/json',
            scope: 'surface', execution: { target: 'daemon' },
        }] } }),
        files: { 'daemon.mjs': `
            export function activate(api) {
                const unavailable = () => { throw new Error('Capture requires a placed producer'); };
                api.resources.registerDynamicResource(${JSON.stringify(localId)}, {
                    read: unavailable,
                    observe: unavailable,
                    createProducer({ context }) {
                        return { read: () => JSON.stringify(context.launchInput),
                            observe: () => ({ dispose() {} }), dispose() {} };
                    },
                });
            }
        ` },
    }] });
    try {
        const rpc = new RpcHandlerManager({ scopePrefix: 'resource-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: async () => [],
        });
        const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted capture Resource occurrence');
        const demand = { view: 'trace', input: { id: 'retained-trace' } };
        const result = DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
            RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                machineId: 'resource-machine', callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                resource: { pluginId, localId }, context: { kind: 'surface', mountInstanceKey: 'capture-view-test', launchInput: demand },
            }));
        expect(result).toMatchObject({ ok: true, bytesBase64: Buffer.from(JSON.stringify(demand)).toString('base64') });
    } finally {
        await fixture.dispose();
    }
});

it('runs a mounted Resource read Action for the admitted guest on the selected Machine', async () => {
    const pluginId = 'acme.mounted-read';
    const machineId = 'resource-machine';
    const installationId = 'resource-installation';
    const custodianAccountId = 'resource-custodian';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
            actions: [{ id: 'read', title: 'Read view', scopes: ['global'], surfaces: ['plugin'],
                placementBindings: [], dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' } }],
            resources: [{ id: 'document', source: 'dynamic', kind: 'config', contentType: 'application/json',
                scope: 'surface', execution: { target: 'daemon' } }],
        } }),
        files: { 'daemon.mjs': `
            export function activate(api) {
                api.actions.register('read', (input, context) =>
                    ({ accountId: context.requesterAccount?.accountId ?? null, machine: context.chosenMachine ?? null }));
                api.resources.registerDynamicResource('document', {
                    async read({ context, readAction }) {
                        const outcome = await readAction({ pluginId: '${pluginId}', localId: 'read' }, context.launchInput);
                        if (!outcome.ok) throw new Error(outcome.errorCode);
                        return JSON.stringify(outcome.result);
                    },
                    observe() { return { dispose() {} }; },
                });
            }
        ` },
    }] });
    try {
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: async () => [],
        });
        const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted Resource occurrence');
        const read = async (actorAccountId: string, mountInstanceKey: string) => {
            const result = DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
                RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                    machineId, callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                    resource: { pluginId, localId: 'document' },
                    context: { kind: 'surface', mountInstanceKey, launchInput: { artifactId: 'saved-view' } },
                }, { rpcContext: { callerAuthority: 'present_user',
                    machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role: 'use', encryptionMode: 'plain' } } }));
            if (!result.ok) throw new Error(result.code);
            return JSON.parse(Buffer.from(result.bytesBase64, 'base64').toString('utf8'));
        };
        expect(await read('resource-guest', 'guest-widget')).toEqual({
            accountId: 'resource-guest', machine: { machineId, installationId },
        });
        expect(await read(custodianAccountId, 'custodian-widget')).toEqual({
            accountId: custodianAccountId, machine: { machineId, installationId },
        });
    } finally {
        await fixture.dispose();
    }
});

it('keeps declared reads across retained activation replacement and identifies an undeclared ref without its payload', async () => {
    const pluginId = 'acme.resource-continuity';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { resources: [{
            id: 'status', kind: 'asset', path: 'status.txt', contentType: 'text/plain',
        }] } }),
        files: { 'daemon.mjs': 'export function activate() {}', 'status.txt': 'private resource contents' },
    }] });
    let registry = fixture.registry;
    let successor: ResolvedExecutablePluginRuntimeRegistry | undefined;
    // File logging is an OS boundary; keep the actual RPC, admission and Resource owners.
    const diagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const rpc = new RpcHandlerManager({ scopePrefix: 'resource-machine', encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => registry,
        resolveGeneration: async () => registry.generation,
        resolveInstalledPackages: async () => [],
    });
    const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
    if (!occurrenceId) throw new Error('Missing admitted Resource occurrence');
    const read = (localId: string, expectedCallerOccurrenceId = occurrenceId) => rpc.invokeLocal(
        RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
            machineId: 'resource-machine', callerPluginId: pluginId, expectedCallerOccurrenceId,
            resource: { pluginId, localId },
        });
    try {
        const original = await read('status');
        expect(original).toMatchObject({ ok: true, bytesBase64: Buffer.from('private resource contents').toString('base64') });
        const component = fixture.registry.retainPluginActivationComponent?.(pluginId);
        if (!component) throw new Error('Missing retained Resource activation');
        successor = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: fixture.registry.contributes,
            generationAuthority: fixture.committed, generation: fixture.registry.generation + 1,
            pluginIds: [pluginId], retainedActivationRegistryLeases: [component],
        });
        registry = successor;
        await fixture.registry.dispose();
        expect(await read('status')).toEqual(original);
        expect(await read('status', 'replaced-occurrence')).toMatchObject({
            ok: false, code: 'plugin_occurrence_stale', reason: 'stale_occurrence',
        });
        expect(await read('no-longer-declared')).toMatchObject({
            ok: false, code: 'plugin_resource_not_found', reason: 'not_found',
        });
        const refusals = diagnostics.mock.calls.filter(([message]) => message === '[PLUGIN RESOURCE] Read refused');
        expect(refusals).toHaveLength(2);
        expect(refusals).toContainEqual(['[PLUGIN RESOURCE] Read refused', {
            callerPluginId: pluginId, resourcePluginId: pluginId, resourceId: 'no-longer-declared',
            expectedCallerOccurrenceId: occurrenceId, generation: successor.generation,
            code: 'plugin_resource_not_found', reason: 'not_found', stage: 'plugin_resources.read',
        }]);
        expect(JSON.stringify(refusals)).not.toContain('private resource contents');
    } finally {
        diagnostics.mockRestore();
        await successor?.dispose();
        await fixture.dispose();
    }
});


it('resolves the named capture producer for another mounted plugin and retains caller and Machine admission', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: 'acme.viewer' }),
        files: { 'daemon.mjs': 'export function activate() {}' },
    }, {
        manifest: createPluginManifestV2Fixture({ id: 'acme.producer', contributes: { captureSources: [{
            id: 'screen', displayName: 'Capture', streamFamily: 'screen', supportedCodecs: ['image.mjpeg'],
        }] } }),
        files: { 'daemon.mjs': "export function activate(api) { api.captureSources.register('screen', { async start() { return { stop() {} }; } }); }" },
    }] });
    const capture = createMachineLiveStreamCaptureRegistry();
    const rpc = new RpcHandlerManager({ scopePrefix: 'capture-machine', encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
        resolveCaptureRegistry: () => capture,
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_capture', machineId: 'capture-machine' }),
    });
    const occurrence = fixture.registry.readPluginOccurrenceId?.('acme.viewer');
    if (!occurrence) throw new Error('Missing mounted viewer occurrence');
    const request = { machineId: 'capture-machine', callerPluginId: 'acme.viewer', expectedCallerOccurrenceId: occurrence,
        reference: { kind: 'plugin', source: { pluginId: 'acme.producer', localId: 'screen' } } };
    try {
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request)).toMatchObject({ ok: true,
            source: { sourceId: 'plugin:acme.producer/screen', requiresApproval: false } });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            expectedCallerOccurrenceId: 'retired' })).toMatchObject({ ok: false, code: 'plugin_occurrence_stale' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            machineId: 'other-machine' })).toMatchObject({ ok: false, code: 'capture_source_denied' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            reference: { kind: 'plugin', source: { pluginId: 'acme.producer', localId: 'missing' } } })).toMatchObject({ ok: false, code: 'capture_source_unavailable' });
    } finally { await fixture.dispose(); }
});

it('keeps a mounted development caller current when its capture producer is replaced', async () => {
    const viewer = createPluginManifestV2Fixture({ id: 'acme.capture-viewer',
        entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' } });
    const producer = createPluginManifestV2Fixture({ id: 'acme.capture-producer',
        entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' }, contributes: { captureSources: [{
        id: 'screen', displayName: 'Capture', streamFamily: 'screen', supportedCodecs: ['image.mjpeg'],
    }] } });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [viewer, producer].map(manifest => ({
        manifest, files: { 'daemon.mjs': `export const manifest = ${JSON.stringify(manifest)};
            export function activate(api) { ${manifest.id === producer.id
                ? "api.captureSources.register('screen', { async start() { return { stop() {} }; } });" : ''} }` },
    })) });
    let incumbent: ResolvedExecutablePluginRuntimeRegistry | undefined;
    let successor: typeof incumbent;
    try {
        const graphs = await Promise.all([viewer, producer].map(async manifest => {
            const rootPath = fixture.committed.generations.get(manifest.id)!.rootPath;
            const source = await resolveLocalPathPluginSource({ locator: rootPath });
            if (!source.ok) throw new Error('Missing authored development source');
            const authority = bindPluginRuntimeSourceAuthority({
                custody: { kind: 'development', registeredRootId: source.pluginRootPath },
                resolvedRoot: source.pluginRootPath, observedRevision: 1,
            });
            if (authority.kind !== 'development') throw new Error('Missing development authority');
            const candidate = await evaluateManifestPluginDevelopmentCandidate({ source, sourceAuthority: authority });
            return [manifest.id, candidate.graph] as const;
        }));
        incumbent = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: fixture.registry.contributes,
            generationAuthority: fixture.committed, pluginIds: [viewer.id, producer.id],
            preparedDevelopmentActivationGraphsByPluginId: new Map(graphs),
        });
        let current = incumbent;
        const rpc = new RpcHandlerManager({ scopePrefix: 'capture-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => current, resolveInstalledPackages: async () => [],
            resolveCaptureRegistry: () => capture,
            resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_capture', machineId: 'capture-machine' }),
        });
        const capture = createMachineLiveStreamCaptureRegistry();
        const callerOccurrence = incumbent.readPluginOccurrenceId?.(viewer.id);
        if (!callerOccurrence) throw new Error('Missing mounted caller occurrence');
        const request = { machineId: 'capture-machine', callerPluginId: viewer.id, expectedCallerOccurrenceId: callerOccurrence,
            reference: { kind: 'plugin', source: { pluginId: producer.id, localId: 'screen' } } };
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request)).toMatchObject({ ok: true });
        const retained = incumbent.retainPluginActivationComponent?.(viewer.id);
        if (!retained) throw new Error('Missing retained caller activation');
        successor = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: incumbent.contributes,
            generationAuthority: fixture.committed, pluginIds: [producer.id],
            retainedActivationRegistryLeases: [retained],
            preparedDevelopmentActivationGraphsByPluginId: new Map(graphs.filter(([id]) => id === producer.id)),
        });
        current = successor;
        await incumbent.dispose();
        const replacement = await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request);
        expect(replacement, JSON.stringify(replacement)).toMatchObject({ ok: true,
            source: { sourceId: 'plugin:acme.capture-producer/screen',
                sourceOccurrenceId: expect.any(String) } });
        expect(capture.resolve({ sourceId: 'plugin:acme.capture-producer/screen' })).toMatchObject({ ok: true,
            source: { plugin: { occurrenceId: successor.readPluginOccurrenceId?.(producer.id) } } });
        expect(successor.readPluginOccurrenceId?.(viewer.id)).toBe(callerOccurrence);
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            expectedCallerOccurrenceId: 'retired' })).toMatchObject({ ok: false, code: 'plugin_occurrence_stale' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            reference: { kind: 'plugin', source: { pluginId: 'acme.unknown', localId: 'screen' } } })).toMatchObject({
                ok: false, code: 'capture_source_unavailable' });
    } finally {
        await successor?.dispose();
        await incumbent?.dispose();
        await fixture.dispose();
    }
});
