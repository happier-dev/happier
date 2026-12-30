import * as React from 'react';
import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { presentLockedArtifact, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { useAccountEncryptionModeRevision } from '@/components/settings/account/useAccountEncryptionMode';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type Label = PrivateLabelReadV1 | null | undefined;

function isSealedFromReader(label: Label): boolean {
    return label?.content.t === 'encrypted' && label.recipientEnvelope === null;
}

/**
 * Why this person can't read a Team item's name, in the words every encrypted item of a Team uses. No key can come
 * to an Account with Home-managed storage. `null` for a name they can open, and until their Account's mode is known.
 */
export function useLockedTeamLabel(
    scope: ServerAccountScope | null | undefined,
    labels: readonly Label[],
): (label: Label) => LockedArtifactPresentation | null {
    const serverId = scope?.serverId ?? null;
    const sealed = serverId !== null && labels.some(isSealedFromReader);
    const revision = useAccountEncryptionModeRevision(serverId);
    // The Team's own Home answers, which need not be the focused one; asked only when such a name is there.
    const plain = useScopedSharingRead(sealed ? `account-mode:${revision}` : null, serverId, async (boundScope, signal) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(boundScope.serverId, signal, undefined, scope ?? boundScope);
        try { return await account.resolveAccountMode(signal); } finally { account.dispose(); }
    }).value === 'plain';
    return React.useCallback((label) => plain && isSealedFromReader(label)
        ? presentLockedArtifact({ availability: { kind: 'locked', reason: 'plain_account' }, access: 'view' }) : null, [plain]);
}
