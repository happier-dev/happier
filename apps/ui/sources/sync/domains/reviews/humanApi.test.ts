import { describe, expect, it } from 'vitest';
import { createReviewHumanActionExecutorV1 } from '@happier-dev/protocol/reviews/reviewHumanTransportV1';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { ReviewVerdictContentV1Schema, type ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { createReviewHumanHttpActionExecutor } from './humanApi';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

describe('Review human answering-client transport', () => {
    it('sends a prose-free person verdict through the captured HTTP Account and preserves server refusals', async () => {
        const state: ReviewHumanStateV1 = { reviewId: 'review', roundOrdinal: 1, requests: [], verdicts: [],
            needsYou: { reviewId: 'review', roundOrdinal: 1, reason: 'review_needs_you', requestedVerdict: false,
                pendingDecisions: false, needsYou: false, canSubmitVerdict: true } };
        let refused = false;
        let resourceReads = 0;
        const execute = createReviewHumanHttpActionExecutor({ accountId: 'person', assertCurrent: () => {},
            resolveReviewResourceContext: async () => { resourceReads += 1; throw new Error('Unexpected content demand'); },
            request: async (path: string, options?: RequestInit) => {
                expect(path).toBe('/v1/reviews/review/verdicts');
                expect(options?.method).toBe('POST');
                expect(JSON.parse(String(options?.body))).toEqual({ roundOrdinal: 1, verdict: 'request_changes' });
                return new Response(JSON.stringify(refused ? { error: 'review_reviewer_not_requested' } : state), { status: refused ? 403 : 200 });
            },
        });
        const args = { actionId: REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
            input: { reviewId: 'review', roundOrdinal: 1, verdict: 'request_changes', body: undefined } };
        await expect(execute(args)).resolves.toEqual(state);
        expect(resourceReads).toBe(0);
        refused = true;
        await expect(execute(args)).rejects.toMatchObject({ code: 'review_reviewer_not_requested' });
    });
    it.each([true, false])('retains the typed refusal envelope when the server separates its code from error prose (message: %s)', async includeMessage => {
        const failureCause = { phase: 'execution_authorization', errorClass: 'HttpStatusError',
            errorCode: 'review_reviewer_not_requested', httpStatus: 403 };
        const reason = includeMessage ? 'Request a reviewer verdict first.' : 'Verdict submission refused';
        const execute = createReviewHumanHttpActionExecutor({ accountId: 'person', assertCurrent: () => {},
            resolveReviewResourceContext: async () => { throw new Error('Unexpected content demand'); },
            request: async () => Response.json({ error: 'Verdict submission refused',
                errorCode: 'review_reviewer_not_requested', ...(includeMessage ? { message: reason } : {}),
                requestId: 'verdict-refusal', details: { reason: 'reviewer_not_requested' },
                failureCause, effectAttempted: false }, { status: 403 }),
        });
        const refusal: unknown = await execute({ actionId: REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
            input: { reviewId: 'review', roundOrdinal: 1, verdict: 'approve' } })
            .then(() => null, (error: unknown) => error);
        expect(refusal).toMatchObject({ code: 'review_reviewer_not_requested', message: reason,
                status: 403, requestId: 'verdict-refusal', details: { reason: 'reviewer_not_requested' },
                failureCause, effectAttempted: false });
        expect(normalizeActionExecutorThrownError(refusal)).toMatchObject({
            errorCode: 'review_reviewer_not_requested', error: reason,
            requestId: 'verdict-refusal', details: { reason: 'reviewer_not_requested' },
            failureCause, effectAttempted: false,
        });
    });

    it('rejects verdict prose replayed under a different author', async () => {
        const execute = createReviewHumanActionExecutorV1({ accountId: 'person',
            request: async () => ({ reviewId: 'review', roundOrdinal: 1, requests: [],
                verdicts: [{ accountId: 'alice', roundOrdinal: 1, verdict: 'approve', revision: 1, submittedAt: 1,
                    content: { t: 'plain', v: { reviewId: 'review', roundOrdinal: 1, accountId: 'bob', revision: 1, body: 'replayed' } } }],
                needsYou: { reviewId: 'review', roundOrdinal: 1, reason: 'review_needs_you', requestedVerdict: false,
                    pendingDecisions: false, needsYou: false, canSubmitVerdict: false } }),
            resolveResource: async () => ({ mode: 'plain', seal: async value => ({ t: 'plain', v: value }),
                open: async content => content.t === 'plain' ? content.v : null }),
        });
        await expect(execute(REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId: 'review' }))
            .rejects.toMatchObject({ code: 'review_verdict_content_mismatch' });
    });
    it('opens historical verdicts with one captured Artifact resource read', async () => {
        const key = new ArtifactEncryption(new Uint8Array(32).fill(7));
        const verdicts = await Promise.all(['alice', 'bob'].map(async accountId => ({ accountId, roundOrdinal: 1,
            verdict: 'approve' as const, revision: 1, submittedAt: 1, content: { t: 'encrypted' as const,
                c: await key.encryptHeader({ reviewId: 'review', roundOrdinal: 1, accountId, revision: 1, body: accountId }) },
        })));
        let resourceReads = 0;
        const execute = createReviewHumanActionExecutorV1({ accountId: 'person',
            request: async () => ({ reviewId: 'review', roundOrdinal: 2, requests: [], verdicts,
                needsYou: { reviewId: 'review', roundOrdinal: 2, reason: 'review_needs_you', requestedVerdict: false,
                    pendingDecisions: false, needsYou: false, canSubmitVerdict: false } }),
            resolveResource: async () => {
                resourceReads += 1;
                return { mode: 'e2ee', seal: async value => ({ t: 'encrypted', c: await key.encryptHeader(ReviewVerdictContentV1Schema.parse(value)) }),
                    open: async content => content.t === 'encrypted' ? key.decryptHeaderRaw(content.c) : content.v };
            },
        });
        const result = await execute(REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId: 'review' });
        expect(result.verdicts.map(verdict => verdict.body)).toEqual(['alice', 'bob']);
        // Cost contract: one Artifact read per admitted operation, independent of verdict history length.
        expect(resourceReads).toBe(1);
    });

    it.each(['absent', 'other review', 'other round', 'opened'] as const)(
        'seals person-authored prose with %s state and opens the bound verdict', async observation => {
        const key = new ArtifactEncryption(new Uint8Array(32).fill(7));
        const state: ReviewHumanStateV1 = { reviewId: 'review', roundOrdinal: 2, requests: [], verdicts: [],
            needsYou: { reviewId: 'review', roundOrdinal: 2, reason: 'review_needs_you', requestedVerdict: true,
                pendingDecisions: false, needsYou: true, canSubmitVerdict: true } };
        const opened = observation === 'opened';
        const openedState = observation === 'absent' ? undefined : {
            ...state,
            reviewId: observation === 'other review' ? 'another-review' : state.reviewId,
            roundOrdinal: observation === 'other round' ? 1 : state.roundOrdinal,
            verdicts: [{ accountId: 'person', roundOrdinal: 2, verdict: 'comment' as const, revision: 6, submittedAt: 1 }],
        };
        const revision = opened ? 7 : 1;
        let posted: unknown;
        let humanReads = 0;
        const execute = createReviewHumanActionExecutorV1({ accountId: 'person', openedState,
            resolveResource: async () => ({ mode: 'e2ee',
                seal: async value => ({ t: 'encrypted', c: await key.encryptHeader(ReviewVerdictContentV1Schema.parse(value)) }),
                open: async content => content.t === 'encrypted' ? key.decryptHeaderRaw(content.c) : content.v,
            }),
            // The HTTP transport is the system boundary; crypto and the complete domain adapter remain real.
            request: async (method, path, body) => {
                if (method === 'GET' && path === '/v1/reviews/review/human') { humanReads++; return state; }
                if (method !== 'POST' || path !== '/v1/reviews/review/verdicts') throw new Error('unexpected_request');
                posted = body;
                const value = body as Record<string, unknown>;
                return { ...state, verdicts: [{ accountId: 'person', roundOrdinal: 2,
                    verdict: value.verdict, content: value.content, revision, submittedAt: 1 }] };
            },
        });
        const result = await execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
            { reviewId: 'review', roundOrdinal: 2, verdict: 'approve', body: 'Private reviewer prose' });
        expect(humanReads).toBe(opened ? 0 : 1);
        expect(posted).toMatchObject({ expectedRevision: revision - 1, verdict: 'approve', content: { t: 'encrypted' } });
        expect(JSON.stringify(posted)).not.toContain('Private reviewer prose');
        expect(posted).not.toHaveProperty('accountId');
        expect(posted).not.toHaveProperty('body');
        expect(result.verdicts).toEqual([{ accountId: 'person', roundOrdinal: 2, verdict: 'approve',
            body: 'Private reviewer prose', revision, submittedAt: 1 }]);
    });
});
