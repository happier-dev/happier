import { isRecord } from '@happier-dev/protocol/common/records';

import { lockedArtifactLine, presentArtifactWaitingForAccess, presentLockedArtifact, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { t } from '@/text';

export function presentProjectCrewReference(
    reference?: Readonly<{ kind: 'notShared' | 'unavailable' }> | (Readonly<{ kind: 'locked' }> & LockedArtifactPresentation),
) {
    const title = t('projects.sessionDefaults.chosenProjectCrew');
    if (!reference) return { title, reason: t('common.loading') };
    const cause = reference.kind === 'locked' ? lockedArtifactLine(reference)
        : t(reference.kind === 'notShared' ? 'projects.sessionDefaults.notShared' : 'projects.sessionDefaults.referenceUnavailable');
    return { title, reason: [cause, t('projects.sessionDefaults.projectCrewRecovery')].join(' · ') };
}

/** The admission result carries the selection's Project source, without content from the failed read. */
export function presentProjectCrewStartRefusal({ errorCode, details }: Readonly<{ errorCode: string; details?: unknown }>) {
    if (!isRecord(details) || !isRecord(details.source)
        || (details.source.kind !== 'project' && details.source.kind !== 'project_personal')) return null;
    switch (errorCode) {
        case 'crew_not_found':
        case 'artifact_not_found':
        case 'artifact_access_forbidden':
            return presentProjectCrewReference({ kind: 'notShared' });
        case 'recipient_key_unavailable':
            return presentProjectCrewReference({ kind: 'locked', ...presentLockedArtifact({
                availability: { kind: 'locked', reason: 'plain_account' }, access: 'view',
            }) });
        case 'content_unavailable':
            if (details.reason === 'key_not_held') {
                return presentProjectCrewReference({ kind: 'locked', ...presentArtifactWaitingForAccess() });
            }
            return presentProjectCrewReference({ kind: 'unavailable' });
        case 'crew_content_unavailable':
        case 'artifact_content_unavailable':
        case 'artifact_access_unavailable':
            return presentProjectCrewReference({ kind: 'unavailable' });
        default:
            return null;
    }
}
