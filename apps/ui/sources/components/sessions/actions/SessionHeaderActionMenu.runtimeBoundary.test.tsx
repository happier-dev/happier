import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { Session as InspectorSession } from 'node:inspector/promises';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { SelectionList } from '@/components/ui/selectionList';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { router } from 'expo-router';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { SessionReadStateSetResultV1Schema } from '@happier-dev/protocol/sessions/readState/actions';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { normalizePluginUiInlineSurfaceBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { Modal } from '@/modal';
import { t } from '@/text';
import { PluginPageHeaderActions, resolvePluginPageHeaderActions } from '@/components/plugins/pages/pluginPageHeaderActions';
import { resolvePluginPages } from '@/components/plugins/pages/pluginPages';
import { createPluginPagePlacementFixture } from '@/dev/testkit/fixtures/pluginPageProjectionFixture';
import { createPluginSurfaceLaunchAuthority } from '@/components/plugins/surfaces/pluginSurfaceLaunchAuthority';

import { createMachineFixture, createSessionFixture, createSessionAccessFixture, createRootLayoutFeaturesResponse, flushHookEffects, renderHook, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetScopedMachineTransportCacheForTests } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { readDaemonMergedProjectionSummary } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { DropdownMenu, type DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { buildSessionOrganizationLabelKey, buildSessionOrganizationSessionKey, buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import { selectEffectiveSessionAppearanceColor } from '@/sync/store/selectors/sessionAppearance';
import { SESSION_ACTION_DELETE_ID, SESSION_ACTION_MAKE_BOT_ID, SESSION_ACTION_MAKE_REGULAR_ID, SESSION_ACTION_MARK_READ_ID, SESSION_ACTION_MARK_UNREAD_ID, SESSION_ACTION_MOVE_TO_FOLDER_ID, SESSION_ACTION_RENAME_ID, SESSION_ACTION_SET_APPEARANCE_COLOR_ID, SESSION_ACTION_STOP_ID, SESSION_ACTION_TOOL_CALLS_MENU_ID } from './sessionActionIds';
import { SESSION_HEADER_DISPLAY_CATEGORY } from './sessionHeaderMenuGroups';
import { TRANSCRIPT_DENSITY_MENU_ID } from '@/components/sessions/transcript/density/transcriptDensityChoice';
import { SessionHeaderActionMenu } from './SessionHeaderActionMenu';
import { resolvePluginSessionHeaderActionPresentations } from './pluginHeaderActions';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { resetVoiceSessionStoreForTests } from '@/voice/session/voiceSessionStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { useSessionReachableMachineTarget } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionMachineControlTarget, useSessionMachineControlTargetState } from '@/components/sessions/model/useSessionMachineTarget';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { UNSUPPORTED_AGENT_SESSION_CAPABILITIES } from '@happier-dev/agents';
import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { SessionMetadataOwnerPatchV1Schema, SessionMetadataVersionConflictV1Schema, StoredSessionSharedMetadataV1Schema, createSessionOwnerMetadataV1, projectAdmittedSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ensureSessionDraftRepositoryHydrated } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CurrentUiContextActionHost } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { useUniversalSearchRuntime, type UniversalSearchRuntime } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

vi.hoisted(async () => {
    const { mkdirSync, realpathSync } = await import('node:fs');
    const { join } = await import('node:path');
    const cache = join(realpathSync('node_modules'), '.cache', 'ci03-header-plugin-actions');
    mkdirSync(cache, { recursive: true });
    vi.stubEnv('TMPDIR', cache);
});

const ioSpy = vi.hoisted(() => vi.fn());
const modalShow = vi.hoisted(() => vi.fn((_config: unknown) => 'modal-id'));
const modalAlert = vi.hoisted(() => vi.fn());
const modalPrompt = vi.hoisted(() => vi.fn<(...args: Parameters<typeof Modal.prompt>) => Promise<string | null>>(async () => null));
let organizationEditorsEnabled = false;
let sessionSharingEnabled = false;
let sessionPluginUiEnabled = false;

// Native UI adapters and HTTP/Socket.IO are external boundaries. The menu,
// projection, Home/store readers, ask-first policy and scoped RPC remain real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    segments: ['(app)', 'session', '[id]'], pathname: '/session/sess_1', params: { id: 'sess_1' },
}).module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { show: modalShow, alert: modalAlert, prompt: modalPrompt },
}).module);
vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioSpy(...args) }));
// Native role/event delivery is external; the shared menu and host-role decision stay real.
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

const MACHINE_ID = 'machine-projection';
const SERVER_IDENTITY_ID = 'srv_header_projection_home';
const OCCURRENCE_ID = 'acme-preview-occurrence-7';
const MENU_ID = 'plugin-ui:sessionHeaderAction:acme.preview:run-preview';

function createProjection(serverIdentityId: string) {
    const executionOrigin = { serverIdentityId,
        materializationRef: { pluginId: 'acme.preview', machineId: MACHINE_ID, materializationId: 'preview-installation' } };
    return publishDaemonMergedProjectionInputs({ projection: {
        v: 2,
        generation: 7,
        installedPackagesById: { 'acme.preview': {
            id: 'acme.preview', displayName: 'Preview', version: '1.0.0', enabled: true,
            source: { kind: 'localPath', locator: '/plugins/acme.preview' },
            occurrenceId: OCCURRENCE_ID, executionOrigin,
        } },
        agentsById: {},
        actionsById: {
            'acme.preview/run': {
                id: 'run', pluginId: 'acme.preview', occurrenceId: OCCURRENCE_ID,
                title: 'Preview', scopes: ['session'], surfaces: ['ui'],
                execution: { target: 'daemon' }, placementBindings: ['detailsPanel'],
                executionOrigin,
                dangerLevel: 'safe', available: true,
            },
        },
        resourcesById: {}, settingsById: {},
        familiesById: {
            pluginUi: {
                family: 'pluginUi',
                entriesById: {
                    'translations:acme.preview': {
                        id: 'translations:acme.preview', pluginId: 'acme.preview', occurrenceId: OCCURRENCE_ID,
                        contributionKind: 'translations', locales: ['en'], bundles: { en: { title: 'Preview' } },
                    },
                    'sessionHeaderAction:acme.preview:run-preview': {
                        id: 'sessionHeaderAction:acme.preview:run-preview', pluginId: 'acme.preview', occurrenceId: OCCURRENCE_ID,
                        contributionKind: 'sessionHeaderAction', descriptorId: 'run-preview',
                        title: { key: 'title', fallback: 'Preview' },
                        command: { kind: 'executeAction', action: { pluginId: 'acme.preview', localId: 'run' } },
                    },
                },
            },
        },
        diagnostics: [],
    } }).pluginUiProjection;
}

/** Rows exist only on an open menu: open the ⋯ the way its trigger does, then read them. */
async function renderOpenMenu(element: React.ReactElement) {
    const screen = await renderScreen(element);
    await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
    await flushHookEffects();
    return screen;
}

describe('SessionHeaderActionMenu real runtime boundaries', () => {
    let homes: Awaited<ReturnType<typeof serveActionHomes>>;
    let boundary: ReturnType<typeof createSocketIoBoundaryStub>;
    let previousState: ReturnType<typeof storage.getState>;
    let readStateReply: (() => Response) | null;
    let resumeCatalog: ReturnType<typeof AcpCatalogRecordV1Schema.parse> | null;
    let sessionDeletion: {
        snapshot: ReturnType<typeof createPlainSessionByIdResponseFixture>;
        reply: () => Response;
    } | null;
    let setAppearanceReply: ((body: unknown) => Response) | null;
    let sessionMetadataReply: ((method: string, body: unknown) => Response | undefined) | null;
    let externalAction: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null;

    let restorePopoverGlobals: () => void = () => {};

    beforeEach(async () => {
        restorePopoverGlobals = withPopoverWebGlobals();
        // A renderer has one host for its lifetime, including before menu owners subscribe.
        const secureStorage = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args?: Record<string, unknown>) => {
            if (command === 'desktop_host_get_availability') return {
                activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' },
            };
            return await secureStorage.invoke(command, args);
        } });
        previousState = storage.getState();
        readStateReply = null;
        sessionDeletion = null;
        resumeCatalog = null;
        setAppearanceReply = null;
        sessionMetadataReply = null;
        externalAction = null;
        voiceSessionBindingStore.setState({
            bindingsByConversationSessionId: {}, runtimeBindingsByConversationSessionId: {}, persistedBindingsByConversationSessionId: {},
        });
        resetVoiceSessionStoreForTests();
        boundary = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(boundary.socket);
        boundary.socket.emitWithAck.mockResolvedValue({ ok: true, result: { ok: true, result: { opened: true } } });
        homes = await serveActionHomes({
            homes: [
                { key: 'projection', serverUrl: 'https://projection.home.test', accountId: 'header-account',
                    currentAccount: true, serverIdentityId: SERVER_IDENTITY_ID },
                { key: 'focused', serverUrl: 'https://focused.home.test', accountId: 'header-account' },
            ],
            route: async ({ home, path, body, url, method, headers }) => {
                if (home === 'projection' && path === ACP_CATALOG_ROWS_ROUTE_V1 && resumeCatalog) {
                    return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: resumeCatalog } });
                }
                const actionResponse = await externalAction?.handle(url, { method, headers,
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
                if (actionResponse) return actionResponse;
                if (path === '/v1/features' || path === '/v1/features/authenticated') {
                    const features = createRootLayoutFeaturesResponse({
                        features: { bots: { enabled: true }, ...(sessionPluginUiEnabled
                            ? { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } }
                            : {}) },
                        capabilities: { serverIdentity: { serverIdentityId: url.hostname === 'projection.home.test' ? SERVER_IDENTITY_ID : null } },
                    });
                    tryWriteServerEnabledBitInPlace(features, 'sharing.session', sessionSharingEnabled);
                    tryWriteServerEnabledBitInPlace(features, 'sessions.folders', organizationEditorsEnabled);
                    return Response.json(features);
                }
                if (path === '/v2/sessions/sess_1' && sessionMetadataReply) return sessionMetadataReply(method, body);
                if (path === '/v2/sessions/sess_1/read-state' && readStateReply) return readStateReply();
                if (path === '/v1/sessions/sess_1' && method === 'DELETE' && sessionDeletion) return sessionDeletion.reply();
                if (path === '/v2/sessions/sess_1' && method === 'GET' && sessionDeletion) return Response.json(sessionDeletion.snapshot);
                if (path === '/v2/session-organization/appearances/sess_1' && method === 'PUT' && setAppearanceReply) {
                    return setAppearanceReply(body);
                }
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(body,
                    id => id === MACHINE_ID ? createPlainMachineRowFixture({ id, accountId: 'header-account' }) : null);
                if (path === `/v1/machines/${MACHINE_ID}`) return Response.json({
                    machine: createPlainMachineRowFixture({ id: MACHINE_ID, accountId: 'header-account' }),
                });
                return undefined;
            },
        });
        const homeId = homes.homes.projection!.id;
        const machine = createMachineFixture({ id: MACHINE_ID, activeAt: Date.now(), presenceProtocolVersion: 1 });
        const session = createSessionFixture({
            id: 'sess_1', serverId: homeId,
            metadata: { machineId: MACHINE_ID, path: '/workspace', host: 'projection.local' },
        });
        storage.setState({
            isDataReady: true,
            settings: settingsParse({}),
            sessions: { [session.id]: session }, machines: { [machine.id]: machine },
            machineListByServerId: { [homeId]: [machine] },
            sessionListRowsByServerId: {}, sessionListIndexByServerId: {},
            ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {},
        });
    });

    afterEach(async () => {
        standardCleanup();
        restorePopoverGlobals();
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
        resetServerFeaturesClientForTests();
        await homes?.dispose();
        vi.unstubAllGlobals();
        storage.setState(previousState, true);
        voiceSessionBindingStore.setState({
            bindingsByConversationSessionId: {}, runtimeBindingsByConversationSessionId: {}, persistedBindingsByConversationSessionId: {},
        });
        resetVoiceSessionStoreForTests();
        ioSpy.mockReset();
        modalShow.mockClear();
        modalAlert.mockClear();
        modalPrompt.mockClear();
        organizationEditorsEnabled = false;
        sessionSharingEnabled = false;
        sessionPluginUiEnabled = false;
    });

    it('waits for the current selected Session rename dialog before opening the next row dialog', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(homes.homes.projection!.serverUrl))!;
        const first = storage.getState().sessions.sess_1!;
        const second = { ...first, id: 'sess_2' };
        storage.setState({ sessions: { [first.id]: first, [second.id]: second } });
        let runtime: UniversalSearchRuntime | null = null;
        function Publication() { runtime = useUniversalSearchRuntime(); return null; }
        const answers: ((answer: string | null) => void)[] = [];
        modalPrompt.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CommandPaletteProvider><CurrentUiContextActionHost /><Publication />
                        <SessionHeaderActionMenu sessionId={first.id} session={first} commandsOnly />
                        <SessionHeaderActionMenu sessionId={second.id} session={second} commandsOnly />
                    </CommandPaletteProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const pending = runtime!.buildCommands().find(command => command.id === `session.action:${SESSION_ACTION_RENAME_ID}`)!.action();
        await flushHookEffects();
        expect(answers).toHaveLength(1);
        await act(async () => { answers[0]!(null); });
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        await act(async () => { answers[1]!(null); await pending; });
        await screen.unmount();
        modalPrompt.mockImplementation(async () => null);
    });

    it.each([true, false])('dispatches Resume in Session Info according to Custom ACP load support (%s)', async (supportsLoadSession) => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { SessionInfoBody } = await import('@/components/sessions/info/SessionInfoBody');
        const { useSessionResumeRequestListener } = await import('@/components/sessions/model/sessionResumeRequests');
        const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
        const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
        const owner = homes.homes.projection!;
        const backendId = 'info-acp';
        const scope = { serverId: owner.id, accountId: 'header-account' };
        resumeCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: backendId, name: backendId, title: 'Info ACP', createdAt: 1, updatedAt: 1,
            launch: { kind: 'command', command: 'acp-stub', args: [] }, capabilities: { supportsLoadSession },
        }] });
        await refreshAcpCatalog(scope);
        expect(getAcpCatalogSnapshot(scope)?.catalog.status).toBe('ready');
        const base = storage.getState().sessions.sess_1!;
        const session = createSessionFixture({ ...base, active: false, presence: 0, metadata: { ...base.metadata!,
            acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId, title: 'Info ACP' } } });
        storage.setState({ sessions: { [session.id]: session } });
        const credentials = (await TokenStorage.getCredentialsForServerUrl(owner.serverUrl))!;
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <SessionInfoBody address={{ serverId: owner.id, sessionId: session.id }} presentation="route" onRequestClose={() => {}} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            expect(Boolean(screen.findByTestId('session-info-context-action:open-to-resume'))).toBe(supportsLoadSession);
            const resume = vi.fn(async () => true);
            const composer = await renderHook(() => useSessionResumeRequestListener(session.id, resume, owner.id));
            try {
                const action = 'session-info-context-action:resume';
                await vi.waitFor(() => expect(Boolean(screen.findByTestId(action))).toBe(supportsLoadSession));
                if (supportsLoadSession) await screen.pressByTestIdAsync(action);
                expect(resume).toHaveBeenCalledTimes(supportsLoadSession ? 1 : 0);
            } finally {
                await composer.unmount();
            }
        } finally {
            await screen.unmount();
        }
    });

    it('renders a daemon Session Info Resource alongside the installed Account projection in the pane and route', async () => {
        sessionPluginUiEnabled = true;
        const { SessionInfoBody } = await import('@/components/sessions/info/SessionInfoBody');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { SESSION_PLUGIN_UI_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
        const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability,
            replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { readServerEnabledBit } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const owner = homes.homes.projection!;
        const binding = await resolveServerCredentialAccountScope(owner.id);
        if (binding.kind !== 'bound') throw new Error(`Session Home credentials: ${binding.kind}`);
        const lifetime = captureServerCredentialAccountScopeLifetime(binding);
        const { scope } = lifetime;
        const features = await getServerFeaturesSnapshot({ serverId: scope.serverId, force: true });
        expect(features.status === 'ready' && readServerEnabledBit(features.features, 'plugins.ui.reactNativeBundles')).toBe(true);
        const accountPluginId = 'acme.account-card';
        const digest = `sha256:${'a'.repeat(64)}`;
        const availability = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: { pluginId: accountPluginId, enabled: true, desiredVersion: '1.0.0', offlineUiHosting: 'disabled',
                writableCollections: [], revision: '1' },
            release: {
                ref: { pluginId: accountPluginId, version: '1.0.0' }, archiveDigestSha256: digest,
                normalizedManifest: { schemaVersion: 2, id: accountPluginId, version: '1.0.0', displayName: 'Account card',
                    runtime: { apiVersion: 1 }, contributes: { actions: [{ id: 'open', title: 'Open account card',
                        scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                        execution: { target: 'account', account: { artifactId: 'executable', exportName: 'activateAccount' } } }] } },
                collectionContracts: [], packageAssetArchive: { archiveDigestSha256: digest, resources: [] },
                uiSlots: [{ contributionId: 'open', artifactId: 'executable', tier: 'reactNative', platform: 'web',
                    artifactDigest: digest, hostUiApiRange: '^1.0.0', artifactGraph: { artifactId: 'executable', tier: 'reactNative',
                        entry: 'react-native/executable/entry.cjs.bundle', digest, files: [{ relativePath: 'react-native/executable/entry.cjs.bundle', digest, byteSize: 1 }],
                        builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activateAccount'] },
                        hostUiApiRange: '^1.0.0' } }],
            },
            packageAssets: [], uiArtifacts: [],
        });
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, inventoryComplete: true,
            intentReads: [{ pluginId: accountPluginId, response: availability }], materializations: [], snapshots: [] } });
        try {
            expect(readPluginAccountAvailability(scope).readAccountUiProjection()?.actionsById)
                .toHaveProperty([`${accountPluginId}/open`]);
            const pluginId = 'acme.preview';
            const localId = 'outside-conversations';
            const resource = { pluginId, localId: 'session-summary' };
            const contentType = 'application/vnd.happier.declarative-document+json;version=1';
            const binding = normalizePluginUiInlineSurfaceBindingV1({ pluginId, surfaceId: localId, rendererId: localId,
                fallbackRendererIds: [], availableRendererIds: [localId], role: 'sessionInfoSection', target: { kind: 'session' } });
            if (!binding) throw new Error('Expected the Session Info binding');
            const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: {
                pluginId, machineId: MACHINE_ID, materializationId: 'preview-installation',
            } };
            const renderer = { kind: 'declarative', contributionId: localId, documentSource: { kind: 'resource', resourceId: resource.localId },
                model: createPluginDeclarativeModelFixture({ pluginId, localId, occurrenceId: OCCURRENCE_ID,
                    document: { version: 1, root: { kind: 'text', text: 'Static preview fallback' } } }) };
            const runtime = { resourceCapability: { readable: true, dynamic: true } };
            const sectionId = `sessionInfoSection:${pluginId}:${localId}`;
            const snapshot = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1,
                projection: {
                    v: 2, generation: 7,
                    installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Preview', version: '1.0.0',
                        enabled: true, source: { kind: 'localPath', locator: '/plugins/acme.preview' },
                        sourceCustody: { kind: 'development', registeredRootId: 'acme-preview-test-root' },
                        declaresContributionPoints: false,
                        occurrenceId: OCCURRENCE_ID, executionOrigin } },
                    resourcesById: { [`${pluginId}/${resource.localId}`]: { id: resource.localId, pluginId,
                        resourceKind: 'config', scope: 'session', contentType,
                        occurrenceId: OCCURRENCE_ID, executionOrigin } },
                    familiesById: { pluginUi: { family: 'pluginUi', entriesById: { [sectionId]: {
                        id: sectionId, pluginId, pluginVersion: '1.0.0', occurrenceId: OCCURRENCE_ID, executionOrigin,
                        contributionKind: 'sessionInfoSection',
                        descriptorId: localId, resource, actions: [], renderer, runtime, placement: {
                            id: `sessionInfoSectionPlacement:${pluginId}:${localId}`, pluginId, occurrenceId: OCCURRENCE_ID,
                            pluginVersion: '1.0.0', executionOrigin, contributionKind: 'surfacePlacement', descriptorId: localId,
                            binding, target: binding.target, renderer, display: {}, headerActions: [], runtime,
                            availability: { state: 'available', reason: 'available', diagnostics: [] },
                        },
                    } } } },
                },
            });
            const document = { version: 1, root: { kind: 'group', children: [
                { kind: 'status', label: 'Linked outside conversations', value: '1 linked' },
            ] } };
            boundary.socket.emitWithAck.mockImplementation(async (event, payload) => {
                if (event === SOCKET_RPC_EVENTS.CALL) {
                    const request = payload as { method: string };
                    if (request.method === `${MACHINE_ID}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
                        return { ok: true, result: snapshot };
                    }
                    if (request.method === `${MACHINE_ID}:${RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ}`) {
                        return { ok: true, result: DaemonPluginUiResourceReadResponseSchema.parse({
                            ok: true, resource, kind: 'config', contentType, digest,
                            bytesBase64: Buffer.from(JSON.stringify(document)).toString('base64'),
                        }) };
                    }
                }
                return { ok: false, error: 'method unavailable' };
            });
            const session = { ...storage.getState().sessions.sess_1!, active: true };
            storage.setState({ sessions: { [session.id]: session } });
            await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({
                id: MACHINE_ID, accountId: scope.accountId, machine: storage.getState().machines[MACHINE_ID],
            })]);
            const address = { serverId: scope.serverId, sessionId: session.id };
            const machine = await loadDaemonMergedProjectionCacheEntry({
                machineId: MACHINE_ID, serverId: address.serverId, sections: SESSION_PLUGIN_UI_SECTIONS, accountLifetime: lifetime,
            });
            expect(machine?.kind === 'error' ? machine.reason : machine?.kind).toBe('ready');
            expect(machine?.kind === 'ready' && machine.inputs?.pluginUiProjection.sessionInfoSectionsById)
                .toHaveProperty([sectionId]);
            const credentials = (await TokenStorage.getCredentialsForServerUrl(owner.serverUrl))!;
            const renderInfo = (presentation: 'pane' | 'route') => <InjectedAuthProvider credentials={credentials}>
                <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                    <SessionInfoBody address={address} presentation={presentation} onRequestClose={() => {}} />
                </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
            </InjectedAuthProvider>;
            const screen = await renderScreen(renderInfo('pane'));
            try {
                expect(screen.findByTestId('session-info-missing')).toBeFalsy();
                await vi.waitFor(() => {
                    expect(screen.getTextContent()).toContain('Linked outside conversations');
                    expect(screen.getTextContent()).toContain('1 linked');
                });
                await screen.update(renderInfo('route'));
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('1 linked'));
            } finally {
                await screen.unmount();
            }
        } finally {
            clearPluginAccountAvailabilityProjection();
        }
    });

    it('reopens Sharing from the palette and shortcut while Session Info presents it', async () => {
        sessionSharingEnabled = true;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { SessionInfoBody } = await import('@/components/sessions/info/SessionInfoBody');
        const { SESSION_INFO_SAME_SETUP_ACTION_ID } = await import('./sessionActionIds');
        const { useKeyboardShortcutContextSnapshot } = await import('@/keyboard/KeyboardShortcutProvider');
        const paletteRuntime = await import('@/components/appShell/commandPalette/commandPaletteActionRuntime');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(homes.homes.projection!.serverUrl))!;
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const session = { ...storage.getState().sessions.sess_1!, active: true };
        storage.setState({ sessions: { [session.id]: session } });
        const address = { serverId: homes.homes.projection!.id, sessionId: session.id };
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { readServerEnabledBit } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const features = await getServerFeaturesSnapshot({ serverId: address.serverId, force: true });
        expect(features.status === 'ready' && readServerEnabledBit(features.features, 'sharing.session')).toBe(true);
        const sharingId = 'session.action:session.info.sharing';
        const setupId = `session.action:${SESSION_INFO_SAME_SETUP_ACTION_ID}` as const;
        const renameId = `session.action:${SESSION_ACTION_RENAME_ID}` as const;
        const published: {
            reader?: CurrentUiContextReader | null;
            palette?: UniversalSearchRuntime;
            keyboard?: ReturnType<typeof useKeyboardShortcutContextSnapshot>['registration'];
        } = {};
        function Publication() {
            published.reader = useOptionalCurrentUiContextReader();
            published.palette = useUniversalSearchRuntime();
            published.keyboard = useKeyboardShortcutContextSnapshot().registration;
            return null;
        }
        const tree = (infoOpen: boolean) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CommandPaletteProvider><CurrentUiContextActionHost /><Publication />
                        <SessionHeaderActionMenu sessionId={session.id} session={session} actionAccountLifetime={lifetime} />
                        {infoOpen ? <SessionInfoBody address={address} presentation="pane" onRequestClose={() => {}} /> : null}
                    </CommandPaletteProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const screen = await renderScreen(tree(false));
        const presenterKeys = () => {
            const reader = published.reader!;
            return reader.readCurrentUiContext()!.commands.map(descriptor => {
                const command = reader.resolveCurrentUiCommand(descriptor.id)?.command;
                return command?.kind === 'hostLocal' ? command.key : undefined;
            });
        };
        const findRow = (id: string) => published.palette!.buildCommands().find(command => command.id === id);
        const keyboard = published.keyboard!;
        const execute = paletteRuntime.executeCommandPaletteKeyboardCommand;
        const dispatch = vi.spyOn(paletteRuntime, 'executeCommandPaletteKeyboardCommand').mockImplementation((id, invocation) => {
            // Bound the old forwarding loop so the failure reports its repeated dispatches.
            if (id === sharingId && dispatch.mock.calls.length >= 3) return 'pass';
            return execute(id, invocation);
        });
        try {
            expect(presenterKeys()).not.toContain('session.info.sharing');
            expect(presenterKeys()).toContain(setupId);
            expect(findRow(setupId)).toBeDefined();
            expect(keyboard.isCommandAvailable(setupId)).toBe(true);
            expect(findRow(renameId)).toBeDefined();
            await act(async () => { expect(keyboard.executeCommand(renameId)).toBe(true); });
            expect(modalPrompt).toHaveBeenCalledTimes(1);

            dispatch.mockClear();
            const closedRow = findRow(sharingId);
            if (closedRow) await act(async () => { await closedRow.action(); });
            const paletteDispatches = dispatch.mock.calls.length;
            dispatch.mockClear();
            let consumed: boolean | undefined;
            await act(async () => { consumed = keyboard.executeCommand(sharingId); });
            expect.soft({
                offered: closedRow !== undefined,
                available: keyboard.isCommandAvailable(sharingId),
                consumed,
                result: dispatch.mock.results[0]?.value,
                paletteDispatches,
                shortcutDispatches: dispatch.mock.calls.length,
            }).toEqual({
                offered: false, available: false, consumed: false, result: 'pass',
                paletteDispatches: 0, shortcutDispatches: 1,
            });

            await screen.update(tree(true));
            expect(screen.findByTestId('session-info-sharing')).toBeTruthy();
            await vi.waitFor(() => expect(presenterKeys()).toContain('session.info.sharing'));
            expect(published.keyboard!.isCommandAvailable(sharingId)).toBe(true);
            vi.mocked(router.push).mockClear();
            const openFromPalette = async () => { await findRow(sharingId)!.action(); };
            const openFromShortcut = () => { expect(keyboard.executeCommand(sharingId)).toBe(true); };
            for (const [open, dispatches] of [[openFromPalette, 0], [openFromShortcut, 1]] as const) {
                for (let attempt = 0; attempt < 2; attempt++) {
                    modalShow.mockClear();
                    dispatch.mockClear();
                    await act(async () => { await open(); });
                    expect(dispatch).toHaveBeenCalledTimes(dispatches);
                    await vi.waitFor(() => expect(modalShow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                        chrome: expect.objectContaining({ testID: 'session-share-modal' }),
                        props: { target: address, focusTarget: 'access' },
                    })));
                    const { component: Share, props } = modalShow.mock.calls[0]![0] as {
                        component: React.ComponentType<import('@/modal/types').CustomModalInjectedProps>;
                        props: Record<string, unknown>;
                    };
                    const onClose = vi.fn();
                    const sheet = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                        <AppPaneProvider><Share {...props} onClose={onClose} /></AppPaneProvider>
                    </InjectedAuthProvider>);
                    try {
                        await vi.waitFor(() => expect(sheet.findByTestId('session-access-editor:collaboration:session-access-done')).toBeTruthy());
                        await sheet.pressByTestIdAsync('session-access-editor:collaboration:session-access-done');
                        expect(onClose).toHaveBeenCalledTimes(1);
                    } finally {
                        await sheet.unmount();
                    }
                    expect(screen.findByTestId('session-info-sharing')).toBeTruthy();
                }
            }
            expect(router.push).not.toHaveBeenCalled();
        } finally {
            dispatch.mockRestore();
            await screen.unmount();
        }
    });

    it.each([false, true])('publishes the Session menu through the real palette provider and runs its bound rename (commandsOnly=%s)', async (commandsOnly) => {
        organizationEditorsEnabled = true;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(homes.homes.projection!.serverUrl))!;
        let reader: CurrentUiContextReader | null = null;
        let runtime: UniversalSearchRuntime | null = null;
        function Publication() {
            reader = useOptionalCurrentUiContextReader();
            runtime = useUniversalSearchRuntime();
            return null;
        }
        const session = storage.getState().sessions.sess_1!;
        const serverId = homes.homes.projection!.id;
        const sessionKey = buildSessionOrganizationSessionKey(serverId, session.id);
        storage.setState({
            sessionOrganizationTagsByTagKey: { [buildSessionOrganizationServerKey(serverId, 'urgent')]: {
                tagId: 'urgent', tagKey: 'urgent', sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
                display: { t: 'plain', v: { label: 'Urgent' } }, displayState: { status: 'available', value: null },
            } },
            sessionOrganizationTagAssignmentsBySessionKey: { [sessionKey]: { sessionId: session.id, tagIds: ['urgent'] } },
            sessionOrganizationFolderAssignmentsBySessionKey: { [sessionKey]: { sessionId: session.id, folderId: 'work' } },
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CommandPaletteProvider><CurrentUiContextActionHost /><Publication />
                        <SessionHeaderActionMenu sessionId={session.id} session={session} commandsOnly={commandsOnly} />
                    </CommandPaletteProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const current = reader!;
        const source = current.readCurrentUiContext()!.commands.find(descriptor => {
            const command = current.resolveCurrentUiCommand(descriptor.id)?.command;
            return command?.kind === 'hostLocal' && 'key' in command
                && command.key === (commandsOnly ? 'session.list.menu.open' : 'session.menu.open');
        });
        expect(source).toBeDefined();
        const { executeCommandPaletteKeyboardCommand } = await import('@/components/appShell/commandPalette/commandPaletteActionRuntime');
        const invocationScope = { ...captureActiveServerAccountScopeLifetime()!.scope, serverId, sessionId: session.id,
            machineId: null, rootPath: null };
        const commands = runtime!.buildCommands(session.id, invocationScope);
        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: `session.action:${SESSION_ACTION_RENAME_ID}` }),
            expect.objectContaining({ id: 'session.action:header.reportIssue' }),
            expect.objectContaining({ id: 'session.action:session.copySessionId' }),
            expect.objectContaining({ id: 'session.action:ui.session.tags.edit' }),
            expect.objectContaining({ id: 'session.action:ui.session.move-to-folder' }),
        ]));
        const { buildCommandPaletteSelectionListSections } = await import('@/components/appShell/commandPalette/buildCommandPaletteSelectionListSections');
        const sections = buildCommandPaletteSelectionListSections(commands);
        expect(sections[0]?.kind === 'static' ? sections[0].options[0]?.id : null).toContain('session.action:');
        const cursor = await import('@/components/sessions/transcript/messageCursor/transcriptMessageCursorStore');
        cursor.setTranscriptMessageCursor({ sessionAddress: { serverId, sessionId: session.id }, messageId: 'focused', routeMessageId: 'focused' });
        const releaseCursor = cursor.registerTranscriptMessageCursorActions('focused', { list: () => [{
            id: 'copy', commandId: cursor.TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS.copy, title: 'Copy', run: () => {},
        }] });
        try {
            const focusedSections = buildCommandPaletteSelectionListSections(runtime!.buildCommands());
            expect(focusedSections[0]?.kind === 'static' ? focusedSections[0].options[0]?.id : null)
                .toContain(cursor.TRANSCRIPT_MESSAGE_CURSOR_ACTION_COMMANDS.copy);
        } finally { releaseCursor(); cursor.clearTranscriptMessageCursor(); }
        if (commandsOnly) expect(screen.findAllByType(DropdownMenu)).toHaveLength(0);
        else expect(screen.findByType(DropdownMenu).props.open).toBe(false);
        await act(async () => {
            expect(executeCommandPaletteKeyboardCommand(`session.action:${SESSION_ACTION_RENAME_ID}`)).toBe('handled');
        });
        expect(modalPrompt).toHaveBeenCalledTimes(1);
        expect(modalPrompt.mock.lastCall?.[2]).toMatchObject({ defaultValue: expect.any(String) });
        const editingTags = commands.find(command => command.id === 'session.action:ui.session.tags.edit')!.action();
        await flushHookEffects();
        const tagsModal = modalShow.mock.calls.at(-1)![0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const editor = await renderScreen(React.createElement(tagsModal.component, tagsModal.props));
        expect(editor.findByType(SelectionList).props.rootStep.sections[0].options).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'urgent', label: 'Urgent', rightAccessory: expect.anything() }),
        ]));
        await editor.unmount();
        (tagsModal.props.onRequestClose as () => void)();
        await editingTags;
        const movingFolder = commands.find(command => command.id === 'session.action:ui.session.move-to-folder')!.action();
        await flushHookEffects();
        const folderModal = modalShow.mock.calls.at(-1)![0] as { props: { value: unknown; onCancel(): void } };
        expect(folderModal.props.value).toEqual({ serverId, sectionId: 'work' });
        await act(async () => { folderModal.props.onCancel(); });
        await movingFolder;
        const retainedTags = commands.find(command => command.id === 'session.action:ui.session.tags.edit')!.action();
        await flushHookEffects();
        const retainedTagsModal = modalShow.mock.calls.at(-1)![0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        await act(async () => { await homes.switchAccount('projection', 'replacement-account'); });
        const retiredEditor = await renderScreen(React.createElement(retainedTagsModal.component, retainedTagsModal.props));
        await flushHookEffects();
        expect(retiredEditor.findAllByType(SelectionList).length).toBe(0);
        await retiredEditor.unmount();
        await retainedTags;
        await screen.unmount();
    });

    it('shows the signed-in Home’s Project title when moving a Session from its header', async () => {
        organizationEditorsEnabled = true;
        const home = homes.homes.projection!;
        const serverId = home.id;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!;
        const accountScope = { serverId, accountId: 'header-account' };
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!, serverId, projectKey: 'release-project' });
        const sessionKey = buildSessionOrganizationSessionKey(serverId, session.id);
        storage.setState({
            profileScope: accountScope,
            projectAccountRows: createProjectAccountRowsFixture(accountScope, {
                organizations: [{ key: { kind: 'project-organization', serverId, projectKey: 'release-project' },
                    revision: 1, value: { label: 'Release project' } }],
            }),
            sessions: { [session.id]: session },
            sessionOrganizationFolderAssignmentsBySessionKey: { [sessionKey]: { sessionId: session.id, folderId: 'work' } },
        });
        const screen = await renderOpenMenu(<InjectedAuthProvider credentials={credentials}>
            <SessionHeaderActionMenu sessionId={session.id} session={session} />
        </InjectedAuthProvider>);
        const menu = screen.findByType(DropdownMenu);
        await vi.waitFor(() => expect(screen.findByType(DropdownMenu).props.items)
            .toContainEqual(expect.objectContaining({ id: SESSION_ACTION_MOVE_TO_FOLDER_ID })));
        const movingFolder = menu.props.onSelect(SESSION_ACTION_MOVE_TO_FOLDER_ID);
        await flushHookEffects();
        const folderModal = modalShow.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>;
            props: Record<string, unknown> & { onCancel(): void };
        };
        expect(folderModal.props.value).toEqual({ serverId, sectionId: 'work' });
        const picker = await renderScreen(React.createElement(folderModal.component, folderModal.props));
        expect(picker.getTextContent()).toContain('Back to Release project');
        await picker.unmount();
        await act(async () => { folderModal.props.onCancel(); });
        await movingFolder;
        await screen.unmount();
    });

    it.each(['list', 'detail'] as const)('deletes from the %s and exits only the Session detail', async (surface) => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { SessionListActionCommands } = await import('@/components/sessions/shell/selection/SessionListActionCommands');
        const { createSessionActionTarget } = await import('./sessionActionContext');
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        const home = homes.homes.projection!;
        const credentials = (await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!;
        const session = { ...storage.getState().sessions.sess_1!, active: false, metadata: { path: '/workspace', host: 'projection.local' } };
        storage.setState({ sessions: { [session.id]: session } });
        const deleteRequest = vi.fn(() => Response.json({ success: true }));
        sessionDeletion = { snapshot: createPlainSessionByIdResponseFixture(session), reply: deleteRequest };
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
        vi.mocked(router.back).mockClear();
        vi.mocked(router.replace).mockClear();
        let runtime: UniversalSearchRuntime | null = null;
        function Publication() { runtime = useUniversalSearchRuntime(); return null; }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CommandPaletteProvider><CurrentUiContextActionHost /><Publication />
                        {surface === 'list' ? <SessionListActionCommands
                            targets={[createSessionActionTarget({ session, serverId: home.id })]}
                            commandPalettePresentation={{ presented: false }} setCommandPalettePresented={() => {}} />
                            : <SessionHeaderActionMenu sessionId={session.id} session={session} />}
                    </CommandPaletteProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            const command = await vi.waitFor(() => {
                const found = runtime!.buildCommands().find(candidate => candidate.id === `session.action:${SESSION_ACTION_DELETE_ID}`);
                expect(found).toBeDefined();
                return found!;
            });
            await act(async () => { await command.action(); });
            expect(confirm).toHaveBeenCalledOnce();
            await vi.waitFor(() => expect(deleteRequest).toHaveBeenCalledOnce());
            await flushHookEffects();
            expect(modalAlert).not.toHaveBeenCalled();
            expect(storage.getState().sessions[session.id]).toBeUndefined();
            expect(vi.mocked(router.back).mock.calls.length + vi.mocked(router.replace).mock.calls.length)
                .toBe(surface === 'detail' ? 1 : 0);
        } finally {
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it('keeps a typed Home refusal behind Technical details in the real header action catch', async () => {
        const session = { ...storage.getState().sessions.sess_1!, active: true,
            metadata: { ...storage.getState().sessions.sess_1!.metadata!, sessionDirectoryV1: { v: 1 as const, kind: 'managed' as const } } };
        storage.setState({ sessions: { [session.id]: session } });
        const machine = { ...storage.getState().machines[MACHINE_ID]!, active: false };
        storage.getState().applyMachines([machine], true, { sourceServerId: homes.homes.projection!.id });
        vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
        sessionDeletion = {
            snapshot: createPlainSessionByIdResponseFixture(session),
            reply: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
        };
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        try {
            expect(screen.findByType(DropdownMenu).props.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: SESSION_ACTION_DELETE_ID }),
            ]));
            await act(async () => {
                screen.findByType(DropdownMenu).props.onSelect(SESSION_ACTION_DELETE_ID);
            });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalled());
            await vi.waitFor(() => expect(modalAlert).toHaveBeenCalled(), { timeout: 10_000 });
            const { t } = await import('@/text');
            expect(modalAlert).toHaveBeenLastCalledWith(t('common.error'), expect.any(String),
                expect.arrayContaining([expect.objectContaining({ text: t('approvals.technicalDetails') })]));
            const buttons = modalAlert.mock.calls.at(-1)?.[2];
            const technical = buttons?.find((button: { text?: string }) => button.text === t('approvals.technicalDetails'));
            technical?.onPress?.();
            const details = String(modalAlert.mock.calls.at(-1)?.[1]);
            expect(details).toContain(`${t('common.error')}: home_forbidden`);
            expect(details).not.toContain('[object Object]');
        } finally { await screen.unmount(); }
    });

    it('offers Session color on a supporting Home, writes an override and resets to the project color', async () => {
        const serverId = homes.homes.projection!.id;
        const session = storage.getState().sessions.sess_1!;
        const sessionKey = buildSessionOrganizationSessionKey(serverId, session.id);
        const workspaceKey = 'workspace';
        const workspaceLabelKey = buildSessionOrganizationLabelKey({ serverId, labelKind: 'workspace', scopeKey: workspaceKey });
        const projectColor = { kind: 'accent', key: 'blue' } as const;
        const ownColor = { kind: 'accent', key: 'green' } as const;
        const resetId = `${SESSION_ACTION_SET_APPEARANCE_COLOR_ID}:remove`;
        const target = { sessionId: session.id, serverId, workspaceKey };
        const handleWrite = vi.fn(({ display }: { display: unknown }) => Response.json({
            appearance: display === null ? null : { sessionId: session.id, display, updatedAt: 99 },
        }));
        setAppearanceReply = body => handleWrite(body as { display: unknown });

        storage.setState({
            sessionOrganizationSessionAppearancesSupportedByServerId: {},
            sessionOrganizationAppearancesBySessionKey: {},
            sessionOrganizationLabelsByLabelKey: {},
        });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const menu = (): DropdownMenuProps => screen.findByType<typeof DropdownMenu>(DropdownMenu).props;
        const colorItem = () => menu().items.find(row => row.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID);
        const resetItem = () => colorItem()?.submenu?.items.find(row => row.id === resetId);

        expect(colorItem()).toBeUndefined();
        await act(async () => {
            storage.setState({ sessionOrganizationSessionAppearancesSupportedByServerId: { [serverId]: true } });
        });
        expect(colorItem()).toBeDefined();
        expect(resetItem()).toBeUndefined();
        await act(async () => {
            storage.setState({ sessionOrganizationLabelsByLabelKey: {
                [workspaceLabelKey]: {
                    labelKind: 'workspace', scopeKey: workspaceKey, createdAt: 1, updatedAt: 1, archivedAt: null,
                    display: { t: 'plain', v: { color: projectColor } }, displayState: { status: 'available', value: null },
                },
            } });
        });
        expect(selectEffectiveSessionAppearanceColor(storage.getState(), target)).toEqual(projectColor);
        expect(resetItem()).toBeUndefined();

        const colorChoice = colorItem()?.submenu?.items.find(row => row.id.endsWith(':accent:green'));
        expect(colorChoice?.swatch).toBeTruthy();
        await act(async () => { menu().onSelect(colorChoice!.id); });
        await vi.waitFor(() => expect(handleWrite).toHaveBeenNthCalledWith(1, {
            display: { t: 'plain', v: { color: ownColor } },
        }));
        await vi.waitFor(() => expect(storage.getState().sessionOrganizationAppearancesBySessionKey[sessionKey])
            .toMatchObject({ updatedAt: 99 }));
        expect(selectEffectiveSessionAppearanceColor(storage.getState(), target)).toEqual(ownColor);
        await act(async () => { menu().onOpenChange(true); });
        expect(resetItem()?.title).toBeTruthy();
        expect(resetItem()?.swatch).toBeUndefined();
        await act(async () => { menu().onSelect(resetId); });
        await vi.waitFor(() => expect(handleWrite).toHaveBeenNthCalledWith(2, { display: null }));
        expect(selectEffectiveSessionAppearanceColor(storage.getState(), target)).toEqual(projectColor);
        await act(async () => { menu().onOpenChange(true); });
        expect(resetItem()).toBeUndefined();
    });

    it.each([
        [{ sessionCapabilities: { ...UNSUPPORTED_AGENT_SESSION_CAPABILITIES, compaction: { events: true, manual: true } } }, false],
        [{ sessionCapabilities: UNSUPPORTED_AGENT_SESSION_CAPABILITIES }, true],
        [undefined, true],
    ] as const)('keeps Compact in the incumbent menu with the owner availability and accessible disabled reason: %s', async (publication, disabled) => {
        const base = storage.getState().sessions.sess_1!;
        const session = createSessionFixture({ ...base, active: true, metadata: { ...base.metadata!, flavor: 'external/agent',
            runtimeDescriptorV1: { v: 1, agentId: 'external/agent', agent: {} },
            ...(publication ? { agentRuntimeCapabilitiesV1: publication } : {}) } });
        storage.getState().applySessions([session]);
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const item = screen.findByType(DropdownMenu).props.items.find((row: { id: string }) => row.id === 'session.compact');
        expect(item).toBeTruthy();
        expect(item.disabled === true).toBe(disabled);
        expect(item.icon).toBeTruthy();
        if (disabled) {
            // The reason names the Agent ("Muse can't compact a session yet"), never a bare "Unavailable".
            expect(item.subtitle).toMatch(/^(External\/agent can’t compact a session yet|Checking whether External\/agent can compact)$/);
            expect(item.accessibilityLabel).toContain(item.subtitle);
        }
    });

    it.each([
        ['may steer', true],
        ['may only view', false],
    ] as const)('names the Agent in the Compact row of a person the Session is shared with, who %s', async (_access, submitAgentInput) => {
        const base = storage.getState().sessions.sess_1!;
        const session = createSessionFixture({ ...base, active: true, metadataLayoutVersion: 1, ownerMetadataView: null,
            metadata: MetadataSchema.parse(StoredSessionSharedMetadataV1Schema.parse({ v: 1, agentPresentation: { agentId: 'opencode' } })),
            access: { ...base.access, capabilities: { ...base.access?.capabilities, submitAgentInput } } as typeof base.access });
        storage.setState({ sessions: { [session.id]: session } });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const item = screen.findByType(DropdownMenu).props.items.find((row: { id: string }) => row.id === 'session.compact');
        // The Home refuses Compact to a person who may only view.
        expect(Boolean(item)).toBe(submitAgentInput);
        expect(item?.subtitle ?? '').not.toContain(t('status.unknown'));
        expect(item?.disabled ?? false).toBe(false);
    });

    it('keeps Share beside Give a copy and hands the source anchor to the host Session sheet', async () => {
        const serverId = homes.homes.projection!.id;
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!,
            metadata: { machineId: MACHINE_ID, path: '/workspace', host: 'projection.local', bot: { kind: 'bot' } },
        });
        storage.setState({ sessions: { [session.id]: session } });
        const target = { serverId, sessionId: session.id };
        const selectedByHost: Array<Readonly<{ actionId: string; anchor: unknown }>> = [];
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session}
            collaborationHeader={{ target }} destinationsInMenu
            onSelectExtraItem={(actionId, ...args: unknown[]) => {
                selectedByHost.push({ actionId, anchor: args[0] });
                return actionId === 'header.share';
            }} />);
        const menu = screen.findByType(DropdownMenu);
        const rows: ReadonlyArray<{ id: string; category?: string; subtitle?: string }> = menu.props.items;
        const shareIndex = rows.findIndex(row => row.id === 'header.share');
        expect(shareIndex).toBeGreaterThanOrEqual(0);
        expect(rows[shareIndex + 1]?.id).toBe('header.giveBotCopy');
        expect(rows[shareIndex + 1]?.category).toBe(rows[shareIndex]?.category);
        expect(rows[shareIndex + 1]?.subtitle).toBeTruthy();
        expect(rows.some(row => row.id === 'header.openCollaboration')).toBe(true);
        const anchor = { kind: 'rect' as const, rect: { left: 321, top: 45, width: 28, height: 28 } };
        await act(async () => { menu.props.onSelect('header.share', { anchor }); });
        expect(selectedByHost).toEqual([{ actionId: 'header.share', anchor }]);
        expect(vi.mocked(router.push)).not.toHaveBeenCalled();
    });

    it('updates the composer’s paused Bot face after another surface resumes intake', async () => {
        const { useSessionBotWorkFace } = await import('@/components/sessions/bots/face/useSessionBotWorkFace');
        const serverId = homes.homes.projection!.id;
        const original = storage.getState().sessions.sess_1!;
        const retainedSession = createSessionFixture({ ...original, serverId, botPausedAt: 1234,
            metadata: { ...original.metadata!, bot: { kind: 'bot' } },
        });
        storage.getState().applySessions([retainedSession]);

        const workFace = await renderHook(() => useSessionBotWorkFace(retainedSession, serverId));
        try {
            expect(workFace.getCurrent()).toMatchObject({ monochrome: true });
            await act(async () => { storage.getState().applySessions([{ ...retainedSession, botPausedAt: null }]); });
            expect(workFace.getCurrent()).not.toBeNull();
            expect(workFace.getCurrent()?.monochrome).toBeUndefined();
            await act(async () => { storage.getState().applySessions([{ ...retainedSession, botPausedAt: 5678 }]); });
            expect(workFace.getCurrent()).toMatchObject({ monochrome: true });
        } finally {
            await workFace.unmount();
        }
    });

    it('restores the original pause through the Bot demotion menu and its Undo notice', async () => {
        const serverId = homes.homes.projection!.id;
        const original = storage.getState().sessions.sess_1!;
        const metadata = { ...original.metadata!, bot: { kind: 'bot' as const } };
        const session = createSessionFixture({ ...original, metadata, metadataVersion: 4 });
        let row: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture> = {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata, metadataVersion: 4 }),
            botPausedAt: null,
        };
        sessionMetadataReply = (method, body) => {
            if (method === 'GET') return Response.json({ session: row });
            if (method !== 'PATCH') return undefined;
            const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
            if (patch.sharedMetadata.expectedVersion !== row.metadataVersion
                || patch.agentState.expectedVersion !== row.agentStateVersion) {
                return Response.json(SessionMetadataVersionConflictV1Schema.parse({
                    code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
                    sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion },
                }), { status: 409 });
            }
            row = {
                ...row,
                metadata: patch.sharedMetadata.ciphertext,
                metadataVersion: row.metadataVersion + 1,
                ownerMetadata: patch.ownerMetadata,
                agentState: patch.agentState.ciphertext,
                agentStateVersion: row.agentStateVersion + Number(row.agentState !== patch.agentState.ciphertext),
                botPausedAt: patch.botPausedAt === undefined ? row.botPausedAt : patch.botPausedAt,
            };
            return Response.json({ success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } });
        };
        storage.getState().applySessions([session]);
        const pausedAt = 1234;
        expect(await sessionDisplayActions.setBotPausedAt(session.id, pausedAt, { serverId: session.serverId })).toMatchObject({ ok: true });
        expect(row.botPausedAt).toBe(pausedAt);
        const readSession = async () => {
            const account = await captureLazyActionAccountContext(serverId);
            try {
                return await runWithServerRequestAuthorityForServerAccountScope({
                    scope: account.accountLifetime.scope, activeRequest: account.request,
                    prepareRequest: account.prepareRequest,
                }, async authority => (await readSessionSnapshotForAuthority({
                    authority, sessionId: session.id, includeTurns: false,
                })).session);
            } finally { account.dispose(); }
        };
        storage.getState().applySessions([await readSession()]);
        const pausedSession = storage.getState().sessions[session.id]!;
        expect(pausedSession.botPausedAt).toBe(pausedAt);
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={pausedSession} />);
        const menu = screen.findByType(DropdownMenu);
        const noticeKey = `session-bot:${session.serverId}:${session.id}`;
        try {
            expect(menu.props.items).toContainEqual(expect.objectContaining({ id: SESSION_ACTION_MAKE_REGULAR_ID }));
            await act(async () => { menu.props.onSelect(SESSION_ACTION_MAKE_REGULAR_ID); });
            await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ key: noticeKey, undo: { run: expect.any(Function) } }));
            expect(row.botPausedAt).toBeNull();
            const demoted = await readSession();
            expect(demoted.metadata?.bot ?? null).toBeNull();

            const requestOffset = homes.requests.length;
            await act(async () => { readPresentationNotice()!.undo!.run(); });
            await vi.waitFor(() => {
                const recentRequests = homes.requests.slice(requestOffset).map(request => `${request.home} ${request.method} ${request.path}`).join(', ');
                const restoredMetadata = StoredSessionSharedMetadataV1Schema.parse(JSON.parse(row.metadata));
                expect(restoredMetadata.bot, `Undo notice: ${readPresentationNotice()?.message ?? 'none'}; Home requests: ${recentRequests}`).toEqual(metadata.bot);
            });
            expect(row.botPausedAt).toBe(pausedAt);
        } finally {
            retirePresentationNotice(noticeKey);
            await screen.unmount();
        }
    });

    it('shows what a chat keeps before Make this a bot writes its marker once, and writes nothing on Cancel', async () => {
        const original = storage.getState().sessions.sess_1!;
        const metadata = { ...original.metadata!, path: '/work/little-kiln' };
        const session = createSessionFixture({ ...original, metadata, metadataVersion: 4 });
        let row: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture> =
            createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata, metadataVersion: 4 });
        const writes: unknown[] = [];
        sessionMetadataReply = (method, body) => {
            if (method === 'GET') return Response.json({ session: row });
            if (method !== 'PATCH') return undefined;
            const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
            writes.push(JSON.parse(patch.sharedMetadata.ciphertext).bot);
            row = { ...row, metadata: patch.sharedMetadata.ciphertext, metadataVersion: row.metadataVersion + 1, ownerMetadata: patch.ownerMetadata };
            return Response.json({ success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } });
        };
        storage.getState().applySessions([session]);
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const requestOffset = homes.requests.length;
        boundary.socket.emitWithAck.mockClear();
        /** The window as the host draws it: its body, and the footer it hands to its card. */
        const openWindow = async () => {
            modalShow.mockClear();
            await act(async () => { screen.findByType(DropdownMenu).props.onSelect(SESSION_ACTION_MAKE_BOT_ID); });
            await vi.waitFor(() => expect(modalShow).toHaveBeenCalledOnce());
            const { component: Window, props } = modalShow.mock.calls[0]![0] as {
                component: React.ComponentType<import('@/modal/types').CustomModalInjectedProps>; props: Record<string, unknown>;
            };
            const onClose = vi.fn();
            function Host() {
                const [chrome, setChrome] = React.useState<import('@/modal/types').CustomModalChromeConfig | null>(null);
                return <><Window {...props} onClose={onClose} setChrome={setChrome} />{chrome?.kind === 'card' ? chrome.footer : null}</>;
            }
            const view = await renderScreen(<Host />);
            await vi.waitFor(() => expect(view.findByTestId('keep-as-bot.make')).toBeTruthy());
            return { view, onClose };
        };
        const noticeKey = `session-bot:${session.serverId}:${session.id}`;
        try {
            const first = await openWindow();
            await vi.waitFor(() => expect(first.view.getTextContent(first.view.findByTestId('keep-as-bot.stays')!)).toContain('little-kiln'));
            await first.view.pressByTestIdAsync('keep-as-bot.cancel');
            expect(first.onClose).toHaveBeenCalledOnce();
            await first.view.unmount();
            expect(writes).toEqual([]);

            const second = await openWindow();
            await second.view.pressByTestIdAsync('keep-as-bot.make');
            await vi.waitFor(() => expect(second.onClose).toHaveBeenCalledOnce());
            await second.view.unmount();
            expect(writes).toEqual([{ kind: 'bot' }]);
            expect(readPresentationNotice()).toMatchObject({ key: noticeKey, undo: { run: expect.any(Function) } });
            const changed = homes.requests.slice(requestOffset).filter(request => request.method !== 'GET').map(request => request.path);
            expect(changed.filter(path => /trigger|automation|message|pending/i.test(path))).toEqual([]);
            expect(boundary.socket.emitWithAck.mock.calls.filter(([event]) => event === 'message')).toEqual([]);
        } finally {
            retirePresentationNotice(noticeKey);
            await screen.unmount();
        }
    });

    it('opens the export sheet on this Session and its own Home from the Session menu', async () => {
        const session = storage.getState().sessions.sess_1!;
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const menu = screen.findByType(DropdownMenu);
        const item = menu.props.items.find((row: { title: string }) => row.title === t('transcriptExport.session'));
        expect(item).toBeDefined();
        await act(async () => { menu.props.onSelect(item!.id); });
        await vi.waitFor(() => expect(modalShow).toHaveBeenCalledWith(expect.objectContaining({
            props: { sessionId: session.id, serverId: homes.homes.projection!.id, initialScope: 'session' },
        })));
    });

    // REAL-USER-PASS-2 G9: Give a copy… closed the menu and showed nothing for 5–10 s while the draft was made.
    it('keeps Give a copy… open with its pending row until the template draft settles', async () => {
        const serverId = homes.homes.projection!.id;
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!,
            metadata: { machineId: MACHINE_ID, path: '/workspace', host: 'projection.local', bot: { kind: 'bot' } },
        });
        storage.setState({ sessions: { [session.id]: session } });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session}
            collaborationHeader={{ target: { serverId, sessionId: session.id } }} destinationsInMenu />);
        const giveCopy = () => (screen.findByType(DropdownMenu).props.items as ReadonlyArray<{ id: string; loading?: boolean;
            keepMenuOpen?: boolean }>).find(row => row.id === 'header.giveBotCopy');
        expect(giveCopy()?.keepMenuOpen).toBe(true);
        modalShow.mockClear();
        act(() => { screen.findByType(DropdownMenu).props.onSelect('header.giveBotCopy'); });
        expect(giveCopy()?.loading).toBe(true);
        // The person first chooses who the template belongs to; the row keeps its spinner behind that sheet.
        await vi.waitFor(() => expect(modalShow).toHaveBeenCalled());
        expect(giveCopy()?.loading).toBe(true);
        const destination = modalShow.mock.calls[0]![0] as { props: { confirm(selection: unknown): Promise<boolean> } };
        await act(async () => { await destination.props.confirm({ kind: 'artifactOwner', owner: null, label: 'Yours' }); });
        await vi.waitFor(() => expect(giveCopy()?.loading).toBeUndefined());
        await screen.unmount();
    });

    // transcript-follow-1128 round 2 (#996): the transcript's density sits directly under Show tool calls, the two
    // rows of how this transcript reads, leading the menu as its own untitled group.
    it('leads with Tool calls and the transcript density directly under it, in one display group', async () => {
        const session = storage.getState().sessions.sess_1!;
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const rows: ReadonlyArray<{ id: string; category?: string }> = screen.findByType(DropdownMenu).props.items;
        const toolCallsIndex = rows.findIndex((row) => row.id === SESSION_ACTION_TOOL_CALLS_MENU_ID);
        expect(toolCallsIndex).toBe(0);
        expect(rows[toolCallsIndex + 1]?.id).toBe(TRANSCRIPT_DENSITY_MENU_ID);
        expect(rows[toolCallsIndex + 1]?.category).toBe(rows[toolCallsIndex]?.category);
        expect(rows[toolCallsIndex]?.category).toBe(SESSION_HEADER_DISPLAY_CATEGORY);
    });

    it('offers the shared window presentation from the Session header menu', async () => {
        const session = storage.getState().sessions.sess_1!;
        const state = createWorkspaceState({ id: 'session-tab', target: { kind: 'session', params: { id: session.id } }, pinned: false, preview: false });
        const workspace = {
            active: true, state, canGoBack: false, canGoForward: false,
            desktopPresentation: { serverId: homes.homes.projection!.id, accountId: 'header-account', layoutId: 'main' },
            openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        const screen = await renderOpenMenu(<WorkspaceNavigationProvider value={workspace}>
            <SessionHeaderActionMenu sessionId={session.id} session={session} />
        </WorkspaceNavigationProvider>);
        await vi.waitFor(() => {
            expect(screen.findByType(DropdownMenu).props.items.map((item: { id: string }) => item.id)).toContain('workspace.open.window');
        });
    });

    it('updates mounted Machine controls through presence alone without replacing inventory', async () => {
        const serverId = homes.homes.projection!.id;
        const machine = storage.getState().machines[MACHINE_ID]!;
        const session = storage.getState().sessions.sess_1!;
        storage.setState({
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
        });
        publishMachineActivityForTest([machine]);
        const before = storage.getState();
        let renders = 0;
        const targets = await renderHook(() => {
            renders += 1;
            return { control: useSessionMachineControlTarget(session.id, serverId),
                state: useSessionMachineControlTargetState(session.id, serverId) };
        });
        try {
            expect(targets.getCurrent().control).toMatchObject({
                machineId: machine.id, basePath: '/workspace', confidence: 'reachable',
            });
            const mountedRenders = renders;
            const other = createMachineFixture({ id: 'unrelated-presence-machine' });
            for (let beat = 1; beat <= 5; beat += 1) {
                await act(async () => {
                    publishMachineActivity(machine, { active: true, activeAt: machine.activeAt + beat }, []);
                    publishMachineActivity(other, { active: false, activeAt: other.activeAt + beat }, []);
                });
            }
            expect(renders).toBe(mountedRenders);
            await act(async () => {
                const root = storage.getState();
                publishMachineActivity(machine, { active: false, activeAt: machine.activeAt + 6 }, []);
                expect(storage.getState()).toBe(root);
            });
            // The Home still needs the exact Machine identity to admit a wake.
            expect(targets.getCurrent()).toMatchObject({
                control: { machineId: machine.id, basePath: '/workspace', confidence: 'metadata_direct' },
                state: { status: 'ready', confidence: 'metadata_direct' },
            });
            expect(storage.getState().machines).toBe(before.machines);
            await act(async () => {
                const root = storage.getState();
                publishMachineActivity(machine, { active: true, activeAt: machine.activeAt + 7 }, []);
                expect(storage.getState()).toBe(root);
            });
            expect(targets.getCurrent().control).toMatchObject({
                machineId: machine.id, basePath: '/workspace', confidence: 'reachable',
            });
            expect(storage.getState().machines).toBe(before.machines);
        } finally { await targets.unmount(); }
    });

    it('loads the routed Session machine when the focused Home has the same Session id', async () => {
        const serverId = homes.homes.projection!.id;
        const focusedServerId = homes.homes.focused!.id;
        const machine = storage.getState().machines[MACHINE_ID]!;
        const focusedMachine = createMachineFixture({ id: 'focused-machine', activeAt: Date.now(), presenceProtocolVersion: 1 });
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!, active: false,
            metadata: { machineId: MACHINE_ID, path: '/projection', host: 'projection.local', flavor: 'codex' } });
        const focusedSession = createSessionFixture({ id: session.id, serverId: focusedServerId, active: false,
            metadata: { machineId: focusedMachine.id, path: '/focused', host: 'focused.local', flavor: 'codex' } });
        storage.setState({ sessions: { [session.id]: focusedSession }, machines: { [focusedMachine.id]: focusedMachine },
            machineListByServerId: { [serverId]: [machine], [focusedServerId]: [focusedMachine] },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id], [focusedServerId]: [session.id] },
            sessionListRowsByServerId: {
                [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) },
                [focusedServerId]: { [session.id]: buildSessionListRenderableFromSession(focusedSession) },
            } });
        publishMachineActivityForTest([machine, focusedMachine]);
        const targets = await renderHook(() => ({ bare: useSessionReachableMachineTarget(session.id),
            routed: useSessionReachableMachineTarget(session.id, serverId),
            control: useSessionMachineControlTarget(session.id, serverId) }));
        expect(targets.getCurrent()).toMatchObject({ bare: { machineId: focusedMachine.id, basePath: '/focused' },
            routed: { machineId: machine.id, basePath: '/projection' }, control: { machineId: machine.id, basePath: '/projection' } });
        await targets.unmount();
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        try {
            const reads = () => boundary.socket.emitWithAck.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.CALL);
            await vi.waitFor(() => expect(reads().length).toBeGreaterThan(0));
            expect(reads().map(([, request]) => request)).toEqual(expect.arrayContaining([
                expect.objectContaining({ method: expect.stringMatching(new RegExp(`^${MACHINE_ID}:`)) }),
            ]));
            expect(reads().map(([, request]) => request)).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ method: expect.stringMatching(new RegExp(`^${focusedMachine.id}:`)) }),
            ]));
        } finally { await screen.unmount(); }
    });

    it('opens reports for read-only offline sessions with their scoped account and no public prefill', async () => {
        const serverId = homes.homes.projection!.id;
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!,
            active: false, presence: 0, access: createSessionAccessFixture('view'),
        });
        storage.setState({ sessions: { [session.id]: session } });
        vi.mocked(router.push).mockClear();
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const dropdown = screen.findByType(DropdownMenu);
        expect(dropdown.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'header.reportIssue' })]));
        await act(async () => { dropdown.props.onSelect('header.reportIssue'); });
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith({
            pathname: '/settings/report-issue', params: { sessionId: session.id, serverId, accountId: 'header-account' },
        }));
    });

    // Moved from the legacy handoff suite: one normalized descriptor must have
    // the same admitted occurrence and omitted input through both UI arms.
    it('dispatches one normalized executeAction descriptor through both overflow and direct header arms', async () => {
        const calls: Array<{ input: unknown; defaultSessionId?: string }> = [];
        const account = await captureLazyActionAccountContext(homes.homes.projection!.id);
        try {
            externalAction = await createExternalActionAccountHttpBoundary({
                serverUrl: account.endpointUrl, serverIdentityId: account.serverIdentityId!,
                accountId: account.accountId, machineId: MACHINE_ID, installationId: 'preview-installation',
                actionId: 'action.invoke', tokenEpoch: 0,
                execute: (input, { invocation }) => {
                    calls.push({ input, defaultSessionId: invocation.defaultSessionId });
                    return { opened: true };
                },
            });
        } finally { account.dispose(); }
        const projection = createProjection(SERVER_IDENTITY_ID);
        const scopedLaunchFacts = {
            serverId: homes.homes.projection!.id, machineId: MACHINE_ID,
            generation: 7, interactionEnabled: true,
        } as const;
        const presentations = resolvePluginSessionHeaderActionPresentations({
            projection, locale: 'en', policyContext: { platform: 'web', channel: 'internal' },
            scopedLaunchFacts,
        });
        expect(presentations).toHaveLength(1);
        const session = storage.getState().sessions.sess_1!;
        const renderMenu = (placement: 'overflow' | 'direct') => <SessionHeaderActionMenu
            sessionId={session.id} session={session} pluginUiProjection={projection}
            pluginHeaderActions={presentations} pluginHeaderActionPlacement={placement}
            pluginUiScopedLaunchFacts={scopedLaunchFacts}
        />;
        const screen = await renderOpenMenu(renderMenu('overflow'));
        const dropdown = screen.findByType(DropdownMenu);
        expect(dropdown.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: MENU_ID, title: 'Preview' })]));

        const actionRequests = () => calls;
        const expectRequest = () => {
            const request = actionRequests().at(-1);
            expect(request).toMatchObject({
                defaultSessionId: session.id,
                input: {
                    expectedContributorOccurrenceId: OCCURRENCE_ID,
                    action: { pluginId: 'acme.preview', localId: 'run' },
                },
            });
            if (!request?.input || typeof request.input !== 'object') throw new Error('Missing Action transport payload');
            expect(Object.hasOwn(request.input, 'input')).toBe(false);
        };
        await act(async () => {
            dropdown.props.onSelect(MENU_ID);
            await vi.waitFor(() => expect(actionRequests()).toHaveLength(1));
        });
        await flushHookEffects();
        expectRequest();

        await screen.update(renderMenu('direct'));
        const button = screen.findHostByTestId(`session-header-plugin-action-${MENU_ID}`);
        expect(button).not.toBeNull();
        expect(button!.props.role).toBe('button');
        expect(button!.props.accessibilityLabel).toBe('Preview');
        expect(button!.props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
        await act(async () => {
            button!.props.onPress();
            await vi.waitFor(() => expect(actionRequests()).toHaveLength(2));
        });
        await flushHookEffects();
        expectRequest();
        expect(homes.requests).toEqual(expect.arrayContaining([expect.objectContaining({
            home: 'projection', accountId: 'header-account', path: '/v1/machines/read-batch',
            body: expect.objectContaining({ machineIds: expect.arrayContaining([MACHINE_ID]) }),
        })]));
        expect(homes.requests.filter(request => request.path === '/v1/actions/action.invoke')).toEqual([
            expect.objectContaining({ home: 'projection', accountId: 'header-account', method: 'POST' }),
            expect.objectContaining({ home: 'projection', accountId: 'header-account', method: 'POST' }),
        ]);
        expect(modalAlert).not.toHaveBeenCalled();
        expect(modalShow).not.toHaveBeenCalled();
    });

    it.each(['overflow', 'direct', 'page'] as const)('presents the typed Action refusal from the %s plugin header', async (placement) => {
        const home = homes.homes.projection!;
        const account = await captureLazyActionAccountContext(home.id);
        const message = 'Choose another credential';
        const code = 'credential_scope_denied';
        let issuedRequestId: string | undefined;
        try {
            externalAction = await createExternalActionAccountHttpBoundary({
                serverUrl: account.endpointUrl, serverIdentityId: account.serverIdentityId!,
                accountId: account.accountId, machineId: MACHINE_ID, installationId: 'preview-installation',
                actionId: 'action.invoke', tokenEpoch: 0,
                execute: (_input, { requestId }) => { issuedRequestId = requestId; },
                failure: () => ({ errorCode: code, error: message, effectAttempted: false }),
            });
        } finally { account.dispose(); }
        const projection = createProjection(SERVER_IDENTITY_ID);
        if (placement === 'page') {
            const pagePlacement = createPluginPagePlacementFixture({
                pluginId: 'acme.preview', localId: 'preview', title: 'Preview', targetKind: 'app',
            });
            const [page] = resolvePluginPages({ target: { kind: 'app' }, placements: [{ ...pagePlacement, headerActions: [{
                id: 'preview', title: 'Preview', command: { kind: 'executeAction', action: { pluginId: 'acme.preview', localId: 'run' } },
            }] }] });
            const screen = await renderScreen(<PluginPageHeaderActions
                actions={resolvePluginPageHeaderActions(page)} page={page!} projection={projection}
                actionAuthority={createPluginSurfaceLaunchAuthority({
                    serverId: home.id, machineId: MACHINE_ID, occurrenceId: OCCURRENCE_ID,
                })}
                openSurface={async () => ({ ok: true })}
            />);
            const button = screen.findHostByTestId('plugin-app-page-header-action:preview');
            await act(async () => { button!.props.onPress(); });
        } else {
            const scopedLaunchFacts = { serverId: home.id, machineId: MACHINE_ID, generation: 7, interactionEnabled: true } as const;
            const actions = resolvePluginSessionHeaderActionPresentations({
                projection, locale: 'en', policyContext: { platform: 'web', channel: 'internal' }, scopedLaunchFacts,
            });
            const session = storage.getState().sessions.sess_1!;
            const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session}
                pluginUiProjection={projection} pluginHeaderActions={actions} pluginHeaderActionPlacement={placement}
                pluginUiScopedLaunchFacts={scopedLaunchFacts}
            />);
            await act(async () => {
                if (placement === 'overflow') screen.findByType(DropdownMenu).props.onSelect(MENU_ID);
                else screen.findHostByTestId(`session-header-plugin-action-${MENU_ID}`)!.props.onPress();
            });
        }

        await vi.waitFor(() => expect(issuedRequestId).toBeTruthy());
        await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledWith(t('common.error'), expect.stringContaining(message), expect.any(Array)));
        expect(modalAlert).toHaveBeenCalledTimes(1);
        const buttons = vi.mocked(Modal.alert).mock.lastCall?.[2];
        const technicalDetails = buttons?.find(button => button.text === t('approvals.technicalDetails'));
        expect(technicalDetails).toBeDefined();
        technicalDetails?.onPress?.();
        expect(modalAlert.mock.calls.at(-1)?.[1]).toContain(`${t('common.error')}: ${code}`);
        expect(modalAlert.mock.calls.at(-1)?.[1]).toContain(`${t('approvals.failureTechnicalLabels.requestId')}: ${issuedRequestId}`);
        expect(modalAlert.mock.calls.at(-1)?.[1]).toContain(`${t('approvals.failureTechnicalLabels.effectAttempted')}: false`);
    });

    it('opens the Native chooser for a retained FX Session after the header menu closes', async () => {
        const presented = createSessionFixture({ ...storage.getState().sessions.sess_1!, active: false, metadata: null });
        const retained = createSessionFixture({ ...presented, metadata: {
            machineId: MACHINE_ID, flavor: 'fx', host: 'projection.local', path: '/workspace',
        } });
        const projectionMethod = `${MACHINE_ID}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`;
        const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1,
            projection: { v: 2, generation: 1, agentsById: {
                fx: { id: 'fx', title: 'FX', isBuiltIn: true,
                    identity: { pluginId: 'happier.agent.fx', localId: 'fx' },
                    capabilities: { sessions: { open: ['create', 'resume', 'fork'], delivery: ['newTurn'], cancel: true } },
                },
            } },
        });
        boundary.socket.emitWithAck.mockImplementation(async (event, payload) => {
            if (event === SOCKET_RPC_EVENTS.CALL && (payload as { method?: string }).method === projectionMethod) {
                return { ok: true, result: projection };
            }
            return { ok: true, result: { ok: true, result: { opened: true } } };
        });
        storage.setState({ sessions: { [retained.id]: retained } });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={presented.id} session={presented} />);
        const dropdown = screen.findByType(DropdownMenu);
        const forkId = 'session.fork';
        await act(async () => vi.waitFor(() => {
            expect(readDaemonMergedProjectionSummary({ machineId: MACHINE_ID, serverId: retained.serverId }).current).toBe(true);
        }));
        await vi.waitFor(() => expect(dropdown.props.items).toContainEqual(expect.objectContaining({ id: forkId })));

        // DropdownMenu closes the controlled popover before dispatching its captured selection.
        const select: DropdownMenuProps['onSelect'] = dropdown.props.onSelect;
        await act(async () => { dropdown.props.onOpenChange(false); });
        expect(dropdown.props.open).toBe(false);
        await act(async () => { select(forkId); });
        await vi.waitFor(() => expect(modalShow).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'session-fork-strategy-modal' }),
            props: expect.objectContaining({
                availability: expect.objectContaining({ native: true, nativeUnavailableReason: null }),
                request: expect.objectContaining({ parentSessionId: retained.id, serverId: retained.serverId, machineId: MACHINE_ID,
                    forkPoint: { type: 'latest' } }),
            }),
        })));
    });

    it('offers Native Fork in the header, Session Info and transcript after a computer replacement', async () => {
        const { SessionInfoBody } = await import('@/components/sessions/info/SessionInfoBody');
        const { SessionItem } = await import('@/components/sessions/shell/SessionItem');
        const { createModelBackedSessionItemTestComponent } = await import('@/components/sessions/shell/sessionItemRowViewModelTestFixture');
        const ModelBackedSessionItem = createModelBackedSessionItemTestComponent(SessionItem);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { useTranscriptSessionCommon } = await import('@/components/sessions/transcript/transcriptSessionCommon');
        const { canForkConversation } = await import('@/sync/domains/sessionFork/forkUiSupport');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const home = homes.homes.projection!;
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const binding = await resolveServerCredentialAccountScope(home.id);
        if (binding.kind !== 'bound') throw new Error(`Session Home credentials: ${binding.kind}`);
        const scope = binding.scope;
        const credentials = (await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!;
        const replaced = createHydratedPlainMachineFixture({ id: 'replaced-machine', accountId: scope.accountId,
            machine: { active: false, replacedByMachineId: MACHINE_ID } });
        const successor = createHydratedPlainMachineFixture({ id: MACHINE_ID, accountId: scope.accountId,
            machine: storage.getState().machines[MACHINE_ID] });
        await publishMachineInventoryForTest(scope, [replaced, successor]);
        const presented = createSessionFixture({ ...storage.getState().sessions.sess_1!, active: false, metadata: null });
        const retained = createSessionFixture({ ...presented, access: createSessionAccessFixture(), metadata: {
            machineId: replaced.id, flavor: 'fx', host: 'projection.local', path: '/workspace',
        } });
        const projectionMethod = `${MACHINE_ID}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`;
        const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1,
            projection: { v: 2, generation: 1, agentsById: {
                fx: { id: 'fx', title: 'FX', isBuiltIn: true,
                    identity: { pluginId: 'happier.agent.fx', localId: 'fx' },
                    capabilities: { sessions: { open: ['create', 'resume', 'fork'], delivery: ['newTurn'], cancel: true } },
                },
            } },
        });
        boundary.socket.emitWithAck.mockImplementation(async (event, payload) => {
            if (event === SOCKET_RPC_EVENTS.CALL && (payload as { method?: string }).method === projectionMethod) {
                return { ok: true, result: projection };
            }
            return { ok: true, result: { ok: true, result: { opened: true } } };
        });
        storage.setState({ sessions: { [retained.id]: retained } });
        const target = await renderHook(() => useSessionReachableMachineTarget(retained.id, home.id));
        try {
            expect(target.getCurrent()).toMatchObject({ machineId: MACHINE_ID });
        } finally {
            await target.unmount();
        }
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={retained.id} session={retained} />);
        const dropdown = screen.findByType(DropdownMenu);
        const forkId = 'session.fork';
        await act(async () => vi.waitFor(() => {
            expect(readDaemonMergedProjectionSummary({ machineId: MACHINE_ID, serverId: retained.serverId }).current).toBe(true);
        }));
        await vi.waitFor(() => expect(dropdown.props.items).toContainEqual(expect.objectContaining({ id: forkId })));

        await act(async () => { dropdown.props.onSelect(forkId); });
        const expectNativeFork = () => expect(modalShow).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'session-fork-strategy-modal' }),
            props: expect.objectContaining({
                availability: expect.objectContaining({ native: true, nativeUnavailableReason: null }),
                request: expect.objectContaining({ parentSessionId: retained.id, serverId: retained.serverId, machineId: MACHINE_ID,
                    forkPoint: { type: 'latest' } }),
            }),
        }));
        await vi.waitFor(expectNativeFork);
        await screen.unmount();
        modalShow.mockClear();

        const row = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <ModelBackedSessionItem session={retained} serverId={home.id} selected={false} compact={false}
                forkActionContext={{ settings: {}, replayEnabled: false, executionRunsEnabled: false }} />
        </InjectedAuthProvider>);
        try {
            const hoverTarget = row.root.findAll(node => typeof node.props.onPointerEnter === 'function')[0]!;
            await act(async () => { hoverTarget.props.onPointerEnter(); });
            await row.pressByTestIdAsync('session-item-more-menu');
            await vi.waitFor(() => expect(row.findHostByTestId('dropdown-option-session_fork')).toBeTruthy());
            await row.pressByTestIdAsync('dropdown-option-session_fork');
            await vi.waitFor(expectNativeFork);
        } finally {
            await row.unmount();
        }
        modalShow.mockClear();

        const info = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <SessionInfoBody address={{ sessionId: retained.id, serverId: home.id }}
                    presentation="route" onRequestClose={() => {}} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(info.findByTestId('session-info-fork-session')).toBeTruthy());
            await info.pressByTestIdAsync('session-info-fork-session');
            await vi.waitFor(expectNativeFork);
        } finally {
            await info.unmount();
        }

        const transcript = await renderHook(() => useTranscriptSessionCommon().fork, {
            wrapper: ({ children }) => (
                <AppSessionTranscriptSourceProvider sessionId={retained.id} serverId={home.id}>
                    {children}
                </AppSessionTranscriptSourceProvider>
            ),
        });
        try {
            await vi.waitFor(() => {
                const fork = transcript.getCurrent();
                expect(canForkConversation({ session: retained, byRecap: fork.byRecap,
                    replayEnabled: false, agentSwitchingEnabled: false, currentAgentCapabilities: fork.currentAgentCapabilities })).toBe(true);
            });
        } finally {
            await transcript.unmount();
        }
    });

    it.each(['own', "somebody else's"] as const)('opens the "Hand off a task" form for a Session on %s Machine', async (machine) => {
        // A runner on somebody else's Machine can't add its Agent to the private facts the person's App wrote at birth.
        const owner = createSessionOwnerMetadataV1({ metadata: {
            ...buildScopedSessionBirthMetadata(MACHINE_ID, { directory: { kind: 'path', path: '/workspace' } }),
            ...(machine === 'own' ? { runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {} } } : {}),
        } });
        if (!owner.ok) throw new Error('birth facts were refused');
        const sharedMetadata = StoredSessionSharedMetadataV1Schema.parse({ v: 1, agentPresentation: { agentId: 'opencode' } });
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const session = createSessionFixture({ id: 'sess_1', serverId: lifetime.scope.serverId, active: true, metadataLayoutVersion: 1,
            metadata: MetadataSchema.parse(sharedMetadata),
            ownerMetadataView: MetadataSchema.parse(projectAdmittedSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata })) });
        storage.setState({ sessions: { [session.id]: session } });
        await ensureSessionDraftRepositoryHydrated(lifetime.scope);
        const pane: { current: ReturnType<typeof useAppPaneScope> | null } = { current: null };
        function PaneProbe() {
            pane.current = useAppPaneScope(createSessionPaneScopeId(session.id, lifetime.scope.serverId, null));
            return null;
        }
        const screen = await renderOpenMenu(<AppPaneProvider><PaneProbe />
            <SessionHeaderActionMenu sessionId={session.id} session={session} actionAccountLifetime={lifetime} />
        </AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByType(DropdownMenu).props.items)
            .toContainEqual(expect.objectContaining({ id: 'subagents.delegate.start' })));
        await act(async () => { screen.findByType(DropdownMenu).props.onSelect('subagents.delegate.start'); });
        await flushHookEffects();
        const details = pane.current?.scopeState?.details;
        expect(details?.tabs.find(tab => tab.key === details.activeTabKey)?.resource)
            .toEqual({ kind: 'executionRunLauncher', intent: 'delegate' });
        await screen.unmount();
    });

    it.each([
        { kind: 'ephemeral_session_runner', revokedAt: null, offersStop: true },
        { kind: 'ephemeral_session_runner', revokedAt: 123, offersStop: false },
        { kind: 'persistent', revokedAt: null, offersStop: false },
    ] as const)('presents Stop after presence expiry only for a temporary computer with access ($kind, $revokedAt)', async ({ kind, revokedAt, offersStop }) => {
        const session = createSessionFixture({
            ...storage.getState().sessions.sess_1!, active: false, activeAt: Date.now() - 300_000,
        });
        const machine = createMachineFixture({ id: MACHINE_ID, kind, revokedAt, active: false, activeAt: session.activeAt });
        storage.setState({
            sessions: { [session.id]: session },
            machines: { [machine.id]: machine },
            machineListByServerId: { [session.serverId!]: [machine] },
        });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        try {
            const stop = () => screen.findByType(DropdownMenu).props.items.find((item: { id: string }) => item.id === SESSION_ACTION_STOP_ID);
            if (offersStop) {
                expect(stop()).toMatchObject({ id: SESSION_ACTION_STOP_ID });
                expect(stop().disabled).not.toBe(true);
                await act(async () => {
                    storage.getState().applyMachines([{ ...machine, revokedAt: Date.now() }], false, { sourceServerId: session.serverId });
                });
            }
            expect(stop()).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the open Stop control available as streaming Session facts advance', async () => {
        await withPopoverWebGlobals(async () => {
            let session = createSessionFixture({
                ...storage.getState().sessions.sess_1!, active: true, thinking: true,
            });
            storage.setState({ sessions: { [session.id]: session } });
            const screen = await renderScreen(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
            try {
                const trigger = screen.findByTestId('session-header-action-menu-trigger');
                expect(trigger).not.toBeNull();
                await act(async () => {
                    trigger!.props.onClick({ stopPropagation() {} });
                });
                await flushHookEffects({ frames: 1 });
                expect(screen.findByType(DropdownMenu).props.open).toBe(true);

                const dropdown = screen.findByType(DropdownMenu);
                const stop = () => screen.findByType(DropdownMenu).props.items.find((item: { id: string }) => item.id === SESSION_ACTION_STOP_ID);
                expect(stop()).toMatchObject({ id: SESSION_ACTION_STOP_ID });
                expect(stop().disabled).not.toBe(true);
                for (let seq = 2; seq <= 4; seq++) {
                    session = { ...session, seq, thinkingAt: seq, updatedAt: seq };
                    await act(async () => { storage.setState({ sessions: { [session.id]: session } }); });
                    await screen.update(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
                    expect(screen.findByType(DropdownMenu)).toBe(dropdown);
                    expect(dropdown.props.open).toBe(true);
                    expect(stop().disabled).not.toBe(true);
                }
            } finally {
                await screen.unmount();
            }
        });
    });

    it('offers both read actions in the header as compact linked progress changes', async () => {
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!, seq: 0,
            lastViewedSessionSeq: 0, access: createSessionAccessFixture('owner'), metadataLayoutVersion: 1,
            metadata: null, ownerMetadataView: null,
        });
        const serverId = homes.homes.projection!.id;
        const row = buildSessionListRenderableFromSession(session);
        const publishProgress = (viewedProgressToken: string) => {
            storage.setState({
                sessionListRowsByServerId: { [serverId]: { [session.id]: { ...row, metadata: { ...row.metadata,
                    path: '/workspace',
                    externalSessionV1: { v: 1, agentId: 'test-agent', machineId: MACHINE_ID,
                        remoteSessionId: 'linked-session', source: { kind: 'test-source' } },
                    externalSessionAttentionV1: { v: 1, observedProgressToken: '2:message', viewedProgressToken },
                } } } },
            });
        };
        storage.setState({ sessions: { [session.id]: session } });
        publishProgress('1:message');
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const readActions = () => (screen.findByType(DropdownMenu).props.items as readonly { id: string }[])
            .map(({ id }) => id).filter(id => id === SESSION_ACTION_MARK_READ_ID || id === SESSION_ACTION_MARK_UNREAD_ID);
        expect(readActions()).toEqual([SESSION_ACTION_MARK_READ_ID]);
        await act(async () => { publishProgress('2:message'); });
        expect(readActions()).toEqual([SESSION_ACTION_MARK_UNREAD_ID]);
        await screen.unmount();
    });

    it('keeps the header uncommitted for text-only revisions and refreshes real read and action facts', async () => {
        const session = createSessionFixture({
            ...storage.getState().sessions.sess_1!, active: true,
            seq: 1, lastViewedSessionSeq: 1, latestTurnStatus: 'in_progress', latestReadyEventSeq: null,
        });
        const chunk = (text: string, seq = 1, updatedAtMs = seq): NormalizedMessage => ({
            id: `answer-${seq}`, localId: `answer-${seq}`, createdAt: seq, seq,
            role: 'agent', isSidechain: false,
            content: [{ type: 'text', text, uuid: `answer-${seq}`, parentUUID: null }],
            meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant',
                segmentLocalId: `answer-${seq}`, segmentState: 'streaming', startedAtMs: seq, updatedAtMs } },
        });
        storage.getState().applySessions([session]);
        storage.getState().applyMessages(session.id, [chunk('Starting answer')]);
        storage.getState().applyMessagesLoaded(session.id);
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="header" onRender={() => { commits += 1; }}>
            <SessionHeaderActionMenu sessionId={session.id} session={session} />
        </React.Profiler>);
        await flushHookEffects({ cycles: 5, turns: 2 });
        // Each check is what a person sees when they open the ⋯: open, read the rows, close.
        const hasAction = async (id: string) => {
            await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
            await flushHookEffects();
            const present = screen.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === id);
            await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(false); });
            return present;
        };
        const initialVersion = storage.getState().sessionMessages[session.id]!.messagesVersion;
        commits = 0;
        for (let index = 0; index < 5; index += 1) {
            await act(async () => { storage.getState().applyMessages(session.id, [chunk(`Streaming text ${index}`, 1, index + 2)]); });
        }
        expect(storage.getState().sessionMessages[session.id]!.messagesVersion).toBe(initialVersion + 5);
        expect(commits).toBe(0);
        expect(await hasAction(SESSION_ACTION_MARK_UNREAD_ID)).toBe(true);

        // Shut again (its rows stay mounted after the first open): a real read change commits.
        commits = 0;
        await act(async () => { storage.getState().applyMessages(session.id, [chunk('A genuinely new unread answer', 2)]); });
        expect(commits).toBeGreaterThan(0);
        expect(await hasAction(SESSION_ACTION_MARK_READ_ID)).toBe(true);
        await act(async () => { storage.getState().applySessions([{ ...session, seq: 2, lastViewedSessionSeq: 2 }]); });
        expect(await hasAction(SESSION_ACTION_MARK_UNREAD_ID)).toBe(true);
        expect(await hasAction(SESSION_ACTION_MARK_READ_ID)).toBe(false);

        expect(await hasAction(SESSION_ACTION_STOP_ID)).toBe(true);
        await act(async () => { storage.getState().applySessions([{ ...session, seq: 2, lastViewedSessionSeq: 2,
            access: { ...session.access!, capabilities: { ...session.access!.capabilities, stopSession: false } },
        }]); });
        expect(await hasAction(SESSION_ACTION_STOP_ID)).toBe(false);

        await act(async () => { storage.getState().applyMessages(session.id, [chunk('Another unread answer', 3)]); });
        expect(await hasAction(SESSION_ACTION_MARK_READ_ID)).toBe(true);
        // The Home's cursor has advanced again by invocation time; the Action
        // must use that fresh result rather than sending the rendered cursor.
        readStateReply = () => Response.json({ success: true, ...SessionReadStateSetResultV1Schema.parse({
            state: 'read', lastViewedSessionSeq: 4, didChange: true,
        }) });
        await act(async () => {
            screen.findByType(DropdownMenu).props.onSelect(SESSION_ACTION_MARK_READ_ID);
            await vi.waitFor(() => expect(homes.requests.filter(request => request.method === 'POST'
                && request.path === '/v2/sessions/sess_1/read-state')).toHaveLength(1));
            await vi.waitFor(() => expect(storage.getState().sessionListRowsByServerId[homes.homes.projection!.id]?.[session.id]?.lastViewedSessionSeq).toBe(4));
        });
        await flushHookEffects();
        expect(homes.requests.find(request => request.method === 'POST'
            && request.path === '/v2/sessions/sess_1/read-state')).toMatchObject({
            home: 'projection', accountId: 'header-account', body: { state: 'read' },
        });
        expect(storage.getState().sessionListRowsByServerId[homes.homes.projection!.id]?.[session.id]?.lastViewedSessionSeq).toBe(4);
        expect(await hasAction(SESSION_ACTION_MARK_UNREAD_ID)).toBe(true);
        expect(await hasAction(SESSION_ACTION_MARK_READ_ID)).toBe(false);
    });

    it('keeps the closed header uncommitted while a streaming turn rewrites its Session row', async () => {
        const session = createSessionFixture({
            ...storage.getState().sessions.sess_1!, active: true, thinking: true, seq: 1, lastViewedSessionSeq: 1,
        });
        storage.getState().applySessions([session]);
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="header" onRender={() => { commits += 1; }}>
            <SessionHeaderActionMenu sessionId={session.id} session={session} />
        </React.Profiler>);
        await flushHookEffects({ cycles: 5, turns: 2 });
        const hasAction = (id: string) => screen.findByType(DropdownMenu).props.items
            .some((item: { id: string }) => item.id === id);
        expect(storage.getState().sessionListRowsByServerId[homes.homes.projection!.id]?.[session.id]).toBeDefined();
        commits = 0;
        // Each streamed checkpoint advances the row's activity facts without changing any Action.
        for (let index = 2; index <= 6; index += 1) {
            await act(async () => {
                storage.getState().applySessions([{ ...session, thinking: index % 2 === 0, thinkingAt: index, activeAt: index, updatedAt: index }]);
            });
        }
        expect(commits).toBe(0);
        await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
        await flushHookEffects();
        expect(hasAction(SESSION_ACTION_STOP_ID)).toBe(true);
        await act(async () => { storage.getState().applySessions([{ ...session, updatedAt: 7,
            access: { ...session.access!, capabilities: { ...session.access!.capabilities, stopSession: false } },
        }]); });
        expect(hasAction(SESSION_ACTION_STOP_ID)).toBe(false);
        await screen.unmount();
    });

    it('builds demanded menu rows without scanning the full Action catalog', async () => {
        const inspector = new InspectorSession();
        inspector.connect();
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
            const session = storage.getState().sessions.sess_1!;
            const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
            expect(screen.findByType(DropdownMenu).props.items.map((row: { id: string }) => row.id)).toContain('session.compact');
            const coverage = await inspector.post('Profiler.takePreciseCoverage');
            const scans = (result: typeof coverage) => result.result
                .filter(script => script.url.includes('/actions/actionSpecs.'))
                .flatMap(script => script.functions)
                .filter(fn => fn.functionName === 'listActionSpecs')
                .reduce((sum, fn) => sum + (fn.ranges[0]?.count ?? 0), 0);
            const fullCatalogScans = scans(coverage);
            // Prove the V8 detector observes a real catalog scan; no internal owner is mocked.
            expect(listActionSpecs().length).toBeGreaterThan(0);
            const control = await inspector.post('Profiler.takePreciseCoverage');
            expect(scans(control)).toBeGreaterThan(0);
            await screen.unmount();
            console.info('SESSION_MENU_CATALOG_COST', { fullCatalogScans });
            expect(fullCatalogScans).toBe(0);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            inspector.disconnect();
        }
    });

    it('builds and follows no menu rows until the shut menu is first opened', async () => {
        const session = createSessionFixture({ ...storage.getState().sessions.sess_1!, active: true, seq: 1, lastViewedSessionSeq: 1 });
        storage.getState().applySessions([session]);
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="header" onRender={() => { commits += 1; }}>
            <SessionHeaderActionMenu sessionId={session.id} session={session} />
        </React.Profiler>);
        await flushHookEffects({ cycles: 5, turns: 2 });
        commits = 0;
        // Facts that only rows read: the row's Stop capability and the tool-call display setting.
        await act(async () => { storage.getState().applySessions([{ ...session, updatedAt: 2,
            access: { ...session.access!, capabilities: { ...session.access!.capabilities, stopSession: false } },
        }]); });
        await act(async () => { storage.getState().applySettingsLocal({ transcriptToolCalls: storage.getState().settings.transcriptToolCalls === 'hidden' ? 'shown' : 'hidden' }); });
        await flushHookEffects();
        expect({ commits, rows: screen.findByType(DropdownMenu).props.items.length }).toEqual({ commits: 0, rows: 0 });

        await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
        await flushHookEffects();
        const ids = () => screen.findByType(DropdownMenu).props.items.map((item: { id: string }) => item.id);
        expect(ids()).toEqual(expect.arrayContaining(['header.findChat', 'header.reportIssue']));
        expect(ids()).not.toContain(SESSION_ACTION_STOP_ID);
        await screen.unmount();
    });

    it('does not infer a global voice conversation from a local binding alone', async () => {
        const voice = {
            providerId: 'local_conversation',
            ui: { scopeDefault: 'global', surfaceLocation: 'auto', activityFeedEnabled: false },
            providers: {
                local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent',
                    agent: { backend: 'daemon', stayInVoiceHome: false, teleportEnabled: true },
                } },
            },
        };
        const carrierHome = homes.homes.focused!.id;
        const carrier = createSessionFixture({
            id: 'carrier-s1', serverId: carrierHome, active: false, updatedAt: 1,
            metadata: { path: '/voice', host: 'focused.local', systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
        });
        const session = {
            ...storage.getState().sessions.sess_1!,
            metadata: { path: '/workspace', host: 'projection.local' },
        };
        // Keep the Home's bootstrap echo consistent with the locally selected Voice settings.
        homes.replaceAccountSettings('focused', { settings: { voice }, version: 2 });
        storage.getState().applySettingsLocal({ voice: settingsParse({ voice }).voice });
        storage.setState({ sessions: { [session.id]: session, [carrier.id]: carrier } });
        // A live per-Session binding is not the global control identity, and
        // an inactive carrier is not an active reusable Voice system session.
        voiceSessionBindingStore.getState().bind({
            adapterId: 'local_conversation', controlSessionId: session.id,
            conversationSessionId: carrier.id,
            conversationSessionAddress: { serverId: carrierHome, sessionId: carrier.id },
            transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: session.serverId!, sessionId: session.id }, updatedAt: 1,
        });
        const screen = await renderOpenMenu(<SessionHeaderActionMenu sessionId={session.id} session={session} />);
        const teleportItem = () => screen.findByType(DropdownMenu).props.items.find((item: { id: string }) => item.id === 'voice.teleport');
        expect(teleportItem()).toBeUndefined();

        // A reusable carrier alone is not the retained global conversation.
        await act(async () => {
            storage.setState({ sessions: { [session.id]: session, [carrier.id]: { ...carrier, active: true } } });
        });
        await flushHookEffects();
        expect(teleportItem()).toBeUndefined();
        // The exact retained global admission owns teleport discoverability.
        await act(async () => {
            voiceSessionBindingStore.getState().bind({
                adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                conversationSessionId: carrier.id,
                conversationSessionAddress: { serverId: carrierHome, sessionId: carrier.id },
                transcriptMode: 'synthetic',
                targetSessionAddress: { serverId: session.serverId!, sessionId: session.id }, updatedAt: 2,
            });
        });
        await flushHookEffects();
        expect(teleportItem()).toBeDefined();
        // Connection restoration may publish presence; merely discovering the
        // Voice action must not dispatch an RPC to the Agent.
        expect(boundary.socket.emitWithAck.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.CALL)).toEqual([]);
    });
});
