import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes';
import { DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, GITHUB_HOME_APP_INSTALL_PATH_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import type { FreshPluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';

// The browser window GitHub's approval opens in.
const openExternalUrl = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { useGithubHomeAppDelivery } = await import('./githubHomeAppDelivery');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');

const { pluginId } = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1;
const TARGET = { machineId: 'computer', materializationId: 'github-on-computer', pluginId };
const CONNECTED = { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ', sourceInstanceId: 'github:installation:123' };
const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize?state=one';
let serverId: string;

const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
    webhookEndpointSetup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
    event: {
        id: `${pluginId}/events/push`, identity: { pluginId, localId: 'events/push' }, occurrenceId: 'github-a',
        sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' }, title: 'Push', description: null,
        payloadSchema: { type: 'object', additionalProperties: false },
        automation: { v: 1, eligible: true, source: {
            sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull', 'durablePush'],
            sourceConfigSchema: { type: 'object' },
            setupActionRef: { pluginId, localId: GITHUB_EVENT_SETUP_ACTIONS_V1.repository },
            webhookContributionRef: { pluginId, localId: 'github-events' },
        } },
    },
    setupAction: {
        id: `${pluginId}/${GITHUB_EVENT_SETUP_ACTIONS_V1.repository}`,
        identity: { pluginId, localId: GITHUB_EVENT_SETUP_ACTIONS_V1.repository }, occurrenceId: 'github-a',
        title: 'Choose a repository', description: null, inputSchema: { type: 'object', additionalProperties: false }, inputHints: null,
    },
});

beforeEach(async () => {
    openExternalUrl.mockClear();
    await home.reset();
    serverId = await home.addHome({ name: 'GitHub', serverUrl: 'https://github-home.test', serverIdentityId: 'srv_github_home',
        accountId: 'owner', currentAccount: true });
});
afterEach(async () => {
    await standardCleanup();
    await TokenStorage.clearPendingExternalConnect();
    await home.reset();
});

function offer(homeChannelApps: readonly string[]) {
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_github_home' } } });
    features.capabilities.plugins = { uiArtifactHosting: { enabled: false }, homeChannelApps: [...homeChannelApps] };
    home.answer(serverId, '/v1/features', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
}

async function mount(selected = event) {
    const hook = await renderHook(() => {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        return { ...useGithubHomeAppDelivery(selected, binding), binding };
    });
    await waitForHomeGovernance(() => expect(hook.getCurrent().binding).not.toBeNull());
    return { accountLifetime: hook.getCurrent().binding!, hook };
}

/** Starts the setup's webhook step with `endpointMachine` as the computer the Account's webhook already reaches. */
async function start(mounted: Awaited<ReturnType<typeof mount>>, signal: AbortSignal, endpointMachine = TARGET.machineId) {
    let settled: Awaited<ReturnType<ReturnType<typeof useGithubHomeAppDelivery>['ensure']>> | undefined;
    await act(async () => {
        void mounted.hook.getCurrent().ensure({
            eligibleEvent: event, sourceInstanceId: 'github:repository:42', accountLifetime: mounted.accountLifetime, signal,
            sourceConfig: { v: 1, repository: { repositoryId: '42', nameWithOwner: 'acme/widgets' } },
            origin: { origin: { serverIdentityId: 'srv_github_home', materializationRef: TARGET } } as FreshPluginMachineExecutionOriginV1,
            // The Home's own read of the webhook; its fields beyond the ones used here are the schema's concern.
            executeAction: async () => ({
                webhookEndpointId: CONNECTED.webhookEndpointId, revision: 1, contribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
                targetMaterialization: { ...TARGET, machineId: endpointMachine }, sourceInstanceId: CONNECTED.sourceInstanceId,
                routing: 'providerInstallation', readiness: 'ready', publicUrl: 'https://github-home.test/v1/plugins/webhooks/shared', createdAt: 1,
            }),
        }).then(result => { settled = result; });
        await Promise.resolve();
    });
    return () => settled;
}

const asked = () => home.requestsFor(GITHUB_HOME_APP_INSTALL_PATH_V1);

describe('delivery through this Home’s GitHub app', () => {
    it('is offered only where the Home runs the app and the Event comes from a repository webhook', async () => {
        offer(['happier.channel.slack']);
        expect((await mount()).hook.getCurrent().offered).toBe(false);
        offer([pluginId]);
        expect((await mount()).hook.getCurrent().offered).toBe(true);
        const pollingOnly = { ...event, event: { ...event.event, automation: { ...event.event.automation, source: {
            ...event.event.automation.source, supportedObservationTransports: ['checkpointedPull' as const] } } } };
        expect((await mount(pollingOnly)).hook.getCurrent().offered).toBe(false);
    });

    it('waits while the person approves in GitHub and continues when the Home reports the new webhook', async () => {
        offer([pluginId]);
        home.answer(serverId, GITHUB_HOME_APP_INSTALL_PATH_V1, { body: { authorizeUrl: AUTHORIZE_URL } });
        const mounted = await mount();
        const settled = await start(mounted, new AbortController().signal);
        await waitForHomeGovernance(() => expect(mounted.hook.getCurrent().approval?.open).toBeTypeOf('function'));
        expect(asked()[0]?.input).toEqual({ repository: 'acme/widgets', targetMaterialization: TARGET });
        expect(openExternalUrl).not.toHaveBeenCalled();

        await act(async () => mounted.hook.getCurrent().approval?.open?.());
        await waitForHomeGovernance(() => expect(openExternalUrl).toHaveBeenCalledWith(AUTHORIZE_URL));
        expect(await TokenStorage.getPendingExternalConnect()).toMatchObject({ provider: 'github', serverId: mounted.accountLifetime.scope.serverId, returnTo: '/settings/plugins/webhooks' });

        // The page that finishes it is another window; the Home tells this one.
        home.answer(serverId, GITHUB_HOME_APP_INSTALL_PATH_V1, { body: { connected: CONNECTED } });
        await act(async () => publishHomeAccountChange(serverId,
            [buildPluginDomainAccountChangeEntityId({ pluginId, pluginDomain: 'webhook' })], { changeKinds: ['pluginDomain'] }));
        await waitForHomeGovernance(() => expect(settled()).toMatchObject({ kind: 'available', connected: CONNECTED,
            endpoint: { webhookEndpointId: CONNECTED.webhookEndpointId, viaHomeApp: true, oneTimeGeneratedSecret: null } }));
        expect(asked()).toHaveLength(2);
        expect(mounted.hook.getCurrent().approval).toBeNull();
    });

    it('says why it can’t continue, asks again on request, and ends with the setup', async () => {
        offer([pluginId]);
        home.answer(serverId, GITHUB_HOME_APP_INSTALL_PATH_V1, { status: 403, body: { error: 'always_on_required' } });
        const mounted = await mount();
        const setup = new AbortController();
        const settled = await start(mounted, setup.signal, 'another-computer');
        await waitForHomeGovernance(() => expect(mounted.hook.getCurrent().approval).toMatchObject({ failure: 'always_on_required', open: null }));

        home.answer(serverId, GITHUB_HOME_APP_INSTALL_PATH_V1, { body: { connected: CONNECTED } });
        await act(async () => mounted.hook.getCurrent().approval?.checkAgain());
        await waitForHomeGovernance(() => expect(mounted.hook.getCurrent().approval).toMatchObject({ failure: 'other_computer', checking: false }));
        expect(settled()).toBeUndefined();

        await act(async () => setup.abort());
        await waitForHomeGovernance(() => expect(settled()).toEqual({ kind: 'unavailable' }));
        expect(mounted.hook.getCurrent().approval).toBeNull();
    });
});
