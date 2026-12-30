import { bridgePackagedHostModules, packaged } from './triageBundledActions.test-support';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return { ...actual, ...createCapturingFlatListMock().module };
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

async function mountTasksWithHomeFailure(failure: 403 | 503 | 'disconnect' | Promise<void>) {
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    Object.assign(Platform, { OS: 'ios' });
    onTestFinished(() => { Object.assign(Platform, { OS: previousPlatform }); });
    await bridgePackagedHostModules([...packaged.hostModules]);
    await account.restore({ machines: [], currentAccount: true, serverIdentityId: 'srv_triage_list_recovery',
        features: createRootLayoutFeaturesResponse({
            features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } } },
        }) });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = lifetime;
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    account.home.answer(account.serverId, `GET /v1/account/plugin-storage/${encodeURIComponent(declaration.pluginId)}`, { body: { status: 'absent' } });
    const query = vi.fn(() => ({ body: { rows: [], changeCursor: 1 } }));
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
    }, binding: { executeHostAction: scopedHomeActionExecutor(scope) } });
    onTestFinished(controller.dispose);
    const surface = createPluginSurfaceContextFixture({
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
        subPath: buildTriageRouteSubPathV1(TRIAGE_ROUTE_DEFAULT_LENS_V1) });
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
    account.home.answer(account.serverId, '/v1/account/encryption/currentness', { select: failedHomeRead });
    invalidateAccountEncryptionModeCache({ serverId: account.serverId });
    const page = (active: boolean) => (
        <AppShellPluginUiProjectionProvider>
            <PluginReactNativeSurface surfaceId={surfaceId} decision={{ state: 'load', reason: 'compatible', diagnostics: [] }}
                renderContext={active ? activeContext : inactiveContext} module={tasksModule}
                privateHostBindings={{ accountLifetime: lifetime, presentationActive: active, ephemeralSharedScope }} />
        </AppShellPluginUiProjectionProvider>
    );
    const screen = await renderMountedCurrentUiContext(page(true));
    unmount = screen.unmount;
    const setFocus = async (active: boolean) => { await screen.update(<>{page(active)}</>); };
    const diagnostic = () => JSON.stringify({
        codes: screen.tree.root.findAll(node => typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode),
        requests: account.home.requests.map(request => request.path),
    });
    const retry = () => screen.tree.root.findAll(node => node.props.title === 'Retry' && node.props.variant === 'secondary'
        && typeof node.props.onPress === 'function').at(-1);
    return { screen, failedHomeRead, query, retry, setFocus, diagnostic };
}

const listFailure = 'The list could not be read';
const lastingFailure = 'Trying again will not fix this';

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
        expect(screen.getTextContent()).not.toContain(listFailure);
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
