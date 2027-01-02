import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { isPluginError, PluginError, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { openReviewArtifactV1 } from '@happier-dev/plugin-sdk/reviews';
import { matchScmHostingPullRequestWebUrl } from '@happier-dev/plugin-sdk/scm';
import {
    type TriageAdmittedReviewV1,
    type TriageReviewSkipV1,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { admitConfiguredEntrySourceRow, readConfiguredEntrySourceRow } from '../corpus/configuration/readConfiguredSourceRows.js';
import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import { readReviewOutcome } from '../corpus/marks/setPinned.js';
import { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { resolveTriageCallerSources } from './callerSource.js';
import { disconnectedSourceError } from '../sourceResourceFailure.js';
import type {
    TriageReadEntryDetailInputV1,
    TriageReadEntryDetailResultV1,
} from './entryDetailProtocol.js';

/**
 * The durable half of one mounted detail input.
 *
 * Everything a source detail body needs that the reader's own device-local
 * projection does not already hold: the exact configured instance the selected
 * row was observed through and that entry's Session links. Descriptor,
 * operation, and surface facts remain on the physical mount's exact targeted
 * snapshot. External links read directly from Account data. Sources that declare
 * their own relation read supply it through the same source-neutral owner.
 *
 * Every Account reader resolves the named admitted source and declared kind.
 * The configured instance must belong to that source; its binding and routing
 * token carry no credential material.
 */

const UNAVAILABLE: TriageReadEntryDetailResultV1 = Object.freeze({ kind: 'unavailable' });

export type TriageReadEntryDetailDepsV1 = Readonly<{
    sourceRelations: Pick<ReturnType<typeof createTriageSourceSessionRelations>, 'findConfiguredInstance' | 'read'>;
    /** The entry's readable Review relation and latest recorded skip. */
    readReviewOutcome?: (entryRef: TriageEntryRefV1, options?: PluginCancellationOptions) => Promise<Readonly<{
        admittedReview?: TriageAdmittedReviewV1; reviewSkip?: TriageReviewSkipV1;
    }>>;
    signal?: AbortSignal;
}>;

export async function readTriageEntryDetail(
    input: TriageReadEntryDetailInputV1,
    deps: TriageReadEntryDetailDepsV1,
): Promise<TriageReadEntryDetailResultV1> {
    const options: PluginCancellationOptions | undefined = deps.signal
        ? { signal: deps.signal }
        : undefined;
    const row = admitConfiguredEntrySourceRow(
        await deps.sourceRelations.findConfiguredInstance(input.sourceInstanceId, input.entryRef),
        input.entryRef.source,
        input.forSessionPullRequest,
    );
    if (row === null) return UNAVAILABLE;

    const [sourceLinks, reviewOutcome] = await Promise.all([
        deps.sourceRelations.read({ entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId,
            paged: true, ...(input.linkedSessionsCursor === undefined ? {} : { cursor: input.linkedSessionsCursor }) }),
        // Linked-Session pagination only continues the pager; skip entry-level user-mark + review.get reads.
        input.linkedSessionsCursor === undefined ? deps.readReviewOutcome?.(input.entryRef, options) : undefined,
    ]);
    const { admittedReview, reviewSkip } = reviewOutcome ?? {};
    return Object.freeze({
        kind: 'read',
        instance: row.value.configured,
        linkedSessions: Object.freeze(sourceLinks.links.map(({ sessionId, linkedAtMs }) => Object.freeze({ sessionId, updatedAtMs: linkedAtMs }))),
        ...(admittedReview === undefined ? {} : { admittedReview }),
        ...(reviewSkip === undefined ? {} : { reviewSkip }),
        ...(sourceLinks.kind !== 'complete' && sourceLinks.nextCursor === undefined
            ? { linkedSessionsAttention: true as const }
            : {}),
        ...(sourceLinks.nextCursor === undefined
            ? {}
            : { linkedSessionsNextCursor: sourceLinks.nextCursor }),
    });
}

async function readAddressedReturnedReview(
    { reviewId, roundOrdinal, pullRequestUrl }: NonNullable<TriageReadEntryDetailInputV1['returnedReview']>,
    returnedHead: string,
    context: TriageDataActionContext,
    options?: PluginCancellationOptions,
): Promise<TriageAdmittedReviewV1 | undefined> {
    const review = await context.services.actions.execute('review.get', {
        reviewId, roundOrdinal, includeContentArtifact: true,
    }, options);
    if (isPluginActionApprovalRequestCreated(review)) throw new PluginError({ code: 'approval_required' });
    if (review.review.reviewId !== reviewId) throw new PluginError({ code: 'invalid_action_output' });
    let content = review.reviewContent;
    if (content === undefined) {
        const opened = await context.services.actions.execute('artifact.get', { artifactId: reviewId }, options);
        if (isPluginActionApprovalRequestCreated(opened)) throw new PluginError({ code: 'approval_required' });
        if (opened.artifact?.artifactId !== reviewId) throw new PluginError({ code: 'artifact_content_unavailable' });
        content = openReviewArtifactV1(opened.artifact);
    }
    const round = content.rounds.find(candidate => candidate.ordinal === roundOrdinal);
    const source = round?.comparisonCapture?.input.source;
    if (round?.reviewedHead === returnedHead && source?.kind === 'pullRequest'
        && matchScmHostingPullRequestWebUrl(source.locator, pullRequestUrl) !== false) {
        return { reviewId, roundOrdinal };
    }
}

export function createTriageReadEntryDetailActionHandler(): TriageDataActionHandler<
    TriageReadEntryDetailInputV1,
    TriageReadEntryDetailResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        const resolution = await resolveTriageCallerSources(context, { signal: context.signal }, input.entryRef.source);
        if (resolution.kind !== 'sources') {
            if (input.forSessionPullRequest) throw disconnectedSourceError();
            return UNAVAILABLE;
        }
        const kind = resolution.callers[0]?.contribution.descriptor.kinds.find((candidate) => candidate.id === input.entryRef.kindId);
        if (kind === undefined) {
            if (input.forSessionPullRequest) throw disconnectedSourceError();
            return UNAVAILABLE;
        }
        const { sourceInstances, sessionLinks, userMarks } = bindCorpusCollections(
            requireTriageAccountStorage(context),
        );
        const sources = indexTriageAdmittedSourcesV1(resolution.callers.map(caller => caller.contribution));
        const record = await readConfiguredEntrySourceRow(sourceInstances, input, {
            signal: context.signal, accountDataSources: readAccountDataSourceRecordsV1(sources),
        });
        const detail = await readTriageEntryDetail(input, {
            sourceRelations: createTriageSourceSessionRelations(context, { sourceInstances, sessionLinks }, {
                entryRef: input.entryRef, sources, record,
            }),
            // Only pull-request kinds carry PR review outcomes on userMarks; skip the userMarks read for tasks/issues/errors.
            ...(kind.workflowSubject !== 'pullRequest' ? {} : {
                readReviewOutcome: async (entryRef, readOptions) => {
                    if (input.returnedReview !== undefined) {
                        if (input.returnedReviewHead === undefined) return {};
                        const admittedReview = await readAddressedReturnedReview(
                            input.returnedReview, input.returnedReviewHead, context, readOptions,
                        );
                        return admittedReview === undefined ? {} : { admittedReview };
                    }
                    const outcome = await readReviewOutcome({ collections: { userMarks }, entryRef,
                        ...(readOptions?.signal ? { signal: readOptions.signal } : {}) });
                    const { admittedReview, ...remainingOutcome } = outcome;
                    if (admittedReview === undefined) return outcome;
                    try {
                        const returnedHead = input.returnedReviewHead;
                        const review = await context.services.actions.execute('review.get', {
                            reviewId: admittedReview.reviewId,
                            ...(returnedHead === undefined ? {} : { includeContentArtifact: true }),
                        }, readOptions);
                        if (returnedHead !== undefined && !('reviewContent' in review && review.reviewContent?.rounds.some(round =>
                            round.ordinal === admittedReview.roundOrdinal && round.reviewedHead === returnedHead
                        ))) return remainingOutcome;
                    } catch (error) {
                        context.signal.throwIfAborted();
                        // Review reads own visibility. Keep the durable mark because the same refusal
                        // also covers a Review the current requester cannot see.
                        if (input.returnedReviewHead !== undefined || (isPluginError(error) && error.code === 'review_not_found')) {
                            return remainingOutcome;
                        }
                    }
                    return outcome;
                },
            }),
            ...(context.signal ? { signal: context.signal } : {}),
        });
        if (input.forSessionPullRequest && detail.kind === 'unavailable') throw disconnectedSourceError();
        return detail;
    };
}
