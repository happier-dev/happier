import * as React from 'react';
import { Icon } from '@/components/ui/icons/Icon';
import { Dimensions, Platform, StyleSheet } from 'react-native';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4-mini';
import { checkCollectionFilterValue, readCollectionFilterProperty, readMountedCollectionFilter } from '@/dev/testkit/harness/collectionFilterDriver';
import '@/sync/ops/actions/defaultActionExecutor';
import { renderScreen as renderBareScreen } from '@/dev/testkit/render/renderScreen';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createSessionFixture } from '@/dev/testkit';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { createScmCapabilities, ScmWorkingSnapshotSchema, type ScmWorkspaceWatchRequest, type ScmWorkspaceWatchResponse } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { getReviewListSnapshot, retireReviewList, reviewListKey } from '@/sync/store/domains/reviews/list';
import { refreshReviewList } from '@/sync/engine/reviews/list';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { WorkspaceRouteBody } from '@/app/(app)/reviews';
import { ReviewsListHost } from './ReviewsListHost';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { reviewRowFact, ReviewRowFactText } from './list/reviewRowFact';
import { workflowRunListWindowStoreKey } from '@/sync/store/domains/workflowRuns';
import { findHomeHubBuiltinSection } from '@/components/hub/homeHubSections';
import { presentReadyHome } from '@/components/hub/homeArrival';
import { HOME_HUB_BUILTIN_DEFINITIONS, getHomeHubDefaultLayoutV1, resolveHomeHubLayout } from '@/components/hub/layout/homeHubLayout';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';
import { t } from '@/text';
import { createDefaultCollectionSpaceV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1 } from '@happier-dev/protocol/collections/spaces/collectionSpaceEnablementV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { UniversalSearchRuntimeProvider, type UniversalSearchRuntime } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ResourceSpaceMembershipMutationV1Schema } from '@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1';
import { readReviewList } from '@/sync/api/reviews/list';
import { reviewRoundEvidenceKeyV1, ReviewListRequestV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { SideChatLauncherReserveContext } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { readPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { ActionInputForm } from '@/components/plugins/actions/actionInputForm';

const routerPush = vi.hoisted(() => vi.fn());
const membershipAlert = vi.hoisted(() => vi.fn());
const modalShow = vi.hoisted(() => vi.fn((_config: { component: { name?: string }; props?: Record<string, unknown> }) => 'review-start-sheet'));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { alert: membershipAlert, show: modalShow as never } }).module);
// RN's physical recycler is absent from Test Renderer; keep real Collection rows beneath it.
vi.mock('react-native', async () => {
    const lists = await import('@/dev/testkit/mocks/virtualizedList');
    return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        ...lists.createCapturingFlatListMock().module,
        ...lists.createCapturingSectionListMock().module,
    });
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Menus and editors on this page render inline under Test Renderer (no window).
vi.mock('@/components/ui/popover/Popover', async original => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
// A phone shows the same menus in the real sheet, whose layers need a document.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const routePathname = vi.hoisted(() => ({ value: '/reviews' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => routePathname.value, router: { push: routerPush } }).module);

// A phone page opens on the shell's Home line, which reads the app's sign-in context.
const SignInContext = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>;
const renderScreen = (element: React.ReactElement) => renderBareScreen(element, { wrapper: SignInContext });

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
let restoreDimensions = () => {};
beforeEach(() => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 900, scale: 1, fontScale: 1 });
    restoreDimensions = () => dimensions.mockRestore();
});
afterEach(async () => { await homes.reset(); routePathname.value = '/reviews'; routerPush.mockClear(); membershipAlert.mockClear(); modalShow.mockClear(); restoreDimensions(); });

/** Whether the search field is on screen: the shared head keeps it mounted, undisplayed, while it waits behind the magnifier. */
function searchFieldShown(screen: Awaited<ReturnType<typeof renderScreen>>): boolean {
    const field = screen.findHostByTestId('reviews:search');
    for (let node = field; node; node = node.parent) if (StyleSheet.flatten(node.props.style)?.display === 'none') return false;
    return field !== null;
}

describe('reviewRowFact', () => {
    const row = (patch: Partial<ReviewListResponseV1['items'][number]>, needsYou: Partial<ReviewListResponseV1['items'][number]['needsYou']> = {}) => ({
        reviewId: 'r', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
        currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 2, needsDecision: 0 },
        needsYou: { reviewId: 'r', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
            pendingDecisions: false, canSubmitVerdict: false, ...needsYou }, ...patch,
    }) as ReviewListResponseV1['items'][number];
    it('says one fact: what needs the person, else how the Review came out, and nothing while running', () => {
        expect(reviewRowFact(row({ counts: { total: 3, needsDecision: 2 } }, { needsYou: true, pendingDecisions: true }))).toEqual(
            { label: t('reviewWalkthrough.detail.glanceToDecide', { count: 2 }), tone: 'attention' });
        expect(reviewRowFact(row({}, { needsYou: true, requestedVerdict: true }))).toEqual(
            { label: t('reviewWalkthrough.detail.requestedFromYou'), tone: 'attention' });
        expect(reviewRowFact(row({ counts: { total: 0, needsDecision: 0 } }))?.label).toBe(t('reviewWalkthrough.detail.glanceNoFindings'));
        expect(reviewRowFact(row({}))?.label).toBe(t('reviewWalkthrough.detail.glanceAllDecided'));
        expect(reviewRowFact(row({}, { waitingForRequiredPerson: true }))).toEqual(
            { label: t('reviewWalkthrough.detail.glanceWaitingForRequired'), tone: 'secondary' });
        expect(reviewRowFact(row({ state: 'running', counts: { total: 0, needsDecision: 0 } }))).toBeNull();
    });
    it('uses the earlier round’s findings and falls back to its state when the outcome is uncertain', () => {
        const fact = (hasFinding: boolean | undefined, hasOpenFinding: boolean | null, state: 'completed' | 'partial' = 'completed') => reviewRowFact(
            row({ currentRoundOrdinal: 2, counts: { total: hasFinding ? 2 : 1, needsDecision: 1 } }), false,
            { state, facts: { roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding,
                ...(hasFinding === undefined ? {} : { hasFinding }) } })?.label;
        expect.soft(fact(false, false)).toBe(t('reviewWalkthrough.detail.glanceNoFindings'));
        expect.soft(fact(false, false, 'partial')).toBe(t('reviewWalkthrough.detail.glancePartialNoFindings'));
        expect.soft(fact(true, false)).toBe(t('reviewWalkthrough.detail.glanceAllDecided'));
        expect.soft(fact(undefined, false)).toBe(reviewStateLabel('completed'));
        expect.soft(fact(true, true)).toBe(t('reviewWalkthrough.detail.glanceStillOpen'));
        expect.soft(fact(undefined, true)).toBe(t('reviewWalkthrough.detail.glanceStillOpen'));
        expect.soft(fact(true, null)).toBe(reviewStateLabel('completed'));
    });
    it('marks a failed Review as failed, with its state word and the semantic failure glyph (DESIGN-REVIEWS-OPUS-1128 D)', async () => {
        expect(reviewRowFact(row({ state: 'failed', counts: { total: 1, needsDecision: 1 } },
            { needsYou: true, pendingDecisions: true }))).toEqual(
            { label: t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }), tone: 'attention' });
        const failed = row({ state: 'failed', counts: { total: 0, needsDecision: 0 } });
        expect(reviewRowFact(failed)).toEqual(
            { label: t('reviewWalkthrough.collection.stateFailed'), tone: 'danger', saysState: true });
        const screen = await renderScreen(<ReviewRowFactText item={failed} />);
        try {
            expect(screen.findAll(node => node.props.name === 'warning')).not.toHaveLength(0);
            expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.stateFailed'));
        } finally { await screen.unmount(); }
    });
});

describe('/reviews live host', () => {
    it.each(['list', 'detail', 'summary'] as const)('keeps the %s content beside Home offline recovery until normal Retry succeeds', async (surface) => {
        const serverUrl = 'https://review-offline.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Review offline', accountId: 'alice', currentAccount: true });
        homes.answer(serverId, '/v1/machines', { body: [] });
        const reviewId = 'retained-offline-review';
        const review = {
            reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 1, needsDecision: 1 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: true, requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: true },
        } satisfies ReviewListResponseV1['items'][number];
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [review], cursor: null } });
        const { needsYou, ...metadata } = review;
        homes.answer(serverId, 'POST /v1/reviews/get', { body: { review: metadata, human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou } } });
        homes.answer(serverId, 'POST /v1/reviews/comments', { body: { items: [], cursor: null } });
        homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Retained Review' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request, requestOwnsReachabilityProbes: true, configureSocket: configureConnectedServerSocketBoundary });
        await sync.awaitBootstrapForegroundAcquisition();
        const { ReviewDetailHost } = await import('./detail/ReviewDetailHost');
        const { ReviewSummaryHost } = await import('./summary/ReviewSummaryHost');
        const artifact = { id: reviewId, sourceServerId: serverId, title: 'Retained Review', isDecrypted: true,
            header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1 as const, reviewId, title: 'Retained Review' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
            ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
        const screen = await renderScreen(surface === 'list' ? <ReviewsListHost />
            : surface === 'detail' ? <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />
            : <ReviewSummaryHost reviewId={reviewId} />);
        const expectContent = () => surface === 'list'
            ? expect(screen.findHostByTestId(`reviews:row:${reviewId}`)).not.toBeNull()
            : surface === 'summary' ? expect(screen.findByTestId('review-summary')).not.toBeNull()
            : expect(screen.getTextContent()).toContain('Retained Review');
        try {
            if (surface === 'list') await reportCollectionLayout(screen, 'reviews:list');
            await vi.waitFor(expectContent);
            const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
            // The same physical HTTP boundary as an offline browser's normal connection-menu Retry.
            homes.answer(serverId, '/v1/auth/ping', { select: () => { throw new TypeError('Failed to fetch'); } });
            await act(async () => { await retryActiveServerConnection(); });
            await vi.waitFor(() => expect(storage.getState().endpointStatus).toBe('offline'));
            expect(screen.findByTestId('home-unreachable')).not.toBeNull();
            expectContent();
            homes.answer(serverId, '/v1/auth/ping', { body: {} });
            await screen.pressByTestIdAsync('home-unreachable-retry');
            await vi.waitFor(() => expect({ endpoint: storage.getState().endpointStatus, socket: storage.getState().socketStatus }).toEqual({ endpoint: 'online', socket: 'connected' }));
            expect(screen.findByTestId('home-unreachable')).toBeNull();
            expectContent();
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    /** Home's Reviews section mounted as Home mounts it, over the real Reviews list read for these items. */
    /** `failedReads`: how many first list reads the server refuses before it answers with `items`. */
    async function mountHomeReviews(serverUrl: string, items: ReviewListResponseV1['items'], cursor: string | null, failedReads = 0) {
        const section = findHomeHubBuiltinSection('reviews');
        expect(section, 'Home registers the Reviews consumer').not.toBeNull();
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const state = { reads: 0 };
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            state.reads++;
            return state.reads <= failedReads ? { status: 500, body: { error: 'internal_error' } } : { body: { items, cursor } };
        } });
        for (const item of items) homes.artifacts(serverId).replaceStoredRow({ id: item.reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: item.reviewId, title: `Exact ${item.reviewId}` }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const viewport = createNearViewportTracker({ quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX, initialViewportHeight: Dimensions.get('window').height });
        // Test Renderer has no native coordinates; only the physical span measurement is stubbed.
        vi.spyOn(viewport, 'measureSpan').mockResolvedValue({ top: 0 });
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            {section!.render({ menu: <React.Fragment />, placeholder: '', frameStyle: 'plain', composerSuggestions: 'none',
                viewport })}
        </PluginSurfaceFocusEligibilityProvider>);
        let withdrawHome: (() => void) | undefined;
        return {
            screen, state,
            arrive: async () => { await act(async () => { withdrawHome = presentReadyHome(); }); },
            dispose: async () => {
                await screen.unmount();
                withdrawHome?.();
                await connection.dispose();
                storage.setState({ profileScope: previousScope });
                publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
            },
        };
    }
    it('puts a running Review that waits for the person before the running ones on Home', async () => {
        const running = ['a', 'b', 'c', 'd', 'e', 'waits'];
        const items: ReviewListResponseV1['items'] = running.map(reviewId => ({
            reviewId, projectSourceId: null, workflowId: null, workflowRunId: `run-${reviewId}`, subjectKind: 'repository', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
        }));
        const home = await mountHomeReviews('https://home-reviews-waiting.example', items, null);
        const { screen } = home;
        const attentionKey = workflowRunListWindowStoreKey('attention', { serverId: getActiveServerSnapshot().serverId, accountId: 'alice' });
        const previousWindows = storage.getState().workflowRunListWindows;
        try {
            await act(async () => storage.setState(state => ({ workflowRunListWindows: { ...state.workflowRunListWindows,
                [attentionKey]: { runIds: ['run-waits'], nextCursor: null, loaded: true } } })));
            await home.arrive();
            await vi.waitFor(() => expect(screen.findByTestId('reviews:home')).not.toBeNull());
            await reportCollectionLayout(screen, 'reviews:home');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:home:row:waits')).not.toBeNull());
            expect(screen.findHostByTestId('reviews:home:row:d')).not.toBeNull();
            // Home shows five; the last running one gives its place.
            expect(screen.findHostByTestId('reviews:home:row:e')).toBeNull();
        } finally {
            storage.setState({ workflowRunListWindows: previousWindows });
            await home.dispose();
        }
    });
    it('opens actionable Reviews after Home arrival without a second toolbar or automatic page drain', async () => {
        expect(resolveHomeHubLayout(getHomeHubDefaultLayoutV1(), HOME_HUB_BUILTIN_DEFINITIONS, []).sections)
            .toContainEqual(expect.objectContaining({ id: 'reviews', hidden: false }));
        const items: ReviewListResponseV1['items'] = ['needs', 'running', 'finished'].map(reviewId => ({
            reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: reviewId === 'running' ? 'running' : 'completed', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: reviewId === 'running' ? null : 2, createdAt: 1, updatedAt: 2,
            // An aggregate pending count does not make a Review need this person's decision.
            counts: { total: 8, needsDecision: 8 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: reviewId === 'needs', requestedVerdict: reviewId === 'needs', pendingDecisions: false,
                canSubmitVerdict: reviewId === 'needs' },
        }));
        const home = await mountHomeReviews('https://home-reviews.example', items, 'next-page');
        const { screen, state } = home;
        try {
            expect(state.reads).toBe(0);
            expect(screen.findHostByTestId('reviews:home')).toBeNull();
            await home.arrive();
            await vi.waitFor(() => expect(screen.findByTestId('reviews:home')).not.toBeNull());
            await reportCollectionLayout(screen, 'reviews:home');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:home:row:needs')).not.toBeNull());
            expect(screen.findHostByTestId('reviews:home:row:running')).not.toBeNull();
            expect(screen.findHostByTestId('reviews:home:row:finished')).toBeNull();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Exact needs'));
            const serverId = getActiveServerSnapshot().serverId;
            const artifactReads = () => homes.requests.filter(request => request.path === '/v1/artifacts/read'
                && request.serverId === serverId).map(request => request.input);
            expect(artifactReads()).toEqual([{ artifactIds: ['needs', 'running'], projection: 'headers' }]);
            const runningBodyReads = homes.requests.filter(request => request.serverId === serverId && (
                request.path === '/v1/artifacts/running'
                || (request.path === '/v1/artifacts/read'
                    && (request.input as { projection?: string })?.projection !== 'headers'
                    && (request.input as { artifactIds?: string[] })?.artifactIds?.includes('running'))
            ));
            expect(runningBodyReads).toHaveLength(0);
            // Home's section is one short list under its own title (U8 G2): no bands, the whole collection one press away.
            expect(screen.getTextContent()).toContain(t('homeSettings.groups.reviews'));
            expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.collection.needsYourDecision'));
            expect(screen.findByTestId('reviews:scope-line')).toBeNull();
            expect(state.reads).toBe(1);
            await screen.pressByTestIdAsync('reviews:home:row:needs');
            expect(routerPush).toHaveBeenCalledWith(reviewViewRoute('needs'));
            expect(screen.findHostByTestId('reviews:home:continuation:all')?.props.accessibilityLabel)
                .toBe(t('reviewWalkthrough.collection.showAll', { count: 2 }));
            await screen.pressByTestIdAsync('reviews:home:continuation:all');
            expect(routerPush).toHaveBeenLastCalledWith('/reviews');
            expect(state.reads).toBe(1);
            // The Reviews list producer now marks the previously finished Review as needing this person's decision.
            homes.answer(serverId, 'POST /v1/reviews/list', { body: { cursor: null, items: items.map(item =>
                item.reviewId === 'finished' ? { ...item, needsYou: { ...item.needsYou, needsYou: true,
                    requestedVerdict: true, canSubmitVerdict: true } } : item,
            ) } });
            await act(async () => publishHomeAccountChange(serverId, ['finished'], {
                changeKinds: ['artifact'], artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
            }));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Exact finished'));
            expect(artifactReads()).toEqual([
                { artifactIds: ['needs', 'running'], projection: 'headers' },
                { artifactIds: ['finished'], projection: 'headers' },
            ]);
        } finally {
            await home.dispose();
        }
    });
    it('draws no Reviews section on Home for an Account with no Reviews: the invitation belongs to /reviews (U7b D-7)', async () => {
        const home = await mountHomeReviews('https://home-reviews-empty.example', [], null);
        const { screen, state } = home;
        try {
            await home.arrive();
            await vi.waitFor(() => expect(state.reads).toBe(1));
            await flushHookEffects();
            expect(screen.findHostByTestId('reviews:home')).toBeNull();
            expect(screen.getTextContent()).not.toContain(t('homeSettings.groups.reviews'));
            expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.emptyTitle'));
        } finally {
            await home.dispose();
        }
    });
    it('keeps the Home Reviews section when an empty page has a continuation', async () => {
        const home = await mountHomeReviews('https://home-reviews-partial.example', [], 'next-page');
        const { screen, state } = home;
        try {
            await home.arrive();
            await vi.waitFor(() => expect(state.reads).toBe(1));
            await flushHookEffects();
            expect(screen.findHostByTestId('reviews:home')).not.toBeNull();
            expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.emptyTitle'));
            await screen.pressByTestIdAsync('reviews:home:continuation:all');
            expect(routerPush).toHaveBeenLastCalledWith('/reviews');
        } finally {
            await home.dispose();
        }
    });
    it('keeps the Reviews section on Home when its first read fails, with the failure and its Retry (U7b D-7 control)', async () => {
        const items: ReviewListResponseV1['items'] = [{
            reviewId: 'needs', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 1, needsDecision: 1 }, needsYou: { reviewId: 'needs', roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: true, requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true },
        }];
        const home = await mountHomeReviews('https://home-reviews-failed.example', items, null, 1);
        const { screen, state } = home;
        try {
            await home.arrive();
            await vi.waitFor(() => expect(state.reads).toBe(1));
            await flushHookEffects();
            // A failed read is not an empty Account: the section stays, says so, and offers Retry.
            expect(screen.findHostByTestId('reviews:home')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('homeSettings.groups.reviews'));
            expect(screen.getTextContent()).toContain(t('pluginSurfaces.state.namedFailed', { name: t('homeSettings.groups.reviews') }));
            const retryLabel = t('common.retry');
            const retry = screen.root.findAll(node => typeof node.props.onPress === 'function' && (node.props.accessibilityLabel === retryLabel
                || node.findAll(child => child.children.includes(retryLabel)).length > 0)).at(-1);
            expect(retry, 'the failure offers Retry').toBeDefined();
            await act(async () => { await retry!.props.onPress(); });
            await vi.waitFor(() => expect(state.reads).toBe(2));
            await vi.waitFor(() => expect(screen.findHostByTestId('reviews:home:row:needs')).not.toBeNull());
        } finally {
            await home.dispose();
        }
    });
    it('marks the Review its own address opened beside the column, not only the latest', async () => {
        const serverUrl = 'https://reviews-open-row.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews open row', accountId: 'alice', currentAccount: true });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { cursor: null, items: ['latest', 'older'].map(reviewId => ({
            reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
            currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
                pendingDecisions: false, canSubmitVerdict: false } })) } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        routePathname.value = '/reviews/older';
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <ReviewsListHost surface="column" />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            const selected = (id: string) => screen.root.findAll(node => typeof node.type === 'string'
                && (node.props['aria-selected'] === true || node.props.accessibilityState?.selected === true)
                && (node.props.testID === `reviews:column:row:${id}` || node.findAll(child => child.props.testID === `reviews:column:row:${id}`).length > 0)).length > 0;
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:column:row:older')).not.toBeNull());
            expect([selected('latest'), selected('older')]).toEqual([false, true]);
        } finally {
            await screen.unmount();
            await connection.dispose();
        }
    });
    it.each([true, false])('beside the column at 1440 opens the latest Review in place and keeps the view controls on the column (Reviews=%s)', async hasReviews => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = `https://reviews-latest-${hasReviews}.example`;
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews latest', accountId: 'alice', currentAccount: true });
        const row = (reviewId: string): ReviewListResponseV1['items'][number] => ({
            reviewId, projectSourceId: null, workflowId: null, subjectKind: reviewId === 'latest' ? 'pull_request' : 'comparison',
            ...(reviewId === 'older' ? { sourceSessionId: 'review-session' } : {}), sourceKind: 'direct', state: 'completed',
            currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
                pendingDecisions: false, canSubmitVerdict: false },
        });
        const items = hasReviews ? [row('latest'), row('older'), row('branch'), row('commit')] : [];
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items, cursor: null } });
        const opened: string[] = [];
        const detailAnswer = (includeContentArtifact: boolean) => ({ select: (input: unknown) => {
            const reviewId = (input as { reviewId: string }).reviewId;
            opened.push(reviewId);
            const { needsYou, ...review } = row(reviewId);
            return { body: { review, human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou },
                ...(includeContentArtifact
                    ? { contentArtifact: homes.artifacts(serverId).read(reviewId) } : {}) } };
        } });
        homes.answer(serverId, 'POST /v1/reviews/get', detailAnswer(false));
        homes.answer(serverId, 'POST /v1/reviews/get?includeContentArtifact=true', detailAnswer(true));
        homes.answer(serverId, 'POST /v1/reviews/comments', { body: { items: [], cursor: null } });
        for (const item of items) homes.artifacts(serverId).replaceStoredRow({ id: item.reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: item.reviewId, title: `Exact ${item.reviewId}`,
                ...((item.reviewId === 'branch' || item.reviewId === 'commit') ? { comparisonSubjectKind: item.reviewId } : {}) }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const { View } = await import('react-native');
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <View testID="test:shell-column"><ReviewsListHost surface="column" /></View>
                <View testID="test:page"><WorkspaceRouteBody /></View>
            </AppShellColumnContext.Provider>
        </PluginSurfaceFocusEligibilityProvider>);
        const region = (id: string) => screen.findHostByTestId(id)!;
        const inRegion = (id: string, testID: string) => region(id).findAll(node => node.props.testID === testID).length > 0;
        const textIn = (node: { children: readonly (string | { children: readonly unknown[] })[] }): string =>
            node.children.map(child => typeof child === 'string' ? child : textIn(child as never)).join('');
        try {
            // The list's own controls stand at the head of the column it narrows; the page beside it holds none.
            // They are the shared column header: search, view options (Filter… inside) and add, beside the column title.
            await waitForHomeGovernance(() => expect(inRegion('test:shell-column', 'reviews:view-menu')).toBe(true));
            expect(inRegion('test:shell-column', 'reviews:column-list')).toBe(true);
            expect(inRegion('test:shell-column', 'reviews:search:toggle')).toBe(true);
            expect(inRegion('test:page', 'reviews:view-menu')).toBe(false);
            expect(inRegion('test:shell-column', 'reviews:scope-line')).toBe(false);
            expect(inRegion('test:page', 'reviews:list')).toBe(false);
            if (!hasReviews) {
                await waitForHomeGovernance(() => expect(inRegion('test:page', 'reviews:empty:start')).toBe(true));
                expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.columnEmpty'));
                expect(screen.findByTestId('review-detail:header')).toBeNull();
                expect(screen.findAllHostsByTestId('reviews:start')).toHaveLength(0);
                expect(opened).toEqual([]);
                return;
            }
            // No Review open and the list has some: the latest opens in place, without a route write.
            await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:header')).not.toBeNull());
            expect(inRegion('test:page', 'review-detail:header')).toBe(true);
            expect(textIn(region('test:page'))).toContain('Exact latest');
            // The subject's mark leads the header's facts line.
            expect(screen.findHostByTestId('review-detail:header')?.findAllByType(Icon).map(icon => icon.props.name)).toContain('git-pull-request');
            for (const [id, glyph] of [['latest', 'git-pull-request'], ['older', 'chat-circle'], ['branch', 'git-branch'], ['commit', 'git-commit']]) {
                const row = screen.findHostByTestId(`reviews:column:row:${id}`);
                expect(row?.findAllByType(Icon).map(icon => icon.props.name)).toContain(glyph);
            }
            expect(screen.findByTestId('reviews:none-open')).toBeNull();
            expect(opened).toEqual(['latest']);
            const artifactReads = homes.requests.filter(request => request.serverId === serverId && request.path === '/v1/artifacts/read');
            expect(artifactReads).toHaveLength(1);
            const read = artifactReads[0]?.input as { artifactIds: string[]; projection: string };
            expect(read.projection).toBe('headers');
            expect([...read.artifactIds].sort()).toEqual(['branch', 'commit', 'older']);
            await screen.pressByTestIdAsync('review-detail:more.trigger');
            await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:share')).not.toBeNull());
            expect(screen.findByTestId('review-detail:edit-reviewers')).not.toBeNull();
            await screen.pressByTestIdAsync('review-detail:more.trigger');
            expect(inRegion('test:shell-column', 'reviews:add')).toBe(true);
            expect(routerPush).not.toHaveBeenCalled();
            // The column marks the Review open beside it with the Collection's selection (DESIGN.md: selection persists).
            const selectedRows = () => region('test:shell-column').findAll(node => typeof node.type === 'string'
                && (node.props['aria-selected'] === true || node.props.accessibilityState?.selected === true))
                .flatMap(node => ['latest', 'older'].filter(id => node.props.testID === `reviews:column:row:${id}`
                    || node.findAll(child => child.props.testID === `reviews:column:row:${id}`).length > 0));
            await waitForHomeGovernance(() => expect([...new Set(selectedRows())]).toEqual(['latest']));
            // Narrowing the column opens the latest Review that still matches; a filtered-out one never stays open.
            // The filters are one section of the column's View options (the funnel also ends the open field).
            await screen.pressByTestIdAsync('reviews:view-menu');
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:view-menu:filter')).not.toBeNull());
            await screen.pressByTestIdAsync('reviews:view-menu');
            await screen.pressByTestIdAsync('reviews:search:toggle');
            await act(async () => { screen.changeTextByTestId('reviews:search', 'Exact older'); });
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:column:row:latest')).toBeNull());
            await waitForHomeGovernance(() => expect(textIn(region('test:page'))).toContain('Exact older'));
            await waitForHomeGovernance(() => expect([...new Set(selectedRows())]).toEqual(['older']));
            expect(textIn(region('test:page'))).not.toContain('Exact latest');
            await act(async () => { screen.changeTextByTestId('reviews:search', 'matches nothing'); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:none-open')).not.toBeNull());
            expect(screen.findByTestId('review-detail:header')).toBeNull();
            expect(routerPush).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            await connection.dispose();
            restorePopoverGlobals();
        }
    });
    it.each([
        ['phone', 390, 2, false], ['phone-many-groups', 390, 8, false], ['collapsed desktop', 1024, 2, false],
        ['phone on an older Home', 390, 2, true],
    ] as const)('projects the %s collection from per-person attention and shares list, titles and search demand', async (surface, width, sourceCount, olderHome) => {
        const columnVisible = false;
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = `https://review-groups-${surface.replaceAll(' ', '-')}.example`;
        const serverId = await homes.addHome({ serverUrl, name: 'Review groups', accountId: 'alice', currentAccount: true });
        const row = (reviewId: string, projectSourceId: string, state: 'running' | 'completed', needsYou: boolean): ReviewListResponseV1['items'][number] => ({
            reviewId, projectSourceId, workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state,
            currentRoundOrdinal: 1, startedAt: 1, finishedAt: state === 'running' ? null : 2, createdAt: 1, updatedAt: 2,
            counts: { total: 8, needsDecision: 8 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou, requestedVerdict: needsYou, pendingDecisions: false, canSubmitVerdict: needsYou },
        });
        const extraSources = Array.from({ length: sourceCount - 2 }, (_, index) => [`source-extra-${index}`, `Extra project ${index}`] as const);
        const sourceNames = [['source-a', 'Happier'], ['source-b', 'Website'], ...extraSources] as const;
        const items = [row('needs', 'source-a', 'completed', true), row('running', 'source-b', 'running', false),
            row('finished', 'source-a', 'completed', false), row('elsewhere', 'source-b', 'completed', false),
            ...extraSources.map(([id], index) => row(`review-extra-${index}`, id, 'completed', false))];
        for (const item of items) homes.artifacts(serverId).replaceStoredRow({ id: item.reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: item.reviewId, title: `Exact ${item.reviewId}` }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        const legacyList = z.omit(ReviewListRequestV1Schema, { includeRoundEvidence: true });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: rawInput =>
            olderHome && !legacyList.safeParse(rawInput).success
                ? { status: 400, body: { error: 'review_comment_invalid_request' } }
                : { body: { items, cursor: null } } });
        const sourceReads = sourceNames.map(([sourceId, name]) => ({ sourceId, result: { ok: true,
            source: ProjectSourceV1Schema.parse({ id: sourceId, name, revision: 1, audience: [],
                owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' }), canManage: true } }));
        for (const { sourceId, result } of sourceReads) homes.answer(serverId, `/v1/projects/sources/${sourceId}`, { body: result });
        homes.answer(serverId, 'POST /v1/projects/sources/read', olderHome
            ? { status: 404, body: { error: 'Not found', path: '/v1/projects/sources/read', method: 'POST' } }
            : { select: input => {
                const { sourceIds } = input as { sourceIds: string[] };
                return { body: { results: sourceIds.map(sourceId => sourceReads.find(row => row.sourceId === sourceId)) } };
            } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        // Measure the visible collection after the ordinary bootstrap's conservative recovery wake.
        await sync.awaitBootstrapForegroundAcquisition();
        // Machine inventory is an eager Home bootstrap read, independent of this collection's demand.
        await waitForHomeGovernance(() => expect(homes.requests.some(request => new URL(request.path, serverUrl).pathname === '/v1/machines')).toBe(true));
        items.forEach(item => storage.getState().deleteArtifact(item.reviewId));
        const before = homes.requests.length;
        const page = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active} presentationActive={active}>
            <AppShellColumnContext.Provider value={{ present: width > 390, columnVisible }}>
                <WorkspaceRouteBody />{columnVisible ? <ReviewsListHost surface="column" /> : null}
            </AppShellColumnContext.Provider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(page(true));
        try {
            await reportCollectionLayout(screen, 'reviews:list');
            await vi.waitFor(() => expect(screen.findHostByTestId('reviews:row:needs')).not.toBeNull());
            expect(screen.findHostByTestId('reviews:row:running')).not.toBeNull();
            // Without the column the page is the list: nothing opens on its own.
            expect(screen.findByTestId('review-detail:header')).toBeNull();
            expect(routerPush).not.toHaveBeenCalled();
            const prefix = 'reviews:row';
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:finished`)).not.toBeNull());
            expect(screen.findHostByTestId(`${prefix}:elsewhere`)).not.toBeNull();
            if (olderHome) {
                expect(screen.getTextContent()).not.toContain(t('settingsProviders.compatibility.verified'));
                expect(screen.getTextContent()).not.toContain(t('sessionWork.allResults.changed'));
            }
            await vi.waitFor(() => {
                for (const [, name] of sourceNames) expect(screen.getTextContent()).toContain(name);
            });
            expect(screen.findAllHostsByTestId(width === 390 ? 'reviews:header' : 'reviews:scope-line')).toHaveLength(1);
            const reads = () => homes.requests.slice(before);
            expect(reads().filter(request => request.path.split('?')[0] === '/v1/reviews/list').map(request => request.input)).toEqual([
                { limit: 50 },
            ]);
            const paths = () => reads().map(request => new URL(request.path, serverUrl).pathname);
            const sourceRequests = paths().filter(path => path.startsWith('/v1/projects/sources/'));
            expect(paths().filter(path => path === '/v1/projects/sources')).toEqual([]);
            expect(reads().filter(request => request.path === '/v1/artifacts/read').map(request => request.input)).toEqual([
                { artifactIds: items.map(item => item.reviewId).sort(), projection: 'headers' },
            ]);
            await screen.pressByTestIdAsync('reviews:search:toggle');
            await act(async () => { screen.changeTextByTestId('reviews:search', 'Exact needs'); });
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:finished`)).toBeNull());
            expect(screen.findHostByTestId(`${prefix}:needs`)).not.toBeNull();
            await act(async () => { screen.changeTextByTestId('reviews:search', ''); });
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:finished`)).not.toBeNull());
            expect(reads().filter(request => request.path.split('?')[0] === '/v1/reviews/list')).toHaveLength(1);
            expect(reads().filter(request => /comments|machine|rpc/.test(request.path))).toEqual([]);
            for (const item of items) expect(storage.getState().artifacts[item.reviewId]?.body).toBeUndefined();
            await screen.update(page(false));
            const settledReads = reads().length;
            await act(async () => publishHomeAccountChange(serverId, ['needs'], {
                changeKinds: ['artifact'], artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
            }));
            expect(reads()).toHaveLength(settledReads);
            console.info('REVIEW_LIST_SOURCE_LABEL_COST', { sourceCount, requests: sourceRequests });
            const expected = ['/v1/projects/sources/read', ...(olderHome ? sourceNames.map(([id]) => `/v1/projects/sources/${id}`) : [])];
            expect([...sourceRequests].sort()).toEqual(expected.sort());
            const input = reads().find(request => request.path === '/v1/projects/sources/read')?.input as { sourceIds?: string[] } | undefined;
            expect(input?.sourceIds?.slice().sort()).toEqual(sourceNames.map(([id]) => id).sort());
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it('opens the bundled exact round through the Account and renders its title without a second Artifact read', async () => {
        const serverUrl = 'https://review-evidence.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Review evidence', accountId: 'alice', currentAccount: true });
        const reviewId = 'addressed-review';
        const scope = { serverId, accountId: 'alice' };
        const subject = { comparisonId: 'a'.repeat(64), source: { kind: 'pullRequest' as const,
            locator: { providerId: 'github', repository: 'example/original', number: 17, headOid: 'a'.repeat(40) } } };
        const address = { reviewId, roundOrdinal: 1 };
        const oldRound = { ordinal: 1, reviewerIds: ['reviewer'], runs: [], startedAt: 1, finishedAt: 2, state: 'completed',
            comparisonId: subject.comparisonId, reviewedHead: subject.source.locator.headOid,
            comparisonCapture: { target: { kind: 'machine', machineId: 'machine' }, input: { cwd: '/repo', ...subject } },
            subjectCoverage: { scope: 'whole', independent: true, filesRead: 10, totalFiles: 10 } };
        homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Addressed review' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [oldRound, {
                ordinal: 2, reviewerIds: ['reviewer'], runs: [], startedAt: 3, finishedAt: null, state: 'running',
            }] }) }) });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: (_rawInput, request) => {
            const ordinal = new URL(request.url).searchParams.has('includeRoundEvidence') ? 2 : 1;
            return { body: { items: [{ reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request',
                sourceKind: 'direct', state: 'running', currentRoundOrdinal: 2, startedAt: 3, finishedAt: null,
                createdAt: 1, updatedAt: 3, counts: { total: 0, needsDecision: 0 },
                needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(homes.artifacts(serverId).read(reviewId)),
                    rounds: [{ roundOrdinal: ordinal, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] },
            }], cursor: null } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        storage.getState().deleteArtifact(reviewId);
        const before = homes.requests.length;
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Addressed review'));
            const key = reviewRoundEvidenceKeyV1(address);
            const result = await readReviewList(scope, { reviewIds: [reviewId], includeRoundEvidence: [address], limit: 50 },
                new AbortController().signal);
            expect(result.kind === 'completed' && result.value.evidenceByRound?.get(key)).toMatchObject({
                kind: 'checked', roundOrdinal: 1, outcome: 'completed', coverage: { filesRead: 10, totalFiles: 10 },
            });
            expect(homes.requests.slice(before).filter(request => request.path === '/v1/artifacts/read')).toEqual([]);
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it.each([1440, 390])('tells Reviews of one folder apart by who asked, with the reviewers as marks and no state beside an outcome (%s)', async width => {
        vi.mocked(Dimensions.get).mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = `https://review-askers-${width}.example`;
        const serverId = await homes.addHome({ serverUrl, name: 'Review askers', accountId: 'alice', currentAccount: true });
        const title = 'master \u00B7 Working tree changes \u00B7 shop';
        const person = { actorKind: 'person', accountId: 'alice' };
        const reviews = [
            { reviewId: 'own', sourceSessionId: 'cart-session', requestedBy: person, asker: 'Fix the cart total' },
            { reviewId: 'agent', sourceSessionId: null, requestedBy: { actorKind: 'agent', sessionId: 'login-session' }, asker: 'Tidy the login page' },
            { reviewId: 'page', sourceSessionId: null, requestedBy: person, asker: t('sessionsList.library.starter.you') },
            { reviewId: 'colleague', sourceSessionId: 'cart-session', requestedBy: { actorKind: 'person', accountId: 'bob' }, asker: null },
        ];
        const items = reviews.map(({ reviewId, sourceSessionId, requestedBy }): ReviewListResponseV1['items'][number] => {
            homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
                publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
                createdAt: 1, updatedAt: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title, requestedBy }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [{
                    ordinal: 1, reviewerIds: ['step-1-reviewer-1'], reviewerDisplayNames: { 'step-1-reviewer-1': 'Claude' },
                    reviewerAgentIds: { 'step-1-reviewer-1': 'happier.agent.claude/claude' }, runs: [], startedAt: 1, finishedAt: 2, state: 'completed',
                }] }) }) });
            return { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
                ...(sourceSessionId ? { sourceSessionId } : {}), state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
                createdAt: 1, updatedAt: 2, counts: { total: 2, needsDecision: 2 },
                needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
                    requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false },
                roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(homes.artifacts(serverId).read(reviewId)),
                    rounds: [{ roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: true }] } };
        });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items, cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        const previousSessions = storage.getState().sessions;
        storage.setState({ sessions: { ...previousSessions, ...Object.fromEntries([['cart-session', 'Fix the cart total'], ['login-session', 'Tidy the login page']]
            .map(([id, name]) => [id, createSessionFixture({ id, serverId, metadata: { path: '/shop', host: 'computer', summary: { text: name!, updatedAt: 1 } } })])) } });
        const before = homes.requests.length;
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await reportCollectionLayout(screen, 'reviews:list');
            const row = (id: string) => screen.findHostByTestId(`reviews:row:${id}`);
            const label = (id: string) => row(id)?.props.accessibilityLabel as string;
            await waitForHomeGovernance(() => expect(label('own')).toContain(title));
            for (const { reviewId, asker } of reviews) {
                if (asker) expect(label(reviewId)).toContain(asker);
                expect(label(reviewId)).toContain('Claude');
                expect(label(reviewId)).not.toContain(t('reviewWalkthrough.collection.stateCompleted'));
            }
            // Another person's Review is never put down to the viewer or to a Session.
            expect(label('colleague')).not.toContain('Fix the cart total');
            expect(label('colleague')).not.toContain(t('sessionsList.library.starter.you'));
            const text = screen.getTextContent();
            // The lab's phone row says the outcome only.
            for (const name of ['Fix the cart total', 'Tidy the login page']) {
                if (width === 1440) expect(text).toContain(name);
                else expect(text).not.toContain(name);
            }
            expect(text).not.toContain('Claude');
            expect(screen.root.findAll(node => node.props.agentId === 'claude').length > 0).toBe(width === 1440);
            expect(text).not.toContain(t('reviewWalkthrough.collection.stateCompleted'));
            expect(homes.requests.slice(before).filter(request => /principals|cart-session|login-session|artifacts\/read/.test(request.path)).map(request => request.path)).toEqual([]);
        } finally { await screen.unmount(); await connection.dispose(); storage.setState({ sessions: previousSessions }); }
    });
    it('uses the existing SCM observations for two mounted Reviews and drops evidence when an observation goes away', async () => {
        const serverUrl = 'https://review-observations.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Review observations', accountId: 'alice', currentAccount: true });
        const machineId = 'machine';
        const reviewedHead = 'a'.repeat(40);
        const providerId = 'happier.scm.forge.github/github';
        const reviews = ['first', 'second'].map(name => ({
            reviewId: `review-${name}`, rootPath: `/workspace/${name}`, repository: `owner/${name}`,
        }));
        const items = reviews.map(({ reviewId, rootPath, repository }): ReviewListResponseV1['items'][number] => {
            const comparisonId = 'a'.repeat(64);
            const source = { kind: 'pullRequest', locator: { providerId: 'github', repository,
                number: 17, headOid: reviewedHead } };
            homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
                publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
                createdAt: 1, updatedAt: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: reviewId }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [{
                    ordinal: 1, reviewerIds: ['reviewer'], runs: [], startedAt: 1, finishedAt: 2, state: 'completed',
                    comparisonId, reviewedHead, comparisonCapture: { target: { kind: 'machine', machineId },
                        input: { cwd: rootPath, comparisonId, source } },
                    subjectCoverage: { scope: 'whole', independent: true, filesRead: 2, totalFiles: 2 },
                }] }) }) });
            return { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request',
                sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
                createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
                needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(homes.artifacts(serverId).read(reviewId)),
                    rounds: [{ roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] } };
        });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: (_rawInput, request) => {
            expect(new URL(request.url).searchParams.get('includeRoundEvidence')).toBe('true');
            return { body: { items, cursor: null } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        const scope = (rootPath: string) => ({ serverId, machineId, rootPath });
        const snapshotFor = ({ rootPath, repository }: typeof reviews[number], headSha: string) => {
            const provider = { id: providerId, kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
                nameWithOwner: repository, repositoryWebUrl: `https://github.com/${repository}` };
            const now = Date.now();
            return ScmWorkingSnapshotSchema.parse({
                projectKey: `${machineId}:${rootPath}`, fetchedAt: now,
                repo: { isRepo: true, rootPath, backendId: 'git', mode: '.git' },
                capabilities: createScmCapabilities({ readStatus: true, readPullRequestStatus: true }),
                branch: { head: 'work', upstream: null, ahead: 0, behind: 0, detached: false },
                hasConflicts: false, entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                    includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                pullRequestStatus: { provider, headBranch: 'work', baseBranch: 'main', authState: 'authenticated',
                    checkedAt: now, cacheTtlMs: 30000,
                    openPullRequest: { provider, number: 17, title: 'Changes', url: `https://github.com/${repository}/pull/17`,
                        headSha, headBranch: 'work', baseBranch: 'main', state: 'open' } },
            });
        };
        const snapshots = new Map(reviews.map((review, index) => [review.rootPath,
            snapshotFor(review, index === 0 ? reviewedHead : 'b'.repeat(40))]));
        const changes = new Map<string, ReturnType<typeof createDeferred<ScmWorkspaceWatchResponse>>>();
        const scmReads: string[] = [];
        const { scmStatusSync } = await import('@/scm/scmStatusSync');
        const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const originalCall = transport.machineRpcWithServerScope;
        const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
        const boundary = createServerScopedMachineRpcBoundaryMock(async request => {
            if (request.machineId !== machineId || request.serverId !== serverId) return originalCall(request);
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const { cwd } = request.payload as { cwd: string };
                scmReads.push(cwd);
                return { success: true, snapshot: snapshots.get(cwd) };
            }
            if (request.method !== RPC_METHODS.SCM_WORKSPACE_WATCH) return originalCall(request);
            const { directory, observationOnly, sinceRevision } = request.payload as ScmWorkspaceWatchRequest;
            if (!observationOnly && sinceRevision === undefined) return { status: 'ready', revision: 1 };
            const pending = createDeferred<ScmWorkspaceWatchResponse>(request.signal);
            if (!observationOnly) changes.set(directory, pending);
            return await pending.promise;
        });
        const rpc = vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(boundary.machineRpcWithServerScope);
        for (const { rootPath } of reviews) await scmStatusSync.invalidateFromUserAndAwait(scope(rootPath));
        const releases = reviews.map(({ rootPath }) => scmStatusSync.retainAutoRefresh({
            scope: scope(rootPath), intervalMs: 0, refreshOnRetain: false,
        }));
        await vi.waitFor(() => expect(changes.size).toBe(2));
        for (const { rootPath } of reviews) await scmStatusSync.getWorkspaceSync(scope(rootPath)).awaitQueue();
        const readCount = scmReads.length;
        const before = homes.requests.length;
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await reportCollectionLayout(screen, 'reviews:list');
            const label = (name: string) => screen.findHostByTestId(`reviews:row:review-${name}`)?.props.accessibilityLabel;
            const verified = t('settingsProviders.compatibility.verified');
            const changed = t('sessionWork.allResults.changed');
            await waitForHomeGovernance(() => expect(label('first')).toContain('review-first'));
            expect(label('first')).toContain(verified);
            expect(label('second')).toContain(changed);
            await act(async () => {
                const second = reviews[1];
                snapshots.set(second.rootPath, snapshotFor(second, reviewedHead));
                changes.get(second.rootPath)!.resolve({ status: 'changed', revision: 2 });
                await flushHookEffects();
                await scmStatusSync.getWorkspaceSync(scope(second.rootPath)).awaitQueue();
            });
            expect(label('second')).toContain(verified);
            const releaseFirst = releases.shift()!;
            await act(async () => releaseFirst());
            expect(storage.getState().getWorkspaceScmSnapshot(scope(reviews[0].rootPath))).not.toBeNull();
            expect(label('first')).not.toContain(verified);
            expect(label('first')).not.toContain(changed);
            expect(label('second')).toContain(verified);
            expect(scmReads.slice(readCount)).toEqual([reviews[1].rootPath]);
            const requests = homes.requests.slice(before);
            expect(requests.filter(request => request.path.split('?')[0] === '/v1/reviews/list')).toHaveLength(1);
            expect(requests.filter(request => /artifacts\/read|\/rpc(?:\/|\?|$)/.test(request.path))).toEqual([]);
        } finally {
            await screen.unmount();
            for (const release of releases) release();
            for (const { rootPath } of reviews) storage.getState().updateWorkspaceScmSnapshot(scope(rootPath), null);
            rpc.mockRestore();
            await connection.dispose();
        }
    });
    it('withholds a cached PR head until the newly enrolled watch confirms its snapshot', async () => {
        const serverUrl = 'https://review-observations.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Review observations', accountId: 'alice', currentAccount: true });
        const machineId = 'machine';
        const reviewedHead = 'a'.repeat(40);
        const providerId = 'happier.scm.forge.github/github';
        const reviews = ['first', 'second'].map(name => ({
            reviewId: `review-${name}`, rootPath: `/workspace/${name}`, repository: `owner/${name}`,
        }));
        const items = reviews.map(({ reviewId, rootPath, repository }): ReviewListResponseV1['items'][number] => {
            const comparisonId = 'a'.repeat(64);
            const source = { kind: 'pullRequest', locator: { providerId: 'github', repository,
                number: 17, headOid: reviewedHead } };
            homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
                publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
                createdAt: 1, updatedAt: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: reviewId }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [{
                    ordinal: 1, reviewerIds: ['reviewer'], runs: [], startedAt: 1, finishedAt: 2, state: 'completed',
                    comparisonId, reviewedHead, comparisonCapture: { target: { kind: 'machine', machineId },
                        input: { cwd: rootPath, comparisonId, source } },
                    subjectCoverage: { scope: 'whole', independent: true, filesRead: 2, totalFiles: 2 },
                }] }) }) });
            return { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request',
                sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
                createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
                needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(homes.artifacts(serverId).read(reviewId)),
                    rounds: [{ roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] } };
        });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: (_rawInput, request) => {
            expect(new URL(request.url).searchParams.get('includeRoundEvidence')).toBe('true');
            return { body: { items, cursor: null } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        const scope = (rootPath: string) => ({ serverId, machineId, rootPath });
        const snapshotFor = ({ rootPath, repository }: typeof reviews[number], headSha: string) => {
            const provider = { id: providerId, kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
                nameWithOwner: repository, repositoryWebUrl: `https://github.com/${repository}` };
            const now = Date.now();
            return ScmWorkingSnapshotSchema.parse({
                projectKey: `${machineId}:${rootPath}`, fetchedAt: now,
                repo: { isRepo: true, rootPath, backendId: 'git', mode: '.git' },
                capabilities: createScmCapabilities({ readStatus: true, readPullRequestStatus: true }),
                branch: { head: 'work', upstream: null, ahead: 0, behind: 0, detached: false },
                hasConflicts: false, entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                    includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                pullRequestStatus: { provider, headBranch: 'work', baseBranch: 'main', authState: 'authenticated',
                    checkedAt: now, cacheTtlMs: 30000,
                    openPullRequest: { provider, number: 17, title: 'Changes', url: `https://github.com/${repository}/pull/17`,
                        headSha, headBranch: 'work', baseBranch: 'main', state: 'open' } },
            });
        };
        const snapshots = new Map(reviews.map((review, index) => [review.rootPath,
            snapshotFor(review, index === 0 ? reviewedHead : 'b'.repeat(40))]));
        const changes = new Map<string, ReturnType<typeof createDeferred<ScmWorkspaceWatchResponse>>>();
        const scmReads: string[] = [];
        const firstWatchRead = createDeferred<void>();
        let holdFirstWatchRead = false;
        const { scmStatusSync } = await import('@/scm/scmStatusSync');
        const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const originalCall = transport.machineRpcWithServerScope;
        const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
        const boundary = createServerScopedMachineRpcBoundaryMock(async request => {
            if (request.machineId !== machineId || request.serverId !== serverId) return originalCall(request);
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const { cwd } = request.payload as { cwd: string };
                scmReads.push(cwd);
                if (holdFirstWatchRead && cwd === reviews[0].rootPath) await firstWatchRead.promise;
                return { success: true, snapshot: snapshots.get(cwd) };
            }
            if (request.method !== RPC_METHODS.SCM_WORKSPACE_WATCH) return originalCall(request);
            const { directory, observationOnly, sinceRevision } = request.payload as ScmWorkspaceWatchRequest;
            if (!observationOnly && sinceRevision === undefined) return { status: 'ready', revision: 1 };
            const pending = createDeferred<ScmWorkspaceWatchResponse>(request.signal);
            if (!observationOnly) changes.set(directory, pending);
            return await pending.promise;
        });
        const rpc = vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(boundary.machineRpcWithServerScope);
        for (const { rootPath } of reviews) await scmStatusSync.invalidateFromUserAndAwait(scope(rootPath));
        holdFirstWatchRead = true;
        snapshots.set(reviews[0].rootPath, snapshotFor(reviews[0], 'b'.repeat(40)));
        const releases = reviews.map(({ rootPath }) => scmStatusSync.retainAutoRefresh({
            scope: scope(rootPath), intervalMs: 0, refreshOnRetain: false,
        }));
        await vi.waitFor(() => expect(changes.size).toBe(2));
        await scmStatusSync.getWorkspaceSync(scope(reviews[1].rootPath)).awaitQueue();
        await vi.waitFor(() => expect(scmReads.filter(path => path === reviews[0].rootPath)).toHaveLength(2));
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await reportCollectionLayout(screen, 'reviews:list');
            const label = (name: string) => screen.findHostByTestId(`reviews:row:review-${name}`)?.props.accessibilityLabel;
            const verified = t('settingsProviders.compatibility.verified');
            const changed = t('sessionWork.allResults.changed');
            await waitForHomeGovernance(() => expect(label('first')).toContain('review-first'));
            expect(label('second')).toContain(changed);
            expect(label('first')).not.toContain(verified);
            expect(label('first')).not.toContain(changed);
            await act(async () => {
                firstWatchRead.resolve(undefined);
                await scmStatusSync.getWorkspaceSync(scope(reviews[0].rootPath)).awaitQueue();
            });
            expect(label('first')).toContain(changed);
        } finally {
            firstWatchRead.resolve(undefined);
            await screen.unmount();
            for (const release of releases) release();
            for (const { rootPath } of reviews) storage.getState().updateWorkspaceScmSnapshot(scope(rootPath), null);
            rpc.mockRestore();
            await connection.dispose();
        }
    });
    it.each([{ width: 390, round: 1, state: 'completed' }, { width: 390, round: 3, state: 'completed' },
        { width: 1440, round: 3, state: 'completed' }, { width: 390, round: 3, state: 'running' }] as const)(
        'names and searches loaded Reviews from their exact Artifact headers and shows later rounds ($width, round $round, $state)', async ({ width, round, state }) => {
        vi.mocked(Dimensions.get).mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = 'https://review-titles.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Review titles', accountId: 'alice', currentAccount: true });
        const reviewId = 'review-header-title';
        homes.artifacts(serverId).replaceStoredRow({ id: reviewId, ownerAccountId: 'alice', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Relay handshake' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [{ reviewId, projectSourceId: null, workflowId: null,
            subjectKind: 'repository', sourceKind: 'direct', state, currentRoundOrdinal: round,
            startedAt: 1, finishedAt: state === 'running' ? null : 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId, roundOrdinal: round, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }], cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        storage.getState().deleteArtifact(reviewId);
        const before = homes.requests.length;
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await reportCollectionLayout(screen, 'reviews:list');
            await vi.waitFor(() => expect(screen.findHostByTestId(`reviews:row:${reviewId}`)).not.toBeNull());
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Relay handshake'));
            expect(screen.findHostByTestId(`reviews:row:${reviewId}`)?.props.accessibilityLabel).toContain('Relay handshake');
            const roundLabel = t('reviewWalkthrough.detail.round', { round });
            if (state === 'running') {
                // A running row has no fact: its visible byline leads with the state; the glyph shows the kind and only
                // the row's accessible name says it (J5 D6).
                expect(screen.getTextContent()).toContain(`${t('reviewWalkthrough.collection.stateRunning')} · ${roundLabel}`);
                expect(screen.getTextContent()).not.toContain(`${t('reviewWalkthrough.collection.subjectRepository')} · `);
                expect(screen.findHostByTestId(`reviews:row:${reviewId}`)?.props.accessibilityLabel)
                    .toContain(t('reviewWalkthrough.collection.subjectRepository'));
            }
            if (round > 1) {
                expect(screen.getTextContent()).toContain(roundLabel);
                expect(screen.findHostByTestId(`reviews:row:${reviewId}`)?.props.accessibilityLabel).toContain(roundLabel);
            } else {
                expect(screen.getTextContent()).not.toContain(roundLabel);
                expect(screen.findHostByTestId(`reviews:row:${reviewId}`)?.props.accessibilityLabel).not.toContain(roundLabel);
            }
            expect(storage.getState().artifacts[reviewId]?.body).toBeUndefined();
            const titleReads = () => homes.requests.slice(before).filter(request => request.path === '/v1/artifacts/read');
            expect(titleReads().map(request => request.input)).toEqual([{ artifactIds: [reviewId], projection: 'headers' }]);
            await screen.pressByTestIdAsync('reviews:search:toggle');
            await act(async () => { screen.changeTextByTestId('reviews:search', 'handshake'); });
            expect(screen.findHostByTestId(`reviews:row:${reviewId}`)).not.toBeNull();
            const artifact = storage.getState().artifacts[reviewId];
            if (!artifact?.isDecrypted) throw new Error('The list must open the canonical header');
            await act(async () => storage.getState().applyArtifacts([{ ...artifact, title: 'Durable review', headerVersion: 2 }]));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(`reviews:row:${reviewId}`)).toBeNull());
            await act(async () => { screen.changeTextByTestId('reviews:search', 'durable'); });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Durable review'));
            expect(titleReads()).toHaveLength(1);
        } finally { await screen.unmount(); await connection.dispose(); }
    });
    it('renders real list metadata and withdraws demand while its retained page is hidden', async () => {
        const serverUrl = 'https://reviews-host.example';
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const attentionKey = workflowRunListWindowStoreKey('attention', { serverId, accountId: 'alice' });
        storage.setState(state => ({ profileScope: { serverId, accountId: 'alice' },
            workflowRunListWindows: { ...state.workflowRunListWindows, [attentionKey]: { runIds: [], nextCursor: null, loaded: true } } }));
        let reads = 0;
        const titleRead = createDeferred<void>();
        homes.answer(serverId, 'POST /v1/artifacts/read', { select: async input => {
            await titleRead.promise;
            const { artifactIds } = input as { artifactIds: string[] };
            return { body: { items: artifactIds.map(artifactId => ({ artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false })) } };
        } });
        const changedAt = Date.now() - 2 * 60 * 60_000;
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            reads++;
            return { body: { items: [{ reviewId: 'review-live', projectSourceId: null, workflowId: null,
                subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
                startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: changedAt, counts: { total: 3, needsDecision: 1 },
                needsYou: { reviewId: 'review-live', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
                { reviewId: 'review-running', projectSourceId: null, workflowId: null, workflowRunId: 'run-waiting', subjectKind: 'repository', sourceKind: 'direct',
                    state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
                    needsYou: { reviewId: 'review-running', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
                { reviewId: 'review-later-round', projectSourceId: null, workflowId: null, workflowRunId: 'run-first', currentRoundWorkflowRunId: 'run-later',
                    subjectKind: 'repository', sourceKind: 'direct',
                    state: 'running', currentRoundOrdinal: 2, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
                    needsYou: { reviewId: 'review-later-round', roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
                        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }], cursor: 'next-page' } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const navigation = { push: routerPush, replace: vi.fn(), back: vi.fn() };
        const page = (visible: boolean, focused = false) => <DestinationInstanceContext.Provider value={{
            tabId: 'reviews', ref: { kind: 'reviews', params: {} }, pathname: '/reviews',
            focused, visible, isFocused: () => focused, navigation,
        }}>
            <PluginSurfaceFocusEligibilityProvider active={focused} presentationActive={visible}>
                <WorkspaceRouteBody />
            </PluginSurfaceFocusEligibilityProvider>
        </DestinationInstanceContext.Provider>;
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(page(false));
        try {
            await act(async () => {});
            expect(reads).toBe(0);
            await screen.update(page(true));
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:list')).not.toBeNull());
            await waitForHomeGovernance(() => expect(reads).toBe(1));
            const key = reviewListKey({ serverId, accountId: 'alice' }, { limit: 50, includeRoundEvidence: true });
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).items?.[0]?.reviewId).toBe('review-live'));
            await reportCollectionLayout(screen, 'reviews:list');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:review-live')).not.toBeNull());
            // A Review still at work carries the shared live mark on its glyph; a settled one carries none (J5 D6).
            expect(screen.findByTestId('reviews:row:review-running:glyph-badge')).not.toBeNull();
            expect(screen.findByTestId('reviews:row:review-live:glyph-badge')).toBeNull();
            // Once the Account's attention window holds its Run, the row says it needs the person instead of running, with no read of its own.
            const beforeAttention = homes.requests.length;
            const running = () => screen.findHostByTestId('reviews:row:review-running')?.props.accessibilityLabel as string;
            expect(running()).toContain(t('reviewWalkthrough.collection.stateRunning'));
            const attentionPage = async (runIds: string[], nextCursor: string | null) => {
                await act(async () => storage.setState(state => ({ workflowRunListWindows: { ...state.workflowRunListWindows,
                    [attentionKey]: { runIds, nextCursor, loaded: true } } })));
            };
            await attentionPage(['newer-held-run'], 'next-attention-page');
            expect(running()).not.toContain(t('reviewWalkthrough.collection.stateRunning'));
            expect(running()).not.toContain(t('inbox.needsYou'));
            expect(screen.findByTestId('reviews:row:review-running:glyph-badge')).toBeNull();
            await attentionPage(['newer-held-run', 'run-waiting', 'run-first'], null);
            expect(running()).toContain(t('inbox.needsYou'));
            // In a later round only that round's Run counts, not the one the Review began with.
            const laterRound = () => screen.findHostByTestId('reviews:row:review-later-round')?.props.accessibilityLabel as string;
            expect(laterRound()).toContain(t('reviewWalkthrough.collection.stateRunning'));
            await attentionPage(['run-later'], 'next-attention-page');
            expect(laterRound()).toContain(t('inbox.needsYou'));
            expect(running()).not.toContain(t('reviewWalkthrough.collection.stateRunning'));
            expect(screen.findByTestId('reviews:row:review-running:glyph-badge')).toBeNull();
            await attentionPage(['run-later'], null);
            expect(running()).toContain(t('reviewWalkthrough.collection.stateRunning'));
            expect(screen.findByTestId('reviews:row:review-running:glyph-badge')).not.toBeNull();
            expect(homes.requests).toHaveLength(beforeAttention);
            // Its sealed title hasn't opened yet: the title's place holds a skeleton bar, never the word "Review" (U8 R8 L3).
            expect(screen.findByTestId('reviews:row:review-live:title-pending')).not.toBeNull();
            // A finished read that brought no title leaves nothing to wait for.
            await act(async () => titleRead.resolve());
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:row:review-live:title-pending')).toBeNull());
            // One fact: what needs the person, never the total beside it (U8 A2).
            const pendingLabel = t('reviewWalkthrough.detail.glanceToDecide', { count: 1 });
            expect(screen.getTextContent()).toContain(pendingLabel);
            expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingsCount', { count: 3 }));
            // The list is ordered by the last change, so that is the time each row says.
            expect(screen.findHostByTestId('reviews:row:review-live')?.props.accessibilityLabel)
                .toBe(`${t('detailsSurface.review.title')} · ${pendingLabel} · ${t('reviewWalkthrough.collection.subjectRepository')} · ${formatShortRelativeTimeAt(changedAt, Date.now())}`);
            // A loaded page with more behind it is never stated as the count: the phone sheet's way back is a plain Done.
            expect(readMountedCollectionFilter(screen.root, 'reviews-space-filter-open').doneLabel).toBe(t('sessionsList.filtersDone'));
            await screen.update(page(true, true));
            await screen.pressByTestIdAsync('reviews:row:review-live');
            expect(routerPush).toHaveBeenCalledWith(reviewViewRoute('review-live'));
            await act(async () => { screen.update(page(false)); });
            publishHomeAccountChange(serverId, ['review-live'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(1);
            await act(async () => { screen.update(page(true)); });
            await waitForHomeGovernance(() => expect(reads).toBe(2));
        } finally {
            titleRead.resolve();
            await screen.unmount();
            await connection.dispose();
            restorePopoverGlobals();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it.each([true, false])('settles saved-space row menu membership (allowed=%s) visibly without a competing list refresh', async allowed => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-membership.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const base = createDefaultCollectionSpaceV1('review');
        const scope = { serverId, accountId: 'alice' };
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1,
            settings: settingsParse({ collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true,
                collectionSpacesV1: { v: 1, spaces: [{ ...base, id: 'release', name: 'Release', membership: { mode: 'manual_only' } }] } }) });
        let reads = 0;
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            reads++;
            return { body: { items: [{ reviewId: 'review-member', projectSourceId: null, workflowId: null,
                subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
                startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
                needsYou: { reviewId: 'review-member', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }], cursor: null } };
        } });
        const mutations: unknown[] = [];
        homes.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { select: input => {
            mutations.push(input);
            return allowed ? { body: { changed: true } } : { status: 403, body: { error: 'permission_denied' } };
        } });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>);
        try {
            // The row's own overflow (shared row actions: shown on hover, focus and touch) carries its spaces.
            const { ContextMenu } = await import('@happier-dev/plugin-ui');
            const row = () => screen.findAll(node => node.props.testID === 'reviews:row:review-member'
                && Array.isArray(node.props.secondaryActions))[0];
            await waitForHomeGovernance(() => expect(row()).toBeDefined());
            expect(row()!.props.secondaryActions).toEqual([expect.objectContaining({ id: 'add:release',
                label: t('reviewWalkthrough.collection.addToSpace', { space: 'Release' }) })]);
            await act(async () => { row()!.findByType(ContextMenu).props.onSelect('add:release'); });
            await waitForHomeGovernance(() => expect(mutations).toEqual([{ resourceKind: 'artifact', resourceId: 'review-member', operation: 'add', spaceId: 'release' }]));
            if (!allowed) await waitForHomeGovernance(() => expect(membershipAlert).toHaveBeenCalled());
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(reads).toBe(1);
            if (allowed) expect(membershipAlert).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('reopens a saved Review filter for its Project after visiting a different Project', async () => {
        const serverUrl = 'https://reviews-project-reopen.example';
        const serverIdentityId = 'srv_reviews_project_reopen';
        const serverId = await homes.addHome({ serverUrl, serverIdentityId, name: 'Reviews', accountId: 'alice', currentAccount: true });
        await setActiveServerId(serverId, { scope: 'device' });
        const before = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const north = ProjectSourceV1Schema.parse({ id: 'north-project', name: 'North Project', revision: 1, audience: [],
            owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' });
        const south = { ...north, id: 'south-project', name: 'South Project' };
        const southSpace = { ...createDefaultCollectionSpaceV1('review'), id: 'south-space', name: 'South Reviews',
            filter: { projectSourceId: south.id } };
        const settings = { collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true,
            collectionSpacesV1: { v: 1, spaces: [southSpace] } };
        let persisted = { version: 1, content: { t: 'plain', v: settings } as unknown };
        homes.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: persisted }) });
        homes.answer(serverId, 'POST /v2/account/settings', { select: input => {
            const update = input as { expectedVersion: number; content: unknown };
            expect(update.expectedVersion).toBe(persisted.version);
            persisted = { version: persisted.version + 1, content: update.content };
            return { body: { success: true, version: persisted.version } };
        } });
        let catalogReads = 0;
        homes.answer(serverId, 'GET /v1/projects/sources', { select: () => {
            catalogReads++;
            return { body: { ok: true, sources: [north, south], coverage: { complete: true, nextCursor: null } } };
        } });
        for (const source of [north, south]) {
            homes.answer(serverId, `GET /v1/projects/sources/${source.id}`, { body: { ok: true, source, canManage: true } });
        }
        const queries: ReturnType<typeof ReviewListRequestV1Schema.parse>[] = [];
        const review = { reviewId: 'review-project-reopen', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId: 'review-project-reopen', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } satisfies ReviewListResponseV1['items'][number];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
            queries.push(ReviewListRequestV1Schema.parse(input));
            return { body: { items: [review], cursor: null } };
        } });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Missing Reviews Home credentials');
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', credentials, request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        installHomeGovernanceBoundaries(homes);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const scope = { serverId: connection.serverId, accountId: 'alice' };
        await sync.refreshAccountSettingsFromServer(persisted.version, scope);
        const restorePopoverGlobals = withPopoverWebGlobals();
        const page = (picker?: React.ReactNode) => <PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />{picker}
        </PluginSurfaceFocusEligibilityProvider>;
        let screen = await renderScreen(page());
        try {
            await waitForHomeGovernance(() => expect(queries.length).toBeGreaterThan(0));
            expect(readCollectionFilterProperty(screen.root, 'reviews-space-filter-open', 'needsDecision')).toBeUndefined();
            const project = readCollectionFilterProperty(screen.root, 'reviews-space-filter-open', 'projectSourceId');
            expect(project?.submenu?.content).toBeDefined();
            expect(catalogReads).toBe(0);
            const close = () => screen.update(page());
            const picker = project!.submenu!.content!({ close, maxHeight: 400 });
            await act(async () => { await screen.update(page(picker)); });
            const choice = 'reviews-project-filter:projects:option:north-project';
            await waitForHomeGovernance(() => expect(catalogReads).toBe(1));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(north.name));
            await waitForHomeGovernance(() => expect(screen.findByTestId(choice)).not.toBeNull());
            await screen.pressByTestIdAsync(choice);
            await waitForHomeGovernance(() => expect(queries.at(-1)).toMatchObject({ projectSourceId: north.id }));
            await screen.pressByTestIdAsync('reviews-space-filter-tokens-save');
            await act(async () => screen.changeTextByTestId('reviews-space-name', 'North Reviews'));
            await screen.pressByTestIdAsync('reviews-space-submit');
            await waitForHomeGovernance(() => expect(persisted.content).toMatchObject({ t: 'plain', v: {
                collectionSpacesV1: { spaces: expect.arrayContaining([expect.objectContaining({
                    name: 'North Reviews', filter: { projectSourceId: north.id },
                })]) },
            } }));
            const northSpace = () => storage.getState().settings.collectionSpacesV1.spaces.find(space => space.name === 'North Reviews');
            await waitForHomeGovernance(() => expect(northSpace()).toMatchObject({ filter: { projectSourceId: north.id } }));
            const northSpaceId = northSpace()!.id;
            await waitForHomeGovernance(() => expect(screen.findByTestId(`reviews-space-strip:${northSpaceId}`)).not.toBeNull());
            await screen.pressByTestIdAsync('reviews-space-strip:south-space');
            await waitForHomeGovernance(() => expect(queries.at(-1)).toMatchObject({ projectSourceId: south.id }));
            const southQuery = queries.at(-1)!;
            const requestedBeforeReopen = queries.length;
            await screen.unmount();
            retireReviewList(reviewListKey(scope, { ...southQuery, includeRoundEvidence: true }));
            const previousNorth = queries.filter(query => query.projectSourceId === north.id).at(-1);
            if (previousNorth) retireReviewList(reviewListKey(scope, { ...previousNorth, includeRoundEvidence: true }));
            await sync.refreshAccountSettingsFromServer(persisted.version, scope);
            screen = await renderScreen(page());
            await waitForHomeGovernance(() => expect(queries.length).toBeGreaterThan(requestedBeforeReopen));
            expect(queries.at(-1)).toMatchObject({ projectSourceId: south.id });
            const readsBeforeNorth = queries.length;
            await screen.pressByTestIdAsync(`reviews-space-strip:${northSpaceId}`);
            await waitForHomeGovernance(() => expect(queries.length).toBeGreaterThan(readsBeforeNorth));
            expect(queries.at(-1)).toMatchObject({ projectSourceId: north.id });
        } finally {
            await screen.unmount();
            await connection.dispose();
            restorePopoverGlobals();
            storage.setState({ profileScope: before.profileScope, settingsScope: before.settingsScope,
                settingsVersion: before.settingsVersion, settings: before.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    // QA, live at 1280 (P02-F2): on a cold Reviews column with its search folded, View options → Filter opened the menu
    // on a funnel folded away with the field (0x0), and a click on its Projects row landed on the app rail.
    it('opens Filter from View options on the funnel of a folded search, and its Projects row opens the Project picker', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = 'https://reviews-view-options-filter.example';
        const serverIdentityId = 'srv_reviews_view_options_filter';
        const serverId = await homes.addHome({ serverUrl, serverIdentityId, name: 'Reviews', accountId: 'alice', currentAccount: true });
        await setActiveServerId(serverId, { scope: 'device' });
        const before = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const linked = ProjectSourceV1Schema.parse({ id: 'linked-project', name: 'Linked Project', revision: 1, audience: [],
            owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' });
        const settings = { collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true };
        const persisted = { version: 1, content: { t: 'plain', v: settings } as unknown };
        homes.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: persisted }) });
        homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [linked], coverage: { complete: true, nextCursor: null } } });
        homes.answer(serverId, `GET /v1/projects/sources/${linked.id}`, { body: { ok: true, source: linked, canManage: true } });
        const queries: ReturnType<typeof ReviewListRequestV1Schema.parse>[] = [];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
            queries.push(ReviewListRequestV1Schema.parse(input));
            return { body: { items: [], cursor: null } };
        } });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Missing Reviews Home credentials');
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', credentials, request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        installHomeGovernanceBoundaries(homes);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        await sync.refreshAccountSettingsFromServer(persisted.version, { serverId: connection.serverId, accountId: 'alice' });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const column = (picker?: React.ReactNode) => <PluginSurfaceFocusEligibilityProvider active presentationActive>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}><ReviewsListHost surface="column" /></AppShellColumnContext.Provider>
            {picker}
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(column());
        // The menu hangs from the funnel that ends the search field; a field folded away takes its funnel with it.
        const funnel = () => screen.root.findAll(node => node.props.testID === 'reviews-space-filter-open' && typeof node.props.build === 'function');
        const foldedAway = (node: (typeof screen)['root']) => {
            for (let host = node.parent; host; host = host.parent) {
                if (typeof host.type !== 'string') continue;
                const style = Object.assign({}, ...[host.props.style].flat(Infinity).filter(Boolean)) as { display?: string };
                if (style.display === 'none') return true;
            }
            return false;
        };
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:view-menu')).not.toBeNull());
            await waitForHomeGovernance(() => expect(queries.length).toBeGreaterThan(0));
            expect(funnel().length).toBeGreaterThan(0);
            expect(funnel().every(foldedAway)).toBe(true);
            await screen.pressByTestIdAsync('reviews:view-menu');
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:view-menu:filter')).not.toBeNull());
            await screen.pressByTestIdAsync('reviews:view-menu:filter');
            await waitForHomeGovernance(() => expect(funnel().some(node => node.props.open === true)).toBe(true));
            expect(funnel().some(foldedAway)).toBe(false);
            const projects = readCollectionFilterProperty(screen.root, 'reviews-space-filter-open', 'projectSourceId');
            expect(projects?.submenu?.content).toBeDefined();
            const picker = projects!.submenu!.content!({ close: () => undefined, maxHeight: 400 });
            await act(async () => { await screen.update(column(picker)); });
            const choice = `reviews-project-filter:projects:option:${linked.id}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(choice)).not.toBeNull());
            await screen.pressByTestIdAsync(choice);
            await waitForHomeGovernance(() => expect(queries.at(-1)).toMatchObject({ projectSourceId: linked.id }));
        } finally {
            await screen.unmount();
            await connection.dispose();
            restorePopoverGlobals();
            storage.setState({ profileScope: before.profileScope, settingsScope: before.settingsScope,
                settingsVersion: before.settingsVersion, settings: before.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it.each(['manual_only', 'filter_or_manual'] as const)('retains a phone menu association across saved views and remount (%s)', async mode => {
        const serverUrl = `https://reviews-retained-${mode.replaceAll('_', '-')}.example`;
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const base = createDefaultCollectionSpaceV1('review');
        const scope = { serverId, accountId: 'alice' };
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1,
            settings: settingsParse({ collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true,
                collectionSpacesV1: { v: 1, spaces: [
                    { ...base, id: 'release', name: 'Release', membership: { mode },
                        ...(mode === 'filter_or_manual' ? { filter: { state: 'completed' } } : {}) },
                    { ...base, id: 'other-view', name: 'Other view', filter: { state: 'running' } },
                ] } }) });
        const definitions = storage.getState().settings.collectionSpacesV1;
        const items: ReviewListResponseV1['items'] = ['shared-review', 'neighbor'].map(reviewId => ({
            reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: reviewId === 'neighbor' ? 'running' : 'completed', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: reviewId === 'neighbor' ? null : 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
        }));
        // HTTP is the boundary. The retained response models the server's personal association;
        // mounted selection, Action admission, serialization and the Review store remain real.
        let member = false;
        let currentState: 'completed' | 'partial' = 'completed';
        const changes: boolean[] = [];
        homes.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { select: input => {
            const request = ResourceSpaceMembershipMutationV1Schema.parse(input);
            expect(request).toEqual({ resourceKind: 'artifact', resourceId: 'shared-review', operation: 'add', spaceId: 'release' });
            const changed = !member;
            member = true;
            changes.push(changed);
            return { body: { changed } };
        } });
        const queries: ReturnType<typeof ReviewListRequestV1Schema.parse>[] = [];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
            const request = ReviewListRequestV1Schema.parse(input);
            queries.push(request);
            const current = { ...items[0]!, state: currentState };
            const matches = request.spaceMembershipMode === 'filter_or_manual' && request.state === current.state;
            return { body: { items: request.spaceId === 'release' ? (member || matches ? [current] : [])
                : request.state === 'running' ? [items[1]] : [current, items[1]], cursor: null } };
        } });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const page = () => <PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>;
        let screen = await renderScreen(page());
        try {
            const { ContextMenu } = await import('@happier-dev/plugin-ui');
            const row = () => screen.findAll(node => node.props.testID === 'reviews:row:shared-review'
                && Array.isArray(node.props.secondaryActions))[0];
            await waitForHomeGovernance(() => expect(row()).toBeDefined());
            const openRelease = async () => {
                await screen.pressByTestIdAsync('reviews-space-strip:release');
                await waitForHomeGovernance(() => expect(queries.at(-1)).toMatchObject({ spaceId: 'release', spaceMembershipMode: mode }));
                await waitForHomeGovernance(() => expect(row()).toBeDefined());
            };
            if (mode === 'filter_or_manual') {
                await openRelease();
                expect(member).toBe(false);
                expect(queries.at(-1)).toMatchObject({ state: 'completed' });
            }
            expect(row()!.props.secondaryActions).toContainEqual(expect.objectContaining({ id: 'add:release' }));
            // The same Add through the same Action is idempotent at the HTTP owner.
            for (let index = 0; index < 2; index++) {
                await act(async () => { row()!.findByType(ContextMenu).props.onSelect('add:release'); });
                await waitForHomeGovernance(() => expect(changes).toHaveLength(index + 1));
            }
            expect(changes).toEqual([true, false]);
            if (mode === 'manual_only') await openRelease();
            expect(screen.findHostByTestId('reviews:row:neighbor')).toBeNull();
            const releaseQuery = queries.at(-1)!;
            const beforeReload = queries.length;
            await screen.unmount();
            // The Review no longer matches the Release filter when the person reopens the saved view.
            currentState = 'partial';
            retireReviewList(reviewListKey(scope, { ...releaseQuery, includeRoundEvidence: true }));
            screen = await renderScreen(page());
            await waitForHomeGovernance(() => expect(queries.length).toBeGreaterThan(beforeReload));
            expect(queries.at(-1)).toEqual(releaseQuery);
            await waitForHomeGovernance(() => expect(row()).toBeDefined());
            expect(screen.findHostByTestId('reviews:row:neighbor')).toBeNull();
            await screen.pressByTestIdAsync('reviews-space-strip:other-view');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:neighbor')).not.toBeNull());
            expect(screen.findHostByTestId('reviews:row:shared-review')).toBeNull();
            await screen.pressByTestIdAsync('reviews-space-strip:release');
            await waitForHomeGovernance(() => expect(row()).toBeDefined());
            expect(changes).toEqual([true, false]);
            const writes = homes.requests.filter(request => request.method === 'POST'
                && request.path.startsWith('/v2/session-organization/'));
            expect(writes.map(request => request.path)).toEqual([
                '/v2/session-organization/resource-space-memberships', '/v2/session-organization/resource-space-memberships',
            ]);
            expect(storage.getState().settings.collectionSpacesV1).toEqual(definitions);
            expect(membershipAlert).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            await connection.dispose();
            restorePopoverGlobals();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('keeps collection controls after search leaves the loaded Reviews empty', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-search.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const row = (reviewId: string, subjectKind: 'repository' | 'pull_request') => ({ reviewId, projectSourceId: null, workflowId: null,
            subjectKind, sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } });
        const loadedItems = [row('review-repo', 'repository'), row('review-pr', 'pull_request')];
        let serverItems = loadedItems;
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items: serverItems, cursor: null } }) });
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <WorkspaceRouteBody />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:review-pr')).not.toBeNull());
            expect(searchFieldShown(screen)).toBe(false);
            expect(screen.findByTestId('reviews-space-title')).not.toBeNull();
            expect(screen.findByTestId('reviews:search:toggle')).not.toBeNull();
            expect(screen.findByTestId('reviews:add')).not.toBeNull();
            await screen.pressByTestIdAsync('reviews:search:toggle');
            await act(async () => { screen.changeTextByTestId('reviews:search', 'not in the loaded Reviews'); });
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:review-repo')).toBeNull());
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:review-pr')).toBeNull());
            expect(screen.findByTestId('reviews:search-scope')).not.toBeNull();
            expect(screen.findByTestId('reviews-space-title')).not.toBeNull();
            expect(screen.findByTestId('reviews:add')).not.toBeNull();
            // An active local query remains a recovery path after the server refreshes the default view to empty.
            serverItems = [];
            const key = reviewListKey({ serverId, accountId: 'alice' }, { limit: 50, includeRoundEvidence: true });
            await act(async () => { await refreshReviewList({ serverId, accountId: 'alice' }, { limit: 50, includeRoundEvidence: true }); });
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).items).toEqual([]));
            expect(screen.findHostByTestId('reviews:search')?.props.value).toBe('not in the loaded Reviews');
            expect(screen.findByTestId('reviews:search-scope')).not.toBeNull();
            expect(screen.findByTestId('reviews-space-title')).not.toBeNull();
            expect(screen.findByTestId('reviews:search:toggle')).not.toBeNull();
            expect(screen.findByTestId('reviews:add')).not.toBeNull();
            // Closing the search takes its query with it.
            serverItems = loadedItems;
            await act(async () => { await refreshReviewList({ serverId, accountId: 'alice' }, { limit: 50, includeRoundEvidence: true }); });
            await waitForHomeGovernance(() => expect(getReviewListSnapshot(key).items?.[0]?.reviewId).toBe('review-repo'));
            await screen.pressByTestIdAsync('reviews:search:close');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:row:review-repo')).not.toBeNull());
            expect(searchFieldShown(screen)).toBe(false);
            expect(screen.findByTestId('reviews:search-scope')).toBeNull();
        } finally {
            await screen.unmount();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it.each(['phone', 'column'] as const)('shows a filtered empty view without onboarding on %s', async layout => {
        if (layout === 'column') vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const serverUrl = `https://reviews-saved-empty-${layout}.example`;
        const serverId = await homes.addHome({ serverUrl, name: 'Reviews', accountId: 'alice', currentAccount: true });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const base = createDefaultCollectionSpaceV1('review');
        const scope = { serverId, accountId: 'alice' };
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1,
            settings: settingsParse({ collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true,
                collectionSpacesV1: { v: 1, spaces: [{ ...base, id: 'running', name: 'Running', filter: { state: 'running' } }] } }) });
        const review = { reviewId: 'review-default', projectSourceId: null, workflowId: null,
            subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
            needsYou: { reviewId: 'review-default', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } satisfies ReviewListResponseV1['items'][number];
        const requests: ReturnType<typeof ReviewListRequestV1Schema.parse>[] = [];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
            const request = ReviewListRequestV1Schema.parse(input);
            requests.push(request);
            return { body: { items: request.state === 'running' ? [] : [review], cursor: null } };
        } });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            {layout === 'column' ? <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <ReviewsListHost surface="column" /><WorkspaceRouteBody />
            </AppShellColumnContext.Provider> : <WorkspaceRouteBody />}
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            const rowId = layout === 'column' ? 'reviews:column:row:review-default' : 'reviews:row:review-default';
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(rowId)).not.toBeNull());
            await screen.pressByTestIdAsync('reviews-space-strip:running');
            await waitForHomeGovernance(() => expect(requests.at(-1)).toMatchObject({ state: 'running' }));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(rowId)).toBeNull());
            expect(screen.findByTestId('reviews:empty:start')).toBeNull();
            if (layout === 'column') {
                expect(screen.findByTestId('reviews:none-open')).not.toBeNull();
            } else {
                expect(screen.getTextContent()).toContain(t('ui.pluginUi.empty'));
                expect(screen.findByTestId('reviews-space-title')).not.toBeNull();
                expect(screen.findByTestId('reviews-space-filter-open')).not.toBeNull();
            }
            expect(screen.findByTestId('reviews:search:toggle')).not.toBeNull();
            expect(screen.findByTestId('reviews:add')).not.toBeNull();
            expect(screen.findByTestId('reviews-space-strip:running')).not.toBeNull();
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
            await connection.dispose();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('uses a plain phone header for the first Review, without duplicate collection controls', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-phone-head.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const base = createDefaultCollectionSpaceV1('review');
        const scope = { serverId, accountId: 'alice' };
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1,
            settings: settingsParse({ collectionSpacesEnabled: true, [COLLECTION_SPACE_ENABLEMENT_SETTING_KEYS_V1.review]: true,
                collectionSpacesV1: { v: 1, spaces: [{ ...base, id: 'release', name: 'Release' }, { ...base, id: 'later', name: 'Later' }] } }) });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items: [], cursor: null } }) });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:header')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('homeSettings.groups.reviews'));
            expect(screen.findByTestId('reviews:empty:start')).not.toBeNull();
            expect(screen.findByTestId('reviews-space-title')).toBeNull();
            expect(screen.findByTestId('reviews:search:toggle')).toBeNull();
            expect(screen.findByTestId('reviews-space-filter-open')).toBeNull();
            expect(screen.findByTestId('reviews:scope-line')).toBeNull();
            expect(screen.findByTestId('reviews-space-strip:release')).toBeNull();
            // A saved review can be the first one: the "+" offers both ways in, and the bar's Create opens the same menu.
            expect(screen.findHostByTestId('reviews:add')).not.toBeNull();
            await act(async () => { readPageCreateAction()?.onPress(); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:import')).not.toBeNull());
            expect(screen.findByTestId('reviews:start')).not.toBeNull();
            // The shell's line is a lazy part of the shared head, so it arrives after the first paint.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('main-header-home-line')).not.toBeNull());
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('offers no import while Subagents are off, as the import would be refused', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-import-off.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const scope = { serverId, accountId: 'alice' };
        const settings = (subagents: boolean) => settingsParse({ experiments: true, featureToggles: { 'execution.runs': subagents } });
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1, settings: settings(true) });
        const restorePopoverGlobals = withPopoverWebGlobals();
        homes.answer(serverId, 'POST /v1/reviews/list', { select: input => ({ body: { items: [], cursor: ReviewListRequestV1Schema.parse(input).cursor ? null : 'more' } }) });
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:add')).not.toBeNull());
            await screen.pressByTestIdAsync('reviews:add');
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:import')).not.toBeNull());
            await act(async () => storage.setState({ settingsVersion: 2, settings: settings(false) }));
            expect(screen.findByTestId('reviews:start')).not.toBeNull();
            expect(screen.findByTestId('reviews:import')).toBeNull();
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    // Off the web the field mounts only when the magnifier opens it, and the funnel inside it draws the filter menu.
    it.each([['closed', false], ['open', true]] as const)('opens the filter from the title menu on iOS with search %s', async (_search, searchOpen) => {
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-title-filter.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const scope = { serverId, accountId: 'alice' };
        storage.setState({ profileScope: scope, settingsScope: scope, settingsVersion: 1, settings: settingsParse({}) });
        const review = { reviewId: 'review-title-filter', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId: 'review-title-filter', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } satisfies ReviewListResponseV1['items'][number];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items: [review], cursor: null } }) });
        const restorePopoverGlobals = withPopoverWebGlobals();
        const platformOS = Platform.OS;
        Platform.OS = 'ios';
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>);
        const stateRow = 'dropdown-option-collection-filter___field___state__';
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('reviews:header')).not.toBeNull());
            if (searchOpen) await screen.pressByTestIdAsync('reviews:search:toggle');
            expect(searchFieldShown(screen)).toBe(searchOpen);
            await screen.pressByTestIdAsync('reviews-space-title');
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews-space-menu-filter')).not.toBeNull());
            expect(screen.findByTestId(stateRow)).toBeNull();
            await screen.pressByTestIdAsync('reviews-space-menu-filter');
            await waitForHomeGovernance(() => expect(screen.findByTestId(stateRow)).not.toBeNull());
            // The filter opens over the page as it stood: search neither opens nor closes for it.
            expect(searchFieldShown(screen)).toBe(searchOpen);
        } finally {
            await screen.unmount();
            Platform.OS = platformOS;
            restorePopoverGlobals();
            storage.setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope,
                settingsVersion: previous.settingsVersion, settings: previous.settings });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('keeps the empty column to its one-line hint: the page beside it owns Start a review', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-column.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items: [], cursor: null } }) });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://reviews-column.example', accountId: 'alice', request: homes.request });
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <ReviewsListHost surface="column" />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:empty')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.columnEmpty'));
            expect(screen.findByTestId('reviews:empty:start')).toBeNull();
        } finally {
            await screen.unmount();
            await connection.dispose();
            storage.setState({ profileScope: previousScope });
        }
    });

    it('replaces the column with the list read failure, says running Reviews keep going, and Retry reads again', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-column-failed.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const state = { reads: 0 };
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            state.reads++;
            return state.reads === 1 ? { status: 500, body: { error: 'internal_error' } } : { body: { items: [], cursor: null } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://reviews-column-failed.example', accountId: 'alice', request: homes.request });
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active presentationActive>
            <ReviewsListHost surface="column" />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:list-failed')).not.toBeNull());
            // A failed read is not an empty Account: no caught-up hint, and the card says nothing running stopped.
            expect(screen.findByTestId('reviews:empty')).toBeNull();
            expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.listFailedNote'));
            // The read's typed code rides the card's diagnostic marker behind Technical details, never its words.
            const markers = screen.root.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('reviews:list-failed-diagnostic-')).map(node => node.props.testID as string);
            const code = markers[0]?.slice('reviews:list-failed-diagnostic-'.length);
            expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
            expect(screen.getTextContent()).not.toContain(code!);
            const retryLabel = t('common.retry');
            const retry = screen.root.findAll(node => typeof node.props.onPress === 'function' && (node.props.accessibilityLabel === retryLabel
                || node.findAll(child => child.children.includes(retryLabel)).length > 0)).at(-1);
            expect(retry, 'the failure offers Retry').toBeDefined();
            await act(async () => { await retry!.props.onPress(); });
            await waitForHomeGovernance(() => expect(state.reads).toBe(2));
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:list-failed')).toBeNull());
        } finally {
            await screen.unmount();
            await connection.dispose();
            storage.setState({ profileScope: previousScope });
        }
    });

    it.each([false, true])('Start a review with existing Reviews=%s opens the Review start sheet, never universal search', async hasReviews => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1024, height: 900, scale: 1, fontScale: 1 });
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-empty.example', name: 'Reviews', accountId: 'alice' });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const items: ReviewListResponseV1['items'] = hasReviews ? [{ reviewId: 'existing-review', projectSourceId: null,
            workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state: 'running', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1, counts: { total: 0, needsDecision: 0 },
            needsYou: { reviewId: 'existing-review', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }] : [];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items, cursor: null } }) });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://reviews-empty.example', accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const opened: (string | undefined)[] = [];
        const runtime: UniversalSearchRuntime = { open: query => { opened.push(query); }, buildCommands: () => [] };
        const screen = await renderScreen(<UniversalSearchRuntimeProvider value={runtime}>
            <PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>
        </UniversalSearchRuntimeProvider>);
        try {
            const startId = hasReviews ? 'reviews:start' : 'reviews:empty:start';
            await waitForHomeGovernance(() => expect(screen.findByTestId(startId)).not.toBeNull());
            expect(screen.findByTestId(hasReviews ? 'reviews:empty:start' : 'reviews:start')).toBeNull();
            await screen.pressByTestIdAsync(startId);
            await waitForHomeGovernance(() => expect(modalShow).toHaveBeenCalledTimes(1));
            const sheet = modalShow.mock.calls[0]![0];
            expect(sheet.component.name).toBe('ReviewExecutionRunLaunchSelectionModal');
            expect(sheet.props).toMatchObject({ sessionId: null, serverId, draft: expect.objectContaining({ target: { kind: 'detached' } }) });
            expect(opened).toEqual([]);
        } finally {
            await screen.unmount();
            await connection.dispose();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it.each([
        { layout: 'phone', width: 390, trigger: 'reviews:add', launcherReservePx: 36 },
        { layout: 'wide', width: 1024, trigger: 'reviews:more.trigger', launcherReservePx: 0 },
    ])('imports a saved review on the $layout page through the shared review.import form and its chosen Machine', async ({ layout, width, trigger, launcherReservePx }) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const serverId = await homes.addHome({ serverUrl: 'https://reviews-import.example', name: 'Reviews', accountId: 'alice',
            serverIdentityId: 'srv_reviews_import', currentAccount: true });
        await setActiveServerId(serverId, { scope: 'device' });
        const previousScope = storage.getState().profileScope;
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const review = { reviewId: 'review-import', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId: 'review-import', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } satisfies ReviewListResponseV1['items'][number];
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => ({ body: { items: [review], cursor: null } }) });
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://reviews-import.example', accountId: 'alice',
            credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const received: unknown[] = [];
        let answer: unknown = null;
        await answerExternalActionAccountForHome(homes, serverId, { machineId: 'machine-1', installationId: 'machine-1-installation', actionId: 'review.import', tokenEpoch: 0,
            execute: input => { received.push(input); return answer; },
            failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null });
        const screen = await renderScreen(<SideChatLauncherReserveContext.Provider value={launcherReservePx}>
            <PluginSurfaceFocusEligibilityProvider active presentationActive><WorkspaceRouteBody /></PluginSurfaceFocusEligibilityProvider>
        </SideChatLauncherReserveContext.Provider>);
        const openForm = async () => {
            modalShow.mockClear();
            await waitForHomeGovernance(() => expect(screen.findByTestId(trigger)).not.toBeNull());
            if (layout === 'phone') {
                // The phone bar's "+" is this band's "+": it opens the same Start/Import menu, never a direct Start.
                await act(async () => {
                    readPageCreateAction()!.onPress();
                    // DropdownMenu defers opening until the trigger interaction settles.
                    await new Promise(resolve => setTimeout(resolve, 50));
                });
                expect(modalShow).not.toHaveBeenCalled();
            } else {
                await screen.pressByTestIdAsync(trigger);
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId('reviews:import')).not.toBeNull());
            // Both menus say what Import does; the page's ⋯ is no bare name beside the "+" menu's purpose line.
            expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.importSavedReviewPurpose'));
            await screen.pressByTestIdAsync('reviews:import');
            await waitForHomeGovernance(() => expect(modalShow).toHaveBeenCalledTimes(1));
            const props = modalShow.mock.calls[0]![0].props as { form: ActionInputForm; actionId: string; pickerContext: { serverId?: string } };
            expect(props.actionId).toBe('review.import');
            // The form's pickers read this Home's Machines.
            expect(props.pickerContext.serverId).toBeTruthy();
            return { form: props.form, homeId: props.pickerContext.serverId! };
        };
        try {
            if (layout === 'phone') {
                // The Home line stands in the Side Chat launcher's corner and keeps its room, so the title row's "+" is clear of it.
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('main-tab-nav-row')).not.toBeNull());
                const row = screen.findHostByTestId('main-tab-nav-row')!;
                const room = screen.findHostByTestId('main-tab-nav-row-side-chat-reserve')!;
                expect(row.findAll(node => node === room)).toHaveLength(1);
                expect(StyleSheet.flatten(room.props.style).width + (StyleSheet.flatten(row.props.style).gap ?? 0)).toBe(launcherReservePx);
            }
            // The Action's own fields, with its shared Machine picker and the document kept secret.
            const { form, homeId } = await openForm();
            const draft = { machine: { serverId: homeId, machineId: 'machine-1' }, engineId: 'deepsec', document: '{"findings":[]}' };
            expect(form.getFields().map(field => [field.path, field.widget])).toEqual(expect.arrayContaining([
                // Reviewer's widget is the spec's own choice (its inputHints), not this page's.
                ['machine', 'select'], ['engineId', expect.any(String)], ['document', 'secret'],
            ]));
            // A typed refusal stays in the form, unchanged.
            answer = { ok: false, errorCode: 'review_import_unsupported', error: 'review_import_unsupported' };
            form.replaceInput(draft);
            const refused = await form.submit();
            expect(refused).toMatchObject({ kind: 'settled', outcome: { ok: false, code: 'review_import_unsupported' } });
            expect(routerPush).not.toHaveBeenCalled();
            // Success opens the imported Review.
            answer = { intent: 'review', sessionId: null, reviewRound: { reviewId: 'imported-review', roundOrdinal: 1 },
                results: [{ key: reviewReviewerIdForSelectionV1(0), ok: true,
                    result: { runId: 'import-run', callId: 'call_import-run', sidechainId: 'side_import-run' } }] };
            // The form does not keep the secret document after a submit; the person supplies it again.
            form.replaceInput(draft);
            expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } });
            expect(received).toEqual([expect.objectContaining({ engineId: 'deepsec', document: draft.document,
                machine: expect.objectContaining({ machineId: 'machine-1' }) }), expect.anything()]);
            await waitForHomeGovernance(() => expect(routerPush).toHaveBeenCalledWith(reviewViewRoute('imported-review')));
        } finally {
            await screen.unmount();
            await connection.dispose();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });
});
