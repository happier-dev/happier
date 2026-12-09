import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { PLUGIN_PROJECT_SCOPE_SET_ACTION_ID } from '@happier-dev/protocol/actions/pluginAccountAdministrationActionIds';
import type { PluginProjectScopeV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentSetActionInputV1Schema, PluginAvailabilityIntentSetActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema, PluginAvailabilityMaterializationsReadActionOutputV1Schema,
    PluginAvailabilityReleaseReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';

const confirm = vi.hoisted(() => vi.fn(async () => false));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm } }).module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { PluginAccountReleaseSelectionSection } = await import('./PluginAccountReleaseSelectionSection');
const { PluginProjectScopeItem } = await import('./detail/PluginProjectScopeItem');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { storage } = await import('@/sync/domains/state/storage');
const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
// Consent is dispatched through the real Action front door. Its cold graph is
// collection setup rather than part of the interaction under test.
await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

afterEach(async () => { await standardCleanup(); await account.reset(); confirm.mockClear(); vi.unstubAllGlobals(); });

async function restorePluginIntent(projectScope?: PluginProjectScopeV1) {
    const pluginId = 'example.brand';
    await account.restore({ accountId: 'account-a', currentAccount: true,
        serverIdentityId: 'srv_plugin_hosting_consent', machines: [] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime?.isCurrent()) throw new Error('Expected the restored Account lifetime');
    const scope = lifetime.scope;
    const release = PluginAvailabilityReleaseReadActionOutputV1Schema.parse({ availabilityCursor: 4, facts: {
        ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
        normalizedManifest: PluginManifestV2Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Brand', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { resources: [{ id: 'brand', kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' }] } }),
        collectionContracts: [], uiSlots: [],
        packageAssetArchive: { archiveDigestSha256: `sha256:${'c'.repeat(64)}`, resources: [{ resourceId: 'brand', path: 'assets/brand.png', mimeType: 'image/png', byteSize: 3, digestSha256: `sha256:${'d'.repeat(64)}` }] },
    } }).facts;
    let intent = PluginAvailabilityIntentSetActionOutputV1Schema.parse({ intent: {
        pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1', projectScope,
    } }).intent;
    const intentPath = PluginAvailabilityActionHttpPathsV1[PLUGIN_PROJECT_SCOPE_SET_ACTION_ID];
    const attempts: ReturnType<typeof PluginAvailabilityIntentSetActionInputV1Schema.parse>[] = [];
    // The real Sync hydrator and both UI/Action readers consume the same Home
    // responses under the captured canonical Account, not a local profile id.
    account.home.answer(account.serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'], {
        body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 4, snapshots: [] }),
    });
    account.home.answer(account.serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], {
        select: () => ({ body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 4,
            pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response:
                PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 4,
                    hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent, release, uiArtifacts: [], packageAssets: [] }) }] }) }),
    });
    account.home.answer(account.serverId, intentPath, { select: body => {
        const input = PluginAvailabilityIntentSetActionInputV1Schema.parse(body);
        attempts.push(input);
        if (input.expectedRevision !== intent.revision) return { status: 409, body: { error: 'plugin_intent_revision_conflict' } };
        const { expectedRevision: _revision, managedResourceDispositions: _dispositions, projectScope, ...next } = input;
        const response = PluginAvailabilityIntentSetActionOutputV1Schema.parse({ intent: {
            ...next, ...(projectScope === null ? {} : { projectScope: projectScope ?? intent.projectScope }), revision: 'intent-2',
        } });
        intent = response.intent;
        return { body: response };
    } });
    await getSyncSingleton().refreshPluginAccountAvailability();
    const reader = readPluginAccountAvailability(scope);
    await waitForHomeGovernance(() => expect(reader.readCurrentReleaseSelection({ pluginId })).toMatchObject({
        kind: 'available', intent: { offlineUiHosting: 'disabled', revision: 'intent-1' },
    }));
    return { pluginId, scope, reader, intentPath, attempts, readIntent: () => intent,
        advanceRevision: () => { intent = { ...intent, revision: 'intent-external' }; } };
}

it('enables Account hosting only after the explicit hosting control is selected', async () => {
    const { pluginId, reader, intentPath, attempts, readIntent } = await restorePluginIntent();
    const screen = await renderScreen(<PluginAccountReleaseSelectionSection
        pluginId={pluginId} version={null} reader={reader} projection={null}
        daemon={{ serverId: null, serverIdentityId: null, machineId: null }} testID="release"
    />);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.findByTestId('release.hosting')).not.toBeNull();
    expect(screen.findByTestId('release.hosting')?.props.disabled).not.toBe(true);
    expect(readIntent().offlineUiHosting).toBe('disabled');
    expect(account.home.requestsFor(intentPath)).toHaveLength(0);
    await act(async () => { screen.findByTestId('release.hosting')?.props.onPress(); });
    await waitForHomeGovernance(() => expect(reader.readCurrentReleaseSelection({ pluginId })).toMatchObject({
        kind: 'available', intent: { offlineUiHosting: 'enabled', revision: 'intent-2' },
    }));
    expect(readIntent().offlineUiHosting).toBe('enabled');
    expect(attempts).toMatchObject([{ pluginId, desiredVersion: '1.0.0', enabled: true,
        offlineUiHosting: 'enabled', expectedRevision: 'intent-1' }]);
    expect(account.home.requestsFor(intentPath)).toHaveLength(1);
    expect(screen.findByTestId('release.clearCache')).toBeNull();
});

it.each([
    { source: 'on the server', refreshProjection: false },
    { source: 'in the refreshed Account projection', refreshProjection: true },
])('settles a Project scope edit and reports a conflict when the revision changed $source', async ({ refreshProjection }) => {
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {},
        setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
    const { pluginId, scope, reader, attempts, readIntent, advanceRevision } = await restorePluginIntent();
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'workspace-alpha', serverId: scope.serverId,
        machineId: 'machine-alpha', rootPath: '/alpha', label: 'Alpha', projectKey: 'alpha', createdAtMs: 1 }] });
    const screen = await renderScreen(<PluginProjectScopeItem pluginId={pluginId} testID="projectScope" />);
    const menu = () => screen.findAllByType(DropdownMenu)[0]!.props;
    const open = async () => { await act(async () => { menu().onOpenChange(true); }); };
    const select = async (id: string) => {
        await act(async () => { menu().onSelect(id); });
        await act(async () => { menu().onOpenChange(false); });
    };
    expect(menu().items.map((item: { id: string }) => item.id)).toContain('alpha');
    await open();
    await select('alpha');
    await waitForHomeGovernance(() => expect(reader.readCurrentAccountIntent(pluginId)).toMatchObject({
        revision: 'intent-2', projectScope: { kind: 'only', projectKeys: ['alpha'] },
    }));
    await open();
    advanceRevision();
    if (refreshProjection) {
        await act(async () => { await getSyncSingleton().refreshPluginAccountAvailability(); });
        await waitForHomeGovernance(() => expect(reader.readCurrentAccountIntent(pluginId)?.revision).toBe('intent-external'));
    }
    await select('__allProjects__');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('settings.writeContextChanged'));
    expect(attempts).toMatchObject(refreshProjection
        ? [{ expectedRevision: 'intent-1', projectScope: { kind: 'only', projectKeys: ['alpha'] } }]
        : [{ expectedRevision: 'intent-1', projectScope: { kind: 'only', projectKeys: ['alpha'] } },
            { expectedRevision: 'intent-2', projectScope: null }]);
    expect(readIntent().projectScope).toEqual({ kind: 'only', projectKeys: ['alpha'] });
});

it('lists both Account Projects from one census when the Store scope opens cold', async () => {
    const projectScope: PluginProjectScopeV1 = { kind: 'only', projectKeys: ['previous-project'] };
    const { pluginId, scope, attempts, readIntent } = await restorePluginIntent(projectScope);
    const censusPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
    await waitForHomeGovernance(() => expect(storage.getState().projectAccountRows).toMatchObject({
        status: 'ready', coverage: 'complete',
    }));
    const sync = getSyncSingleton();
    const reads = () => account.home.requestsFor(censusPath);
    const token = reads().at(-1)?.token;
    if (!token) throw new Error('Expected an authenticated Account census');
    // Use the real scope retirement so subsequent reads see a cold census.
    sync.reconfigureAuthoringMemoryForAccountMode({ token }, 'plain');
    const beforeOpen = reads().length;
    const response = createDeferred<void>();
    account.home.answer(account.serverId, `POST ${censusPath}`, { respondAfter: response.promise,
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: ['alpha', 'beta'].map(projectKey => ({
            id: `workspace-${projectKey}`, serverId: scope.serverId, machineId: 'machine-alpha',
            rootPath: `/${projectKey}`, label: projectKey, projectKey, createdAtMs: 1,
        })) }),
    });
    const browser = await installBrowserRuntimeForTests({ url: 'https://store-scope.test/' });
    const portal = installReactDomPortalBoundaryForTests();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        const mounted = await renderScreen(<PluginProjectScopeItem pluginId={pluginId} testID="projectScope" />);
        screen = mounted;
        const menu = () => mounted.findAllByType(DropdownMenu)[0]!.props;
        expect(reads()).toHaveLength(beforeOpen);
        await act(async () => { menu().onOpenChange(true); });
        await waitForHomeGovernance(() => expect(reads()).toHaveLength(beforeOpen + 1));
        expect(menu().items).toEqual(expect.arrayContaining([expect.objectContaining({ loading: true })]));
        await act(async () => { menu().onOpenChange(false); });
        await act(async () => { menu().onOpenChange(true); });
        await act(async () => { response.resolve(); });
        await waitForHomeGovernance(() => expect(menu().items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'alpha', title: 'alpha' }),
            expect.objectContaining({ id: 'beta', title: 'beta' }),
        ])));
        await act(async () => { menu().onOpenChange(false); });
        expect(attempts).toHaveLength(0);
        expect(readIntent().projectScope).toEqual(projectScope);
        expect(reads()).toHaveLength(beforeOpen + 1);
    } finally {
        response.resolve();
        await screen?.unmount();
        portal.restore();
        browser.restore();
    }
});

it('keeps held Projects on edited dismissal and widens scope only on explicit All', async () => {
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {},
        setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
    const { pluginId, scope, reader, attempts } = await restorePluginIntent({
        kind: 'only', projectKeys: ['previous-project', 'alpha'],
    });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'workspace-alpha', serverId: scope.serverId,
        machineId: 'machine-alpha', rootPath: '/alpha', label: 'Alpha', projectKey: 'alpha', createdAtMs: 1 }] });
    const screen = await renderScreen(<PluginProjectScopeItem pluginId={pluginId} testID="projectScope" />);
    const menu = () => screen.findAllByType(DropdownMenu)[0]!.props;
    const choose = async (id: string) => {
        await act(async () => { menu().onOpenChange(true); });
        await act(async () => { menu().onSelect(id); });
        await act(async () => { menu().onOpenChange(false); });
    };
    await choose('alpha');
    await waitForHomeGovernance(() => expect(reader.readCurrentAccountIntent(pluginId)?.revision).toBe('intent-2'));
    expect(attempts[0]?.projectScope).toEqual({ kind: 'only', projectKeys: ['previous-project'] });
    await choose('__allProjects__');
    await waitForHomeGovernance(() => expect(attempts).toHaveLength(2));
    expect(attempts[1]?.projectScope).toBeNull();
});
