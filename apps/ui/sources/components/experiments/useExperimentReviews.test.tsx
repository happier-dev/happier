import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1, ReviewListHttpBodyV1Schema, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { encodeBase64 } from '@/encryption/base64';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getReviewListSnapshot, reviewListKey } from '@/sync/store/domains/reviews/list';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useExperimentReviews } from './useExperimentReviews';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { await homes.reset(); });

const originRunId = 'experiment-run';
const openedReviewListPath = `/v1/reviews/list?${REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1}=true`;
const baseOid = 'a'.repeat(40);
type ReviewState = 'running' | 'completed';
const firstHead = 'b'.repeat(40);
const secondHead = 'c'.repeat(40);
const range = (headOid: string) => ({ kind: 'revisionRange' as const, baseOid, headOid });
const tries = [
    { id: 'first', fullRevision: firstHead, reviewComparison: range(firstHead) },
    { id: 'second', fullRevision: secondHead, reviewComparison: range(secondHead) },
];

function Page({ scope, read }: Readonly<{
    scope: ServerAccountScope;
    read: (model: ReturnType<typeof useExperimentReviews>) => void;
}>) {
    const model = useExperimentReviews({ scope, runId: originRunId, tries, project: { workspaceRefId: 'project', directory: '/repo' } });
    React.useEffect(() => { read(model); }, [model, read]);
    return null;
}

describe('Experiment Review links', () => {
    it.each([
        { supported: true, paginated: false },
        { supported: true, paginated: true },
        { supported: false, paginated: false },
    ])('opens the exact comparison and observes its Review (origin support $supported, paginated $paginated)', async ({ supported, paginated }) => {
        const serverUrl = supported ? 'https://experiment-reviews.example' : 'https://older-experiment-reviews.example';
        const accountId = 'alice';
        const secret = new Uint8Array(32).fill(37);
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') };
        const serverId = await homes.addHome({ name: 'Encrypted Reviews', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee' });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        const features = createRootLayoutFeaturesResponse({ features: { workflows: {
            enabled: true, ...(supported ? { reviewOriginRun: { enabled: true } } : {}),
        } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        await import('@/sync/ops/actions/defaultActionExecutor');
        const connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request });
        let page: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            const artifacts = homes.artifacts(serverId);
            const key = new Uint8Array(32).fill(52);
            const codec = new ArtifactEncryption(key);
            const encryption = await Encryption.create(secret);
            const dataEncryptionKey = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'artifact' }));
            async function store(reviewId: string, headOid: string, ordinal: number, status: ReviewState = 'completed', bodyVersion = 2) {
                const comparisonId = headOid[0]!.repeat(64);
                const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{
                    ordinal, state: status, startedAt: 1, finishedAt: status === 'completed' ? 2 : null, reviewerIds: ['reviewer'], runs: [],
                    comparisonId, comparisonCapture: { target: { kind: 'machine', machineId: 'machine' },
                        input: { comparisonId, cwd: '/repo', source: range(headOid) } },
                }] });
                const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' });
                artifacts.replaceStoredRow({
                    id: reviewId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
                    headerVersion: 1, bodyVersion, seq: bodyVersion, createdAt: 1, updatedAt: 2, dataEncryptionKey,
                    header: await codec.encryptHeader(header),
                    body: await codec.encryptBody({ body: JSON.stringify(body) }),
                });
            }
            await store('near-first', firstHead.slice(0, 7) + 'd'.repeat(33), 1);
            await store('second-review', secondHead, 2, 'running');
            let state: ReviewState = 'running';
            let roundOrdinal = 2;
            const row = (reviewId: string, roundOrdinal: number, status: ReviewState): ReviewListResponseV1['items'][number] => ({
                reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: 'comparison',
                sourceKind: 'direct', state: status, currentRoundOrdinal: roundOrdinal, startedAt: 1,
                finishedAt: status === 'completed' ? 2 : null, createdAt: 1, updatedAt: 2,
                counts: { total: 0, needsDecision: 0 },
                needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: false,
                    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
                ...(reviewId === 'unopened' ? {} : { roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(artifacts.read(reviewId)),
                    rounds: [{ roundOrdinal, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }] } }),
            });
            homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
                const query = ReviewListHttpBodyV1Schema.parse(input);
                expect(query.originRunId).toBe(originRunId);
                const firstPage = [row('unopened', 1, 'running'), row('near-first', 1, 'completed')];
                const matching = row('second-review', roundOrdinal, state);
                if (paginated && query.cursor === undefined) return { body: { cursor: 'next', items: firstPage } };
                if (paginated) expect(query.cursor).toBe('next');
                return { body: { cursor: null, items: paginated ? [matching] : [...firstPage, matching] } };
            } });
            const scope = { serverId, accountId };
            const listKey = reviewListKey(scope, { originRunId, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 });
            const observed: { model?: ReturnType<typeof useExperimentReviews> } = {};
            const read = (model: ReturnType<typeof useExperimentReviews>) => { observed.model = model; };
            const show = () => renderScreen(
                <PluginSurfaceFocusEligibilityProvider active presentationActive><Page scope={scope} read={read} /></PluginSurfaceFocusEligibilityProvider>,
            );
            const wake = () => publishHomeAccountChange(serverId, ['second-review'], { changeKinds: ['artifact'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
            const expected = (status: ReviewState, ordinal = 2) => ({
                kind: 'available', reviewId: 'second-review', roundOrdinal: ordinal, state: status,
                href: reviewViewRoute('second-review', { serverId, roundOrdinal: ordinal }),
            });

            page = await show();
            const href = observed.model?.get('second')?.comparisonHref;
            expect(href?.split('?')[0]).toBe('/projects/project/changes');
            const query = Object.fromEntries(new URLSearchParams(href?.split('?')[1]));
            expect(parseSessionPaneUrlState(query)?.details).toMatchObject({
                kind: 'scmReview', comparison: range(secondHead), view: 'files', originRunId,
            });
            expect(observed.model?.get('first')?.review).toEqual({ kind: 'none' });
            if (!supported) {
                await waitForHomeGovernance(() => expect(getReviewListSnapshot(listKey).error?.kind).toBe('unsupported'));
                expect(observed.model?.get('second')?.review).toEqual({ kind: 'none' });
                expect(homes.requestsFor(openedReviewListPath)).toHaveLength(0);
                expect(homes.requestsFor('/v1/reviews/list')).toHaveLength(0);
                return;
            }
            await waitForHomeGovernance(() => expect(observed.model?.get('second')?.review).toEqual(expected('running')));
            expect(observed.model?.get('first')?.review).toEqual({ kind: 'none' });
            expect(homes.requestsFor(openedReviewListPath)).toHaveLength(paginated ? 2 : 1);
            state = 'completed';
            await store('second-review', secondHead, 2, state, 3);
            await act(async () => { wake(); });
            await waitForHomeGovernance(() => expect(observed.model?.get('second')?.review).toEqual(expected('completed')));
            expect(homes.requestsFor(openedReviewListPath)).toHaveLength(paginated ? 4 : 2);
            await page.unmount();
            page = undefined;
            delete observed.model;
            roundOrdinal = 3;
            await store('second-review', secondHead, roundOrdinal, 'completed', 4);
            await act(async () => { wake(); });
            expect(homes.requestsFor(openedReviewListPath)).toHaveLength(paginated ? 4 : 2);
            page = await show();
            await waitForHomeGovernance(() => expect(observed.model?.get('second')?.review).toEqual(expected('completed', 3)));
            expect(homes.requestsFor(openedReviewListPath)).toHaveLength(paginated ? 6 : 3);
        } finally {
            await page?.unmount();
            await connection.dispose();
        }
    });
});
