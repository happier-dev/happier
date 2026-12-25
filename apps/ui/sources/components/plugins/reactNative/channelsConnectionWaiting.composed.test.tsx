import { Buffer } from 'node:buffer';
import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createManagedControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { completePresentationPluginUiDataClient } from '@/dev/testkit/pluginUiDataClient';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createPluginActionCallerContext } = await import('@/components/plugins/surfaces/pluginActionCallerContext');
const { createMountedPluginUiPresentationHost } = await import('@/components/plugins/surfaces/mountedPluginUiPresentationHost');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('./hostApi');
const { renderSurface } = await import('../../../../../../packages/plugins/channels/src/ui/renderSurface');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

const HOME_ID = 'srv_channels_wait';
const CONTROLLER = { machineId: 'controller', installationId: 'installation' };
/** Statuses the page got, so "nothing waits" is read from an answer and never from a failed read. */
let statusesRead = 0;
const adapters: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>[] = [];
let serverId: string;

beforeEach(async () => {
    statusesRead = 0;
    machineRpc.mockReset();
    await home.reset();
    resetScopedHomeActionExecutorsForTests();
    serverId = await home.addHome({ name: 'Channels', serverUrl: 'https://channels-wait.test', serverIdentityId: HOME_ID,
        accountId: 'owner', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } });
    for (const id of ['plugins', 'plugins.webhooks'] as const) tryWriteServerEnabledBitInPlace(features, id, true);
    home.answer(serverId, '/v1/features', { body: features });
});

afterEach(async () => {
    for (const adapter of adapters.splice(0)) adapter.dispose();
    standardCleanup();
    await home.reset();
});

/** The Home's status of one connection's webhook, with the messages nobody took yet. */
function answerWebhookStatus(queued: number) {
    home.answer(serverId, '/v1/plugins/webhooks/status', { body: {
        endpoints: [{ webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', revision: 1,
            contribution: { pluginId: 'happier.channel.telegram', localId: 'webhook' },
            targetMaterialization: { machineId: 'guest', materializationId: 'materialization', pluginId: 'happier.channel.telegram' },
            sourceInstanceId: 'channels.connection.connection-1', routing: 'accountEndpoint', readiness: 'ready',
            targetStatus: 'unavailable', createdAt: 1,
            queue: { queued, retrying: 0, claimed: 0, deadLetter: 0, oldestPendingAtMs: queued > 0 ? 1 : null } }],
        nextEndpointCursor: null, deadLetters: [] } });
}

/** Each case names its own machine: a machine seen online keeps that sighting for the whole file. */
async function mountConnection(selectedTransport: 'durablePush' | 'checkpointedPull', selectedMachineId: string) {
    const execute = createFrontDoorActionExecute();
    const connection = { connectionId: 'connection-1', revision: 1, authorityEpoch: 1, providerPluginId: 'happier.channel.telegram',
        selectedMachineId, selectedTransport, integrationPrincipalLabel: 'Support bot', enabled: true, deletionState: 'none',
        attention: { historyGap: null, bestEffortBeforeDurableAdmission: false, oldTransportStopUnconfirmed: false,
            acceptedPossibleLoss: false, pollFailure: null,
            outwardDelivery: { retryDue: false, notDelivered: false, partial: false, outcomeUnknown: false } } };
    const requestSurface = { pluginId: 'happier.channels', contributionId: 'channels-renderer', surfaceId: 'surface_channels_waiting',
        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } as const;
    const owner = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: {
        readResource: async request => {
            const resource = (request.payload as { resource: { localId: string } }).resource;
            const body = resource.localId === 'connections-v1' ? { connections: [connection] } : { bindings: [] };
            return { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`,
                bytesBase64: Buffer.from(JSON.stringify(body)).toString('base64') };
        },
        watchResource: () => ({}),
        disposeHostResource: () => ({}),
        executeAction: async request => {
            const { action, input } = request.payload as { action: string; input: unknown };
            const result = await execute(action as never, input as never, { serverId, surface: 'plugin',
                ...createPluginActionCallerContext({ pluginId: 'happier.channels', contributionLocalId: 'channels-renderer', occurrenceId: 'channels-occurrence' }) });
            if (!result.ok) throw new Error(result.errorCode);
            if (action === 'plugin.webhook.status.read') statusesRead += 1;
            return result.result as never;
        },
    } });
    const mount = { kind: 'destination', destination: { pluginId: 'happier.channels', localId: 'connections' },
        container: 'settingsPage' } as const satisfies SurfaceContext['mount'];
    const surface = createPluginSurfaceContextFixture({ mount, target: { kind: 'app' } });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
        handleRequest: owner.handleRequest, installedMethods: owner.installedMethods });
    adapters.push(adapter);
    const element = renderSurface({ plugin: { id: 'happier.channels', version: '0.0.0' },
        view: { id: 'connections', placement: 'settingsPage' }, surface, hostApi: adapter.api,
        signal: new AbortController().signal } as never) as React.ReactElement<Record<string, unknown>>;
    const dataClient = completePresentationPluginUiDataClient({
        collection: () => ({ query: async () => ({ rows: [], changeCursor: 1 }) }) as never,
        openCollectionQuery: async () => { throw new Error('No server-readable query on this page.'); },
    });
    /** Lends the page what `PluginSurfaceHost` lends it: the app's own presentation for the signed-in Account. */
    function Page() {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        const presentationHost = React.useMemo(() => createMountedPluginUiPresentationHost({ displayName: 'Channels' }, {
            pluginId: 'happier.channels',
            automations: { accountLifetime: binding ?? undefined, target: { kind: 'app' }, isCurrent: () => true },
        }), [binding]);
        return React.cloneElement(element, { presentationHost, dataClient });
    }
    return await renderScreen(<Page />);
}

describe('a messaging connection whose machine is off', () => {
    it('says what it waits for, starts that machine from the row and gives the reason when starting is refused', async () => {
        const provider = { pluginId: 'happier.machine.coder', localId: 'coder' };
        const managed = ManagedMachineV1Schema.parse({ id: 'managed', homeId: HOME_ID, custodianAccountId: 'owner',
            launch: { provider, schemaVersion: 1, name: 'Build box', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            controller: CONTROLLER, enrolledMachineId: 'guest', allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now',
            intentRevision: 3, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' } });
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managed] } });
        home.answer(serverId, '/v1/machines/managed/actions/get', { body: managed });
        const accepted = await answerExternalActionAccountForHome(home, serverId, { ...CONTROLLER,
            actionId: 'machines.managed.power.set', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: async () => ({ kind: 'refused', code: 'controller_unavailable' }) });
        home.answer(serverId, '/v1/machines', { body: [accepted.machine] });
        answerWebhookStatus(2);
        const guest = createMachineFixture({ id: 'guest', active: false, activeAt: 0 });
        const controller = createManagedControllerMachineFixture({ id: CONTROLLER.machineId, installationId: CONTROLLER.installationId, activeAt: Date.now() });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [controller, guest]);

        const screen = await mountConnection('durablePush', 'guest');
        const action = 'channels-connection-waiting-action-connection-1';
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Waiting for '));
        await waitForHomeGovernance(() => expect(screen.findByTestId(action)).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('managedMachines.actions.start')));
        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('common.retry')));
        // The opened connection keeps the reason beside the next try.
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('managedMachines.controller.requiredUnnamed')));
        expect(screen.getTextContent()).toContain('Messages are kept for up to 7 days.');

        await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [controller, createMachineFixture({ id: 'guest', active: true, activeAt: Date.now() })]); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('Waiting for '));
    });

    it('stays quiet while a webhook connection has nothing waiting on a machine that is off', async () => {
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        answerWebhookStatus(0);
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({ id: 'quiet-machine', active: false, activeAt: 0 })]);
        const screen = await mountConnection('durablePush', 'quiet-machine');
        await waitForHomeGovernance(() => expect(statusesRead).toBeGreaterThan(0));
        expect(screen.getTextContent()).toContain('Support bot');
        expect(screen.getTextContent()).not.toContain('Waiting for ');
    });

    it('says a connection that reads its own messages waits for your computer, and opens that computer', async () => {
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({ id: 'own-computer', active: false, activeAt: 0 })]);
        const screen = await mountConnection('checkpointedPull', 'own-computer');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Waiting for '));
        expect(screen.getTextContent()).toContain(t('runs.openMachine'));
        expect(home.requestsFor('/v1/plugins/webhooks/status')).toHaveLength(0);
        // The row names the computer once; the opened connection says what follows, and claims no answers.
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('It doesn’t read new messages while that machine is off.'));
        expect(screen.getTextContent().split('Waiting for ')).toHaveLength(2);
        expect(screen.getTextContent()).not.toContain('takes in messages here');
    });

    it('names the page’s own computer while it is off, for what the page can’t do until it is back', async () => {
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        const base = createHydratedPlainMachineFixture({ id: 'page-computer', accountId: 'owner', machine: { active: false, activeAt: 0 } });
        const machine = (active: boolean) => ({ ...base, active, activeAt: active ? Date.now() : 0, metadata: { ...base.metadata!, displayName: 'Studio Mac' } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine(false)]);
        function Page() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const host = React.useMemo(() => createMountedPluginUiPresentationHost({ displayName: 'Channels' }, {
                pluginId: 'happier.channels',
                automations: { accountLifetime: binding ?? undefined, target: { kind: 'app' }, isCurrent: () => true,
                    context: { externalActionTarget: { kind: 'machine', machineId: 'page-computer' } } },
            }), [binding]);
            return <Text>{host.useWaitingMachine('page')?.machineName ?? 'answers'}</Text>;
        }
        const screen = await renderScreen(<Page />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Studio Mac'));
        await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine(true)]); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toBe('answers'));
    });

    it.each([['durablePush'], ['checkpointedPull']] as const)('says that a machine without Work intake answers nobody, also with nothing waiting, and turns it on (%s)', async transport => {
        const machineId = `sessions-only-${transport}`;
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        answerWebhookStatus(0);
        machineRpc.mockImplementation(async ({ payload }) => ({ status: 'applied', policy: (payload as { policy: unknown }).policy, metadataVersion: 2 }));
        const base = createHydratedPlainMachineFixture({ id: machineId, accountId: 'owner', machine: { active: true, activeAt: Date.now() } });
        const publish = (active: string[], metadataVersion: number) => publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [{ ...base, metadataVersion, metadata: { ...base.metadata!, rolesV1: { active } } }]);
        await publish(['sessions'], 1);
        const screen = await mountConnection(transport, machineId);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('doesn’t take in messages'));
        await screen.pressByTestIdAsync('channels-connection-waiting-action-connection-1');
        await waitForHomeGovernance(() => expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.MACHINES_ROLES_SET,
            payload: expect.objectContaining({ policy: { active: ['sessions', 'intake'] } }) })));
        await act(async () => { await publish(['sessions', 'intake'], 2); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('doesn’t take in messages'));
    });

    it('says who can turn it on when somebody else manages that machine', async () => {
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        const base = createHydratedPlainMachineFixture({ id: 'shared-machine', accountId: 'owner', machine: { active: true, activeAt: Date.now() } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{ ...base, access: { ...base.access!, role: 'use' },
            metadata: { ...base.metadata!, rolesV1: { active: ['sessions'] } } }]);
        const screen = await mountConnection('checkpointedPull', 'shared-machine');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('doesn’t take in messages'));
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('machineDetailPage.roles.notManager')));
        expect(screen.getTextContent()).not.toContain('Take in messages');
    });
});
