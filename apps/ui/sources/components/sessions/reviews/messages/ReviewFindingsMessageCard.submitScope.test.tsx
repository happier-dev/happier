import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import type { HomeCredentialMutationEvent } from '@/auth/storage/tokenStorage';
import type { ReviewCommentV1} from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';

import { buildReviewCommentFixture, createDeferred, createRootLayoutFeaturesResponse, createSessionFixture, flushHookEffects, renderScreen, standardCleanup, storePlainReviewCommentFixture } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture, createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetReviewRunCommentsForTests, readReviewRunComments, subscribeReviewRunComments } from '@/sync/domains/reviews/comments/reviewRunComments';
import { clearBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import { loadPendingOutboxForSession } from '@/sync/domains/state/pendingOutboxPersistence';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Keep the card, credential binding, Action reads, Sync submit, and durable outbox real. Only
// native presentation, secure-storage notifications, HTTP/socket, and IndexedDB are boundaries.
const credentialObservers = vi.hoisted(() => new Set<(event: HomeCredentialMutationEvent) => void>());
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/auth/storage/tokenStorage')>();
    return {
        ...original,
        // Real sign-in writes still reach every observer; the set lets a case deliver one more event itself.
        subscribeHomeCredentialMutations: (observer: (event: HomeCredentialMutationEvent) => void) => {
            credentialObservers.add(observer);
            const unsubscribe = original.subscribeHomeCredentialMutations(observer);
            return () => { credentialObservers.delete(observer); unsubscribe(); };
        },
    };
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-image', () => ({ Image: (props: Record<string, unknown>) => React.createElement('Image', props) }));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});
installDisconnectedServerSocketBoundary();

const SESSION_ID = 'review-submit-session';
const RUN_ID = 'review-submit-run';
const initialState = storage.getState();
let ReviewFindingsMessageCard!: typeof import('./ReviewFindingsMessageCard').ReviewFindingsMessageCard;
let disposeHomes: (() => Promise<void>) | undefined;
/** The comment the Home serves; a test can advance its revision before the final read. */
let servedComment: ReviewCommentV1;

const comment: ReviewCommentV1 = {
    ...buildReviewCommentFixture({ id: 'review-submit-comment', sessionId: SESSION_ID, runId: RUN_ID, state: 'open', serverRevision: 7 }),
    workspace: { machineId: 'machine-1', path: '/repo' },
    findingId: 'finding-1',
    reviewTriageStatus: 'accept',
};
const payload: ReviewFindingsV2 = {
    runRef: { runId: RUN_ID, callId: 'review-submit-call', backendId: 'claude', retentionPolicy: 'resumable' },
    summary: 'A correctness issue.',
    overviewMarkdown: 'A correctness issue.',
    generatedAtMs: 1,
    findings: [{ id: 'finding-1', title: 'Fix the issue', severity: 'high', category: 'correctness', summary: 'Preserve the captured Account.', filePath: 'src.ts', startLine: 1 }],
    questions: [],
    assumptions: [],
};

beforeAll(async () => {
    await loadSyncSingletonForTests();
    ({ ReviewFindingsMessageCard } = await import('./ReviewFindingsMessageCard'));
}, 600_000);

beforeEach(async () => {
    servedComment = comment;
    storage.setState(initialState, true);
    await clearBrowserRecords();
    await prepareSessionDraftPersistenceStorage();
});

afterEach(async () => {
    standardCleanup();
    sync.disconnectServer();
    await disposeHomes?.();
    disposeHomes = undefined;
    resetReviewRunCommentsForTests();
    invalidateAccountEncryptionModeCache();
    vi.restoreAllMocks();
});

async function setupHomes(focusReview: boolean, beforeReviewResponse?: (read: number) => void | Promise<void>, reviewId?: string) {
    let reviewReads = 0;
    if (reviewId) servedComment = { ...comment, reviewId, runId: 'earlier-review-run', findingId: 'earlier-finding-local',
        roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        appearances: [{ roundOrdinal: 2, reviewerId: 'reviewer-1', sessionId: SESSION_ID, runId: RUN_ID }],
    };
    const findingsPayload: ReviewFindingsV2 = reviewId ? { ...payload, findings: payload.findings.map(finding => ({
        ...finding, comment: { id: comment.id, reviewId, serverRevision: comment.serverRevision, state: comment.state },
    })) } : payload;
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-1', encryptionMode: 'plain' });
    if (reviewId) artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        id: reviewId, title: 'Bound Review', isDecrypted: true, storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Bound Review' },
        body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1,
    }, 'account-1'));
    // Exercise actual recipient Account-pending custody; an owned Session sends through its Machine Action.
    const sessionHttp = createSessionMetadataHttpBoundary(() => ({ [SESSION_ID]: createSessionFixture({ id: SESSION_ID, accessLevel: 'edit', active: true, pendingVersion: 2 }) }));
    const machine = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() });
    const served = await serveActionHomes({
        homes: focusReview ? [
            { key: 'other', serverUrl: 'https://review-submit-other.test', accountId: 'other-account' },
            { key: 'review', serverUrl: 'https://review-submit-home.test', accountId: 'account-1' },
        ] : [
            { key: 'review', serverUrl: 'https://review-submit-home.test', accountId: 'account-1' },
            { key: 'other', serverUrl: 'https://review-submit-other.test', accountId: 'other-account' },
        ],
        route: (request: ServedHomeRequest) => {
            if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (request.home === 'review') {
                const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
                if (request.path.startsWith('/v1/artifacts')) return artifacts.handle(request.path + request.url.search, {
                    ...init, headers: request.headers,
                }) ?? undefined;
                const sessionResponse = sessionHttp.handle(request.url, init);
                if (sessionResponse) return sessionResponse;
                if (request.path === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: machine.id, accountId: 'account-1', machine })]);
                const machineResponse = createPlainMachineReadHttpResponseFixture(request.path, init, 'account-1', machine);
                if (machineResponse) return machineResponse;
            }
            if (request.path === '/v1/reviews/comments' && request.method === 'GET') {
                return (async () => {
                    await beforeReviewResponse?.(++reviewReads);
                    return Response.json({ items: [storePlainReviewCommentFixture(servedComment)], cursor: null });
                })();
            }
            if (request.path.endsWith('/pending') && request.method === 'POST') {
                // An interrupted network keeps the real owner's durable enqueue available to
                // inspect; this is not an injected submit/persistence result.
                throw new TypeError('Network unavailable');
            }
            return undefined;
        },
    });
    disposeHomes = served.dispose;
    // The exact pane Session is loaded, while both Home lists contain its bare id. The legacy
    // bare-id resolver correctly refuses that ambiguity; the pane's explicit target must survive.
    storage.getState().applySessions([createSessionFixture({
        id: SESSION_ID, serverId: served.homes.review!.id, accessLevel: 'edit', active: true, pendingVersion: 2,
    })]);
    if (!focusReview) storage.setState({ ordinarySessionListMembershipByServerId: {
        [served.homes.review!.id]: [SESSION_ID], [served.homes.other!.id]: [SESSION_ID],
    } });
    const scope = { serverId: served.homes.review!.id, accountId: 'account-1' };
    const screen = await renderScreen(<ReviewFindingsMessageCard
        serverId={scope.serverId} payload={findingsPayload} sessionId={SESSION_ID} canSendMessages presentation="page"
    />);
    await vi.waitFor(async () => {
        await flushHookEffects();
        expect(screen.findByTestId('review-findings-publish-accepted')?.props.disabled).toBe(false);
    });
    return { ...served, scope, screen };
}

describe('ReviewFindingsMessageCard final submit Account custody', () => {
    it.each([
        { kind: 'legacy unbound Session/run', reviewId: undefined },
        { kind: 'bound Review/run', reviewId: 'bound-review' },
    ])('preserves $kind scope and persists Implement fixes only in the qualified nonfocused Home outbox', async ({ reviewId }) => {
        const { homes, scope, screen, requests } = await setupHomes(false, undefined, reviewId);
        const otherScope = { serverId: homes.other!.id, accountId: 'other-account' };
        await act(async () => { await screen.pressByTestIdAsync('review-findings-publish-accepted'); });

        await vi.waitFor(async () => {
            await flushHookEffects();
            const visibleText = screen.findAll(node => typeof node.type === 'string')
                .flatMap(node => node.children.filter(child => typeof child === 'string')).join('\n');
            expect(await loadPendingOutboxForSession(SESSION_ID, scope), `${visibleText}\n${JSON.stringify(requests.map(request => ({ home: request.home, path: request.path, method: request.method })))}`).toEqual([
                expect.objectContaining({ text: expect.stringContaining('review-submit-comment'), operation: 'enqueue' }),
            ]);
        });
        expect(await loadPendingOutboxForSession(SESSION_ID, otherScope)).toEqual([]);
        const commentReads = requests.filter(request => request.path === '/v1/reviews/comments' && request.method === 'GET');
        expect(commentReads.length).toBeGreaterThan(0);
        const readScopes = commentReads.map(request => ({
            reviewId: request.url.searchParams.get('reviewId'),
            sessionId: request.url.searchParams.get('sessionId'),
            runId: request.url.searchParams.get('runId'),
        }));
        expect(readScopes).toContainEqual({ reviewId: reviewId ?? null, sessionId: reviewId ? null : SESSION_ID, runId: RUN_ID });
        // Bound Implement uses the Review Action's full finding inventory; legacy Implement
        // retains its original Session/run adapter. Neither path infers a Review from a local id.
        if (reviewId) expect(readScopes).toContainEqual({ reviewId, sessionId: null, runId: null });
        for (const [index, request] of commentReads.entries()) {
            expect(request).toMatchObject({ home: 'review', accountId: 'account-1' });
            expect(readScopes[index]).toMatchObject({ reviewId: reviewId ?? null, sessionId: reviewId ? null : SESSION_ID });
            expect(reviewId ? [RUN_ID, null] : [RUN_ID]).toContain(readScopes[index]!.runId);
        }
        for (const request of requests.filter((request) => request.path.endsWith('/pending') && request.method === 'POST')) {
            expect(request).toMatchObject({ home: 'review', accountId: 'account-1' });
        }
    });

    it('refuses a credential retirement after the final review read without dispatch or a replacement Account write', async () => {
        const { homes, scope, screen, requests, switchAccount } = await setupHomes(true);
        const target = { scope, sessionId: SESSION_ID, runId: RUN_ID };
        const replacementScope = { serverId: scope.serverId, accountId: 'replacement-account' };
        let retiredAfterRead = false;
        const unsubscribe = subscribeReviewRunComments(target, () => {
            if (retiredAfterRead || readReviewRunComments(target).status !== 'loaded') return;
            retiredAfterRead = true;
            // The real comment owner publishes after its scoped Action read has succeeded, before
            // Implement's await resumes. Deliver the secure-storage boundary's credential event
            // synchronously here so this tests the final admission gap rather than a read refusal.
            switchAccount('review', replacementScope.accountId);
            storage.setState({ settingsScope: replacementScope, profileScope: replacementScope });
            const event: HomeCredentialMutationEvent = {
                kind: 'credentials_set', serverId: scope.serverId, serverUrl: homes.review!.serverUrl,
                credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: replacementScope.accountId })).toString('base64url')}.signature` },
            };
            for (const observer of [...credentialObservers]) observer(event);
        });
        const submit = vi.spyOn(sync, 'submitMessage'); // Observation only: executes real submit if called.
        // The comment owner publishes only a real change; the final read returns a newer revision
        // with the same accepted decision, so its publication marks the admission gap.
        servedComment = { ...comment, serverRevision: comment.serverRevision + 1 };
        try {
            await act(async () => { await screen.pressByTestIdAsync('review-findings-publish-accepted'); });
            await flushHookEffects({ cycles: 12, turns: 4 });
            expect(retiredAfterRead).toBe(true);
            expect(readReviewRunComments(target).comments[0]?.reviewTriageStatus).toBe('accept');
            expect(submit).not.toHaveBeenCalled();
            expect(await loadPendingOutboxForSession(SESSION_ID, scope)).toEqual([]);
            expect(await loadPendingOutboxForSession(SESSION_ID, replacementScope)).toEqual([]);
            expect(requests.filter((request) => request.path.endsWith('/pending') && request.method === 'POST')).toEqual([]);
        } finally {
            unsubscribe();
        }
    });

    it('finishes an admitted Implement after the pane becomes read-only and refuses a new admission', async () => {
        const finalReadStarted = createDeferred<void>();
        const releaseFinalRead = createDeferred<void>();
        const { scope, screen, requests } = await setupHomes(true, (read) => {
            if (read !== 2) return;
            finalReadStarted.resolve();
            return releaseFinalRead.promise;
        });
        const pressImplement = screen.findByTestId('review-findings-publish-accepted')!.props.onPress;
        await act(async () => { await screen.pressByTestIdAsync('review-findings-publish-accepted'); });
        await finalReadStarted.promise;
        await act(async () => {
            screen.update(<ReviewFindingsMessageCard
                serverId={scope.serverId} payload={payload} sessionId={SESSION_ID} canSendMessages={false} presentation="page"
            />);
        });
        await act(async () => { releaseFinalRead.resolve(); });
        await vi.waitFor(async () => {
            await flushHookEffects({ cycles: 12, turns: 4 });
            expect(await loadPendingOutboxForSession(SESSION_ID, scope)).toEqual([
                expect.objectContaining({ text: expect.stringContaining('review-submit-comment'), operation: 'enqueue' }),
            ]);
        });
        expect(readReviewRunComments({ scope, sessionId: SESSION_ID, runId: RUN_ID }).comments[0]?.reviewTriageStatus).toBe('accept');
        expect(screen.findByTestId('review-findings-publish-accepted')).toBeNull();
        const admittedReads = requests.filter(request => request.path === '/v1/reviews/comments' && request.method === 'GET');
        const outbox = await loadPendingOutboxForSession(SESSION_ID, scope);
        // A retained press handler must consult the pane's current admission state too.
        await act(async () => { pressImplement(); });
        await flushHookEffects({ cycles: 12, turns: 4 });
        expect(requests.filter(request => request.path === '/v1/reviews/comments' && request.method === 'GET')).toEqual(admittedReads);
        expect(await loadPendingOutboxForSession(SESSION_ID, scope)).toEqual(outbox);
    });
});
