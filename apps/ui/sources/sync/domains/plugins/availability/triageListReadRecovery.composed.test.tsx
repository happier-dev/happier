import { bridgePackagedHostModules, packaged } from './triageBundledActions.test-support';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { PluginCollectionQueryRequestV1Schema, type PluginCollectionQueryRequestV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    const { createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return { ...actual, ...createCapturingSectionListMock().module };
});
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => account.home.request(input, init)));

const account = createProviderSettingsAccountHarness();
const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
const { createBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
const { getPluginUiEphemeralSharedScope } = await import('@/components/plugins/surfaces/pluginUiEphemeralSharedScope');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
const { createPluginUiDataClient } = await import('@/sync/api/plugins/data/pluginUiDataClient');
const { createPluginUiProjectedActionResolver } = await import('@/sync/domains/plugins/ui/projection');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { storage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('./projection');
const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');

const { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } =
    await import('../../../../../../../packages/plugins/triage/src/ui/navigation/location');

const { renderSurface } = await import('../../../../../../../packages/plugins/triage/src/ui/surface');
const tasksModule = { renderSurface };

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
    await unmount?.();
    unmount = undefined;
    clearPluginAccountAvailabilityProjection();
    await account.reset();
    storage.setState(storage.getInitialState(), true);
});

type HomeSocket = Parameters<NonNullable<Parameters<typeof account.restore>[0]['captureSocket']>>[0];

async function mountTasksWithHomeFailure(failure?: 403 | 503 | 'disconnect' | Promise<void>,
    originProbe?: { module: typeof tasksModule; installReads: (manifest: import('@happier-dev/protocol/plugins/manifest').ParsedPluginManifestV2) => void },
    collectionFault?: { kind: 'transport' | 'forbidden' | 'bad-query'; target?: 'pins'; whileOpening?: boolean; duringReread?: boolean }) {
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    Object.assign(Platform, { OS: 'ios' });
    onTestFinished(() => { Object.assign(Platform, { OS: previousPlatform }); });
    await bridgePackagedHostModules([...packaged.hostModules]);
    const sockets: HomeSocket[] = [];
    let homeAway = false;
    const homeSocket = () => {
        const socket = sockets.findLast(candidate => candidate.auth && 'clientPurpose' in candidate.auth
            && candidate.auth.clientPurpose === 'sync' && candidate.listeners('connect').length > 0);
        if (!socket) throw new Error('Expected the mounted Account socket');
        return socket;
    };
    const disconnectHome = () => {
        const socket = homeSocket();
        homeAway = true;
        if (!socket.connected) return;
        socket.connected = false;
        for (const listener of socket.listeners('disconnect')) listener('transport close');
    };
    await account.restore({ machines: [], currentAccount: true, serverIdentityId: 'srv_triage_list_recovery',
        ...(collectionFault ? { captureSocket: (socket: HomeSocket) => {
            sockets.push(socket);
            const connect = socket.connect.bind(socket);
            socket.connect = () => homeAway ? socket : connect();
        } } : {}),
        features: createRootLayoutFeaturesResponse({
            features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } } },
        }) });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = lifetime;
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    account.home.answer(account.serverId, `GET /v1/account/plugin-storage/${encodeURIComponent(declaration.pluginId)}`, { body: { status: 'absent' } });
    let collectionFaultEnabled = collectionFault !== undefined && !collectionFault.duringReread;
    let recoveryAnswer: Promise<void> | undefined;
    const rosterQuery = vi.fn<(request: PluginCollectionQueryRequestV1) => void>();
    const pinsQuery = vi.fn<(request: PluginCollectionQueryRequestV1) => void>();
    const query = vi.fn((body: unknown) => {
        const request = PluginCollectionQueryRequestV1Schema.safeParse(body);
        const roster = request.success && request.data.collectionId === 'source-instances'
            && request.data.indexId === 'by-lifecycle';
        const pins = request.success && request.data.collectionId === 'user-marks'
            && request.data.indexId === 'by-pinned';
        if (roster) rosterQuery(request.data);
        if (pins) pinsQuery(request.data);
        if ((collectionFault?.target === 'pins' ? pins : roster) && collectionFaultEnabled && collectionFault) {
            if (collectionFault.kind === 'forbidden') return { status: 403, body: { error: 'collection_access_forbidden' } };
            if (collectionFault.kind === 'bad-query') return { status: 400, body: { error: 'collection_query_invalid' } };
            if (!homeAway && recoveryAnswer === undefined) disconnectHome();
            return { dispatchThenFail: true, respondAfter: recoveryAnswer };
        }
        return { body: { rows: [], changeCursor: 1 } };
    });
    account.home.answer(account.serverId, 'POST /v1/plugins/data/query', { select: query });
    account.home.answer(account.serverId, 'GET /v1/tasks', { body: { tasks: [] } });
    account.home.answer(account.serverId, 'GET /v1/kv/todo.index', { status: 404 });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, snapshots: [], materializations: [],
        intentReads: [{ pluginId: declaration.pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
            intent: { pluginId: declaration.pluginId, desiredVersion: null, enabled: true,
                offlineUiHosting: 'disabled', writableCollections: declaration.collectionContracts, revision: 'tasks-home-read' },
        }) }],
    } });
    const availability = readPluginAccountAvailability(scope);
    const selected = await availability.ensureCurrentAccountExecution(declaration.pluginId);
    if (selected.kind !== 'available') throw new Error(`Tasks Account admission failed: ${selected.code}`);
    originProbe?.installReads(selected.manifest);
    const projection = availability.readAccountUiProjection();
    expect(projection).not.toBeNull();
    const accountExecutionOrigin = { ...scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
    const surfaceId = 'tasks-home-read';
    const target = { kind: 'app' } as const;
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: declaration.pluginId, contributionId: 'tasks', surfaceId, surfaceTarget: target,
        placement: 'browserSurface', platform: 'web', channel: 'internal', rendererKind: 'reactNative',
        serverId: scope.serverId, accountLifetime: lifetime, accountExecutionOrigin, occurrenceId: selected.custodyId,
        pluginUiProjection: projection, resolveContributedAction: createPluginUiProjectedActionResolver(projection?.actionsById),
        interactionEnabled: true, daemonInteractionEnabled: false,
        ...(originProbe ? { resourceContext: { kind: 'surface', mountInstanceKey: surfaceId, target } as const } : {}),
    }, binding: { executeHostAction: scopedHomeActionExecutor(scope) } });
    onTestFinished(controller.dispose);
    const { INTERNAL_TASK_DESCRIPTOR_V1 } =
        await import('../../../../../../../packages/plugins/triage/src/internalTasks/contribution');
    const { INTERNAL_TASK_SOURCE_V1, TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
        TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } =
        await import('@happier-dev/triage-protocol/v1');
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const surface = createPluginSurfaceContextFixture({
        ...(failure === undefined ? { targetedContributions: {
            target: { pluginId: declaration.pluginId, occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody },
            points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol,
                contributions: [{
                    protocol, contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId,
                        contributionId: INTERNAL_TASK_SOURCE_V1.localId, occurrenceId: selected.custodyId,
                        sourceCustody: selected.sourceCustody },
                    descriptor: INTERNAL_TASK_DESCRIPTOR_V1, operations: [], surfaces: [],
                }],
            }] }],
        } } : {}),
        mount: { kind: 'destination', destination: { pluginId: declaration.pluginId, localId: 'tasks' },
            container: 'appPage' },
        target, accountEncryptionMode: 'plain', accountScope: { serverId: scope.serverId, accountId: scope.accountId },
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface, requestSurface: controller.surfaceContext, installedMethods: controller.installedMethods,
        getInstalledMethods: () => controller.installedMethods, getAdmissionMethods: () => controller.admissionMethods,
        isCurrent: controller.isCurrent, handleRequest: controller.hostApi.handleRequest,
    });
    onTestFinished(adapter.dispose);
    const lifetimeController = new AbortController();
    onTestFinished(() => lifetimeController.abort());
    const renderContext = Object.freeze({ plugin: { id: declaration.pluginId, version: selected.manifest.version },
        surface, hostApi: adapter.api, signal: lifetimeController.signal,
        subPath: buildTriageRouteSubPathV1(failure === undefined ? {
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1, filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'everyone' },
        } : TRIAGE_ROUTE_DEFAULT_LENS_V1) });
    const activeContext = Object.freeze({ ...renderContext, activity: { active: true } });
    const inactiveContext = Object.freeze({ ...renderContext, activity: { active: false } });
    const ephemeralSharedScope = getPluginUiEphemeralSharedScope({ accountLifetime: lifetime, pluginId: declaration.pluginId,
        occurrenceId: selected.custodyId, accountExecutionOrigin, isCurrent: controller.isCurrent });
    expect(ephemeralSharedScope).not.toBeNull();
    const failedHomeRead = vi.fn(() => {
        if (typeof failure === 'number') return { status: failure };
        if (failure === 'disconnect') return { dispatchThenFail: true };
        return { status: 503, respondAfter: failure };
    });
    if (failure !== undefined) {
        account.home.answer(account.serverId, '/v1/account/encryption/currentness', { select: failedHomeRead });
        invalidateAccountEncryptionModeCache({ serverId: account.serverId });
    }
    const dataClient = createPluginUiDataClient({ pluginId: declaration.pluginId, accountLifetime: lifetime,
        readAvailability: () => readPluginAccountAvailability(scope) });
    const page = (active: boolean, open = true) => (
        <AppShellPluginUiProjectionProvider>
            {open ? <PluginReactNativeSurface surfaceId={surfaceId} decision={{ state: 'load', reason: 'compatible', diagnostics: [] }}
                renderContext={active ? activeContext : inactiveContext} module={originProbe?.module ?? tasksModule}
                privateHostBindings={{ accountLifetime: lifetime, presentationActive: active, ephemeralSharedScope,
                    dataClient: failure === undefined && !originProbe ? dataClient : undefined }} /> : null}
        </AppShellPluginUiProjectionProvider>
    );
    if (collectionFault) {
        const { sync } = await import('@/sync/syncEngine');
        await sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => expect(homeSocket().connected).toBe(true));
        if (collectionFault.whileOpening) await act(async () => disconnectHome());
    }
    const screen = await renderMountedCurrentUiContext(page(true));
    unmount = screen.unmount;
    const setFocus = async (active: boolean) => { await screen.update(page(active)); };
    const diagnostic = () => JSON.stringify({
        codes: screen.tree.root.findAll(node => typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode),
        requests: account.home.requests.map(request => request.path),
    });
    const retry = () => screen.tree.root.findAll(node => node.props.title === 'Retry' && node.props.variant === 'secondary'
        && typeof node.props.onPress === 'function').at(-1);
    const setPageOpen = async (open: boolean) => { await screen.update(page(true, open)); };
    const reconnectHome = async (secondDrop?: Promise<void>) => {
        const { subscribeHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const connected = vi.fn();
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && event.changesCatchUp) connected();
        }, { serverIds: [account.serverId], reconnect: { readNotCurrent: () => true } });
        try {
            await act(async () => {
                if (homeSocket().connected) disconnectHome();
                collectionFaultEnabled = secondDrop !== undefined;
                recoveryAnswer = secondDrop;
                homeAway = false;
                homeSocket().connect();
            });
            await waitForHomeGovernance(() => expect(connected).toHaveBeenCalled());
        } finally { unsubscribe(); }
    };
    const allowCollectionRequests = () => { collectionFaultEnabled = false; };
    const invalidatePinsDuringOutage = async () => {
        const collectionId = 'user-marks';
        const contract = declaration.collectionContracts.find(entry => entry.collectionId === collectionId);
        if (!contract) throw new Error('Expected the pinned marks Collection contract');
        await act(async () => {
            collectionFaultEnabled = true;
            publishActivePluginCollectionChanges([{
                kind: 'pluginDomain', cursor: 2, changedAt: 1,
                entityId: `pluginDomain/${declaration.pluginId}/data-collection/${collectionId}`,
                hint: { pluginDomain: 'dataCollection', pluginId: declaration.pluginId, collectionId,
                    contractDigest: contract.contractDigest, revision: 2, full: true },
            }], undefined, scope);
        });
    };
    return { reconnectHome, allowCollectionRequests, invalidatePinsDuringOutage, rosterQuery, pinsQuery, screen, failedHomeRead, query, retry, setFocus, diagnostic, setPageOpen, accountId: scope.accountId };
}

const listFailure = 'The list could not be read';
const lastingFailure = 'Trying again will not fix this';
const pinsFailure = 'Happier cannot reach your account right now, so pins cannot be changed.';

it('A: clears the opening pins failure with one read on Home return and stays quiet on the next reconnect', async () => {
    const { screen, pinsQuery, reconnectHome, diagnostic } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind: 'transport', target: 'pins' });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(pinsFailure));
    expect(pinsQuery).toHaveBeenCalledOnce();
    const [openingQuery] = pinsQuery.mock.calls[0]!;

    await reconnectHome();
    await waitForHomeGovernance(() => {
        expect(pinsQuery.mock.calls).toEqual([[openingQuery], [openingQuery]]);
        expect(screen.getTextContent(), diagnostic()).not.toContain(pinsFailure);
    });

    await reconnectHome();
    expect(pinsQuery).toHaveBeenCalledTimes(2);
});

it('clears a pins reread failure after a brief outage without rereading on a later reconnect', async () => {
    const { screen, pinsQuery, reconnectHome, invalidatePinsDuringOutage, diagnostic } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind: 'transport', target: 'pins', duringReread: true });
    await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId('triage-tasks-first-run')).not.toBeNull();
        expect(pinsQuery).toHaveBeenCalledOnce();
        expect(screen.getTextContent(), diagnostic()).not.toContain(pinsFailure);
    });
    const [openingQuery] = pinsQuery.mock.calls[0]!;

    await invalidatePinsDuringOutage();
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostic()).toContain(pinsFailure);
        expect(pinsQuery.mock.calls).toEqual([[openingQuery], [openingQuery]]);
    });

    await reconnectHome();
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostic()).not.toContain(pinsFailure);
        expect(pinsQuery.mock.calls).toEqual([[openingQuery], [openingQuery], [openingQuery]]);
    });
    await reconnectHome();
    expect(pinsQuery).toHaveBeenCalledTimes(3);
});

it('rereads the mounted Tasks after a second Home return during the first recovery read', async () => {
    const { screen, rosterQuery, reconnectHome, diagnostic } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind: 'transport' });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    rosterQuery.mockClear();

    let failRecovery!: () => void;
    const recoveryAnswer = new Promise<void>(resolve => { failRecovery = resolve; });
    let interruptedQuery: PluginCollectionQueryRequestV1;
    try {
        await reconnectHome(recoveryAnswer);
        await waitForHomeGovernance(() => expect(rosterQuery).toHaveBeenCalled());
        [interruptedQuery] = rosterQuery.mock.calls[0]!;
        await reconnectHome();
    } finally { failRecovery(); }

    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostic()).not.toContain(listFailure);
        expect(screen.findHostByTestId('triage-tasks-first-run')).not.toBeNull();
        expect(rosterQuery.mock.calls.filter(([request]) => request.limit === interruptedQuery.limit))
            .toEqual([[interruptedQuery], [interruptedQuery]]);
    });
    const recovered = rosterQuery.mock.calls.length;
    await reconnectHome();
    expect(rosterQuery).toHaveBeenCalledTimes(recovered);
});

it.each(['with HTTP', 'before HTTP'] as const)('recovers the opening Tasks list when its socket returns %s', async order => {
    const { screen, rosterQuery, reconnectHome, allowCollectionRequests, diagnostic } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind: 'transport' });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    expect(screen.findHostByTestId('triage-tasks-first-run')).toBeNull();
    const requests = () => rosterQuery.mock.calls.map(([request]) => JSON.stringify(request)).sort();
    const openingReads = requests();
    // The source controls and the list window each request their own roster page.
    expect(new Set(openingReads).size).toBe(2);
    rosterQuery.mockClear();

    if (order === 'with HTTP') {
        await reconnectHome();
    } else {
        const { CHANGES_AFTER_CURSOR_HTTP_HEADER } = await import('@happier-dev/protocol/changes');
        const { subscribeHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const reconnects = vi.fn();
        onTestFinished(subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && event.changesCatchUp) reconnects();
        }, { serverIds: [account.serverId], reconnect: { readNotCurrent: () => true } }));

        let answerHome!: () => void;
        const homeAnswer = new Promise<void>(resolve => { answerHome = resolve; });
        onTestFinished(answerHome);
        const catchUp = vi.fn();
        account.home.answer(account.serverId, 'GET /v2/changes', { select: (_input, request) => {
            catchUp();
            const after = Number(new Headers(request.init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER)
                ?? new URL(request.url).searchParams.get('after') ?? 0);
            return { body: { changes: [], nextCursor: after }, respondAfter: homeAnswer };
        } });
        account.home.answer(account.serverId, 'GET /v2/cursor', { select: () => {
            catchUp();
            return { body: { cursor: 1 }, respondAfter: homeAnswer };
        } });

        let failRereads!: () => void;
        const rereadAnswers = new Promise<void>(resolve => { failRereads = resolve; });
        onTestFinished(failRereads);
        await reconnectHome(rereadAnswers);
        await waitForHomeGovernance(() => expect(rosterQuery).toHaveBeenCalledOnce());
        await act(async () => { failRereads(); });
        await waitForHomeGovernance(() => {
            expect(catchUp, diagnostic()).toHaveBeenCalled();
            expect(requests()).toEqual(openingReads);
            expect(screen.getTextContent(), diagnostic()).toContain(listFailure);
        });
        expect(screen.findHostByTestId('triage-tasks-first-run')).toBeNull();

        const beforeCatchUp = storage.getState().lastSyncAt;
        rosterQuery.mockClear();
        allowCollectionRequests();
        await act(async () => { answerHome(); });
        await waitForHomeGovernance(() => expect(storage.getState().lastSyncAt, diagnostic()).not.toBe(beforeCatchUp));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('triage-tasks-first-run'), diagnostic()).not.toBeNull());
        expect(reconnects).toHaveBeenCalledOnce();
    }

    await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId('triage-tasks-first-run'), diagnostic()).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(listFailure);
        expect(requests()).toEqual(openingReads);
    });
});

it('recovers the mounted Tasks list when Account changes and collection reads fail after the socket returns', async () => {
    const { screen, rosterQuery, reconnectHome, allowCollectionRequests, diagnostic } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind: 'transport' });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    const requests = () => rosterQuery.mock.calls.map(([request]) => JSON.stringify(request)).sort();
    const openingReads = requests();
    rosterQuery.mockClear();

    const { CHANGES_AFTER_CURSOR_HTTP_HEADER } = await import('@happier-dev/protocol/changes');
    const { subscribeHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const reconnects = vi.fn();
    onTestFinished(subscribeHomeAccountChange(event => {
        if (event.source === 'connected' && event.changesCatchUp) reconnects();
    }, { serverIds: [account.serverId], reconnect: { readNotCurrent: () => true } }));

    let httpAvailable = false;
    const { loadSyncTuning } = await import('@/sync/runtime/syncTuning');
    const failedChanges = vi.fn(() => Date.now());
    const answeredChanges = vi.fn(() => Date.now());
    account.home.answer(account.serverId, 'GET /v2/changes', { select: (_input, request) => {
        if (!httpAvailable) {
            failedChanges();
            return { dispatchThenFail: true };
        }
        answeredChanges();
        const after = Number(new Headers(request.init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER)
            ?? new URL(request.url).searchParams.get('after') ?? 0);
        return { body: { changes: [], nextCursor: after } };
    } });

    let failRereads!: () => void;
    const rereadAnswers = new Promise<void>(resolve => { failRereads = resolve; });
    onTestFinished(failRereads);
    await reconnectHome(rereadAnswers);
    await waitForHomeGovernance(() => expect(rosterQuery).toHaveBeenCalledOnce());
    await act(async () => { failRereads(); });
    await waitForHomeGovernance(() => {
        expect(failedChanges, diagnostic()).toHaveBeenCalledTimes(2);
        expect(requests()).toEqual(openingReads);
        expect(screen.getTextContent(), diagnostic()).toContain(listFailure);
    });

    rosterQuery.mockClear();
    allowCollectionRequests();
    httpAvailable = true;

    await waitForHomeGovernance(() => {
        expect(answeredChanges, diagnostic()).toHaveBeenCalledOnce();
        expect(screen.findHostByTestId('triage-tasks-first-run'), diagnostic()).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(listFailure);
        expect(requests()).toEqual(openingReads);
    });
    expect(failedChanges).toHaveBeenCalledTimes(2);
    expect(answeredChanges.mock.results[0]!.value - failedChanges.mock.results[1]!.value)
        .toBeGreaterThanOrEqual(loadSyncTuning().invalidateSyncBackoffMinDelayMs);
    expect(reconnects).toHaveBeenCalledOnce();
});

it.each([false, true])('repeats the mounted Collection read once when Home returns (already away at open: %s)', async whileOpening => {
    const { screen, rosterQuery, reconnectHome, diagnostic } = await mountTasksWithHomeFailure(undefined, undefined,
        { kind: 'transport', whileOpening });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    expect(rosterQuery).toHaveBeenCalled();
    const failedRequests = rosterQuery.mock.calls.map(([request]) => request);
    rosterQuery.mockClear();
    await reconnectHome();
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostic()).not.toContain(listFailure);
        expect(screen.findHostByTestId('triage-tasks-first-run')).not.toBeNull();
    });
    const originalQueries = [...new Set(failedRequests.map(request => JSON.stringify(request)))].sort();
    const repeatedQueries = rosterQuery.mock.calls.map(([request]) => JSON.stringify(request)).sort();
    expect(repeatedQueries).toEqual(originalQueries);
});

it.each(['forbidden', 'bad-query', 'hidden', 'closed'] as const)('keeps the Tasks read quiet on Home return (%s)', async state => {
    const kind = state === 'hidden' || state === 'closed' ? 'transport' : state;
    const { screen, rosterQuery, reconnectHome, diagnostic, setFocus, setPageOpen } = await mountTasksWithHomeFailure(
        undefined, undefined, { kind });
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    if (state === 'hidden') await setFocus(false);
    if (state === 'closed') await setPageOpen(false);
    const before = rosterQuery.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    await reconnectHome();
    expect(rosterQuery).toHaveBeenCalledTimes(before);
});

it.each([503, 'disconnect'] as const)('recovers the mounted Tasks list with its Retry after Home fails (%s)', async failure => {
    const { screen, failedHomeRead, query, retry, diagnostic } = await mountTasksWithHomeFailure(failure);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    expect(failedHomeRead).toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(screen.getTextContent()).not.toContain(lastingFailure);
    expect(screen.getTextContent()).toContain('Try again in a moment.');
    expect(retry()).toBeDefined();

    account.home.answer(account.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    // Changing the answer alone cannot recover the mounted page.
    expect(screen.getTextContent()).toContain(listFailure);
    await act(async () => { retry()!.props.onPress(); });
    await waitForHomeGovernance(() => {
        expect(query).toHaveBeenCalled();
        expect(screen.findHostByTestId('triage-tasks-first-run')).not.toBeNull();
    });
});

it('keeps a Home 403 read refusal permanent in the mounted Tasks list', async () => {
    const { screen, failedHomeRead, query, retry, diagnostic } = await mountTasksWithHomeFailure(403);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(listFailure));
    expect(failedHomeRead).toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(screen.getTextContent()).toContain(lastingFailure);
    expect(retry()).toBeUndefined();
});

it('does not present a cancelled read when the mounted Tasks page loses focus', async () => {
    let finishRead!: () => void;
    const pending = new Promise<void>(resolve => { finishRead = resolve; });
    const { screen, failedHomeRead, setFocus, diagnostic } = await mountTasksWithHomeFailure(pending);
    try {
        await waitForHomeGovernance(() => expect(failedHomeRead, diagnostic()).toHaveBeenCalled());
        await setFocus(false);
        await act(async () => { finishRead(); });
        expect(screen.getTextContent()).not.toContain(listFailure);
        account.home.answer(account.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        await setFocus(true);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('triage-tasks-first-run')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(listFailure);
    } finally { finishRead(); }
});

it('shows another client’s saved plan while Tasks is open and after leaving, with no reads on an unchanged return', async () => {
    const { CHANGES_AFTER_CURSOR_HTTP_HEADER } = await import('@happier-dev/protocol/changes');
    const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { decodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
    const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
    const { TASK_RESOURCE_DELETE_SUFFIX_V1, TaskResourcesListResponseV1Schema, TaskResourceSelectionV1Schema } =
        await import('@happier-dev/protocol/todos/taskResourceV1');
    const { buildTaskResourceChangeEntityIdV1 } = await import('@happier-dev/protocol/todos/taskResourceAddressV1');
    const { createPlainSessionByIdResponseFixture, createSessionFixture } =
        await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createTodoAccountKvTransport } = await import('@/sync/domains/todos/todoAccountKvTransport');
    const { sync } = await import('@/sync/syncEngine');
    const runtime = sync as unknown as { handleUpdate(update: unknown): Promise<void>; changesCursor: string | null };
    const { screen, setPageOpen, accountId, diagnostic } = await mountTasksWithHomeFailure();
    await sync.awaitBootstrapForegroundAcquisition();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('triage-tasks-first-run'), diagnostic()).not.toBeNull());

    const rows = new Map<string, { key: string; version: number; value: string }>();
    const kv = createAccountKvHttpFixture({ rows });
    for (const route of ['GET /v1/kv/todo.index', 'GET /v1/kv', 'POST /v1/kv/bulk']) {
        account.home.answer(account.serverId, route, { select: async (_body, { url, init }) => {
            const response = await kv.handleFetch(url, init);
            if (!response) throw new Error('Unrecognized Task storage route');
            return { status: response.status, body: await response.json() };
        } });
    }
    let heldTaskRead: Promise<void> | undefined;
    // Only the page's own read waits; the other client's write reads on.
    const waitForPageRead = async (init?: RequestInit) => {
        if (new Headers(init?.headers).get('authorization') !== `Bearer ${writerCredentials.token}`) await heldTaskRead;
    };
    const taskOf = ({ key, version, value }: { key: string; version: number; value: string }) => ({
        ownerAccountId: accountId, taskId: key.slice('todo.'.length), version,
        content: decodeBase64StoredJsonContentEnvelope(value), access: 'owner' as const, encryptionMode: 'plain' as const, encryptedDataKey: null,
    });
    const listTasks = vi.fn();
    account.home.answer(account.serverId, 'GET /v1/tasks', { select: async (_body, { url, init }) => {
        await waitForPageRead(init);
        const query = new URL(url).searchParams.get('selection');
        const selection = query === null ? null : TaskResourceSelectionV1Schema.parse(JSON.parse(query));
        const selected = selection === null ? null : new Set(selection.tasks
            .filter(task => task.ownerAccountId === accountId).map(task => `todo.${task.taskId}`));
        if (selection === null) listTasks();
        return { body: TaskResourcesListResponseV1Schema.parse({
            ...(selection === null ? {} : { selectionApplied: true }),
            tasks: [...rows.values()].flatMap(row =>
                row.key === 'todo.index' || (selected !== null && !selected.has(row.key)) ? [] : [taskOf(row)]),
        }) };
    } });
    const writerCredentials = { token: createAccountTokenForTests(accountId, {
        currentAccount: true, signInId: 'other-device',
    }) };

    const changes: Array<{ kind: 'kv'; cursor: number; entityId: string; changedAt: number; hint?: { keys: string[] } }> = [];
    account.home.answer(account.serverId, 'GET /v2/changes', { select: (_input, request) => {
        const after = Number(new Headers(request.init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER)
            ?? new URL(request.url).searchParams.get('after') ?? 0);
        return { body: { changes: changes.filter(change => change.cursor > after),
            nextCursor: Math.max(after, changes.at(-1)?.cursor ?? 0) } };
    } });
    account.home.answer(account.serverId, 'POST /v1/kv', { select: async (_body, { url, init }) => {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${writerCredentials.token}`);
        const response = await kv.handleFetch(url, init);
        if (!response?.ok) throw new Error('Task storage did not commit');
        const receipt: { success: true; results: Array<{ key: string; version: number }> } = await response.json();
        const cursor = 101 + changes.length;
        changes.push({ kind: 'kv', cursor, entityId: 'self', changedAt: cursor, hint: { keys: receipt.results.map(row => row.key) } });
        return { body: receipt };
    } });
    const serverUrl = account.home.requests[0]!.serverUrl;
    const request = (path: string, init?: RequestInit) => account.home.request(new URL(path, serverUrl), init);
    const scope = { accountId, serverId: account.serverId };
    const port = createTodoAccountKvTransport({ credentials: writerCredentials, request, requireCurrent() {} });
    async function savePlan(cursor: number, title: string) {
        const sessionId = `lead-${cursor}`;
        const runId = `run-${cursor}`;
        account.home.answer(account.serverId, `GET /v2/sessions/${sessionId}`, {
            body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId })),
        });
        expect(await writeTask(cursor, 'tasks.internal.create', { plan: { source: { kind: 'session_work', id: runId }, sessionId,
            title, tasks: [{ id: runId, title: 'First helper' }, { id: `${runId}-second`, title: 'Second helper' }] } }), diagnostic())
            .toMatchObject({ status: 'plan_applied' });
    }
    async function writeTask(cursor: number, actionId: 'tasks.internal.create' | 'tasks.internal.delete', input: unknown) {
        const saved = await executeInternalTaskAction({
            actionId, input, scope, port, requireCurrent() {}, createId: () => `task-${cursor}`,
            resources: {
                accountId, requireCurrent() {},
                request: async ({ method, path, body }) => {
                    const response = await request(path, { method, headers: { authorization: `Bearer ${writerCredentials.token}`,
                        'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
                    return { status: response.status, body: await response.json() };
                },
                crypto: {
                    randomBytes: length => new Uint8Array(length),
                    async openAccount() { throw new Error('Plain Account'); },
                    async sealAccount() { throw new Error('Plain Account'); },
                    async openKey() { throw new Error('Plain Account'); },
                    async open() { throw new Error('Plain Account'); },
                    async seal() { throw new Error('Plain Account'); },
                },
            },
        });
        await act(async () => runtime.handleUpdate({ id: `task-save-${cursor}`, seq: cursor, createdAt: cursor,
            body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] } }));
        return saved;
    }

    await savePlan(101, 'Saved while the page is open');
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain('Saved while the page is open'));
    expect(listTasks).toHaveBeenCalledTimes(1);

    await setPageOpen(false);
    await setPageOpen(true);
    expect(screen.getTextContent()).toContain('Saved while the page is open');
    expect(listTasks).toHaveBeenCalledTimes(1);

    await setPageOpen(false);
    await savePlan(102, 'Saved while the page is closed');
    await waitForHomeGovernance(() => expect(runtime.changesCursor).toBe('102'));
    expect(listTasks).toHaveBeenCalledTimes(1);
    await setPageOpen(true);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain('Saved while the page is closed'));
    expect(listTasks).toHaveBeenCalledTimes(2);

    const saveSingle = async (title: string) => {
        const cursor = 101 + changes.length;
        const key = `todo.task-${cursor}`;
        account.home.answer(account.serverId, `GET /v1/tasks/${accountId}/task-${cursor}`, { select: async (_body, { init }) => {
            await waitForPageRead(init);
            const row = rows.get(key);
            return row === undefined ? { status: 404, body: { error: 'task_not_found' } } : { body: taskOf(row) };
        } });
        account.home.answer(account.serverId, `DELETE /v1/tasks/${accountId}/task-${cursor}${TASK_RESOURCE_DELETE_SUFFIX_V1}`, { select: () => {
            rows.delete(key);
            const deleted = 101 + changes.length;
            changes.push({ kind: 'kv', cursor: deleted, changedAt: deleted,
                entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: accountId, taskId: `task-${cursor}` }) });
            return { body: { deleted: true } };
        } });
        expect(await writeTask(cursor, 'tasks.internal.create', { fields: { title } }), diagnostic()).toMatchObject({ status: 'applied' });
        await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(title));
        return `task-${cursor}`;
    };
    const deleteTask = async (taskId: string) => {
        const cursor = 101 + changes.length;
        expect(await writeTask(cursor, 'tasks.internal.delete', { taskId }), diagnostic()).toMatchObject({ status: 'deleted' });
        await waitForHomeGovernance(() => expect(runtime.changesCursor).toBe(String(cursor)));
    };
    const goneWhileAway = await saveSingle('Deleted while the page is closed');
    const goneOnLeaving = await saveSingle('Deleted just before leaving');
    await setPageOpen(false);
    await deleteTask(goneWhileAway);
    await setPageOpen(true);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).not.toContain('Deleted while the page is closed'));

    // Leaving cancels the changed Task's own read. The next visit still has to learn the change.
    const held = Promise.withResolvers<void>();
    heldTaskRead = held.promise;
    await deleteTask(goneOnLeaving);
    await setPageOpen(false);
    heldTaskRead = undefined;
    held.resolve();
    await setPageOpen(true);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).not.toContain('Deleted just before leaving'));

    // A change of several Tasks reads the whole source, and leaving must not lose that either.
    const heldList = Promise.withResolvers<void>();
    heldTaskRead = heldList.promise;
    await savePlan(101 + changes.length, 'Saved just before leaving');
    await waitForHomeGovernance(() => expect(runtime.changesCursor).toBe(String(100 + changes.length)));
    await setPageOpen(false);
    heldTaskRead = undefined;
    heldList.resolve();
    await setPageOpen(true);
    await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain('Saved just before leaving'));
});


const originFailure = 'Couldn’t read where this came from.';

it.each(['remount', 'supersede', 'failed Home'] as const)('handles Home read outcomes in mounted Task origin (%s)', async mode => {
    const { defineUiSurface } = await import('@happier-dev/plugin-ui');
    const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/triage-protocol/v1');
    const { TriageTaskOrigin } = await import('../../../../../../../packages/plugins/triage/src/ui/detail/taskOrigin');
    const { PluginCollectionContractReadRequestV1Schema, PluginCollectionGetRequestV1Schema, PluginCollectionGetResultV1Schema,
        normalizePluginAccountCollectionContractsV1 } =
        await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const { encodePluginCollectionLogicalValueV1 } = await import('@happier-dev/protocol/plugins/data/collectionLogicalCodecV1');
    const { compilePluginJsonSchema, isValidPluginJsonSchemaValue } = await import('@happier-dev/plugin-sdk/manifest');
    const { abortServerFetches } = await import('@/sync/http/client');
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-origin-probe') };
    const first = Promise.withResolvers<void>();
    let originalSignal: AbortSignal | undefined;
    let reads = 0;
    const { screen, diagnostic, setPageOpen } = await mountTasksWithHomeFailure(undefined, {
        module: { renderSurface: defineUiSurface(() => <TriageTaskOrigin entryRef={entryRef} />) },
        installReads(manifest) {
            const contract = normalizePluginAccountCollectionContractsV1({ pluginId: manifest.id,
                contributions: manifest.contributes.accountCollections })
                .find(item => item.collectionId === 'user-marks')!;
            account.home.answer(account.serverId, 'POST /v1/plugins/data/contract', { select: body => {
                const { ref } = PluginCollectionContractReadRequestV1Schema.parse(body);
                expect(ref).toMatchObject({ pluginId: contract.pluginId, collectionId: contract.collectionId });
                return { body: { access: 'writable', contract } };
            } });
            const validate = compilePluginJsonSchema(contract.schema);
            account.home.answer(account.serverId, 'POST /v1/plugins/data/get', { select: (body, { signal }) => {
                const request = PluginCollectionGetRequestV1Schema.parse(body);
                expect(request.collectionId).toBe(contract.collectionId);
                const row = encodePluginCollectionLogicalValueV1({ contract, value: {
                    markTag: request.rowId, pinned: false, markedAtMs: 1, entryRef,
                    displayAtMark: { title: 'The Task', scopeLabel: 'Tasks' },
                    originError: { entryRef: { ...entryRef, entryId: 'original-error' },
                        display: { title: 'Origin before the cut', scopeLabel: 'Tasks' } },
                }, isValidLogicalValue: value => isValidPluginJsonSchemaValue(validate, value),
                    encryptionMode: 'plain', material: null, writePolicy: null, randomBytes: length => new Uint8Array(length) });
                if (row.status !== 'encoded') throw new Error(`Invalid Home fixture: ${row.reason}`);
                const answer = { body: PluginCollectionGetResultV1Schema.parse({
                    row: { rowId: row.rowId, content: row.content, projection: row.projection, revision: 1 },
                    absenceEpoch: 0,
                }) };
                reads += 1;
                if (mode === 'failed Home') return { status: 503, body: { error: 'collection_unavailable' } };
                if (reads !== 1) return answer;
                originalSignal = signal ?? undefined;
                return { ...answer, respondAfter: first.promise };
            } });
        },
    });
    try {
        if (mode === 'failed Home') {
            await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain(originFailure));
            expect(reads).toBe(1);
            return;
        }
        await waitForHomeGovernance(() => expect(originalSignal, diagnostic() + screen.getTextContent()).toBeDefined());
        if (mode === 'remount') {
            await setPageOpen(false);
            expect(originalSignal?.aborted).toBe(true);
            await setPageOpen(true);
            await waitForHomeGovernance(() => expect(screen.getTextContent(), diagnostic()).toContain('Origin before the cut'));
            expect(reads).toBe(2);
        } else {
            await act(async () => { abortServerFetches('manual-retry', { readOnly: true }); });
            expect(originalSignal?.aborted).toBe(true);
            expect(reads).toBe(1);
        }
        expect(screen.getTextContent()).not.toContain(originFailure);
    } finally { first.resolve(); }
});
