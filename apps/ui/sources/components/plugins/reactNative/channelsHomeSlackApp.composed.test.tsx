import { Buffer } from 'node:buffer';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { completePresentationPluginUiDataClient } from '@/dev/testkit/pluginUiDataClient';

const assignApproval = vi.fn<(url: string) => void>();
// The network path to the computer that keeps the account.
const machineRpc = vi.hoisted(() => vi.fn<(input: { payload: unknown }) => Promise<unknown>>());
// It isn't loaded for real here: loading it brings in the account's commands, which would keep the real path.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createPluginActionCallerContext } = await import('@/components/plugins/surfaces/pluginActionCallerContext');
const { createMountedPluginUiPresentationHost } = await import('@/components/plugins/surfaces/mountedPluginUiPresentationHost');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('./hostApi');
const { renderSurface } = await import('../../../../../../packages/plugins/channels/src/ui/renderSurface');
const { buildConversationConnectionEndpointRequiredResult, mintConversationConnectionWebhookEndpointAttemptIdentity, resolveConversationConnectionWebhookSetup } =
    await import('../../../../../../packages/plugins/channels/src/connectionWebhookEndpoint');
const { readHomeChannelAppReturn, recordHomeChannelAppReturn } = await import('@/components/plugins/homeChannelApps/homeChannelAppReturn');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('@/sync/ops/actions/defaultActionExecutor');

const HOME_ID = 'srv_channels_slack';
const MACHINE = { machineId: 'computer' };
const SLACK = 'happier.channel.slack';
const ACCOUNT = { service: { pluginId: SLACK, localId: 'slack-bot' }, accountId: 'workspace-account' };
const DISCORD = 'happier.channel.discord';
const TELEGRAM = 'happier.channel.telegram';
const APPROVAL = 'plugin-webhook-installation-approved';
const point = { pointId: 'providers', protocol: { id: 'happier.channels/providers', version: 1 } } as const;
const adapters: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>[] = [];
let serverId: string;
const initialPlatform = Platform.OS;

async function addHomeWithoutComputers(accountEncryptionMode: 'plain' | 'e2ee') {
    serverId = await home.addHome({ name: 'Channels', serverUrl: 'https://channels-slack.test', serverIdentityId: HOME_ID,
        accountId: 'owner', currentAccount: true, accountEncryptionMode });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
}

beforeEach(async () => {
    Platform.OS = 'web';
    assignApproval.mockReset();
    recordHomeChannelAppReturn(null);
    await home.reset();
    vi.stubGlobal('window', { ...globalThis.window, location: { pathname: '/channels', search: '?machineId=computer', assign: assignApproval } });
    resetScopedHomeActionExecutorsForTests();
    await addHomeWithoutComputers('plain');
});

afterEach(async () => {
    for (const adapter of adapters.splice(0)) adapter.dispose();
    standardCleanup();
    vi.unstubAllGlobals();
    Platform.OS = initialPlatform;
    await home.reset();
});

function answerFeatures(homeChannelApps?: readonly string[], publicWebhooks?: true, brokerOperatorChannelApps?: string[]) {
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } });
    features.capabilities.plugins = { uiArtifactHosting: { enabled: false }, ...(homeChannelApps ? { homeChannelApps: [...homeChannelApps] } : {}),
        ...(publicWebhooks ? { publicWebhooks } : {}), ...(brokerOperatorChannelApps ? { brokerOperatorChannelApps } : {}) };
    for (const id of ['plugins', 'plugins.webhooks'] as const) tryWriteServerEnabledBitInPlace(features, id, true);
    home.answer(serverId, '/v1/features', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
}

/** The page with no connection yet. The computer's own answers (setup, create) are the boundary; the rest is real. */
async function mountPage(pluginId = SLACK, needsEndpoint = true, machineId: string | null = MACHINE.machineId, includeProvider = true) {
    const execute = createFrontDoorActionExecute();
    const selections: unknown[] = [];
    const creations: Record<string, unknown>[] = [];
    const contributor = { pluginId, contributionId: 'slack-provider', occurrenceId: 'slack-occurrence',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'slack-generation', installSource: 'npm' } } as const;
    const operation = { point, contributor, role: 'setup', action: { pluginId, localId: 'connection-setup' } } as const;
    const requestSurface: Parameters<typeof createPluginSurfaceHostApi>[0]['surfaceContext'] = {
        pluginId: 'happier.channels', contributionId: 'channels-renderer', surfaceId: 'surface_channels_slack',
        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
    };
    const target = { pluginId: 'happier.channels', sourceCustody: { kind: 'development', registeredRootId: 'channels-root' } } as const;
    const owner = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: {
        ...(machineId ? { readResource: async request => {
            const resource = (request.payload as { resource: { localId: string } }).resource;
            const body = resource.localId === 'connections-v1' ? { connections: [] } : { bindings: [] };
            return { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`,
                bytesBase64: Buffer.from(JSON.stringify(body)).toString('base64') };
        },
        watchResource: () => ({}) } : {}),
        disposeHostResource: () => ({}),
        selectActionInput: async request => {
            const { draft } = request.payload as { draft?: { credentialRef?: unknown; homeInstallation?: unknown } };
            selections.push(draft);
            const { occurrenceId: _occurrence, ...portable } = contributor;
            const presentation = { connectedAccountLabel: null, machineDisplayName: 'Computer' };
            if (draft?.homeInstallation) return { kind: 'submitted', action: operation.action, input: draft,
                selection: { target, point, contributor: portable }, connectedAccount: { kind: 'none' }, presentation } as never;
            return { kind: 'submitted', action: operation.action, input: { transport: 'durablePush' },
                selection: { target, point, contributor: portable },
                connectedAccount: { kind: 'selected', fieldPath: 'credentialRef', ref: draft?.credentialRef ?? ACCOUNT },
                presentation: { connectedAccountLabel: 'Acme workspace', machineDisplayName: 'Computer' } } as never;
        },
        executeAction: async request => {
            const { action, input } = request.payload as { action: string; input: Record<string, unknown> };
            if (action === 'connection/prepare-v1') return { kind: 'ready', supportedTransports: ['durablePush'], recommendedTransport: 'durablePush',
                overlapSafety: 'safe', replayContinuity: 'none', outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' } } as never;
            if (action === 'connection/create-v1') {
                creations.push(input);
                if (input.endpointContinuation || !needsEndpoint) return { kind: 'created', connectionId: 'connection-1' } as never;
                return buildConversationConnectionEndpointRequiredResult({
                    attempt: mintConversationConnectionWebhookEndpointAttemptIdentity({ connectionId: 'connection-1' }),
                    facts: { connectionId: 'connection-1', webhookContribution: { pluginId, localId: 'slack-events' },
                        targetMaterialization: { pluginId, machineId: MACHINE.machineId, materializationId: 'materialization' } },
                    webhookEndpointSetup: resolveConversationConnectionWebhookSetup(
                        (input.providerSetupInput as { homeInstallation?: never }).homeInstallation ?? { kind: 'slackSharedInstallationV1', appId: 'A1', teamId: 'T1' },
                        input.installationAuthorizationRef as string | undefined) }) as never;
            }
            // The dispatcher's stamp for a press in the page that is open; this page is reached without it.
            const result = await execute(action as never, input as never, { serverId, surface: 'plugin', mountedHostedUiEffect: true,
                ...createPluginActionCallerContext({ pluginId: 'happier.channels', contributionLocalId: 'channels-renderer', occurrenceId: 'channels-occurrence' }) });
            if (!result.ok) throw new Error(result.errorCode);
            return result.result as never;
        },
    } });
    const mount = { kind: 'destination', destination: { pluginId: 'happier.channels', localId: 'connections' },
        container: 'settingsPage' } as const satisfies SurfaceContext['mount'];
    const surface = createPluginSurfaceContextFixture({ mount, target: { kind: 'app' }, machineExecutionReady: machineId !== null,
        requesterExecutionReady: true, targetedContributions: {
        target: { ...target, occurrenceId: 'channels-occurrence' },
        points: [{ pointId: point.pointId, protocols: [{ protocol: point.protocol, contributions: includeProvider ? [{ contributor, descriptor: { v: 1, displayName: pluginId === DISCORD ? 'Discord' : pluginId === TELEGRAM ? 'Telegram' : 'Slack' }, protocol: point.protocol,
            operations: [operation], surfaces: [] }] : [] }] }] } } as never);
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
    function Page() {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        const presentationHost = React.useMemo(() => createMountedPluginUiPresentationHost({ displayName: 'Channels' }, {
            pluginId: 'happier.channels',
            automations: { accountLifetime: binding ?? null, target: { kind: 'app' }, isCurrent: () => true,
                context: machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {} },
        }), [binding]);
        return React.cloneElement(element, { presentationHost, dataClient });
    }
    return { screen: await renderScreen(<Page />), selections, creations };
}

const HOME_ROW = `channels-provider-setup-${SLACK}-slack-provider-home`;
const OWN_ROW = `channels-provider-setup-${SLACK}-slack-provider`;

it.each(['plain', 'e2ee'] as const)('shows the computer prerequisite on open and reopen even when the Broker offers Slack (%s)', async mode => {
    if (mode === 'e2ee') {
        await home.reset();
        await addHomeWithoutComputers(mode);
    }
    answerFeatures([SLACK], undefined, [SLACK]);

    const page = await mountPage(SLACK, true, null);
    await waitForHomeGovernance(() => expect(page.screen.findByTestId('channels-provider-setup-unavailable')).not.toBeNull());
    expect(page.screen.getTextContent()).toContain('The computer you choose for Channels has to be on.');
    expect(page.screen.findByTestId(HOME_ROW)).toBeNull();
    await page.screen.unmount();

    const reopened = await mountPage(SLACK, true, null);
    await waitForHomeGovernance(() => expect(reopened.screen.findByTestId('channels-provider-setup-unavailable')).not.toBeNull());
    expect(reopened.screen.getTextContent()).toContain('The computer you choose for Channels has to be on.');
    expect(reopened.screen.findByTestId(HOME_ROW)).toBeNull();
    expect(assignApproval).not.toHaveBeenCalled();
    expect(reopened.selections).toEqual([]);
    expect(reopened.creations).toEqual([]);
});

it.each([SLACK, DISCORD])('does not consume the %s Home approval on return without a connection target', async pluginId => {
    answerFeatures([SLACK, DISCORD]);
    machineRpc.mockClear();
    const { screen } = await mountPage(pluginId, true, null);
    await waitForHomeGovernance(() => expect(screen.findByTestId('channels-provider-setup-unavailable')).not.toBeNull());
    await screen.unmount();
    const returned = { pluginId, installation: pluginId === SLACK ? 'pending-approval' : JSON.stringify({
        applicationId: '100', scope: { kind: 'guildChannel', guildId: '200', channelId: '300' }, installationAuthorizationRef: APPROVAL,
    }) };
    recordHomeChannelAppReturn(returned);
    const resumed = await mountPage(pluginId, true, null);
    await waitForHomeGovernance(() => expect(resumed.screen.findByTestId('channels-provider-setup-unavailable')).not.toBeNull());
    expect(readHomeChannelAppReturn()).toEqual(returned);
    expect(home.requestsFor('/v1/plugins/webhooks/slack/complete')).toEqual([]);
    expect(resumed.creations).toEqual([]);
    expect(machineRpc).not.toHaveBeenCalled();
});

it.each([SLACK, DISCORD])('opens the %s approval in the current browser tab and can retry a launch failure', async pluginId => {
    answerFeatures([SLACK, DISCORD]);
    const provider = pluginId === SLACK ? 'slack' : 'discord';
    const authorizeUrl = `https://${provider}.test/authorize`;
    const popup = vi.fn(() => null);
    vi.stubGlobal('open', popup);
    assignApproval.mockImplementationOnce(() => { throw new Error('Navigation unavailable'); });
    const installPath = `/v1/plugins/webhooks/${provider}/install`;
    const approval = createDeferred<void>();
    home.answer(serverId, installPath, { body: { authorizeUrl }, respondAfter: approval.promise });
    const row = `channels-provider-setup-${pluginId}-slack-provider-home`;
    const { screen } = await mountPage(pluginId);
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await screen.pressByTestIdAsync(row);
    if (pluginId === DISCORD) {
        await screen.pressByTestIdAsync('channels-home-app-place-direct');
        await screen.pressByTestIdAsync('channels-home-app-place-continue');
    }
    try {
        await waitForHomeGovernance(() => expect(home.requestsFor(installPath)).toHaveLength(1));
        expect(assignApproval).not.toHaveBeenCalled();
    } finally {
        approval.resolve();
    }
    await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalledWith(authorizeUrl));
    await waitForHomeGovernance(() => expect(screen.findByTestId('channels-home-app-retry')).not.toBeNull());
    await screen.pressByTestIdAsync('channels-home-app-retry');
    await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalledTimes(2));
    expect(popup).not.toHaveBeenCalled();
    expect(await TokenStorage.getPendingExternalConnect()).toMatchObject({ provider, accountId: 'owner' });
});

it.each([SLACK, DISCORD])('leaves a returned %s approval to the Account that asked for it', async pluginId => {
    answerFeatures([SLACK, DISCORD]);
    const provider = pluginId === SLACK ? 'slack' : 'discord';
    home.answer(serverId, `/v1/plugins/webhooks/${provider}/install`, { body: { authorizeUrl: `https://${provider}.test/authorize` } });
    home.answer(serverId, '/v1/plugins/webhooks/slack/complete', { status: 403, body: { error: 'always_on_required' } });
    const row = `channels-provider-setup-${pluginId}-slack-provider-home`;
    const asking = await mountPage(pluginId);
    await waitForHomeGovernance(() => expect(asking.screen.findByTestId(row)).not.toBeNull());
    await asking.screen.pressByTestIdAsync(row);
    if (pluginId === DISCORD) {
        await asking.screen.pressByTestIdAsync('channels-home-app-place-direct');
        await asking.screen.pressByTestIdAsync('channels-home-app-place-continue');
    }
    await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalled());
    const pending = await TokenStorage.getPendingExternalConnect();
    expect(pending).toMatchObject({ provider, serverId: expect.any(String), accountId: 'owner' });
    await asking.screen.unmount();

    // Another Account of the same Home is open in this App when the browser comes back.
    await home.switchAccount(serverId, 'other', { currentAccount: true });
    answerFeatures([SLACK, DISCORD]);
    const returned = { pluginId, requestedBy: { serverId: pending!.serverId!, accountId: pending!.accountId! }, installation: pluginId === SLACK ? 'pending-approval' : JSON.stringify({
        applicationId: '100', scope: { kind: 'guildChannel', guildId: '200', channelId: '300', guildJoinedAtMs: 1 }, installationAuthorizationRef: APPROVAL }) };
    recordHomeChannelAppReturn(returned);
    const other = await mountPage(pluginId);
    await waitForHomeGovernance(() => expect(other.screen.findByTestId(row)).not.toBeNull());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(readHomeChannelAppReturn()).toEqual(returned);
    expect(home.requestsFor('/v1/plugins/webhooks/slack/complete')).toEqual([]);
    expect(other.selections).toEqual([]);
    await other.screen.unmount();

    await home.switchAccount(serverId, 'owner', { currentAccount: true });
    answerFeatures([SLACK, DISCORD]);
    const back = await mountPage(pluginId);
    await waitForHomeGovernance(() => expect(readHomeChannelAppReturn()).toBeNull());
    if (pluginId === SLACK) await waitForHomeGovernance(() => expect(home.requestsFor('/v1/plugins/webhooks/slack/complete')).toHaveLength(1));
    else await waitForHomeGovernance(() => expect(back.selections).toHaveLength(1));
});

it('opens Plugins settings when the selected computer has no conversation providers', async () => {
    answerFeatures([]);
    const { router } = await import('expo-router');
    const push = vi.spyOn(router, 'push');
    try {
        const { screen } = await mountPage(SLACK, true, MACHINE.machineId, false);
        await waitForHomeGovernance(() => expect(screen.findByTestId('channels-provider-setup-none-available')).not.toBeNull());
        await screen.pressByTestIdAsync('channels-provider-setup-open-plugins');
        expect(push).toHaveBeenCalledWith('/settings/plugins');
    } finally {
        push.mockRestore();
    }
});

describe('connecting Slack with the app this Home runs', () => {
    it('opens the approval, and back on the page creates the connection with that approval and its own account', async () => {
        answerFeatures([SLACK]);
        home.answer(serverId, '/v1/plugins/webhooks/slack/install', { body: { authorizeUrl: 'https://slack.test/oauth/v2/authorize?state=s' } });
        const { screen, selections, creations } = await mountPage();
        await waitForHomeGovernance(() => expect(screen.findByTestId(HOME_ROW)).not.toBeNull());
        expect(screen.findByTestId(OWN_ROW)).not.toBeNull();
        expect(screen.getTextContent()).toContain('wake a sleeping cloud computer');
        await screen.pressByTestIdAsync(HOME_ROW);
        await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalledWith('https://slack.test/oauth/v2/authorize?state=s'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('channels-home-app-approving')).not.toBeNull());
        expect(await TokenStorage.getPendingExternalConnect()).toMatchObject({ provider: 'slack', serverUrl: 'https://channels-slack.test' });

        home.answer(serverId, '/v1/plugins/webhooks/slack/complete', { body: { botToken: 'token-value', installationAuthorizationRef: APPROVAL } });
        // The Home's record of the attempt names the computer that continues it.
        home.answer(serverId, 'GET /v2/connect/connected-account-attempt-transactions/attempt', { body: {
            kind: 'manual', revision: 1, content: { t: 'plain', v: {} }, expiresAtMs: Date.now() + 60_000,
            scope: { machineId: 'computer', service: ACCOUNT.service, modeId: 'events-api-bot-token', intent: 'connect', phase: 'awaitingManual', createdAtMs: Date.now() },
        } });
        const commands: unknown[] = [];
        machineRpc.mockImplementation(async ({ payload }) => {
            const { command, machineId } = payload as { machineId: string; command: Record<string, unknown> };
            commands.push({ machineId, ...command });
            return command.operation === 'beginConnect' ? { status: 'awaitingManual', attemptId: 'attempt' }
                : { status: 'connected', attemptId: 'attempt', account: ACCOUNT };
        });
        home.answer(serverId, '/v1/plugins/webhooks/endpoints/ensure', { body: { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', revision: 1,
            publicUrl: 'https://channels-slack.test/hooks/wh_ep_AAAAAAAAAAAAAAAAAAAAAA', readiness: 'ready' } });
        recordHomeChannelAppReturn({ pluginId: SLACK, installation: 'pending-approval' });

        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Create connection'));
        expect(home.requestsFor('/v1/plugins/webhooks/slack/complete').map(request => request.input)).toEqual([{ pending: 'pending-approval' }]);
        // The token becomes this person's own account, kept by the computer the page works with.
        expect(commands).toEqual([
            { machineId: 'computer', operation: 'beginConnect', service: { pluginId: SLACK, localId: 'slack-bot' }, modeId: 'events-api-bot-token' },
            { machineId: 'computer', operation: 'submitManual', attemptId: 'attempt', fields: { botToken: 'token-value' } },
        ]);
        expect(selections).toEqual([{ credentialRef: ACCOUNT, transport: 'durablePush' }]);
        await screen.pressByTestIdAsync('channels-provider-setup-create');
        await waitForHomeGovernance(() => expect(creations).toHaveLength(2));
        expect(home.requestsFor('/v1/plugins/webhooks/endpoints/ensure').map(request => (request.input as { setup: unknown }).setup))
            .toEqual([{ kind: 'slackSharedInstallationV1', appId: 'A1', teamId: 'T1', installationAuthorizationRef: APPROVAL }]);
        expect(creations[1]).toMatchObject({ credentialRef: ACCOUNT, installationAuthorizationRef: APPROVAL });
    });

    it.each(['Home', 'computer'] as const)('finishes the same Slack approval after a temporary %s failure', async failure => {
        answerFeatures([SLACK]);
        const complete = '/v1/plugins/webhooks/slack/complete';
        const completed = { body: { botToken: 'token-value', installationAuthorizationRef: APPROVAL } };
        home.answer(serverId, complete, failure === 'Home' ? { status: 503, body: { error: 'request_failed' } } : completed);
        home.answer(serverId, 'GET /v2/connect/connected-account-attempt-transactions/attempt', { body: {
            kind: 'manual', revision: 1, content: { t: 'plain', v: {} }, expiresAtMs: Date.now() + 60_000,
            scope: { machineId: 'computer', service: ACCOUNT.service, modeId: 'events-api-bot-token', intent: 'connect', phase: 'awaitingManual', createdAtMs: Date.now() },
        } });
        let online = failure !== 'computer';
        machineRpc.mockImplementation(async ({ payload }) => {
            if (!online) throw new Error('Computer temporarily unavailable');
            const { command } = payload as { command: { operation: string } };
            return command.operation === 'beginConnect' ? { status: 'awaitingManual', attemptId: 'attempt' }
                : { status: 'connected', attemptId: 'attempt', account: ACCOUNT };
        });
        const { screen, selections } = await mountPage();
        recordHomeChannelAppReturn({ pluginId: SLACK, installation: 'pending-approval' });
        await waitForHomeGovernance(() => expect(screen.findByTestId('channels-home-app-failed')).not.toBeNull());

        online = true;
        home.answer(serverId, complete, failure === 'Home' ? completed : { status: 409, body: { error: 'installation_conflict' } });
        await screen.pressByTestIdAsync('channels-home-app-retry');
        await waitForHomeGovernance(() => expect(selections).toEqual([{ credentialRef: ACCOUNT, transport: 'durablePush' }]));
        expect(home.requestsFor(complete)).toHaveLength(failure === 'Home' ? 2 : 1);
        expect(assignApproval).not.toHaveBeenCalled();
    });

    it('starts a new Slack approval when Try again follows a completion conflict', async () => {
        answerFeatures([SLACK]);
        const install = '/v1/plugins/webhooks/slack/install';
        const complete = '/v1/plugins/webhooks/slack/complete';
        const initialUrl = 'https://slack.test/oauth/v2/authorize?state=initial';
        const freshUrl = 'https://slack.test/oauth/v2/authorize?state=fresh';
        home.answer(serverId, install, { body: { authorizeUrl: initialUrl } });
        const { screen } = await mountPage();
        await waitForHomeGovernance(() => expect(screen.findByTestId(HOME_ROW)).not.toBeNull());
        await screen.pressByTestIdAsync(HOME_ROW);
        await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalledWith(initialUrl));

        home.answer(serverId, complete, { status: 403, body: { error: 'installation_conflict' } });
        await act(async () => { recordHomeChannelAppReturn({ pluginId: SLACK, installation: 'expired-approval' }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('channels-home-app-retry')).not.toBeNull());

        home.answer(serverId, install, { body: { authorizeUrl: freshUrl } });
        await screen.pressByTestIdAsync('channels-home-app-retry');
        await waitForHomeGovernance(() => expect({
            approvalsOpened: assignApproval.mock.calls.map(([url]) => url),
            completions: home.requestsFor(complete).map(request => request.input),
        }).toEqual({ approvalsOpened: [initialUrl, freshUrl], completions: [{ pending: 'expired-approval' }] }));
        expect(home.requestsFor(install)).toHaveLength(2);
    });

    it('says why it is not connected yet when the approval was refused, and keeps the own-app way', async () => {
        answerFeatures([SLACK]);
        const { screen } = await mountPage();
        await waitForHomeGovernance(() => expect(screen.findByTestId(HOME_ROW)).not.toBeNull());
        recordHomeChannelAppReturn({ pluginId: SLACK, error: 'access_denied' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('It was cancelled in Slack'));
        expect(screen.findByTestId('channels-home-app-retry')).toBeNull();
        home.answer(serverId, '/v1/plugins/webhooks/slack/install', { status: 403, body: { error: 'always_on_required' } });
        await screen.pressByTestIdAsync(HOME_ROW);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('needs Always-On'));
        expect(assignApproval).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(OWN_ROW);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Create connection'));
        expect(screen.findByTestId('channels-home-app-failed')).toBeNull();
    });

    it.each([['manage'], ['use']] as const)('says before the press what a computer without Work intake needs (%s)', async role => {
        answerFeatures();
        const roleChanges: unknown[] = [];
        machineRpc.mockImplementation(async input => {
            const { method, payload } = input as unknown as { method: string; payload: { policy: unknown } };
            if (method === RPC_METHODS.MACHINES_ROLES_SET) roleChanges.push(payload.policy);
            return { status: 'applied', policy: payload.policy, metadataVersion: 2 };
        });
        const base = createHydratedPlainMachineFixture({ id: MACHINE.machineId, accountId: 'owner', machine: { active: true, activeAt: Date.now() } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{ ...base, access: { ...base.access!, role },
            metadata: { ...base.metadata!, rolesV1: { active: ['sessions'] } } }]);
        const { screen, creations } = await mountPage(SLACK, false);
        await waitForHomeGovernance(() => expect(screen.findByTestId(OWN_ROW)).not.toBeNull());
        await screen.pressByTestIdAsync(OWN_ROW);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Create connection'));
        // Alerts also work there without Work intake, so this only tells who can turn it on.
        expect(screen.findByTestId(role === 'use' ? 'channels-connect-intake-unavailable' : 'channels-connect-intake')).not.toBeNull();
        expect(roleChanges).toEqual([]);
        await screen.pressByTestIdAsync('channels-provider-setup-create');
        await waitForHomeGovernance(() => expect(creations).toHaveLength(1));
        // The Action that saves the connection turns it on, for every caller; the page adds no second change.
        expect(roleChanges).toEqual([]);
    });

    it('keeps the Home app hidden when the Broker reports it configured without a Home offer', async () => {
        answerFeatures([], undefined, [SLACK, DISCORD]);
        const { screen } = await mountPage();
        await waitForHomeGovernance(() => expect(screen.findByTestId(OWN_ROW)).not.toBeNull());
        expect(screen.findByTestId(HOME_ROW)).toBeNull();
    });

    it('offers only the own-app way on a Home without its own Slack app', async () => {
        answerFeatures();
        const { screen } = await mountPage();
        await waitForHomeGovernance(() => expect(screen.findByTestId(OWN_ROW)).not.toBeNull());
        expect(screen.findByTestId(HOME_ROW)).toBeNull();
    });
});

describe('connecting Discord with the bot this Home runs', () => {
    const row = `channels-provider-setup-${DISCORD}-slack-provider-home`;
    const scope = { kind: 'guildChannel', guildId: '200', channelId: '300', guildJoinedAtMs: 1 } as const;

    it('asks for the channel, opens its approval, and creates the connection for that channel without an account', async () => {
        answerFeatures([DISCORD]);
        home.answer(serverId, '/v1/plugins/webhooks/discord/install', { body: { authorizeUrl: 'https://discord.test/oauth2/authorize?state=s' } });
        const { screen, selections, creations } = await mountPage(DISCORD);
        await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
        expect(screen.getTextContent()).toContain('wake a sleeping cloud computer');
        await screen.pressByTestIdAsync(row);
        await waitForHomeGovernance(() => expect(screen.findByTestId('channels-home-app-place-link')).not.toBeNull());
        expect(screen.getTextContent()).toContain('pass through this Home in readable form');
        // Not a channel: the page says so, and nothing can be sent.
        await act(async () => { screen.changeTextByTestId('channels-home-app-place-link', 'https://discord.com/channels/@me/300'); });
        expect(screen.getTextContent()).toContain('isn’t a link to a Discord channel');
        await act(async () => { screen.changeTextByTestId('channels-home-app-place-link', ' https://discord.com/channels/200/300 '); });
        await screen.pressByTestIdAsync('channels-home-app-place-continue');
        await waitForHomeGovernance(() => expect(assignApproval).toHaveBeenCalledWith('https://discord.test/oauth2/authorize?state=s'));
        expect(home.requestsFor('/v1/plugins/webhooks/discord/install').map(request => request.input))
            .toEqual([{ kind: 'guildChannel', guildId: '200', channelId: '300' }]);
        expect(await TokenStorage.getPendingExternalConnect()).toMatchObject({ provider: 'discord' });

        home.answer(serverId, '/v1/plugins/webhooks/endpoints/ensure', { body: { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', revision: 1,
            publicUrl: 'https://channels-slack.test/hooks/wh_ep_AAAAAAAAAAAAAAAAAAAAAA', readiness: 'ready' } });
        recordHomeChannelAppReturn({ pluginId: DISCORD,
            installation: JSON.stringify({ applicationId: '100', scope, installationAuthorizationRef: APPROVAL }) });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Create connection'));
        const setupInput = { credentialRef: null, homeInstallation: { kind: 'discordSharedInstallationV1', applicationId: '100', scope } };
        expect(selections).toEqual([setupInput]);
        await screen.pressByTestIdAsync('channels-provider-setup-create');
        await waitForHomeGovernance(() => expect(creations).toHaveLength(2));
        expect(home.requestsFor('/v1/plugins/webhooks/endpoints/ensure').map(request => (request.input as { setup: unknown }).setup))
            .toEqual([{ ...setupInput.homeInstallation, installationAuthorizationRef: APPROVAL }]);
        expect(creations[1]).toMatchObject({ credentialRef: null, installationAuthorizationRef: APPROVAL });
    });

    it('asks nothing more for direct messages, and says who may add a channel when it was refused', async () => {
        answerFeatures([DISCORD]);
        home.answer(serverId, '/v1/plugins/webhooks/discord/install', { body: { authorizeUrl: 'https://discord.test/oauth2/authorize?state=d' } });
        const { screen } = await mountPage(DISCORD);
        await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
        await screen.pressByTestIdAsync(row);
        await screen.pressByTestIdAsync('channels-home-app-place-direct');
        expect(screen.findByTestId('channels-home-app-place-link')).toBeNull();
        await screen.pressByTestIdAsync('channels-home-app-place-continue');
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/plugins/webhooks/discord/install').map(request => request.input))
            .toEqual([{ kind: 'directMessage' }]));
        recordHomeChannelAppReturn({ pluginId: DISCORD, error: 'installation_conflict' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('not an administrator of that server'));
    });
});

describe('how a new Telegram bot starts out receiving messages', () => {
    const row = (pluginId: string) => `channels-provider-setup-${pluginId}-slack-provider`;
    const managedList = '/v1/machines/managed/actions/list';

    /** The computer this page works with, as one the Home runs (it can sleep) or somebody's own. */
    function answerComputer(runByHome: boolean) {
        const provider = { pluginId: 'happier.machine.coder', localId: 'coder' };
        home.answer(serverId, managedList, { body: { machines: runByHome ? [ManagedMachineV1Schema.parse({
            id: 'managed', homeId: HOME_ID, custodianAccountId: 'owner',
            launch: { provider, schemaVersion: 1, name: 'Build box', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            controller: { machineId: 'controller', installationId: 'controller-installation' }, enrolledMachineId: MACHINE.machineId,
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'running', storage: 'retained' } })] : [] } });
    }

    it('starts with webhooks on a computer the Home runs, and only for the provider that asks', async () => {
        answerFeatures(undefined, true);
        answerComputer(true);
        const telegram = await mountPage(TELEGRAM);
        await waitForHomeGovernance(() => expect(home.requestsFor(managedList)).not.toHaveLength(0));
        await waitForHomeGovernance(() => expect(telegram.screen.findByTestId(row(TELEGRAM))).not.toBeNull());
        await telegram.screen.pressByTestIdAsync(row(TELEGRAM));
        await waitForHomeGovernance(() => expect(telegram.selections).toEqual([{ transport: 'durablePush' }]));

        const slack = await mountPage(SLACK);
        await waitForHomeGovernance(() => expect(slack.screen.findByTestId(row(SLACK))).not.toBeNull());
        await slack.screen.pressByTestIdAsync(row(SLACK));
        await waitForHomeGovernance(() => expect(slack.selections).toEqual([undefined]));
    });

    it.each([
        ['your own computer', false, true],
        ['a Home that providers cannot reach', true, undefined],
    ] as const)('leaves the form as it is on %s', async (_name, runByHome, publicWebhooks) => {
        answerFeatures(undefined, publicWebhooks);
        answerComputer(runByHome);
        const { screen, selections } = await mountPage(TELEGRAM);
        if (publicWebhooks) await waitForHomeGovernance(() => expect(home.requestsFor(managedList)).not.toHaveLength(0));
        await waitForHomeGovernance(() => expect(screen.findByTestId(row(TELEGRAM))).not.toBeNull());
        await screen.pressByTestIdAsync(row(TELEGRAM));
        await waitForHomeGovernance(() => expect(selections).toEqual([undefined]));
    });
});
