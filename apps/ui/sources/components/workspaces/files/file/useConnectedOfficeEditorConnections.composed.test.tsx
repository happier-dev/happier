import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE } from '@happier-dev/protocol/rpc/errors';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS } from '@happier-dev/plugins-office-editor';
import { buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import {
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { PluginDetailsFilePageRender } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import type { WorkspaceFileOpenableContentViewerHost } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { openOfficeDocument } from '../../../../../../../packages/plugins/office-editor/src/openAction';
import { officeEditorOpenInput } from '../../../../../../../packages/plugins/office-editor/src/openContract';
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

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => navigation.params }).module);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { lightTheme } = await import('@/theme');
    return createUnistylesMock({ theme: { radius: lightTheme.borderRadius } });
});

const daemonRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemonRpc));

// The editor's own page runs in the browser's frame; here the frame only stands there.
vi.mock('./connectedEditor/ConnectedEditorFrame', () => ({ ConnectedEditorFrame: () => null }));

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
    { createInstalledPluginUiReactNativeRuntimeProjectionSource },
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
    import('@/components/plugins/reactNative/projectionInvalidation'),
]);

const target = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === service.localId)?.authentication.account;
if (!target) throw new Error('The Office editor manifest has no Account authentication artifact');
await prepareAuthenticationInventory(packaged, {
    manifest: PLUGIN_MANIFEST, target, projectPath: 'packages/plugins/office-editor',
    entryPath: 'packages/plugins/office-editor/src/account.ts', packageName: '@happier-dev/plugins-office-editor',
});

const keptFiles = {
    Word: { title: 'Letter.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    Excel: { title: 'Prices.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    PowerPoint: { title: 'Plan.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
};

/** The packaged plugin that shows a kept workbook in a browser frame; its page's own code is not part of these tests. */
async function packageKeptWorkbookViewer() {
    const [{ manifest: source }, { PluginPortableReleaseManifestV1Schema }, { projectPluginPortableUiDeclarationsV1 },
        { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema }] = await Promise.all([
        import('../../../../../../../packages/plugins/document-previews/src/manifest'), import('@happier-dev/protocol/plugins/availability'),
        import('@happier-dev/protocol/plugins/contributions/ui'), import('@happier-dev/protocol/plugins/ui'),
    ]);
    const { ui, openableContentViewers } = source.contributes;
    const views = ui?.views?.filter(view => view.id === 'xlsx-app-file').map(({ fallbackRenderers: _fallbacks, ...view }) => view);
    const renderers = ui?.renderers?.filter(renderer => views?.some(view => view.renderer === renderer.id));
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ ...source, contributes: { ui: { views, renderers },
        openableContentViewers: openableContentViewers?.filter(viewer => viewer.destination === 'xlsx-app-file') } });
    const entry = 'hosted-web/office-xlsx/index.html';
    const html = new TextEncoder().encode('<!doctype html><main>Office</main>');
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'office-xlsx', tier: 'hostedWeb', entry,
        files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(html), byteSize: html.byteLength }],
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes: html }]),
        builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0' });
    packaged.declarations.push({ pluginId: manifest.id, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-document-previews',
        displayName: 'Document previews', normalizedManifest: manifest, artifactGraphs: [graph],
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, [graph]) });
}
await packageKeptWorkbookViewer();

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
    // As the App's shell does: once a viewer has been on a page, only code of a plugin in use is kept.
    const inUse = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    onTestFinished(inUse.dispose);
    inUse.update({ projection, accountLifetime: lifetime, isCurrent: lifetime.isCurrent });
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

const machineId = 'office-machine';
const secondMachineId = 'second-office-machine';
/** The Home itself says whether a computer is on; a report older than the last one counts for nothing. */
const ownMachine = (on: boolean): Partial<Machine> => ({ active: on, activeAt: Date.now(), presenceProtocolVersion: 1 });

const secondComputer = (accessClass?: Machine['accessClass']) => createHydratedPlainMachineFixture({ id: secondMachineId, accountId: ownerId,
    machine: { ...ownMachine(true), accessClass } });

/** The person's own computer with the editor on it: what it holds of a refused save, and what it answers to Open. */
async function answerOfficeComputer(scope: ServerAccountScope, held: Readonly<{ draft: boolean; open?: (input: unknown, on: string) => unknown }>) {
    const installationId = 'office-machine-installation';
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
    const actionsOn = (computer: string) => Object.fromEntries([...Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS), OFFICE_EDITOR_OPEN].map(action => {
        const isInspect = action === inspect;
        const declaration = PluginProjectedActionV2Schema.parse({
            id: action.localId, pluginId: action.pluginId, title: action.localId,
            scopes: ['global', 'machine'], surfaces: ['ui'], execution: { target: 'daemon' },
            ...(!isInspect ? { confirmation: { title: { key: 'plugins.officeEditor.discardDraft', fallback: 'Discard draft?' }, mountedReview: 'exact_input' } } : {}),
            dangerLevel: isInspect ? 'safe' : 'writesLocal', readOnly: isInspect,
            returnsContent: isInspect ? 'files' : 'none', occurrenceId: 'office:draft', available: true,
        });
        return [buildQualifiedPluginContributionKey(action), { ...declaration, executionOrigin: { serverIdentityId,
            materializationRef: { machineId: computer, pluginId: action.pluginId, materializationId: 'current' } } }];
    }));
    daemonRpc.mockImplementation(async (request: { machineId: string; method: string }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: actionsOn(request.machineId) } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
        }
        throw new Error(`Unanswered Machine request: ${request.method}`);
    });
    onTestFinished(() => daemonRpc.mockReset());
    let retained = held.draft;
    const discard = vi.fn<(input?: unknown) => boolean>(() => true);
    await answerExternalActionAccountForHome(homes, scope.serverId, { actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
        machineId, installationId, additionalMachines: [{ machineId: secondMachineId, installationId: 'second-installation' }],
        async execute(input, { target: computer }) {
            const { action } = ActionInvokeInputSchema.parse(input);
            if (action.localId === inspect.localId) {
                return retained ? { kind: 'connected_recovery', recovery: retainedDraft } : { kind: 'no_connected_recovery' };
            }
            if (action.localId === OFFICE_EDITOR_OPEN.localId) return held.open?.(input, computer.machineId);
            expect(action).toEqual(OFFICE_EDITOR_RECOVERY_ACTIONS.discard);
            if (!discard(input)) return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
            retained = false;
            return { kind: 'connected_recovery_discarded' };
        },
    });
    return discard;
}

async function openRetainedOfficeDraft({ failRead = false }: { failRead?: boolean } = {}) {
    const { scope } = await restoreHome(true);
    const path = 'Board notes.docx';
    const discard = await answerOfficeComputer(scope, { draft: true });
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

const officeLaunch = { editorUrl: `${destination}edit`, form: { access_token: 'frame', access_token_ttl: '300', ui_defaults: 'x' } };

/** A Project's Word file with the head's own rows on the page; the test says what its computer answers to Open. */
async function openProjectFile(open: (input: unknown) => unknown) {
    const { scope } = await restoreHome(true);
    await answerOfficeComputer(scope, { draft: false, open });
    const publishComputer = (on: boolean) => publishMachineInventoryForTest(scope, [
        createHydratedPlainMachineFixture({ id: machineId, accountId: ownerId, machine: ownMachine(on) }),
    ]);
    await publishComputer(true);
    const [
        { WorkspaceConnectedEditor }, { createPluginProjectContextFixture }, { getActiveServerSnapshot }, { publishAppliedActiveServerSnapshot },
        { publishCommittedAppShellPluginUiProjection }, { EMPTY_PLUGIN_UI_PROJECTION }, { ModalProvider }, { buildConnectedEditorRows }, { RoundButton },
        { hashArtifactBinaryContent },
    ] = await Promise.all([
        import('./connectedEditor/WorkspaceConnectedEditor'), import('@/dev/testkit/fixtures/pluginSurfaceContextFixture'),
        import('@/sync/domains/server/serverRuntime'), import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
        import('@/components/appShell/plugins/committedPluginUiProjection'), import('@/sync/domains/plugins/ui/projection'),
        import('@/modal/ModalProvider'), import('./FilePageHeader'), import('@/components/ui/buttons/RoundButton'),
        import('@/sync/domains/artifacts/artifactBinaryContent'),
    ]);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION));
    const target = { serverId: scope.serverId, machineId, rootPath: '/repo' };
    const projectContext = createPluginProjectContextFixture({ ...target, id: 'office-checkout', projectKey: 'office-project' });
    const bytes = new Uint8Array([4, 5, 6]);
    const sha256 = hashArtifactBinaryContent(bytes);
    const revision = `workspace-file:3:${sha256}`;
    const opened = { bytes, sha256, mimeType: keptFiles.Word.mime };
    const bind = (path: string): PluginSurfaceOpenableContentBinding => ({
        ref: { kind: 'workspaceFile', handle: 'workspace_office' }, workspaceFile: { target, path },
        stat: async () => ({ status: 'ready', sizeBytes: 3, revision, extension: 'docx', contentClass: 'binary', mimeType: keptFiles.Word.mime }),
        read: async () => ({ status: 'ready', revision, content: { kind: 'base64', base64: 'BAUG' } }),
        save: async () => ({ status: 'unavailable' }),
        watchOpenedEdition: () => () => {}, readOpenedEdition: () => opened,
    });
    const page = (path: string | null) => <ModalProvider>{path && <WorkspaceConnectedEditor scope={target} filePath={path} binding={bind(path)}
        host={{ targetKind: 'project', projectContext } as WorkspaceFileOpenableContentViewerHost}
        render={{ viewer: () => null, frame: (header, body) => <>{header}{body}</> }}
        chrome={{ download: () => {}, header: editors => <>{buildConnectedEditorRows(editors).map(row =>
            <RoundButton key={row.id} testID="open-in-editor" title={row.title} onPress={() => { void row.onSelect(); }} />)}</> }} />}</ModalProvider>;
    const screen = await renderScreen(page('Board notes.docx'));
    onTestFinished(() => screen.unmount());
    return {
        screen, publishComputer, show: (path: string | null) => screen.update(page(path)),
        async pressOpen() {
            await waitForHomeGovernance(() => expect(screen.findByTestId('open-in-editor'), screen.getTextContent()).not.toBeNull());
            await screen.pressByTestIdAsync('open-in-editor');
            await waitForHomeGovernance(() => expect(screen.findByTestId('connected-editor-open'), screen.getTextContent()).not.toBeNull());
        },
    };
}

const keptId = 'kept-prices';

/** A kept file, a workbook unless the test names another, on its own page, with two versions; the test says who reads it, which version, and which computers are on. */
async function openKeptFile({ file = keptFiles.Excel, viewer = false, access = 'owner', bodyVersion, own = true, shared = false, draft = false, open, computerAccessClass }: Readonly<{
    file?: Readonly<{ title: string; mime: string }>; viewer?: boolean;
    computerAccessClass?: Machine['accessClass'];
    access?: 'owner' | 'edit' | 'view'; bodyVersion?: number; own?: boolean; shared?: boolean; draft?: boolean; open?: (input: unknown, on: string) => unknown;
}> = {}) {
    const { scope, switchToOtherAccount, setConnected } = await restoreHome(true);
    const discard = await answerOfficeComputer(scope, { draft, open });
    const [
        { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER }, { hashArtifactBinaryContent, sealArtifactBinaryContent },
        { getActiveServerSnapshot }, { publishAppliedActiveServerSnapshot }, { publishCommittedAppShellPluginUiProjection }, { EMPTY_PLUGIN_UI_PROJECTION },
        { ArtifactDetailScreen }, { ModalProvider }, { storage }, { AppShellPluginUiProjectionValueProvider }, { PluginSurfacePlacementHost },
    ] = await Promise.all([
        import('@happier-dev/protocol/storage/artifactStoredContent'), import('@/sync/domains/artifacts/artifactBinaryContent'),
        import('@/sync/domains/server/serverRuntime'), import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
        import('@/components/appShell/plugins/committedPluginUiProjection'), import('@/sync/domains/plugins/ui/projection'),
        import('@/app/(app)/artifacts/[id]'), import('@/modal/ModalProvider'), import('@/sync/domains/state/storage'),
        import('@/components/appShell/plugins/AppShellPluginUiProjection'), import('@/components/plugins/surfaces/LazyPluginSurfaceHost'),
    ]);
    const path = `/v1/artifacts/${keptId}`;
    const editions = await Promise.all([2, 3, 4].map(async version => {
        const bytes = new Uint8Array([version, 5, 6]);
        const reference = { blobId: `4a294370-7575-4e56-9220-ea2c06025f3${version}`, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes), mime: file.mime };
        homes.answer(scope.serverId, `GET ${path}/blobs/${reference.blobId}`, { body: { blobId: reference.blobId,
            content: await sealArtifactBinaryContent(bytes, 'plain', null) } });
        const body = encodePlainArtifactStoredContent({ body: reference });
        homes.answer(scope.serverId, `GET ${path}/revisions/${version}`, { body: { bodyVersion: version, body, sizeBytes: bytes.length, createdAt: version * 1_000 } });
        const row: Artifact = { id: keptId, ownerAccountId: access === 'owner' ? scope.accountId : 'colleague', access, publicAudience: 'none', encryptionMode: 'plain',
            header: encodePlainArtifactStoredContent({ kind: 'artifact.legacy', title: file.title }), body, headerVersion: version, bodyVersion: version,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: version, createdAt: 1, updatedAt: version * 1_000 };
        return { row, sha256: reference.sha256 };
    }));
    const [, current, next] = editions;
    if (!current || !next) throw new Error('Expected the kept editions');
    const artifacts = homes.artifacts(scope.serverId);
    artifacts.replaceStoredRow(current.row);
    if (access !== 'owner') artifacts.seedAccountGrant(keptId, scope.accountId, access);
    const colleague = { custodian: { accountId: 'colleague', displayName: 'Colleague' }, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
    const publishComputers = (on: boolean, otherOwn: readonly Machine[] = []) => publishMachineInventoryForTest(scope, [
        createHydratedPlainMachineFixture({ id: machineId, accountId: ownerId, machine: { ...ownMachine(on), accessClass: computerAccessClass } }),
        ...otherOwn,
        ...(shared ? [{ ...createHydratedPlainMachineFixture({ id: 'colleague-machine', accountId: 'colleague', machine: { active: true, activeAt: Date.now() } }),
            isShared: true, access: colleague }] : []),
    ]);
    await publishComputers(own);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    if (!viewer) onTestFinished(publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION));
    navigation.params = { id: keptId, ...(bodyVersion === undefined ? {} : { bodyVersion: String(bodyVersion) }) };
    const page = <ModalProvider><ArtifactDetailScreen /></ModalProvider>;
    const screen = await renderScreen(viewer ? <AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: readPluginAccountAvailability(scope).readAccountUiProjection(), pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: null, serverId: scope.serverId, platform: 'web',
        accountLifetime: captureActiveServerAccountScopeLifetime(), reloadConnectedAccountProjection: () => {},
        clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
    }}>{page}</AppShellPluginUiProjectionValueProvider> : page);
    onTestFinished(() => screen.unmount());
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(file.title));
    const row = `file-menu-connected-editor-${JSON.stringify([ref, destination])}`;
    return {
        screen, current, next, publishComputers, switchToOtherAccount, setConnected, row, discard, artifacts,
        async pressOpen() {
            await waitForHomeGovernance(async () => {
                if (!screen.findByTestId(row)) await screen.pressByTestIdAsync('artifact:more.trigger');
                expect(screen.findByTestId(row), screen.getTextContent()).not.toBeNull();
            });
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => expect(screen.findByTestId('connected-editor-open'), screen.getTextContent()).not.toBeNull());
        },
        /** What the viewer in its browser frame asks the App for when somebody types there, and when the words are saved. */
        async viewerReports() {
            await waitForHomeGovernance(() => expect(screen.findAllByType(PluginSurfacePlacementHost), screen.getTextContent()).toHaveLength(1));
            const head = screen.findByType(PluginSurfacePlacementHost).props.binding?.fileHead?.bind(() => true, () => true);
            if (!head) throw new Error('The viewer has no way to say that somebody types');
            return (reported: object) => act(async () => { await head.handlers.setHead({ version: 1, requestId: 'head', method: 'setHead', payload: { head: reported },
                surface: { pluginId: 'happier.document-previews', contributionId: 'xlsx-app-file', surfaceId: 'kept-xlsx',
                    placement: 'detailsTab', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } }); });
        },
        /** The editor's save reaches the Home, and the Home says so. */
        async saves() {
            artifacts.replaceStoredRow(next.row);
            const known = storage.getState().artifacts[keptId];
            if (!known?.isDecrypted) throw new Error('The opened file is in the inventory');
            await act(async () => { storage.getState().updateArtifact({ ...known, headerVersion: next.row.headerVersion, bodyVersion: next.row.bodyVersion,
                seq: next.row.seq, updatedAt: next.row.updatedAt, body: undefined }); });
        },
    };
}

it.each(['Word', 'Excel', 'PowerPoint'] as const)('opens a kept %s file in the connected editor on the own computer, after naming where it goes', async program => {
    const requests: unknown[] = [];
    const kept = await openKeptFile({ file: keptFiles[program], open: input => { requests.push(input); return officeLaunch; } });
    await kept.pressOpen();
    expect(kept.screen.findByTestId('connected-editor-server')?.props.children).toBe('collabora.test');
    expect(requests).toEqual([]);
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor'), kept.screen.getTextContent()).not.toBeNull());
    expect(requests).toMatchObject([{ input: { title: label, destination, selection: ref,
        source: { kind: 'artifact', artifactId: keptId, revision: '3' }, edition: { revision: '3', sha256: kept.current.sha256 } } }]);
    // The file's newer version is the editor's own save: it goes on.
    await kept.saves();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(kept.screen.findByTestId('connected-editor')).not.toBeNull();
});

it('offers no editor while words typed in the viewer wait unsaved, and offers it again once they are saved', async () => {
    const kept = await openKeptFile({ viewer: true });
    const report = await kept.viewerReports();
    const offered = () => kept.screen.findByTestId(kept.row) !== null;
    await waitForHomeGovernance(async () => {
        if (!offered()) await kept.screen.pressByTestIdAsync('artifact:more.trigger');
        // Also beside a page from before this report, which says nothing.
        expect(offered(), kept.screen.getTextContent()).toBe(true);
    });
    for (const waiting of [{ mode: 'editing' }, { mode: 'editing', unsaved: true }, { mode: 'saving', unsaved: true }, { mode: 'asks', unsaved: true }]) {
        await report(waiting);
        expect(offered(), JSON.stringify(waiting)).toBe(false);
    }
    await report({ mode: 'view' });
    await kept.pressOpen();
});

it.each([
    ['somebody who may only read the file', { access: 'view' }],
    ['an earlier version', { bodyVersion: 2 }],
    ['a person whose computers are off while a colleague shares one', { own: false, shared: true }],
] as const)('offers no editor to %s', async (_name, page) => {
    const kept = await openKeptFile(page);
    const away = 'own' in page;
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off') !== null, kept.screen.getTextContent()).toBe(away));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    // A page with nothing more to offer has no menu.
    if (kept.screen.findByTestId('artifact:more.trigger')) await kept.screen.pressByTestIdAsync('artifact:more.trigger');
    expect(kept.screen.findByTestId(kept.row)).toBeNull();
    expect(kept.screen.findByTestId('office-computer-off') !== null).toBe(away);
});

it('comes back from the editor to the version it saved', async () => {
    const review = { title: label, destination };
    let saved: unknown;
    const kept = await openKeptFile({ access: 'edit', open: () => saved });
    saved = { kind: 'saved', edition: { revision: '4', sha256: kept.next.sha256 }, review };
    await kept.pressOpen();
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor')).toBeNull());
    // The page still shows the version from before; it says nothing of the save until the new one is there.
    expect(kept.screen.findByTestId('connected-editor-saved')).toBeNull();
    await kept.saves();
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-saved'), kept.screen.getTextContent()).not.toBeNull());
});

it('offers the editor as soon as the own computer is back', async () => {
    const kept = await openKeptFile({ own: false });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off'), kept.screen.getTextContent()).not.toBeNull());
    await act(async () => { await kept.publishComputers(true); });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off')).toBeNull());
    await kept.pressOpen();
});

it('says the own computer is off when it went off while the question stood, and opens once it is back', async () => {
    const requests: unknown[] = [];
    const kept = await openKeptFile({ open: input => { requests.push(input); return officeLaunch; } });
    await kept.pressOpen();
    await act(async () => { await kept.publishComputers(false); });
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off'), kept.screen.getTextContent()).not.toBeNull());
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-open')).toBeNull());
    expect(requests).toEqual([]);

    await act(async () => { await kept.publishComputers(true); });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off')).toBeNull());
    await kept.pressOpen();
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor'), kept.screen.getTextContent()).not.toBeNull());
});

it('opens the version the question showed when the own computer went off and came back meanwhile', async () => {
    const requests: unknown[] = [];
    const kept = await openKeptFile({ open: input => { requests.push(input); return officeLaunch; } });
    await kept.pressOpen();
    await act(async () => { await kept.publishComputers(false); });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off'), kept.screen.getTextContent()).not.toBeNull());
    await act(async () => { await kept.publishComputers(true); });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('office-computer-off')).toBeNull());
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor'), kept.screen.getTextContent()).not.toBeNull());
    await waitForHomeGovernance(() => expect(requests).toMatchObject([{ input: { edition: { revision: '3', sha256: kept.current.sha256 } } }]));
});

it.each([
    ['took over from the one that went off', undefined, false],
    ['came on with Full access beside a Restricted one', 'restricted', true],
] as const)('opens on another own computer that %s while the question stood, at the same destination', async (_name, computerAccessClass, firstOn) => {
    const requests: unknown[] = [];
    const kept = await openKeptFile({ computerAccessClass, open: (input, on) => { requests.push([on, input]); return officeLaunch; } });
    await kept.pressOpen();
    await act(async () => { await kept.publishComputers(firstOn, [secondComputer(firstOn ? 'full' : undefined)]); });
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(requests, kept.screen.getTextContent())
        .toMatchObject([[secondMachineId, { input: { destination, selection: ref, edition: { revision: '3', sha256: kept.current.sha256 } } }]]));
    expect(kept.screen.findByTestId('connected-editor')).not.toBeNull();
});

it.each([
    ['connected to another destination', 'https://other-collabora.test/'],
    ['no longer connected', null],
])('sends nothing when the own computer that took over is %s, and says so', async (_name, connectedTo) => {
    const asked: string[] = [];
    const readFile = vi.fn();
    const publish = vi.fn();
    const accept = vi.fn();
    const kept = await openKeptFile({ open: (input, on) => {
        asked.push(on);
        // The computer's own Open decides, with the accounts that are connected there.
        return openOfficeDocument(officeEditorOpenInput.parse(ActionInvokeInputSchema.parse(input).input), {
            signal: new AbortController().signal, surface: 'ui', requesterAccount: { accountId: ownerId },
            chosenMachine: { machineId: on, installationId: 'second', serverIdentityId, requesterOwned: true },
            operation: { accept, update: () => {}, documentListener: { isRequesterCurrent: async () => true, publish } },
            services: {
                logger: { warn: () => {} }, actions: { execute: readFile },
                connectedAccounts: { listAccounts: async () => ({ status: 'complete', accounts: !connectedTo ? [] : [{
                    account: { service, accountId: connectedTo }, state: 'connected',
                    connectedAccountBases: [], connectedAccountOrigins: [], displayName: label,
                }] }) },
            },
        } as unknown as Parameters<typeof openOfficeDocument>[1]); // Only what the real Open handler gets from outside its process.
    } });
    await kept.pressOpen();
    await act(async () => { await kept.publishComputers(false, [secondComputer()]); });
    if (!connectedTo) await act(async () => { kept.setConnected(false); });
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-signedOut'), kept.screen.getTextContent()).not.toBeNull());
    expect(kept.screen.findByTestId('connected-editor')).toBeNull();
    expect(asked).toEqual([secondMachineId]);
    for (const sending of [readFile, publish, accept]) expect(sending).not.toHaveBeenCalled();
});

it('closes the question when somebody else signs in on the page', async () => {
    const requests: unknown[] = [];
    const kept = await openKeptFile({ open: input => { requests.push(input); return officeLaunch; } });
    await kept.pressOpen();
    await act(async () => { await kept.switchToOtherAccount(); });
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-open')).toBeNull());
    expect(requests).toEqual([]);
});

it.each([['shows another file', 'Other notes.docx'], ['is gone', null]])('closes the question when its page %s', async (_name, next) => {
    const requests: unknown[] = [];
    const project = await openProjectFile(input => { requests.push(input); return officeLaunch; });
    await project.pressOpen();
    await project.show(next);
    await waitForHomeGovernance(() => expect(project.screen.findByTestId('connected-editor-open')).toBeNull());
    expect(requests).toEqual([]);
});

it("says a Project file's computer is off when it went off while the question stood, and opens once it is back", async () => {
    let on = true;
    const requests: unknown[] = [];
    const project = await openProjectFile(input => {
        requests.push(input);
        return on ? officeLaunch : { ok: false, errorCode: MACHINE_RPC_UNREACHABLE_ERROR_CODE, error: MACHINE_RPC_UNREACHABLE_ERROR_CODE };
    });
    await project.pressOpen();
    on = false;
    await act(async () => { await project.publishComputer(false); });
    await project.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(project.screen.findByTestId('office-computer-off'), project.screen.getTextContent()).not.toBeNull());
    await waitForHomeGovernance(() => expect(project.screen.findByTestId('connected-editor-open')).toBeNull());

    on = true;
    await act(async () => { await project.publishComputer(true); });
    await waitForHomeGovernance(() => expect(project.screen.findByTestId('office-computer-off')).toBeNull());
    requests.length = 0;
    await project.pressOpen();
    await project.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(project.screen.findByTestId('connected-editor'), project.screen.getTextContent()).not.toBeNull());
    await waitForHomeGovernance(() => expect(requests).toHaveLength(1));
});

it("says in words that the editor couldn't open a kept file its computer refuses", async () => {
    const kept = await openKeptFile({ open: () => ({ kind: 'refused', code: 'office_editor_artifact_source_unavailable',
        edition: { revision: '3', sha256: 'c'.repeat(64) }, review: { title: label, destination } }) });
    await kept.pressOpen();
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-cannotLoad'), kept.screen.getTextContent()).not.toBeNull());
    expect(kept.screen.getTextContent()).not.toContain('office_editor_artifact_source_unavailable');
});

it('retries Open on the computer the person already opened on when a Full computer comes online', async () => {
    const open = vi.fn(() => ({ kind: 'refused', code: 'office_editor_artifact_source_unavailable',
        edition: { revision: '3', sha256: 'c'.repeat(64) }, review: { title: label, destination } }));
    const kept = await openKeptFile({ computerAccessClass: 'restricted', open });
    await kept.pressOpen();
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-cannotLoad')).not.toBeNull());

    await act(async () => { await kept.publishComputers(true, [
        createHydratedPlainMachineFixture({ id: 'full-office-machine', accountId: ownerId,
            machine: { active: true, activeAt: Date.now(), accessClass: 'full' } }),
    ]); });
    await kept.screen.pressByTestIdAsync('connected-editor-try-again');
    await waitForHomeGovernance(() => expect(kept.screen.findByTestId('connected-editor-open')).not.toBeNull());
    await kept.screen.pressByTestIdAsync('connected-editor-open');
    await waitForHomeGovernance(() => expect(open).toHaveBeenCalledTimes(2));
});

it('shows a refused save of a kept workbook beside its newest version and lets the person take the newest', async () => {
    const { screen, current, discard } = await openKeptFile({ draft: true });
    await waitForHomeGovernance(() => expect(screen.findByTestId('connected-editor-two-versions'), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync('connected-editor-use-newest');
    await waitForHomeGovernance(() => expect(screen.findByTestId('connected-editor-two-versions')).toBeNull());
    expect(screen.findByTestId('artifact:more.trigger')).not.toBeNull();
    expect(discard.mock.calls).toMatchObject([[{ input: { source: { kind: 'artifact', artifactId: keptId, revision: '3' },
        discardRecovery: { id: retainedDraft.id }, observedRevision: '3', observedSha256: current.sha256 } }]]);
});
