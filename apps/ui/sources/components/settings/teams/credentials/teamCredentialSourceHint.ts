import { TeamCredentialSourceLocatorV1Schema, type TeamCredentialSourceLocatorV1 } from '@happier-dev/protocol/teams';

import type { TeamCredentialSourceCandidatePresentationV1 } from '@/hooks/teams/composeTeamCredentialProviderSourceOffer';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import type { TeamCredentialSourceHint } from '../teamsRoutes';

/**
 * Whether a Home candidate is the exact credential a person chose to share. A Provider connection
 * on another Machine incarnation, or one whose security fingerprint rotated, is a different
 * credential and never answers for the hint.
 */
function candidateMatchesHint(
    row: TeamCredentialSourceCandidatePresentationV1,
    hint: TeamCredentialSourceHint,
    accountPurpose: 'ordinary' | 'any' = 'ordinary',
): boolean {
    const source = row.candidate.source;
    if (source.kind === 'connected_account' && hint.kind === 'connected_account') {
        return (accountPurpose === 'any' || source.providerPurpose === undefined)
            && source.target.account.service.pluginId === hint.account.service.pluginId
            && source.target.account.service.localId === hint.account.service.localId
            && source.target.account.accountId === hint.account.accountId;
    }
    if (source.kind === 'provider_connection' && hint.kind === 'provider_connection') {
        const offer = row.providerSourceOffer;
        return offer !== null
            && areServerProfileIdentifiersEquivalent(offer.serverId, hint.serverId)
            && offer.machineId === hint.machineId
            && offer.connectionId === hint.connectionId
            && offer.credentialSlotId === hint.credentialSlotId
            && offer.connectionSecurityFingerprint === hint.connectionSecurityFingerprint;
    }
    return source.kind === 'connected_pool' && hint.kind === 'connected_pool'
        && source.target.service.pluginId === hint.service.pluginId
        && source.target.service.localId === hint.service.localId
        && source.target.groupId === hint.groupId;
}

/** The Home's current pinned candidate for the hinted credential, when this Team does not offer it yet. */
export function findTeamCredentialSourceCandidateForHint(
    candidates: readonly TeamCredentialSourceCandidatePresentationV1[],
    hint: TeamCredentialSourceHint,
): TeamCredentialSourceCandidatePresentationV1 | null {
    return candidates.find((row) => row.candidate.offeredByResourceId === null && candidateMatchesHint(row, hint)) ?? null;
}

/** The hinted credential as the source owner's administration read addresses it. */
export function teamCredentialSourceLocatorForHint(hint: TeamCredentialSourceHint): TeamCredentialSourceLocatorV1 {
    return TeamCredentialSourceLocatorV1Schema.parse(hint.kind === 'connected_account'
        ? { v: 1, kind: hint.kind, target: { kind: 'account', account: hint.account } }
        : hint.kind === 'connected_pool'
            ? { v: 1, kind: hint.kind, target: { kind: 'group', service: hint.service, groupId: hint.groupId } }
            : { v: 1, kind: hint.kind, connectionId: hint.connectionId });
}

/** A held resource may use the Account under a Provider purpose. */
export function findTeamCredentialResourceOfferingHint(
    candidates: readonly TeamCredentialSourceCandidatePresentationV1[],
    hint: TeamCredentialSourceHint,
): string | null {
    return candidates.find((row) => row.candidate.offeredByResourceId !== null && candidateMatchesHint(row, hint, 'any'))
        ?.candidate.offeredByResourceId ?? null;
}
