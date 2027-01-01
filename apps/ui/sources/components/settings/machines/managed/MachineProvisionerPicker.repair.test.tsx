import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MachineProvisionerContributionV1Schema, type MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createManagedControllerMachineFixture as createMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createMachineProvisionerOptionsFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { View } from 'react-native';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { CRABBOX_PLUGIN } from '../../../../../../../packages/plugins/machine-crabbox/src/manifest';
import { activate as activateCrabbox } from '../../../../../../../packages/plugins/machine-crabbox/src/activate';
import type { PluginApi, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { runtimeRepairSources } from '../../../../../../../packages/plugins/devcontainer/src/machine/runtimeRepair';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), navigate: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(boundary.rpc);
});
let modalBoundary: ReturnType<typeof import('@/dev/testkit/mocks/modal')['createModalModuleMock']> | undefined;
installApprovalCommonModuleMocks({
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.navigate } }).module,
    // Native presentation is the boundary. Mount the real dialog and settle the real Interaction owner through its public control.
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const modal = modalBoundary ??= createModalModuleMock({ renderCustomModals: true, settleTransientConfirmations: false });
        return modal.module;
    },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { t } = await import('@/text');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { resetMachineProjectionReadsForTests } = await import('@/sync/ops/machineContributionRegistryProjection');
const { useDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/useDaemonMergedProjectionInputs');
beforeEach(async () => {
    await harness.reset(); resetScopedHomeActionExecutorsForTests(); clearDaemonMergedProjectionCacheForTests(); resetMachineProjectionReadsForTests();
    boundary.rpc.mockReset(); boundary.navigate.mockReset();
});
afterEach(standardCleanup);
function ProjectionReadiness(props: Readonly<{ serverId: string }>) {
    const projection = useDaemonMergedProjectionInputs({ sections: 'complete', serverId: props.serverId, machineId: 'controller' });
    return <View testID="managed-repair.projection" accessibilityLabel={projection.phase} accessibilityHint={projection.failureReason} />;
}

function PublishCommands() {
    const commands = useCurrentUiContextComposedCommands();
    usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
    return null;
}

describe('mounted provisioner repair', () => {
    it.each(['picker', 'guide', 'flow.guide', 'flow.continue', 'crabbox', 'configuration', 'configuration.optionsPrerequisite', 'approval.picker', 'configuration.approval', 'missingWithoutRepair', 'repairUnavailable', 'configuration.repairUnavailable', 'projectionOffline', 'projectionTransportUnavailable'] as const)('runs the declared prerequisite repair from %s on the selected controller after confirmation and rechecks', async scenario => {
        const surface = scenario.startsWith('configuration') ? 'configuration' : 'picker';
        const isFlow = scenario === 'flow.guide' || scenario === 'flow.continue';
        const optionsPrerequisite = scenario === 'configuration.optionsPrerequisite';
        const needsApproval = scenario.includes('approval');
        const repairUnavailable = scenario.endsWith('repairUnavailable');
        const projectionFailure = scenario === 'projectionOffline' ? 'machine-unavailable'
            : scenario === 'projectionTransportUnavailable' ? 'transport-unavailable' : undefined;
        const serverId = await harness.addHome({ name: 'Build', serverUrl: `https://build-${scenario}.example`, serverIdentityId: `srv_build_${scenario}`, accountId: 'owner', currentAccount: true });
        const bindsApprovalNavigation = scenario === 'approval.picker';
        await harness.addHome({ name: 'Other', serverUrl: 'https://other.example', serverIdentityId: 'srv_other', accountId: 'other',
            ...(bindsApprovalNavigation ? { active: false } : {}) });
        const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        onTestFinished(clearPluginAccountAvailabilityProjection);
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
            // This fixture supplies the controller's daemon projection below, not a complete Account plugin census.
            snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] } });
        const machine = createMachineFixture({ id: 'controller', installationId: 'installation', activeAt: Date.now() });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
        const machineRow = { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine }),
            installationId: 'installation' };
        const isCrabbox = scenario === 'crabbox';
        const contribution = isCrabbox ? { pluginId: CRABBOX_PLUGIN.manifest.id, localId: 'crabbox' } : { pluginId: 'custom.compute', localId: 'native' };
        const action = { pluginId: contribution.pluginId, localId: isCrabbox ? 'install' : 'repair' };
        const repairInput: PluginJsonValueV2 = isCrabbox ? {} : { tool: 'native-vm' };
        let crabboxCheck: unknown;
        if (isCrabbox) {
            const handlers = new Map<string, ActionHandler>();
            // Registration and host dependency/Account services are the ABI boundaries;
            // the authored plugin check produces the prerequisite shown by the real UI.
            await activateCrabbox({ actions: { register(id: string, handler: ActionHandler) { handlers.set(id, handler); return { dispose() {} }; } },
                connectedAccounts: { register() {} } } as unknown as PluginApi);
            crabboxCheck = await handlers.get('check')!({}, { services: {
                connectedAccounts: { getBinding: async () => null },
                managedServices: { dependencies: { status: async () => ({ state: 'missing', id: 'crabbox-cli', supported: true }) } },
            } } as unknown as PluginInvocationContext);
        }
        const provisioner: MachineProvisionersListResultV1['provisioners'][number] = { contribution, occurrenceId: 'native-occurrence', credentialPurposes: [], acquireExecutionTarget: 'daemon' as const, descriptor: {
            id: contribution.localId, title: 'Native compute', icon: 'magic-wand', resourceKind: 'VM', schemaVersion: 1,
            launchSchema: { type: 'object', properties: {}, additionalProperties: false }, resourceSchema: { type: 'object', properties: {}, additionalProperties: false },
            sessionPlacement: { kind: 'controller-local' },
            platforms: ['darwin'], prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
            actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
        } };
        if (isCrabbox) {
            const descriptor = CRABBOX_PLUGIN.manifest.contributes.machineProvisioners?.find(entry => entry.id === contribution.localId);
            if (!descriptor) throw new Error('Crabbox provisioner declaration missing');
            provisioner.descriptor = MachineProvisionerContributionV1Schema.parse(descriptor);
        }
        const declaredRepair = isCrabbox ? CRABBOX_PLUGIN.manifest.contributes.actions?.find(entry => entry.id === action.localId) : undefined;
        const executionOrigin = { serverIdentityId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId,
            materializationRef: { pluginId: action.pluginId, machineId: 'controller', materializationId: 'repair-installation' } };
        const projectedAction = PluginProjectedActionV2Schema.parse({ id: action.localId, pluginId: action.pluginId, occurrenceId: 'repair-occurrence',
            title: 'Repair native compute', scopes: ['global'], surfaces: ['ui'], execution: repairUnavailable
                ? { target: 'client', client: { artifactId: 'repair-client', exportName: 'activate' }, platforms: ['web', 'ios', 'android'] }
                : { target: 'daemon' }, executionOrigin, available: true,
            dangerLevel: 'writesLocal', confirmation: { title: 'Repair native compute?', body: 'This changes the selected computer.' },
            ...(declaredRepair ? { id: declaredRepair.id, title: declaredRepair.title, scopes: declaredRepair.scopes,
                surfaces: declaredRepair.surfaces, execution: declaredRepair.execution,
                dangerLevel: declaredRepair.dangerLevel, confirmation: declaredRepair.confirmation } : {}) });
        const optionsId = provisioner.descriptor.actions.options;
        if (!optionsId) throw new Error('The repair fixture declares a native options role');
        const optionsIdentity = { pluginId: contribution.pluginId, localId: optionsId };
        const projectedOptions = PluginProjectedActionV2Schema.parse({ id: optionsIdentity.localId, pluginId: optionsIdentity.pluginId,
            occurrenceId: 'options-occurrence', title: 'Native options', scopes: ['machine'], surfaces: ['cli', 'plugin'],
            execution: { target: 'daemon' }, executionOrigin, available: true, dangerLevel: 'safe' });
        const projectionResponse = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
            installedPackagesById: { [action.pluginId]: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById['acme.review'], id: action.pluginId } },
            actionsById: { [buildQualifiedPluginContributionKey(action)]: projectedAction,
                [buildQualifiedPluginContributionKey(optionsIdentity)]: projectedOptions },
        } });
        let repaired = false;
        let repairAttempts = 0;
        let canFinishFlowSetup = false;
        let releaseRepair: (() => void) | undefined;
        const repairResponse = scenario === 'picker' ? new Promise<void>(resolve => { releaseRepair = resolve; }) : undefined;
        onTestFinished(() => releaseRepair?.());
        let settleRepairApproval: (() => Promise<void>) | undefined;
        boundary.rpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                if (scenario === 'projectionOffline') throw createRpcCallError({ error: 'machine_unavailable', errorCode: RPC_ERROR_CODES.FORBIDDEN,
                    failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } });
                if (scenario === 'projectionTransportUnavailable') throw createRpcCallError({ error: 'Reply unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE });
                return projectionResponse;
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true,
                inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
            return { ok: false, code: 'unsupported' };
        });
        // The Home/daemon HTTP response and Artifact persistence are system boundaries.
        // The real raw-Action transport, continuation and mounted presentation stay composed.
        const repairBoundary = await answerExternalActionAccountForHome(harness, serverId, {
            machineId: machine.id, installationId: 'installation', actionId: 'action.invoke', tokenEpoch: 0,
            failure: result => result === null ? { errorCode: 'repair_failed', error: 'Could not open provider setup' } : null,
            execute: async (input, { envelope }) => {
                if (isFlow && ++repairAttempts === 1) return null;
                if (!needsApproval) {
                    await repairResponse;
                    repaired = true;
                    return { repaired: true };
                }
                const executed = StoredApprovalRequestSchema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
                    createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId: 'action.invoke', actionArgs: input,
                    summary: 'Repair native compute', decision: { kind: 'approve', decidedAtMs: 2 },
                    execution: { executedAtMs: 2, ok: true, result: { repaired: true } },
                    executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                        serverId, serverIdentityId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner', machineId: 'controller',
                        target: envelope.target, actionId: 'action.invoke', requestId: envelope.requestId } });
                const open = StoredApprovalRequestSchema.parse({ ...executed, status: 'open', decision: undefined, execution: undefined });
                const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                const account = await captureLazyActionAccountContext(serverId);
                let artifactId: string;
                try { artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(open), JSON.stringify(open)); }
                finally { account.dispose(); }
                settleRepairApproval = async () => {
                    repaired = true;
                    const account = await captureLazyActionAccountContext(serverId);
                    try { await account.updateArtifact(artifactId, buildApprovalRequestArtifactHeaderV1(executed), JSON.stringify(executed)); }
                    finally { account.dispose(); }
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    publishHomeAccountChange(serverId, [artifactId], { changeKinds: ['artifact'] });
                };
                return { kind: 'approval_request_created', actionId: 'action.invoke', artifactId };
        } });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: machine.id, installationId: 'installation', actionId: 'machines.provisioners.list', tokenEpoch: 0,
            execute: async () => ({ controller: { machineId: machine.id, installationId: 'installation' }, provisioners: [provisioner] }),
        });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: machine.id, installationId: 'installation', actionId: 'machines.provisioners.check', tokenEpoch: 0,
            requesterInvocation: 'optional',
            execute: async () => (repaired && scenario !== 'guide' && (!isFlow || canFinishFlowSetup)) || optionsPrerequisite ? { available: true } : isCrabbox ? crabboxCheck : {
                available: false, ...(scenario === 'flow.continue' ? { code: 'credential_unavailable' } : {}),
                prerequisites: [{ requirement: { kind: 'systemTool', id: 'native-vm' }, status: 'unavailable',
                  ...(scenario === 'picker' ? { setupSources: runtimeRepairSources() } : {}),
                  ...(scenario === 'missingWithoutRepair' ? {} : { repairAction: { action, input: { tool: 'native-vm' } } }) }],
            },
        });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: machine.id, installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            requesterInvocation: 'optional',
            execute: async () => optionsPrerequisite ? createMachineProvisionerOptionsFixture({
                base: { launch: {}, available: repaired, prerequisites: repaired ? [] : [{ requirement: { kind: 'systemTool', id: 'native-vm' },
                    status: 'unavailable', repairAction: { action, input: repairInput } }] } }) : createMachineProvisionerOptionsFixture(),
        });
        // Keep the declared controller capabilities and the carrier's actual installation key together.
        const installedMachineRow = { ...machineRow, installationMlDsa65PublicKey: repairBoundary.machine.installationMlDsa65PublicKey };
        harness.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === installedMachineRow.id ? installedMachineRow : null).json(),
        }) });
        const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
        const { ManagedMachineConfigurationView } = await import('./ManagedMachineConfigurationView');
        const { ModalProvider } = await import('@/modal');
        function FlowPicker() {
            const [footer, setFooter] = React.useState<React.ReactNode>(null);
            return <>
                <MachineProvisionerPicker serverId={serverId} flow={{ setFooter, onLeave: () => {} }} />
                {footer}
            </>;
        }
        const contents = <ModalProvider><ListPresentationProvider value="page"><ProjectionReadiness serverId={serverId} />{isFlow ? <FlowPicker />
            : surface === 'picker' ? <MachineProvisionerPicker serverId={serverId} />
            : <ManagedMachineConfigurationView serverId={serverId} provisioner={buildQualifiedPluginContributionKey(contribution)}
                {...(optionsPrerequisite ? { initialEnrollmentIdentity: { kind: 'existingUser', role: 'adopted' } as const } : {})}
                initialController={{ machineId: 'controller', installationId: 'installation' }} />}</ListPresentationProvider></ModalProvider>;
        const screen = bindsApprovalNavigation ? await (async () => {
            const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            const { storage } = await import('@/sync/domains/state/storage');
            const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
            storage.setState({ profileScope: scope, settingsScope: scope });
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            return renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                <PublishCommands />{contents}
            </CurrentUiContextCommandsProvider>);
        })() : await renderScreen(contents);
        // The picker resolves the published controller; configuration receives the selected controller handoff.
        // Crabbox is local only once its local container is chosen, so its card starts among the cloud sandboxes.
        const group = !isCrabbox && provisioner.descriptor.sessionPlacement?.kind === 'controller-local' ? 'local' : 'cloud-sandboxes';
        const card = surface === 'picker' ? `managed-picker.provisioners.${group}.${buildQualifiedPluginContributionKey(contribution)}.action`
            : 'managed-config.repair:systemTool:native-vm';
        const cardOf = () => screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards)
            .find(entry => entry.id === buildQualifiedPluginContributionKey(contribution));
        if (scenario === 'missingWithoutRepair') {
            await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.card?.id === buildQualifiedPluginContributionKey(contribution)
                && node.props.card?.status?.tone === 'none' && node.props.card?.action?.disabled === true).length).toBeGreaterThan(0));
            expect(boundary.navigate).not.toHaveBeenCalled();
            await screen.unmount();
            return;
        }
        // A sent check is not a settled surface. Press only the actual declared repair, not its prior Choose action.
        await waitForHomeGovernance(() => {
            if (surface === 'picker') {
                const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards)
                    .map(card => ({ id: card.id, action: card.action.kind, tone: card.status.tone, label: card.status.label }));
                expect(cards, JSON.stringify({ cards, states: screen.tree.findAll(node => node.props.diagnosticCode)
                    .map(node => ({ testID: node.props.testID, code: node.props.diagnosticCode, title: node.props.title })),
                    requests: harness.requests.map(request => request.path) })).toContainEqual(expect.objectContaining({
                    id: buildQualifiedPluginContributionKey(contribution), action: 'repair', tone: 'none' }));
            }
            else expect(screen.findByTestId(card) !== null || screen.findByTestId('managed-config.error') !== null
                || screen.findByTestId('managed-config.catalog')?.props.kind === 'error').toBe(true);
        });
        const flowTileId = `managed-picker.provisioners.local.${buildQualifiedPluginContributionKey(contribution)}`;
        const flowStepId = `managed-picker.provisioners.${buildQualifiedPluginContributionKey(contribution)}`;
        if (scenario === 'flow.continue') await screen.pressByTestIdAsync(flowTileId);
        const repairControl = scenario === 'flow.guide' ? `${flowStepId}.guide`
            : scenario === 'flow.continue' ? 'managed-picker.flow.continue'
            : screen.findByTestId(card) ? card : card.replace(/\.action$/, '');
        expect({ repairRow: screen.findByTestId(repairControl) !== null,
            catalog: screen.tree.findAll(node => node.props.testID === 'managed-config.catalog').map(node => ({ kind: node.props.kind, code: node.props.diagnosticCode })),
            error: screen.tree.findAll(node => node.props.testID === 'managed-config.error').map(node => ({ kind: node.props.kind, title: node.props.title })) }).toMatchObject({ repairRow: true });
        await waitForHomeGovernance(() => expect(boundary.rpc.mock.calls.some(([request]) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toBe(true));
        await waitForHomeGovernance(() => expect(['ready', 'unsupported', 'error']).toContain(screen.findByTestId('managed-repair.projection')?.props.accessibilityLabel));
        expect(screen.findByTestId('managed-repair.projection')?.props).toMatchObject(projectionFailure
            ? { accessibilityLabel: 'error', accessibilityHint: projectionFailure }
            : { accessibilityLabel: 'ready', accessibilityHint: undefined });
        const checksBeforeRepair = harness.requestsFor('/v1/actions/machines.provisioners.check').length;
        if (scenario === 'picker') {
            const key = buildQualifiedPluginContributionKey(contribution);
            const offered = screen.tree.findAll(node => Array.isArray(node.props.cards))
                .flatMap(node => node.props.cards).find(entry => entry.id === key);
            expect(offered).toMatchObject({ setupSources: runtimeRepairSources(),
                repairAction: { action, input: { tool: 'native-vm' } } });
        }
        if (optionsPrerequisite) expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(true);
        await act(async () => { void screen.pressByTestId(repairControl); });
        if (projectionFailure) {
            const failureId = `managed-picker.provisioners.local.${buildQualifiedPluginContributionKey(contribution)}.repairFailure`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(failureId)).not.toBeNull());
            const { t } = await import('@/text');
            const failureCards = screen.tree.findAll(node => node.props.testID === failureId && node.props.diagnosticCode === projectionFailure);
            expect(failureCards.length).toBeGreaterThan(0);
            expect(cardOf()?.repairPending).toBeUndefined();
            expect(failureCards.some(node => node.props.title === t('settingsProviders.detail.machineOffline')))
                .toBe(projectionFailure === 'machine-unavailable');
            expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
            await screen.unmount();
            return;
        }
        if (repairUnavailable) {
            const failureId = surface === 'picker'
                ? `managed-picker.provisioners.local.${buildQualifiedPluginContributionKey(contribution)}.repairFailure` : 'managed-config.repairFailure';
            await waitForHomeGovernance(() => expect(screen.findByTestId(failureId)).not.toBeNull());
            expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
            expect(screen.findByTestId('managed-config.error')).toBeNull();
            expect(screen.tree.findAll(node => node.props.testID === failureId
                && node.props.diagnosticCode === 'plugin_surface_client_action_unavailable').length).toBeGreaterThan(0);
            if (surface === 'picker') expect(cardOf()?.repairPending).toBeUndefined();
            expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
            expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(checksBeforeRepair);
            await screen.unmount();
            return;
        }
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.findByTestId('app-shell-confirmation-confirm') !== null || boundary.navigate.mock.calls.length > 0
                || settleRepairApproval !== undefined
                || screen.tree.findAll(node => node.props.testID?.endsWith?.('.repairFailure')).length > 0
                || screen.findByTestId('managed-picker.unavailable') !== null || screen.findByTestId('managed-config.error') !== null).toBe(true);
        });
        expect(screen.findByTestId('managed-picker.unavailable')?.props.diagnosticCode).toBeUndefined();
        expect({ confirmReady: screen.findByTestId('app-shell-confirmation-confirm') !== null, navigation: boundary.navigate.mock.calls,
            error: screen.tree.findAll(node => node.props.testID === 'managed-picker.unavailable' || node.props.testID?.endsWith?.('.repairFailure')).map(node => node.props.diagnosticCode) })
            .toEqual({ confirmReady: true, navigation: [], error: [] });
        expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
        await act(async () => { void screen.pressByTestId('app-shell-confirmation-confirm'); });
        if (scenario === 'picker') {
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/action.invoke')).toHaveLength(1));
            expect(repaired).toBe(false);
            expect(cardOf()).toMatchObject({ repairPending: true, action: { disabled: true } });
            await act(async () => { releaseRepair!(); });
            await waitForHomeGovernance(() => expect(cardOf()?.repairPending).toBeUndefined());
        }
        if (isFlow) {
            const failureId = `${flowTileId}.repairFailure`;
            await waitForHomeGovernance(() => {
                expect(screen.tree.findAll(node => node.props.testID === failureId
                    && node.props.diagnosticCode === 'repair_failed').length).toBeGreaterThan(0);
            });
            await screen.pressByTestIdAsync(repairControl);
            await waitForHomeGovernance(() => expect(screen.findByTestId('app-shell-confirmation-confirm')).not.toBeNull());
            await act(async () => { void screen.pressByTestId('app-shell-confirmation-confirm'); });
            await waitForHomeGovernance(() => expect(cardOf()?.action).toMatchObject({
                kind: 'retry', label: t('machinePresets.setup.tab.checkAgain'),
            }));
            expect(screen.findByTestId(failureId)).toBeNull();
            canFinishFlowSetup = true;
            await screen.pressByTestIdAsync(`${flowStepId}.retry`);
            await waitForHomeGovernance(() => expect(cardOf()?.status.tone).toBe('ready'));
            expect(screen.findByTestId(failureId)).toBeNull();
            await screen.unmount();
            return;
        }
        if (needsApproval) {
            await waitForHomeGovernance(() => expect(settleRepairApproval).toBeTypeOf('function'));
            const approvalId = surface === 'picker' ? 'managed-picker.approval' : 'managed-config.approval';
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(screen.findByTestId(approvalId) !== null
                    || harness.requestsFor('/v1/actions/machines.provisioners.check').length > checksBeforeRepair
                    || screen.tree.findAll(node => node.props.testID?.endsWith?.('.repairFailure')).length > 0).toBe(true);
            });
            expect({ approvalPresented: screen.findByTestId(approvalId) !== null,
                failures: screen.tree.findAll(node => node.props.testID?.endsWith?.('.repairFailure') && node.props.diagnosticCode)
                    .map(node => node.props.diagnosticCode),
                checks: harness.requestsFor('/v1/actions/machines.provisioners.check').length - checksBeforeRepair,
            }).toEqual({ approvalPresented: true, failures: [], checks: 0 });
            expect(repaired).toBe(false);
            expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(checksBeforeRepair);
            if (bindsApprovalNavigation) {
                const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                const executor = createDefaultActionExecutor();
                const readCommands = async () => {
                    const result = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
                    if (!result.ok) throw new Error(`Expected picker current context, got ${result.errorCode}`);
                    return CurrentUiContextSnapshotV1Schema.parse(result.result).commands;
                };
                const [approval] = harness.artifacts(serverId).list();
                if (!approval) throw new Error('Expected the persisted Controller repair approval');
                const expectedRoute = buildApprovalHref(approval.id, serverId);
                await screen.pressByTestIdAsync(`${approvalId}.action`);
                expect(boundary.navigate.mock.calls).toEqual([[expectedRoute]]);
                const inventory = await readCommands();
                expect(inventory.map(command => command.title)).toEqual([t('approvals.details')]);
                const commandId = inventory[0]!.id;
                await act(async () => {
                    expect(await executor.execute('ui.current_context.command.invoke', { commandId }, { surface: 'agent' }))
                        .toMatchObject({ ok: true });
                });
                expect(boundary.navigate.mock.calls).toEqual([[expectedRoute], [expectedRoute]]);
                await act(async () => { await settleRepairApproval!(); });
                await waitForHomeGovernance(() => expect(screen.findByTestId(approvalId)).toBeNull());
                expect(await readCommands()).toEqual([]);
                expect(await executor.execute('ui.current_context.command.invoke', { commandId }, { surface: 'agent' }))
                    .toMatchObject({ ok: false });
            } else await act(async () => { await settleRepairApproval!(); });
        }
        if (scenario === 'guide') {
            // The guide opened but the tool is still missing: the card asks to look again instead of offering the guide once more.
            const { t } = await import('@/text');
            const key = buildQualifiedPluginContributionKey(contribution);
            const cardOf = () => screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards).find(entry => entry.id === key);
            await waitForHomeGovernance(() => expect(cardOf()?.action).toMatchObject({ kind: 'retry', label: t('machinePresets.setup.tab.checkAgain') }));
            const checks = harness.requestsFor('/v1/actions/machines.provisioners.check').length;
            await act(async () => screen.pressByTestId(repairControl));
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.check').length).toBeGreaterThan(checks));
            await waitForHomeGovernance(() => expect(cardOf()?.action.kind).toBe('repair'));
            await screen.unmount();
            return;
        }
        await waitForHomeGovernance(() => expect(repaired || screen.findByTestId('managed-picker.unavailable') !== null
            || screen.findByTestId('managed-config.error') !== null).toBe(true));
        expect(screen.findByTestId('managed-picker.unavailable')?.props.diagnosticCode
            ?? screen.findByTestId('managed-config.error')?.props.diagnosticCode).toBeUndefined();
        expect(repaired).toBe(true);
        const invocation = harness.requestsFor('/v1/actions/action.invoke')[0];
        expect(invocation?.input).toMatchObject({
            machineId: 'controller',
            envelope: {
                target: { kind: 'machine', machineId: 'controller' },
                input: { action, input: repairInput, expectedContributorOccurrenceId: 'repair-occurrence' },
            },
        });
        expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/actions/machines.provisioners.check').length).toBeGreaterThan(checksBeforeRepair);
            if (surface === 'picker') expect(screen.tree.findAll(node => node.props.card?.id === buildQualifiedPluginContributionKey(contribution)
                && node.props.card?.status?.tone === 'ready' && node.props.card?.action?.kind === 'choose').length).toBeGreaterThan(0);
            else {
                expect(screen.findByTestId('managed-config')).not.toBeNull();
                expect(screen.findByTestId(card)).toBeNull();
                expect(screen.findByTestId('managed-config.error')).toBeNull();
                if (optionsPrerequisite) expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(false);
            }
        });
        expect(harness.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
        expect(boundary.navigate).toHaveBeenCalledTimes(bindsApprovalNavigation ? 2 : 0);
        await screen.unmount();
    });
});
