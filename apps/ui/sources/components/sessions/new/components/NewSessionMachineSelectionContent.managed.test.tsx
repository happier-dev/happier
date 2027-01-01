import * as React from 'react';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { createManagedControllerMachineFixture as createMachineFixture, createManagedCpuOptionsFixture, createMachineProvisionerOptionsFixture, createDelegatedManagedPresetFixture, createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const nativeBoundary = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(nativeBoundary.rpc);
});

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

installApprovalCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { resetMachineProjectionReadsForTests } = await import('@/sync/ops/machineContributionRegistryProjection');
// The offers and the review open lazily; a cold import must not spend the quiet budget of the first case's waits.
await import('./machineSelection/ManagedMachineSelectionOffers');
await import('@/components/settings/machines/managed/ManagedOneOffMachineFlow');
beforeEach(async () => {
    await harness.reset(); resetScopedHomeActionExecutorsForTests(); nativeBoundary.rpc.mockReset();
    clearDaemonMergedProjectionCacheForTests(); resetMachineProjectionReadsForTests();
});
afterEach(async () => {
    standardCleanup();
    // Retire the exact Home/Account while its fixture still exists, before the
    // global setup replaces local storage for the next case.
    await harness.reset();
});

describe('ordinary managed machine picker demand', () => {
    it.each([false, true])('reviews and uses a pool-backed preset without reading a controller (other Home: %s)', async (otherHome) => {
        const accountId = otherHome ? 'remote-owner' : 'owner';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: 'srv_compute', accountId, currentAccount: !otherHome });
        const selectedServerId = otherHome ? await harness.addHome({ name: 'Local', serverUrl: 'https://local.example',
            serverIdentityId: 'srv_local', accountId: 'owner', currentAccount: true }) : serverId;
        const descriptor = { id: 'vm', title: 'Virtual machine', icon: 'server' as const, resourceKind: 'VM' as const,
            schemaVersion: 1, launchSchema: { type: 'object' as const, properties: {}, additionalProperties: false },
            resourceSchema: { type: 'object' as const, properties: {}, additionalProperties: false }, platforms: ['linux' as const], prerequisites: [],
            enrollmentRole: 'sandbox' as const, billing: { location: 'cloud' as const, stoppedBilling: 'billed' as const },
            retention: { supportedIntents: ['delete' as const] },
            actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' } };
        const exact = createDelegatedManagedPresetFixture({ preset: { id: 'pooled', homeId: 'srv_compute', revision: 2, name: 'Build guest',
            owner: { kind: 'account', accountId }, controller: { machineId: 'host', installationId: 'installation' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build guest', choices: {} } },
            descriptor, custodianAccountId: accountId, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey, 'base64url') });
        const poolId = '6be84651-2df7-4125-aac4-0d093217b198';
        const preset = ManagedMachinePresetV1Schema.parse({ ...exact, controller: undefined, controllerPoolId: poolId });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
        const { storage } = await import('@/sync/domains/state/storage');
        if (otherHome) {
            const localPreset = ManagedMachinePresetV1Schema.parse({ ...preset, homeId: 'srv_local', owner: { kind: 'account', accountId: 'owner' } });
            harness.answer(selectedServerId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [localPreset] } });
            harness.answer(selectedServerId, '/v1/machines/presets/get', { body: { kind: 'found', preset: localPreset } });
        }
        storage.getState().applyMachines([], true, { sourceServerId: serverId, sourceAccountId: accountId });
        storage.getState().markMachineListSettled(serverId);
        const onSelectManagedMachine = vi.fn();
        const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
        const { ModalProvider } = await import('@/modal');
        const { presentManagedOneOffMachineFlow } = await import('@/components/settings/machines/managed/presentManagedOneOffMachineFlow');
        const presentConfiguration = vi.fn(presentManagedOneOffMachineFlow);
        // The sheet loads when it opens; loading its source for the first time isn't what this case measures.
        await import('@/components/settings/machines/managed/ManagedOneOffMachineFlow');
        const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
            selectedServerId={selectedServerId} recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()}
            onSelectScopedMachine={vi.fn()} onSelectManagedMachine={onSelectManagedMachine} testIdPrefix="pool-picker" showSearch={false}
            presentManagedMachineConfiguration={presentConfiguration} poolSelectionStatus={otherHome
                ? { kind: 'start_preset', homeId: 'srv_compute', serverId, accountId, presetId: 'pooled', poolId }
                : undefined} /></ModalProvider>);
        const diagnostics = () => JSON.stringify({ text: screen.getTextContent(), requests: harness.requests.map(value => [value.serverId, value.path]) });
        if (!otherHome) {
            await waitForHomeGovernance(() => expect(screen.findByTestId('pool-picker-managed-machine:srv_compute:preset:pooled:2'), diagnostics()).not.toBeNull());
            await flushHookEffects();
            await screen.pressByTestIdAsync('pool-picker-managed-machine:srv_compute:preset:pooled:2');
        }
        await waitForHomeGovernance(() => expect(presentConfiguration, diagnostics()).toHaveBeenCalledWith(expect.objectContaining({
            serverId, accountId, preset: expect.objectContaining({ homeId: 'srv_compute', id: 'pooled', revision: 2 }),
        })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.use'), screen.getTextContent()).not.toBeNull());
        // The reviewed preset fixes its choices: the review never claims there are none beside an enabled Use.
        const { t } = await import('@/text');
        expect(screen.getTextContent()).not.toContain(t('managedMachines.options.empty', { provider: 'Virtual machine' }));
        await act(async () => screen.pressByTestId('managed-config.use'));
        expect(onSelectManagedMachine.mock.calls[0]?.[0]).toMatchObject({ selection: { kind: 'preset', homeId: 'srv_compute', id: 'pooled', revision: 2,
            ...(otherHome ? { poolId } : {}) } });
        if (otherHome) expect(onSelectManagedMachine.mock.calls[0]?.[2]).toBe(serverId);
        expect(onSelectManagedMachine.mock.calls[0]?.[0]).not.toHaveProperty('receipt');
        expect(onSelectManagedMachine.mock.calls[0]?.[0].presetOrigin.controller).toBeUndefined();
        expect(harness.requests.filter(request => request.path.includes('machines.provisioners') || request.path.includes('pools/resolve')
            || request.path.includes('pools/list') || request.path.includes('machines.managed.acquire'))).toHaveLength(0);
        expect(nativeBoundary.rpc).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it('mounts current-Home presets and one-off rows beside published artifacts without acquiring', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: 'srv_compute', accountId: 'owner', currentAccount: true });
        const authored = { id: 'launch', homeId: 'srv_compute', revision: 2, name: 'Build guest',
            owner: { kind: 'account' as const, accountId: 'owner' }, controller: { machineId: 'host', installationId: 'installation' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build guest', choices: { cpu: 2 } } };
        const preset = createPlainManagedMachinePresetFixture(authored);
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset, { ...preset, id: 'archived', archivedAt: 1 }] } });
        // The computer that manages the preset has answered.
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createMachineFixture({ id: 'host', installationId: 'installation', activeAt: Date.now() })]);
        if (!preset.opened.launch) throw new Error('Expected the fixture preset launch to be opened');
        const provisioner: MachineProvisionersListResultV1['provisioners'][number] = {
            contribution: preset.opened.launch.provider, occurrenceId: 'occurrence', credentialPurposes: [], acquireExecutionTarget: 'daemon', descriptor: {
            id: 'vm', title: 'Virtual machine', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
            launchSchema: { type: 'object', properties: { cpu: { type: 'integer' } }, required: ['cpu'], additionalProperties: false },
            resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
            billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
            actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
        } };
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: createDelegatedManagedPresetFixture({ preset: authored,
            descriptor: provisioner.descriptor, custodianAccountId: 'owner',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey, 'base64url') }) } });
        // Only the daemon RPC transport is replaced; the real projected-options
        // owner still validates the declaration, occurrence and returned schema.
        const action = PluginProjectedActionV2Schema.parse({ id: 'options', pluginId: provisioner.contribution.pluginId,
            occurrenceId: provisioner.occurrenceId, title: 'Native options', scopes: ['machine'], surfaces: ['cli', 'plugin'],
            execution: { target: 'daemon' }, available: true, dangerLevel: 'safe' });
        const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
            installedPackagesById: { [action.pluginId]: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById['acme.review'], id: action.pluginId } },
            actionsById: { [buildQualifiedPluginContributionKey({ pluginId: action.pluginId, localId: action.id })]: action },
        } });
        nativeBoundary.rpc.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? projection : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
                ? { ok: true, inputSchema: { type: 'object', properties: {}, additionalProperties: false } } : { ok: false, code: 'unsupported' });
        for (const [actionId, result] of [['machines.provisioners.list', { controller: preset.controller, provisioners: [provisioner] }],
            ['machines.provisioners.check', { available: true }],
            ['machines.provisioners.options', createManagedCpuOptionsFixture([{ id: 'small', title: 'Small', cpu: 2 }])]] as const) {
            await answerExternalActionAccountForHome(harness, serverId, { ...authored.controller, actionId, tokenEpoch: 0,
                requesterInvocation: 'optional', execute: () => result });
        }
        const onSelectManagedMachine = vi.fn();
        const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
        const { ModalProvider, Modal } = await import('@/modal');
        const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
            selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]}
            managedPlacementPreset={{ kind: 'preset', homeId: 'srv_compute', presetId: 'launch' }}
            managedPlacementSourceLabel="Inherited from Compute"
            onSelectMachine={vi.fn()} onSelectScopedMachine={vi.fn()} onSelectManagedMachine={onSelectManagedMachine}
            temporaryComputers={[{ serverId, artifactTarget: 'darwin-arm64', selected: false, workspace: null, onSelect: vi.fn() }]}
            testIdPrefix="mixed-picker" showSearch={false} /></ModalProvider>);
        await vi.dynamicImportSettled();
        await flushHookEffects();
        // The demanded reader must be mounted. This fails directly when the picker
        // has no producer, before waiting for the genuine network result to render.
        expect(harness.requestsFor('/v2/account/settings').length).toBeGreaterThan(0);
        await waitForHomeGovernance(() => expect(screen.findByTestId('mixed-picker-managed-machine:srv_compute:preset:launch:2'),
            JSON.stringify({ requests: harness.requests.map(request => request.path), content: screen.getTextContent() })).not.toBeNull());
        expect(screen.findByTestId('mixed-picker-managed-machine:srv_compute:preset:launch:2')?.props.accessibilityState).toMatchObject({ selected: true });
        expect(screen.getTextContent()).toContain('Inherited from Compute');
        expect(screen.findByTestId('mixed-picker-managed-machine:srv_compute:one-off')).not.toBeNull();
        expect(screen.findByTestId('mixed-picker-managed-machine:srv_compute:preset:archived:2')).toBeNull();
        expect(screen.findByTestId(`mixed-picker-temporary-computer:${serverId}:darwin-arm64`)).not.toBeNull();
        expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(1);
        await act(async () => screen.pressByTestId('mixed-picker-managed-machine:srv_compute:preset:launch:2'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.use'),
            JSON.stringify({ catalog: screen.findByTestId('managed-config.catalog')?.props.diagnosticCode,
                error: screen.findByTestId('managed-config.error')?.props.diagnosticCode,
                requests: harness.requests.map(request => request.path) })).not.toBeNull());
        expect(onSelectManagedMachine).not.toHaveBeenCalled();
        expect(harness.requests.some(request => request.path.includes('machines.managed.acquire'))).toBe(false);
        await act(async () => screen.pressByTestId('managed-config.use'));
        expect(onSelectManagedMachine.mock.calls[0]?.[0]).toMatchObject({
            selection: { kind: 'preset', homeId: 'srv_compute', id: 'launch', revision: 2 }, archiveEffect: 'keep' });
        await act(async () => screen.pressByTestId('mixed-picker-managed-machine:srv_compute:preset:launch:2'));
        await act(async () => Modal.hideAll());
        expect(onSelectManagedMachine).toHaveBeenCalledOnce();
        expect(harness.requests.some(request => request.path.includes('machines.managed.acquire'))).toBe(false);
        await screen.unmount();
    });

    it('reopens the selected one-off with its image, name and archive rule', async () => {
        const homeId = 'srv_compute';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: homeId,
            accountId: 'owner', currentAccount: true });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
        const controller = { machineId: 'host', installationId: 'installation' };
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now() })]);
        const schema = { type: 'object' as const, properties: { image: { type: 'string' as const, minLength: 1 } },
            required: ['image'], additionalProperties: false };
        const provisioner: MachineProvisionersListResultV1['provisioners'][number] = {
            contribution: { pluginId: 'custom.compute', localId: 'container' }, occurrenceId: 'occurrence',
            credentialPurposes: [], acquireExecutionTarget: 'daemon', descriptor: {
                id: 'container', title: 'Container', icon: 'server', resourceKind: 'CONTAINER', schemaVersion: 1,
                launchSchema: schema, resourceSchema: { type: 'object', properties: {}, additionalProperties: false },
                platforms: ['linux'], prerequisites: [], enrollmentRole: 'sandbox',
                sessionPlacement: { kind: 'controller-local' },
                billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['delete'] },
                actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
            },
        };
        const action = PluginProjectedActionV2Schema.parse({ id: 'options', pluginId: provisioner.contribution.pluginId,
            occurrenceId: provisioner.occurrenceId, title: 'Native options', scopes: ['machine'], surfaces: ['cli', 'plugin'],
            execution: { target: 'daemon' }, available: true, dangerLevel: 'safe',
            inputHints: { fields: [{ path: 'image', title: 'Container image', widget: 'text', required: true }] },
        });
        const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
            installedPackagesById: { [action.pluginId]: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById['acme.review'], id: action.pluginId } },
            actionsById: { [buildQualifiedPluginContributionKey({ pluginId: action.pluginId, localId: action.id })]: action },
        } });
        nativeBoundary.rpc.mockImplementation(async (request: { method: string }) =>
            request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE ? projection
                : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ ? { ok: true, inputSchema: schema }
                    : { ok: false, code: 'unsupported' });
        const launch = { provider: provisioner.contribution, schemaVersion: 1, name: 'Build container',
            choices: { image: 'node:22-bookworm' } };
        for (const [actionId, result] of [
            ['machines.provisioners.list', { controller, provisioners: [provisioner] }],
            ['machines.provisioners.check', { available: true }],
            ['machines.provisioners.options', createMachineProvisionerOptionsFixture({ base: { launch: launch.choices } })],
        ] as const) {
            await answerExternalActionAccountForHome(harness, serverId, { ...controller, actionId, tokenEpoch: 0,
                requesterInvocation: 'optional', execute: () => result });
        }
        const { createManagedMachineSelectionDraft } = await import('./machineSelection/managedMachineSelection');
        const retention = { kind: 'until-delete' } as const;
        const selected = createManagedMachineSelectionDraft({
            selection: { kind: 'one-off', homeId, launch, retention, wakeOnAcceptedMessage: false },
            receipt: { launch, controller, optionStatus: 'current', prerequisites: [], billing: provisioner.descriptor.billing,
                retentionCapabilities: provisioner.descriptor.retention, retention, wakeOnAcceptedMessage: false },
            archiveEffect: 'delete',
        });
        const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
        const { ModalProvider } = await import('@/modal');
        const { HappierChoiceField, HappierInputField, HappierTextField } = await import('@happier-dev/plugin-ui/presentation');
        const onSelectManagedMachine = vi.fn();
        const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent
            groups={[]} selectedMachine={null} selectedManagedMachine={selected} selectedServerId={serverId}
            recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()} onSelectScopedMachine={vi.fn()}
            onSelectManagedMachine={onSelectManagedMachine} testIdPrefix="one-off-picker" showSearch={false} /></ModalProvider>);
        try {
            const rowId = `one-off-picker-managed-machine:${homeId}:one-off`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)?.props.accessibilityState).toMatchObject({ selected: true }));
            await screen.pressByTestIdAsync(rowId);
            const image = () => screen.tree.findAllByType(HappierInputField).find(node => node.props.field.path === 'image');
            const providerTile = 'managed-picker.provisioners.local.custom.compute/container';
            await waitForHomeGovernance(() => expect(image() || screen.findByTestId(providerTile), screen.getTextContent()).toBeTruthy());
            if (screen.findByTestId(providerTile)) {
                await screen.pressByTestIdAsync(providerTile);
                await screen.pressByTestIdAsync('managed-picker.flow.continue');
            }
            await waitForHomeGovernance(() => expect(image(), screen.getTextContent()).toBeDefined());
            expect(image()?.props.value).toBe(launch.choices.image);
            await screen.pressByTestIdAsync('managed-config.flow.more');
            expect(screen.tree.findAllByType(HappierTextField).find(node => node.props.testID === 'managed-config.flow.name')?.props.value)
                .toBe(launch.name);
            const keep = () => screen.tree.findAllByType(HappierChoiceField)
                .find(node => node.props.testID === 'managed-config.flow.keep:retention');
            expect(keep()?.props.value).toBe('archive:delete');
            await act(async () => keep()!.props.onChange('until-delete'));
            await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.use')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('managed-config.use');
            expect(onSelectManagedMachine.mock.calls[0]?.[0]).toMatchObject({ archiveEffect: 'keep', receipt: { launch, controller } });
        } finally {
            await screen.unmount();
        }
    });

    it('hides new-machine offers when the acquiring Account disables creation', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: 'srv_compute', accountId: 'owner', currentAccount: true });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: false } }, version: 1 } });
        const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
        const screen = await renderScreen(<NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
            selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]}
            onSelectMachine={vi.fn()} onSelectScopedMachine={vi.fn()} onSelectManagedMachine={vi.fn()}
            testIdPrefix="mixed-picker" showSearch={false} />);
        await vi.dynamicImportSettled();
        await flushHookEffects();
        expect(harness.requestsFor('/v2/account/settings').length).toBeGreaterThan(0);
        expect(screen.findByTestId('mixed-picker-managed-machine:srv_compute:one-off')).toBeNull();
        expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(0);
        await screen.unmount();
    });

    it('withdraws old Account launch names while replacement Account settings and launchs are pending', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: 'srv_compute', accountId: 'owner', currentAccount: true });
        const preset = createPlainManagedMachinePresetFixture({ id: 'private-launch', homeId: 'srv_compute', revision: 2, name: 'Old Account private guest',
            owner: { kind: 'account', accountId: 'owner' }, controller: { machineId: 'host', installationId: 'installation' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: { cpu: 2 } } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
        const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
        const screen = await renderScreen(<NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
            selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]}
            onSelectMachine={vi.fn()} onSelectScopedMachine={vi.fn()} onSelectManagedMachine={vi.fn()}
            testIdPrefix="switch-picker" showSearch={false} />);
        await vi.dynamicImportSettled();
        await waitForHomeGovernance(() => expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:private-launch:2'),
            JSON.stringify({ requests: harness.requests.map(request => request.path), content: screen.getTextContent() })).not.toBeNull());
        const previousSettingsReads = harness.requestsFor('/v2/account/settings').length;
        const previousPresetReads = harness.requestsFor('/v1/machines/presets/list').length;
        let releaseSettings!: () => void;
        let releasePresets!: () => void;
        const pendingSettings = new Promise<void>(resolve => { releaseSettings = resolve; });
        const pendingPresets = new Promise<void>(resolve => { releasePresets = resolve; });
        const replacement = createPlainManagedMachinePresetFixture({ id: 'replacement-launch', homeId: preset.homeId,
            revision: preset.revision, name: 'New Account guest', owner: { kind: 'account', accountId: 'replacement' },
            controller: preset.controller, launch: preset.opened.launch });
        harness.answer(serverId, '/v2/account/settings', { body: { content: null, version: 0 }, respondAfter: pendingSettings });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [replacement] }, respondAfter: pendingPresets });
        try {
            await act(async () => harness.switchAccount(serverId, 'replacement'));
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v2/account/settings').length).toBeGreaterThan(previousSettingsReads));
            expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:private-launch:2')).toBeNull();
            expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:one-off')).toBeNull();
            expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(previousPresetReads);
            await act(async () => releaseSettings());
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list').length).toBeGreaterThan(previousPresetReads));
            expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:private-launch:2')).toBeNull();
            expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:replacement-launch:2')).toBeNull();
            await act(async () => releasePresets());
            await waitForHomeGovernance(() => expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:replacement-launch:2')).not.toBeNull());
            expect(screen.findByTestId('switch-picker-managed-machine:srv_compute:preset:private-launch:2')).toBeNull();
        } finally {
            releaseSettings(); releasePresets(); await screen.unmount();
        }
    });
});
