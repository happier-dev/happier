import { Buffer } from 'node:buffer';
import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sealAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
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
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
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
async function mountConnection(selectedTransport: 'durablePush' | 'checkpointedPull', selectedMachineId: string, twoConnections = false) {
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
            const connections = twoConnections ? [connection, { ...connection, connectionId: 'connection-2',
                integrationPrincipalLabel: 'Ordinary bot' }] : [connection];
            const body = resource.localId === 'connections-v1' ? { connections } : { bindings: [] };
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

function wakeEndpointStatus(provider: string, machineId: string, latestDeliveryId: string, twoConnections = false) {
    const endpoint = {
        webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', revision: 1,
        contribution: { pluginId: provider, localId: 'webhook' },
        targetMaterialization: { machineId, materializationId: 'materialization', pluginId: provider },
        sourceInstanceId: 'channels.connection.connection-1', routing: 'accountEndpoint', readiness: 'ready',
        targetStatus: 'current', createdAt: 1, publicUrl: 'https://channels-wait.test/webhook',
        queue: { queued: 0, retrying: 0, claimed: 0, deadLetter: 0, oldestPendingAtMs: null },
    };
    return {
        endpoints: [{ ...endpoint, latestDeliveryId }, ...(twoConnections ? [
            { ...endpoint, webhookEndpointId: 'wh_ep_BBBBBBBBBBBBBBBBBBBBBA', sourceInstanceId: 'channels.connection.connection-2' },
        ] : [])],
        nextEndpointCursor: null, deadLetters: [],
    };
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
        // The Home still knows the failed wake from the notice after the queue stops showing it.
        const deliveryId = 'cjkz31r5v0000t3dbi11c6r15';
        const channelProvider = 'happier.channel.telegram';
        const wakeReadPath = '/v1/plugins/webhooks/delivery/wake/read';
        answerWebhookStatus(0);
        home.answer(serverId, '/v1/plugins/webhooks/status/read', { body: wakeEndpointStatus(channelProvider, 'guest', deliveryId) });
        home.answer(serverId, wakeReadPath, { body: {
            deliveryId, stages: ['received', 'statusNoteSent', 'wakingMachine'],
            machine: { machineId: 'guest', managedId: managed.id, power: 'stopped' },
            incoming: null, incomingConversation: null, reply: null, automationRunId: null, repliedAt: null,
            statusNotice: { outcome: 'delivered', sentAt: 2, text: 'Your machine could not be started.' },
            connectionWake: { receivedAt: 1, agentStartedAt: null, wakeFailed: true, endToEndEncrypted: true },
        } });
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('managedMachines.controller.requiredUnnamed')));
        await waitForHomeGovernance(() => expect(home.requestsFor(`${wakeReadPath}?connectionWake=1&rentalWakeHold=1`).length).toBeGreaterThan(0));
        expect(screen.findByTestId('always-on-wake-rail')).toBeNull();
        expect(screen.getTextContent()).toContain('Messages are kept for up to 7 days.');

        await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [controller, createMachineFixture({ id: 'guest', active: true, activeAt: Date.now() })]); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('Waiting for '));
    });

    it.each([
        { renter: 'renter', text: 'managedWake.rentalOwnerWakeRequired', offersStep: false },
        { renter: 'owner', text: 'managedWake.ownRentalWakeRequired', offersStep: true },
    ] as const)('shows a queued rental delivery waiting for $renter before any Wake attempt', async ({ renter, text, offersStep }) => {
        const deliveryId = 'cjkz31r5v0000t3dbi11c6r15';
        const provider = 'happier.channel.telegram';
        const machineId = 'rental-guest';
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        answerWebhookStatus(1);
        home.answer(serverId, '/v1/plugins/webhooks/status/read', { body: wakeEndpointStatus(provider, machineId, deliveryId) });
        home.answer(serverId, '/v1/plugins/webhooks/delivery/wake/read', { body: {
            deliveryId, stages: ['received'], machine: { machineId, managedId: 'rental', power: 'stopped', rentalWakeOwnerAccountId: renter },
            incoming: null, incomingConversation: null, statusNotice: null, automationRunId: null, repliedAt: null, reply: null,
            connectionWake: { receivedAt: 1, agentStartedAt: null, wakeFailed: false, endToEndEncrypted: true },
        } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
            createMachineFixture({ id: machineId, active: false, activeAt: 0 }),
        ]);
        const screen = await mountConnection('durablePush', machineId);
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(text)));
        await waitForHomeGovernance(() => expect(screen.findByTestId('always-on-wake-machine-action') !== null).toBe(offersStep));
        expect(screen.findByTestId('always-on-wake-rail')).not.toBeNull();
    });

    it('shows the opened webhook wake and refreshes it with the Account change', async () => {
        const wakeReadPath = '/v1/plugins/webhooks/delivery/wake/read';
        const provider = 'happier.channel.telegram';
        const delivery = {
            deliveryId: 'cjkz31r5v0000t3dbi11c6r15',
            stages: ['received', 'wakingMachine'],
            machine: { machineId: 'wake-guest', managedId: 'wake-managed', power: 'stopped' },
            incoming: { t: 'encrypted', c: 'bG9ja2VkLWNvbnRlbnQ=' },
            incomingConversation: null, statusNotice: null, automationRunId: null, repliedAt: null, reply: null,
            connectionWake: { receivedAt: 1, agentStartedAt: null, wakeFailed: false, endToEndEncrypted: true },
        };
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        answerWebhookStatus(0);
        home.answer(serverId, '/v1/plugins/webhooks/status/read', { body: wakeEndpointStatus(provider, 'wake-guest', delivery.deliveryId, true) });
        home.answer(serverId, wakeReadPath, { body: delivery });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
            createMachineFixture({ id: 'wake-guest', active: true, activeAt: Date.now() }),
        ]);
        const screen = await mountConnection('durablePush', 'wake-guest', true);
        await screen.pressByTestIdAsync('channels-connection-connection-2');
        expect(screen.findByTestId('always-on-wake-rail')).toBeNull();
        await screen.pressByTestIdAsync('channels-connection-connection-1');
        await waitForHomeGovernance(() => expect(screen.findByTestId('always-on-wake-rail')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('locked-content');

        home.answer(serverId, wakeReadPath, { status: 404, body: { error: 'delivery_not_found' } });
        await act(async () => publishHomeAccountChange(serverId,
            [buildPluginDomainAccountChangeEntityId({ pluginDomain: 'webhook', pluginId: provider })],
            { source: 'socket', changeKinds: ['pluginDomain'] }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('always-on-wake-rail')).toBeNull());
    });

    it('opens wake messages only in the signed-in Account mode and keeps the steps visible', async () => {
        const question = 'Can you check the deployment?';
        const answer = 'Deployment is healthy.';
        const deliveryId = 'cjkz31r5v0000t3dbi11c6r15';
        const provider = 'happier.channel.telegram';
        const rawBody = Buffer.from(JSON.stringify({ update_id: 100, message: {
            message_id: 1, date: 1, text: question, chat: { id: 3, type: 'private' },
            from: { id: 4, is_bot: false, first_name: 'Ana' },
        } }));

        for (const mode of ['plain', 'e2ee'] as const) {
            const accountId = `wake-${mode}-account`;
            const machineId = `wake-${mode}-machine`;
            const homeId = `srv_wake_${mode}`;
            const credentials = mode === 'e2ee' ? {
                token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: Buffer.alloc(32, 7).toString('base64url'),
            } : undefined;
            serverId = await home.addHome({ name: 'Channels', serverUrl: `https://channels-${mode}.test`,
                serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: mode,
                ...(credentials ? { credentials } : {}) });
            const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            for (const id of ['plugins', 'plugins.webhooks'] as const) tryWriteServerEnabledBitInPlace(features, id, true);
            home.answer(serverId, '/v1/features', { body: features });
            if (credentials) home.answer(serverId, '/v1/account/encryption/currentness', {
                body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            });
            answerWebhookStatus(0);
            home.answer(serverId, '/v1/plugins/webhooks/status/read', { body: wakeEndpointStatus(provider, machineId, deliveryId) });
            home.answer(serverId, '/v1/plugins/webhooks/delivery/wake/read', { body: {
                deliveryId, stages: ['received', 'wakingMachine', 'agentWorking', 'replied'],
                machine: { machineId, managedId: null, power: 'running' },
                incoming: { t: 'plain', v: { v: 1, receivedAtMs: 1, contentType: 'application/json', headers: [],
                    rawBodyBytes: rawBody.length, rawBodyBase64: rawBody.toString('base64'),
                    verified: { verifier: 'telegram_secret_token_v1', providerDeliveryId: '100', credentialVersionId: 'key-1' },
                } },
                incomingConversation: null, statusNotice: null, automationRunId: 'run-1', repliedAt: 3,
                reply: sealAutomationRunResultStoredEnvelopeV1({
                    mode: 'plain',
                    correspondence: { accountId, automationId: 'automation-1', runId: 'run-1', handoffId: 'handoff-1' },
                    result: { v: 1, kind: 'text', text: answer },
                }),
                connectionWake: { receivedAt: 1, agentStartedAt: 2, wakeFailed: false, endToEndEncrypted: false },
            } });
            await publishMachineInventoryForTest({ serverId, accountId }, [
                createMachineFixture({ id: machineId, active: true, activeAt: Date.now() }),
            ]);
            const screen = await mountConnection('durablePush', machineId);
            await screen.pressByTestIdAsync('channels-connection-connection-1');
            await waitForHomeGovernance(() => expect(screen.findByTestId('always-on-wake-rail')).not.toBeNull());
            if (mode === 'plain') {
                expect(screen.getTextContent()).toContain(question);
                expect(screen.getTextContent()).toContain(answer);
            } else {
                expect([question, answer].filter(text => screen.getTextContent().includes(text))).toEqual([]);
            }
            await screen.unmount();
        }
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

    it('answers before a start whether the page’s computer or a chosen one takes a Session, and wakes one that sleeps', async () => {
        const provider = { pluginId: 'happier.machine.coder', localId: 'coder' };
        const managed = ManagedMachineV1Schema.parse({ id: 'start-managed', homeId: HOME_ID, custodianAccountId: 'owner',
            launch: { provider, schemaVersion: 1, name: 'Build box', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            controller: CONTROLLER, enrolledMachineId: 'start-guest', allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now',
            intentRevision: 3, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' } });
        home.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managed] } });
        home.answer(serverId, '/v1/machines/managed/actions/get', { body: managed });
        const accepted = await answerExternalActionAccountForHome(home, serverId, { ...CONTROLLER,
            actionId: 'machines.managed.power.set', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: async () => ({ kind: 'refused', code: 'controller_unavailable' }) });
        home.answer(serverId, '/v1/machines', { body: [accepted.machine] });
        const base = createHydratedPlainMachineFixture({ id: 'start-own', accountId: 'owner', machine: { active: false, activeAt: 0 } });
        const own = (active: boolean) => ({ ...base, active, activeAt: active ? Date.now() : 0, metadata: { ...base.metadata!, displayName: 'Studio Mac' } });
        const controller = createManagedControllerMachineFixture({ id: CONTROLLER.machineId, installationId: CONTROLLER.installationId, activeAt: Date.now() });
        const guest = createMachineFixture({ id: 'start-guest', active: false, activeAt: 0 });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [controller, guest, own(false)]);
        const seen: Record<string, ReturnType<ReturnType<typeof createMountedPluginUiPresentationHost>['useSessionStartReadiness']>> = {};
        function Page() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const host = React.useMemo(() => createMountedPluginUiPresentationHost({ displayName: 'Tasks' }, {
                pluginId: 'happier.triage',
                automations: { accountLifetime: binding ?? undefined, target: { kind: 'app' }, isCurrent: () => true,
                    context: { externalActionTarget: { kind: 'machine', machineId: 'start-own' } } },
            }), [binding]);
            const chosen = React.useMemo(() => ({ serverId, machineId: 'start-guest' }), []);
            seen.page = host.useSessionStartReadiness('page');
            seen.chosen = host.useSessionStartReadiness(chosen);
            return null;
        }
        await renderScreen(<Page />);
        // A computer of one's own can't be started from here, and nothing pretends it can.
        await waitForHomeGovernance(() => expect(seen.page).toEqual({ status: 'offline', machineName: 'Studio Mac' }));
        await waitForHomeGovernance(() => expect(seen.chosen).toMatchObject({ status: 'asleep', wake: { starts: true } }));
        await act(async () => { seen.chosen!.wake!.onPress(); });
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(1));
        await waitForHomeGovernance(() => expect(seen.chosen?.reason).toBeTruthy());
        await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [controller, guest, own(true)]); });
        await waitForHomeGovernance(() => expect(seen.page?.status).toBe('ready'));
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
