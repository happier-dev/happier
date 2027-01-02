import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { TodoAcceptanceActorV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { t } from '@/text';

import type { ReturnedResultRow } from './useReturnedResults';

/** Who accepted a result, as far as this reader may know it. Something other than a person never reads as one. */
export function describeAcceptance({ acceptedBy, actor }: Pick<ArtifactRevisionAcceptanceV1, 'acceptedBy' | 'actor'>, version: number | null): string {
    if (actor?.kind === 'session') return t('sessionWork.allResults.acceptedByAgent', { version });
    if (actor?.kind === 'workflowRun') return t('sessionWork.allResults.acceptedInWorkflow', { version });
    if (!acceptedBy) return t('sessionWork.allResults.wasAccepted', { version });
    return acceptedBy.displayName === null ? t('sessionWork.allResults.acceptedByYou', { version })
        : t('sessionWork.allResults.acceptedByPerson', { name: acceptedBy.displayName, version });
}

/**
 * Whether somebody accepted this result, in one line. Null when the Home doesn't say: an older Home, or a row
 * read without it. Only the accepted version counts, so its number is named once the result has another one.
 * A result of a Task is accepted with its Task, which then says who did.
 */
export function describeResultAcceptance(row: Pick<ReturnedResultRow, 'artifact' | 'returnedVersion' | 'latestVersion'>,
    withTask?: Readonly<{ by: TodoAcceptanceActorV1; accountId: string | null }>): string | null {
    const { artifact, returnedVersion, latestVersion = returnedVersion } = row;
    const acceptedVersions = artifact.isDecrypted ? artifact.acceptedVersions : undefined;
    if (withTask && !acceptedVersions?.length) {
        const { by, accountId } = withTask;
        const own = by.kind === 'person' && by.accountId === accountId;
        return describeAcceptance({ actor: { kind: by.kind }, ...(own ? { acceptedBy: { bodyVersion: returnedVersion, displayName: null } } : {}) },
            returnedVersion === latestVersion ? null : returnedVersion);
    }
    if (acceptedVersions === undefined) return null;
    if (acceptedVersions.length === 0) return t('sessionWork.allResults.notAccepted');
    const accepted = acceptedVersions.reduce((newest, one) => one.bodyVersion > newest.bodyVersion ? one : newest);
    return describeAcceptance(accepted, accepted.bodyVersion === returnedVersion && accepted.bodyVersion === latestVersion ? null : accepted.bodyVersion);
}

/** How a Review of this result came out, in one line. Its version is named by the same rule as an accepted one. */
export function describeResultReview({ returnedVersion, latestVersion = returnedVersion }: Pick<ReturnedResultRow, 'returnedVersion' | 'latestVersion'>,
    { bodyVersion, outcome }: Readonly<{ bodyVersion: number; outcome: string | null }>): string {
    if (outcome === null) return t('runs.runDetails.savedReviewUnavailable');
    return t('sessionWork.allResults.reviewed', { outcome, version: bodyVersion === returnedVersion && bodyVersion === latestVersion ? null : bodyVersion });
}
