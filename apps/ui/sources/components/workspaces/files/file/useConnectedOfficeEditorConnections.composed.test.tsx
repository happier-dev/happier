import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import { OFFICE_EDITOR_RECOVERY_ACTIONS } from '@happier-dev/plugins-office-editor';
import { buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import {
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { PluginDetailsFilePageRender } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import type { WorkspaceFileOpenableContentViewerHost } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { renderScreen } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { prepareAuthenticationInventory } from '@/dev/testkit/fixtures/connectedAccountAuthentication';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { lightTheme } = await import('@/theme');
    return createUnistylesMock({ theme: { radius: lightTheme.borderRadius } });
});

const daemonRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemonRpc));

const packaged = vi.hoisted(() => ({
    artifacts: [] as unknown[],
    declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(),
}));

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///office-editor-fixture/${asset}`, downloadAsync: async () => {},
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        const file = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!file) throw new Error('Missing packaged fixture asset');
        return file;
    }
} }));
vi.mock('expo-crypto', async original => ({ ...await original<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const [
    { PLUGIN_MANIFEST },
    { OFFICE_EDITOR_WORKSPACE_SERVICE: service, OFFICE_EDITOR_AUTH_MODE: mode, OFFICE_EDITOR_SERVER_FIELD: serverField },
    { useConnectedOfficeEditorConnections },
    { captureActiveServerAccountScopeLifetime },
    { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability },
    { reconcileProjectedPluginUiClientExecutables },
    { createPluginUiCommonJsLoaderBackend },
    { getInstalledPluginUiClientExecutableComposition },
    { publishHomeAccountChange },
] = await Promise.all([
    import('@happier-dev/plugins-office-editor/manifest'),
    import('../../../../../../../packages/plugins/office-editor/src/connection'),
    import('./useConnectedOfficeEditorConnections'),
    import('@/sync/domains/scope/activeServerAccountScope'),
    import('@/sync/domains/plugins/availability/projection'),
    import('@/components/plugins/reactNative/clientExecutableActivation'),
    import('@/components/plugins/reactNative/commonJsLoaderBackend'),
    import('@/components/plugins/reactNative/clientExecutableContributions'),
    import('@/sync/runtime/orchestration/homeAccountChange'),
]);

const target = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === service.localId)?.authentication.account;
if (!target) throw new Error('The Office editor manifest has no Account authentication artifact');
await prepareAuthenticationInventory(packaged, {
    manifest: PLUGIN_MANIFEST, target, projectPath: 'packages/plugins/office-editor',
    entryPath: 'packages/plugins/office-editor/src/account.ts', packageName: '@happier-dev/plugins-office-editor',
});

const ownerId = 'office-editor-owner';
const otherId = 'office-editor-other';
const ownerCredentials = { token: createAccountTokenForTests(ownerId, { currentAccount: true }) };
const otherCredentials = { token: createAccountTokenForTests(otherId) };
const serverUrl = 'https://office-editor-home.test';
const serverIdentityId = 'srv_office_editor_home';
const destination = 'https://collabora.test/';
const label = 'Work Collabora';
const ref = { service, accountId: destination };
const fields = { authenticationModeId: mode, revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'office-config-1' };
const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref, ...fields, content: { t: 'plain', v: { v: 1, values: { [serverField]: destination } } },
    metadata: { displayName: label, scopes: [] },
});
const configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
    target: { kind: 'account', ref }, ...fields,
    configurationContent: { t: 'plain', v: { values: { [serverField]: destination }, secretRefs: {} } },
});
const choice = [{ selection: ref, destination, label }];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    await getInstalledPluginUiClientExecutableComposition().unload();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

async function prepareAccount() {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('The restored Account has no active lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('The Office editor has no Account projection');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    return lifetime.scope;
}

async function restoreHome(initiallyConnected: boolean) {
    let connected = initiallyConnected;
    const initialList = createDeferred<void>();
    const otherList = createDeferred<void>();
    const home = await homes.addHome({ name: 'Office editor Home', serverUrl, accountId: ownerId,
        credentials: ownerCredentials, serverIdentityId, accountEncryptionMode: 'plain', credentialResourcesEnabled: true });
    function answerCurrentness(credentials: typeof ownerCredentials) {
        homes.answer(home, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
    }
    answerCurrentness(ownerCredentials);
    const isOwner = (init: RequestInit | undefined) =>
        new Headers(init?.headers).get('authorization') === `Bearer ${ownerCredentials.token}`;
    homes.answer(home, '/v4/connect/qualified/accounts', { select: (_input, { init }) => {
        const owner = isOwner(init);
        if (owner) initialList.resolve();
        if (new Headers(init?.headers).get('authorization') === `Bearer ${otherCredentials.token}`) otherList.resolve();
        return { body: { service, accounts: owner && connected ? [{
            ref, ...fields, displayName: label, status: 'connected', configurationReady: true, scopes: [],
        }] : [] } };
    } });
    homes.answer(home, '/v4/connect/qualified/credential', { select: (_input, { init }) =>
        isOwner(init) && connected ? { body: credential } : { status: 404, body: { error: 'connect_credential_not_found' } } });
    homes.answer(home, '/v4/connect/qualified/configuration', { select: (_input, { init }) =>
        isOwner(init) && connected ? { body: configuration } : { status: 404, body: { error: 'connect_configuration_not_found' } } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: ownerId, credentials: ownerCredentials, serverIdentityId,
        configureSocket: configureConnectedServerSocketBoundary, request: homes.request });
    const scope = await prepareAccount();
    return {
        scope, initialList: initialList.promise, otherList: otherList.promise,
        async switchToOtherAccount() {
            answerCurrentness(otherCredentials);
            await homes.switchAccount(home, otherId, otherCredentials);
            return prepareAccount();
        },
        setConnected(value: boolean) {
            connected = value;
            const change = buildConnectedServicesAccountChangeV1(service);
            publishHomeAccountChange(scope.serverId, [change.entityId], { changeKinds: [change.kind] });
        },
    };
}

it('reads the connected Collabora destination and label only for its Account on the Home', async () => {
    const home = await restoreHome(true);
    const hook = await renderHook(useConnectedOfficeEditorConnections, { initialProps: home.scope });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));
        const other = await home.switchToOtherAccount();
        expect(other).toEqual({ serverId: home.scope.serverId, accountId: otherId });
        await hook.rerender(other);
        await act(async () => { await home.otherList; });
        expect(hook.getCurrent()).toEqual([]);
    } finally {
        await hook.unmount();
    }
});

it('refreshes the mounted file when Collabora is connected and disconnected', async () => {
    const home = await restoreHome(false);
    let presented = true;
    let renders = 0;
    const wrapper = ({ children }: PropsWithChildren) => (
        <PluginSurfaceFocusEligibilityProvider active={presented}>
            {children}
        </PluginSurfaceFocusEligibilityProvider>
    );
    const hook = await renderHook(() => {
        renders += 1;
        return useConnectedOfficeEditorConnections(home.scope);
    }, { wrapper });
    try {
        await act(async () => { await home.initialList; });
        expect(hook.getCurrent()).toEqual([]);

        await act(async () => home.setConnected(true));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));

        await act(async () => home.setConnected(false));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual([]));

        presented = false;
        await hook.rerender();
        const hiddenRenders = renders;
        const listReads = homes.requestsFor('/v4/connect/qualified/accounts').length;
        await act(async () => {
            home.setConnected(true);
            home.setConnected(false);
            home.setConnected(true);
        });
        expect(renders).toBe(hiddenRenders);
        expect(homes.requestsFor('/v4/connect/qualified/accounts')).toHaveLength(listReads);

        presented = true;
        await hook.rerender();
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));
    } finally {
        await hook.unmount();
    }
});

const retainedDraft = {
    id: '60c79b91-3fce-4be4-8aff-5d119a5b111a',
    opened: { revision: `workspace-file:3:${'a'.repeat(64)}`, sha256: 'a'.repeat(64) },
    bytesBase64: 'AQID',
};

async function openRetainedOfficeDraft({ failRead = false }: { failRead?: boolean } = {}) {
    const { scope } = await restoreHome(true);
    const machineId = 'office-machine';
    const installationId = 'office-machine-installation';
    const path = 'Board notes.docx';
    const { inspect } = OFFICE_EDITOR_RECOVERY_ACTIONS;
    homes.answer(scope.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
    });
    homes.answer(scope.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: [{
            pluginId: inspect.pluginId, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: null, release: null, uiArtifacts: [], packageAssets: [] },
        }] },
    });
    const actionsById = Object.fromEntries(Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS).map(action => {
        const isInspect = action === inspect;
        const declaration = PluginProjectedActionV2Schema.parse({
            id: action.localId, pluginId: action.pluginId, title: action.localId,
            scopes: ['global', 'machine'], surfaces: ['ui'], execution: { target: 'daemon' },
            ...(!isInspect ? { confirmation: { title: { key: 'plugins.officeEditor.discardDraft', fallback: 'Discard draft?' }, mountedReview: 'exact_input' } } : {}),
            dangerLevel: isInspect ? 'safe' : 'writesLocal', readOnly: isInspect,
            returnsContent: isInspect ? 'files' : 'none', occurrenceId: 'office:draft', available: true,
        });
        return [buildQualifiedPluginContributionKey(action), { ...declaration, executionOrigin: { serverIdentityId,
            materializationRef: { machineId, pluginId: action.pluginId, materializationId: 'current' } } }];
    }));
    daemonRpc.mockImplementation(async (request: { method: string }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
        }
        throw new Error(`Unanswered Machine request: ${request.method}`);
    });
    onTestFinished(() => daemonRpc.mockReset());
    let retained = true;
    const discard = vi.fn<() => boolean>(() => true);
    await answerExternalActionAccountForHome(homes, scope.serverId, { actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
        machineId, installationId, async execute(input) {
            const { action } = ActionInvokeInputSchema.parse(input);
            if (action.localId === inspect.localId) {
                return retained ? { kind: 'connected_recovery', recovery: retainedDraft } : { kind: 'no_connected_recovery' };
            }
            expect(action).toEqual(OFFICE_EDITOR_RECOVERY_ACTIONS.discard);
            if (!discard()) return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
            retained = false;
            return { kind: 'connected_recovery_discarded' };
        },
    });
    await publishMachineInventoryForTest(scope, [
        createHydratedPlainMachineFixture({ id: machineId, accountId: ownerId, machine: { active: true, activeAt: Date.now() } }),
    ]);
    const [
        { WorkspaceConnectedEditor }, { createPluginProjectContextFixture }, { getActiveServerSnapshot },
        { publishAppliedActiveServerSnapshot }, { publishCommittedAppShellPluginUiProjection }, { EMPTY_PLUGIN_UI_PROJECTION },
    ] = await Promise.all([
        import('./connectedEditor/WorkspaceConnectedEditor'), import('@/dev/testkit/fixtures/pluginSurfaceContextFixture'),
        import('@/sync/domains/server/serverRuntime'), import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
        import('@/components/appShell/plugins/committedPluginUiProjection'), import('@/sync/domains/plugins/ui/projection'),
    ]);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const withdraw = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION);
    onTestFinished(withdraw);
    const target = { serverId: scope.serverId, machineId, rootPath: '/repo' };
    const projectContext = createPluginProjectContextFixture({ ...target, id: 'office-checkout', projectKey: 'office-project' });
    const revision = `workspace-file:3:${'b'.repeat(64)}`;
    const stat = vi.fn<PluginSurfaceOpenableContentBinding['stat']>(async () => ({ status: 'ready', sizeBytes: 3, revision,
        extension: 'docx', contentClass: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    const save = vi.fn<NonNullable<PluginSurfaceOpenableContentBinding['save']>>(async () => ({ status: 'unavailable' }));
    const binding: PluginSurfaceOpenableContentBinding = {
        ref: { kind: 'workspaceFile', handle: 'workspace_office' }, workspaceFile: { target, path }, stat, save,
        read: async () => failRead ? { status: 'unavailable' }
            : { status: 'ready', revision, content: { kind: 'base64', base64: 'BAUG' } },
    };
    const viewer = vi.fn<PluginDetailsFilePageRender['viewer']>(() => null);
    const screen = await renderScreen(<WorkspaceConnectedEditor scope={target} filePath={path} binding={binding}
        host={{ targetKind: 'project', projectContext } as WorkspaceFileOpenableContentViewerHost}
        render={{ viewer, frame: (header, body) => <>{header}{body}</> }}
        chrome={{ header: () => null, download: () => {} }} />);
    onTestFinished(() => screen.unmount());
    await waitForHomeGovernance(() =>
        expect(screen.findByTestId('connected-editor-two-versions'), screen.getTextContent()).not.toBeNull());
    return { screen, save, discard, viewer };
}

it('reports a failed copy, keeps both choices usable, and writes the retained bytes on retry', async () => {
    const { screen, save, discard } = await openRetainedOfficeDraft({ failRead: true });
    const news = 'connected-editor-copy-failed';
    const copy = 'connected-editor-save-copy';
    const newest = 'connected-editor-use-newest';
    const yours = 'connected-editor-yours';
    expect(screen.findByTestId(news)).toBeNull();
    expect(screen.findByTestId('connected-editor-choice-failed')).toBeNull();
    expect(screen.findByTestId('connected-editor-refused')).toBeNull();

    await screen.pressByTestIdAsync(copy);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(news)).not.toBeNull();
        expect(screen.findByTestId('connected-editor-choice-failed')).toBeNull();
        expect(screen.findByTestId('connected-editor-try-again')).toBeNull();
        expect(screen.findByTestId(yours)).not.toBeNull();
        expect(screen.findByTestId(copy)?.props.accessibilityState?.disabled).toBe(false);
        expect(screen.findByTestId(newest)?.props.accessibilityState?.disabled).toBe(false);
    });
    expect(discard).not.toHaveBeenCalled();

    const pending = createDeferred<Awaited<ReturnType<typeof save>>>();
    save.mockReturnValueOnce(pending.promise);
    await screen.pressByTestIdAsync(copy);
    await waitForHomeGovernance(() => expect(save).toHaveBeenCalledTimes(2));
    const [first, second] = save.mock.calls.map(([request]) => request);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ as: 'copy', base64: retainedDraft.bytesBase64 });
    expect(screen.findByTestId(news)).toBeNull();
    expect(screen.findByTestId(yours)).not.toBeNull();
    expect(discard).not.toHaveBeenCalled();

    await act(async () => { pending.resolve({ status: 'saved', revision: 'new-copy' }); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(yours)).toBeNull());
    expect(discard).toHaveBeenCalledOnce();
});

it('reports a discard refusal after saving a copy and finishes on retry without writing again', async () => {
    const { screen, save, discard } = await openRetainedOfficeDraft();
    save.mockResolvedValueOnce({ status: 'saved', revision: 'new-copy' });
    discard.mockReturnValueOnce(false);
    const copy = 'connected-editor-save-copy';
    const newest = 'connected-editor-use-newest';
    const yours = 'connected-editor-yours';
    const news = 'connected-editor-choice-failed';

    await screen.pressByTestIdAsync(copy);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(news)).not.toBeNull();
        expect(screen.findByTestId('connected-editor-copy-failed')).toBeNull();
        expect(screen.findByTestId('connected-editor-try-again')).toBeNull();
        expect(screen.findByTestId(yours)).not.toBeNull();
        expect(screen.findByTestId(copy)?.props.accessibilityState?.disabled).toBe(false);
        expect(screen.findByTestId(newest)?.props.accessibilityState?.disabled).toBe(false);
    });
    expect(save).toHaveBeenCalledOnce();
    expect(discard).toHaveBeenCalledOnce();

    await screen.pressByTestIdAsync(copy);
    await waitForHomeGovernance(() => expect(screen.findByTestId(yours)).toBeNull());
    expect(screen.findByTestId(news)).toBeNull();
    expect(save).toHaveBeenCalledOnce();
    expect(discard).toHaveBeenCalledTimes(2);
});

it('mounts the retained draft through the viewer host with a readable, watchable and immutable edition', async () => {
    const { viewer } = await openRetainedOfficeDraft();
    const edition = viewer.mock.calls.findLast(([input]) => input !== undefined)?.[0];
    if (!edition) throw new Error('Expected the comparison to mount the retained draft');
    expect(edition.launchInput).toMatchObject({ readOnlySnapshot: true });

    const { createPluginSurfaceOpenableContentHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const handlers = createPluginSurfaceOpenableContentHandlers({ binding: edition.binding });
    const { ref } = edition.binding;
    const request = (method: PluginUiHostApiRequestEnvelopeV1['method'], payload: PluginUiHostApiRequestEnvelopeV1['payload'] = { ref }): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'draft', method, payload,
        surface: { pluginId: 'document-previews', contributionId: 'docx-project-file', surfaceId: 'draft-docx',
            placement: 'detailsTab', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
    });
    expect(handlers.watchOpenableContent).toBeTypeOf('function');
    expect(handlers.saveOpenableContent).toBeUndefined();
    const publish = vi.fn();
    const retain = vi.fn();
    await expect(handlers.watchOpenableContent?.(request('watchOpenableContent'), {
        openableContentSubscription: { publish, retain },
    })).resolves.toBeNull();
    expect(retain).toHaveBeenCalledWith(expect.any(Function));
    expect(publish).not.toHaveBeenCalled();
    await expect(handlers.statOpenableContent?.(request('statOpenableContent'), {})).resolves.toMatchObject({
        status: 'ready', revision: retainedDraft.id, sizeBytes: 3,
    });
    await expect(handlers.readOpenableContent?.(request('readOpenableContent', { ref, expectedRevision: retainedDraft.id, maxBytes: 3 }), {}))
        .resolves.toMatchObject({ status: 'ready', content: { kind: 'base64', base64: retainedDraft.bytesBase64 } });
});
