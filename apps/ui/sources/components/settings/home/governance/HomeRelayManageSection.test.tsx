import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MachineReachabilityConfigureInputV1Schema, MachineReachabilityInspectInputV1Schema, MachineReachabilityInspectResultV1Schema, MachineReachabilityPlanV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { AccessProviderSelectionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { RelayAccessTaskSnapshotV1 } from '@happier-dev/protocol/system/tasks/relayAccessConfigV1';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

const personAsked = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: personAsked } }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

// Only the Home and its device credentials are replaced: the read travels through the production Action path.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await import('@/sync/ops/actions/defaultActionExecutor');
const { t } = await import('@/text');
const { servedMachineActionRelayInstallationPublicKey, servedMachineActionRelayInstallationRecipient } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { MachineSelector } = await import('@/components/sessions/new/components/MachineSelector');
const { HomeRelayManageSection } = await import('./HomeRelayManageSection');
const { storage } = await import('@/sync/domains/state/storageStore');
const baseline = storage.getState();
const inspectId = 'machines.reachability.inspect';
const configureId = 'machines.reachability.configure';
let serverId: string;
const funnel: AccessProviderSelectionV1 = { provider: { kind: 'builtin', id: 'tailscaleFunnel' }, config: {}, credentialRefs: [] };
let current: AccessProviderSelectionV1 | null = funnel;
const reviewed: unknown[] = [];
const configured: unknown[] = [];

let refusal = 'tailscale_root_slot_conflict';
let status: RelayAccessTaskSnapshotV1['status'];
beforeEach(async () => {
    await homes.reset();
    current = funnel;
    status = { state: 'needs_auth', shareUrl: null, details: { approvalUrl: 'https://login.example.test/authorize' } };
    reviewed.length = 0;
    configured.length = 0;
    serverId = await homes.addHome({ name: 'Relay Home', serverUrl: 'https://relay-home.test',
        serverIdentityId: 'srv_relay_home', accountId: 'relay-owner', currentAccount: true });
    const row = { ...createPlainMachineRowFixture({ id: 'relay-host', accountId: 'relay-owner' }), installationId: 'installation-a',
        installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, () => row).json() }) });
    const readEnvelope = (body: unknown) => {
        const direct = ExternalActionRequestEnvelopeV1Schema.safeParse(body);
        return direct.success ? direct.data
            : ExternalActionRequestEnvelopeV1Schema.parse(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope);
    };
    for (const actionId of [inspectId, configureId]) homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const envelope = readEnvelope(body);
        return { body: { v: 1, token: 'relay-action-proof', installationRecipient: servedMachineActionRelayInstallationRecipient('installation-a'), binding: { serverIdentityId: 'srv_relay_home', accountId: 'relay-owner',
            authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId: envelope.requestId,
            target: { kind: 'machine', machineId: 'relay-host' }, machineId: 'relay-host', installationId: 'installation-a',
            custodianAccountId: 'relay-owner', accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    homes.answer(serverId, `/v1/actions/${inspectId}`, { select: body => {
        const result = MachineReachabilityInspectResultV1Schema.parse({ machineId: 'relay-host', metadataVersion: 1, posture: null, selections: [],
        observation: { revision: 1, management: { daemon: 'ready', providers: [], publicSsh: 'unknown' }, privateNetworks: [], ingress: [] },
        relayAccess: { configured: current !== null, providerId: current && 'kind' in current.provider ? current.provider.id : null,
            selection: current,
            status } });
        const envelope = readEnvelope(body);
        const change = MachineReachabilityInspectInputV1Schema.parse(envelope.input).change;
        if (change) reviewed.push(change);
        const plan = change ? MachineReachabilityPlanV1Schema.parse({ reviewedPlanDigest: 'c'.repeat(64), basis: {
            machineId: 'relay-host', installationId: 'installation-a', currentPostureRevision: null, currentSelections: [], change,
            occurrences: [], recipePlans: [], homeRelay: { currentSelection: current, route: { ownerId: 'srv_relay_home',
                hostname: 'box.tailnet.ts.net', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' } } } }) : undefined;
        return { body: { v: 1, actionId: inspectId, requestId: envelope.requestId,
            execution: { ok: true, result: { ...result, ...(plan ? { plan } : {}) } } } };
    } });
    homes.answer(serverId, `/v1/actions/${configureId}`, { select: body => {
        const envelope = readEnvelope(body);
        configured.push(MachineReachabilityConfigureInputV1Schema.parse(envelope.input).change);
        return { body: { v: 1, actionId: configureId, requestId: envelope.requestId, execution: { ok: false,
            errorCode: refusal, error: refusal, effectAttempted: false } } };
    } });
});
afterEach(async () => { standardCleanup(); await homes.reset(); storage.setState(baseline, true); });

it('says that the address is public when a saved private access is not private', async () => {
    status = { state: 'error', shareUrl: null, details: { code: 'tailscale_funnel_open' } };
    const machine = createMachineFixture({ id: 'relay-host' });
    await publishMachineInventoryForTest({ serverId, accountId: 'relay-owner' }, [machine]);
    const screen = await renderScreen(<HomeRelayManageSection serverId={serverId} disabled={false} />);
    await act(async () => { screen.root.findByType(MachineSelector).props.onSelect(machine); });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homeGovernance.reach.relayAddressPublic')), { timeout: 5000 });
    await screen.unmount();
});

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

it.each([
    ['tailscale_root_slot_conflict', 'homeGovernance.reach.relayAddressShared'],
    ['tailscale_funnel_open', 'homeGovernance.reach.relayAddressPublic'],
    ['tailscale_not_running', 'localServices.publicPreview.temporary.tailscaleNotRunning'],
] as const)('applies a reviewed change without a second question and says what to do about %s', async (code, text) => {
    refusal = code;
    const machine = createMachineFixture({ id: 'relay-host' });
    await publishMachineInventoryForTest({ serverId, accountId: 'relay-owner' }, [machine]);
    const screen = await renderScreen(<HomeRelayManageSection serverId={serverId} disabled={false} />);
    await act(async () => { screen.root.findByType(MachineSelector).props.onSelect(machine); });
    await vi.waitFor(() => expect(screen.findByTestId('home-relay-disable')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('home-relay-disable');
    await vi.waitFor(() => expect(screen.findByTestId('home-relay-apply')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('home-relay-apply');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(text)), { timeout: 5000 });
    expect(personAsked).not.toHaveBeenCalled();
    await screen.unmount();
});

async function chooseProvider(id: string) {
    const machine = createMachineFixture({ id: 'relay-host' });
    await publishMachineInventoryForTest({ serverId, accountId: 'relay-owner' }, [machine]);
    const screen = await renderScreen(<HomeRelayManageSection serverId={serverId} disabled={false} />);
    await act(async () => { screen.root.findByType(MachineSelector).props.onSelect(machine); });
    const provider = () => screen.root.findAll(node => node.props.testID === 'home-relay-provider' && typeof node.props.onSelect === 'function')[0];
    await vi.waitFor(() => expect(provider()).toBeTruthy(), { timeout: 5000 });
    await act(async () => { provider()!.props.onSelect(id); });
    return screen;
}

it('cancels the reviewed provider address on edit and configures only the newly reviewed address', async () => {
    current = null;
    const screen = await chooseProvider('lan');
    await act(async () => { screen.changeTextByTestId('home-relay-config:url', ' https://home.example.test/ '); });
    await screen.pressByTestIdAsync('home-relay-review');
    await vi.waitFor(() => expect(screen.findByTestId('home-relay-apply')).not.toBeNull(), { timeout: 5000 });
    expect(reviewed).toMatchObject([{ kind: 'homeRelay', selection: {
        provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://home.example.test' }, credentialRefs: [] } }]);

    await act(async () => { screen.changeTextByTestId('home-relay-config:url', 'https://new.example.test'); });
    expect(screen.findByTestId('home-relay-apply')).toBeNull();

    await screen.pressByTestIdAsync('home-relay-review');
    await vi.waitFor(() => expect(screen.findByTestId('home-relay-apply')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('home-relay-apply');
    await vi.waitFor(() => expect(configured).toMatchObject([{ kind: 'homeRelay', selection: {
        provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://new.example.test' }, credentialRefs: [] } }]), { timeout: 5000 });
    await screen.unmount();
});

it('changes the hostname of a saved tunnel, picks its account by name and keeps what the fields do not show', async () => {
    const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'tunnel-account' };
    const controller = { accountId: 'cf-account', zoneId: 'cf-zone', connector: { imageRef: 'cloudflared', version: '1' },
        tunnel: { kind: 'adopt', tunnelId: 'tunnel-1', name: 'home' }, owned: [], dnsOwnership: [] };
    const credentialRefs = [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount' as const, account } }];
    current = { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: { hostname: 'old.example.test', controller }, credentialRefs };
    const screen = await chooseProvider('cloudflareNamed');
    expect(screen.root.findAll(node => node.props.testID === 'home-relay:credential:tunnel.manage').length).toBeGreaterThan(0);
    // No box on the page holds the configuration or the credential as text.
    const boxes = screen.root.findAll(node => typeof node.props.onChangeText === 'function').map(node => String(node.props.value));
    expect(boxes.filter(value => value.includes('tunnel-account') || value.includes('{'))).toEqual([]);
    await act(async () => { screen.changeTextByTestId('home-relay-config:hostname', 'new.example.test'); });
    await screen.pressByTestIdAsync('home-relay-review');
    await vi.waitFor(() => expect(reviewed).toMatchObject([{ selection: {
        config: { hostname: 'new.example.test', controller }, credentialRefs } }]), { timeout: 5000 });
    await screen.unmount();
});
