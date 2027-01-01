import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { buildDeferredDaemonProjectionSections, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, manifest } from '@happier-dev/plugins-design';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import {
    accountBrowserRelay, clearPluginAccountAvailabilityProjection, daemonRpc, getStorage, network,
    CLIENT_ACTION_ARTIFACT_GRAPH, publishClientActionAvailabilityFixture, publishManageMachine, rpcHomes, readPluginAccountAvailability,
} from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';

const { runDesignPreviewAction } = await import('@/components/sharing/documents/runDesignPreviewAction');
const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const availabilityOwner = await import('@/sync/domains/plugins/availability/projection');

async function browserFixture() {
    const home = rpcHomes.get('server-client-action')!;
    const resolution = await resolveServerCredentialAccountScope(home.id);
    if (resolution.kind !== 'bound') throw new Error('Expected the browser Account to bind');
    const { scope } = resolution;
    const previous = getStorage().getState();
    accountBrowserRelay.enabled = true;
    clearPluginAccountAvailabilityProjection();
    getStorage().setState({ profileScope: scope, machines: {}, machineListByServerId: {}, machineListStatusByServerId: {} });
    onTestFinished(() => {
        accountBrowserRelay.enabled = false;
        clearPluginAccountAvailabilityProjection();
        getStorage().setState(previous);
    });
    const normalized = ingestPluginManifestV2(manifest);
    if (!normalized.ok) throw new Error('Expected the authored Design manifest');
    const action = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtRead };
    const declaration = normalized.manifest.contributes.actions.find(entry => entry.id === action.localId)!;
    if (declaration.execution.target !== 'account') throw new Error('Expected the authored Account action');
    const { artifactId, exportName } = declaration.execution.account;
    const entry = `react-native/${artifactId}/entry.cjs.bundle`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
        artifactId, entry, executable: { exports: [exportName] },
        files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
    });
    const machineId = 'design-computer';
    const input = { designArtifactRef: { serverId: scope.serverId, artifactId: 'design' }, number: 1 };
    const result = { number: 1 };
    const reads: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: home.accountId, machineId,
        actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'optional',
        execute: value => {
            reads.push(value);
            return result;
        },
    });
    network.setHttpResponder(async (url, init) => {
        const endpoint = new URL(String(url));
        return await boundary.handle(endpoint, init) ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
    });
    const snapshot = buildDeferredDaemonProjectionSections({
        protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: {
            v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, resourcesById: {},
            settingsById: {}, familiesById: {}, diagnostics: [],
            actionsById: { [DESIGN_PLUGIN_ID + '/' + action.localId]: PluginProjectedActionV2Schema.parse({
                id: declaration.id, title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
                execution: declaration.execution, placementBindings: declaration.placementBindings,
                dangerLevel: declaration.dangerLevel, pluginId: DESIGN_PLUGIN_ID, occurrenceId: 'design-current', available: true,
            }) },
        },
    });
    daemonRpc.mockImplementation(async (request: {
        method: string; payload?: { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } };
    }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const read = request.payload?.sectionRead;
            return read ? snapshot.read(read.digest, read.offset, read.includeDigests) : snapshot.manifest;
        }
        return undefined;
    });
    return {
        scope, home, result, reads, invocation: { action, input },
        publishCatalogue: async () => {
            publishClientActionAvailabilityFixture(scope, normalized.manifest, true, [{
                contributionId: action.localId, artifactId, tier: 'reactNative', platform: 'web',
                artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph,
            }]);
            const availability = readPluginAccountAvailability(scope);
            const admission = await availability.ensureCurrentAccountExecution(DESIGN_PLUGIN_ID);
            expect(admission, JSON.stringify(admission)).toMatchObject({ kind: 'available' });
            const projected = availability.readAccountUiProjection()?.actionsById[DESIGN_PLUGIN_ID + '/' + action.localId];
            expect(projected, JSON.stringify(projected)).toMatchObject({ available: true });
        },
        publishMachine: (active = true) => publishManageMachine(scope, machineId, {
            active, activeAt: active ? Date.now() : 0, access: boundary.machine.access,
        }),
        publishInventoryStatus: (status: 'loading' | 'idle' | 'error' | 'signedOut') => {
            getStorage().setState(state => ({
                machineListByServerId: { ...state.machineListByServerId, [scope.serverId]: status === 'idle' ? [] : null },
                machineListStatusByServerId: { ...state.machineListStatusByServerId, [scope.serverId]: status },
            }));
        },
        read: (signal?: AbortSignal, readScope = scope) =>
            runDesignPreviewAction(readScope, 'builtRead', input, () => !signal?.aborted, signal,
                signal ? { waitForAccountReadiness: true } : undefined),
    };
}

function watchMachineInventoryWait() {
    const subscribe = vi.spyOn(getStorage(), 'subscribe');
    return {
        waiting: () => expect(subscribe.mock.calls.some(([, scope]) => typeof scope === 'object'
            && Boolean(scope.machineListByServerId) && Boolean(scope.machineListStatusByServerId))).toBe(true),
        mockRestore: () => subscribe.mockRestore(),
    };
}

it('awaits the bound Account before launching', async () => {
    const app = await browserFixture();
    await app.publishCatalogue();
    await app.publishMachine();
    const entered = createDeferred<void>();
    const gate = createDeferred<void>();
    const vault = vi.mocked(TokenStorage.getCredentialsForServerUrl);
    const original = vault.getMockImplementation()!;
    vault.mockImplementation(async (url, options) => {
        if (url === app.home.serverUrl && options?.storageReadFailure === 'surface') {
            entered.resolve();
            await gate.promise;
        }
        return original(url, options);
    });
    try {
        const pending = app.read(new AbortController().signal);
        await entered.promise;
        expect(app.reads).toEqual([]);
        gate.resolve();
        const ready = await pending;
        expect(ready, JSON.stringify(ready)).toEqual({ ok: true, result: app.result });
        expect(app.reads.map(read => ActionInvokeInputSchema.parse(read))).toMatchObject([app.invocation]);
    } finally {
        gate.resolve();
        vault.mockImplementation(original);
    }
});

it('refuses an unbound Account before dispatch', async () => {
    const app = await browserFixture();
    const home = await upsertServerProfile({ serverUrl: 'https://cold-card-unbound', name: 'Unbound Home' });
    expect(await app.read(undefined, { ...app.scope, serverId: home.id }))
        .toMatchObject({ ok: false, code: 'action_account_scope_changed', reason: 'action_account_scope_changed' });
    expect(app.reads).toEqual([]);
});

it.each(['catalogue', 'machines'] as const)('reports the local refusal from a cold %s without a readiness wait', async late => {
    const app = await browserFixture();
    if (late === 'catalogue') await app.publishMachine();
    else await app.publishCatalogue();
    const cold = await app.read();
    expect(cold, JSON.stringify(cold)).toMatchObject(late === 'catalogue'
        ? { ok: false, code: 'unavailable', reason: 'plugin_surface_action_projection_unavailable', actionHandlerInvocation: 'notStarted' }
        : { ok: false, code: 'artifact_not_current', phase: 'preparation', layer: 'artifact' });
    expect(app.reads).toEqual([]);
});

it.each(['catalogue', 'machines'] as const)('keeps one read pending until %s arrive', async late => {
    const app = await browserFixture();
    if (late === 'catalogue') await app.publishMachine();
    else await app.publishCatalogue();
    const owner = late === 'catalogue' ? vi.spyOn(availabilityOwner, 'readPluginAccountAvailability') : watchMachineInventoryWait();
    const controller = new AbortController();
    try {
        let settled: Awaited<ReturnType<typeof app.read>> | undefined;
        const pending = app.read(controller.signal).then(result => settled = result);
        await vi.waitFor(() => 'waiting' in owner ? owner.waiting() : expect(owner).toHaveBeenCalled());
        expect(settled, JSON.stringify(settled)).toBeUndefined();
        expect(app.reads).toEqual([]);
        if (late === 'catalogue') await app.publishCatalogue();
        else await app.publishMachine();
        const ready = await pending;
        expect(ready, JSON.stringify(ready)).toEqual({ ok: true, result: app.result });
        await app.publishMachine();
        await app.publishCatalogue();
        expect(app.reads.map(read => ActionInvokeInputSchema.parse(read))).toMatchObject([app.invocation]);
    } finally {
        controller.abort();
        owner.mockRestore();
    }
});

it.each(['catalogue', 'machines'] as const)('cancels the %s wait when the reader leaves', async late => {
    const app = await browserFixture();
    if (late === 'catalogue') await app.publishMachine();
    else await app.publishCatalogue();
    const owner = late === 'catalogue' ? vi.spyOn(availabilityOwner, 'readPluginAccountAvailability') : watchMachineInventoryWait();
    const controller = new AbortController();
    try {
        const reading = app.read(controller.signal);
        await vi.waitFor(() => 'waiting' in owner ? owner.waiting() : expect(owner).toHaveBeenCalled());
        controller.abort();
        expect(await reading).toMatchObject({ ok: false, reason: 'plugin_ui_invocation_aborted' });
        if (late === 'catalogue') await app.publishCatalogue();
        else await app.publishMachine();
        expect(app.reads).toEqual([]);
    } finally {
        controller.abort();
        owner.mockRestore();
    }
});

it.each(['offline', 'idle', 'error', 'signedOut'] as const)('settles when a loading Machine inventory publishes %s', async state => {
    const app = await browserFixture();
    await app.publishCatalogue();
    app.publishInventoryStatus('loading');
    const owner = watchMachineInventoryWait();
    const controller = new AbortController();
    try {
        let settled: Awaited<ReturnType<typeof app.read>> | undefined;
        const reading = app.read(controller.signal).then(result => settled = result);
        await vi.waitFor(() => 'waiting' in owner ? owner.waiting() : expect(owner).toHaveBeenCalled());
        expect(settled).toBeUndefined();
        if (state === 'offline') await app.publishMachine(false);
        else app.publishInventoryStatus(state);
        await vi.waitFor(() => expect(settled).toMatchObject({
            ok: false, code: 'artifact_not_current', phase: 'preparation', layer: 'artifact',
        }));
        expect(app.reads).toEqual([]);
        await reading;
    } finally {
        controller.abort();
        owner.mockRestore();
    }
});
