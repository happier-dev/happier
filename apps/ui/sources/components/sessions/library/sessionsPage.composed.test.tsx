import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { Dimensions } from 'react-native';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { encodeV2SessionListCursorV2 } from '@happier-dev/protocol/sessions/listing/cursor';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { addSessionPersonalAttentionReasonV1, QUIET_SESSION_PERSONAL_ATTENTION_V1 } from '@happier-dev/protocol/sessions/personal/attention';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { createDeferred, measureMountedCollections, renderHook, standardCleanup } from '@/dev/testkit';
import { encodeBase64 } from '@/encryption/base64';
import { encryptSecretBox } from '@/encryption/libsodium';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { t } from '@/text';

// The test renderer has no native viewport. Paint the sidebar's real rows through the recycler boundary,
// which keeps a mounted cell until its item or extraData changes.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));


installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
await initializeRealAppRuntimeForTests();

const cursor = encodeV2SessionListCursorV2({ sessionId: 'earlier', meaningfulActivityAt: 1 });
const view = { kind: 'sessionsLibrary' } as const;
const features = () => createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } } });

function serveEmptyRunWindow(request: ServedHomeRequest, accountId: string): Response | undefined {
    if (request.path !== WORKFLOW_RUN_STORAGE_HTTP_PATH || request.method !== 'POST') return undefined;
    expect(request.accountId).toBe(accountId);
    expect(request.body).toMatchObject({ operation: 'list' });
    return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
}

function record(id: string, active: boolean, manager?: { sessionId: string }, flavor?: 'claude' | 'codex') {
    return { ...createPlainSessionCurrentProjectionRecordFixture({
        id, active, activeAt: Date.now(), manager,
        metadata: { name: id, path: '/repo', homeDir: '/home/dev', host: 'dev', ...(flavor ? { flavor } : {}) },
    }), viewer: id === 'earlier' ? createSessionViewerFixture({ attention:
        addSessionPersonalAttentionReasonV1(QUIET_SESSION_PERSONAL_ATTENTION_V1, 'manual'),
    }) : createSessionViewerFixture() };
}

it('keeps phone My work open after selecting and reopening an empty Runs Space', async () => {
    const accountId = 'c1-phone-my-work';
    const runsSpace = 'runs-only';
    const pickedSpace = 'only-added';
    const reviewId = 'review-outside-every-space';
    const session = record('session-outside-the-runs-space', true);
    const homes = await serveSessionActionHome({
        homes: [{
            key: 'phone', serverUrl: 'https://phone-my-work.test', accountId, currentAccount: true,
            settings: {
                collectionSpacesEnabled: true,
                sessionSpacesEnabled: true,
                sessionListLayoutV1: 'recent_activity',
                collectionSpacesV1: { v: 1, spaces: [{
                    id: runsSpace, entityKind: 'sessionWork', name: 'Runs only',
                    icon: { kind: 'icon', name: 'list' },
                    filter: normalizeSessionListFilterV1({ show: ['runs'] }),
                    includeNeedsYouEverywhere: false,
                    membership: { mode: 'filter_or_manual', tags: [] },
                }, {
                    id: pickedSpace, entityKind: 'sessionWork', name: 'Picked',
                    icon: { kind: 'icon', name: 'list' },
                    filter: normalizeSessionListFilterV1({ show: ['sessions', 'runs', 'discussions', 'reviews'] }),
                    includeNeedsYouEverywhere: false,
                    membership: { mode: 'manual_only', tags: [] },
                }] },
            },
        }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(features());
            }
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/query'].includes(request.path)) {
                return Response.json(createSessionListSourceFixture({
                    sessions: [session], nextCursor: null, hasNext: false,
                    attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            if (request.path === '/v1/reviews/list') {
                return Response.json(ReviewListResponseV1Schema.parse({ items: [{ reviewId, projectSourceId: null, workflowId: null,
                    subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1,
                    finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 1 },
                    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true, requestedVerdict: false,
                        pendingDecisions: true, canSubmitVerdict: false } }], cursor: null }));
            }
            return serveEmptyRunWindow(request, accountId)
                ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                    { method: request.method, headers: request.headers })
                ?? undefined;
        },
    });
    try {
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
        const { PhoneMainTabShell } = await import('@/components/navigation/shell/PhoneMainTabLine');
        const { SessionsListWrapper } = await import('@/components/sessions/shell/SessionsListWrapper');
        const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { accountSettingsScopeKeySuffix } = await import('@/sync/domains/settings/scope/accountSettingsScope');
        const { readCollectionSpaceId } = await import('@/sync/domains/session/listing/sessionListSpaces');
        const scopeKey = accountSettingsScopeKeySuffix({ accountId, serverId: homes.serverId });
        const sessionRow = 'session-list-item-' + buildSessionListIndexNodeId({
            type: 'session', serverId: homes.serverId, sessionId: session.id,
        });
        const title = 'session-list-space-title';
        const mount = () => renderMountedCurrentUiContext(<CorePluginUiPresentationScope>
            <InboxSummaryProvider><CommandPaletteProvider>
                <PhoneMainTabShell><SessionsListWrapper pathname="/" /></PhoneMainTabShell>
            </CommandPaletteProvider></InboxSummaryProvider>
        </CorePluginUiPresentationScope>, {
            withModalProvider: true,
            createNodeMock: () => ({ getBoundingClientRect: () => ({ x: 0, y: 0, width: 280, height: 32 }) }),
        });
        const expectRunsSpace = (screen: Awaited<ReturnType<typeof mount>>) => waitForHomeGovernance(async () => {
            await measureMountedCollections(screen, { width: 390 });
            expect({
                title: screen.findByTestId(title)?.props.accessibilityLabel,
                containsSession: screen.findHostByTestId(sessionRow) !== null,
                showsHome: screen.findByTestId('home-hub') !== null || screen.findByTestId('home-hub.loading') !== null,
            }, 'Phone My work stays mounted after selecting the empty Runs Space').toEqual({
                title: expect.stringContaining('Runs only'),
                containsSession: false,
                showsHome: false,
            });
        });
        startConcurrentSessionCacheSync();
        try {
            const screen = await mount();
            try {
                await waitForHomeGovernance(async () => {
                    await measureMountedCollections(screen, { width: 390 });
                    expect(screen.findHostByTestId(sessionRow), 'The signed Session arrived in phone My work').not.toBeNull();
                    expect(screen.findByTestId(title)?.props.accessibilityLabel).toEqual(expect.stringContaining('My work'));
                });
                await screen.pressByTestIdAsync(title);
                const option = 'session-list-space-menu:' + runsSpace;
                await waitForHomeGovernance(() => expect(screen.findByTestId(option), 'Saved Runs Space in the title menu').not.toBeNull());
                await screen.pressByTestIdAsync(option);
                expect(readCollectionSpaceId(scopeKey, 'sessionWork')).toBe(runsSpace);
                await expectRunsSpace(screen);

                // A Review belongs to My work. A Space that only shows added Sessions has no place for it.
                const reviewRow = `my-work-review:${reviewId}`;
                const choose = async (id: string, expected: Readonly<{ name: string; review: boolean }>) => {
                    await screen.pressByTestIdAsync(title);
                    await waitForHomeGovernance(() => expect(screen.findByTestId('session-list-space-menu:' + id)).not.toBeNull());
                    await screen.pressByTestIdAsync('session-list-space-menu:' + id);
                    await waitForHomeGovernance(async () => {
                        await measureMountedCollections(screen, { width: 390 });
                        expect({ title: screen.findByTestId(title)?.props.accessibilityLabel,
                            review: screen.findByTestId(reviewRow) !== null })
                            .toEqual({ title: expect.stringContaining(expected.name), review: expected.review });
                    });
                };
                await choose('my-work', { name: 'My work', review: true });
                await choose(pickedSpace, { name: 'Picked', review: false });
                await choose(runsSpace, { name: 'Runs only', review: false });
            } finally { await screen.unmount(); }
            const reopened = await mount();
            try {
                await expectRunsSpace(reopened);
            } finally { await reopened.unmount(); }
        } finally { stopConcurrentSessionCacheSync(); }
    } finally {
        standardCleanup();
        await homes.dispose();
    }
});

it.each([
    { source: 'ordinary', filteredListing: false },
    { source: 'query', filteredListing: true },
])('uses Home qualifiers only for peers on the mounted $source source', async ({ filteredListing }) => {
    const peerHost = 'unnamed-session-peer.test:9443';
    const peerSession = record('session-from-unnamed-peer', true);
    const firstPage = record('current-home-first-page', false);
    const laterPage = record('current-home-later-page', true);
    const q8Inactive = record('current-home-q8-inactive', false);
    const nextCursor = encodeV2SessionListCursorV2({ sessionId: firstPage.id, meaningfulActivityAt: 1 });
    const homes = await serveSessionActionHome({
        homes: [
            { key: 'peer', serverUrl: 'https://' + peerHost, accountId: 'peer' },
            { key: 'current', serverUrl: 'https://session-current-home.test', accountId: 'current', currentAccount: true,
                settings: { sessionSpacesEnabled: false, sessionListLayoutV1: 'recent_activity' } },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { sessions: { enabled: true, filteredListing: { enabled: filteredListing } } },
                }));
            }
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/query'].includes(request.path)) {
                const query = request.path === '/v2/sessions/query' ? SessionListQueryV1Schema.parse(request.body) : null;
                const hasNext = request.home === 'current' && query !== null && !query.cursor;
                return Response.json(createSessionListSourceFixture({
                    sessions: request.home === 'peer' ? [peerSession] : query?.cursor ? [laterPage] : [firstPage, q8Inactive],
                    hasNext, nextCursor: hasNext ? nextCursor : null, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            return serveEmptyRunWindow(request, request.home)
                ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                    { method: request.method, headers: request.headers })
                ?? undefined;
        },
    });
    try {
        const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
        const { SessionsListPaneContent } = await import('@/components/sessions/shell/SessionsListPaneContent');
        const { SESSION_LIST_SURFACE_OWNER_SIDEBAR } = await import('@/components/sessions/shell/surface/sessionListSurfaceOwnership');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { peer, current } = homes.homes;
        if (!peer || !current) throw new Error('Both qualifier fixture Homes must be available');
        const previous = loadEffectiveHomeViewState();
        const groupId = 'qualifier-homes';
        await updateEffectiveHomeViewState(state => ({
            ...state, activeTargetKind: 'group', activeTargetId: groupId,
            groups: [{ id: groupId, name: 'Both homes', serverIds: [current.profileId, peer.profileId], presentation: 'flat-with-badge' }],
        }), { scope: 'tab' });
        startConcurrentSessionCacheSync();
        try {
            const screen = await renderMountedCurrentUiContext(<CorePluginUiPresentationScope>
                <CommandPaletteProvider>
                    <SessionsListPaneContent fallbackGuidanceVariant="sidebar"
                        surfaceOwnership={{ ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR, visible: true, interactive: true, dataActive: true }} />
                </CommandPaletteProvider>
            </CorePluginUiPresentationScope>, { withModalProvider: true });
            try {
                const nodeId = (serverId: string, sessionId: string) => buildSessionListIndexNodeId({ type: 'session', serverId, sessionId });
                const occurrence = nodeId(peer.id, peerSession.id);
                const badge = () => screen.findHostByTestId('session-list-row-home-' + occurrence);
                const ownRows = [firstPage.id, q8Inactive.id];
                const ownRow = (id: string) => screen.findHostByTestId('session-list-item-' + nodeId(current.id, id));
                await waitForHomeGovernance(async () => {
                    await measureMountedCollections(screen);
                    expect(badge(), screen.getTextContent()).not.toBeNull();
                    for (const id of ownRows) expect(ownRow(id), id).not.toBeNull();
                });
                const queryReads = homes.httpRequests.filter(request => request.home === 'peer' && request.path === '/v2/sessions/query');
                expect(queryReads.length > 0).toBe(filteredListing);
                if (filteredListing) {
                    const list = screen.root.find(node => String(node.type) === 'LegendList' && typeof node.props.onEndReached === 'function');
                    await act(async () => {
                        list.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 0 } } });
                        list.props.onEndReached();
                    });
                    await waitForHomeGovernance(async () => {
                        await measureMountedCollections(screen);
                        expect(ownRow(laterPage.id), 'the current Home continuation row').not.toBeNull();
                    });
                    expect(homes.httpRequests.some(request => request.home === 'current' && request.path === '/v2/sessions/query'
                        && SessionListQueryV1Schema.parse(request.body).cursor === nextCursor)).toBe(true);
                    ownRows.push(laterPage.id);
                }
                for (const id of ownRows) {
                    expect.soft(screen.findHostByTestId('session-list-row-home-' + nodeId(current.id, id)),
                        `current Home row ${id} must have no Home badge`).toBeNull();
                    expect.soft(ownRow(id)?.props.accessibilityLabel, `current Home row ${id} must have no Home qualifier`)
                        .not.toContain(t('settingsAccount.thisHomeTitle'));
                }
                const row = screen.findHostByTestId('session-list-item-' + occurrence);
                expect(row?.props.accessibilityLabel).toContain(peerHost);
                expect.soft(row?.props.accessibilityLabel, 'ordinary or query qualifier').not.toContain('https://');
                expect(screen.getTextContent()).toContain(peerHost);
                if (!filteredListing) {
                    const { storage } = await import('@/sync/domains/state/storageStore');
                    const address = { serverId: peer.id, sessionId: peerSession.id };
                    const beginArchive = () => storage.getState().beginSessionArchive(address);
                    const started: { operation: ReturnType<typeof beginArchive> } = { operation: null };
                    await act(async () => { started.operation = beginArchive(); });
                    const { operation } = started;
                    if (operation === null) throw new Error('The peer Session must admit a pending archive');
                    try {
                        // Publish the next ordinary page without the row while the archive is still pending.
                        await act(async () => {
                            storage.getState().applyServerScopedSessionListRows(peer.id, [], { source: 'ordinary', mode: 'replace' });
                        });
                        expect(storage.getState().sessionListIndexByServerId[peer.id]?.some(item =>
                            item.type === 'session' && item.sessionId === peerSession.id)).not.toBe(true);
                        expect(badge()).not.toBeNull();
                        const retained = screen.findHostByTestId('session-list-item-' + occurrence);
                        expect(retained?.props.accessibilityLabel).toContain(peerHost);
                        expect.soft(retained?.props.accessibilityLabel, 'pending archive qualifier').not.toContain('https://');
                    } finally {
                        await act(async () => { storage.getState().finishSessionArchive(operation); });
                    }
                    expect(badge()).toBeNull();
                }
            } finally { await screen.unmount(); }
        } finally {
            stopConcurrentSessionCacheSync();
            await updateEffectiveHomeViewState(state => previous ?? {
                ...state, activeTargetKind: null, activeTargetId: null,
                groups: state.groups.filter(group => group.id !== groupId),
            }, { scope: 'tab' });
        }
    } finally {
        standardCleanup();
        await homes.dispose();
    }
});

it('offers a retry when the signed Home features cannot verify its identity', async () => {
    const accountId = 'library-identity';
    const identity = 'srv_library_identity';
    let returnedIdentity = 'srv_other_library_identity';
    const session = record('library-after-retry', true);
    const homes = await serveSessionActionHome({
        homes: [{ key: 'library', serverUrl: 'https://sessions-identity.test', accountId,
            serverIdentityId: identity, currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
                    capabilities: { serverIdentity: { serverIdentityId: request.path === '/v1/features' ? identity : returnedIdentity } },
                }));
            }
            const runPage = serveEmptyRunWindow(request, accountId);
            if (runPage) return runPage;
            if (request.path === '/v2/sessions/query') {
                return Response.json(createSessionListSourceFixture({ sessions: [session], hasNext: false,
                    nextCursor: null, attentionNextCursor: null, attentionHasNext: false }));
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-identity" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const retry = 'sessions-library:retry';
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(retry), screen.getTextContent()).not.toBeNull());
            expect(homes.httpRequests.some(request => request.path === '/v2/sessions/query')).toBe(false);
            returnedIdentity = identity;
            await screen.pressByTestIdAsync(retry);
            const row = buildSessionListIndexNodeId({ type: 'session', serverId: homes.homes.library!.id, sessionId: session.id });
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.findHostByTestId('sessions-library-row:' + row)).not.toBeNull();
            });
        } finally { await screen.unmount(); }
    } finally {
        standardCleanup();
        await homes.dispose();
    }
});

it('operates the real Sessions destination independently of My work, with qualified continuation and retained Home recovery', async () => {
    let failBeta = true;
    const homes = await serveSessionActionHome({
        homes: [
            { key: 'alpha', serverUrl: 'https://sessions-page-alpha.test', accountId: 'alpha' },
            { key: 'beta', serverUrl: 'https://sessions-page-beta.test', accountId: 'beta', currentAccount: true,
                settings: { sessionSpacesEnabled: false } },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(features());
            }
            const runPage = serveEmptyRunWindow(request, request.home);
            if (runPage) return runPage;
            if (request.path !== '/v2/sessions/query') return createEmptyAccountBootstrapHttpResponse(
                request.url.pathname + request.url.search, { method: request.method, headers: request.headers },
            ) ?? undefined;
            expect(request.accountId).toBe(request.home);
            const query = SessionListQueryV1Schema.parse(request.body);
            if (request.home === 'beta' && query.cursor && failBeta) return Response.json({ error: 'unavailable' }, { status: 503 });
            const sessions = query.storage === 'archived' ? []
                : query.cursor && request.home === 'beta' ? [record('lead', true), record('report', true, { sessionId: 'lead' }),
                    { ...createPlainSessionCurrentProjectionRecordFixture({
                        id: 'without-project', active: false, metadata: { name: 'No recorded folder', path: '', host: 'dev' },
                    }), viewer: createSessionViewerFixture() }]
                : [record(request.home === 'beta' ? 'earlier' : 'retained-alpha', false)];
            const hasNext = query.storage === 'active' && request.home === 'beta' && !query.cursor;
            return Response.json(createSessionListSourceFixture({
                sessions, hasNext, nextCursor: hasNext ? cursor : null, attentionNextCursor: null, attentionHasNext: false,
            }));
        },
    });
    let leaveHomeView: (() => Promise<unknown>) | undefined;
    let disposeExecutor: (() => void) | undefined;
    let stopConcurrentCache: (() => void) | undefined;
    try {
        disposeExecutor = await installRealActionExecutorModuleLoader();
        const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { useSessionListViewFilterController } = await import('../shell/search/useSessionListViewFilterController');
        const { clearSessionListViewFilterRetentionForTests } = await import('../shell/search/useSessionListViewFilters');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { alpha, beta } = homes.homes;
        if (!alpha || !beta) throw new Error('Both F4 fixture Homes must be available');
        const previousHomeView = loadEffectiveHomeViewState();
        leaveHomeView = () => updateEffectiveHomeViewState(current => previousHomeView ?? {
            ...current, activeTargetKind: null, activeTargetId: null,
            groups: current.groups.filter(group => group.id !== 'both-homes'),
        }, { scope: 'tab' });
        await updateEffectiveHomeViewState(current => ({
            ...current, activeTargetKind: 'group', activeTargetId: 'both-homes',
            groups: [{ id: 'both-homes', name: 'Both homes', serverIds: [alpha.profileId, beta.profileId], presentation: 'grouped' }],
        }), { scope: 'tab' });

        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        startConcurrentSessionCacheSync();
        stopConcurrentCache = stopConcurrentSessionCacheSync;

        const myWork = await renderHook(() => useSessionListViewFilterController());
        await expect.poll(() => myWork.getCurrent().spacesEnabled).toBe(false);
        await act(async () => myWork.getCurrent().setSearchQuery('only in My work'));
        expect(myWork.getCurrent().filters.searchQuery).toBe('only in My work');
        await myWork.unmount();

        const { useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { collapsedGroupsState } = await import('@/sync/domains/state/disclosureUiState');
        const { buildSessionListBranchCollapseContextKey, buildSessionListCollapseKey } =
            await import('@/sync/domains/session/listing/sessionListCollapseState');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function PublishCommands() {
            reader = useOptionalCurrentUiContextReader();
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return null;
        }

        const target = { kind: 'sessionsLibrary', params: {} } as const;
        const screen = await renderMountedCurrentUiContext(<DestinationInstanceHost tabId="sessions-f4" ref={target}
            pathname="/sessions" focused visible stackOwned>
            <CorePluginUiPresentationScope><PublishCommands /><SessionsRoute /></CorePluginUiPresentationScope>
        </DestinationInstanceHost>, { withModalProvider: true });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui', serverId: beta.id, expectedAccountId: 'beta' } as const;
        const get = () => executor.execute('session.list.view.get', { view }, context);
        const set = (input: { tab?: 'active' | 'all' | 'archived'; operation?: 'continue' | 'retry'; filters?: { searchQuery: string } }) =>
            executor.execute('session.list.view.set', { view, ...input }, context);
        const reads = () => homes.httpRequests.filter(request => request.path === '/v2/sessions/query').map(request => {
            const query = SessionListQueryV1Schema.parse(request.body);
            const { cursor, ...intent } = query;
            return { home: request.home, query: intent, cursor: cursor ?? null };
        });
        const pages = () => reads().map(read => [read.home, read.query.storage, read.cursor]);
        const renderedRow = (serverId: string, sessionId: string) => screen.findHostByTestId(
            'sessions-library-row:' + buildSessionListIndexNodeId({ type: 'session', serverId, sessionId }),
        );
        try {
            await waitForHomeGovernance(async () => expect(await get()).toMatchObject({
                ok: true, result: { tab: 'active', filters: { searchQuery: '' }, operations: expect.arrayContaining(['continue']) },
            }));
            expect(screen.findHostByTestId('sessions-library:active-empty')).toBeNull();
            expect(screen.findHostByTestId('sessions-library:first-run')).toBeNull();
            expect(pages()).toEqual(expect.arrayContaining([['alpha', 'active', null], ['beta', 'active', null]]));
            const initialReads = reads();
            expect(initialReads).toHaveLength(2);
            expect(initialReads.every(read => read.query.includeInactive)).toBe(true);
            expect(renderedRow(beta.id, 'earlier')).toBeNull();

            await act(async () => { expect(await set({ tab: 'all' })).toMatchObject({ ok: true }); });
            await waitForHomeGovernance(async () => expect(await get()).toMatchObject({
                ok: true, result: { tab: 'all', operations: expect.arrayContaining(['continue']) },
            }));
            await measureMountedCollections(screen);
            await expect.poll(() => renderedRow(alpha.id, 'retained-alpha')).not.toBeNull();
            expect(reads()).toEqual(initialReads);
            await act(async () => { expect(await set({ tab: 'active' })).toMatchObject({ ok: true }); });
            await act(async () => {
                // A page that failed to load is not a success.
                expect(await set({ operation: 'continue' })).toMatchObject({ ok: false });
            });
            await waitForHomeGovernance(async () => {
                expect(pages().slice(2)).toEqual([['beta', 'active', cursor]]);
                expect(await get()).toMatchObject({ ok: true, result: { operations: expect.arrayContaining(['retry']) } });
            });
            expect(screen.findHostByTestId('sessions-library:first-run')).toBeNull();
            expect(screen.findHostByTestId('sessions-library:active-empty')).toBeNull();
            expect.soft(screen.findAllHostsByTestId('sessions-library:retry')).toHaveLength(1);
            expect.soft(screen.findHostByTestId('sessions-library:continue')).toBeNull();
            expect.soft(screen.getTextContent()).toContain("Couldn't load your active sessions");
            expect.soft(await get()).toMatchObject({ ok: true, result: { operations: ['retry'] } });
            await act(async () => { expect(await set({ tab: 'all' })).toMatchObject({ ok: true }); });
            await measureMountedCollections(screen);
            await expect.poll(() => renderedRow(beta.id, 'earlier')).not.toBeNull();
            expect(renderedRow(alpha.id, 'retained-alpha')).not.toBeNull();
            expect(pages().slice(2)).toEqual([['beta', 'active', cursor]]);
            await act(async () => { expect(await set({ tab: 'active' })).toMatchObject({ ok: true }); });

            failBeta = false;
            await act(async () => { expect(await set({ operation: 'retry' })).toMatchObject({ ok: true }); });
            await waitForHomeGovernance(() => {
                expect(pages().slice(2)).toEqual([['beta', 'active', cursor], ['beta', 'active', cursor]]);
            });
            const betaInitial = initialReads.find(read => read.home === 'beta');
            expect(reads().slice(2).map(read => read.query)).toEqual([betaInitial?.query, betaInitial?.query]);
            expect(screen.findHostByTestId('sessions-library:active-empty')).toBeNull();

            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(renderedRow(beta.id, 'lead')).not.toBeNull();
            });
            const leadNode = buildSessionListIndexNodeId({ type: 'session', serverId: beta.id, sessionId: 'lead' });
            const leadChoice = buildSessionListCollapseKey(buildSessionListBranchCollapseContextKey(beta.id, 'beta'), leadNode);
            const nextFold = () => reader?.readCurrentUiContext()?.commands.find(command => command.title.endsWith(' · lead'));
            await expect.poll(nextFold).toBeDefined();
            const changedKeys: string[] = [];
            let previousChoices = collapsedGroupsState.readAll();
            const stopObserving = collapsedGroupsState.subscribe(() => {
                const current = collapsedGroupsState.readAll();
                changedKeys.push(...Object.keys({ ...previousChoices, ...current }).filter(key => current[key] !== previousChoices[key]));
                previousChoices = current;
            });
            try {
                await act(async () => {
                    expect(await executor.execute('ui.current_context.command.invoke', { commandId: nextFold()!.id }, context))
                        .toMatchObject({ ok: true });
                });
                expect(changedKeys).toEqual([leadChoice]);
            } finally {
                stopObserving();
                collapsedGroupsState.remove(leadChoice);
            }

            const settingsVersion = async () => {
                const response = await homes.fetch(beta.serverUrl + '/v2/account/settings', {
                    headers: { Authorization: 'Bearer ' + createServedHomeAccountToken('beta', true) },
                });
                if (!response?.ok) throw new Error('F4 Settings snapshot unavailable');
                return AccountSettingsV2GetResponseSchema.parse(await response.json()).version;
            };
            const writes = [
                { anchor: 'appearance.collectionColumns', value: { collectionId: 'happier.sessions',
                    preferences: { orderedIds: ['branch'], placements: { branch: 'pinned' } } } },
                { anchor: 'appearance.collectionDisplay', value: { kind: 'sessions', groupBy: 'sectionsAndFolders' } },
            ];
            for (const write of writes) {
                const previousVersion = await settingsVersion();
                const save = async () => act(async () => {
                    expect(await executor.execute('settings.set', write, context)).toMatchObject({ ok: true });
                });
                await save();
                await expect.poll(settingsVersion).toBe(previousVersion + 1);
                await save();
                expect(await settingsVersion()).toBe(previousVersion + 1);
            }

            await act(async () => { expect(await set({ tab: 'all' })).toMatchObject({ ok: true }); });
            await measureMountedCollections(screen);
            await waitForHomeGovernance(() => {
                expect(renderedRow(beta.id, 'without-project')).not.toBeNull();
                expect(screen.getTextContent()).toContain('Other sessions');
            });

            const { readCollectionColumnPreferences } = await import('@/components/ui/lists/collection/useCollectionColumnPreferences');
            const folderOption = () => screen.findHostByTestId('sessions-library:view.column:folder');
            const folderPreference = () => readCollectionColumnPreferences('happier.sessions')?.placements.folder;
            const chooseGrouping = (value: 'none' | 'sectionsAndFolders') =>
                screen.pressByTestIdAsync(`sessions-library:group:${value}`);
            await screen.pressByTestIdAsync('sessions-library:view');
            await chooseGrouping('none');
            await waitForHomeGovernance(() => expect(folderOption()?.props.accessibilityState?.checked).toBe(false));
            await screen.pressByTestIdAsync('sessions-library:view.column:folder');
            await waitForHomeGovernance(() => {
                expect(folderPreference()).toBe('pinned');
                expect(folderOption()?.props.accessibilityState?.checked).toBe(true);
            });

            await chooseGrouping('sectionsAndFolders');
            await waitForHomeGovernance(() => {
                expect(folderOption()?.props.accessibilityState).toMatchObject({ disabled: true });
                expect(folderOption()?.props.accessibilityState?.checked).toBeUndefined();
                expect(screen.getTextContent()).toContain(t('sessionsList.library.folderShownInTree'));
            });
            expect(folderPreference()).toBe('pinned');

            await chooseGrouping('none');
            await waitForHomeGovernance(() => expect(folderOption()?.props.accessibilityState?.checked).toBe(true));
            expect(folderPreference()).toBe('pinned');
            await screen.pressByTestIdAsync('sessions-library:view');

            const beforeArchive = reads().length;
            await act(async () => {
                expect(await set({ tab: 'archived', filters: { searchQuery: 'absent' } })).toMatchObject({ ok: true });
            });
            await expect.poll(() => screen.findHostByTestId('sessions-library:no-match')).not.toBeNull();
            expect(await get()).toMatchObject({ ok: true, result: { tab: 'archived', filters: { searchQuery: 'absent' } } });
            expect(pages().slice(beforeArchive)).toHaveLength(2);
            expect(pages().slice(beforeArchive)).toEqual(expect.arrayContaining([['alpha', 'archived', null], ['beta', 'archived', null]]));

            await act(async () => { expect(await set({ tab: 'all' })).toMatchObject({ ok: true }); });
            expect(await get()).toMatchObject({ ok: true, result: { tab: 'all', filters: { searchQuery: '' } } });
            await act(async () => { expect(await set({ tab: 'archived' })).toMatchObject({ ok: true }); });
            await expect.poll(() => screen.findHostByTestId('sessions-library:no-match')).not.toBeNull();
            await act(async () => {
                expect(await executor.execute('session.list.view.reset', { view }, context)).toMatchObject({ ok: true });
            });
            await expect.poll(() => screen.findHostByTestId('sessions-library:archive-empty')).not.toBeNull();
            expect(reads()).toHaveLength(beforeArchive + 2);
            expect(await executor.execute('session.list.view.get', { view }, { ...context, expectedAccountId: 'alpha' }))
                .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
            expect(await executor.execute('session.list.view.get', { view }, { ...context, serverId: alpha.id, expectedAccountId: 'alpha' }))
                .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        } finally {
            await screen.unmount();
            clearSessionListViewFilterRetentionForTests();
        }
    } finally {
        disposeExecutor?.();
        stopConcurrentCache?.();
        standardCleanup();
        await leaveHomeView?.();
        await homes.dispose();
    }
});

it('continues a healthy Home with older Active Sessions while another Home remains unavailable', async () => {
    const homes = await serveSessionActionHome({
        homes: [
            { key: 'alpha', serverUrl: 'https://sessions-continue-alpha.test', accountId: 'alpha' },
            { key: 'beta', serverUrl: 'https://sessions-continue-beta.test', accountId: 'beta', currentAccount: true },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features());
            const runPage = serveEmptyRunWindow(request, request.home);
            if (runPage) return runPage;
            if (request.path === '/v2/sessions/query') {
                const query = SessionListQueryV1Schema.parse(request.body);
                if (request.home === 'beta') return Response.json({ error: 'unavailable' }, { status: 503 });
                const hasNext = !query.cursor;
                return Response.json(createSessionListSourceFixture({
                    sessions: hasNext ? [record('inactive-on-alpha', false)] : [record('older-active-on-alpha', true)],
                    hasNext, nextCursor: hasNext ? cursor : null, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    let disposeExecutor: (() => void) | undefined;
    let leaveHomeView: (() => Promise<unknown>) | undefined;
    let stopConcurrentCache: (() => void) | undefined;
    try {
        disposeExecutor = await installRealActionExecutorModuleLoader();
        const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { clearSessionListViewFilterRetentionForTests } = await import('../shell/search/useSessionListViewFilters');
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { alpha, beta } = homes.homes;
        if (!alpha || !beta) throw new Error('Both continuation Homes must be available');
        const previousHomeView = loadEffectiveHomeViewState();
        leaveHomeView = () => updateEffectiveHomeViewState(current => previousHomeView ?? {
            ...current, activeTargetKind: null, activeTargetId: null,
            groups: current.groups.filter(group => group.id !== 'continuation-homes'),
        }, { scope: 'tab' });
        await updateEffectiveHomeViewState(current => ({
            ...current, activeTargetKind: 'group', activeTargetId: 'continuation-homes',
            groups: [{ id: 'continuation-homes', name: 'Continuation Homes',
                serverIds: [alpha.profileId, beta.profileId], presentation: 'grouped' }],
        }), { scope: 'tab' });
        startConcurrentSessionCacheSync();
        stopConcurrentCache = stopConcurrentSessionCacheSync;

        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-continuation" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui', serverId: beta.id, expectedAccountId: 'beta' } as const;
            const getView = () => executor.execute('session.list.view.get', { view }, context);
            const reads = () => homes.httpRequests.filter(request => request.path === '/v2/sessions/query')
                .map(request => [request.home, SessionListQueryV1Schema.parse(request.body).cursor ?? null]);
            const activeRow = 'sessions-library-row:' + buildSessionListIndexNodeId({
                type: 'session', serverId: alpha.id, sessionId: 'older-active-on-alpha',
            });
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId('sessions-library:retry')).not.toBeNull();
                expect(reads()).toEqual(expect.arrayContaining([['alpha', null], ['beta', null]]));
            });
            expect(screen.findHostByTestId(activeRow)).toBeNull();
            expect.soft(screen.findHostByTestId('sessions-library:continue'), 'the healthy Home still has older Sessions').not.toBeNull();
            expect(await getView()).toMatchObject({ ok: true, result: { tab: 'active', operations: ['continue', 'retry'] } });
            const beforeContinue = reads().length;
            await act(async () => {
                expect(await executor.execute('session.list.view.set', { view, operation: 'continue' }, context)).toMatchObject({ ok: true });
            });
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.findHostByTestId(activeRow)).not.toBeNull();
            });
            expect(reads().slice(beforeContinue)).toEqual([['alpha', cursor]]);
            expect(screen.findHostByTestId('sessions-library:retry')).not.toBeNull();
            expect(screen.findHostByTestId('sessions-library:continue')).toBeNull();
            expect(await getView()).toMatchObject({ ok: true, result: { operations: ['retry'] } });
        } finally {
            await screen.unmount();
            clearSessionListViewFilterRetentionForTests();
        }
    } finally {
        disposeExecutor?.();
        stopConcurrentCache?.();
        standardCleanup();
        await leaveHomeView?.();
        await homes.dispose();
    }
});

it.each(['main', 'peer'] as const)('continues the %s Home Run window and retries a refused cursor', async (runHome) => {
    const accountId = 'run-continuation';
    const activeAccountId = runHome === 'main' ? accountId : 'run-active';
    const nextCursor = 'older-runs';
    const sourceArtifactId = '10000000-0000-4000-8000-000000000001';
    const definition = createWorkflowDefinitionFixture({
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
    });
    const page = (id: string, title: string) => createWorkflowRunListStorageFixture({
        runs: [createWorkflowRunSummaryFixture({
            id, sourceArtifactId, ownerAccountId: accountId, startedBy: 'user', origin: { kind: 'direct' },
        })],
        definition,
        metadata: { title },
    });
    const first = await page('retained-run', 'Retained Run');
    const older = await page('older-run', 'Older Run');
    let refuseContinuation = true;
    const homes = await serveSessionActionHome({
        homes: [
            ...(runHome === 'peer' ? [{ key: 'peer', serverUrl: 'https://sessions-run-peer.test', accountId }] : []),
            { key: 'main', serverUrl: 'https://sessions-run-continuation.test', accountId: activeAccountId, currentAccount: true },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {
                    sessions: { enabled: true, filteredListing: { enabled: true } }, workflows: { enabled: true },
                } }));
            }
            if (request.path === '/v2/sessions/query') return Response.json(createSessionListSourceFixture({
                sessions: [], hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
            }));
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                if (request.home !== runHome) return serveEmptyRunWindow(request, activeAccountId);
                expect(request.accountId).toBe(accountId);
                expect(request.body).toMatchObject({ operation: 'list' });
                const requestCursor = (request.body as { request?: { cursor?: unknown } }).request?.cursor;
                if (requestCursor === undefined) return Response.json({ ...first, nextCursor });
                expect(requestCursor).toBe(nextCursor);
                if (refuseContinuation) return Response.json({ error: 'unavailable' }, { status: 503 });
                return Response.json(older);
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    let disposeExecutor: (() => void) | undefined;
    let leaveHomeView: (() => Promise<unknown>) | undefined;
    let stopConcurrentCache: (() => void) | undefined;
    try {
        disposeExecutor = await installRealActionExecutorModuleLoader();
        const { clearSessionListViewFilterRetentionForTests } = await import('../shell/search/useSessionListViewFilters');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const home = homes.homes.main;
        if (!home) throw new Error('The Run continuation Home must be available');
        const runServer = homes.homes[runHome];
        if (!runServer) throw new Error('The Home serving the Run must be available');
        if (runHome === 'peer') {
            const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
            const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
            const previousHomeView = loadEffectiveHomeViewState();
            leaveHomeView = () => updateEffectiveHomeViewState(current => previousHomeView ?? {
                ...current, activeTargetKind: null, activeTargetId: null,
                groups: current.groups.filter(group => group.id !== 'run-continuation-homes'),
            }, { scope: 'tab' });
            await updateEffectiveHomeViewState(current => ({
                ...current, activeTargetKind: 'group', activeTargetId: 'run-continuation-homes',
                groups: [{ id: 'run-continuation-homes', name: 'Run Continuation Homes',
                    serverIds: [home.profileId, runServer.profileId], presentation: 'grouped' }],
            }), { scope: 'tab' });
            startConcurrentSessionCacheSync();
            stopConcurrentCache = stopConcurrentSessionCacheSync;
        }
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-run-continuation" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui', serverId: home.id, expectedAccountId: activeAccountId } as const;
            const continueId = 'sessions-library:continue';
            const retryId = 'sessions-library:retry';
            const getView = () => executor.execute('session.list.view.get', { view }, context);
            const reads = () => homes.httpRequests.filter(request => request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH);
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.getTextContent()).toContain('Retained Run');
                expect(screen.findHostByTestId(continueId)).not.toBeNull();
                expect(screen.findHostByTestId(retryId)).toBeNull();
            });
            expect(await getView()).toMatchObject({ ok: true, result: { coverage: 'partial', operations: ['continue'] } });
            const beforeContinue = reads().length;
            await act(async () => {
                expect(await executor.execute('session.list.view.set', { view, operation: 'continue' }, context))
                    .toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
            });
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId(retryId)).not.toBeNull();
                expect(screen.getTextContent()).toContain('Retained Run');
            });
            expect(reads().slice(beforeContinue)).toEqual([
                expect.objectContaining({ home: runHome, body: expect.objectContaining({ request: expect.objectContaining({ cursor: nextCursor }) }) }),
            ]);
            expect.soft(screen.findHostByTestId(continueId), 'the retained failed Run cursor has no Continue control').toBeNull();
            expect.soft(await getView()).toMatchObject({ ok: true, result: { operations: ['retry'] } });
            await act(async () => {
                // A Runs page that failed to load is not a success.
                expect(await executor.execute('session.list.view.set', { view, operation: 'retry' }, context))
                    .toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
            });
            const beforeRejectedContinue = reads().length;
            await act(async () => {
                expect.soft(await executor.execute('session.list.view.set', { view, operation: 'continue' }, context))
                    .toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
            });
            expect(reads()).toHaveLength(beforeRejectedContinue);

            refuseContinuation = false;
            await screen.pressByTestIdAsync(retryId);
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.getTextContent()).toContain('Older Run');
                expect(screen.getTextContent()).toContain('Retained Run');
            });
            expect(reads().slice(beforeRejectedContinue)).toEqual([
                expect.objectContaining({ home: runHome, body: expect.objectContaining({ request: expect.objectContaining({ cursor: nextCursor }) }) }),
            ]);
            expect(screen.findHostByTestId(continueId)).toBeNull();
            expect(await getView()).toMatchObject({ ok: true, result: { coverage: 'complete', operations: [] } });
            const { router } = await import('expo-router');
            const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
            const row = buildSessionListIndexNodeId({ type: 'workflow_run', serverId: runServer.id, runId: 'older-run' });
            await screen.pressByTestIdAsync(`sessions-library-row:${row}`);
            expect(router.push).toHaveBeenLastCalledWith(`/workflows/runs/older-run?serverId=${encodeURIComponent(runServer.id)}`);
        } finally {
            await screen.unmount();
            clearSessionListViewFilterRetentionForTests();
        }
    } finally {
        disposeExecutor?.();
        stopConcurrentCache?.();
        standardCleanup();
        await leaveHomeView?.();
        await homes.dispose();
    }
});

it('orders two Workflow Runs and a Session by Updated in both directions', async () => {
    const accountId = 'library-age';
    const viewport = { width: 1440, height: 900, scale: 1, fontScale: 1 };
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue(viewport);
    const baseTime = Date.now() - 3_600_000;
    const session = { ...record('Between the Runs', true), meaningfulActivityAt: baseTime, updatedAt: baseTime };
    const definition = createWorkflowDefinitionFixture({
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
    });
    const run = (id: string, title: string, updatedAt: number) => createWorkflowRunListStorageFixture({
        runs: [createWorkflowRunSummaryFixture({ id, ownerAccountId: accountId, startedBy: 'user',
            origin: { kind: 'direct' }, updatedAt: new Date(updatedAt).toISOString() })],
        definition, metadata: { title },
    });
    const newer = await run('newer-run', 'Newest Workflow Run', baseTime + 60_000);
    const older = await run('older-run', 'Oldest Workflow Run', baseTime - 60_000);
    const homes = await serveSessionActionHome({
        homes: [{ key: 'library', serverUrl: 'https://sessions-library-age.test', accountId, currentAccount: true,
            settings: { collectionDisplayPreferencesV1: { sessions: { groupBy: 'none' } } } }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {
                    sessions: { enabled: true, filteredListing: { enabled: true } }, workflows: { enabled: true },
                } }));
            }
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/query'].includes(request.path)) {
                return Response.json(createSessionListSourceFixture({ sessions: [session], nextCursor: null,
                    hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
            }
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                return Response.json({ runs: [...newer.runs, ...older.runs],
                    acceptedEnvelopesByRunId: { ...newer.acceptedEnvelopesByRunId, ...older.acceptedEnvelopesByRunId },
                    keyCensusByRunId: { ...newer.keyCensusByRunId, ...older.keyCensusByRunId } });
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-library-age" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            await screen.pressByTestIdAsync('sessions-library:tab:all');
            const titles = ['Newest Workflow Run', session.id, 'Oldest Workflow Run'];
            const position = (title: string) => screen.getTextContent().indexOf(title);
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen, viewport);
                for (const title of titles) expect(position(title), title).toBeGreaterThanOrEqual(0);
            });
            expect([...titles].sort((a, b) => position(a) - position(b))).toEqual(titles);
            await screen.pressByTestIdAsync('sessions-library:collection:sort:updated');
            expect([...titles].sort((a, b) => position(a) - position(b))).toEqual([...titles].reverse());
            await screen.pressByTestIdAsync('sessions-library:collection:sort:updated');
            expect([...titles].sort((a, b) => position(a) - position(b))).toEqual(titles);
        } finally { await screen.unmount(); }
    } finally {
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it.each([
    { width: 390, height: 844, showsDescription: false },
    { width: 1440, height: 900, showsDescription: true },
])('shows the Sessions description at the appropriate width and the same offline status at every width ($width px)', async ({ width, height, showsDescription }) => {
    const offline = {
        ...createPlainSessionCurrentProjectionRecordFixture({
            id: 'offline-with-no-path', active: false, activeAt: Date.now(),
            metadata: { name: 'Session without a path', path: '', host: 'dev' },
        }),
        viewer: createSessionViewerFixture(),
    };
    const homes = await serveSessionActionHome({
        homes: [{ key: 'head', serverUrl: 'https://sessions-head.test', accountId: 'head', currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features());
            if (['/v2/sessions', '/v2/sessions/active', '/v2/sessions/query'].includes(request.path)) return Response.json(createSessionListSourceFixture({
                sessions: [offline], hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
            }));
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-head" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            await screen.pressByTestIdAsync('sessions-library:tab:all');
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen, { width, height });
                expect(screen.getTextContent()).toContain('Session without a path');
            });
            const text = screen.getTextContent();
            expect(text).toContain(t('workStatus.buckets.offline'));
            expect(text).not.toContain(t('common.inactive'));
            expect(text).toContain(t('tabs.sessions'));
            expect(text.includes(t('sessionsList.library.pageDescription')), text).toBe(showsDescription);
        } finally {
            await screen.unmount();
        }
    } finally {
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it('names who started each Session from its own Home, with one People read per Home', async () => {
    // Session records carry the Home's canonical ownerAccountId; another person's Session reaches the viewer through a share.
    const personOrigin = { kind: 'none' } as const;
    const owned = (id: string, ownerAccountId: string) => ({ ...record(id, true), ownerAccountId, origin: personOrigin });
    const shared = (id: string, ownerAccountId: string) => {
        const { ownerMetadata: _ownerMetadata, viewer: _viewer, ...recipient } = record(id, true);
        return { ...SessionCurrentProjectionRecordV1Schema.parse({ ...recipient, ownerAccountId, origin: personOrigin,
            share: { accessLevel: 'view', canApprovePermissions: false },
            effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: id + '-share' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) },
        }), viewer: createSessionViewerFixture() };
    };
    // The same owner id names a different person on each Home; 'nameless' is an Account with no name or username.
    const people: Record<string, Record<string, string | null>> = { alpha: { ana: 'Ana on Alpha', nameless: null }, beta: { ana: 'Ana on Beta' } };
    const homes = await serveSessionActionHome({
        homes: [
            { key: 'alpha', serverUrl: 'https://sessions-starters-alpha.test', accountId: 'alpha' },
            { key: 'beta', serverUrl: 'https://sessions-starters-beta.test', accountId: 'beta', currentAccount: true,
                settings: { sessionSpacesEnabled: false } },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features());
            if (request.path === '/v1/user/profiles') {
                const ids = (request.body as { ids: string[] }).ids;
                const named = people[request.home] ?? {};
                return Response.json({ users: ids.filter(id => id in named).map(id => ({ id, name: named[id], firstName: '', lastName: null,
                    username: '', avatar: null, bio: null, status: 'none', publicKey: null })) });
            }
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                expect(request.body).toMatchObject({ operation: 'list' });
                return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            }
            if (request.path !== '/v2/sessions/query') return createEmptyAccountBootstrapHttpResponse(
                request.url.pathname + request.url.search, { method: request.method, headers: request.headers },
            ) ?? undefined;
            const query = SessionListQueryV1Schema.parse(request.body);
            const sessions = query.storage === 'archived' ? [] : request.home === 'alpha'
                ? [owned('alpha-mine', 'alpha'), shared('alpha-by-ana', 'ana'), shared('alpha-by-nameless', 'nameless')]
                : [shared('beta-by-ana', 'ana')];
            return Response.json(createSessionListSourceFixture({
                sessions, hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
            }));
        },
    });
    let leaveHomeView: (() => Promise<unknown>) | undefined;
    let stopConcurrentCache: (() => void) | undefined;
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    try {
        const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { alpha, beta } = homes.homes;
        if (!alpha || !beta) throw new Error('Both starter fixture Homes must be available');
        const previousHomeView = loadEffectiveHomeViewState();
        leaveHomeView = () => updateEffectiveHomeViewState(current => previousHomeView ?? {
            ...current, activeTargetKind: null, activeTargetId: null,
            groups: current.groups.filter(group => group.id !== 'starter-homes'),
        }, { scope: 'tab' });
        await updateEffectiveHomeViewState(current => ({
            ...current, activeTargetKind: 'group', activeTargetId: 'starter-homes',
            groups: [{ id: 'starter-homes', name: 'Starter homes', serverIds: [alpha.profileId, beta.profileId], presentation: 'grouped' }],
        }), { scope: 'tab' });
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        startConcurrentSessionCacheSync();
        stopConcurrentCache = stopConcurrentSessionCacheSync;
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-starters" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused={false} visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const queriedHomes = () => new Set(homes.httpRequests.filter(request => request.path === '/v2/sessions/query')
                .map(request => request.home));
            await expect.poll(queriedHomes).toEqual(new Set(['alpha', 'beta']));
            await screen.pressByTestIdAsync('sessions-library:tab:all');
            const rowText = (serverId: string, sessionId: string) => {
                const rowId = 'sessions-library-row:' + buildSessionListIndexNodeId({ type: 'session', serverId, sessionId });
                const row = screen.findByTestId(`${rowId}:cell`);
                return row ? row.findAll(node => typeof node.props.children === 'string')
                    .map(node => node.props.children as string).join(' ') : null;
            };
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('sessions-library:collection:stage')).toBeTruthy();
            });
            await measureMountedCollections(screen, { width: 1440, height: 900 });
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(t('sessionsList.library.startedBy'));
                expect(rowText(alpha.id, 'alpha-mine'), screen.getTextContent()).not.toBeNull();
                expect(rowText(alpha.id, 'alpha-by-ana'), screen.getTextContent()).not.toBeNull();
                expect(rowText(beta.id, 'beta-by-ana'), screen.getTextContent()).not.toBeNull();
                expect(rowText(alpha.id, 'alpha-by-nameless'), screen.getTextContent()).not.toBeNull();
                expect(rowText(alpha.id, 'alpha-by-ana')).toContain('Ana on Alpha');
                expect(rowText(beta.id, 'beta-by-ana')).toContain('Ana on Beta');
                expect(rowText(alpha.id, 'alpha-by-nameless')).toContain(t('message.accountActorUnnamedMember'));
            });
            expect(rowText(alpha.id, 'alpha-by-ana')).not.toContain('Ana on Beta');
            expect(rowText(beta.id, 'beta-by-ana')).not.toContain('Ana on Alpha');
            expect(rowText(alpha.id, 'alpha-mine')).toContain(t('sessionsList.library.starter.you'));
            const profileReads = homes.httpRequests.filter(request => request.path === '/v1/user/profiles')
                .map(request => [request.home, [...(request.body as { ids: string[] }).ids].sort()]);
            expect(profileReads.sort()).toEqual([['alpha', ['ana', 'nameless']], ['beta', ['ana']]]);
        } finally { await screen.unmount(); }
    } finally {
        await leaveHomeView?.();
        stopConcurrentCache?.();
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it.each([{ session: null, scene: 'first-run' }, { session: 'finished', scene: 'active-empty' }] as const)(
    'shows $scene only after the new Account’s Active query settles', async ({ session, scene }) => {
        const response = createDeferred<void>();
        const sessions = session === null ? [] : Array.from({ length: 12 }, (_, index) =>
            record(index === 0 ? session : `${session}-${index}`, false));
        const accountId = 'fresh-' + scene;
        const homes = await serveSessionActionHome({
            homes: [{ key: 'fresh', serverUrl: 'https://sessions-' + scene + '.test', accountId, currentAccount: true }],
            route(request) {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                    return Response.json(features());
                }
                if (request.path === '/v2/sessions/query') return response.promise.then(() => Response.json(createSessionListSourceFixture({
                    sessions,
                    hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
                })));
                const runPage = serveEmptyRunWindow(request, accountId);
                if (runPage) return runPage;
                return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                    { method: request.method, headers: request.headers }) ?? undefined;
            },
        });
        try {
            const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
            const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
            const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { default: SessionsRoute } = await import('@/app/(app)/sessions');
            const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
            const screen = await renderMountedCurrentUiContext(
                <DestinationInstanceHost tabId="sessions-fresh" ref={{ kind: 'sessionsLibrary', params: {} }}
                    pathname="/sessions" focused visible stackOwned>
                    <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
                </DestinationInstanceHost>,
            );
            try {
                const reads = () => homes.httpRequests.filter(request => request.path === '/v2/sessions/query');
                await expect.poll(() => reads().length).toBe(1);
                expect(reads()[0]?.accountId).toBe(accountId);
                expect(SessionListQueryV1Schema.parse(reads()[0]?.body)).toMatchObject({ storage: 'active', includeInactive: true });
                expect(screen.findHostByTestId('sessions-library:first-run')).toBeNull();
                expect(screen.findHostByTestId('sessions-library:active-empty')).toBeNull();
                await act(async () => { response.resolve(); });
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId('sessions-library:' + scene), screen.getTextContent()).not.toBeNull();
                });
                if (session !== null) {
                    const { CollectionFilterMenu } = await import('@happier-dev/plugin-ui/components');
                    const filterDoneLabels = () => screen.findAllByType(CollectionFilterMenu)
                        .filter(menu => menu.props.testID === 'session-list-filter-open')
                        .map(menu => menu.props.filter.doneLabel);
                    expect(filterDoneLabels()).toEqual([t('sessionsList.filterShowCount', { count: 0 })]);
                    await screen.pressByTestIdAsync('sessions-library:show-all');
                    expect(filterDoneLabels()).toEqual([t('sessionsList.filterShowCount', { count: 12 })]);
                    await measureMountedCollections(screen);
                    const row = buildSessionListIndexNodeId({ type: 'session', serverId: homes.homes.fresh!.id, sessionId: session });
                    await expect.poll(() => screen.findHostByTestId('sessions-library-row:' + row)).not.toBeNull();
                }
                expect(reads()).toHaveLength(1);
            } finally {
                response.resolve();
                await screen.unmount();
            }
        } finally {
            standardCleanup();
            await homes.dispose();
        }
    },
);

it.each([true, false])('says the phone Active page is empty once every Home answered (secondary Home has Workflows: %s)', async (workflowsOnSecondary) => {
    const supportsWorkflows = (home: string) => home === 'beta' || workflowsOnSecondary;
    const homes = await serveSessionActionHome({
        homes: [
            { key: 'alpha', serverUrl: 'https://empty-active-alpha.test', accountId: 'empty-active-alpha' },
            { key: 'beta', serverUrl: 'https://empty-active-beta.test', accountId: 'empty-active-beta', currentAccount: true },
        ],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { sessions: { enabled: true, filteredListing: { enabled: true } },
                        workflows: { enabled: supportsWorkflows(request.home) } },
                }));
            }
            if (request.path === '/v2/sessions/query') {
                expect(request.accountId).toBe('empty-active-' + request.home);
                return Response.json(createSessionListSourceFixture({
                    sessions: request.home === 'beta' ? [record('finished', false)] : [],
                    hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            if (supportsWorkflows(request.home)) {
                const runPage = serveEmptyRunWindow(request, 'empty-active-' + request.home);
                if (runPage) return runPage;
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    const { updateEffectiveHomeViewState, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const previousHomeView = loadEffectiveHomeViewState();
    const groupId = 'both-empty-active';
    try {
        const { alpha, beta } = homes.homes;
        if (!alpha || !beta) throw new Error('Both empty Active fixture Homes must be available');
        await updateEffectiveHomeViewState(current => ({
            ...current, activeTargetKind: 'group', activeTargetId: groupId,
            groups: [{ id: groupId, name: 'Both homes', serverIds: [alpha.profileId, beta.profileId], presentation: 'grouped' }],
        }), { scope: 'tab' });
        startConcurrentSessionCacheSync();
        const { clearSessionListViewFilterRetentionForTests } = await import('../shell/search/useSessionListViewFilters');
        clearSessionListViewFilterRetentionForTests();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-empty-active" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const homesReading = (path: string) => [...new Set(homes.httpRequests
                .filter(request => request.path === path && request.method === 'POST')
                .map(request => request.home))].sort();
            await waitForHomeGovernance(() => {
                expect(homesReading('/v2/sessions/query')).toEqual(['alpha', 'beta']);
                // A Home without Workflows holds no Runs: it isn't asked, and nothing is missing from the page.
                expect(homesReading(WORKFLOW_RUN_STORAGE_HTTP_PATH)).toEqual(workflowsOnSecondary ? ['alpha', 'beta'] : ['beta']);
                const content = screen.getTextContent();
                expect(content).not.toContain(t('sessionsList.queryIncompleteTitle'));
                expect(content).not.toContain(t('sessionsList.queryHomesNeedUpdateDescription'));
                expect(screen.findHostByTestId('sessions-library:active-empty')).not.toBeNull();
            });

            // Limited to one Home, the page stays complete and empty.
            await act(async () => {
                await updateEffectiveHomeViewState(current => ({
                    ...current, activeTargetKind: 'server', activeTargetId: beta.profileId,
                }), { scope: 'tab' });
            });
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId('sessions-library:active-empty')).not.toBeNull();
                expect(screen.getTextContent()).not.toContain(t('sessionsList.queryIncompleteTitle'));
            });
        } finally {
            await screen.unmount();
        }
    } finally {
        stopConcurrentSessionCacheSync();
        await updateEffectiveHomeViewState(current => previousHomeView ?? {
            ...current, activeTargetKind: null, activeTargetId: null,
            groups: current.groups.filter(group => group.id !== groupId),
        }, { scope: 'tab' });
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it('uses the normal empty scene and offers one continuation for a phone Active page with older Sessions', async () => {
    const accountId = 'phone-active';
    const olderSession = 'older-active';
    const homes = await serveSessionActionHome({
        homes: [{ key: 'phone', serverUrl: 'https://sessions-phone-active.test', accountId, currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { enabled: true, filteredListing: { enabled: true }, direct: { enabled: true } } },
            }));
            const runPage = serveEmptyRunWindow(request, accountId);
            if (runPage) return runPage;
            if (request.path === '/v2/sessions/query') {
                const query = SessionListQueryV1Schema.parse(request.body);
                const hasNext = !query.cursor;
                return Response.json(createSessionListSourceFixture({
                    sessions: [hasNext ? record('recent-finished', false) : record(olderSession, true)],
                    hasNext, nextCursor: hasNext ? cursor : null, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue(viewport);
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-phone-active" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const continuation = 'sessions-library:continue';
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId(continuation)).not.toBeNull();
            });
            const emptyScene = screen.findHostByTestId('sessions-library:active-empty');
            expect(emptyScene, screen.getTextContent()).not.toBeNull();
            expect(emptyScene?.findAll(node => node === screen.findHostByTestId(continuation))).toHaveLength(1);
            expect(screen.getTextContent()).not.toContain(t('sessionsList.queryMoreAvailableDescription'));
            expect(screen.findHostByTestId('sessions-library:show-all')).toBeNull();
            expect(screen.findHostByTestId('sessions-library:retry')).toBeNull();

            const elsewhere = () => screen.getTextContent().lastIndexOf(t('externalSessions.browseHeaderTitle'));
            // The phone's head carries no description; where Sessions started elsewhere live closes the page.
            expect(screen.getTextContent()).not.toContain(t('sessionsList.library.pageDescription'));
            expect(screen.findHostByTestId('sessions-library:external-link'), screen.getTextContent()).not.toBeNull();
            expect(elsewhere()).toBeGreaterThan(screen.getTextContent().indexOf(t('sessionsList.querySearchOlder')));

            await screen.pressByTestIdAsync(continuation);
            const row = buildSessionListIndexNodeId({ type: 'session', serverId: homes.homes.phone!.id, sessionId: olderSession });
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen, viewport);
                expect(screen.findHostByTestId('sessions-library-row:' + row)).not.toBeNull();
            });
            expect(screen.findHostByTestId('sessions-library:active-empty')).toBeNull();
            expect(elsewhere()).toBeGreaterThan(screen.getTextContent().indexOf(olderSession));
            expect(homes.httpRequests.filter(request => request.path === '/v2/sessions/query')
                .map(request => SessionListQueryV1Schema.parse(request.body).cursor ?? null)).toEqual([null, cursor]);
        } finally {
            await screen.unmount();
        }
    } finally {
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it('hydrates title, agent and Project grouping for historical compact rows through the mounted query', async () => {
    const secret = new Uint8Array(32).fill(13);
    const accountId = 'historical-list';
    const token = createServedHomeAccountToken(accountId, true);
    const legacy = (id: string, name: string, path: string, active: boolean) => {
        const { ownerMetadata: _ownerMetadata, ...facts } = record(id, active);
        return {
            ...facts,
            encryptionMode: 'e2ee' as const,
            metadataLayoutVersion: 0 as const,
            metadataVersion: 0,
            metadata: encodeBase64(encryptSecretBox({ name, path, host: 'dev', flavor: 'claude' }, secret)),
        };
    };
    const lead = legacy('historical-lead', 'Library lead', '/work/library', false);
    const later = legacy('historical-later', 'Active beyond the first page', '/work/active', true);
    const historyCursor = encodeV2SessionListCursorV2({ sessionId: lead.id, meaningfulActivityAt: 1 });
    const homes = await serveSessionActionHome({
        homes: [{ key: 'history', serverUrl: 'https://sessions-historical.test', accountId, currentAccount: true,
            accountMode: 'e2ee', credentials: { token, secret: encodeBase64(secret, 'base64url') },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(features());
            }
            const runPage = serveEmptyRunWindow(request, accountId);
            if (runPage) return runPage;
            if (request.path === '/v2/sessions/query') {
                const query = SessionListQueryV1Schema.parse(request.body);
                expect(request.accountId).toBe(accountId);
                const hasNext = !query.cursor;
                return Response.json(createSessionListSourceFixture({
                    sessions: hasNext ? [lead] : [later], hasNext, nextCursor: hasNext ? historyCursor : null,
                    attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    const viewport = { width: 1440, height: 900, scale: 1, fontScale: 1 };
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue(viewport);
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { SessionAgentCatalogIdentityIcon } = await import('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { id: serverId, serverUrl } = homes.homes.history!;
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-history" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId('sessions-library:continue')).not.toBeNull();
            });
            await screen.pressByTestIdAsync('sessions-library:continue');
            await waitForHomeGovernance(() => {
                const pages = homes.httpRequests.filter(request => request.path === '/v2/sessions/query')
                    .map(request => SessionListQueryV1Schema.parse(request.body).cursor ?? null);
                expect(pages).toEqual([null, historyCursor]);
            });
            const readSavedSettings = async () => {
                const response = await homes.fetch(serverUrl + '/v2/account/settings', {
                    headers: { Authorization: 'Bearer ' + token },
                });
                if (!response?.ok) throw new Error('Historical Home Settings snapshot unavailable');
                return AccountSettingsV2GetResponseSchema.parse(await response.json());
            };
            const { version } = await readSavedSettings();
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('settings.set', {
                    anchor: 'appearance.collectionColumns',
                    value: {
                        collectionId: 'happier.sessions',
                        preferences: { orderedIds: ['cpu', 'memory'], placements: { cpu: 'pinned', memory: 'pinned' } },
                    },
                }, { surface: 'ui', serverId, expectedAccountId: accountId })).toMatchObject({ ok: true });
            });
            await expect.poll(readSavedSettings).toMatchObject({ version: version + 1, content: { t: 'encrypted' } });

            await screen.pressByTestIdAsync('sessions-library:tab:all');
            await measureMountedCollections(screen, viewport);
            await waitForHomeGovernance(() => {
                const projectHeaders = screen.root.findAll(node => node.children.includes(t('sessionsList.library.project')));
                expect(projectHeaders.length, 'Project column in the desktop table').toBeGreaterThan(0);
            });
            const cpuSort = 'sessions-library:collection:sort:cpu';
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(cpuSort)).not.toBeNull());
            await measureMountedCollections(screen, { width: 430, height: 900 });
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(cpuSort)).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('session.rightPanel.resources.columnNow'));
            await measureMountedCollections(screen, viewport);
            const rowFor = (sessionId: string) => screen.findHostByTestId('sessions-library-row:' +
                buildSessionListIndexNodeId({ type: 'session', serverId, sessionId }));
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen, viewport);
                expect(rowFor(lead.id)).not.toBeNull();
                expect(rowFor(later.id)).not.toBeNull();
            });
            const icons = screen.findAllByType(SessionAgentCatalogIdentityIcon);
            for (const [session, title, project] of [
                [lead, 'Library lead', 'library'], [later, 'Active beyond the first page', 'active'],
            ] as const) {
                const host = rowFor(session.id)!;
                expect.soft(host.findAll(node => node.children.includes(title)).length, title).toBeGreaterThan(0);
                expect.soft(host.findAll(node => icons.includes(node)).map(node => node.props.agentId), title).toEqual(['claude']);
                expect.soft(host.findAll(node => node.children.includes(project)).length, `Project for ${title}`).toBeGreaterThan(0);
            }
        } finally {
            await screen.unmount();
        }
    } finally {
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it('keeps Library work scoped to the visible Session when Home rows stream', async () => {
    const accountId = 'library-row-locality';
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const rows = ['visible-session', 'other-visible-session', 'unrelated-stream'].map((id, index) => ({
        ...record(id, index < 2), createdAt: index + 1, meaningfulActivityAt: index + 1,
    }));
    const homes = await serveSessionActionHome({
        homes: [{ key: 'library', serverUrl: 'https://sessions-row-locality.test', accountId, currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features());
            const runPage = serveEmptyRunWindow(request, accountId);
            if (runPage) return runPage;
            if (request.path === '/v2/sessions/query') {
                return Response.json(createSessionListSourceFixture({
                    sessions: rows, hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    try {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const library = await import('./SessionsLibrary');
        const renders = vi.spyOn(library, 'SessionsLibrary');
        const filterModule = await import('../shell/search/useSessionListViewFilterController');
        const filterReads = vi.spyOn(filterModule, 'useSessionListViewFilterController');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-locality" ref={{ ...view, params: {} }} pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            const serverId = homes.homes.library!.id;
            const key = (sessionId: string) => buildSessionListIndexNodeId({ type: 'session', serverId, sessionId });
            const host = (sessionId: string) => screen.findHostByTestId('sessions-library-row:' + key(sessionId));
            const visible = rows[0]!;
            const other = rows[1]!;
            const writer = rows[2]!;
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(host(visible.id), screen.getTextContent()).not.toBeNull();
                expect(host(other.id), screen.getTextContent()).not.toBeNull();
                expect(storage.getState().sessionListRowsByServerId[serverId]?.[writer.id]).toBeDefined();
            });
            const visibleRowIds = () => screen.root.findAll(node => typeof node.type === 'string'
                && [visible.id, other.id].some(id => node.props.testID === 'sessions-library-row:' + key(id)))
                .map(node => node.props.testID);
            expect(host(writer.id)).toBeNull();
            expect(visibleRowIds()[0]).toBe('sessions-library-row:' + key(other.id));
            expect(renders).toHaveBeenCalled();
            expect.soft(filterReads.mock.calls.map(([corpus]) => corpus)).not.toContain('archived');
            renders.mockClear();
            const settledWriter = storage.getState().sessionListRowsByServerId[serverId]![writer.id]!;
            for (let seq = 1; seq <= 3; seq++) {
                await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                    sessionId: writer.id, patch: { seq: settledWriter.seq + seq },
                }]));
            }
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[writer.id]?.seq).toBe(settledWriter.seq + 3);
            expect.soft(renders, 'an unrelated stream should not render the Sessions Library').not.toHaveBeenCalled();

            const liveRow = storage.getState().sessionListRowsByServerId[serverId]![visible.id]!;
            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: visible.id, patch: {
                    metadataVersion: liveRow.metadataVersion + 1,
                    metadata: { ...liveRow.metadata, path: liveRow.metadata?.path ?? '', name: 'Renamed in place' },
                },
            }]));
            expect(host(visible.id)?.findAll(node => node.children.includes('Renamed in place')).length).toBeGreaterThan(0);
            expect(host(visible.id)?.props.accessibilityLabel ?? host(visible.id)?.props['aria-label']).toBe('Renamed in place');
            expect(visibleRowIds()[0]).toBe('sessions-library-row:' + key(other.id));

            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: visible.id, patch: { meaningfulActivityAt: Date.now() },
            }]));
            expect(visibleRowIds()[0]).toBe('sessions-library-row:' + key(visible.id));

            const approvalIndicator = 'session-list-attention-indicator-sessions-library-status-'
                + key(visible.id) + '-permission_required';
            expect(screen.findHostByTestId(approvalIndicator)).toBeNull();
            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: visible.id,
                patch: {
                    pendingPermissionRequestCount: 1,
                    pendingRequestObservedAt: Date.now(),
                    viewer: createSessionViewerFixture({ attention:
                        addSessionPersonalAttentionReasonV1(QUIET_SESSION_PERSONAL_ATTENTION_V1, 'permission_required'),
                    }),
                },
            }]));
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(host(visible.id)?.findAll(
                    node => node.props.testID === approvalIndicator).length).toBeGreaterThan(0);
            });

            await act(async () => storage.getState().applyServerScopedSessionListRowPatches(serverId, [{
                sessionId: visible.id,
                patch: {
                    active: false,
                    pendingPermissionRequestCount: 0,
                    viewer: createSessionViewerFixture(),
                },
            }]));
            expect(host(visible.id)).toBeNull();
            expect(host(other.id)).not.toBeNull();
        } finally {
            await screen.unmount();
            renders.mockRestore();
            filterReads.mockRestore();
        }
    } finally {
        dimensions.mockRestore();
        standardCleanup();
        await homes.dispose();
    }
});

it.each([
    { name: 'folds a Folder in the sidebar and unfolds the same Folder through the Sessions route', mixed: false },
    { name: 'omits the count on a Folder that holds both a Session and a Run, including while closed', mixed: true },
])('$name', async ({ mixed }) => {
    const { SESSION_ORGANIZATION_SNAPSHOT_VERSION } = await import('@happier-dev/protocol/sessions/organization/constants');
    const keepVisibleTag = 'keep-visible';
    const outsideHint = 'session-folder-header-project-section:outside-view';
    const sourceArtifactId = '10000000-0000-4000-8000-000000000001';
    const runWindow = mixed ? await createWorkflowRunListStorageFixture({
        runs: [createWorkflowRunSummaryFixture({
            id: 'filed-run', sourceArtifactId, ownerAccountId: 'folders', startedBy: 'user', origin: { kind: 'direct' },
        })],
        definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
        }),
    }) : { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
    const folder = (folderId: string, name: string, parentFolderId: string | null) => ({
        folderId, folderKey: folderId, parentFolderId, parentFolderKey: parentFolderId, sortKey: null,
        display: { t: 'plain', v: { name, icon: null } }, archivedAt: null, createdAt: 1, updatedAt: 1,
    });
    const homes = await serveSessionActionHome({
        homes: [{ key: 'folders', serverUrl: 'https://sessions-fold-command.test', accountId: 'folders', currentAccount: true,
            settings: { sessionSpacesEnabled: false, sessionListLayoutV1: 'projects', collectionDisplayPreferencesV1: { sessions: { groupBy: 'sectionsAndFolders' } } } }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {
                    sessions: { enabled: true, folders: { enabled: true }, filteredListing: { enabled: true } },
                } }));
            }
            if (request.path === '/v2/session-organization') {
                // The Home's organization snapshot produces the nested Folder and its Session assignment.
                return Response.json({ snapshot: {
                    schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 1, pins: [],
                    tags: [{
                        tagId: keepVisibleTag, tagKey: keepVisibleTag, sortKey: null,
                        display: { t: 'plain', v: { label: 'Keep visible', color: null } },
                        archivedAt: null, createdAt: 1, updatedAt: 1,
                    }],
                    tagAssignments: [{ sessionId: 'unfiled-session', tagIds: [keepVisibleTag] }],
                    orderEntries: [], labels: [], folders: [folder('project-section', 'Project section', null),
                        folder('release-folder', 'Release folder', 'project-section')],
                    folderAssignments: mixed && request.url.searchParams.get('entityKind') === 'workflow'
                        ? [] : [{ sessionId: 'filed-session', folderId: 'release-folder' }],
                    ...(mixed && request.url.searchParams.get('entityKind') === 'workflow' ? { entityFolderAssignments: [
                        { entityKind: 'workflow', entityId: sourceArtifactId, folderId: 'release-folder' },
                    ] } : {}),
                } });
            }
            if (request.path === '/v2/sessions/query' || request.path === '/v2/sessions' || request.path === '/v2/sessions/active') {
                const keptSession = { ...record('unfiled-session', true), viewer: createSessionViewerFixture({ tagIds: [keepVisibleTag] }) };
                const isTagRefinement = request.path === '/v2/sessions/query'
                    && SessionListQueryV1Schema.parse(request.body).tagIds.include.includes(keepVisibleTag);
                return Response.json(createSessionListSourceFixture({
                    sessions: isTagRefinement ? [keptSession] : [record('filed-session', true), keptSession],
                    hasNext: false, nextCursor: null,
                    attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                expect(request.accountId).toBe('folders');
                expect(request.body).toMatchObject({ operation: 'list' });
                return Response.json(runWindow);
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    let disposeExecutor: (() => void) | undefined;
    try {
        disposeExecutor = await installRealActionExecutorModuleLoader();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { useOptionalCurrentUiContextReader, usePublishCurrentUiContext } =
            await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
        const { SessionsListPaneContent } = await import('@/components/sessions/shell/SessionsListPaneContent');
        const { SESSION_LIST_SURFACE_OWNER_SIDEBAR } = await import('@/components/sessions/shell/surface/sessionListSurfaceOwnership');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { collapsedGroupsState } = await import('@/sync/domains/state/disclosureUiState');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { t } = await import('@/text');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function PublishCommands() {
            reader = useOptionalCurrentUiContextReader();
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return null;
        }
        const { serverId } = homes;
        const row = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: 'filed-session' });
        const tree = (surface: 'sidebar' | 'library' | 'both') => <CorePluginUiPresentationScope>
            <CommandPaletteProvider>
                <PublishCommands />
                {surface !== 'library' && <SessionsListPaneContent fallbackGuidanceVariant="sidebar"
                    surfaceOwnership={{ ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR, visible: true, interactive: true, dataActive: true }} />}
                {surface !== 'sidebar' && <DestinationInstanceHost tabId="folders-library" ref={{ kind: 'sessionsLibrary', params: {} }}
                    pathname="/sessions" focused visible stackOwned><SessionsRoute /></DestinationInstanceHost>}
            </CommandPaletteProvider>
        </CorePluginUiPresentationScope>;
        const screen = await renderMountedCurrentUiContext(tree('sidebar'), { withModalProvider: true });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui', serverId, expectedAccountId: 'folders' } as const;
        const before = collapsedGroupsState.readAll();
        const changedKeys = () => {
            const after = collapsedGroupsState.readAll();
            return Object.keys({ ...before, ...after }).filter(key => before[key] !== after[key]);
        };
        const folderCommands = (label: string) =>
            reader?.readCurrentUiContext()?.commands.filter(item => item.title === label + ' · Release folder') ?? [];
        const invoke = async (label: string) => {
            await waitForHomeGovernance(() => expect(folderCommands(label), screen.getTextContent()).toHaveLength(1));
            const [command] = folderCommands(label);
            await act(async () => {
                expect(await executor.execute('ui.current_context.command.invoke', { commandId: command!.id }, context))
                    .toMatchObject({ ok: true });
            });
        };
        const requestsSeen = () => homes.httpRequests.map(({ home, method, path, accountId }) => ({
            home, method, path, accountId,
        }));
        try {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent().split(/\s+/)).toContain('filed-session');
                expect(screen.getTextContent()).toContain('unfiled-session');
            });
            if (mixed) {
                const runRowId = 'workflow-run-row:filed-run';
                const folderCount = (id: string) => screen.findHostByTestId('session-folder-header-' + id)
                    ?.findAll(node => typeof node.type === 'string')
                    .flatMap(node => node.children.filter(child => typeof child !== 'object' && /^\d+$/.test(String(child))))
                    .map(String);
                const subtreeCounts = () => ['project-section', 'release-folder'].map(folderCount);
                const folderDisclosure = () => screen.findHostByTestId('session-folder-header-release-folder:open')?.props['aria-expanded'];
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId(runRowId), screen.getTextContent()).not.toBeNull();
                    expect(homes.httpRequests.some(request => request.path === '/v2/session-organization'
                        && request.url.searchParams.get('entityKind') === 'workflow')).toBe(true);
                });
                expect(folderDisclosure(), 'the open Folder header reads open').toBe(true);
                await invoke(t('common.collapse'));
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId(runRowId)).toBeNull();
                    expect(screen.getTextContent().split(/\s+/)).not.toContain('filed-session');
                    expect(folderCommands(t('common.expand'))).toHaveLength(1);
                });
                expect.soft(subtreeCounts(), 'the mixed Folder and its parent omit Session-only counts while closed').toEqual([[], []]);
                // The mounted header's own disclosure turns with its group, not only the rows beneath it.
                expect(folderDisclosure(), 'the closed Folder header reads closed').toBe(false);
                await invoke(t('common.expand'));
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId(runRowId)).not.toBeNull();
                    expect(screen.getTextContent().split(/\s+/)).toContain('filed-session');
                });
                expect(folderDisclosure(), 'the reopened Folder header reads open').toBe(true);
                expect(subtreeCounts(), 'the mixed Folder and its parent omit Session-only counts while open').toEqual([[], []]);

                await screen.update(tree('both'));
                const libraryRunRowId = 'sessions-library-row:' + buildSessionListIndexNodeId({
                    type: 'workflow_run', serverId, runId: 'filed-run',
                });
                await waitForHomeGovernance(async () => {
                    await measureMountedCollections(screen);
                    expect(screen.findHostByTestId(libraryRunRowId), screen.getTextContent()).not.toBeNull();
                });
                const hasWorkflowGlyph = (testID: string) => screen.findHostByTestId(testID)
                    ?.findAll(node => node.props.name === WORKER_KIND_GLYPHS.workflow_run).length;
                expect(hasWorkflowGlyph(runRowId), 'the sidebar marks the filed Run').toBeGreaterThan(0);
                expect(hasWorkflowGlyph(libraryRunRowId), 'the library marks the same filed Run').toBeGreaterThan(0);
                return;
            }
            await invoke(t('common.collapse'));
            const changes = changedKeys();
            expect(changes).toHaveLength(1);
            const [key] = changes;
            expect(collapsedGroupsState.readAll()[key!]).toBe(true);
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId('session-folder-header-release-folder'), screen.getTextContent()).not.toBeNull();
                expect(folderCommands(t('common.expand'))).toHaveLength(1);
            });
            expect(screen.findHostByTestId('session-folder-header-project-section')).not.toBeNull();
            expect.soft(screen.findHostByTestId(outsideHint),
                'a Session inside a closed Folder is still in the view').toBeNull();
            // Keep the sidebar mounted and data-active while the Sessions destination opens beside it.
            await screen.update(tree('both'));
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.findHostByTestId('session-folder-header-release-folder'), screen.getTextContent()).not.toBeNull();
                expect(screen.root.findAll(node => typeof node.type === 'string'
                    && typeof node.props.testID === 'string'
                    && node.props.testID.startsWith('sessions-library-row:header:')
                    && node.props.testID.includes('release-folder')), JSON.stringify({
                    screen: screen.getTextContent(), requests: requestsSeen(),
                })).not.toHaveLength(0);
                expect(homes.httpRequests.some(request =>
                    request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST' && request.accountId === 'folders',
                )).toBe(true);
            });
            const collection = screen.findHostByTestId('sessions-library:collection');
            const sectionHeadings = collection?.findAll(node =>
                typeof node.type === 'string' && node.props['aria-label'] === 'Project section') ?? [];
            expect(sectionHeadings).toHaveLength(1);
            const sectionCount = sectionHeadings[0]!.findAll(node => typeof node.type === 'string')
                .flatMap(node => node.children.filter(child => typeof child === 'string' && /^\d+$/.test(child)));
            expect.soft(sectionCount, 'the Sessions group counts the filed Session while its Folder is closed').toEqual(['1']);
            expect(screen.findHostByTestId('sessions-library:retry')).toBeNull();
            expect(screen.findHostByTestId('sessions-library-row:' + row)).toBeNull();
            expect(folderCommands(t('common.expand')), 'the Library and sidebar show one command for the same Folder').toHaveLength(1);

            await screen.update(tree('library'));
            await waitForHomeGovernance(() =>
                expect(folderCommands(t('common.expand')), 'the healthy Sessions route exposes its Expand command').toHaveLength(1));
            await invoke(t('common.expand'));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('sessions-library-row:' + row)).not.toBeNull());
            expect(collapsedGroupsState.readAll()[key!]).toBe(false);
            expect(changedKeys()).toEqual(before[key!] === false ? [] : [key]);

            await screen.update(tree('sidebar'));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-folder-header-release-folder')).not.toBeNull());
            await act(async () => {
                expect(await executor.execute('session.list.view.set', {
                    filters: { tagIds: { include: [{ serverId, tagId: keepVisibleTag }], exclude: [] } },
                }, context)).toMatchObject({ ok: true });
            });
            await waitForHomeGovernance(() => {
                expect(homes.httpRequests.some(request => request.path === '/v2/sessions/query'
                    && SessionListQueryV1Schema.parse(request.body).tagIds.include.includes(keepVisibleTag))).toBe(true);
                expect(screen.findHostByTestId(outsideHint), screen.getTextContent()).not.toBeNull();
                expect(screen.getTextContent().split(/\s+/)).not.toContain('filed-session');
                expect(screen.getTextContent()).toContain('unfiled-session');
            });
            await act(async () => {
                expect(await executor.execute('session.list.view.reset', {}, context)).toMatchObject({ ok: true });
            });
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId(outsideHint)).toBeNull();
                expect(screen.getTextContent().split(/\s+/)).toContain('filed-session');
            });
        } finally {
            await screen.unmount();
            for (const key of changedKeys()) {
                const previous = before[key];
                if (previous === undefined) collapsedGroupsState.remove(key);
                else collapsedGroupsState.set(key, previous);
            }
        }
    } finally {
        disposeExecutor?.();
        standardCleanup();
        await homes.dispose();
    }
});
