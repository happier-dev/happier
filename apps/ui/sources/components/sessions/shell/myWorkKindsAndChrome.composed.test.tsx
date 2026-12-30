import { act } from 'react';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { router } from 'expo-router';
import { HappierTextLinkButton } from '@happier-dev/plugin-ui/presentation';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import * as subscriptions from '@/sync/domains/state/storageSubscriptions';
import { readWorkflowRunTarget } from '@/sync/domains/workflows/workflowRunRoute';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { useLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { beginHomeArrival, cancelHomeArrival, finishHomeArrival, readHomeArrival } from '@/components/hub/homeArrival';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { MenuRowValue } from '@/components/ui/lists/SelectableRow';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import type { SessionListViewFilterController } from './search/useSessionListViewFilterController';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { PhoneMainTabShell } from '@/components/navigation/shell/PhoneMainTabLine';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storage';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

// The test renderer has no viewport measurements. Real rows still render through the list backend.
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true, memoizeItems: true,
    }).module;
});

vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
const { clearDiscussionRepositoryRegistryForTests } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { SessionsListViewWithFilterController } = await import('@/components/sessions/shell/SessionsList');
const { SessionsListPaneContent } = await import('./SessionsListPaneContent');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { useSessionListViewFilterController } = await import('@/components/sessions/shell/search/useSessionListViewFilterController');

const { clearSessionListViewFilterRetentionForTests } = await import('./search/useSessionListViewFilters');

afterEach(async () => {
    standardCleanup();
    clearSessionListViewFilterRetentionForTests();
    clearDiscussionRepositoryRegistryForTests();
    await homes.reset();
});

function discussionPage(id: string, accountId: string, nextCursor: string | null) {
    return DiscussionListResponseV1Schema.parse({ discussions: [{ id, ownerAccountId: accountId, encryptionMode: 'plain', anchor: null,
        access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
        titleContent: { t: 'plain', v: { v: 1, title: id } }, latestMessage: { id: 'root', localId: id, seq: 1, authorAccountId: accountId,
            accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 },
        messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, openCommentCount: null,
        recentAuthorAccountIds: [accountId], archivedAt: null, capabilities: { postMessages: true, rename: true,
            archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: false, leave: false } }], nextCursor });
}

function reviewPage(id: string, cursor: string | null) {
    return ReviewListResponseV1Schema.parse({ items: [{ reviewId: id, projectSourceId: null, workflowId: null, subjectKind: 'repository',
        sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 1, needsDecision: 0 }, needsYou: { reviewId: id, roundOrdinal: 1, reason: 'review_needs_you',
            needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }], cursor });
}


async function prepareMyWork({ fresh = false, paged = false, workflows = false, serverUrl = 'https://mixed-kinds.test' } = {}) {
    const home = await homes.addHome({ name: 'Home', serverUrl, accountId: 'alice', currentAccount: true, ...(workflows ? { hostedEscrowEnabled: false } : {}) });
    const restore = storage.getState();
    storage.setState({ profileScope: { serverId: home, accountId: 'alice' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const settings = settingsParse(fresh ? {} : {
        ...restore.settings,
        collectionSpacesEnabled: true,
        sessionSpacesEnabled: true,
        collectionSpacesV1: { v: 1, spaces: ['my-work', 'another-space'].map((id, index) => ({
            id, entityKind: 'sessionWork', name: index ? 'Another space' : 'My work',
            icon: { kind: 'icon', name: 'list' },
            filter: normalizeSessionListFilterV1({ scope: 'my_work', homeServerIds: [home], show: ['sessions', 'runs', 'discussions', 'reviews'] }),
            includeNeedsYouEverywhere: false,
            membership: { mode: 'filter_or_manual', tags: [] },
        })) },
    });
    homes.answer(home, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 2 } });
    storage.setState({ settings, settingsVersion: 2, settingsScope: { serverId: home, accountId: 'alice' } });
    homes.answer(home, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { select: (_input, request) => ({
        body: new URL(request.url).searchParams.has('cursor')
            ? discussionPage('later-discussion', 'alice', null)
            : discussionPage('planning-discussion', 'alice', paged ? 'later' : null),
    }) });
    homes.answer(home, 'POST /v1/reviews/list', { select: input => ({
        body: input && typeof input === 'object' && 'cursor' in input
            ? reviewPage('other-review', null)
            : reviewPage('release-review', paged ? 'later-review' : null),
    }) });
    return { home, restore: () => storage.setState({ settings: restore.settings, settingsScope: restore.settingsScope,
        settingsVersion: restore.settingsVersion, profileScope: restore.profileScope, artifacts: restore.artifacts }) };
}

const freshPhoneCredentials = { token: createAccountTokenForTests('alice', { currentAccount: true }) };

function MyWork({ phone = false, firstRun = false, listVisible = true, dataActive = true, fixedShow, onController }: {
    phone?: boolean;
    firstRun?: boolean;
    listVisible?: boolean;
    dataActive?: boolean;
    fixedShow?: 'runs';
    onController?: (controller: SessionListViewFilterController) => void;
}) {
    const controller = useSessionListViewFilterController(undefined, undefined, fixedShow);
    React.useEffect(() => onController?.(controller), [controller, onController]);
    const list = firstRun
        ? <SessionsListPaneContent fallbackGuidanceVariant="phone" pathname="/"
            surfaceOwnership={{ ownerKey: 'phone-root', dataActive }} />
        : listVisible ? <SessionsListViewWithFilterController corpusStorage="active" filterController={controller}
        pathname="/" surfaceOwnership={{ ownerKey: phone ? 'phone-root' : 'sidebar', dataActive }} /> : null;
    return <InjectedAuthProvider credentials={firstRun ? freshPhoneCredentials : { token: 'fixture', secret: '' }}>
        <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
            {phone ? <PhoneMainTabShell>{list}</PhoneMainTabShell> : list}
        </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
    </InjectedAuthProvider>;
}

it('keeps five mounted Reviews idle while another Discussion page arrives', async () => {
    const { home, restore } = await prepareMyWork({ fresh: true, paged: true });
    const indexes = await import('@/sync/domains/sessionList/sessionListIndex');
    const join = vi.spyOn(indexes, 'joinMyWorkReviewsToRuns');
    const filters = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
    const compile = filters.compileSessionListFilterV1;
    const deriveReview = vi.fn();
    const filter = vi.spyOn(filters, 'compileSessionListFilterV1').mockImplementation(input => {
        const match = compile(input);
        return facts => {
            if (facts.kind === 'review') deriveReview();
            return match(facts);
        };
    });
    const rowWork = createCommittedFiberRenderCounter();
    const reviews = Array.from({ length: 5 }, (_, index) => reviewPage(`release-review-${index}`, null).items[0]!);
    homes.answer(home, 'POST /v1/reviews/list', { select: input => ({
        body: input && typeof input === 'object' && 'cursor' in input
            ? reviewPage('later-review', null) : { items: reviews, cursor: 'later-review' },
    }) });
    let controller!: SessionListViewFilterController;
    let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
    const screen = await renderScreenWithHappierUi(
        <React.Profiler id="my-work" onRender={() => { if (readRoot) rowWork.onCommitRoot(readRoot()); }}>
            <MyWork onController={current => { controller = current; }} />
        </React.Profiler>,
    );
    readRoot = readTestRendererRoot(screen.tree.root);
    const loadMore = (kind: 'discussions' | 'reviews') => pressTestInstanceAsync(
        screen.findByTestId(`my-work-source:${kind}:${home}`)!.findAll(node =>
            node.props.testID === 'session-list-query-action:load_more' && typeof node.props.onPress === 'function')[0]!,
    );
    try {
        await waitForHomeGovernance(() => {
            for (const { reviewId } of reviews) expect(screen.findByTestId(`my-work-review:${reviewId}`)).not.toBeNull();
        });
        expect(join).toHaveBeenCalled();
        expect(deriveReview).toHaveBeenCalled();
        join.mockClear();
        deriveReview.mockClear();
        rowWork.start();

        await loadMore('discussions');
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-discussion-row-later-discussion')).not.toBeNull());
        rowWork.stop();
        const { commits, renders, mounts } = rowWork.read();
        expect(commits).toBeGreaterThan(0);
        expect.soft(deriveReview).toHaveBeenCalledTimes(0);
        expect.soft(join).toHaveBeenCalledTimes(0);
        expect.soft(renders.get('ReviewWorkRow') ?? 0).toBe(0);
        expect.soft(mounts.get('ReviewWorkRow') ?? 0).toBe(0);

        await loadMore('reviews');
        await waitForHomeGovernance(() => expect(screen.findByTestId('my-work-review:later-review')).not.toBeNull());
        const title = 'Release checklist';
        await act(async () => storage.getState().applyArtifacts([{
            id: 'later-review', title, sourceServerId: home, header: null, body: null, isDecrypted: true,
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }]));
        expect(screen.getTextContent()).toContain(title);
        await act(async () => controller.setSearchQuery(title));
        expect(screen.findByTestId('my-work-review:later-review')).not.toBeNull();
        expect(screen.findByTestId('my-work-review:release-review-0')).toBeNull();
    } finally {
        await screen.unmount();
        join.mockRestore();
        filter.mockRestore();
        restore();
    }
});

it.each([
    { count: 1, peer: false },
    { count: 5, peer: false },
    { count: 1, peer: true },
    { count: 5, peer: true },
])('opens held Run links from $count Reviews (second Home: $peer) without exact subscriptions', async ({ count, peer }) => {
    const { home, restore } = await prepareMyWork({ fresh: true, workflows: true, serverUrl: `https://mixed-kinds-${count}-${peer}.test` });
    const empty = { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
    homes.answer(home, WORKFLOW_RUN_STORAGE_HTTP_PATH, { body: empty });
    const accountId = peer ? 'bob' : 'alice';
    const targetHome = peer ? await homes.addHome({
        name: 'Another Home', serverUrl: `https://mixed-kinds-other-${count}.test`, accountId, active: false, hostedEscrowEnabled: false,
    }) : home;
    if (peer) await homes.selectHomes([home, targetHome]);
    const runs = Array.from({ length: count }, (_, index) => createWorkflowRunSummaryFixture({
        id: `review-run-${index}`, ownerAccountId: accountId, sourceArtifactId: '10000000-0000-4000-8000-000000000001',
        startedBy: 'user',
        origin: peer && index === 0 ? { kind: 'automation', automationId: 'review-trigger' } : { kind: 'direct' },
    }));
    const definition = createWorkflowDefinitionFixture({
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
    });
    homes.answer(targetHome, WORKFLOW_RUN_STORAGE_HTTP_PATH, { body: await createWorkflowRunListStorageFixture({ runs, definition }) });
    homes.answer(targetHome, 'POST /v1/reviews/list', { body: ReviewListResponseV1Schema.parse({
        items: runs.map(run => ({ ...reviewPage(`linked-${run.id}`, null).items[0], workflowRunId: run.id })),
        cursor: null,
    }) });

    const subscribe = subscriptions.subscribeStoragePaths;
    const exactSubscriptions = new Set<() => void>();
    const subscribed = vi.spyOn(subscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const unsubscribe = subscribe(paths, listener);
        if (!paths.some(path => path[1] === 'workflowRunDetailsById' && path.length === 3)) return unsubscribe;
        exactSubscriptions.add(unsubscribe);
        return () => { exactSubscriptions.delete(unsubscribe); unsubscribe(); };
    });
    const push = vi.spyOn(router, 'push');
    try {
        const screen = await renderScreenWithHappierUi(<MyWork />);
        try {
            const links = () => screen.root.findAllByType(HappierTextLinkButton)
                .filter(link => link.props.label === t('sessionsList.filtersShowRuns'));
            await waitForHomeGovernance(() => {
                for (const run of runs) expect(screen.findByTestId(`my-work-review:linked-${run.id}`)).not.toBeNull();
                expect(links()).toHaveLength(count);
            });
            expect.soft(exactSubscriptions.size).toBe(0);
            const exactReads = () => homes.requestsFor(WORKFLOW_RUN_STORAGE_HTTP_PATH).filter(({ input }) =>
                input && typeof input === 'object' && 'operation' in input && input.operation !== 'list');
            expect.soft(exactReads()).toHaveLength(0);
            for (const link of links()) await pressTestInstanceAsync(link);
            const targets = push.mock.calls.map(([href]) => {
                const url = new URL(String(href), 'https://app.test');
                return { home: url.searchParams.get('serverId'), target: readWorkflowRunTarget({
                    ...Object.fromEntries(url.searchParams), runId: url.pathname.split('/').at(-1),
                }) };
            });
            expect.soft(targets).toEqual(expect.arrayContaining(runs.map(run => ({
                home: targetHome,
                target: run.origin.kind === 'automation' ? { kind: 'occurrence', automationId: run.origin.automationId, runId: run.id }
                    : { kind: 'managed', runId: run.id },
            }))));
            await screen.update(<MyWork dataActive={false} />);
            expect.soft(exactSubscriptions.size).toBe(0);
            expect(exactReads()).toHaveLength(0);
        } finally { await screen.unmount(); }
    } finally {
        subscribed.mockRestore();
        push.mockRestore();
        restore();
    }
});

it('keeps every My work kind reachable when only Discussions and Reviews have rows', async () => {
    const { restore } = await prepareMyWork();
    const screen = await renderScreenWithHappierUi(<MyWork />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-list-kinds:reviews')).not.toBeNull());
        await screen.pressByTestIdAsync('session-list-kinds:reviews');
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-list-kinds:discussions')).not.toBeNull());
        for (const kind of ['discussions', 'sessions', 'runs', 'all']) {
            await screen.pressByTestIdAsync(`session-list-kinds:${kind}`);
            expect(screen.findByTestId(`session-list-kinds:${kind}`)?.props.accessibilityState?.selected).toBe(true);
        }
    } finally { await screen.unmount(); restore(); }
});

it.each(['discussions', 'reviews', 'runs'])('keeps New and Spaces on desktop and the main-screen header on phone for %s', async kind => {
    const { restore } = await prepareMyWork();
    const screen = await renderScreenWithHappierUi(<MyWork />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(`session-list-kinds:${kind}`)).not.toBeNull());
        expect(screen.findByTestId('session-list-new-session:header')).not.toBeNull();
        await screen.pressByTestIdAsync(`session-list-kinds:${kind}`);
        expect(screen.findByTestId('session-list-new-session:header')).not.toBeNull();
        expect(screen.findByTestId('session-list-spaces-band')).not.toBeNull();
        await screen.update(<MyWork phone />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-list-header')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId(`session-list-kinds:${kind}`)?.props.accessibilityState?.selected).toBe(true));
        expect(screen.findByTestId('session-list-space-title')).not.toBeNull();
        expect(screen.findByTestId('session-list-spaces:another-space')).not.toBeNull();
        expect(screen.findByTestId('session-list-view-options-trigger')).not.toBeNull();
    } finally { await screen.unmount(); restore(); }
});

it('keeps the fixed Runs controls on a phone', async () => {
    const { restore } = await prepareMyWork();
    const screen = await renderScreenWithHappierUi(<MyWork phone fixedShow="runs" />);
    try {
        expect(screen.findByTestId('session-list-header')).toBeNull();
        expect(screen.findByTestId('session-list-space-title')).toBeNull();
        expect(screen.findByTestId('session-list-spaces:another-space')).toBeNull();
        expect(screen.findByTestId('session-list-view-options-trigger')).toBeNull();
        expect(screen.findByTestId('session-list-search-input:toggle')).not.toBeNull();
    } finally { await screen.unmount(); restore(); }
});

it('opens and reloads a fresh phone My work with all four kinds selected by default', async () => {
    const { restore } = await prepareMyWork({ fresh: true });
    let controller!: SessionListViewFilterController;
    const myWork = <MyWork phone onController={current => { controller = current; }} />;
    let screen = await renderScreenWithHappierUi(myWork);
    const expectDefault = async () => {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('session-list-header')).not.toBeNull();
            expect(screen.findByTestId('session-list-kinds:all')?.props.accessibilityState?.selected).toBe(true);
        });
        expect(screen.findByTestId('session-list-space-title')).not.toBeNull();
        expect(controller.filters.show).toEqual(['sessions', 'runs', 'discussions', 'reviews']);
    };
    try {
        await expectDefault();
        await screen.pressByTestIdAsync('session-list-kinds:runs');
        expect(controller.filters.show).toEqual(['runs']);
        expect(screen.findByTestId('session-list-header')).not.toBeNull();
        expect(screen.findByTestId('session-list-space-title')).not.toBeNull();
        expect(screen.findByTestId('session-list-view-options-trigger')).not.toBeNull();
        await screen.unmount();

        clearSessionListViewFilterRetentionForTests();
        screen = await renderScreenWithHappierUi(myWork);
        await expectDefault();
    } finally { await screen.unmount(); restore(); }
});

// FO-FR-2: a cold My work drew one skeleton per Discussion and Review source while their first answers were pending.
it('answers a cold My work with the list\'s one loading scene while Discussions and Reviews start, then settles empty', async () => {
    const { home, restore } = await prepareMyWork({ fresh: true });
    // A new Account's Sessions and Workflow Runs answer at once, with none; only Discussions and Reviews are still starting.
    const { isDataReady, sessionListIndexByServerId, sessionListRowsByServerId } = storage.getState();
    storage.getState().applyServerScopedSessionListRows(home, [], { source: 'ordinary', mode: 'replace' });
    storage.setState({ isDataReady: true });
    homes.answer(home, '/v3/automations/runs/workflow-storage', { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
    let release!: () => void;
    const answered = new Promise<void>(resolve => { release = resolve; });
    homes.answer(home, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { respondAfter: answered,
        body: DiscussionListResponseV1Schema.parse({ discussions: [], nextCursor: null }) });
    homes.answer(home, 'POST /v1/reviews/list', { respondAfter: answered,
        body: ReviewListResponseV1Schema.parse({ items: [], cursor: null }) });
    const screen = await renderScreenWithHappierUi(<MyWork />);
    try {
        // The real repositories start from idle and ask their Home; nothing has answered yet.
        await waitForHomeGovernance(() => {
            expect(homes.requests.filter(({ path }) => path.split('?')[0] === DISCUSSION_HTTP_PATHS_V1.collection).length).toBeGreaterThan(0);
            expect(homes.requestsFor('/v1/reviews/list').length).toBeGreaterThan(0);
        });
        expect(screen.findAllHostsByTestId('session-list-skeleton')).toHaveLength(1);
        await act(async () => release());
        await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('session-list-skeleton')).toHaveLength(0));
        expect(screen.findByTestId(`my-work-source:discussions:${home}`)).toBeNull();
        expect(screen.findByTestId(`my-work-source:reviews:${home}`)).toBeNull();
    } finally {
        await screen.unmount();
        restore();
        storage.setState({ isDataReady, sessionListIndexByServerId, sessionListRowsByServerId });
    }
});

it.each([true, false])('keeps the first phone sign-in waiting until Home or assigned work takes over (review present: %s)', async (hasReview) => {
    const { home, restore } = await prepareMyWork({ fresh: true });
    const { isDataReady, sessionListIndexByServerId, sessionListRowsByServerId, machineListByServerId, machineListStatusByServerId } = storage.getState();
    await restoreConnectionToActiveServer(freshPhoneCredentials);
    storage.getState().applyServerScopedSessionListRows(home, [], { source: 'ordinary', mode: 'replace' });
    storage.setState({ isDataReady: true, machineListByServerId: { [home]: [] }, machineListStatusByServerId: { [home]: 'idle' } });
    homes.answer(home, WORKFLOW_RUN_STORAGE_HTTP_PATH, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
    const answer = createDeferred<void>();
    homes.answer(home, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { respondAfter: answer.promise,
        body: DiscussionListResponseV1Schema.parse({ discussions: [], nextCursor: null }) });
    homes.answer(home, 'POST /v1/reviews/list', { respondAfter: answer.promise,
        body: hasReview ? reviewPage('assigned-review', null) : ReviewListResponseV1Schema.parse({ items: [], cursor: null }) });
    const curtain = startTestLaunchCurtain();
    const launchBody = await renderHook(() => useLaunchDestinationBodyMounted());
    beginHomeArrival({ onButton: true });
    const screen = await renderScreenWithHappierUi(<MyWork phone firstRun />);
    const setup = () => ['home-hub-phone-nav-row', 'home-hub.loading', 'home-hub.layout.unavailable']
        .some(testID => screen.findByTestId(testID) != null);
    try {
        await waitForHomeGovernance(() => {
            expect(setup()).toBe(false);
            expect(homes.requestsFor('/v1/reviews/list').length).toBeGreaterThan(0);
            expect(homes.requests.some(({ path }) => path.split('?')[0] === DISCUSSION_HTTP_PATHS_V1.collection)).toBe(true);
        });
        expect(screen.findAllHostsByTestId('session-list-skeleton')).toHaveLength(1);
        expect(readHomeArrival().phase).toBe('waiting');
        expect(launchBody.getCurrent()).toBe(false);

        await act(async () => answer.resolve());
        if (hasReview) {
            await waitForHomeGovernance(() => expect(screen.findByTestId('my-work-review:assigned-review')).not.toBeNull());
            expect(setup()).toBe(false);
            expect(readHomeArrival()).toMatchObject({ phase: 'moving', planet: null });
            expect(launchBody.getCurrent()).toBe(true);
        } else {
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('home-hub-phone-nav-row')).not.toBeNull();
                expect(launchBody.getCurrent()).toBe(true);
            });
            expect(screen.findByTestId('session-list-header')).toBeNull();
        }
    } finally {
        answer.resolve();
        await screen.unmount();
        await launchBody.unmount();
        cancelHomeArrival();
        finishHomeArrival();
        curtain.dispose();
        await disconnectActiveServerConnection();
        restore();
        storage.setState({ isDataReady, sessionListIndexByServerId, sessionListRowsByServerId, machineListByServerId, machineListStatusByServerId });
    }
});

const countMenuLayout = {
    wrapper: CorePluginUiPresentationScope,
    createNodeMock: () => ({
        offsetTop: 0, offsetHeight: 32, offsetWidth: 280,
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 280, height: 32 }),
        focus: () => {},
    }),
};

it('searches for the title produced by the Artifact writer on the Review’s selected Home', async () => {
    const { home, restore } = await prepareMyWork({ fresh: true });
    const selectedHome = await homes.addHome({ name: 'Another Home', serverUrl: 'https://mixed-kinds-other.test', accountId: 'bob' });
    const reviewId = 'other-home-review';
    const title = 'Second Home rollout';
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(selectedHome);
    try {
        await account.createArtifactDocument({ artifactId: reviewId,
            header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title }, body: '{}' });
    } finally { account.dispose(); }
    expect(homes.artifacts(selectedHome).read(reviewId)?.ownerAccountId).toBe('bob');
    homes.answer(selectedHome, 'POST /v1/reviews/list', { body: reviewPage(reviewId, null) });
    await homes.selectHomes([home, selectedHome]);

    let controller!: SessionListViewFilterController;
    const screen = await renderScreenWithHappierUi(<MyWork onController={current => { controller = current; }} />);
    const review = () => screen.findByTestId(`my-work-review:${reviewId}`);
    try {
        await waitForHomeGovernance(() => expect(review()).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(title));
        const pages = homes.requestsFor('/v1/reviews/list').length;
        const headerReads = homes.requestsFor('/v1/artifacts/read');
        expect(headerReads.filter(request => request.serverId === selectedHome).map(request => request.input))
            .toEqual([{ artifactIds: [reviewId], projection: 'headers' }]);
        const headers = headerReads.length;
        await act(async () => controller.setSearchQuery('ROLLOUT second'));
        expect(review()).not.toBeNull();
        expect(screen.findByTestId('my-work-review:release-review')).toBeNull();
        expect(homes.requestsFor('/v1/reviews/list')).toHaveLength(pages);
        expect(homes.requestsFor('/v1/artifacts/read')).toHaveLength(headers);
    } finally { await screen.unmount(); restore(); }
});

it('draws the kind glyphs and the Review age for mixed rows without replacing a participant face', async () => {
    const { home, restore } = await prepareMyWork({ fresh: true });
    const solo = discussionPage('mixed-solo', 'alice', null).discussions[0]!;
    const group = discussionPage('mixed-group', 'alice', null).discussions[0]!;
    homes.answer(home, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { body: {
        discussions: [solo, { ...group, participantAccounts: [{ v: 1, accountId: 'bob', profile: null }] }], nextCursor: null,
    } });
    const screen = await renderScreenWithHappierUi(<MyWork />);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('my-work-review:release-review:kind-mark')).not.toBeNull();
            expect(screen.findByTestId('my-work-review:release-review:age')?.props.children).toBe(formatShortRelativeTime(2));
            expect(screen.findByTestId('session-discussion-row-glyph-mixed-solo')).not.toBeNull();
            expect(screen.findByTestId('session-discussion-row-recent-author-mixed-group-bob')).not.toBeNull();
        });
        // One mark size for every kind in the list, from the shared row identity.
        const glyphSize = (testID: string) => screen.findByTestId(testID)
            ?.findAll(node => typeof node.props.name === 'string' && typeof node.props.size === 'number')[0]?.props.size;
        expect(glyphSize('my-work-review:release-review:kind-mark')).toBeTypeOf('number');
        expect(glyphSize('my-work-review:release-review:kind-mark')).toBe(glyphSize('session-discussion-row-glyph-mixed-solo'));
        await screen.pressByTestIdAsync('session-list-kinds:reviews');
        expect(screen.findByTestId('my-work-review:release-review')).not.toBeNull();
        expect(screen.findByTestId('my-work-review:release-review:kind-mark')).toBeNull();
    } finally { await screen.unmount(); restore(); }
});

it('turns a date group’s disclosure with its fold, closed and open', async () => {
    const { restore } = await prepareMyWork({ fresh: true });
    const screen = await renderScreenWithHappierUi(<MyWork />);
    // The fixture's Discussions and Review share one date group.
    const dateDisclosures = () => screen.findAllByTestId('session-list-header:date:open')
        .filter(node => typeof node.type === 'string').map(node => node.props['aria-expanded']);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('my-work-review:release-review')).not.toBeNull();
            expect(dateDisclosures()).toEqual([true]);
        });
        await screen.pressByTestIdAsync('session-list-header:date:open');
        await waitForHomeGovernance(() => expect(screen.findByTestId('my-work-review:release-review')).toBeNull());
        expect(dateDisclosures(), 'the folded date group reads closed').toEqual([false]);
        await screen.pressByTestIdAsync('session-list-header:date:open');
        await waitForHomeGovernance(() => expect(screen.findByTestId('my-work-review:release-review')).not.toBeNull());
        expect(dateDisclosures(), 'the reopened date group reads open').toEqual([true]);
    } finally { await screen.unmount(); restore(); }
});

it('retains both mixed sources across Project narrowing and counts only title matches on reopen', async () => {
    const { home, restore } = await prepareMyWork({ fresh: true, paged: true });
    const mount = (listVisible = true) => renderScreen(<MyWork onController={capture} listVisible={listVisible} />, countMenuLayout);
    let controller!: SessionListViewFilterController;
    const capture = (current: SessionListViewFilterController) => { controller = current; };
    storage.getState().applyArtifacts([
        { id: 'release-review', title: 'Release checklist' },
        { id: 'other-review', title: 'Quarterly follow-up' },
    ].map<DecryptedArtifact>(({ id, title }) => ({
        id, title, sourceServerId: home, header: null, body: null, isDecrypted: true,
        ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    })));
    let screen = await mount(false);
    const row = (label: string) => screen.root.findAll(node => node.props.title === label && typeof node.props.onPress === 'function')[0];
    const count = (label: string) => {
        expect(row(label)).toBeDefined();
        return row(label)?.findAllByType(MenuRowValue)[0]?.props.value;
    };
    const checkCounts = async (discussions?: string, reviews?: string) => {
        if (screen.findByTestId('session-list-search-input:toggle')) {
            await screen.pressByTestIdAsync('session-list-search-input:toggle');
        }
        await screen.pressByTestIdAsync('session-list-filter-open');
        await waitForHomeGovernance(() => expect(row(t('sessionsList.conditionKinds'))).toBeDefined());
        await pressTestInstanceAsync(row(t('sessionsList.conditionKinds')));
        await waitForHomeGovernance(() => {
            expect(count(t('session.collaboration.discussion.title'))).toBe(discussions);
            expect(count(t('homeSettings.groups.reviews'))).toBe(reviews);
        });
    };
    const source = (kind: 'discussions' | 'reviews') => screen.findByTestId(`my-work-source:${kind}:${home}`);
    const continuation = (kind: 'discussions' | 'reviews') => source(kind)
        ?.findAll(node => node.props.testID === 'session-list-query-action:load_more'
            && typeof node.props.onPress === 'function')[0];
    const discussionRow = (id: string) => screen.findByTestId(`session-discussion-row-${id}`);
    const reviewRow = (id: string) => screen.findByTestId(`my-work-review:${id}`);
    const mixedRequests = () => homes.requests.filter(({ path }) => path.split('?')[0] === DISCUSSION_HTTP_PATHS_V1.collection
        || path === '/v1/reviews/list').length;
    const selectProject = () => controller.updateFilters(current => ({ ...current, projects: {
        include: [{ serverId: home, projectKey: 'unrelated-project' }], exclude: [],
    } }));
    const clearProject = () => controller.updateFilters(current => ({ ...current, projects: undefined }));
    try {
        await waitForHomeGovernance(() => expect(controller.queryHomes.map(entry => entry.serverId)).toContain(home));
        await act(async () => selectProject());
        await screen.update(<MyWork onController={capture} />);
        await checkCounts();
        expect(mixedRequests()).toBe(0);
        await screen.unmount();
        screen = await mount();
        await act(async () => clearProject());
        await waitForHomeGovernance(() => {
            expect(discussionRow('planning-discussion')).not.toBeNull();
            expect(reviewRow('release-review')).not.toBeNull();
        });
        expect(mixedRequests()).toBe(2);
        await checkCounts();
        await screen.unmount();
        screen = await mount();

        await act(async () => selectProject());
        expect(discussionRow('planning-discussion')).toBeNull();
        expect(reviewRow('release-review')).toBeNull();
        expect(source('discussions')).toBeNull();
        expect(source('reviews')).toBeNull();
        await checkCounts();
        expect(mixedRequests()).toBe(2);
        await screen.unmount();
        screen = await mount();

        await act(async () => clearProject());
        await waitForHomeGovernance(() => {
            expect(discussionRow('planning-discussion')).not.toBeNull();
            expect(reviewRow('release-review')).not.toBeNull();
            expect(continuation('discussions')).toBeDefined();
            expect(continuation('reviews')).toBeDefined();
        });
        expect(mixedRequests()).toBe(2);
        await pressTestInstanceAsync(continuation('discussions')!);
        await pressTestInstanceAsync(continuation('reviews')!);
        await waitForHomeGovernance(() => {
            expect(discussionRow('later-discussion')).not.toBeNull();
            expect(reviewRow('other-review')).not.toBeNull();
        });
        await checkCounts('2', '2');

        await screen.unmount();
        screen = await mount();
        await act(async () => controller.setSearchQuery('Checklist RELEASE'));
        await waitForHomeGovernance(() => {
            expect(reviewRow('release-review')).not.toBeNull();
            expect(reviewRow('other-review')).toBeNull();
            expect(discussionRow('planning-discussion')).toBeNull();
            expect(discussionRow('later-discussion')).toBeNull();
        });
        await checkCounts('0', '1');
        expect(mixedRequests()).toBe(4);

        await act(async () => storage.getState().applyArtifacts([{
            id: 'release-review', sourceServerId: home, title: null, isDecrypted: false,
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            storageMode: 'e2ee', headerVersion: 2, bodyVersion: 1, seq: 2, createdAt: 1, updatedAt: 3,
        }]));
        await waitForHomeGovernance(() => {
            expect(reviewRow('release-review')).toBeNull();
            expect(count(t('homeSettings.groups.reviews'))).toBeUndefined();
        });
        expect(mixedRequests()).toBe(4);
    } finally { await screen.unmount(); restore(); }
});
