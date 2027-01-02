import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { deriveActionRequestPendingLocalId, PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { applyReviewCommentPreparedSensitiveMutationV1, deriveReviewCommentStructuralMutationV1, projectReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { openStoredReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewCommentTransitionRequestV1, ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewArtifactBodyV1, ReviewArtifactV1, ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { projectReviewHandoverFactV1, ReviewHandoverSetInputV1Schema, ReviewHandoverSetResponseV1Schema, type ReviewHandoverStoredV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { deriveReviewContinuationRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { collectNodeText, createDeferred } from '@/dev/testkit';
import { chooseReviewRound } from '@/dev/testkit/harness/chooseReviewRound';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { createPluginUiResourceProjection } from '@/dev/testkit/fixtures/pluginUiResourceProjection';
import { type PluginSurfaceDestinationNavigationBinding, PluginSurfaceDestinationNavigationBindingProvider } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';

import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { findPendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import {
    answerDiscussionThreadForTests,
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { normalizePlainArtifactRow } from '@/sync/domains/artifacts/normalizePlainArtifactRow';
import { readReviewRunComments } from '@/sync/domains/reviews/comments/reviewRunComments';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { refreshReviewDetail } from '@/sync/engine/reviews/detail';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { deriveSessionRecordAssociationKeyV1, SESSION_RECORD_HISTORY_PATH_V1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { reviewHandoverRecord } from '../handover/reviewHandover';
import { ReviewLimitReached, type ReviewWayOn } from './ReviewLimitReached';
import { ReviewRoundPicker } from './ReviewRoundPicker';
import { ReviewOneByOne } from '../oneByOne/ReviewOneByOne';
import { publishHomeAccountChange, publishHomeAccountChangeWake, publishSessionRecordHistoryChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { artifactViewRoute, reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PageHeaderActionButton } from '@/components/ui/layout/PageHeader';
import { Modal, ModalProvider, useVisibleModalKind } from '@/modal';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const navigator = vi.hoisted(() => ({ params: {} as Record<string, string>, push: vi.fn(), resetParams: (): unknown => undefined }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    // The address keeps what the page writes into it, as the real router does, until the next test.
    const router = createExpoRouterMock({ params: () => navigator.params, router: { push: navigator.push } });
    navigator.resetParams = router.resetParams;
    return router.module;
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
const { ReviewDetailRoute } = await import('@/app/(app)/reviews/[id]');

afterEach(async () => { navigator.resetParams(); await homes.reset(); });

type ReviewArtifactV1SubjectKind = 'repository' | 'pull_request';

const detailPath = '/v1/reviews/get';

async function addReviewHome(reviewId: string, accountId: string, summary: string, active: boolean, bundledRead?: Promise<void>,
    comparisonCapture?: ReviewRoundComparisonCaptureV1, sourceSessionId?: string,
    roundEvidence?: Pick<ReviewArtifactBodyV1['rounds'][number], 'summary' | 'reviewerIds' | 'reviewerOutcomes'> & Partial<Pick<ReviewArtifactBodyV1['rounds'][number], 'runs'>>,
    runsWorkflows = false,
    recorded: Readonly<{ requestedBy?: ReviewArtifactV1['requestedBy']; findings?: number; roundCount?: number; subjectKind?: ReviewArtifactV1SubjectKind;
        sharedBy?: string; rounds?: ReadonlyArray<Partial<ReviewArtifactBodyV1['rounds'][number]>> }> = {},
) {
    const serverUrl = `https://${accountId}.review-detail.test`;
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const serverId = await homes.addHome({ name: accountId, serverUrl, accountId, credentials: { token }, active,
        ...(runsWorkflows ? { hostedEscrowEnabled: false } : {}) });
    const currentRoundOrdinal = recorded.roundCount ?? 1;
    const rounds = Array.from({ length: currentRoundOrdinal }, (_, index) => ({
        ordinal: index + 1, state: 'completed', startedAt: index * 10 + 1, finishedAt: index * 10 + 2,
        reviewerIds: [], runs: [], summary, comparisonCapture, ...roundEvidence, ...recorded.rounds?.[index],
    }));
    const artifact = createPlainArtifactHttpFixture({
        id: reviewId, title: summary, isDecrypted: true, storageMode: 'plain',
        ownerAccountId: recorded.sharedBy ?? accountId, access: recorded.sharedBy ? 'view' : 'owner',
        header: { kind: 'review.v1', v: 1, reviewId, title: summary, ...(recorded.requestedBy ? { requestedBy: recorded.requestedBy } : {}) },
        body: JSON.stringify({ v: 1, rounds }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, accountId);
    // The addressed Artifact route opens the header and body on its bound Home.
    const contentArtifact = projectArtifactBoundaryReadRow(artifact);
    homes.answer(serverId, `GET /v1/artifacts/${reviewId}`, { body: contentArtifact });
    homes.answer(serverId, `POST ${detailPath}`, { respondAfter: bundledRead, body: {
        ...(bundledRead ? { contentArtifact } : {}),
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: recorded.subjectKind ?? 'repository', sourceKind: 'direct',
            ...(sourceSessionId ? { sourceSessionId, sourceSessionSeq: 4 } : {}),
            state: 'completed', currentRoundOrdinal, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: recorded.findings ?? 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: currentRoundOrdinal, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: currentRoundOrdinal, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } });
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [], cursor: null } });
    homes.answer(serverId, `POST ${SESSION_RECORD_HISTORY_PATH_V1}`, { body: { sessions: [], nextCursor: null } });
    return { serverId, serverUrl, accountId, summary, token, artifact };
}


function navigateToReview(id: string, serverId?: string) {
    const url = new URL(artifactViewRoute(id, serverId === undefined ? undefined : { serverId }), 'https://app.test');
    navigator.params = { id: decodeURIComponent(url.pathname.split('/').at(-1)!), ...Object.fromEntries(url.searchParams) };
}

it('recovers the addressed Home from a device credential read failure and keeps the default Review on the active Home', async () => {
    const id = 'release-review';
    const active = await addReviewHome(id, 'alice', 'Active Home round', true);
    const addressed = await addReviewHome(id, 'bea', 'Addressed Home round', false);
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: active.serverId, accountId: active.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const readCredential = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    let unreadable = true;
    const reader = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
        if (unreadable && url === addressed.serverUrl && options?.storageReadFailure === 'surface') throw new Error('device credential read failed');
        return readCredential(url, options);
    });
    const artifactPath = `/v1/artifacts/${id}`;
    navigateToReview(id, addressed.serverId);
    let screen = await renderScreenWithHappierUi(<ArtifactDetailScreen />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('addressed-artifact-home-unavailable')).not.toBeNull());
        expect(homes.requestsFor(artifactPath)).toEqual([]);
        expect(homes.requestsFor(detailPath)).toEqual([]);
        unreadable = false;
        await screen.pressByTestIdAsync('addressed-artifact-home-unavailable-action');
        await waitForHomeGovernance(() => expect(homes.requestsFor(artifactPath)[0]).toMatchObject({
            method: 'GET', serverId: addressed.serverId, token: addressed.token,
        }));
        await waitForHomeGovernance(() => expect(homes.requestsFor(detailPath)[0]).toMatchObject({
            method: 'POST', serverId: addressed.serverId, token: addressed.token, input: { reviewId: id },
        }));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:facts')?.children).toContain(addressed.summary));
        await screen.unmount();
        // The default route opens a cached Artifact. Use the same plain-row opener as Artifact sync.
        storage.getState().applyArtifacts([{ ...normalizePlainArtifactRow(active.artifact), sourceServerId: active.serverId }]);
        navigateToReview(id);
        screen = await renderScreenWithHappierUi(<ArtifactDetailScreen />);
        await waitForHomeGovernance(() => expect(homes.requestsFor(detailPath).some(request =>
            request.serverId === active.serverId && request.token === active.token)).toBe(true));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:facts')?.children).toContain(active.summary));
    } finally {
        reader.mockRestore();
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts, settings: previous.settings });
    }
});


it('opens the historical PR round at its exact address without controls for the later head', async () => {
    const id = 'returned-pull-request';
    const comparisonCapture: ReviewRoundComparisonCaptureV1 = {
        target: { kind: 'machine', machineId: 'review-machine' }, input: {
            cwd: '/repo', comparisonId: 'c'.repeat(64), source: {
                kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/repo', number: 17 },
            },
        },
    };
    const h1 = 'a'.repeat(40);
    const h2 = 'b'.repeat(40);
    const home = await addReviewHome(id, 'reviewer', 'Pull request Review', true, undefined, comparisonCapture,
        undefined, undefined, false, { roundCount: 2, rounds: [
            { reviewedHead: h1, summary: 'Findings for the returned head' },
            { reviewedHead: h2, summary: 'Findings for the later head' },
        ] });
    const target = new URL(reviewViewRoute(id, { serverId: home.serverId, roundOrdinal: 1 }), 'https://app.test');
    navigator.params = { id, ...Object.fromEntries(target.searchParams) };
    const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByType(ReviewRoundPicker).props.selectedRound).toBe(1);
            expect(screen.findHostByTestId('review-detail:facts')?.children).toContain('Findings for the returned head');
        });
        expect(screen.getTextContent()).not.toContain('Findings for the later head');
        expect(screen.findHostByTestId('review-detail:bulk:accept')).toBeNull();
        expect(screen.getTextContent()).not.toMatch(/\b(?:Accept|Merge)\b/u);
    } finally { await screen.unmount(); }
});

it('says why a teammate with Home-managed storage cannot open an encrypted shared Review', async () => {
    const id = 'waiting-review';
    const home = await addReviewHome(id, 'bea', 'Team round', true);
    // The Home refuses the content it holds no key for and answers the Review's row as locked.
    const { header: _header, body: _body, dataEncryptionKey: _key, ...row } = projectArtifactBoundaryReadRow(home.artifact);
    homes.answer(home.serverId, `GET /v1/artifacts/${id}`, { status: 409, body: { error: 'artifact_content_unavailable' } });
    homes.answer(home.serverId, 'POST /v1/artifacts/read', { body: { projection: 'headers', items: [{ artifactId: id, ok: true,
        artifact: { ...row, ownerAccountId: 'ann', access: 'view', encryptionMode: 'e2ee',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } }] } });
    const sealed = { t: 'encrypted' as const, c: 'c2VhbGVk' };
    homes.answer(home.serverId, `POST ${detailPath}`, { body: {
        review: { reviewId: id, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        // Another teammate already answered: their words are sealed with the same key.
        human: { reviewId: id, roundOrdinal: 1, requests: [],
            verdicts: [{ roundOrdinal: 1, accountId: 'cat', verdict: 'approve', revision: 1, submittedAt: 2, content: sealed }],
            needsYou: { reviewId: id, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } });
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId },
        settings: { ...previous.settings, scmResourceOpenLocation: 'happier' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigator.params = { id, serverId: home.serverId };
    const screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:failed')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainTitle'));
        expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainBody'));
        expect(screen.getTextContent()).not.toContain(t('common.error'));
    } finally {
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

it('renders an idle Review page without opening the workflow composer', async () => {
    const id = 'idle-review';
    const home = await addReviewHome(id, 'alice', 'Idle Review round', true, Promise.resolve());
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigator.params = { id, serverId: home.serverId };

    const visibleModals: string[] = [];
    function ObserveModal() {
        const kind = useVisibleModalKind();
        if (kind !== null) visibleModals.push(kind);
        return null;
    }

    const screen = await renderScreenWithHappierUi(
        <ModalProvider>
            <ObserveModal />
            <ReviewDetailRoute />
        </ModalProvider>,
    );
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:facts')?.children).toContain(home.summary));
        expect(visibleModals).toEqual([]);
    } finally {
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

it.each([
    { scenario: 'one accepted finding', twoFolders: false, fullStorage: false, session: false },
    { scenario: 'accepted findings in two folders', twoFolders: true, fullStorage: false, session: false },
    { scenario: 'an accepted finding from a Session Review', twoFolders: false, fullStorage: false, session: true },
    { scenario: 'one accepted finding when storage is full', twoFolders: false, fullStorage: true, session: false },
])('offers implementation for $scenario on a saved Review', async ({ scenario, twoFolders, fullStorage, session }) => {
    const id = 'implement-review';
    const home = await addReviewHome(id, scenario.toLowerCase().replaceAll(' ', '-'), 'Implement findings', true, Promise.resolve(),
        session ? undefined : {
            target: { kind: 'machine', machineId: 'machine' },
            input: { cwd: '/repo', comparisonId: 'c'.repeat(64), source: { kind: 'commit', commit: 'a'.repeat(40) } },
        }, session ? 'reviewed-session' : undefined);
    const workspace = session ? { machineId: 'session-machine', path: '/session/checkout' } : { machineId: 'machine', path: '/repo' };
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const root = buildReviewCommentFixture({
        id: 'implementation-root', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        workspace,
        finding: { id: 'root-finding', title: 'Fix the source', summary: 'A source bug', severity: 'high',
            category: 'correctness', filePath: 'src/bug.ts' },
    });
    const other = buildReviewCommentFixture({
        id: 'another-root', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'b'.repeat(64),
        reviewTriageStatus: twoFolders ? 'accept' : undefined,
        workspace: root.workspace,
        finding: { id: 'another-finding', title: 'Fix the test', summary: 'A test bug', severity: 'high',
            category: 'correctness', filePath: 'tests/bug.test.ts' },
    });
    let current = storePlainReviewCommentFixture(root);
    let prepared: ReturnType<typeof deriveReviewCommentStructuralMutationV1> | undefined;
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: () => ({
        body: { items: [current, storePlainReviewCommentFixture(other)], cursor: null },
    }) });
    homes.answer(home.serverId, 'POST /v1/reviews/comments/mutations/prepare', { select: input => {
        const request = ReviewCommentPrepareMutationRequestV1Schema.parse(input);
        prepared = deriveReviewCommentStructuralMutationV1({
            mutation: request.mutation, accountId: home.accountId, actor: { kind: 'user', userId: home.accountId },
            current: [current.structural], runtime: { now: () => 2, createId: prefix => `${prefix}-accept` },
        });
        return { body: { v: 1, receipt: 'accept', request, ...prepared, replayed: false,
            records: prepared.records.map(record => ({ ...record, previous: { structural: current.structural,
                source: { v: 1, layout: 'canonical_v1', envelope: current.sensitiveEnvelope } } })) } };
    } });
    homes.answer(home.serverId, 'POST /v1/reviews/comments/mutations/commit', { select: input => {
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(input);
        const changed = prepared?.records[0];
        const envelope = commit.records.find(record => record.commentId === root.id)?.sensitiveEnvelope;
        if (!changed || !envelope) throw new Error('Review finding was not prepared and sealed');
        current = { v: 1, structural: changed.structural, sensitiveEnvelope: envelope };
        return { body: { v: 1, bulkActionId: 'accepted', comments: [current], failed: [], replayed: false } };
    } });

    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigator.params = { id, serverId: home.serverId };
    const persistence = getPersistenceStorage();
    const save = persistence.set.bind(persistence);
    let rejectedWrite = false;
    const quota = fullStorage ? vi.spyOn(persistence, 'set').mockImplementation((key, value) => {
        if (key.startsWith('authoring-memory:v1:') && typeof value === 'string' && value.includes('"lastReviewCheckFix"')) {
            rejectedWrite = true;
            throw new DOMException('Device storage is full', 'QuotaExceededError');
        }
        return save(key, value);
    }) : undefined;

    const { WorkflowRunComposer } = await import('@/components/workflows/run/WorkflowRunComposer');
    const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
        await screen.pressByTestIdAsync('review-findings:select-mode');
        await screen.pressByTestIdAsync(`review-findings:select:${root.id}`);
        await screen.pressByTestIdAsync('review-detail:bulk:accept');
        await vi.waitFor(() => expect(current.structural.reviewTriageStatus, screen.getTextContent()).toBe('accept'));
        if (twoFolders) await screen.pressByTestIdAsync(`review-findings:select:${other.id}`);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:implement-primary')).not.toBeNull());
        await act(async () => screen.pressByTestId('review-detail:implement-primary'));

        if (twoFolders) {
            await vi.waitFor(() => expect(screen.findHostByTestId('review-implement:per-folder')).not.toBeNull());
            await screen.pressByTestIdAsync('review-implement:per-folder');
        }

        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-implement:check-fix')).not.toBeNull());
        await screen.pressByTestIdAsync('review-implement:check-fix');
        await act(async () => screen.pressByTestId('transcript-send-to-session-option-new-session'));
        await vi.waitFor(() => {
            if (fullStorage) expect(rejectedWrite).toBe(true);
            expect(screen.findAllByType(WorkflowRunComposer)[0]?.props).toMatchObject({
                machineId: workspace.machineId, directory: workspace.path,
                definition: {
                    inputs: expect.arrayContaining([expect.objectContaining({ name: 'checker' })]),
                    blocks: [{ repetition: { items: { value: [
                        { commentIds: [root.id], first: true },
                        ...(twoFolders ? [{ commentIds: [other.id], first: false }] : []),
                    ] } } }],
                },
            });
        });
    } finally {
        quota?.mockRestore();
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

const fixPrimary = 'review-detail:implement-primary';
const fixNewSession = 'transcript-send-to-session-option-new-session';

async function openFixReview(options: Readonly<{ roundCount?: number }> = {}) {
    const id = 'fix-button-review';
    const home = await addReviewHome(id, 'fix-button-owner', 'Review the work', true, Promise.resolve(),
        undefined, undefined, undefined, false, { roundCount: options.roundCount });
    const scope = { serverId: home.serverId, accountId: home.accountId };
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(home.serverId, 'GET /v1/features', { body: features });
    homes.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const machineId = 'fix-computer';
        const target = installSessionActionFixture({ homes, storage, serverId: home.serverId, session: {
            id: 'fix-session', ownerAccountId: home.accountId, encryptionMode: 'plain', active: false,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'codex' },
        } });
        const computer = createMachineFixture({ id: machineId, active: false, activeAt: Date.now(), presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest(scope, [computer]);
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: home.accountId, machine: computer });
        homes.answer(home.serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
        homes.answer(home.serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(home.serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
        const finding = (name: string, fingerprint: string, roundOrdinal: number) => buildReviewCommentFixture({
            id: name, reviewId: id, accountId: home.accountId, roundOrdinal, findingIdentity: fingerprint.repeat(64),
            workspace: { machineId, path: '/repo' }, reviewTriageStatus: 'accept', body: `Investigate ${name}.`,
            finding: { id: name, title: name, summary: `Investigate ${name}.`, severity: 'high', category: 'correctness', filePath: `src/${name}.ts` },
        });
        const first = finding('first-finding', 'a', 1);
        const second = finding('second-finding', 'b', options.roundCount ?? 1);
        homes.answer(home.serverId, 'GET /v1/reviews/comments', {
            body: { items: [first, second].map(storePlainReviewCommentFixture), cursor: null },
        });
        const pendingPath = `/v2/sessions/${target.id}/pending`;
        homes.answer(home.serverId, `GET ${pendingPath}`, { body: { pending: [] } });
        homes.answer(home.serverId, `POST ${pendingPath}`, { select: input => ({
            body: { pending: { localId: Reflect.get(input as object, 'localId') }, didWrite: true,
                requestedAction: Reflect.get(input as object, 'requestedAction') },
        }) });
        navigator.params = { id, serverId: home.serverId };
        navigator.push.mockClear();
        const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        return { screen, scope, id, first, second, machineId, target, pendingPath, close: async () => {
            await screen.unmount();
            await connection.dispose();
        } };
    } catch (error) {
        await connection.dispose();
        throw error;
    }
}

it.each(['existing Session', 'plain New Session'] as const)('sends only the findings offered in the open old round to %s', async destination => {
    const page = await openFixReview({ roundCount: 2 });
    const { screen } = page;
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:rounds')).not.toBeNull());
        await chooseReviewRound(screen, 1);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('runPage.review.implementFixes', { count: 1 })));
        await act(async () => screen.pressByTestId(fixPrimary));
        const targetId = destination === 'existing Session' ? `transcript-send-to-session-option-${page.target.id}` : fixNewSession;
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(targetId)).not.toBeNull());
        await screen.pressByTestIdAsync(targetId);

        let input: string | undefined;
        if (destination === 'existing Session') {
            const posts = () => homes.requestsFor(page.pendingPath).filter(request => request.method === 'POST');
            await waitForHomeGovernance(() => expect(posts()).toHaveLength(1));
            input = JSON.stringify(posts()[0]?.input);
        } else {
            const newSessionNavigation = () => navigator.push.mock.calls.find(([target]) => target.pathname === '/new')?.[0];
            await waitForHomeGovernance(() => expect(newSessionNavigation()?.params.draftId).toBeDefined());
            const draftId = newSessionNavigation()?.params.draftId;
            const draft = readNewSessionDraftFromRepository({ scope: page.scope, draftId });
            input = JSON.stringify(draft?.composerAttachmentSeeds);
        }
        expect(input).toContain(page.first.body);
        expect(input).not.toContain(page.second.body);
    } finally {
        await page.close();
    }
});

it('opens one Fix picker for two presses and releases it on dismissal', async () => {
    const page = await openFixReview();
    const { screen } = page;
    const show = vi.spyOn(Modal, 'show');
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(fixPrimary)).not.toBeNull());
        const fix = () => screen.findAllByType(PageHeaderActionButton).find(button => button.props.action.testID === fixPrimary)?.props.action;
        const pressFix = fix()?.onPress;
        if (!pressFix) throw new Error('Expected the mounted Fix action');
        await act(async () => {
            void pressFix();
            void pressFix();
        });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(fixNewSession)).not.toBeNull());
        expect(show).toHaveBeenCalledTimes(1);
        expect(fix()).toMatchObject({ title: t('session.planOutput.sending'), disabled: true });
        await act(async () => show.mock.calls[0]?.[0].onRequestClose?.());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(fixNewSession)).toBeNull());
        expect(fix()).toMatchObject({ title: t('runPage.review.implementFixes', { count: 2 }), disabled: false });
        await act(async () => screen.pressByTestId(fixPrimary));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(fixNewSession)).not.toBeNull());
        expect(show).toHaveBeenCalledTimes(2);
    } finally {
        show.mockRestore();
        await page.close();
    }
});

it('sends the current selection from the mounted Apply action with a prior Workflow input', async () => {
    const id = 'workflow-fix-review';
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve());
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(home.serverId, 'GET /v1/features', { body: features });
    homes.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const machineId = 'fix-computer';
        const target = installSessionActionFixture({ homes, storage, serverId: home.serverId, session: {
            id: 'fix-session', ownerAccountId: home.accountId, encryptionMode: 'plain', active: false,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'codex' },
        } });
        const computer = createMachineFixture({ id: machineId, active: false, activeAt: Date.now(), presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest({ serverId: home.serverId, accountId: home.accountId }, [computer]);
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: home.accountId, machine: computer });
        homes.answer(home.serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
        homes.answer(home.serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(home.serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });

        const workflowRunId = 'review-workflow';
        const addFinding = (name: string, fingerprint: string, body: string) => buildReviewCommentFixture({
            id: name, reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: fingerprint.repeat(64),
            author: { kind: 'workflow', runId: workflowRunId }, workspace: { machineId, path: '/repo' },
            reviewTriageStatus: 'accept', body,
            finding: { id: name, title: name, summary: body, severity: 'high', category: 'correctness', filePath: `src/${name}.ts` },
        });
        const done = addFinding('first-finding', 'a', 'Check the first result.');
        const stillOpen = addFinding('second-finding', 'b', 'Check the other result.');
        const unselected = addFinding('third-finding', 'c', 'Inspect the unrelated result.');
        let findings = [done, stillOpen, unselected];
        let commentReads = 0;
        homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: () => {
            commentReads += 1;
            return { body: { items: findings.map(storePlainReviewCommentFixture), cursor: null } };
        } });
        const pendingPath = `/v2/sessions/${target.id}/pending`;
        // Start at the Home boundary after the Workflow's turn input was delivered.
        // The daemon's Workflow runtime and its initial delivery run in the CLI suite.
        const workflowLocalId = deriveWorkflowSessionInputLocalIdV2({
            purpose: 'invocation', runId: workflowRunId, invocationRecordId: 'fix-record', workDepth: 1,
        });
        const sent = new Map<string, unknown>([[workflowLocalId, { localId: workflowLocalId, message: [done.body, stillOpen.body].join('\n') }]]);
        homes.answer(home.serverId, `POST ${pendingPath}`, { select: input => {
            if (!input || typeof input !== 'object') throw new Error('Expected the Pending enqueue body');
            const localId = PendingLocalIdSchema.parse(Reflect.get(input, 'localId'));
            const didWrite = !sent.has(localId);
            if (didWrite) sent.set(localId, input);
            return { body: { pending: { localId }, didWrite, requestedAction: Reflect.get(input, 'requestedAction') } };
        } });
        homes.answer(home.serverId, `GET ${pendingPath}`, { body: { pending: [] } });
        const revised = { ...stillOpen, body: 'Check the changed result before retrying.', bodyVersion: 2, serverRevision: 2 };
        findings = [{ ...done, reviewTriageStatus: 'reject', serverRevision: 2 }, revised, unselected];
        navigator.params = { id, serverId: home.serverId };
        const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        try {
            const apply = 'review-detail:implement-primary';
            const destination = `transcript-send-to-session-option-${target.id}`;
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
            await screen.pressByTestIdAsync('review-findings:select-mode');
            await screen.pressByTestIdAsync(`review-findings:select:${done.id}`);
            await screen.pressByTestIdAsync(`review-findings:select:${stillOpen.id}`);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(apply)).not.toBeNull());
            await screen.pressByTestIdAsync(apply);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).not.toBeNull());
            await screen.pressByTestIdAsync(destination);
            await waitForHomeGovernance(() => expect(sent.size).toBe(2));
            const input = JSON.stringify([...sent.values()][1]);
            expect(input).toContain(revised.body);
            expect(input).not.toContain(done.body);
            expect(input).not.toContain(stillOpen.body);
            expect(input).not.toContain(unselected.body);

            // The picker can remain open while the selected finding changes on the Home.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(apply)).not.toBeNull());
            await screen.pressByTestIdAsync(apply);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).not.toBeNull());
            findings = [findings[0]!, { ...revised, reviewTriageStatus: 'reject', serverRevision: 3 }, unselected];
            const beforeConfirm = commentReads;
            await screen.pressByTestIdAsync(destination);
            await waitForHomeGovernance(() => expect(commentReads).toBeGreaterThan(beforeConfirm));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).toBeNull());
            expect(homes.requestsFor(pendingPath).filter(request => request.method === 'POST')).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it.each([false, true])('retries the same mounted Apply after a lost Computer answer and late delivery (reopen: %s)', async reopen => {
    const id = 'late-computer-fix';
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve());
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const serverIdentityId = 'srv_review_retry';
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(home.serverId, 'GET /v1/features', { body: features });
    homes.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, serverIdentityId, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const { serverId } = connection;
        const outboxScope = { serverId, accountId: home.accountId };
        const machineId = 'repair-computer';
        const target = installSessionActionFixture({ homes, storage, serverId, session: {
            id: 'repair-session', ownerAccountId: home.accountId, encryptionMode: 'plain', active: true,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'claude' },
        } });
        await publishMachineInventoryForTest(outboxScope, [
            createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1 }),
        ]);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const addFinding = (name: string, fingerprint: string, body: string) => buildReviewCommentFixture({
            id: name, reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: fingerprint.repeat(64),
            author: { kind: 'workflow', runId: 'source-review' },
            workspace: { machineId, path: '/repo' }, reviewTriageStatus: 'accept', body,
            finding: { id: name, title: name, summary: body, severity: 'high', category: 'correctness', filePath: `src/${name}.ts` },
        });
        const selected = addFinding('first-finding', 'a', 'Check the first result.');
        const alternative = addFinding('second-finding', 'b', 'Check the other result.');
        homes.answer(home.serverId, 'GET /v1/reviews/comments', {
            body: { items: [selected, alternative].map(storePlainReviewCommentFixture), cursor: null },
        });
        const { machine } = await answerExternalActionAccountForHome(homes, home.serverId, {
            machineId, actionId: 'action.spec.get', tokenEpoch: 0,
            execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), {
                surface: 'ui', includeOutputSchema: false,
            }) }),
        });
        homes.answer(home.serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(home.serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
        const attempts: Array<{ localId: string; message: string }> = [];
        const stored = new Map<string, string>();
        const messagePath = (localId: string) => `/v2/sessions/${target.id}/messages/by-local-id/${encodeURIComponent(localId)}`;
        const publish = ({ localId, message }: { localId: string; message: string }) => {
            stored.set(localId, message);
            homes.answer(home.serverId, `GET ${messagePath(localId)}`, { body: { message: {
                id: `message-${stored.size}`, seq: stored.size, localId, createdAt: 3, updatedAt: 3,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: message } } },
            } } });
        };
        await answerExternalActionAccountForHome(homes, home.serverId, {
            machineId, actionId: 'session.message.send', tokenEpoch: 0,
            execute(input, { requestId }) {
                if (!input || typeof input !== 'object' || !('message' in input) || typeof input.message !== 'string') {
                    throw new Error('Expected the direct Review input');
                }
                const localId = 'localId' in input && typeof input.localId === 'string'
                    ? input.localId : deriveActionRequestPendingLocalId(requestId ?? '');
                const attempt = { localId, message: input.message };
                attempts.push(attempt);
                if (attempts.length === 1) {
                    homes.answer(home.serverId, `GET ${messagePath(localId)}`, { status: 404, body: {} });
                    throw new TypeError('Failed to fetch');
                }
                publish(attempt);
                return { status: 'accepted', localId };
            },
        });
        const pendingPath = `/v2/sessions/${target.id}/pending`;
        const pendingAttempts: string[] = [];
        homes.answer(home.serverId, `POST ${pendingPath}`, { select: input => {
            if (!input || typeof input !== 'object') throw new Error('Expected the Pending retry body');
            const localId = PendingLocalIdSchema.parse(Reflect.get(input, 'localId'));
            pendingAttempts.push(localId);
            if (!stored.has(localId)) throw new Error('The original Computer delivery has not arrived');
            return { status: 409, body: { code: 'session_input_idempotency_conflict' } };
        } });
        homes.answer(home.serverId, `GET ${pendingPath}`, { body: { pending: [] } });
        navigator.params = { id, serverId };
        let screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        try {
            const apply = 'review-detail:implement-primary';
            const destination = `transcript-send-to-session-option-${target.id}`;
            const applyToSession = async () => {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(apply)).not.toBeNull());
                await screen.pressByTestIdAsync(apply);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).not.toBeNull());
                await screen.pressByTestIdAsync(destination);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).toBeNull());
            };
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
            await screen.pressByTestIdAsync('review-findings:select-mode');
            await screen.pressByTestIdAsync(`review-findings:select:${selected.id}`);
            await applyToSession();
            await waitForHomeGovernance(() => expect(attempts, homes.requests
                .map(request => `${request.method} ${request.path}`).join('\n')).toHaveLength(1));
            expect(attempts[0]!.message).toContain(selected.body);
            expect(attempts[0]!.message).not.toContain(alternative.body);
            expect(stored.size).toBe(0);
            expect(pendingAttempts).toEqual([]);

            const original = attempts[0]!;
            const retained = () => findPendingOutboxMessage(target.id, original.localId, outboxScope);
            await waitForHomeGovernance(() => expect(homes.requestsFor(messagePath(original.localId))
                .filter(request => request.method === 'GET')).toHaveLength(1));
            await waitForHomeGovernance(async () => expect(await retained()).toMatchObject({ localId: original.localId }));

            publish(original);
            if (reopen) {
                await screen.unmount();
                screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
                await screen.pressByTestIdAsync('review-findings:select-mode');
                await screen.pressByTestIdAsync(`review-findings:select:${selected.id}`);
            }
            await applyToSession();
            await waitForHomeGovernance(() => expect(attempts.length + pendingAttempts.length).toBe(2));
            expect(attempts.map(({ localId }) => localId)).toEqual([original.localId]);
            await waitForHomeGovernance(async () => expect(await retained()).toBeNull());
            expect(pendingAttempts).toEqual([original.localId]);
            expect([...stored.keys()]).toEqual([original.localId]);

            await screen.pressByTestIdAsync(`review-findings:select:${alternative.id}`);
            await screen.pressByTestIdAsync(`review-findings:select:${selected.id}`);
            await applyToSession();
            await waitForHomeGovernance(() => expect(attempts).toHaveLength(2));
            expect(attempts[1]!.localId).not.toBe(original.localId);
            expect(attempts[1]!.message).toContain(alternative.body);
            expect([...stored.keys()]).toEqual([original.localId, attempts[1]!.localId]);
        } finally {
            await screen.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it.each([
    { kind: 'existing', closes: true },
    { kind: 'newHere', closes: true },
    { kind: 'newElsewhere', closes: true },
    { kind: 'existing', closes: false },
    { kind: 'existing', closes: true, reopen: true },
    { kind: 'existing', closes: false, loseReply: true },
] as const)('sends or refuses the whole edited selection ($kind, closes: $closes, reopen: $reopen, lost reply: $loseReply)', async (scenario) => {
    const { kind, closes } = scenario;
    const reopen = 'reopen' in scenario;
    const loseReply = 'loseReply' in scenario;
    const id = 'atomic-fix-review';
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve());
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    homes.answer(home.serverId, 'GET /v1/features', { body: features });
    homes.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        const machineId = 'fix-computer';
        const target = installSessionActionFixture({ homes, storage, serverId: home.serverId, session: {
            id: 'fix-session', ownerAccountId: home.accountId, encryptionMode: 'plain', active: false,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/alice', machineId, flavor: 'codex' },
        } });
        const computer = createMachineFixture({ id: machineId, active: false, activeAt: Date.now(), presenceProtocolVersion: 1 });
        await publishMachineInventoryForTest({ serverId: home.serverId, accountId: home.accountId }, [computer]);
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: home.accountId, machine: computer });
        homes.answer(home.serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
        homes.answer(home.serverId, 'GET /v1/machines', { body: [machine] });
        homes.answer(home.serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });

        const workflowRunId = 'review-workflow';
        const addFinding = (name: string, fingerprint: string, body: string) => buildReviewCommentFixture({
            id: name, reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: fingerprint.repeat(64),
            author: { kind: 'workflow', runId: workflowRunId }, workspace: { machineId, path: '/repo' },
            reviewTriageStatus: 'accept', body,
            finding: { id: name, title: name, summary: body, severity: 'high', category: 'correctness', filePath: `src/${name}.ts` },
        });
        const done = addFinding('first-finding', 'a', 'Check the first result.');
        const stillOpen = addFinding('second-finding', 'b', 'Check the other result.');
        let confirming = false;
        homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: () => {
            const first = closes && confirming
                ? { ...done, reviewTriageStatus: 'reject' as const, serverRevision: 2 } : done;
            return { body: { items: [first, stillOpen].map(storePlainReviewCommentFixture), cursor: null } };
        } });
        const pendingPath = `/v2/sessions/${target.id}/pending`;
        homes.answer(home.serverId, `GET ${pendingPath}`, { body: { pending: [] } });
        const pending = new Set<unknown>();
        homes.answer(home.serverId, `POST ${pendingPath}`, { select: input => {
            if (!input || typeof input !== 'object') throw new Error('Expected the Pending enqueue body');
            const localId = Reflect.get(input, 'localId');
            const didWrite = !pending.has(localId);
            pending.add(localId);
            if (loseReply && didWrite) return { body: {} };
            return { body: { pending: { localId }, didWrite, requestedAction: Reflect.get(input, 'requestedAction') } };
        } });
        navigator.params = { id, serverId: home.serverId, oneByOne: '1' };
        const openWalk = () => renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        let screen = await openWalk();
        try {
            const editedText = 'Check both selected readers and add the regression test.';
            const destination = kind === 'existing'
                ? `transcript-send-to-session-option-${target.id}` : 'transcript-send-to-session-option-new-session';
            await waitForHomeGovernance(() => {
                const send = screen.findHostByTestId('review-one:send');
                expect(send).not.toBeNull();
                expect(send?.props.accessibilityState?.disabled).not.toBe(true);
            });
            await act(async () => screen.changeTextByTestId('review-one:add', editedText));
            if (reopen) {
                await screen.unmount();
                confirming = true;
                screen = await openWalk();
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId('review-one:add')?.props.value).toBe(editedText);
                    expect(screen.findHostByTestId('review-one:chosen:first-finding')).not.toBeNull();
                    expect(screen.findHostByTestId('review-one:chosen:second-finding')).not.toBeNull();
                });
            }
            // The card opens the very text that goes out, with what was just added.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-one:whole-message')).not.toBeNull());
            await screen.pressByTestIdAsync('review-one:whole-message');
            const read = () => collectNodeText(screen.findHostByTestId('review-one:message-text')!).join('');
            await waitForHomeGovernance(() => expect(read()).toContain(editedText));
            const shownText = read();
            expect(shownText).toContain('first-finding');
            if (kind === 'newHere') {
                confirming = true;
                await screen.pressByTestIdAsync('review-one:send');
            } else {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-one:elsewhere')).not.toBeNull());
                await screen.pressByTestIdAsync('review-one:elsewhere');
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).not.toBeNull());
                confirming = true;
                await screen.pressByTestIdAsync(destination);
            }
            if (!closes) {
                const posts = () => homes.requestsFor(pendingPath).filter(request => request.method === 'POST');
                await waitForHomeGovernance(() => {
                    expect(posts()).toHaveLength(1);
                    expect(JSON.stringify(posts()[0]?.input)).toContain(JSON.stringify(shownText));
                });
                if (loseReply) {
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:implement-retry')).not.toBeNull());
                    await screen.unmount();
                    screen = await openWalk();
                    await waitForHomeGovernance(() => {
                        expect(screen.findHostByTestId('review-one:add')?.props.value).toBe(editedText);
                        expect(screen.findHostByTestId('review-one:elsewhere')).not.toBeNull();
                    });
                    await screen.pressByTestIdAsync('review-one:elsewhere');
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId(destination)).not.toBeNull());
                    await screen.pressByTestIdAsync(destination);
                    await waitForHomeGovernance(() => expect(posts()).toHaveLength(2));
                    expect(posts()[1]?.input).toEqual(posts()[0]?.input);
                    expect(pending.size).toBe(1);
                    await waitForHomeGovernance(() => {
                        const send = screen.findHostByTestId('review-one:send');
                        expect(send?.props.accessibilityState?.disabled).toBe(true);
                        expect(send?.props.accessibilityState?.busy).not.toBe(true);
                    });
                    await screen.unmount();
                    screen = await openWalk();
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-one:add')?.props.value).toBe(''));
                }
                return;
            }
            await waitForHomeGovernance(() => {
                const refusal = screen.findAllByType(SurfaceStateCard).find(card =>
                    card.props.diagnosticCode === 'review_apply_findings_changed');
                expect(refusal).toBeDefined();
                expect(refusal?.props.reason).toContain(done.finding?.title);
                expect(refusal?.props.reason).not.toContain(stillOpen.finding?.title);
            });
            expect(homes.requestsFor(pendingPath).filter(request => request.method === 'POST')).toEqual([]);
        } finally {
            await screen.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it('keeps a walk in its selected round when the Home publishes a newer-round finding', async () => {
    const id = 'walk-round-arrival';
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve(), undefined, undefined,
        undefined, false, { roundCount: 2 });
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const scope = { serverId: home.serverId, accountId: home.accountId };
    const finding = (name: string, roundOrdinal: number, fingerprint: string) => buildReviewCommentFixture({
        id: name, reviewId: id, accountId: home.accountId, roundOrdinal, findingIdentity: fingerprint.repeat(64),
        finding: { id: name, title: `${name} finding`, summary: `Review ${name}`, severity: 'high', category: 'correctness' },
    });
    const beta = finding('Beta', 1, 'b');
    const theta = finding('Theta', 2, 'c');
    const sameRound = finding('Gamma', 1, 'd');
    const stored = [storePlainReviewCommentFixture(beta)];
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: () => ({ body: { items: stored, cursor: null } }) });
    const publish = async (comment: typeof beta) => {
        stored.push(storePlainReviewCommentFixture(comment));
        homes.answer(home.serverId, `GET /v1/reviews/comments/${comment.id}`, { body: { comment: stored.at(-1) } });
        await act(async () => publishHomeAccountChange(home.serverId, [id], { changeKinds: ['artifact'], artifactKinds: ['review.v1'],
            feedPageConsumed: true, reviewCommentChanges: [{ reviewId: id, commentId: comment.id,
                serverRevision: comment.serverRevision, state: comment.state }] }));
    };
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        navigator.params = { id, serverId: home.serverId, roundOrdinal: '1', oneByOne: '1' };
        let screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(`review-one:card:${beta.id}`)).not.toBeNull());
            await publish(theta);
            // Wait for the real comment store to publish Theta before checking its absence from this round's walk.
            await waitForHomeGovernance(() => expect(readReviewRunComments({ scope, reviewId: id }).comments
                .some(comment => comment.id === theta.id && comment.roundOrdinal === 2)).toBe(true));
            expect(screen.findHostByTestId('one-by-one.add-arrived')).toBeNull();
            expect(screen.findHostByTestId(`review-one:card:${beta.id}`)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.round', { round: 1 }));

            await publish(sameRound);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('one-by-one.add-arrived')).not.toBeNull());
            expect(screen.findHostByTestId(`review-one:card:${beta.id}`)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('reviewOneByOne.arrived', { count: 1 }));

            // The newer round the person looks at stands in the address, so the walk opens there again.
            const inRoundTwo = () => waitForHomeGovernance(() => expect(screen.findByType(ReviewOneByOne).props.round)
                .toBe(t('reviewWalkthrough.detail.round', { round: 2 })));
            await screen.pressByTestIdAsync('review-one:newer-look');
            await inRoundTwo();
            await screen.unmount();
            screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
            await inRoundTwo();

            await screen.unmount();
            navigator.resetParams();
            navigator.params = { id, serverId: home.serverId };
            screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(theta.finding?.title));
        } finally {
            await screen.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it.each([
    { decision: 'defer', needsPerson: true },
    { decision: 'needs_refinement', needsPerson: true },
    { decision: 'accept', needsPerson: false },
] as const)('says in the head what the Reviews list says of a last finding set to $decision', async ({ decision, needsPerson }) => {
    const id = `head-${decision}`;
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve(), undefined, undefined,
        { reviewerIds: ['first'], reviewerOutcomes: [{ reviewerId: 'first', outcome: 'completed' }] }, false, { findings: 1 });
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const finding = buildReviewCommentFixture({ id: 'last-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        reviewTriageStatus: decision, finding: { id: 'last-finding', title: 'Validate the input', summary: 'Accepts invalid text', severity: 'high', category: 'correctness' } });
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { body: { items: [storePlainReviewCommentFixture(finding)], cursor: null } });
    const connection = await restoreServerAccountForTest({ serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request) });
    try {
        navigator.params = { id, serverId: home.serverId };
        const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        try {
            const toDecide = t('reviewWalkthrough.detail.glanceToDecide', { count: 1 });
            const allDecided = t('reviewWalkthrough.detail.glanceAllDecided');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Validate the input'));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(needsPerson ? toDecide : allDecided));
            expect(screen.getTextContent()).not.toContain(needsPerson ? allDecided : toDecide);
        } finally { await screen.unmount(); }
    } finally { await connection.dispose(); }
});

it('replaces an open findings walk with the missing Review state after deletion', async () => {
    const id = 'deleted-walk-review';
    const home = await addReviewHome(id, 'alice', 'Review the work', true, Promise.resolve());
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    homes.answer(home.serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const finding = buildReviewCommentFixture({
        id: 'walk-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        finding: { id: 'walk-finding', title: 'Validate the input', summary: 'The caller accepts invalid text', severity: 'high', category: 'correctness' },
    });
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { body: { items: [storePlainReviewCommentFixture(finding)], cursor: null } });
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    try {
        navigator.params = { id, serverId: home.serverId, oneByOne: '1' };
        const screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-one:card:walk-finding')).not.toBeNull());
            homes.answer(home.serverId, `POST ${detailPath}`, { status: 404, body: { error: 'review_not_found' } });
            await act(async () => publishHomeAccountChange(home.serverId, [id], { changeKinds: ['artifact'], artifactKinds: ['review.v1'] }));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:missing')).not.toBeNull());
            expect(screen.findHostByTestId('review-one:card:walk-finding')).toBeNull();
        } finally {
            await screen.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it('opens a cold Review link in its named Home with one bundled detail and a parallel comments read', async () => {
    const id = 'cold-review-link';
    const active = await addReviewHome(id, 'alice', 'Current Home round', true);
    const finishDetail = createDeferred<void>();
    const addressed = await addReviewHome(id, 'bea', 'Linked Home round', false, finishDetail.promise);
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: active.serverId, accountId: active.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    // This is the external URL's route parameter, read via the navigation boundary.
    const url = new URL(reviewViewRoute(id, { serverId: addressed.serverId }), 'https://app.test');
    navigator.params = { id: decodeURIComponent(url.pathname.split('/').at(-1)!), ...Object.fromEntries(url.searchParams) };
    const screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
    const getReads = () => homes.requests.filter(request => request.path.split('?')[0] === detailPath);
    const bodyReads = () => [...homes.requestsFor(`/v1/artifacts/${id}`), ...homes.requestsFor('/v1/artifacts/read')];
    const commentReads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/comments');
    try {
        await waitForHomeGovernance(() => expect([...getReads(), ...bodyReads()]).not.toHaveLength(0));
        expect(bodyReads()).toEqual([]);
        expect(getReads()).toMatchObject([{ method: 'POST', path: `${detailPath}?includeContentArtifact=true`,
            serverId: addressed.serverId, token: addressed.token, input: { reviewId: id } }]);
        await waitForHomeGovernance(() => expect(commentReads()).toMatchObject([{ serverId: addressed.serverId, token: addressed.token }]));
        finishDetail.resolve();
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:facts')?.children).toContain(addressed.summary));
        expect(bodyReads()).toEqual([]);
        expect(getReads()).toHaveLength(1);
        expect(commentReads()).toHaveLength(1);
    } finally {
        finishDetail.resolve();
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

it('asks for the sign-in of the Team that shares the Review instead of saying it is missing', async () => {
    const id = 'team-review';
    const home = await addReviewHome(id, 'alice', 'Team round', true);
    homes.answer(home.serverId, `POST ${detailPath}`, { status: 404, body: { error: 'review_not_found', signInTeamId: 'design-team' } });
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigator.params = { id, serverId: home.serverId };
    const screen = await renderScreenWithHappierUi(<ReviewDetailRoute />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:failed')).not.toBeNull());
        expect(screen.findByTestId('review-detail:failed-action')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('teams.entry.ssoRequiredTitle'));
    } finally {
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

it.each(['answers', 'fails'] as const)('opens an editable Session handover from a saved Review whose worker is gone when the pending page %s', async pendingPage => {
    const id = 'handover-review';
    const home = await addReviewHome(id, 'handover-home', 'Review the sync fix', true, Promise.resolve(), {
        target: { kind: 'machine', machineId: 'gone-machine' },
        input: { cwd: '/gone/checkout', comparisonId: 'c'.repeat(64), source: { kind: 'branch', base: 'main', head: 'worker/sync-fix' } },
    }, 'gone-session', {
        summary: 'Sync still fails after retry',
        reviewerIds: ['test-reviewer'],
        reviewerOutcomes: [{ reviewerId: 'test-reviewer', outcome: 'failed', tryIt: {
            v: 1, targets: [{ targetId: 'test-app', kind: 'browser' }], scenarios: [{ scenarioId: 'retry', title: 'Retry' }],
            steps: [{ scenarioId: 'retry', stepId: 'retry-reconnect', targetId: 'test-app', occurrence: 1, attempt: 1,
                title: 'Reconnect before retrying', verdict: 'failed', verification: 'checked', observed: 'Cursor reset',
                actions: [], moments: [] }],
            recordings: [], notCovered: [],
        } }],
    });
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    const open = buildReviewCommentFixture({
        id: 'open-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        finding: { id: 'retry-finding', title: 'Retry loses the cursor', summary: 'The next fetch drops the saved cursor.',
            severity: 'high', category: 'correctness', filePath: 'src/retry.ts' },
    });
    const dismissed = buildReviewCommentFixture({
        id: 'dismissed-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'b'.repeat(64),
        reviewTriageStatus: 'reject',
        finding: { id: 'dismissed', title: 'Old diagnosis', summary: 'Already dismissed.',
            severity: 'high', category: 'correctness', filePath: 'src/old.ts' },
    });
    const fixed = buildReviewCommentFixture({
        id: 'fixed-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'f'.repeat(64),
        reviewTriageStatus: 'accept', state: 'resolved',
        finding: { id: 'fixed', title: 'The retry wait was unbounded', summary: 'The fix already landed.',
            severity: 'high', category: 'correctness', filePath: 'src/clock.ts' },
    });
    const later = buildReviewCommentFixture({
        id: 'later-page', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'd'.repeat(64),
        finding: { id: 'later', title: 'Retry also duplicates events', summary: 'The retry emits the event twice.',
            severity: 'high', category: 'correctness', filePath: 'src/emit.ts' },
    });
    const displayContinuation = createDeferred<void>();
    let firstPages = 0;
    let continuations = 0;
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: (_input, request) => {
        const query = new URL(request.url).searchParams;
        if (!query.has('cursor')) {
            firstPages += 1;
            return { body: { items: [storePlainReviewCommentFixture(open), storePlainReviewCommentFixture(dismissed)], cursor: 'next-page' } };
        }
        continuations += 1;
        if (continuations === 1 && pendingPage === 'fails') return { status: 500, body: { error: 'internal' }, respondAfter: displayContinuation.promise };
        return {
            body: { items: [storePlainReviewCommentFixture(later), storePlainReviewCommentFixture(fixed)], cursor: null },
            ...(continuations === 1 ? { respondAfter: displayContinuation.promise } : {}),
        };
    } });
    const previous = storage.getState();
    const scope = { serverId: home.serverId, accountId: home.accountId };
    storage.setState({ profileScope: scope });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigator.params = { id, serverId: home.serverId };
    navigator.push.mockClear();
    const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Retry loses the cursor'));
        expect(screen.getTextContent()).not.toContain('Retry also duplicates events');
        await screen.pressByTestIdAsync('review-detail:more.trigger');
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:hand-over')).not.toBeNull());
        await waitForHomeGovernance(() => expect(continuations).toBe(1));
        const firstPagesOfThePage = firstPages;
        await screen.pressByTestIdAsync('review-detail:hand-over');
        // It reads everything itself and joins the page's own request for the second page.
        await waitForHomeGovernance(() => expect(firstPages).toBeGreaterThan(firstPagesOfThePage));
        expect(navigator.push).not.toHaveBeenCalled();
        await act(async () => displayContinuation.resolve());
        if (pendingPage === 'fails') {
            // The shared failure is said, and pressing again reads anew.
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('common.error')));
            expect(continuations).toBe(1);
            expect(navigator.push).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('review-detail:more.trigger');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:hand-over')).not.toBeNull());
            await screen.pressByTestIdAsync('review-detail:hand-over');
        }
        await waitForHomeGovernance(() => expect(navigator.push).toHaveBeenCalledWith({
            pathname: '/new', params: expect.objectContaining({ draftServerId: home.serverId, draftAccountId: home.accountId }),
        }));
        const navigation = navigator.push.mock.calls.find(([target]) => target.pathname === '/new')?.[0];
        const draft = readNewSessionDraftFromRepository({ scope, draftId: navigation.params.draftId });
        expect(draft?.input).toEqual(expect.stringContaining('Review the sync fix'));
        expect(draft?.input).toEqual(expect.stringContaining('worker/sync-fix'));
        expect(draft?.input).toEqual(expect.stringContaining('Sync still fails after retry'));
        expect(draft?.input).toEqual(expect.stringContaining('Reconnect before retrying: failed (checked) — Cursor reset'));
        expect(draft?.input).toEqual(expect.stringContaining('The next fetch drops the saved cursor.'));
        expect(draft?.input).toEqual(expect.stringContaining('The retry emits the event twice.'));
        if (pendingPage === 'answers') expect(continuations).toBe(1);
        expect(draft?.input).toContain(`- ${t('reviewWalkthrough.detail.testers.place', { count: 1 })}: failed`);
        expect(draft?.input).not.toContain('test-reviewer');
        expect(draft?.input).not.toEqual(expect.stringContaining('The retry wait was unbounded'));
        expect(draft?.input).not.toEqual(expect.stringContaining('Old diagnosis'));
        expect(draft?.selectedMachineId).toBeNull();
    } finally {
        displayContinuation.resolve();
        await screen.unmount();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
});

it.each([
    { source: { kind: 'workingTree' }, present: true, readable: true, description: 'working tree' },
    { source: { kind: 'session', sessionId: 'original-session' }, present: false, readable: false, description: 'Session with an absent Machine' },
] as const)(
    'hands over a Review with the available request evidence and keeps the checkout for a $description',
    async ({ source, present, readable }) => {
        const id = 'in-place-handover';
        const machineId = 'checkout-machine';
        const runId = 'first-review-run';
        const cwd = '/repo/working-copy';
        const instructions = 'Explain where a reconnect can lose an acknowledged event.';
        const home = await addReviewHome(id, 'in-place-home', 'Review the reconnect', true, Promise.resolve(), {
            target: { kind: 'machine', machineId },
            input: { cwd, comparisonId: 'e'.repeat(64), source },
        }, 'original-session', {
            summary: 'Found a reconnect race', reviewerIds: ['alice'], reviewerOutcomes: [],
            runs: [{ kind: 'workflow', runId }],
        });
        homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
        const scope = { serverId: home.serverId, accountId: home.accountId };
        const authored = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
            scope: 'repository', instructions, reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: home.accountId }, required: false }],
        }), { reviewId: id, roundOrdinal: 1 });
        const definition = createWorkflowDefinitionFixture({ inputs: authored.definition.inputs,
            blocks: [{ kind: 'wait', id: 'check', document: { text: 'Confirm the Review results', attachments: [], references: [] } }],
        });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'inline' }, inputs: authored.inputs, machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: cwd, checkoutRootPath: cwd } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: home.accountId, runId },
            acceptedSnapshot: materialized.snapshot,
        }));
        homes.answer(home.serverId, 'POST /v3/automations/runs/workflow-storage', { select: input => {
            if (!(input && typeof input === 'object' && 'operation' in input && input.operation === 'get'
                && 'runId' in input && input.runId === runId)) return { status: 404 };
            if (!readable) return { status: 404, body: { error: 'run_not_found' } };
            return { body: {
                run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: home.accountId, machineId, origin: { kind: 'direct' },
                    state: 'succeeded', workflowCustodyState: 'settled', finishedAt: '2026-09-08T10:00:00.000Z' }),
                acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
                keyCensus: { runId, ownerAccountId: home.accountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: null,
                    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
                    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
            } };
        } });
        const previous = storage.getState();
        storage.setState({ profileScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await publishMachineInventoryForTest(scope, present ? [createMachineFixture({ id: machineId })] : []);
        navigator.params = { id, serverId: home.serverId };
        navigator.push.mockClear();
        const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Found a reconnect race'));
            await screen.pressByTestIdAsync('review-detail:more.trigger');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:hand-over')).not.toBeNull());
            await screen.pressByTestIdAsync('review-detail:hand-over');
            await waitForHomeGovernance(() => expect(navigator.push).toHaveBeenCalledWith({
                pathname: '/new', params: expect.objectContaining({ draftServerId: home.serverId, draftAccountId: home.accountId }),
            }));
            const navigation = navigator.push.mock.calls.find(([target]) => target.pathname === '/new')?.[0];
            expect(navigation.params.worktree).toBeUndefined();
            const draft = readNewSessionDraftFromRepository({ scope, draftId: navigation.params.draftId });
            expect(draft).toMatchObject({ selectedMachineId: machineId, selectedPath: cwd, input: expect.stringContaining('Review the reconnect') });
            if (readable) expect(draft?.input).toContain(instructions);
            else expect(draft?.input).not.toContain(instructions);
        } finally {
            await screen.unmount();
            storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
        }
    },
);

type ImproveRun = Readonly<{ state: WorkflowRunSummaryV1['state']; outcome?: JsonValue }>;
const IMPROVE_RUN = '22222222-2222-4222-8222-222222222222';
const IMPROVE_CONTINUATION = deriveReviewContinuationRunIdV1(IMPROVE_RUN);
const LIMIT = { kind: 'exhausted', rounds: 4 };

/** The person chose Fix it and then marked it fixed, stored as the Home's own mutation makes it. A later round adds only its appearance. */
function markFixedByPerson(comment: ReviewCommentV1, userId: string, at: number): ReviewCommentV1 {
    let current = comment;
    for (const requestOf of [
        (): ReviewCommentTransitionRequestV1 => buildReviewTriageTransitionRequestV1({ comment: current, decision: 'accept', clientMutationId: 'accept' }),
        (): ReviewCommentTransitionRequestV1 => ({ commentId: current.id, reviewId: current.reviewId, toState: 'resolved', expectedState: current.state,
            expectedServerRevision: current.serverRevision, reason: 'Marked fixed', clientMutationId: 'fixed' }),
    ]) {
        const input = requestOf();
        const { structural } = storePlainReviewCommentFixture(current);
        const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.transition', input);
        const prepared = deriveReviewCommentStructuralMutationV1({ mutation, accountId: userId, actor: { kind: 'user', userId }, current: [structural],
            runtime: { now: () => at, createId: prefix => `${prefix}-${input.clientMutationId}` } }).records[0]!;
        const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input, prepared, previous: current });
        const opened = openStoredReviewCommentV1({ mode: 'plain', stored: { v: 1, structural: prepared.structural,
            sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ mode: 'plain', structural: prepared.structural, sensitive }) } });
        if (opened.status !== 'available') throw new Error('Review finding could not be opened');
        current = opened.comment;
    }
    return current;
}

/** A Review that fixes and reviews again, opened after its round settled; `runs` answers each exact Run as the Home does. */
async function openImproveReview(id: string, runs: Readonly<Record<string, ImproveRun | 'unreachable'>>, viewer: 'starter' | 'colleague' = 'starter',
    reviewerOutcomes: ReviewArtifactBodyV1['rounds'][number]['reviewerOutcomes'] = [],
    computerOnline = true, roundCount = 1, activeHome?: { serverId: string; accountId: string },
    initialHistory?: Parameters<typeof homes.answer>[2], workerSessionId?: string,
    /** The person marked the only finding fixed at this time; the last round found it again, unless it says nothing about it. */
    personFixedAt?: number, lastRoundFindsIt = true) {
    const machineId = 'improve-machine';
    const accountId = `${id}-home`;
    const home = await addReviewHome(id, accountId, 'Review the totals', activeHome === undefined, Promise.resolve(), computerOnline ? undefined : {
        target: { kind: 'machine', machineId },
        input: { cwd: '/repo', comparisonId: 'e'.repeat(64), source: { kind: 'workingTree' } },
    }, workerSessionId, {
        reviewerIds: ['step-1-reviewer-1'], reviewerOutcomes, runs: [{ kind: 'workflow', runId: IMPROVE_RUN }],
    }, true, { roundCount, findings: roundCount > 1 ? 2 : 1, requestedBy: { actorKind: 'person', accountId: viewer === 'starter' ? accountId : 'starter-account' } });
    homes.artifacts(home.serverId).replaceStoredRow(home.artifact);
    if (workerSessionId) {
        // The Session is only listed; nobody opened it.
        const row = createSessionListRenderableSessionFixture({ id: workerSessionId, serverId: home.serverId });
        storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
            [home.serverId]: { [row.id]: { ...row, metadata: { ...row.metadata!, flavor: 'claude' } } } } }));
    }
    const appearance = (roundOrdinal: number) => ({ roundOrdinal, reviewerId: 'step-1-reviewer-1', runId: `reviewer-run-${roundOrdinal}` });
    const fixer = { kind: 'agent', agentId: 'claude', sessionId: 'worker-session' } as const;
    let currentFinding = buildReviewCommentFixture({
        id: 'open-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64), reviewTriageStatus: 'accept',
        // With more rounds: marked fixed after round 1, and the last round found it again.
        appearances: roundCount === 1 ? [appearance(1)] : [appearance(1), appearance(roundCount)],
        ...(roundCount === 1 ? {} : { serverRevision: 3, transitions: [
            { transitionId: 'found', toState: 'open', transitionedAt: 1, transitionedBy: { kind: 'plugin', pluginId: 'review' }, serverRevision: 1 },
            { transitionId: 'fixed', fromState: 'open', toState: 'resolved', transitionedAt: 5, transitionedBy: fixer, serverRevision: 2,
                reason: 'Rounds once, at the end.', evidence: [{ kind: 'commit', sha: 'c'.repeat(40) }] },
            { transitionId: 'again', fromState: 'resolved', toState: 'open', transitionedAt: 25, transitionedBy: { kind: 'plugin', pluginId: 'review' },
                serverRevision: 3, reason: 'Found again in round 3' },
        ] }),
        finding: { id: 'rounding', title: 'Totals round twice', summary: 'Each line is rounded first.', severity: 'high', category: 'correctness' },
    });
    if (personFixedAt !== undefined) currentFinding = markFixedByPerson({ ...currentFinding, serverRevision: 1, reviewTriageStatus: undefined,
        transitions: [currentFinding.transitions[0]!], ...(lastRoundFindsIt ? {} : { appearances: [appearance(1)] }) }, home.accountId, personFixedAt);
    const addressedFinding = buildReviewCommentFixture({
        id: 'addressed-finding', reviewId: id, accountId: home.accountId, roundOrdinal: 1, findingIdentity: 'b'.repeat(64), reviewTriageStatus: 'accept',
        appearances: [{ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', runId: 'reviewer-run-first' }],
        finding: { id: 'tax', title: 'Missing tax on export', summary: 'The export omitted tax.', severity: 'high', category: 'correctness' },
    });
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { select: () => ({ body: { cursor: null,
        items: (roundCount === 1 || personFixedAt !== undefined ? [currentFinding] : [currentFinding, addressedFinding]).map(storePlainReviewCommentFixture),
    } }) });
    const dismissFindingFromAnotherDevice = async () => {
        currentFinding = { ...currentFinding, state: 'dismissed', reviewTriageStatus: 'reject', serverRevision: currentFinding.serverRevision + 1 };
        await act(async () => publishHomeAccountChange(home.serverId, [id], { changeKinds: ['artifact'],
            reviewCommentChanges: [{ reviewId: id, commentId: currentFinding.id, serverRevision: currentFinding.serverRevision,
                state: currentFinding.state, reviewTriageStatus: currentFinding.reviewTriageStatus }] }));
    };
    const authored = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Check the totals.',
        then: 'improve', reviewers: [{ kind: 'engine', engineId: 'opencode' }] }), { reviewId: id, roundOrdinal: 1 });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: authored.definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, readActionContract: async actionId => {
            const action = actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)));
            return { inputSchema: StrictJsonValueSchema.parse(action.inputSchema), outputSchema: StrictJsonValueSchema.parse(action.outputSchema ?? {}) };
        } },
        context: { source: { kind: 'inline' }, inputs: authored.inputs, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: 'worker-session' }, authorization: { principal: { kind: 'host' } } } });
    if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
    const keyCensusOf = (runId: string) => ({ runId, ownerAccountId: home.accountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: null,
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    const { snapshot } = materialized;
    const served: Record<string, ImproveRun | 'unreachable'> = { ...runs };
    const computer = createMachineFixture({ id: machineId, active: computerOnline, activeAt: Date.now(), presenceProtocolVersion: 1 });
    const machine = createPlainMachineRowFixture({ id: machineId, accountId: home.accountId, machine: computer });
    homes.answer(home.serverId, `GET /v1/machines/${machineId}`, { body: { machine } });
    homes.answer(home.serverId, `POST ${SESSION_RECORD_HISTORY_PATH_V1}`, initialHistory ?? { body: { sessions: [], nextCursor: null } });
    homes.answer(home.serverId, 'GET /v1/machines', { body: [machine] });
    homes.answer(home.serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
    await publishMachineInventoryForTest({ serverId: home.serverId, accountId: home.accountId }, [computer]);
    const summaryOf = (runId: string, state: ImproveRun['state'], revision = 1) => createWorkflowRunSummaryFixture({ id: runId, revision,
        ownerAccountId: home.accountId, machineId, origin: { kind: 'direct' }, state, workflowCustodyState: state === 'running' ? null : 'settled',
        finishedAt: state === 'running' ? null : '2026-09-08T10:00:00.000Z' });
    homes.answer(home.serverId, 'POST /v3/automations/runs/workflow-storage', { select: input => {
        const { operation, runId } = input as { operation?: string; runId: string };
        const answer = served[runId];
        if (answer === 'unreachable') return { status: 503, body: { error: 'service_unavailable' } };
        if (!answer) return { status: 404, body: { error: 'run_not_found' } };
        const run = summaryOf(runId, answer.state, answer.state === 'running' ? 1 : 2);
        const keyCensus = keyCensusOf(runId);
        if (operation === 'invocations.list') return { body: { invocations: [], parentRevision: run.revision, keyCensus, progressEnvelopesByInvocationId: {} } };
        if (operation !== 'get') throw new Error(`Unexpected Workflow storage read: ${JSON.stringify(input)}`);
        const binding = { v: 1, accountId: home.accountId, runId } as const;
        return { body: {
            run,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { ...binding, purpose: 'accepted_snapshot' }, acceptedSnapshot: snapshot })),
            checkpointEnvelope: null,
            resultEnvelope: answer.outcome === undefined ? null : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({ mode: 'plain',
                binding: { ...binding, purpose: 'final_result' }, finalResult: { kind: 'happier.workflow-final-result.v1',
                    result: { kind: 'json', value: answer.outcome }, producerInvocation: { recordId: 'b'.repeat(64) } } })),
            keyCensus,
        } };
    } });
    const previous = storage.getState();
    storage.setState({ profileScope: activeHome ?? { serverId: home.serverId, accountId: home.accountId } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    navigateToReview(id, home.serverId);
    const screen = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
    return { screen, served, summaryOf, dismissFindingFromAnotherDevice, token: home.token, scope: { serverId: home.serverId, accountId: home.accountId },
        says: (text: string) => waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(text)),
        handOverDisabled: () => {
            const link = screen.findHostByTestId('review-detail:improve-hand-over');
            return link && Boolean(link.props['aria-disabled'] ?? link.props.accessibilityState?.disabled ?? link.props.disabled);
        },
        close: async () => {
            // An open window belongs to this page, not to the next test.
            await act(async () => { Modal.hideAll(); });
            await screen.unmount();
            storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
        } };
}

it.each([
    { outcome: LIMIT, says: 'reviewImprove.limit', goesOn: true, handsOver: true },
    { outcome: { kind: 'decision', value: 'unchanged_work' }, says: 'reviewImprove.changedNothing', goesOn: false, handsOver: true },
    { outcome: { kind: 'decision', value: 'nothing_confirmed' }, says: 'reviewImprove.nothingConfirmed', goesOn: false, handsOver: false },
    { outcome: { kind: 'decision', value: 'confirmed_findings_fixed' }, says: 'reviewImprove.fixedConfirmed', goesOn: false, handsOver: false },
] as const)('says $says when a Review that fixes and reviews again ends', async ({ outcome, says, goesOn, handsOver }) => {
    const page = await openImproveReview(says.split('.')[1]!, { [IMPROVE_RUN]: { state: 'succeeded', outcome } });
    try {
        if (says === 'reviewImprove.limit') {
            // The last round leads with what is left, follows each finding through the rounds and offers the ways on.
            await page.says(t('reviewImprove.openAfterRounds', { count: 1, rounds: 1 }));
            for (const testID of ['review-detail:thread:open-finding', 'review-detail:leave-open']) expect(page.screen.findHostByTestId(testID)).not.toBeNull();
        } else {
            await page.says(t(says));
            await page.says(t('reviewImprove.stillOpen', { count: 1 }));
            expect(page.screen.findHostByTestId('review-detail:leave-open')).toBeNull();
        }
        await page.says(t('reviewImprove.lastChecked', { round: 1 }));
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(handsOver ? false : null));
        expect(page.screen.findHostByTestId('review-detail:another-round') !== null).toBe(goesOn);
    } finally { await page.close(); }
});

it('says beside a good end which reviewer did not finish', async () => {
    const page = await openImproveReview('unfinished-review', { [IMPROVE_RUN]: { state: 'succeeded', outcome: { kind: 'decision', value: 'confirmed_findings_fixed' } } },
        'starter', [{ reviewerId: 'step-1-reviewer-1', displayName: 'CodeRabbit', outcome: 'failed' }]);
    try {
        await page.says(t('reviewImprove.fixedConfirmed'));
        await page.says(t('reviewWalkthrough.detail.reviewersDidntFinish', { names: 'CodeRabbit', count: 1 }));
    } finally { await page.close(); }
});

it('gives no reason for an end its Workflow recorded without one', async () => {
    const page = await openImproveReview('neutral-review', { [IMPROVE_RUN]: { state: 'succeeded', outcome: { kind: 'decision', value: 'no_confirmed_findings' } } });
    try {
        await page.says('Totals round twice');
        await waitForHomeGovernance(() => expect(homes.requestsFor('/v3/automations/runs/workflow-storage').length).toBeGreaterThan(1));
        expect(page.screen.getTextContent()).not.toContain(t('reviewImprove.nothingConfirmed'));
        expect(page.screen.getTextContent()).not.toContain(t('reviewImprove.fixedConfirmed'));
    } finally { await page.close(); }
});

it('finds the fix that goes on from the limit after reopening and offers nothing beside it until it ends', async () => {
    const page = await openImproveReview('continued-review', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT }, [IMPROVE_CONTINUATION]: { state: 'running' } });
    try {
        await page.says(t('reviewImprove.nextRound', { round: 2 }));
        await page.says(t('reviewImprove.beingFixed'));
        expect(page.screen.findHostByTestId('review-detail:thread:open-finding')).not.toBeNull();
        expect(page.screen.findHostByTestId('review-detail:another-round')).toBeNull();
        expect(page.handOverDisabled()).toBeNull();
        // The Home tells every open page when a Run ends; this one changed nothing, so its own round never began.
        page.served[IMPROVE_CONTINUATION] = { state: 'succeeded', outcome: { kind: 'decision', value: 'unchanged_work' } };
        await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(page.summaryOf(IMPROVE_CONTINUATION, 'succeeded', 2))]));
        await page.says(t('reviewImprove.changedNothing'));
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
    } finally { await page.close(); }
});

it('shows the limit and follows continuation pushes on the addressed Review Home', async () => {
    const id = 'addressed-improve';
    const active = await addReviewHome(id, 'active-improve-home', 'Other Review', true);
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'running' } }, 'starter', [], true, 1, active);
    const storagePath = '/v3/automations/runs/workflow-storage';
    const pushRunChange = (serverId: string, runId: string) => act(async () => {
        publishHomeAccountChangeWake(serverId, { t: 'account-change', entityIds: [`workflow-run:${runId}`], changeKinds: ['account'] }, 'socket');
    });
    const anotherRound = () => page.screen.findHostByTestId('review-detail:another-round');
    try {
        await page.says(t('reviewImprove.nextRound', { round: 2 }));
        page.served[IMPROVE_RUN] = { state: 'succeeded', outcome: LIMIT };
        await pushRunChange(page.scope.serverId, IMPROVE_RUN);
        await page.says(t('reviewImprove.openAfterRounds', { count: 1, rounds: 1 }));
        await waitForHomeGovernance(() => expect(anotherRound()).not.toBeNull());

        page.served[IMPROVE_CONTINUATION] = { state: 'running' };
        const before = homes.requestsFor(storagePath).length;
        await pushRunChange(active.serverId, IMPROVE_CONTINUATION);
        expect(homes.requestsFor(storagePath)).toHaveLength(before);
        expect(anotherRound()).not.toBeNull();

        await pushRunChange(page.scope.serverId, IMPROVE_CONTINUATION);
        await page.says(t('reviewImprove.nextRound', { round: 2 }));
        expect(anotherRound()).toBeNull();

        page.served[IMPROVE_CONTINUATION] = { state: 'succeeded', outcome: { kind: 'decision', value: 'unchanged_work' } };
        await pushRunChange(page.scope.serverId, IMPROVE_CONTINUATION);
        await page.says(t('reviewImprove.changedNothing'));

        const reads = homes.requestsFor(storagePath);
        expect(reads.map(request => [request.serverId, request.token])).toEqual(
            reads.map(() => [page.scope.serverId, page.token]),
        );
        expect(reads.map(request => request.input)).toEqual(expect.arrayContaining([
            expect.objectContaining({ operation: 'get', runId: IMPROVE_RUN }),
            expect.objectContaining({ operation: 'get', runId: IMPROVE_CONTINUATION }),
        ]));
    } finally { await page.close(); }
});

it('holds Hand over for the starter while the Home cannot say whether a fix is running, and says why', async () => {
    const page = await openImproveReview('unread-review', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT }, [IMPROVE_CONTINUATION]: 'unreachable' });
    try {
        await page.says(t('reviewImprove.handOverWaits'));
        expect(page.handOverDisabled()).toBe(true);
        expect(page.screen.findHostByTestId('review-detail:another-round')).toBeNull();
        delete page.served[IMPROVE_CONTINUATION];
        await page.screen.pressByTestIdAsync('review-detail:hand-over-waits:retry');
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        expect(page.screen.getTextContent()).not.toContain(t('reviewImprove.handOverWaits'));
    } finally { await page.close(); }
});

it('lets a colleague hand over without claiming anything about a fix they may not see', async () => {
    const page = await openImproveReview('colleague-review', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT }, [IMPROVE_CONTINUATION]: 'unreachable' }, 'colleague');
    try {
        await page.says(t('reviewImprove.openAfterRounds', { count: 1, rounds: 1 }));
        await waitForHomeGovernance(() => expect(homes.requestsFor('/v3/automations/runs/workflow-storage').length).toBeGreaterThan(1));
        expect(page.handOverDisabled()).toBe(false);
        expect(page.screen.getTextContent()).not.toContain(t('reviewImprove.handOverWaits'));
    } finally { await page.close(); }
});

const NOTHING_CONFIRMED = { kind: 'decision', value: 'nothing_confirmed' };
/** The Run page of the same Run, beside the Review page's own sentence. */
async function openRunPageOf(page: Awaited<ReturnType<typeof openImproveReview>>, reviewId: string) {
    homes.answer(page.scope.serverId, 'POST /v1/reviews/list', { select: input => ({ body: { cursor: null,
        items: (input as { workflowRunId?: string }).workflowRunId !== IMPROVE_RUN ? [] : [{ reviewId, projectSourceId: null, workflowId: null, workflowRunId: IMPROVE_RUN,
            subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 1, needsDecision: 0 }, needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }] } }) });
    navigator.params = { runId: IMPROVE_RUN, serverId: page.scope.serverId };
    const { WorkflowRunScreen } = await import('@/components/workflows/screens/WorkflowRunScreen');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    return renderScreenWithHappierUi(<AppPaneProvider><ModalProvider><WorkflowRunScreen /></ModalProvider></AppPaneProvider>);
}

it.each([
    { order: 'before', personFixedAt: 5, foundAgain: true },
    { order: 'after', personFixedAt: 20, foundAgain: false },
])('says what was found again when the person marked it fixed $order the last round', async ({ order, personFixedAt, foundAgain }) => {
    const sentence = t('reviewImprove.fixedFoundAgain', { count: 1 });
    expect(sentence).not.toBe('reviewImprove.fixedFoundAgain');
    const id = `person-fixed-${order}`;
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: NOTHING_CONFIRMED } },
        'starter', [], true, 2, undefined, undefined, undefined, personFixedAt);
    try {
        await page.says(foundAgain ? sentence : t('reviewImprove.nothingConfirmed'));
        await page.says(t('reviewWalkthrough.detail.stillThere'));
        expect(page.screen.getTextContent()).not.toContain(foundAgain ? t('reviewImprove.nothingConfirmed') : sentence);
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:reopen-primary') !== null).toBe(foundAgain));
        const runPage = await openRunPageOf(page, id);
        try {
            await waitForHomeGovernance(() => expect(runPage.getTextContent()).toContain(foundAgain ? sentence : t('reviewImprove.nothingConfirmed')));
            expect(runPage.getTextContent()).not.toContain(foundAgain ? t('reviewImprove.nothingConfirmed') : sentence);
        } finally { await runPage.unmount(); }
        if (!foundAgain) return;
        homes.answer(page.scope.serverId, 'POST /v1/reviews/comments/mutations/prepare', { status: 409, body: { error: 'review_comment_conflict' } });
        await page.screen.pressByTestIdAsync('review-detail:reopen-primary');
        await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/reviews/comments/mutations/prepare')
            .some(request => JSON.stringify(request.input).includes('"toState":"open"'))).toBe(true));
    } finally { await page.close(); }
});

it.each([
    { case: 'found again by the last round', personFixedAt: 5, lastRoundFindsIt: true, fixed: false, stillThere: true },
    { case: 'fixed after the last round', personFixedAt: 20, lastRoundFindsIt: true, fixed: true, stillThere: true },
    { case: 'not mentioned by the last round', personFixedAt: 5, lastRoundFindsIt: false, fixed: true, stillThere: false },
])('shows on its row what a finding marked fixed is now: $case', async ({ personFixedAt, lastRoundFindsIt, fixed, stillThere }) => {
    const id = `fixed-row-${personFixedAt}-${lastRoundFindsIt}`;
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: NOTHING_CONFIRMED } },
        'starter', [], true, 2, undefined, undefined, undefined, personFixedAt, lastRoundFindsIt);
    const said = (testID: string) => collectNodeText(page.screen.findHostByTestId(testID)!).join('');
    try {
        const decision = 'review-finding-decision:open-finding';
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId(decision)).not.toBeNull());
        expect(said(decision)).toBe(fixed ? t('reviewWalkthrough.detail.fixed') : t('session.reviewFindings.status.accept'));
        expect(page.screen.getTextContent().includes(t('reviewWalkthrough.detail.stillThere'))).toBe(stillThere);
        expect(page.screen.getTextContent().includes(t('reviewImprove.fixedFoundAgain', { count: 1 }))).toBe(!fixed);
        if (fixed) return;
        // Opened, it still can be opened again, and its history keeps that it was marked fixed.
        await page.screen.pressByTestIdAsync('review-finding-toggle:open-finding');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-finding-reopen:open-finding')).not.toBeNull());
        const history = 'review-finding-decision-history:open-finding';
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId(history)).not.toBeNull());
        expect(page.screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingFixed'));
        await page.screen.pressByTestIdAsync(history);
        await waitForHomeGovernance(() => expect(page.screen.getTextContent()).toContain(t('reviewWalkthrough.detail.findingFixed')));
    } finally { await page.close(); }
});

it('says on the Run page what its Review says when the rounds are used up', async () => {
    const page = await openImproveReview('limit-on-run', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } });
    const sentence = t('reviewImprove.openAfterRounds', { count: 1, rounds: 1 });
    try {
        await page.says(sentence);
        const runPage = await openRunPageOf(page, 'limit-on-run');
        try {
            await waitForHomeGovernance(() => expect(runPage.getTextContent()).toContain(sentence));
            expect(runPage.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceAllDecided'));
        } finally { await runPage.unmount(); }
    } finally { await page.close(); }
});

it('offers a different worker when the original Improve computer is offline', async () => {
    const page = await openImproveReview('offline-improve', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], false);
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        expect(page.screen.findHostByTestId('review-detail:another-round')).toBeNull();
        navigator.push.mockClear();
        await page.screen.pressByTestIdAsync('review-detail:improve-hand-over');
        await page.says(t('reviewImprove.giveOffline'));
        await page.screen.pressByTestIdAsync('review-handover.give');
        await waitForHomeGovernance(() => expect(navigator.push).toHaveBeenCalledWith({
            pathname: '/new', params: expect.objectContaining({ draftServerId: page.scope.serverId }),
        }));
        const navigation = navigator.push.mock.calls.find(([target]) => target.pathname === '/new')?.[0];
        const draft = readNewSessionDraftFromRepository({ scope: page.scope, draftId: navigation.params.draftId });
        expect(draft).toMatchObject({ selectedPath: '/repo', input: expect.stringContaining('Totals round twice') });
        expect(draft?.selectedMachineId).not.toBe('improve-machine');
    } finally { await page.close(); }
});

it('counts only findings left open after the latest full recheck', async () => {
    const page = await openImproveReview('limit-open-findings', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        expect(page.screen.findHostByTestId('review-detail:thread:open-finding')).not.toBeNull();
        expect(page.screen.findHostByTestId('review-detail:thread:addressed-finding')).not.toBeNull();
        await page.says(t('reviewImprove.openAfterRounds', { count: 1, rounds: 3 }));
    } finally { await page.close(); }
});

it('withdraws correction when a decision from another device dismisses the last finding', async () => {
    const page = await openImproveReview('limit-cleared', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } });
    try {
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:another-round')).not.toBeNull());
        await page.dismissFindingFromAnotherDevice();
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:leave-open')).toBeNull());
        expect(page.screen.findHostByTestId('review-detail:another-round')).toBeNull();
    } finally { await page.close(); }
});

it('keeps continuation and dismissal off an earlier round', async () => {
    const page = await openImproveReview('limit-earlier-round', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    try {
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:leave-open')).not.toBeNull());
        await chooseReviewRound(page.screen, 1);
        expect(page.screen.findHostByTestId('review-detail:limit')).toBeNull();
        expect(page.screen.findHostByTestId('review-detail:leave-open')).toBeNull();
        expect(page.screen.findHostByTestId('review-detail:another-round')).toBeNull();
        await chooseReviewRound(page.screen, 3);
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:leave-open')).not.toBeNull());
    } finally { await page.close(); }
});

it('stays in the round a person chose when the page is opened again at its address', async () => {
    const page = await openImproveReview('chosen-round', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    const roundOf = (screen: typeof page.screen) => screen.findByType(ReviewRoundPicker).props.selectedRound;
    try {
        // An address without a round follows the newest.
        await waitForHomeGovernance(() => expect(roundOf(page.screen)).toBe(3));
        await chooseReviewRound(page.screen, 1);
        const reopened = await renderScreenWithHappierUi(<ModalProvider><ReviewDetailRoute /></ModalProvider>);
        try {
            await waitForHomeGovernance(() => expect(reopened.findHostByTestId('review-detail:rounds')).not.toBeNull());
            expect(roundOf(reopened)).toBe(1);
        } finally { await reopened.unmount(); }
    } finally { await page.close(); }
});

it('names the listed Agent that worked on it in the ways on, without its Session being open', async () => {
    const page = await openImproveReview('listed-worker', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 1,
        undefined, undefined, 'worker-session');
    try {
        await page.says(t('reviewImprove.takeOverLine', { name: 'Claude' }));
        await page.says(t('reviewImprove.anotherRoundLine', { name: 'Claude', count: 1 }));
        expect(storage.getState().sessions['worker-session']).toBeUndefined();
    } finally { await page.close(); }
});

it('hands over the open findings, the checks by reviewer name and what was already tried', async () => {
    const page = await openImproveReview('limit-handover-findings', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter',
        [{ reviewerId: 'step-1-reviewer-1', agentId: 'happier.agent.codex/codex', outcome: 'completed' }], true, 3);
    navigator.push.mockClear();
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        await page.screen.pressByTestIdAsync('review-detail:improve-hand-over');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-handover.give')).not.toBeNull());
        expect(page.screen.findHostByTestId('review-handover.message')?.props.value).toContain('Totals round twice');
        expect(page.screen.findHostByTestId('review-handover.message')?.props.value).toContain('Check the totals.');
        await act(async () => page.screen.findHostByTestId('review-handover.message')?.props.onChangeText('Check the subtotal before rounding.'));
        // This Review names no folder. Double confirmation must still create one draft.
        await act(async () => {
            page.screen.pressByTestId('review-handover.give');
            page.screen.pressByTestId('review-handover.give');
        });
        await waitForHomeGovernance(() => expect(navigator.push).toHaveBeenCalledWith(
            expect.objectContaining({ pathname: '/new' }),
        ));
        const target = navigator.push.mock.calls.find(([navigation]) => navigation.pathname === '/new')?.[0];
        const draft = readNewSessionDraftFromRepository({ scope: page.scope, draftId: target.params.draftId });
        expect(draft?.input).toContain('Totals round twice');
        expect(draft?.input).toContain('Check the subtotal before rounding.');
        expect(draft?.input).not.toContain('Check the totals.');
        expect(draft?.input).toContain('- Codex: completed');
        expect(draft?.input).not.toContain('step-1-reviewer-1');
        const [before = '', open = ''] = draft?.input?.split('Open findings:') ?? [];
        // A finding that is gone is part of what was tried, never of what is open.
        expect(open).toContain('Totals round twice');
        expect(open).not.toContain('Missing tax on export');
        expect(before.split('Tried so far:\n')[1]?.trim().split('\n')).toEqual([
            `- After round 1, Claude marked as fixed: Totals round twice (commit ${'c'.repeat(40)}). Rounds once, at the end.`,
            expect.stringMatching(/^- Round 2, no longer found: .*Missing tax on export/u),
            '- Round 3, found again: Totals round twice',
        ]);
        expect(navigator.push.mock.calls.filter(([navigation]) => navigation.pathname === '/new')).toHaveLength(1);
    } finally { await page.close(); }
});

it('keeps the window closed when the selected round changes during the evidence read', async () => {
    const id = 'handover-changed-round';
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    const reading = createDeferred<void>();
    const response = createDeferred<void>();
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        homes.answer(page.scope.serverId, 'GET /v1/reviews/comments', { select: () => {
            reading.resolve();
            return { body: { items: [], cursor: null }, respondAfter: response.promise };
        } });
        const waysOn: readonly ReviewWayOn[] = page.screen.findByType(ReviewLimitReached).props.waysOn;
        const give = waysOn.find(way => way.testID === 'review-detail:improve-hand-over')?.onPress;
        expect(give).toBeDefined();
        let opening: unknown;
        act(() => { opening = give?.(); });
        await reading.promise;
        await chooseReviewRound(page.screen, 1);
        await act(async () => {
            response.resolve();
            await opening;
        });
        expect(page.screen.findHostByTestId('review-handover.give')).toBeNull();
    } finally {
        response.resolve();
        await page.close();
    }
});

it('asks once who should go on when pressed twice while the work is read', async () => {
    const page = await openImproveReview('double-handover', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } });
    navigator.push.mockClear();
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        await act(async () => {
            page.screen.pressByTestId('review-detail:improve-hand-over');
            page.screen.pressByTestId('review-detail:improve-hand-over');
        });
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-handover.give')).not.toBeNull());
        expect(page.screen.getTextContent().split(t('reviewImprove.giveTitle'))).toHaveLength(2);
        expect(navigator.push).not.toHaveBeenCalled();
    } finally { await page.close(); }
});

it('routes the menu to the holder and stops a confirmation opened before the holder arrived', async () => {
    const page = await openImproveReview('given-away', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } });
    navigator.push.mockClear();
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        await page.screen.pressByTestIdAsync('review-detail:improve-hand-over');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-handover.give')).not.toBeNull());
        const associationKey = deriveSessionRecordAssociationKeyV1({ accountId: page.scope.accountId, record: reviewHandoverRecord('given-away', 1) });
        await waitForHomeGovernance(() => expect(homes.requestsFor(SESSION_RECORD_HISTORY_PATH_V1).length).toBeGreaterThan(0));
        await act(async () => { publishSessionRecordHistoryChange(page.scope.serverId, page.scope.accountId,
            { kind: 'created', associationKey, sessionId: 'goes-on', createdAt: 2 }, 'socket'); });
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:handed-over')).not.toBeNull());
        for (const testID of ['review-detail:improve-hand-over', 'review-detail:another-round', 'review-detail:leave-open']) {
            expect(page.screen.findHostByTestId(testID)).toBeNull();
        }
        await page.screen.pressByTestIdAsync('review-handover.give');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-handover.give')).toBeNull());
        expect(navigator.push).not.toHaveBeenCalled();
        await page.screen.pressByTestIdAsync('review-detail:more.trigger');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:hand-over')).not.toBeNull());
        await page.screen.pressByTestIdAsync('review-detail:hand-over');
        await waitForHomeGovernance(() => expect(navigator.push).toHaveBeenCalledWith(
            expect.stringContaining('/session/goes-on'),
        ));
        expect(navigator.push.mock.calls).toHaveLength(1);
        // It was stopped and deleted: nobody has it any more.
        await act(async () => { publishSessionRecordHistoryChange(page.scope.serverId, page.scope.accountId, { kind: 'deleted', sessionId: 'goes-on' }, 'socket'); });
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:improve-hand-over')).not.toBeNull());
    } finally { await page.close(); }
});

it('holds the composer menu while history loads and retries that same history on failure', async () => {
    const historyRead = createDeferred<void>();
    const page = await openImproveReview('retry-handover-history', { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } },
        'starter', [], true, 1, undefined, { respondAfter: historyRead.promise, status: 503 });
    navigator.push.mockClear();
    try {
        await waitForHomeGovernance(() => expect(homes.requestsFor(SESSION_RECORD_HISTORY_PATH_V1)).toHaveLength(1));
        await page.screen.pressByTestIdAsync('review-detail:more.trigger');
        await waitForHomeGovernance(() => {
            const item = page.screen.findHostByTestId('review-detail:hand-over');
            expect(item?.props['aria-disabled'] ?? item?.props.accessibilityState?.disabled ?? item?.props.disabled).toBe(true);
        });
        expect(page.screen.findHostByTestId('review-detail:improve-hand-over')).toBeNull();

        await act(async () => historyRead.resolve());
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:handover-history:retry')).not.toBeNull());
        homes.answer(page.scope.serverId, `POST ${SESSION_RECORD_HISTORY_PATH_V1}`, { body: { sessions: [], nextCursor: null } });
        await page.screen.pressByTestIdAsync('review-detail:hand-over');
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        expect(navigator.push).not.toHaveBeenCalled();
        expect(homes.requestsFor(SESSION_RECORD_HISTORY_PATH_V1)).toHaveLength(2);
    } finally {
        historyRead.resolve();
        await page.close();
    }
});

it.each(['Can edit', 'Can comment'] as const)('carries exactly the round 2 findings chosen with %s into the existing publication form and excludes a finding published meanwhile', async access => {
    const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { ReviewDetailView } = await import('./ReviewDetailView');
    const { ReviewPublicationSheet, Tabs } = await import('@happier-dev/plugin-ui/components');
    const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { createHostApiStub, createSurfaceContext } = await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
    const { ReviewRequestChangesPanel } = await import('./ReviewRequestChangesPanel');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { readTriageResourceSubPathV1, TriageDetailSurfaceInputV1Schema } = await import('@happier-dev/triage-protocol/v1');
    const { TriageDetailPanelNavigationProvider, TriageReviewPublicationStep, useTriageReviewPublicationFormV1,
        useTriageReviewPublicationActionV1, useTriageReviewPublicationOpenV1 } = await import('@happier-dev/triage-sources/ui');
    const { readTriageReviewPublicationLaunch } = await import('@happier-dev/plugins-triage/happier-plugin-ui/triage-list-page-native');
    const id = access === 'Can edit' ? 'pull-request-correction-review' : 'pull-request-correction-shared-review';
    const pullRequestUrl = 'https://forge.example/acme/repo/pull/42';
    const sender = access === 'Can edit' ? 'correction-pr-sender' : 'correction-pr-commenter';
    const task = { ownerAccountId: 'task-owner', taskId: 'linked-pr-task' };
    const home = await addReviewHome(id, sender, 'Pull request correction review', true, Promise.resolve(), undefined, undefined, undefined, false,
        { requestedBy: { actorKind: 'person', accountId: 'forge-author' }, findings: 3, roundCount: 2, subjectKind: 'pull_request',
            ...(access === 'Can comment' ? { sharedBy: 'review-owner' } : {}) });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(home.serverId, 'GET /v1/features', { body: features });
    homes.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
    const appearance = (roundOrdinal: number) => ({ roundOrdinal, reviewerId: 'reviewer', runId: `reviewer-run-${roundOrdinal}` });
    const finding = (index: number) => buildReviewCommentFixture({
        id: `pr-correction-finding-${index}`, reviewId: id, accountId: sender,
        ...(index === 0 ? {} : { roundOrdinal: index }),
        appearances: index === 1 ? [appearance(1), appearance(2)] : [appearance(2)],
        findingIdentity: (index + 10).toString(16).padStart(64, '0'),
        author: { kind: 'workflow', runId: 'review-workflow' }, reviewTriageStatus: 'accept', body: 'Correction',
        finding: { id: `pr-finding-${index}`, title: `PR Finding ${index}`, summary: `PR correction detail [${index}]`,
            severity: 'high', category: 'correctness', filePath: `src/pr-file-${index}.ts` },
    });
    const findings = [finding(0), finding(1), finding(2)];
    homes.answer(home.serverId, 'GET /v1/reviews/comments', { body: { items: findings.map(storePlainReviewCommentFixture), cursor: null } });
    homes.answer(home.serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    homes.answer(home.serverId, `GET /v1/tasks/${task.ownerAccountId}/${task.taskId}`, { body: {
        ...task, version: 1, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null, ownerDisplayName: 'Task Owner',
        content: { t: 'plain', v: { ...createTodoItemV1({ id: task.taskId, title: 'Linked PR Task', owner: 'task-responsible' }, 1),
            results: [{ artifactId: id, bodyVersion: 1 }], handoff: {
                prRef: { url: pullRequestUrl }, kind: 'leave_in_review', taskId: task.taskId,
                attempt: { sessionId: 'worker-session' },
            } } },
    } });
    const projection = createPluginUiResourceProjection(true, 'app', 'destination');
    const launches: unknown[] = [];
    const launchPaths: Array<string | undefined> = [];
    // The test stands in for mounting the native destination, after resource routing has resolved it.
    const navigation: PluginSurfaceDestinationNavigationBinding = {
        targetKind: 'app',
        projection,
        openSurface: request => {
            launches.push(request.input);
            launchPaths.push(request.subPath);
            return { ok: true };
        },
        registerOwner: () => () => {},
    };
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId },
        settings: { ...previous.settings, scmResourceOpenLocation: 'happier' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const connection = await restoreServerAccountForTest({
        serverUrl: home.serverUrl, accountId: home.accountId, credentials: { token: home.token },
        request: createSessionReadBatchFetchBoundary(homes.request),
    });
    storage.setState(state => ({ settings: { ...state.settings, scmResourceOpenLocation: 'happier' } }));
    const url = new URL(reviewViewRoute(id, { serverId: home.serverId, task, roundOrdinal: 2 }), 'https://app.test');
    navigator.params = { id, ...Object.fromEntries(url.searchParams) };
    const screen = await renderScreenWithHappierUi(
        <PluginSurfaceDestinationNavigationBindingProvider binding={navigation}>
            <ModalProvider><ReviewDetailRoute /></ModalProvider>
        </PluginSurfaceDestinationNavigationBindingProvider>,
    );
    try {
        await waitForHomeGovernance(() => expect(screen.findAllByType(ReviewDetailView)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
        await screen.pressByTestIdAsync('review-findings:select-mode');
        await screen.pressByTestIdAsync(`review-findings:select:${findings[0]!.id}`);
        await screen.pressByTestIdAsync(`review-findings:select:${findings[1]!.id}`);
        // The one bar decides the chosen findings, which only Can edit may.
        expect(screen.findHostByTestId('review-detail:bulk:accept') !== null).toBe(access === 'Can edit');
        const menu = screen.findByType(ReviewDetailView).props.menu;
        const requestChanges = menu.find((action: { testID?: string }) => action.testID === 'review-detail:request-changes');
        expect(requestChanges).toBeDefined();
        await act(async () => { await requestChanges.onSelect(); });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:task-correction:pull-request')).not.toBeNull());
        expect(screen.findByType(ReviewRequestChangesPanel).props.lifetime.isCurrent()).toBe(true);
        const openPullRequest = screen.findAllByType(RoundButton).find(button => button.props.testID === 'review-detail:task-correction:pull-request');
        if (!openPullRequest) throw new Error('Pull request button required');
        await act(async () => { openPullRequest.props.onPress(); });
        await waitForHomeGovernance(() => expect(launches).toHaveLength(1));
        const launch = launches[0];
        const intent = readTriageReviewPublicationLaunch(launch);
        if (!intent) throw new Error('Review publication launch required');
        expect(readTriageResourceSubPathV1(launchPaths[0])).toEqual(intent.resource);
        const oldLaunch = { resource: { kind: 'pullRequest', url: pullRequestUrl,
            publishReview: { reviewId: id, commentIds: [findings[0]!.id, findings[1]!.id] } } };
        expect(launch).toMatchObject(oldLaunch);
        expect.soft(launch).toMatchObject({ reviewPublication: { roundOrdinal: 2, verdict: 'requestChanges' } });
        expect(readTriageReviewPublicationLaunch({
            ...oldLaunch, reviewPublication: { roundOrdinal: 'unknown', verdict: 'future', extra: true },
        })).toEqual(readTriageReviewPublicationLaunch(oldLaunch));

        const source = { pluginId: 'test.forge', localId: 'forge' };
        const head = 'a'.repeat(40);
        const currentObservation = {
            entryRef: { source, kindId: 'pull-request', collisionScope: 'forge:acme/repo', entryId: '42' },
            observedAtMs: 1,
            locator: { v: 1, webUrl: intent.resource.url, displayPath: 'acme/repo#42' },
            snapshot: { v: 1, title: 'Pull request under review', scopeLabel: 'acme/repo',
                state: { presentation: 'active', nativeLabel: 'Open' }, facts: [],
                reviewRevision: { baseSha: 'b'.repeat(40), headSha: head, nativeRevision: head } },
            viewer: { involvement: [] },
        };
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const showForm = (currentReview: string, published?: string, roundOrdinal = 2) => {
            const detail = TriageDetailSurfaceInputV1Schema.safeParse({
                v: 1, observation: currentObservation,
                instance: { v: 1, instance: { source, sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70' },
                    binding: { purpose: 'forge', account: { service: source, accountId: 'forge-account' } },
                    localInstanceKey: 'forge.example', configuration: { v: 1, token: 'forge-test' } },
                linkedSessions: [], admittedReview: { reviewId: currentReview, roundOrdinal },
            });
            if (!detail.success) throw new Error(JSON.stringify(detail.error.issues));
            const input = detail.data;
            const proposals = { status: 'ready' as const, proposals: findings.map(finding => ({
                ...finding,
                body: 'Correction',
                snapshot: { kind: 'none' as const, capturedAt: 1 },
                ...(published === finding.id ? { published: true as const } : {}),
            })) };
            function PublicationForm() {
                const [open, onOpenChange] = useTriageReviewPublicationOpenV1(true);
                const form = useTriageReviewPublicationFormV1({
                    input, open, onOpenChange, verdictRequired: false, proposals,
                    buildInput: (_input, content) => ({ commentIds: content.proposals.map(proposal => proposal.id) }),
                });
                const action = useTriageReviewPublicationActionV1({ forgeName: 'Forge', readAnswer: () => null });
                return <TriageReviewPublicationStep form={form} action={action} forgeName="Forge"
                    submit={{ unavailable: <></> }} testID="review-publication-from-review" />;
            }
            return <PluginUiProvider hostApi={hostApi} context={context}><TriageDetailPanelNavigationProvider navigation={{ panels: ['overview'], select() {},
                publication: { ...intent.publication, onOpenChange() {} } }}>
                <Tabs value="actions" onValueChange={() => {}} ariaLabel="Pull request" tabList="host">
                    <Tabs.Item value="actions" title="Actions"><PublicationForm /></Tabs.Item>
                </Tabs>
            </TriageDetailPanelNavigationProvider></PluginUiProvider>;
        };
        const formScreen = await renderScreenWithHappierUi(showForm(id));
        try {
            expect.soft(formScreen.findByType(ReviewPublicationSheet).props.verdict.value).toBe('requestChanges');
            await act(async () => { formScreen.findByType(ReviewPublicationSheet).props.verdict.onChange('comment'); });
            expect(formScreen.findByType(ReviewPublicationSheet).props.verdict.value).toBe('comment');
            expect.soft(formScreen.findByType(ReviewPublicationSheet).props.selectedIds).toEqual([findings[0]!.id, findings[1]!.id]);
            expect(formScreen.findByType(ReviewPublicationSheet).props.proposals.map((proposal: { id: string }) => proposal.id))
                .toEqual(findings.map(finding => finding.id));
            await formScreen.update(showForm(id, findings[0]!.id));
            expect(formScreen.findByType(ReviewPublicationSheet).props.selectedIds).toEqual([findings[1]!.id]);
            await act(async () => { formScreen.findByType(ReviewPublicationSheet).props.verdict.onChange('none'); });
            expect(formScreen.findByType(ReviewPublicationSheet).props.blocked).toBeNull();
            await formScreen.update(showForm(id, undefined, 3));
            expect(formScreen.findByType(ReviewPublicationSheet).props.blocked).toBe('reviewReplaced');
            expect(formScreen.findByType(ReviewPublicationSheet).props.selectedIds).toEqual([]);
            expect(formScreen.findByType(ReviewPublicationSheet).props.proposals.map((proposal: { id: string }) => proposal.id))
                .toEqual(findings.map(finding => finding.id));
            await formScreen.update(showForm('newer-review'));
            expect(formScreen.findByType(ReviewPublicationSheet).props.blocked).toBe('reviewReplaced');
            expect(formScreen.findByType(ReviewPublicationSheet).props.selectedIds).toEqual([]);
        } finally {
            await formScreen.unmount();
        }
    } finally {
        await screen.unmount();
        await discardSessionDraftPersistenceWrites();
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts, settings: previous.settings });
        await connection.dispose();
    }
});

/**
 * The Home's side of a Give, as its route answers it: one stored handover, read back by each reader through the
 * Home's own projection, so only the recipient is given the note.
 */
function answerReviewHandover(serverId: string, reviewId: string, reader: string, options: Readonly<{ refuse?: string; stored?: { recipient: string; handover: ReviewHandoverStoredV1 } }> = {}) {
    const home = { refuse: options.refuse, stored: options.stored ?? null };
    const factFor = (readerAccountId: string) => projectReviewHandoverFactV1({ handoverRecipientAccountId: home.stored?.recipient ?? null,
        handover: home.stored?.handover, readerAccountId });
    homes.answer(serverId, '/v1/user/search', { body: { users: ['sam', 'ada'].map(id => ({ id, firstName: id === 'sam' ? 'Sam' : 'Ada', lastName: null,
        avatar: null, username: id, bio: null, status: 'friend', publicKey: null })), nextCursor: null } });
    homes.answer(serverId, 'POST /v1/session-access/principals/resolve', { select: input => ({ body: { v: 1,
        principals: (input as { subjects: { accountId: string }[] }).subjects.map(({ accountId }) => ({ kind: 'account', accountId,
            username: accountId, firstName: accountId === 'sam' ? 'Sam' : 'Mira', lastName: null, avatarUrl: null })) } }) });
    homes.answer(serverId, `POST ${detailPath}`, { select: () => {
        const handover = factFor(reader);
        return { body: {
            review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 3, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 2, needsDecision: 0 }, ...(handover ? { handover } : {}) },
            human: { reviewId, roundOrdinal: 3, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 3, reason: 'review_needs_you',
                needsYou: handover?.recipientAccountId === reader, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false,
                ...(handover?.recipientAccountId === reader ? { continuationRequested: true } : {}) } },
        } };
    } });
    homes.answer(serverId, `POST /v1/reviews/${reviewId}/handover`, { select: input => {
        const request = ReviewHandoverSetInputV1Schema.parse(input);
        if (home.refuse) return { status: 403, body: { error: home.refuse } };
        home.stored = request.recipientAccountId ? { recipient: request.recipientAccountId,
            handover: { roundOrdinal: request.roundOrdinal ?? 3, giverAccountId: reader, note: request.note! } } : null;
        return { body: ReviewHandoverSetResponseV1Schema.parse({ handover: factFor(request.recipientAccountId ?? reader) ?? null }) };
    } });
    return home;
}

it('gives a Review to a person with a message, says who has it, and takes it back', async () => {
    const id = 'give-to-person';
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    const home = answerReviewHandover(page.scope.serverId, id, page.scope.accountId);
    const { screen } = page;
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        await screen.pressByTestIdAsync('review-detail:improve-hand-over');
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-handover.who:person:sam')).not.toBeNull());
        await page.says(t('reviewImprove.givePersonLine'));
        await screen.pressByTestIdAsync('review-handover.who:person:sam');
        await page.says(t('reviewImprove.giveTo', { name: 'Sam' }));
        await act(async () => screen.findHostByTestId('review-handover.message')?.props.onChangeText('Please look at the total.'));
        await act(async () => { screen.pressByTestId('review-handover.give'); screen.pressByTestId('review-handover.give'); });

        await page.says(t('reviewImprove.hasIt', { name: 'Sam' }));
        await page.says(t('reviewImprove.personHasItLine', { name: 'Sam', rounds: 3, yours: true }));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-handover.give')).toBeNull());
        for (const way of ['improve-hand-over', 'another-round', 'leave-open']) expect(screen.findHostByTestId(`review-detail:${way}`)).toBeNull();
        expect(homes.requestsFor(`/v1/reviews/${id}/handover`).map(request => request.input)).toEqual([{ recipientAccountId: 'sam', roundOrdinal: 3,
            note: { t: 'plain', v: { reviewId: id, roundOrdinal: 3, fromAccountId: page.scope.accountId, toAccountId: 'sam', message: 'Please look at the total.' } } }]);
        expect(navigator.push).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' }));

        home.refuse = 'review_access_forbidden';
        await screen.pressByTestIdAsync('review-detail:take-back');
        await page.says(t('reviewImprove.giveNeedsEdit'));
        home.refuse = undefined;
        await screen.pressByTestIdAsync('review-detail:take-back');
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('review-detail:improve-hand-over')).not.toBeNull());
        expect(homes.requestsFor(`/v1/reviews/${id}/handover`).at(-1)?.input).toEqual({ recipientAccountId: null, roundOrdinal: 3 });
        expect(screen.findHostByTestId('review-detail:handed-over')).toBeNull();
    } finally { await page.close(); }
});

it('keeps the window and the message when the person can’t open the Review yet', async () => {
    const id = 'give-without-access';
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'starter', [], true, 3);
    answerReviewHandover(page.scope.serverId, id, page.scope.accountId, { refuse: 'review_handover_recipient_access_required' });
    try {
        await waitForHomeGovernance(() => expect(page.handOverDisabled()).toBe(false));
        await page.screen.pressByTestIdAsync('review-detail:improve-hand-over');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-handover.who:person:ada')).not.toBeNull());
        await page.screen.pressByTestIdAsync('review-handover.who:person:ada');
        await act(async () => page.screen.findHostByTestId('review-handover.message')?.props.onChangeText('Can you take this?'));
        await page.screen.pressByTestIdAsync('review-handover.give');
        await page.says(t('reviewImprove.giveNeedsAccess', { name: 'Ada' }));
        expect(page.screen.findHostByTestId('review-handover.message')?.props.value).toBe('Can you take this?');
        expect(page.screen.findHostByTestId('review-detail:handed-over')).toBeNull();
    } finally { await page.close(); }
});

it('shows the person who was given it the message, what is still open and the ways on, and lets them hand it back', async () => {
    const id = 'given-to-me';
    const page = await openImproveReview(id, { [IMPROVE_RUN]: { state: 'succeeded', outcome: LIMIT } }, 'colleague', [], true, 3);
    const me = page.scope.accountId;
    const home = answerReviewHandover(page.scope.serverId, id, me, { stored: { recipient: me, handover: { roundOrdinal: 3, giverAccountId: 'mira',
        note: { t: 'plain', v: { reviewId: id, roundOrdinal: 3, fromAccountId: 'mira', toAccountId: me, message: 'The rounding is all that is left.' } } } } });
    try {
        await act(async () => refreshReviewDetail(page.scope, id));
        await page.says(t('reviewImprove.isYours'));
        await page.says(t('reviewImprove.gaveYou', { name: 'Mira' }));
        await page.says(t('reviewImprove.gaveYouOpen', { count: 1 }));
        await page.says('The rounding is all that is left.');
        expect(page.screen.findHostByTestId('review-detail:improve-hand-over')).not.toBeNull();
        expect(page.screen.findHostByTestId('review-detail:take-back')).toBeNull();

        home.refuse = 'review_access_forbidden';
        await page.screen.pressByTestIdAsync('review-detail:not-now');
        await page.says(t('reviewImprove.giveNeedsEdit'));
        home.refuse = undefined;
        await page.screen.pressByTestIdAsync('review-detail:not-now');
        await waitForHomeGovernance(() => expect(page.screen.findHostByTestId('review-detail:handed-over')).toBeNull());
        expect(homes.requestsFor(`/v1/reviews/${id}/handover`).at(-1)?.input).toEqual({ recipientAccountId: null, roundOrdinal: 3 });
    } finally { await page.close(); }
});
