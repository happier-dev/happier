import { bridgePackagedHostModules, packaged } from './triageBundledActions.test-support';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';


vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async input => {
        const reply = packaged.machineRpc(input);
        if (reply !== undefined) return reply;
        throw new Error('No Machine is selected');
    });
});

// Expo is the native HTTP leaf; keep the same real Account request harness.
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => account.home.request(input, init)));

const account = createProviderSettingsAccountHarness();
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('./projection');
const { resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { readPluginUiAccountExecutableOrigin } = await import('@/components/plugins/reactNative/executableModuleHost');
const { createPluginUiProjectedActionResolver } = await import('@/sync/domains/plugins/ui/projection');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');

afterEach(async () => {
    clearPluginAccountAvailabilityProjection();
    await account.reset();
});

it('opens Investigate on first use while the bundled Account declaration supersedes the Machine Action', async () => {
    const machineId = 'investigation-machine';
    const serverIdentityId = 'srv_triage_investigate_first_use';
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const { replaceMachineAdministrationTargetPreferencesFixture } = await import('@/dev/testkit/fixtures/machineAdministrationFixture');
    const { pluginArtifactTransferDaemonState } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState,
        presenceProtocolVersion: 1 });
    await account.restore({ currentAccount: true, serverIdentityId, machines: [machine],
        features: createRootLayoutFeaturesResponse({ features: { machines: { enabled: true }, plugins: { enabled: true,
            ui: { enabled: true, reactNativeBundles: { enabled: true } } } } }) });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    await publishMachineInventoryForTest(scope, [machine]);
    replaceMachineAdministrationTargetPreferencesFixture(scope, { [`plugin.runOn:${declaration.pluginId}`]: { serverIdentityId, machineId } });
    const bundle = await declaration.loadDeclaration!();
    packaged.readTriageDeclarationBytes.mockClear();
    const { pluginId, pluginVersion, packageName } = declaration;
    const { TRIAGE_NATIVE_FAILURE_ACTION_LOCAL_ID_V1: actionId } = await import('../../../../../../../packages/plugins/triage/src/actions/nativeFailureProtocol');
    const { DEPLOYMENT_FIX_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
    const actions = bundle.normalizedManifest!.contributes.actions;
    const action = actions.find(row => row.id === actionId)!;
    if (action.execution.target !== 'client') throw new Error('Expected the native Triage Action');
    const occurrenceId = 'triage-machine-occurrence';
    const sourceCustody = { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName } } as const;
    const executionOrigin = { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } };
    const { PluginProjectionV2Schema, DaemonPluginActionSchemasReadResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { resolvePluginUiClientExecutablePlatform, usePluginUiProjectionCurrentness } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
    const { derivePluginReactNativeBundleCacheKey } = await import('@/components/plugins/reactNative/bundleCache');
    const platform = resolvePluginUiClientExecutablePlatform();
    const entry = action.execution.client;
    const artifactGraph = bundle.artifactGraphs!.find(graph => graph.artifactId === entry.artifactId)!;
    const artifactDigest = artifactGraph.digest;
    // The native module registers every Action declared for its artifact in one activation.
    const moduleActions = actions.filter(row => row.execution.target === 'client' && row.execution.client.artifactId === entry.artifactId);
    const actionsById = Object.fromEntries(moduleActions.map(({ inputSchema, resultSchema, ...row }) => [`${pluginId}/${row.id}`, {
        ...row, pluginId, occurrenceId, executionOrigin, available: true,
        authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
    }]));
    const entriesById = Object.fromEntries(moduleActions.map(row => {
        const id = `reactNativeBundle:${pluginId}:${row.id}`;
        return [id, { id, pluginId, contributionKind: 'reactNativeBundle', contributionId: row.id,
            occurrenceId, executionOrigin, generatedOwnerKind: 'clientContribution', artifactGraph,
            entry: { artifactId: entry.artifactId, exportName: entry.exportName }, artifactSelectionOwner: 'daemonProjection',
            runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' }, cacheIdentity: { artifactDigest },
                cacheKey: derivePluginReactNativeBundleCacheKey({ pluginId, contributionId: row.id, artifactId: entry.artifactId, artifactDigest, platform }) },
        }];
    }));
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Triage', version: pluginVersion, enabled: true,
            source: { kind: 'bundled', locator: packageName }, occurrenceId, sourceCustody, executionOrigin } },
        actionsById, familiesById: { pluginUi: { family: 'pluginUi', entriesById } },
    });
    const availability = readPluginAccountAvailability(scope);
    const readCurrentAction = () => createPluginUiProjectedActionResolver(readCurrentAppShellPluginUiProjection({ scope,
        declarationsOnly: true })?.actionsById)({ pluginId, localId: actionId });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, snapshots: [], materializations: [],
        intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
            hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [], intent: { pluginId,
                desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: declaration.collectionContracts,
                revision: 'first-use-investigation' } }) }] } });
    account.home.answer(account.serverId, `GET /v1/account/plugin-storage/${encodeURIComponent(pluginId)}`, { body: { status: 'absent' } });
    const { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    function PresentedMachineCatalog() {
        usePluginUiProjectionCurrentness({ machineId, serverId: scope.serverId });
        React.useEffect(() => subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}), []);
        return null;
    }
    packaged.machineRpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            const oldAction = readCurrentAction()!;
            const replacedRegistration = resolvePluginUiClientActionRegistration({ action: oldAction, platform });
            // Hold the Machine schema response while the real Account owner publishes its declaration.
            await act(async () => { await availability.ensureCurrentAccountExecution(pluginId); });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readPluginUiAccountExecutableOrigin(readCurrentAction())).not.toBeNull();
                expect(replacedRegistration?.registration.lifecycle.signal.aborted).toBe(true);
            });
            return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: action.inputSchema, outputSchema: action.resultSchema });
        }
        throw new Error(`Unexpected Machine method ${request.method}`);
    });
    const { createAccountNoticeInvestigation } = await import('@/hooks/inbox/accountNoticeInvestigation');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const subject = { kind: 'deploymentReceipt', serverId: scope.serverId, environmentId: 'environment', deploymentId: 'failed-receipt' } as const;
    await bridgePackagedHostModules([...packaged.hostModules]);
    const screen = await renderMountedCurrentUiContext(<PresentedMachineCatalog />, { withAppShellActions: true });
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(packaged.machineRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            }));
            const action = readCurrentAction();
            expect(action?.occurrenceId).toBe(occurrenceId);
            expect(action && resolvePluginUiClientActionRegistration({ action, platform })).toBeTruthy();
        });
        expect(packaged.readTriageDeclarationBytes).not.toHaveBeenCalled();
        const investigation = createAccountNoticeInvestigation({ scope, isCurrent: () => true,
            execute: createFrontDoorActionExecute(), binding: { pluginId, action: actionId } });
        const result = await investigation.readAgentActions(subject, true);
        expect(packaged.readTriageDeclarationBytes).toHaveBeenCalledTimes(1);
        expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ actionId: DEPLOYMENT_FIX_DEPLOY_ACTION_ID_V1 })]));
    } finally {
        await screen.unmount();
    }
});
