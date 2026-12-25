import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MachineReachabilityInspectResultV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

// Only the Home and its device credentials are replaced: the read travels through the production Action path.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await import('@/sync/ops/actions/defaultActionExecutor');
const { t } = await import('@/text');
const { MachineSelector } = await import('@/components/sessions/new/components/MachineSelector');
const { HomeRelayManageSection } = await import('./HomeRelayManageSection');
const { storage } = await import('@/sync/domains/state/storageStore');
const baseline = storage.getState();
const actionId = 'machines.reachability.inspect';
let serverId: string;

beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({ name: 'Relay Home', serverUrl: 'https://relay-home.test',
        serverIdentityId: 'srv_relay_home', accountId: 'relay-owner', currentAccount: true });
    const row = { ...createPlainMachineRowFixture({ id: 'relay-host', accountId: 'relay-owner' }), installationId: 'installation-a' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, () => row).json() }) });
    const readEnvelope = (body: unknown) => {
        const direct = ExternalActionRequestEnvelopeV1Schema.safeParse(body);
        return direct.success ? direct.data
            : ExternalActionRequestEnvelopeV1Schema.parse(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope);
    };
    homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const envelope = readEnvelope(body);
        return { body: { v: 1, token: 'relay-action-proof', binding: { serverIdentityId: 'srv_relay_home', accountId: 'relay-owner',
            authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId: envelope.requestId,
            target: { kind: 'machine', machineId: 'relay-host' }, machineId: 'relay-host', installationId: 'installation-a',
            custodianAccountId: 'relay-owner', accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    const result = MachineReachabilityInspectResultV1Schema.parse({ machineId: 'relay-host', metadataVersion: 1, posture: null, selections: [],
        observation: { revision: 1, management: { daemon: 'ready', providers: [], publicSsh: 'unknown' }, privateNetworks: [], ingress: [] },
        relayAccess: { configured: true, providerId: 'tailscale',
            selection: { provider: { pluginId: 'happier.private-network-tailscale', localId: 'tailscale' }, config: {}, credentialRefs: [] },
            status: { state: 'needs_auth', shareUrl: null, details: { approvalUrl: 'https://login.example.test/authorize' } } } });
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => ({
        body: { v: 1, actionId, requestId: readEnvelope(body).requestId, execution: { ok: true, result } } }) });
});
afterEach(async () => { standardCleanup(); await homes.reset(); storage.setState(baseline, true); });

it('names what each of its buttons does', async () => {
    const machine = createMachineFixture({ id: 'relay-host' });
    await publishMachineInventoryForTest({ serverId, accountId: 'relay-owner' }, [machine]);
    const screen = await renderScreen(<HomeRelayManageSection serverId={serverId} disabled={false} />);
    await act(async () => { screen.root.findByType(MachineSelector).props.onSelect(machine); });
    await vi.waitFor(() => expect(screen.findByTestId('home-relay-disable')).not.toBeNull(), { timeout: 5000 });
    expect(screen.getTextContent()).toContain(t('homeGovernance.reach.relayDisable'));
    expect(screen.getTextContent()).toContain(t('homeGovernance.reach.relayAuthorize'));
    await screen.unmount();
});
