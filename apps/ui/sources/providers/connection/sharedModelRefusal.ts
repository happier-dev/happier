import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isSharedModelRefusedByItsComputerV1 } from '@happier-dev/protocol/providers/refusalTextV1';

import { teamCredentialShareRefusalForMember } from '@/components/settings/teams/credentials/sourceHealthPresentation';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { readTeamCredentialResourceCatalogs } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

export type SharedModelSession = Pick<Session, 'acceptedTeamCredentialBinding'>;

/**
 * A start on a shared model, refused for a reason its sharer has to settle: says whom to ask. `brokered` means that the
 * model runs through the sharer's computer, which may have refused itself. `sharedBy` is null when nobody can be named.
 * Null for any other refusal.
 */
export function describeSharedModelRefusal(code: unknown, failureCause: SessionRuntimeIssueV1['failureCause'], sharedBy: string | null, brokered: boolean): string | null {
    const share = teamCredentialShareRefusalForMember(code, sharedBy);
    if (share) return share;
    if (!brokered || !isSharedModelRefusedByItsComputerV1(code, failureCause)) return null;
    const owner = sharedBy?.trim();
    return owner ? t('settingsProviders.errors.sharedModelNotOpenedNamed', { owner }) : t('settingsProviders.errors.sharedModelNotOpened');
}

/** The same for a Session, whose accepted route says which shared model it uses and how. */
export function describeSessionSharedModelRefusal(code: unknown, failureCause: SessionRuntimeIssueV1['failureCause'],
    session: SharedModelSession | null | undefined): string | null {
    const binding = session?.acceptedTeamCredentialBinding;
    if (binding?.slot.kind !== 'provider_model' || binding.resourceId === null) return null;
    const scope = storage.getState().settingsScope;
    const resource = scope ? readTeamCredentialResourceCatalogs(scope).find(({ id }) => id === binding.resourceId) : undefined;
    return describeSharedModelRefusal(code, failureCause, resource?.sourceOwnerDisplayName ?? null, binding.deliveryMode === 'brokered');
}
