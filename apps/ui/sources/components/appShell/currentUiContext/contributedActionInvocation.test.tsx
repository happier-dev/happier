import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { getInstalledPluginUiClientExecutableComposition, resolvePluginUiClientActionRefusal } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { resolveProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableProjection');
const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/projection');
const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { CurrentUiContextBridge } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { useCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');

afterEach(async () => { standardCleanup(); await account.reset(); });

it.each(['mounted', 'headless'] as const)('settles a cold Account Action that opens a destination from a %s caller', async caller => {
    await account.restore({ accountId: 'draft-owner', machines: [], currentAccount: true, serverIdentityId: 'srv_cold_draft' });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the draft owner Account');
    const execution = { artifactId: 'account-runtime', exportName: 'activate' };
    const authored = definePlugin({ id: 'example.cold-draft', version: '1.0.0', actions: {
        open: { title: 'Open draft', surfaces: ['ui'],
            execution: { target: 'account', account: execution, invokingUi: true },
            inputSchema: defineProtocolObject({ findingId: defineProtocolString() }, { policy: 'closed' }),
            run: async ({ findingId }, context) => {
                if (!context.ui) throw new Error('Expected client Action authoring');
                await context.ui.openSurface('draft', { findingId });
                return { status: 'opened' };
            } },
    } });
    const installed = await installPortableAccountPluginReleaseForTest({
        manifest: authored.manifest, accountLifetime: lifetime, publishProjection: false,
        activate: api => authored.activateAccount(api, execution),
    });
    const { registerCurrentUiContextActionPort } = await import('./currentUiContextActionRuntime');
    const { createCurrentUiContextVoiceToolPort } = await import('./currentUiContextVoiceToolPort');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const opened: unknown[] = [];
    const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readNavigationBinding: () => ({ targetKind: 'app', registerOwner: () => () => {},
                openSurface: async (request, sourceAccount) => {
                    opened.push({ request, sourceAccount });
                    return { ok: true };
                } }),
        }));
    try {
        const execute = createFrontDoorActionExecute();
        const input = { findingId: 'review-finding-11' };
        const action = { pluginId: authored.manifest.id, localId: 'open' };
        const result = await execute('action.invoke', { action, input }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
            ...(caller === 'headless' ? { interactivePresentation: 'unavailable' } : {}),
        });
        if (caller === 'headless') {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'plugin_surface_open_unavailable' });
            expect(opened).toEqual([]);
        } else {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'opened' } });
            expect(opened).toEqual([{ request: { destination: { pluginId: action.pluginId, localId: 'draft' }, input },
                sourceAccount: lifetime.scope }]);
        }
    } finally { unregister(); await installed.dispose(); }
});

it.each([
    { outcome: 'resolved', label: 'opens the tracker entry from a worker card' },
    { outcome: 'refused', label: 'opens the original address when the tracker refuses' },
] as const)('$label', async ({ outcome }) => {
    await account.restore({ accountId: 'report-reader', machines: [], currentAccount: true, serverIdentityId: 'srv_report_reader' });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the report reader Account');
    const { TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1, TriageResolveResourceActionInputV1Schema,
        TriageResolveResourceActionResultV1Schema, readTriageEntryRouteSegmentV1 } = await import('@happier-dev/triage-protocol/v1');
    const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
    const { PluginError } = await import('@happier-dev/plugin-sdk/errors');
    const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
    const { WorkerUpdateCard } = await import('@/components/sessions/work/WorkerUpdateCard');
    const { WorkerDeliverableReferenceV1Schema } = await import('@happier-dev/protocol/sessions/relations/workerUpdateV1');
    const url = 'https://github.com/example/shop/issues/42';
    const item = WorkerDeliverableReferenceV1Schema.parse({ kind: 'source_item', title: 'The stock count is stale',
        address: { kind: 'url', url } });
    const action = TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1;
    const source = { pluginId: 'example.tracker', localId: 'issues' };
    const entryRef = { source, kindId: 'issue', collisionScope: 'example/shop', entryId: '42' };
    const execution = { artifactId: 'account-runtime', exportName: 'activate' };
    const trackerReads: string[] = [];
    const tracker = definePlugin({ id: action.pluginId, version: '1.0.0', actions: {
        [action.localId]: { title: 'Resolve a linked issue', surfaces: ['ui'], readOnly: true,
            execution: { target: 'account', account: execution },
            inputSchema: TriageResolveResourceActionInputV1Schema, resultSchema: TriageResolveResourceActionResultV1Schema,
            run: async input => {
                if (!('kind' in input) || input.kind !== 'conversationAmongLinks' || input.links[0]?.url !== url) {
                    throw new Error('Expected the Task link resolver with the captured issue URL');
                }
                trackerReads.push(input.links[0].url);
                if (outcome === 'refused') throw new PluginError({ code: 'provider_private_repository', message: 'The tracker connection cannot read this issue.' });
                return TriageResolveResourceActionResultV1Schema.parse({ kind: 'resolved', entryRef, sourceInstance: {
                    source, sourceInstanceId: '00000000-0000-4000-8000-000000000001',
                }, locator: { v: 1, webUrl: url } });
            },
        },
    } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: tracker.manifest,
        activate: api => tracker.activateAccount(api, execution), accountLifetime: lifetime, publishProjection: true });
    const opened: unknown[] = [];
    const { serverId } = lifetime.scope;
    const { Linking } = await import('react-native');
    const externalOpen = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    try {
        const screen = await renderScreen(
            <AppSessionTranscriptSourceProvider sessionId="lead" serverId={serverId}>
                <PluginSurfaceDestinationNavigationBindingProvider binding={{ targetKind: 'session', registerOwner: () => () => {},
                    openSurface: async (request, sourceAccount) => {
                        opened.push({ destination: request.destination, entry: readTriageEntryRouteSegmentV1(request.subPath ?? ''),
                            sourceAccount });
                        return { ok: true };
                    } }}>
                    <WorkerUpdateCard serverId={serverId} update={{ v: 1, workerKind: 'execution_run', workerId: 'worker',
                        ownerState: 'succeeded', wake: 'finished', headline: 'Inventory report', result: 'Ready to review',
                        canInspect: false, deliverables: [item] }} />
                </PluginSurfaceDestinationNavigationBindingProvider>
            </AppSessionTranscriptSourceProvider>,
        );
        await screen.pressByTestIdAsync('worker-deliverable:0');
        expect(trackerReads).toEqual([url]);
        if (outcome === 'resolved') {
            expect(opened, screen.getTextContent()).toEqual([{ destination: { pluginId: action.pluginId, localId: 'triage' }, entry: entryRef,
                sourceAccount: lifetime.scope }]);
            expect(externalOpen).not.toHaveBeenCalled();
        } else {
            expect(externalOpen, screen.getTextContent()).toHaveBeenCalledWith(url);
            expect(opened).toEqual([]);
        }
    } finally { externalOpen.mockRestore(); await installed.dispose(); }
});

it('settles an absent captured Account declaration after census despite an unrelated establishing Machine', async () => {
    await account.restore({ accountId: 'receipt-guest', machines: [] });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const execution = { artifactId: 'account-runtime', exportName: 'activate' };
    const authored = definePlugin({ id: 'example.removed-investigation', version: '1.0.0', actions: {
        read: { title: 'Read', surfaces: ['ui'], readOnly: true,
            execution: { target: 'account', account: execution },
            inputSchema: defineProtocolObject({}, { policy: 'closed' }), run: async () => null },
    } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
        activate: api => authored.activateAccount(api, execution), accountLifetime: lifetime, publishProjection: false });
    const expectedAction = Object.values(installed.projection.actionsById)[0]!;
    installed.disable();
    await installed.dispose();
    const { createAppShellPluginUiProjectionPublication } = await import('../plugins/appShellPluginUiProjectionPublication');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } = await import('../plugins/committedPluginUiProjection');
    const { acquireCurrentContributedAction } = await import('./contributedActionInvocation');
    const publication = createAppShellPluginUiProjectionPublication();
    const sources = { accountLifetime: lifetime, availabilityInputs: null, hostBundledUiEnabled: true,
        activeServerId: lifetime.scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
        onlineMachineIds: ['passive-machine'], selectableMachineIds: ['passive-machine'] } as const;
    publication.publishSources(sources);
    function Shell() {
        const defaults = useAppShellPluginUiProjection(value => value);
        return <AppShellPluginUiProjectionValueProvider publication={publication}
            value={{ ...defaults, accountLifetime: lifetime, serverId: lifetime.scope.serverId }} children={null} />;
    }
    const screen = await renderScreen(<Shell />);
    const controller = new AbortController();
    let result: unknown = 'pending';
    const pending = acquireCurrentContributedAction({
        readProjection: () => readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true }),
        identity: { pluginId: authored.manifest.id, localId: 'read' }, expectedAction, waitForExpectedDeclaration: true,
        admission: readCommittedAppShellClientActionAdmission(), scope: lifetime.scope,
        callerLifetime: lifetime, isCurrent: lifetime.isCurrent, signal: controller.signal,
    }).then(value => { result = value; });
    try {
        await act(async () => {});
        expect(result).toBe('pending');
        await act(async () => { publication.publishSources({ ...sources, availabilityInputs: {
            materializations: [], installedPlugins: undefined, accountUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        } }); });
        expect(publication.getSnapshot().accountCensusPending).toBe(false);
        expect(publication.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(true);
        expect(result).toBeNull();
    } finally { controller.abort(); await pending; await screen.unmount(); publication.dispose(); }
});

it.each([
    ['mounted', 'machine'], ['captured', 'machine'], ['captured', 'portable'],
] as const)('executes a cold Account Action from the %s web front door with a %s declaration', async (mode, declarationSource) => {
    await account.restore({ machines: [], currentAccount: true, serverIdentityId: 'srv_cold_account_action' });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Account lifetime');
    const execution = { artifactId: 'account-runtime', exportName: 'activate' };
    const authored = definePlugin({ id: 'example.cold-account-action', version: '1.0.0', actions: {
        start: { title: 'Start', surfaces: ['ui'], readOnly: true,
            execution: { target: 'account', account: execution },
            inputSchema: declarationSource === 'portable'
                ? defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' })
                : defineProtocolObject({}, { policy: 'closed' }),
            run: async () => { throw new Error('The browser should dispatch to the Account Machine'); },
        },
    } });
    const machineId = 'cold-account-machine';
    const action = { pluginId: authored.manifest.id, localId: 'start' };
    const effects: unknown[] = [];
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const boundary = await answerExternalActionAccountForHome(account.home, lifetime.scope.serverId, {
        actionId: 'action.invoke', machineId, tokenEpoch: 0,
        execute(input, context) {
            effects.push({ input, target: context.target });
            return { accountId: lifetime.scope.accountId };
        },
    });
    const installed = await installPortableAccountPluginReleaseForTest({
        manifest: authored.manifest, accountLifetime: lifetime, publishProjection: false,
        activate: api => authored.activateAccount(api, execution),
    });
    if (declarationSource === 'portable') {
        await getInstalledPluginUiClientExecutableComposition().invalidatePlugin(authored.manifest.id);
    }
    const declaration = Object.values(installed.projection.actionsById)[0]!;
    const machineAction = PluginProjectedActionV2Schema.parse(Object.fromEntries(Object.entries(declaration)
        .filter(([key]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, key))));
    if (declarationSource === 'machine') rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: {
        v: 2, generation: 1, installedPackagesById: installed.projection.installedPackagesById,
        actionsById: { [buildQualifiedPluginContributionKey(action)]: machineAction },
    } }));
    const { registerCurrentUiContextActionPort } = await import('./currentUiContextActionRuntime');
    const { createCurrentUiContextVoiceToolPort } = await import('./currentUiContextVoiceToolPort');
    const unregister = mode === 'mounted' ? registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readNavigationBinding: () => null })) : undefined;
    try {
        await account.publishMachines(lifetime.scope.serverId, [createMachineFixture({ id: machineId, activeAt: Date.now(), access: boundary.machine.access,
            installationId: boundary.machine.installationId, installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey })]);
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const input = declarationSource === 'portable' ? { sessionId: 'panel-session' } : {};
        const result = await execute('action.invoke', { action, input }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, executionRunTargetMachineId: machineId,
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
            ...(mode === 'captured' ? { interactivePresentation: 'unavailable' } : {}),
            ...(declarationSource === 'portable' ? { externalActionTarget: { kind: 'machine', machineId } } : {}),
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { accountId: lifetime.scope.accountId } });
        expect(effects).toEqual([{ input: expect.objectContaining({ action, input }),
            target: { kind: 'machine', machineId } }]);
    } finally {
        rpc.state.interceptors.delete(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        unregister?.();
        await installed.dispose();
    }
});

it.each([
    { mode: 'invoke', unavailable: 'refused' },
    { mode: 'observe', unavailable: 'refused' },
    { mode: 'invoke', unavailable: 'missing-artifact' },
    { mode: 'observe', unavailable: 'missing-artifact' },
    { mode: 'invoke', unavailable: 'unknown-plugin' },
    { mode: 'observe', unavailable: 'unknown-plugin' },
    { mode: 'invoke', unavailable: 'unknown-action' },
] as const)('settles $unavailable Account action $mode while an unrelated Machine declaration is establishing', async ({ mode, unavailable }) => {
    await account.restore({ machines: [] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Account lifetime');
    const authored = definePlugin({ id: 'example.refused-investigation', version: '1.0.0', actions: {
        read: { title: 'Read', surfaces: ['ui'], readOnly: true,
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
            inputSchema: defineProtocolObject({}, { policy: 'closed' }), run: async () => null },
    } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
        activate: api => authored.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activate' }), accountLifetime: lifetime });
    const composition = getInstalledPluginUiClientExecutableComposition();
    await composition.invalidatePlugin(authored.manifest.id);
    const platform = resolvePluginUiClientExecutablePlatform();
    const targets = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection: installed.projection }, platform });
    const cache = createPluginReactNativeBundleCache();
    for (const target of targets) cache.putInstalledArtifact({ identity: target.cacheIdentity, bytes: new Uint8Array([47, 47]), format: 'plainJs' });
    // Executable bytes are an external boundary. Admission, activation, refusal
    // publication and the host Action acquisition remain real.
    if (unavailable === 'refused') await composition.reconcile(targets.map(target => ({ pluginId: target.pluginId, pluginVersion: target.pluginVersion,
        hostUiApiRange: target.hostUiApiRange, contributes: target.contributes, target: target.target,
        executionOrigin: target.executionOrigin, cache, identity: target.cacheIdentity, moduleReference: target.moduleReference,
        backend: { backendId: 'commonJs', available: true, async loadInstalledBundle() { throw new Error('Executable unavailable'); } },
        authority: target.authority, accountLifetime: lifetime,
        occurrenceId: Object.values(installed.projection.actionsById)[0]!.occurrenceId, isCurrent: lifetime.isCurrent,
    })));
    const action = Object.values(installed.projection.actionsById)[0]!;
    if (unavailable === 'refused') expect(resolvePluginUiClientActionRefusal({ action, platform })).not.toBeNull();
    // QA #173j has settled Account availability, Machine declarations and no
    // Account-hosted UI artifacts. An unrelated discovery wait cannot supply
    // the requested executable or keep the catalog placeholder pending.
    const projection = unavailable === 'missing-artifact'
        ? { ...installed.projection, reactNativeBundlesById: {} } : installed.projection;
    let port: ReturnType<typeof useCurrentUiContextVoiceToolPort> = null;
    function Probe() { port = useCurrentUiContextVoiceToolPort(); return null; }
    const reader = { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} };
    const serverId = lifetime.scope.serverId;
    function Shell() {
        const defaults = useAppShellPluginUiProjection(value => value);
        return <AppShellPluginUiProjectionValueProvider declarationReady value={{ ...defaults,
            pluginUiProjection: projection, phase: unavailable === 'unknown-action' ? 'establishing' : 'current',
            hasEstablishingMembers: true,
            clientExecutableActivation: { status: 'ready' }, accountLifetime: lifetime, serverId,
        }}><CurrentUiContextBridge publisher={null} reader={reader}><Probe /></CurrentUiContextBridge></AppShellPluginUiProjectionValueProvider>;
    }
    const screen = await renderScreen(<Shell />);
    const current = port as ReturnType<typeof useCurrentUiContextVoiceToolPort>;
    if (!current?.invokeAction || !current.observeAction) throw new Error('Expected invocation and observation ports');
    const controller = new AbortController();
    let result: unknown;
    const request = { action: {
        pluginId: unavailable === 'unknown-plugin' ? 'nope.plugin' : authored.manifest.id,
        localId: unavailable === 'unknown-plugin' ? 'none' : unavailable === 'unknown-action' ? 'undeclared' : 'read',
    }, input: {}, signal: controller.signal };
    const pending = mode === 'invoke' ? current.invokeAction(request).then(value => { result = value; })
        : current.observeAction({ ...request, isCurrent: lifetime.isCurrent, invalidate() {} }).then(
            async observer => { await observer.dispose(); result = { ok: true }; },
            (error: unknown) => { result = { ok: false, code: error !== null && typeof error === 'object' ? Reflect.get(error, 'code') : null }; });
    try {
        await act(async () => {});
        expect(result).toMatchObject({ ok: false, code: mode === 'invoke' ? 'unavailable' : 'contributed_action_unavailable' });
    } finally {
        controller.abort(); await pending; await screen.unmount(); await installed.dispose();
    }
});
