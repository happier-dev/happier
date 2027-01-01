import * as React from 'react';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';

import { useProjectedQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';

import type { TeamCredentialSourceCandidatePresentationV1 } from './composeTeamCredentialProviderSourceOffer';

export type TeamCredentialSourceName = Readonly<{
    label: string;
    /** What tells an own account apart beside its name: its service, its email or its number. */
    detail: string | null;
}>;

/**
 * What the person's own source is called: the name their Connected accounts page gives it. The Home's label doesn't
 * know their own names or numbers, so it only stands in until the accounts are read. It stays the suggested name of
 * the credential itself, which the whole Team reads.
 */
export function useTeamCredentialSourceNames(
    serverId: string,
    candidates: readonly TeamCredentialSourceCandidatePresentationV1[],
): (row: TeamCredentialSourceCandidatePresentationV1) => TeamCredentialSourceName {
    const targets = React.useMemo(() => {
        const byId = new Map<string, QualifiedConnectedAccountPurposeBindingTargetV1>();
        for (const { candidate } of candidates) {
            if (candidate.source.kind === 'connected_account' || candidate.source.kind === 'connected_pool') byId.set(candidate.candidateId, candidate.source.target);
        }
        return [...byId].map(([key, target]) => ({ key, target }));
    }, [candidates]);
    const { presentationsByKey } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    return React.useCallback(({ candidate }) => {
        const name = presentationsByKey[candidate.candidateId];
        if (!name || name.targetMissing) return { label: candidate.label, detail: null };
        return { label: name.primaryLabel, detail: candidate.source.kind === 'connected_account' ? name.secondaryLabel ?? null : null };
    }, [presentationsByKey]);
}
