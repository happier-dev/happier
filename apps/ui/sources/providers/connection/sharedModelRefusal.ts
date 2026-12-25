import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isSharedModelRefusedByItsComputerV1 } from '@happier-dev/protocol/providers/refusalTextV1';

import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { readTeamCredentialResourceCatalogs } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

export type SharedModelSession = Pick<Session, 'acceptedTeamCredentialBinding'>;

/**
 * A start on a model that runs through the computer of the person who shares it, refused there: says whose computer it
 * was and whom to ask. `sharedBy` is null when nobody can be named. Null for any other refusal.
 */
export function describeSharedModelRefusal(code: unknown, failureCause: SessionRuntimeIssueV1['failureCause'], sharedBy: string | null): string | null {
    if (!isSharedModelRefusedByItsComputerV1(code, failureCause)) return null;
    const owner = sharedBy?.trim();
    return owner ? t('settingsProviders.errors.sharedModelNotOpenedNamed', { owner }) : t('settingsProviders.errors.sharedModelNotOpened');
}

/** The same for a Session, whose accepted route says whether its model runs through another person's computer. */
export function describeSessionSharedModelRefusal(code: unknown, failureCause: SessionRuntimeIssueV1['failureCause'],
    session: SharedModelSession | null | undefined): string | null {
    const binding = session?.acceptedTeamCredentialBinding;
    if (binding?.slot.kind !== 'provider_model' || binding.resourceId === null || binding.deliveryMode !== 'brokered') return null;
    const scope = storage.getState().settingsScope;
    const resource = scope ? readTeamCredentialResourceCatalogs(scope).find(({ id }) => id === binding.resourceId) : undefined;
    return describeSharedModelRefusal(code, failureCause, resource?.sourceOwnerDisplayName ?? null);
}
