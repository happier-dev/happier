import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { deriveActionRequestPendingLocalId, PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import type { ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { createDeferred } from '@/dev/testkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { findPendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { normalizePlainArtifactRow } from '@/sync/domains/artifacts/normalizePlainArtifactRow';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { artifactViewRoute, reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalProvider, useVisibleModalKind } from '@/modal';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const navigator = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return { ...createExpoRouterMock().module, useLocalSearchParams: () => navigator.params };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
const { ReviewDetailRoute } = await import('@/app/(app)/reviews/[id]');

afterEach(async () => { await homes.reset(); });

const detailPath = '/v1/reviews/get';

async function addReviewHome(reviewId: string, accountId: string, summary: string, active: boolean, bundledRead?: Promise<void>,
    comparisonCapture?: ReviewRoundComparisonCaptureV1, sourceSessionId?: string,
) {
    const serverUrl = `https://${accountId}.review-detail.test`;
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const serverId = await homes.addHome({ name: accountId, serverUrl, accountId, credentials: { token }, active });
    const artifact = createPlainArtifactHttpFixture({
        id: reviewId, title: summary, isDecrypted: true, ownerAccountId: accountId, access: 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId, title: summary },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
            reviewerIds: [], runs: [], summary, comparisonCapture }] }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, accountId);
    // The addressed Artifact route opens the header and body on its bound Home.
    const contentArtifact = projectArtifactBoundaryReadRow(artifact);
    homes.answer(serverId, `GET /v1/artifacts/${reviewId}`, { body: contentArtifact });
    homes.answer(serverId, `POST ${detailPath}`, { respondAfter: bundledRead, body: {
        ...(bundledRead ? { contentArtifact } : {}),
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            ...(sourceSessionId ? { sourceSessionId, sourceSessionSeq: 4 } : {}),
            state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
            counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    } });
    homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [], cursor: null } });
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
        storage.setState({ profileScope: previous.profileScope, artifacts: previous.artifacts });
    }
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
    storage.setState({ profileScope: { serverId: home.serverId, accountId: home.accountId } });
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
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('happier-list-selection-mode')).not.toBeNull());
        await screen.pressByTestIdAsync('happier-list-selection-mode');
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
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('happier-list-selection-mode')).not.toBeNull());
            await screen.pressByTestIdAsync('happier-list-selection-mode');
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
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('happier-list-selection-mode')).not.toBeNull());
            await screen.pressByTestIdAsync('happier-list-selection-mode');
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
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('happier-list-selection-mode')).not.toBeNull());
                await screen.pressByTestIdAsync('happier-list-selection-mode');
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
                    expect(JSON.stringify(posts()[0]?.input)).toContain(editedText);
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
