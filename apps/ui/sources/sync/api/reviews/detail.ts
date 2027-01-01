import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ReviewGetResponseV1Schema, computeReviewContentArtifactTagV1,
    type ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { withReviewComparisonPlacementV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { readReviewRoundEvidenceV1 } from '@happier-dev/protocol/reviews/readReviewRoundEvidenceV1';
import { openReviewHandoverNoteContentV1, type ReviewRequestedReviewerV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { openReviewHumanStateV1, reviewVerdictKeyUnavailableError, type ReviewHumanResourceV1 } from '@happier-dev/protocol/reviews/reviewHumanTransportV1';
import { openReviewArtifactV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { captureLazyActionAccountContext, readLockedArtifact, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ReviewDetailData } from '@/sync/store/domains/reviews/detail';

export type ReviewDetailReadResult = Readonly<{ kind: 'completed'; value: ReviewDetailData }>
    | Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;

/** Whom an earlier round asked. The open Review's own state holds the current round's requests alone. */
export async function readReviewRoundRequests(scope: ServerAccountScope, reviewId: string, roundOrdinal: number,
    signal: AbortSignal): Promise<readonly ReviewRequestedReviewerV1[]> {
    const result = await scopedHomeActionExecutor(scope, {
        hostActionApprovalLifetime: { actionId: 'review.get', signal, surface: 'ui' },
    })('review.get', { reviewId, roundOrdinal }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal });
    requireActionSuccess(result, 'review.get');
    return ReviewGetResponseV1Schema.parse(result.result).human.requests;
}

/** Used by a condition that names a Review round, independently of any Review view. */
export async function readAppReviewRoundEvidence(scope: ServerAccountScope, address: ReviewRoundEvidenceAddressV1, signal: AbortSignal) {
    const execute = scopedHomeActionExecutor(scope, {
        hostActionApprovalLifetime: { actionId: 'review.get', signal, surface: 'ui' },
    });
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal } as const;
    let account: LazyActionAccountContext | undefined;
    try {
        return await readReviewRoundEvidenceV1(address, {
            signal,
            get: (id, input) => execute(id, input, context),
            open: async artifact => {
                account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                const [opened] = await account.openArtifactContents([artifact], { signal });
                if (opened?.status === 'rejected') throw opened.reason;
                return opened?.value ?? null;
            },
            capture: (id, input, target) => execute(id, input, withReviewComparisonPlacementV1(
                { ...context, defaultSessionId: input.sessionId, externalActionTarget: target }, input, target)),
        });
    } finally { account?.dispose(); }
}

/** Metadata and person state use the existing Account-bound Action front door. */
export async function readReviewDetail(scope: ServerAccountScope, reviewId: string, signal: AbortSignal,
    options?: Readonly<{ includeRecord: () => boolean; openedContent?: OpenedArtifactViewContent;
        retainedDetail?: ReviewDetailData | null; warmArtifact?: DecryptedArtifact; admittedGet?: ActionExecuteResult }>): Promise<ReviewDetailReadResult> {
    let account: LazyActionAccountContext | undefined;
    let artifact: ReturnType<LazyActionAccountContext['readArtifactContent']> | undefined;
    let contentArtifact: ReturnType<typeof ReviewGetResponseV1Schema.parse>['contentArtifact'];
    const candidateContent = options?.openedContent;
    const borrowed = candidateContent?.artifactId === reviewId && areServerAccountScopesEqual(candidateContent.scope, scope)
        ? candidateContent : undefined;
    const retained = options?.retainedDetail;
    const retainedCodec = retained?.openedContent;
    const retainedTag = retained?.record && retainedCodec?.artifactId === reviewId
        && areServerAccountScopesEqual(retainedCodec.scope, scope) ? retained.contentArtifactTag : undefined;
    const warm = options?.warmArtifact;
    const validator = warm?.reviewContentValidator;
    const warmTag = warm?.isDecrypted && typeof warm.body === 'string' && validator
        && validator.headerVersion === warm.headerVersion && validator.bodyVersion === warm.bodyVersion ? validator.tag : undefined;
    const knownContentArtifactTag = !borrowed && !options?.admittedGet ? retainedTag ?? warmTag : undefined;
    let reusedContent: OpenedArtifactViewContent | undefined;
    const readAccount = async () => account ??= await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    const readArtifact = () => artifact ??= (async () => {
        const lent = reusedContent ?? borrowed;
        if (lent) return lent.read(signal);
        const account = await readAccount();
        const openOptions = { includeAssociatedContentOpener: true, signal };
        if (contentArtifact?.id !== reviewId) return account.readArtifactContent(reviewId, openOptions);
        const [opened] = await account.openArtifactContents([contentArtifact], openOptions);
        if (opened?.status === 'rejected') throw opened.reason;
        return opened?.value ?? null;
    })();
    try {
        const result = options?.admittedGet ?? await scopedHomeActionExecutor(scope, {
            hostActionApprovalLifetime: { actionId: 'review.get', signal, surface: 'ui' },
        })('review.get', {
            reviewId, ...(options?.includeRecord() === true || knownContentArtifactTag ? { includeContentArtifact: true,
                ...(knownContentArtifactTag ? { knownContentArtifactTag } : {}) } : {}),
        }, {
            surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal,
        });
        requireActionSuccess(result, 'review.get');
        const { contentArtifact: bundledArtifact, contentArtifactUnchanged, ...value } = ReviewGetResponseV1Schema.parse(result.result);
        contentArtifact = bundledArtifact;
        if (contentArtifactUnchanged && !bundledArtifact && knownContentArtifactTag) {
            if (retainedTag) reusedContent = retainedCodec;
            else if (warm) reusedContent = (await (await readAccount()).prepareArtifactView(warm, signal)).openedReviewContent;
        }
        const resolveCodec = async (): Promise<ReviewHumanResourceV1> => {
            try {
                if (!contentArtifact && !borrowed && !reusedContent) {
                    return await (await readAccount()).resolveReviewResourceContext(reviewId, signal);
                }
                const content = await readArtifact();
                if (!content?.openAssociatedContent || !content.sealAssociatedContent) {
                    throw Object.assign(new Error('review_verdict_content_unavailable'), { code: 'review_verdict_content_unavailable' });
                }
                return { mode: content.storageMode, open: content.openAssociatedContent, seal: content.sealAssociatedContent };
            } catch (error) {
                // A verdict's words open with the Review's own key. Without it they stay locked and the rest still shows.
                throw readLockedArtifact(error) ? reviewVerdictKeyUnavailableError() : error;
            }
        };
        const human = await openReviewHumanStateV1(value.human, resolveCodec);
        const { handover } = value.review;
        const handoverMessage = handover?.note ? await openReviewHandoverNoteContentV1({ content: handover.note,
            expected: { reviewId, roundOrdinal: handover.roundOrdinal, fromAccountId: handover.giverAccountId, toAccountId: handover.recipientAccountId },
            open: async note => (await resolveCodec()).open(note),
        }).then(note => note.message, () => null) : undefined;
        // Reviewer names and outcomes live in the opened Review body. A body the
        // Account cannot open leaves the already-admitted aggregate available.
        const includeRecord = options?.includeRecord() === true
            || Boolean(knownContentArtifactTag && (reusedContent || bundledArtifact));
        let recordFailure: HomeActionFailure | undefined;
        let lockedArtifact: DecryptedArtifact | undefined;
        const content = includeRecord || value.review.state === 'partial' ? await readArtifact().catch((error: unknown) => {
            lockedArtifact = readLockedArtifact(error);
            recordFailure = homeDomainFailureFromActionFailure(normalizeActionExecutorThrownError(error), 'artifact.get');
            return null;
        }) : undefined;
        const record: ReviewArtifactV1 | null | undefined = content
            ? (reusedContent && reusedContent === retainedCodec && retained?.record) || (() => { try { return openReviewArtifactV1(content); } catch { return null; } })()
            : (content === null ? null : undefined);
        const partialRound = record?.rounds.find(round => round.ordinal === value.review.currentRoundOrdinal
            && round.state === 'partial');
        // Give the mounted comment reader the Artifact view's Account-bound continuation.
        // The codec for this finite Detail request expires when its observer releases it.
        const openedContent = includeRecord && content && record
            ? reusedContent ?? borrowed ?? (await (await readAccount()).prepareArtifactView(content.artifact, signal)).openedReviewContent
            : undefined;
        const contentArtifactTag = openedContent && !borrowed
            ? reusedContent ? knownContentArtifactTag
                : contentArtifact?.id === reviewId ? computeReviewContentArtifactTagV1(contentArtifact) : undefined
            : undefined;
        return { kind: 'completed', value: { ...value, human, ...(handoverMessage === undefined ? {} : { handoverMessage }), ...(partialRound ? { partialRound } : {}),
            ...(contentArtifactTag ? { contentArtifactTag } : {}),
            ...(recordFailure ? { recordFailure } : {}),
            ...(includeRecord ? { record, artifact: content?.artifact ?? lockedArtifact ?? null, ...(openedContent ? { openedContent } : {}) } : {}) } };
    } catch (error) {
        return { kind: 'failed', failure: homeDomainFailureFromActionFailure(
            normalizeActionExecutorThrownError(error), 'review.get',
        ) };
    } finally { account?.dispose(); }
}
