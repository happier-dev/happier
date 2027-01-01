import type { AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { buildTaskResourceChangeEntityIdV1, TaskResourceV1Schema, TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import {
    normalizePluginAccountCollectionContractsV1,
    PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1,
    PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
    PluginCollectionContractReadRequestV1Schema,
    PluginCollectionQueryRequestV1Schema,
    PluginCollectionQueryResultV1Schema,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { buildTodoSessionLinkKeyV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { answerSourceDeclaredAccountPluginForHome } from '@/dev/testkit/harness/portableAccountPlugin';
import { createDeferred, createMachineFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { PluginProjectionV2Schema, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_WORK_EVENT_LOCAL_ID_PREFIX, SESSION_WORK_EVENT_SIDECAR_KEY } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { SessionRolesV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import type { Message } from '@happier-dev/session-core/messages';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';

const packaged = vi.hoisted(() => ({ artifacts: [] as unknown[], declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(), reads: 0 }));
const daemon = vi.hoisted(() => ({ projection: null as PluginProjectionV2 | null }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: daemon.projection };
        }
        throw new Error(`Unexpected Triage fixture RPC: ${method}`);
    });
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: packaged.artifacts,
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: packaged.declarations,
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `https://app-assets.test/${asset}`, downloadAsync: async () => {},
}) } }));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
afterEach(async () => { await standardCleanup(); await homes.reset(); });

it.each([
    { name: 'reads linked and assigned Work Tasks together, including after reopen (same Machine version)', versionSkew: false, filterCrew: false },
    { name: 'reads linked and assigned Work Tasks together, including after reopen (different Machine version)', versionSkew: true, filterCrew: false },
    { name: 'filters a Crew out of the Work List while keeping saved Tasks and their selection', versionSkew: false, filterCrew: true },
])('$name', async ({ versionSkew, filterCrew }) => {
    const { prepareAuthenticationInventory } = await import('@/dev/testkit/fixtures/connectedAccountAuthentication');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } =
        await import('../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const workItems = PLUGIN_MANIFEST.contributes.workItems[0]!;
    const accountAction = PLUGIN_MANIFEST.contributes.actions.find(action => action.execution.target === 'account')!;
    if (accountAction.execution.target !== 'account') throw new Error('Expected Triage Account runtime');
    const projectPath = 'packages/plugins/triage';
    const packageName = '@happier-dev/plugins-triage';
    await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target: workItems.client,
        projectPath, entryPath: `${projectPath}/src/ui/list/entryDragDrop.ts`, packageName,
        additionalArtifacts: [{ target: accountAction.execution.account, entryPath: `${projectPath}/src/accountRuntime.ts` }] });
    const graphs = packaged.artifacts.map(value => PluginUiArtifactsManifestEntryV2Schema.parse(
        (value as { artifactGraph: unknown }).artifactGraph));
    const declaration = await projectBundledPluginUiDeclaration({ packageName, packageVersion: PLUGIN_MANIFEST.version,
        manifest: PLUGIN_MANIFEST, artifactGraphs: graphs });
    if (!declaration) throw new Error('Expected Triage package declaration');
    const firstPaint = await projectBundledPluginUiFirstPaintDeclaration(declaration);
    const { readBundledPluginUiDeclarationAsset } =
        await import('@/sync/domains/plugins/availability/bundledPluginUiArtifactAssetReader');
    const declarationAsset = packaged.files.size + 1;
    packaged.files.set(declarationAsset, new TextEncoder().encode(JSON.stringify(declaration)));
    packaged.declarations.splice(0, 1, { ...firstPaint, loadDeclaration: () => readBundledPluginUiDeclarationAsset(declarationAsset) });

    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { AppShellPluginUiProjectionProvider, useAppShellPluginUiProjection } =
        await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { SessionSurfacePresenceProvider } = await import('../sessionSurfacePresence');
    const { SessionViewLiveStatusPaneHeader } = await import('./SessionViewLiveStatusPaneHeader');
    const { resolveSessionViewHeaderProps } = await import('./resolveSessionViewHeaderProps');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { resolvePluginUiClientWorkItemsRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { usePluginUiProjectionCurrentness } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');

    await loadSyncSingletonForTests();
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const restorePopover = withPopoverWebGlobals();
    const serverUrl = 'https://header-task.test';
    const accountId = 'header-account';
    const sessionOwnerAccountId = 'session-owner';
    const sessionId = 'wait-question-session';
    const taskId = 'linked-task';
    const title = 'Check the linked task';
    const serverIdentityId = 'srv_header_task';
    const serverId = await homes.addHome({ name: 'Header Home', serverUrl, accountId, currentAccount: true, serverIdentityId });
    const machineId = 'linked-session-machine';
    const machineVersion = '2.0.0';
    const sourceCustody = { kind: 'development', registeredRootId: '/fixture/triage' } as const;
    const machine = versionSkew ? createMachineFixture({
        id: machineId, active: true, activeAt: Date.now(), daemonStateVersion: 1,
    }) : null;
    const sourceId = `${PLUGIN_MANIFEST.id}/${workItems.id}`;
    daemon.projection = machine ? PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [PLUGIN_MANIFEST.id]: { id: PLUGIN_MANIFEST.id, displayName: 'Triage',
            version: machineVersion, enabled: true, occurrenceId: 'triage-machine', sourceCustody,
            source: { kind: 'localPath', locator: '/fixture/triage' },
            executionOrigin: { serverIdentityId, sourceRef: { machineId, pluginId: PLUGIN_MANIFEST.id, sourceCustody } },
        } }, familiesById: { workItems: { family: 'workItems', entriesById: { [sourceId]: {
            id: sourceId, pluginId: PLUGIN_MANIFEST.id, pluginVersion: machineVersion,
            occurrenceId: 'triage-machine', definition: workItems,
        } } } },
    }) : null;
    if (machine) homes.answer(serverId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: machineId, accountId, machine })] });
    const intentsReady = createDeferred<void>();
    const intentsRoute = `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`;
    answerSourceDeclaredAccountPluginForHome({
        answer(id, route, response) {
            if (!machine || route !== intentsRoute) {
                homes.answer(id, route, response);
                return;
            }
            homes.answer(id, route, { ...response, async select(input, request) {
                // A retained Machine catalog can be available before the Account's release read.
                await intentsReady.promise;
                return response.select?.(input, request);
            } });
        },
    }, serverId, PLUGIN_MANIFEST.id);
    // The fixture Home has no imported corpus rows. The real Triage reader still
    // lists native Tasks and their links through the host's Account Actions.
    const contracts = normalizePluginAccountCollectionContractsV1({
        pluginId: PLUGIN_MANIFEST.id, contributions: PLUGIN_MANIFEST.contributes.accountCollections,
    });
    homes.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, {
        select(input) {
            const { ref } = PluginCollectionContractReadRequestV1Schema.parse(input);
            const contract = contracts.find(candidate => candidate.collectionId === ref.collectionId
                && candidate.contractDigest === ref.contractDigest && candidate.schemaVersion === ref.schemaVersion);
            return contract && ref.pluginId === PLUGIN_MANIFEST.id
                ? { body: { access: 'writable', contract } } : { status: 404 };
        },
    });
    homes.answer(serverId, `POST ${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`, {
        select(input) {
            PluginCollectionQueryRequestV1Schema.parse(input);
            return { body: PluginCollectionQueryResultV1Schema.parse({ rows: [], changeCursor: 0 }) };
        },
    });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } }, features: {
        machines: { enabled: true },
        sessions: { enabled: true, filteredListing: { enabled: true } },
        encryption: { plaintextStorage: { enabled: true } },
        plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } },
    } });
    const emptySessionPage = { sessions: [], hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null };
    homes.answer(serverId, 'GET /v2/sessions', { body: emptySessionPage });
    homes.answer(serverId, 'GET /v1/sessions', { body: emptySessionPage });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const fetchHome = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname !== 'app-assets.test') return fetchHome(input, init);
        const bytes = packaged.files.get(Number(url.pathname.slice(1)));
        packaged.reads += 1;
        return Promise.resolve(bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 }));
    });
    try {
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        if (!credentials) throw new Error('Expected fixture Home credentials');
        await restoreConnectionToActiveServer(credentials);
        const refreshAvailability = getSyncSingleton().refreshPluginAccountAvailability();
        if (!machine) await refreshAvailability;
        const account = captureActiveServerAccountScopeLifetime();
        if (!account) throw new Error('Expected active fixture Account');
        if (machine) {
            const { storage } = await import('@/sync/domains/state/storageStore');
            storage.setState({ endpointStatus: 'online' });
            await publishMachineInventoryForTest(account.scope, [machine]);
            let catalog: ReturnType<typeof usePluginUiProjectionCurrentness> | undefined;
            function LoadMachineCatalog() { catalog = usePluginUiProjectionCurrentness({ machineId, serverId }); return null; }
            const warm = await renderScreen(<LoadMachineCatalog />);
            try {
                await vi.waitFor(() => {
                    expect(catalog?.phase, catalog?.unavailableReasonCode).toBe('current');
                    expect(catalog?.pluginUiProjection?.installedPackagesById[PLUGIN_MANIFEST.id]?.version).toBe(machineVersion);
                });
            } finally { await warm.unmount(); }
        }
        const { storage } = await import('@/sync/domains/state/storage');
        const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
        const { SessionWorkSourcesProvider, useSessionWorkSourcesOwner } =
            await import('@/components/sessions/work/sessionWorkSources');
        const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
        const helperA = 'helper-a';
        const helperB = 'helper-b';
        const hiddenTaskId = 'loses-access';
        const hiddenTitle = 'Unavailable after reopening';
        const assignedTitle = 'Ship the result';
        const pushedTitle = 'Ship the reviewed result';
        let hasHiddenTaskAccess = true;
        let assignedToHelper = false;
        let currentAssignedTitle = assignedTitle;
        const task = (id: string, title: string, linkedTo: string | undefined, assignment?: Pick<
            import('@happier-dev/protocol/todos/todoSessionLinkV1').TodoItemV1, 'state' | 'assignee' | 'attemptBinding' | 'claimedAt' | 'blockedBy'
        >) => {
            const destination = linkedTo === undefined ? undefined : { ...account.scope, sessionId: linkedTo };
            return TaskResourceV1Schema.parse({ ownerAccountId: accountId, taskId: id, access: 'owner',
                encryptionMode: 'plain', encryptedDataKey: null, version: 1, content: { t: 'plain', v: {
                    id, title, done: false, createdAt: 1, updatedAt: 1,
                    ...(destination ? { linkedSessions: { [buildTodoSessionLinkKeyV1(destination)]: { title, linkedAt: 1, session: destination } } } : {}),
                    ...assignment,
                } },
            });
        };
        let taskFailure: Promise<void> | null = null;
        let archiveFails = false;
        let archiveReads = 0;
        homes.answer(serverId, 'POST /v2/sessions/query', { select(input) {
            const query = SessionListQueryV1Schema.parse(input);
            if (query.storage === 'archived' && query.underSessionId === sessionId) {
                archiveReads += 1;
                if (archiveFails) return { body: {}, status: 503 };
            }
            return { body: emptySessionPage };
        } });
        homes.answer(serverId, 'GET /v1/tasks', { async select() {
            if (taskFailure) {
                await taskFailure;
                return { body: {}, status: 503 };
            }
            return { body: TaskResourcesListResponseV1Schema.parse({
            tasks: [
                task(taskId, title, sessionId, { state: 'started', attemptBinding: { sessionId: helperA }, claimedAt: 2,
                    blockedBy: [hiddenTaskId] }),
                task('assigned-task', currentAssignedTitle, undefined, { state: 'ready_for_review',
                    ...(assignedToHelper ? { assignee: { kind: 'session', sessionId: helperB }, blockedBy: [taskId] } : {}), }),
                ...(hasHiddenTaskAccess ? [task(hiddenTaskId, hiddenTitle, helperA)] : []),
            ],
            ...(!hasHiddenTaskAccess ? { unavailableTasks: [{ ownerAccountId: accountId, taskId: hiddenTaskId,
                error: 'task_content_unavailable', reason: 'resource_encryption_material_unavailable' }] } : {}),
            }) };
        } });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });

        homes.answer(serverId, 'POST /v1/user/profiles', { body: { users: [{
            id: sessionOwnerAccountId, name: 'Sam Agent', firstName: 'Sam', lastName: 'Agent', username: 'sam',
            avatar: null, bio: null, status: 'none', publicKey: null,
        }] } });

        const session = createSessionFixture({ id: sessionId, serverId, active: true, encryptionMode: 'plain',
            metadata: { path: '/fixture', host: 'test-host' } });
        const sessionHelper = (id: string) => {
            const worker = createSessionFixture({ id, serverId, manager: { sessionId }, encryptionMode: 'plain' });
            return { ...worker, viewer: createSessionOwnerViewerFixture(worker) };
        };
        await act(async () => { storage.getState().applySessions([session, sessionHelper(helperA), sessionHelper(helperB)]); });
        const taskReads = () => homes.requests.filter(request => request.method === 'GET' && request.path === '/v1/tasks').length;
        const readsBeforeMount = taskReads();
        const header = resolveSessionViewHeaderProps({
            isDataReady: true, session, sessionId, paneScopeId: 'pane-1',
            taskSession: { sessionId, scope: account.scope },
            sessionInfoHref: `/session/${sessionId}/info`, sessionRunsHref: `/session/${sessionId}/runs`,
            sessionAutomationsHref: `/session/${sessionId}/automations`,
            sessionExecutionRunsSupported: false, showAutomations: false, shouldShowSubagentsButton: false,
            workSummary: { outstanding: 1, needsYou: 1, stalled: 0, sessions: 1, runs: 0 },
            navigateWithBlurOnWeb: action => action(), handleHeaderExtraItemSelect: () => false,
            router: { push: () => {}, navigate: () => {} }, actionIconColor: '#000', headerTintColor: '#000',
            statusErrorColor: '#f00', externalSessionRuntime: null,
        });
        let projection: AppShellPluginUiProjectionValue | undefined;
        function ProjectionProbe() { projection = useAppShellPluginUiProjection(value => value); return null; }
        let beforeUnmount: ReturnType<typeof useSessionWorkSourcesOwner> | undefined;
        const { SessionWorkView } = await import('@/components/sessions/work/SessionWorkView');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        function WorkHost({ children }: React.PropsWithChildren) {
            const agentActivity = useSessionAgentActivity({ sessionId, serverId, session });
            const sources = useSessionWorkSourcesOwner({ sessionId, serverId, ownerMetadata: session.metadata,
                accountScope: account.scope, agentActivity });
            beforeUnmount = sources;
            return <SessionWorkSourcesProvider value={sources}>
                <SessionViewLiveStatusPaneHeader {...header} />
                {children}
            </SessionWorkSourcesProvider>;
        }
        const pieceKeyFor = (pieceTitle: string) => beforeUnmount?.projection.pieces.find(piece => piece.title === pieceTitle)?.key;
        const mount = (children?: React.ReactNode) => renderScreen(<InjectedAuthProvider credentials={credentials}>
            <AppShellPluginUiProjectionProvider>
                <ProjectionProbe />
                <SessionSurfacePresenceProvider sessionId={sessionId} focusedOverride visibleOverride sceneActive
                    routeAnchorOverride={null} presentedWhileVisible>
                    <WorkHost>{children}</WorkHost>
                </SessionSurfacePresenceProvider>
            </AppShellPluginUiProjectionProvider>
        </InjectedAuthProvider>);
        const screen = await mount();
        const waitForTaskChip = () => vi.waitFor(() => {
            const chips = screen.findAll(node => node.props.accessibilityLabel === title && node.props.accessibilityRole === 'link');
            expect(chips.length).toBeGreaterThan(0);
        });
        try {
            if (machine) {
                await vi.waitFor(() => expect(projection?.pluginUiProjection?.installedPackagesById[PLUGIN_MANIFEST.id]?.version)
                    .toBe(machineVersion));
                await act(async () => {
                    intentsReady.resolve();
                    await refreshAvailability;
                });
            }
            await vi.waitFor(() => {
                const source = projection?.pluginUiProjection?.workItemsById[sourceId];
                expect(source, JSON.stringify({ phase: projection?.phase, enabled: projection?.interactionEnabled,
                    activation: projection?.clientExecutableActivation?.status, assetReads: packaged.reads })).toBeDefined();
                expect(projection?.interactionEnabled).toBe(true);
                expect(source?.pluginVersion).toBe(PLUGIN_MANIFEST.version);
                expect(projection?.pluginUiProjection?.installedPackagesById[PLUGIN_MANIFEST.id]?.version)
                    .toBe(machine ? machineVersion : PLUGIN_MANIFEST.version);
                expect(projection?.clientExecutableActivation?.status).toBe('ready');
            });
            try {
                await waitForTaskChip();
            } catch (error) {
                // The mounted Board treats failed reads as incomplete. Use the same live owner to expose a typed cause.
                const source = projection?.pluginUiProjection?.workItemsById[sourceId];
                const reader = source && resolvePluginUiClientWorkItemsRegistration({ source, platform: 'web' });
                const { createBoardTaskActionContext } = await import('@/components/boards/model/boardTaskActionContext');
                let result: unknown;
                if (source && reader?.runtime.findLinked) {
                    const owner = createBoardTaskActionContext({ source, registration: reader.registration,
                        signal: new AbortController().signal, accountLifetime: account });
                    try {
                        const { discovery, resolved } = await reader.read({ serverId, sessionIds: [sessionId], itemIds: [] }, owner.context);
                        result = { complete: discovery.complete, discovered: discovery.itemIds.length, resolved: Object.keys(resolved).length,
                            withPage: Object.values(resolved).filter(item => item?.page).length };
                    } catch (failure) {
                        result = failure instanceof Error && 'code' in failure ? { code: failure.code } : { name: (failure as Error).name };
                    } finally { owner.dispose(); }
                }
                const paths = [...new Set(homes.requests.map(request => request.path))];
                throw new Error(JSON.stringify({ result, paths, assetReads: packaged.reads,
                    activation: projection?.clientExecutableActivation }), { cause: error });
            }
            await vi.waitFor(() => {
                const pieces = beforeUnmount?.projection.pieces;
                expect(pieces?.map(({ title }) => title)).toEqual(expect.arrayContaining([title, hiddenTitle]));
                expect(pieces?.find(piece => piece.title === title)).toMatchObject({
                    workerKeys: [`session:${helperA}`], href: expect.stringContaining('/plugins/'),
                });
                expect(pieces?.find(piece => piece.title === assignedTitle)).toBeUndefined();
                expect(pieces?.find(piece => piece.title === hiddenTitle)?.workerKeys).toEqual([]);
                expect(beforeUnmount?.projection.pieceDependencyEdges).toEqual([{ from: pieceKeyFor(hiddenTitle), to: pieceKeyFor(title) }]);
            });
            const layout = async (testId: string, width: number) => {
                await act(async () => {
                    for (const node of screen.findAllByTestId(testId)) node.props.onLayout?.({
                        nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } },
                    });
                });
            };
            await layout('session-header-task-links', 246);
            await layout('session-header-title-row', 545);
            await waitForTaskChip();
            const readsBeforeFold = taskReads();
            await layout('session-header-title-row', 192);
            expect(screen.findAllByTestId('session-header-task-links')).toHaveLength(0);
            await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
            await vi.waitFor(() => expect(screen.findByType(DropdownMenu).props.items).toContainEqual(
                expect.objectContaining({ id: expect.stringMatching(/^header\.task:/), title: expect.stringContaining(title) })));
            // A new Account can invalidate once when the Work Items watch meets a cold Collection writer.
            expect(readsBeforeFold - readsBeforeMount).toBeLessThanOrEqual(2);
            expect(taskReads() - readsBeforeFold).toBe(0);
            assignedToHelper = true;
            currentAssignedTitle = pushedTitle;
            const beforePush = taskReads();
            await act(async () => {
                publishActivePluginCollectionChanges([{ kind: 'kv',
                    entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: accountId, taskId: 'assigned-task' }),
                    changedAt: 2, cursor: 101 }]);
            });
            await vi.waitFor(() => expect(beforeUnmount?.projection.piecesByWorkerKey.get(`session:${helperB}`)?.[0])
                .toMatchObject({ title: pushedTitle, group: 'ready_for_review' }));
            expect(beforeUnmount?.projection.pieceDependencyEdges).toHaveLength(2);
            expect(beforeUnmount?.projection.pieceDependencyEdges).toEqual(expect.arrayContaining([
                { from: pieceKeyFor(hiddenTitle), to: pieceKeyFor(title) },
                { from: pieceKeyFor(title), to: pieceKeyFor(pushedTitle) },
            ]));
            expect(taskReads() - beforePush).toBe(1);
        } finally { await screen.unmount(); }

        hasHiddenTaskAccess = false;
        beforeUnmount = undefined;
        const reopened = await mount();
        try {
            await vi.waitFor(() => expect(beforeUnmount?.projection.pieces.map(({ title }) => title))
                .toEqual(expect.arrayContaining([title, pushedTitle])));
            expect(beforeUnmount?.projection.pieces).toHaveLength(2);
            expect(beforeUnmount?.projection.piecesByWorkerKey.get(`session:${helperA}`)?.map(piece => piece.title)).toEqual([title]);
            expect(beforeUnmount?.projection.piecesByWorkerKey.get(`session:${helperB}`)?.map(piece => piece.title)).toEqual([pushedTitle]);
            expect(reopened.findAll(node => node.props.accessibilityLabel === hiddenTitle)).toHaveLength(0);
            expect(beforeUnmount?.projection.pieceDependencyEdges).toEqual([{ from: pieceKeyFor(title), to: pieceKeyFor(pushedTitle) }]);
        } finally { await reopened.unmount(); }

        if (filterCrew) {
            hasHiddenTaskAccess = true;
            const work = await mount(<AppPaneProvider>
                <PluginSurfaceFocusEligibilityProvider active>
                    <SessionWorkView sessionId={sessionId} serverId={account.scope.serverId}
                        scopeId={createSessionPaneScopeId(sessionId, account.scope.serverId)} />
                </PluginSurfaceFocusEligibilityProvider>
            </AppPaneProvider>);
            try {
                const crewRows = [
                    { rowId: 'build', as: 'session' as const, label: 'Builder', job: 'Implement the design' },
                    { rowId: 'review', as: 'session' as const, label: 'Reviewer', job: 'Read the design' },
                ] as const;
                const now = Date.now();
                const workingTurn = { active: true, activeAt: now, presence: 'online',
                    latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now } as const;
                const roles = { overrides: {}, sessionRoles: {}, notes: '' };
                const current = storage.getState().sessions;
                const crewLead = current[sessionId]!;
                const crewHelper = (id: string, row: typeof crewRows[number], running: boolean) => {
                    const worker = current[id]!;
                    return { ...worker, metadataVersion: worker.metadataVersion + 1,
                        ...(running ? workingTurn : { latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: now }),
                        metadata: { ...worker.metadata!, name: row.label, work: { sessionRolesV1: SessionRolesV1Schema.parse({
                            ...roles, startedCrewRow: { rowId: row.rowId, title: row.label, job: row.job },
                        }) } } };
                };
                await act(async () => storage.getState().applySessions([
                    { ...crewLead, ...workingTurn, metadataVersion: crewLead.metadataVersion + 1,
                        viewer: createSessionOwnerViewerFixture(crewLead),
                        metadata: { ...crewLead.metadata!, work: { sessionRolesV1: SessionRolesV1Schema.parse({
                            ...roles, crew: { source: { kind: 'account' }, rows: crewRows },
                        }) } } },
                    crewHelper(helperA, crewRows[0], true),
                    crewHelper(helperB, crewRows[1], false),
                ]));

                await work.pressByTestIdAsync('session-work-view:list');
                const chooseShow = async (choice: 'everything' | 'work' | 'agents') => {
                    await work.pressByTestIdAsync('session-work-show');
                    await work.pressByTestIdAsync(`session-work-show:${choice}`);
                };
                await vi.waitFor(() => {
                    expect(beforeUnmount?.taskItems?.items.complete).toBe(true);
                    expect(pieceKeyFor(title)).toBeDefined();
                });
                const key = pieceKeyFor(title);
                const taskRow = () => work.findHostByTestId(`session-work-piece:${key}`);
                const taskChoice = `session-work-choose:${key}`;
                const checked = (testId: string) => work.findHostByTestId(testId)?.props.accessibilityState?.checked;
                const crew = ['session-crew-tree', `session-crew-open:session:${helperA}`,
                    `session-crew-open:session:${helperB}`, 'session-crew-stop-all'];
                await chooseShow('everything');
                expect(taskRow()).not.toBeNull();
                for (const id of crew) expect(work.findHostByTestId(id), id).not.toBeNull();
                await work.pressByTestIdAsync(taskChoice);
                expect(checked(taskChoice)).toBe(true);

                await chooseShow('work');
                expect(taskRow()?.props.accessibilityLabel).toContain(crewRows[0].label);
                expect(work.findHostByTestId('session-work-progress')).not.toBeNull();
                for (const id of crew) expect.soft(work.findHostByTestId(id) === null, id).toBe(true);
                expect(checked(taskChoice)).toBe(true);
                await work.pressByTestIdAsync('session-work-view:board');
                expect(checked(`session-work-board-choose:${key}`)).toBe(true);
                await work.pressByTestIdAsync('session-work-view:list');
                expect(checked(taskChoice)).toBe(true);
                expect.soft(work.findHostByTestId('session-crew-tree') === null, 'crew tree on return to List').toBe(true);

                await chooseShow('agents');
                expect(taskRow()).toBeNull();
                for (const id of crew) expect(work.findHostByTestId(id), id).not.toBeNull();
            } finally {
                await work.unmount();
            }
            return;
        }

        const { useSessionReadAlong } = await import('../../composer/useSessionReadAlong');
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        type ReadAlong = ReturnType<typeof useSessionReadAlong>;
        const results = new Map<string, ReadAlong>();
        const view = { ...session, ownerAccountId: sessionOwnerAccountId, access: createSessionAccessFixture('view') };
        const editor = { ...view, access: createSessionAccessFixture('edit') };
        const ownerWithInputDisabled = { ...view, access: createSessionAccessFixture('owner', { submitAgentInput: false }) };
        const unknownAccess = { ...view, access: null };
        const missingTask = { ...view, id: helperA };

        function ReadAlongProbe({ kind, row }: { kind: string; row: typeof session }) {
            results.set(kind, useSessionReadAlong({ session: row, scope: account!.scope }));
            return null;
        }
        const readAlong = await mount(<>
            <ReadAlongProbe kind="reader" row={view} />
            <ReadAlongProbe kind="editor" row={editor} />
            <ReadAlongProbe kind="owner" row={ownerWithInputDisabled} />
            <ReadAlongProbe kind="unknown" row={unknownAccess} />
            <ReadAlongProbe kind="missing" row={missingTask} />
        </>);
        try {
            await vi.waitFor(() => expect(results.get('reader')?.ownerName).toBe('Sam Agent'));
            expect(results.get('editor')).toBeNull();
            expect(results.get('owner')).toBeNull();
            expect(results.get('unknown')).toBeNull();
            expect(results.get('missing')).toBeNull();
            const taskHref = beforeUnmount?.projection.pieces.find(piece => piece.title === title)?.href;
            expect(taskHref).toBeDefined();
            expect(router.push).not.toHaveBeenCalled();
            results.get('reader')?.write();
            expect(router.push).toHaveBeenLastCalledWith(taskHref);
        } finally { await readAlong.unmount(); }

        if (!versionSkew) {
            const { ensureSessionDraftRepositoryHydrated } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const { readStoredSessionTranscriptForAddress } = await import('@/sync/domains/messages/readStoredSessionMessagesForAddress');
            const { SessionPresentedSurfacePresentationTarget } = await import('@/components/sessions/companion/presentation/SessionPresentedSurfacePresentationTarget');
            await settleInitialHomeReadsForTest();
            await ensureSessionDraftRepositoryHydrated(account.scope);
            primeServerFeaturesSnapshot({ serverId: account.scope.serverId, snapshot: { status: 'ready', features } });

            const pendingTaskFailure = createDeferred<void>();
            taskFailure = pendingTaskFailure.promise;
            archiveFails = true;
            let noticeReads = 0;
            const notice: Message = { id: 'notice', kind: 'agent-event', createdAt: 1,
                localId: SESSION_WORK_EVENT_LOCAL_ID_PREFIX + 'fixture',
                event: { type: 'message', message: 'Saved as Tasks',
                    get [SESSION_WORK_EVENT_SIDECAR_KEY]() {
                        noticeReads += 1;
                        return { v: 1, kind: 'saved_as_tasks', accountId: account.scope.accountId, helpers: [] };
                    } } };
            const textRows = Array.from({ length: 256 }, (_, index): Message => ({
                id: `text-${index}`, kind: 'agent-text', localId: null, createdAt: index + 2, text: 'Work in progress',
            }));
            const ids = [notice.id, ...textRows.map(row => row.id)];
            const bodies = Object.fromEntries([...textRows, notice].map(row => [row.id, row]));
            const seedTranscript = (piece: number) => {
                const current = { ...bodies, 'text-255': { ...textRows[255]!, text: `Piece ${piece}` } as Message };
                storage.setState(state => ({
                    sessions: { ...state.sessions, [sessionId]: { ...(state.sessions[sessionId] ?? session), serverId } },
                    sessionMessages: { ...state.sessionMessages, [sessionId]: createSessionMessagesFixture({
                        isLoaded: true, messagesVersion: piece, messageIdsOldestFirst: ids, messagesById: current,
                        latestWorkerUpdates: { latestMessage: null },
                    }) },
                }));
            };
            const taskReadsBeforeFailure = taskReads();
            const work = await mount(<AppPaneProvider>
                <SessionPresentedSurfacePresentationTarget sessionId={sessionId} serverId={account.scope.serverId}
                    presented openBoard={() => ({ status: 'unavailable' })}
                    revealBoardItem={() => ({ status: 'unavailable' })} returnToChat={() => ({ status: 'unchanged' })}
                    openFullSurface={() => ({ status: 'unavailable' })} />
                <PluginSurfaceFocusEligibilityProvider active>
                    <SessionWorkView sessionId={sessionId} serverId={account.scope.serverId}
                        scopeId={createSessionPaneScopeId(sessionId, account.scope.serverId)} />
                </PluginSurfaceFocusEligibilityProvider>
            </AppPaneProvider>);
            const retry = 'session-work-archive-failed-action';
            try {
                // Cold Work starts its own read before the saved line arrives from Chat.
                await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(taskReadsBeforeFailure));
                expect(noticeReads).toBe(0);
                await act(async () => seedTranscript(0));
                expect(readStoredSessionTranscriptForAddress(storage.getState(), { serverId, sessionId })?.messageIdsOldestFirst)
                    .toBe(ids);
                await vi.waitFor(() => expect(noticeReads).toBeGreaterThan(0));
                const readsBeforeStreaming = noticeReads;
                for (let piece = 1; piece <= 20; piece++) await act(async () => seedTranscript(piece));
                expect.soft(noticeReads).toBe(readsBeforeStreaming);

                await act(async () => pendingTaskFailure.resolve());
                await vi.waitFor(() => expect(beforeUnmount?.taskItems?.items)
                    .toMatchObject({ complete: false, settled: true }));
                expect.soft(work.findAll(node => typeof node.type === 'string' && node.props.testID === retry)).toHaveLength(1);
                expect(archiveReads).toBeGreaterThan(0);
                expect(work.findHostByTestId(retry)).not.toBeNull();

                const taskReadsBeforeRetry = taskReads();
                const archiveReadsBeforeRetry = archiveReads;
                archiveFails = false;
                await work.pressByTestIdAsync(retry);
                await vi.waitFor(() => {
                    expect(archiveReads).toBeGreaterThan(archiveReadsBeforeRetry);
                    expect.soft(taskReads()).toBeGreaterThan(taskReadsBeforeRetry);
                });
                await vi.waitFor(() => {
                    expect(beforeUnmount?.taskItems?.items.settled).toBe(true);
                    expect(work.findHostByTestId(retry)).not.toBeNull();
                });
                taskFailure = null;
                hasHiddenTaskAccess = true;
                await work.pressByTestIdAsync(retry);
                await vi.waitFor(() => {
                    expect(beforeUnmount?.taskItems?.items.complete).toBe(true);
                    expect(beforeUnmount?.projection.pieces.some(piece => piece.title === title)).toBe(true);
                    expect(work.findHostByTestId(retry)).toBeNull();
                });
            } finally {
                pendingTaskFailure.resolve();
                await work.unmount();
            }
        }
    } finally {
        intentsReady.resolve();
        disposeLoader();
        restorePopover();
        vi.unstubAllGlobals();
    }
});
