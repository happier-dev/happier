import { t } from '@/text';

import type { ReturnedResultRow } from './useReturnedResults';

/**
 * Whether somebody accepted this result, in one line. Null when the Home doesn't say: an older Home, or a row
 * read without it. Only the accepted version counts, so its number is named once the result has another one.
 */
export function describeResultAcceptance(row: Pick<ReturnedResultRow, 'artifact' | 'returnedVersion' | 'latestVersion'>): string | null {
    const { artifact, returnedVersion, latestVersion = returnedVersion } = row;
    const acceptedVersions = artifact.isDecrypted ? artifact.acceptedVersions : undefined;
    if (acceptedVersions === undefined) return null;
    if (acceptedVersions.length === 0) return t('sessionWork.allResults.notAccepted');
    const { bodyVersion, acceptedBy, actor } = acceptedVersions.reduce((newest, one) => one.bodyVersion > newest.bodyVersion ? one : newest);
    const version = bodyVersion === returnedVersion && bodyVersion === latestVersion ? null : bodyVersion;
    if (actor?.kind === 'session') return t('sessionWork.allResults.acceptedByAgent', { version });
    if (actor?.kind === 'workflowRun') return t('sessionWork.allResults.acceptedInWorkflow', { version });
    if (!acceptedBy) return t('sessionWork.allResults.wasAccepted', { version });
    return acceptedBy.displayName === null ? t('sessionWork.allResults.acceptedByYou', { version })
        : t('sessionWork.allResults.acceptedByPerson', { name: acceptedBy.displayName, version });
}
