import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { readExecutionRunEmptyPoolRef } from '@happier-dev/protocol/execution/runs/requestedConfiguration';

import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const noTargets: [] = [];

export function useExecutionRunEmptyPoolName(
    run: Parameters<typeof readExecutionRunEmptyPoolRef>[0],
    serverId: string | null | undefined,
    allowProfileFetch: boolean,
): string | undefined {
    const pool = readExecutionRunEmptyPoolRef(run);
    const { binding } = useServerCredentialAccountScopeBinding(pool ? serverId : null);
    const ownBinding = binding?.accountId === run?.startedByAccountId ? binding : null;
    const { groups } = useQualifiedConnectedAccountTargetPresentations({
        binding: ownBinding, targets: noTargets, readAccounts: Boolean(pool && ownBinding), allowProfileFetch,
    });
    if (!pool) return undefined;
    return groups.find(group => sameQualifiedConnectedAccountGroupRef(group.ref, pool))?.displayName ?? undefined;
}
