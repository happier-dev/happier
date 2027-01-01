import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialResourceReadinessV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';

import { t } from '@/text';
import type { TeamCredentialResourceStatus } from '@/sync/domains/teams/teamCredentialResourceStatus';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { isTeamCredentialShareAgainReason, teamCredentialReconnectPresentation } from './sourceHealthPresentation';
import type { TeamCredentialRecoveryPresentation } from './credentialStatusPresentation';

export type TeamCredentialResourceState = TeamCredentialResourceReadinessV1['kind'];

/** The cause, from the Home's typed reason rather than readiness reduced to its kind at the UI boundary. */
export function resourceStateLabel(
    readiness: TeamCredentialResourceState | TeamCredentialResourceReadinessV1,
): string {
    const state = typeof readiness === 'string' ? readiness : readiness.kind;
    // The cause only, the same for every viewer; whom to ask is `teamCredentialStatusPresentation`'s.
    if (typeof readiness !== 'string' && readiness.kind === 'source_unavailable') {
        const reconnect = teamCredentialReconnectPresentation(readiness.reason);
        if (reconnect) return reconnect.title;
        if (isTeamCredentialShareAgainReason(readiness.reason)) return t('teams.credentials.share.againWaiting');
        if (readiness.reason === 'shared_connection_changed') return t('teams.credentials.share.connectionChanged');
        if (readiness.reason === 'shared_connection_off') return t('teams.credentials.share.connectionOff');
        if (readiness.reason === 'share_record_unavailable') return t('teams.credentials.share.memberCheckFailed');
    }
    switch (state) {
        case 'available': return t('teams.credentials.state.available');
        case 'resource_unavailable': return t('teams.credentials.state.disabled');
        case 'resource_corrupt': return t('common.unavailable');
        case 'source_unavailable': return t('teams.credentials.errors.sourceMissing');
        case 'broker_unavailable': return t('teams.credentials.errors.brokerUnavailable');
        case 'update_required': return t('teams.unavailable.updateRequired');
        case 'policy_denied': return t('teams.credentials.forbidden');
        case 'limit_reached': return t('teams.credentials.limits.reached');
    }
}

/** The cause for one shared credential. Somebody still without its value reads it about themselves: the Team may have it. */
export function resourceCauseLabel(resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1): string {
    const { readiness } = resource;
    return readiness.kind === 'source_unavailable' && isTeamCredentialShareAgainReason(readiness.reason)
        && 'mayReceiveDirect' in resource && resource.mayReceiveDirect && resource.directMaterialState !== 'current'
        ? t('teams.credentials.share.valueMissing') : resourceStateLabel(readiness);
}

/**
 * A few words for why a shared credential can't be used right now, for rows grouped under "Unavailable" in a
 * picker. The full sentence stays the row's accessible description; a source whose account is signed out reads
 * like every other signed-out account.
 */
export function resourceShortUnavailableLabel(
    readiness: TeamCredentialResourceReadinessV1,
    status?: TeamCredentialResourceStatus,
): string {
    if (status?.kind === 'homeUnreachable') return t('teams.credentials.unavailableShort.homeOffline');
    if (status?.kind === 'pending') return t('common.loading');
    if (status?.kind === 'failed') return t('common.unavailable');
    switch (readiness.kind) {
        case 'available': return t('common.unavailable');
        case 'broker_unavailable': return t('teams.credentials.unavailableShort.brokerOffline');
        case 'source_unavailable': return teamCredentialReconnectPresentation(readiness.reason)
            ? presentConnectedAccountSignedOut().state
            : isTeamCredentialShareAgainReason(readiness.reason) || readiness.reason === 'shared_connection_changed' ? t('teams.credentials.share.againShort')
            : readiness.reason === 'shared_connection_off' ? t('teams.credentials.unavailableShort.connectionOff')
            : readiness.reason === 'share_record_unavailable' ? t('common.unavailable')
            : t('teams.credentials.unavailableShort.sourceRemoved');
        case 'resource_corrupt': return t('common.unavailable');
        case 'resource_unavailable': return t('teams.credentials.unavailableShort.sourceRemoved');
        case 'update_required': return t('teams.credentials.unavailableShort.updateNeeded');
        case 'policy_denied': return t('teams.credentials.unavailableShort.notAllowed');
        case 'limit_reached': return t('teams.credentials.limits.reached');
    }
}

/** The short next step beside that reason: a member who can't repair the source is told who can. */
export function recoveryShortLabel(recovery: TeamCredentialRecoveryPresentation): string {
    return recovery.destination === 'source_owner_handoff'
        ? t('teams.credentials.unavailableShort.askOwner')
        : t(recovery.labelKey);
}
