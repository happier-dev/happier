import { account, bridgePackagedTriageHostModules, resetTriageDispatchFixture } from './triageAccountDispatch.test-support';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const readGithubDeclarationBytes = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('./generatedBundledPluginUiArtifacts', async () =>
    (await import('./triageAccountDispatch.test-support')).buildPackagedTriageCatalog(readGithubDeclarationBytes));

const { storage } = await import('@/sync/domains/state/storage');
// Resolve the real host module before mounting the page through its lazy boundary.
await import('@/components/plugins/surfaces/PluginSurfaceHost');
const { PluginAppPageScreen } = await import('@/components/appShell/plugins/PluginAppPageScreen');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('./projection');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
const { normalizePluginAccountCollectionContractV1, PluginCollectionContractReadRequestV1Schema } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
const { TaskResourcesListResponseV1Schema } = await import('../../../../../../../packages/protocol/src/todos/taskResourceV1');
const { GITHUB_PLUGIN_ID } = await import('../../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
const { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } = await import('../../../../../../../packages/plugins/triage/src/ui/navigation/location');

let disposeHostModules: (() => void)[] = [];
beforeAll(async () => {
    disposeHostModules = await bridgePackagedTriageHostModules();
});
afterAll(() => {
    for (const dispose of disposeHostModules) dispose();
});

afterEach(async () => {
    readGithubDeclarationBytes.mockReset();
    await resetTriageDispatchFixture();
});

async function mountTasksPage(withOptionalSource: boolean) {
    type HomeSocket = Parameters<NonNullable<NonNullable<Parameters<typeof account.restore>[0]>['captureSocket']>>[0];
    const sockets: HomeSocket[] = [];
    await account.restore({
        currentAccount: true, machines: [], serverIdentityId: 'srv_triage_account_dispatch',
        features: createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true,
            ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } } } }),
        ...(withOptionalSource ? { captureSocket: socket => sockets.push(socket) } : {}),
    });
    const homeSocket = () => sockets.findLast(socket => socket.auth && 'clientPurpose' in socket.auth
        && socket.auth.clientPurpose === 'sync' && socket.listeners('connect').length > 0);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const triage = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const fullTriage = await triage.loadDeclaration!();
    const contracts = fullTriage.normalizedManifest!.contributes.accountCollections.map(contribution =>
        normalizePluginAccountCollectionContractV1({ pluginId: triage.pluginId, contribution }));

    account.home.answer(account.serverId, `GET /v1/account/plugin-storage/${encodeURIComponent(triage.pluginId)}`, { body: { status: 'absent' } });
    account.home.answer(account.serverId, '/v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
    account.home.answer(account.serverId, 'POST /v1/plugins/data/contract', { select: value => {
        const { ref } = PluginCollectionContractReadRequestV1Schema.parse(value);
        const contract = contracts.find(row => row.pluginId === ref.pluginId && row.collectionId === ref.collectionId);
        if (!contract) throw new Error('Unexpected Triage Collection');
        return { body: { access: 'writable', contract } };
    } });
    account.home.answer(account.serverId, 'POST /v1/plugins/data/get', { body: { row: null, absenceEpoch: 0 } });
    account.home.answer(account.serverId, 'POST /v1/plugins/data/query', { body: { rows: [], changeCursor: 1 } });
    // The local Task is built in and read from the real Account Task list endpoint.
    account.home.answer(account.serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({
        tasks: withOptionalSource ? [{
            ownerAccountId: lifetime.scope.accountId, taskId: 'personal-task', version: 1,
            access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
            content: { t: 'plain', v: { id: 'personal-task', title: 'Account personal task', done: false, createdAt: 1, updatedAt: 1 } },
        }] : [],
    }) });

    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [],
        intentReads: [{ pluginId: triage.pluginId, enabled: true, writableCollections: triage.collectionContracts, revision: 'claimed' },
            { pluginId: GITHUB_PLUGIN_ID, enabled: withOptionalSource, writableCollections: [], revision: 'github-catalog' }]
            .map(intent => ({ pluginId: intent.pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
                intent: { ...intent, desiredVersion: null, offlineUiHosting: 'disabled' },
            }) })),
    } });
    const availability = readPluginAccountAvailability(lifetime.scope);
    await availability.ensureCurrentAccountExecution(triage.pluginId);
    if (withOptionalSource) {
        expect(availability.readCurrentAccountExecution(GITHUB_PLUGIN_ID))
            .toMatchObject({ kind: 'unavailable', code: 'plugin_ui_declaration_pending' });
        await waitForHomeGovernance(() => expect(homeSocket()?.connected).toBe(true));
    }

    const screen = await renderMountedCurrentUiContext(
        <PluginSurfaceFocusEligibilityProvider active presentationActive currentUiContextActive>
            <PluginAppPageScreen pluginId={triage.pluginId} localId="tasks"
                subPath={buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                    filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'everyone' }, selection: null })} />
        </PluginSurfaceFocusEligibilityProvider>,
        { withAppShellActions: true },
    );
    const taskReads = () => account.home.requestsFor('/v1/tasks').filter(request => request.method === 'GET');
    return {
        screen, taskReads,
        diagnostics: () => JSON.stringify({
            text: screen.getTextContent(),
            dataReady: storage.getState().isDataReady,
            taskReads: taskReads().length,
        }),
        reconnect: async () => {
            const socket = homeSocket()!;
            await act(async () => {
                socket.connected = false;
                for (const listener of socket.listeners('disconnect')) listener('transport close');
                socket.connect();
            });
        },
    };
}

it('re-reads a failed targeted declaration on reconnect and restores the Tasks list on Retry', async () => {
    const first = Promise.withResolvers<void>();
    const reconnectRead = Promise.withResolvers<void>();
    readGithubDeclarationBytes.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => reconnectRead.promise);
    const { screen, taskReads, diagnostics, reconnect } = await mountTasksPage(true);
    try {
        await waitForHomeGovernance(() => expect(readGithubDeclarationBytes, diagnostics()).toHaveBeenCalledTimes(1));
        await act(async () => first.reject(new Error('Network changed during declaration download')));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('plugin-surface-unavailable-action'), diagnostics()).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('No tasks here');

        await reconnect();
        await waitForHomeGovernance(() => expect(readGithubDeclarationBytes, diagnostics()).toHaveBeenCalledTimes(2));
        await act(async () => reconnectRead.reject(new Error('Declaration download failed after reconnect')));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('plugin-surface-unavailable-action'), diagnostics()).not.toBeNull());

        await screen.pressByTestIdAsync('plugin-surface-unavailable-action');
        await waitForHomeGovernance(() => {
            expect(taskReads(), diagnostics()).not.toHaveLength(0);
            expect(screen.getTextContent()).toContain('1 loaded');
        });
        expect(readGithubDeclarationBytes, diagnostics()).toHaveBeenCalledTimes(3);
    } finally {
        first.resolve();
        reconnectRead.resolve();
        await screen.unmount();
    }
});

it('keeps the ordinary Tasks empty state without any optional source contributions', async () => {
    const { screen, taskReads, diagnostics } = await mountTasksPage(false);
    try {
        await waitForHomeGovernance(() => {
            expect(taskReads(), diagnostics()).not.toHaveLength(0);
            expect(screen.getTextContent()).toContain('Start with your own list');
        });
        expect(screen.findHostByTestId('plugin-surface-unavailable-action')).toBeNull();
        expect(readGithubDeclarationBytes).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
    }
});
