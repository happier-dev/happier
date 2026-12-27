import * as React from 'react';
import type { TeamGroupV1 } from '@happier-dev/protocol/teams';

import { presentLockedArtifact, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { useAccountEncryptionModeRevision } from '@/components/settings/account/useAccountEncryptionMode';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

function isSealedFromReader({ name }: Pick<TeamGroupV1, 'name'>): boolean {
    return name.kind === 'available' && name.label.content.t === 'encrypted' && name.label.recipientEnvelope === null;
}

/**
 * Why this person can't read a Group's name, in the words every encrypted item of a Team uses. No key can come to
 * an Account with Home-managed storage. `null` for a Group they can open, and until their Account's mode is known.
 */
export function useLockedTeamGroup(
    scope: ServerAccountScope,
    groups: readonly Pick<TeamGroupV1, 'name'>[],
): (group: Pick<TeamGroupV1, 'name'>) => LockedArtifactPresentation | null {
    const sealed = groups.some(isSealedFromReader);
    const revision = useAccountEncryptionModeRevision(scope.serverId);
    // The Team's own Home answers, which need not be the focused one; asked only when such a Group is there.
    const plain = useScopedSharingRead(sealed ? `account-mode:${revision}` : null, scope.serverId, async (_scope, signal) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try { return await account.resolveAccountMode(signal); } finally { account.dispose(); }
    }).value === 'plain';
    return React.useCallback((group) => plain && isSealedFromReader(group)
        ? presentLockedArtifact({ availability: { kind: 'locked', reason: 'plain_account' }, access: 'view' }) : null, [plain]);
}
