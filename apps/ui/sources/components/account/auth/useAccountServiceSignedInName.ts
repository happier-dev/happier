import * as React from 'react';

import {
    accountDirectoryCredentialStorage,
    subscribeAccountDirectoryCredentialMutations,
} from '@/auth/accountDirectory/accountDirectoryCredentialStorage';
import { useAccountServiceDisplayName } from '@/components/account/auth/accountServiceDisplayName';
import { readTokenAccountId } from '@/utils/auth/parseToken';

export type AccountServiceSignIn = Readonly<{
    /** How the app names the selected sign-in service, or null when it has no name to offer. */
    serviceName: string | null;
    /** The persistence owner's settled result; null until this exact endpoint has been read. */
    credentialReadKind: Awaited<ReturnType<typeof accountDirectoryCredentialStorage.read>>['kind'] | null;
    /** Whether this device holds a sign-in; null while unread or storage cannot answer. */
    signedIn: boolean | null;
    /** The subject named by the stored sign-in, when it can be read. */
    subjectId: string | null;
}>;

/**
 * An account service's name and whether this device holds a sign-in for it, for an exact service
 * endpoint (the one a Home's sign-in policy names). It reads this device's storage only, never the
 * network, and re-reads when a stored sign-in is written or removed, or when `rereadKey` changes. It
 * states a stored sign-in, not a verified one.
 */
export function useStoredAccountServiceSignIn(
    endpoint: Readonly<{ url: string; serverIdentityId?: string | null; displayName?: string | null }>,
    rereadKey: number = 0,
): AccountServiceSignIn {
    const serverIdentityId = endpoint.serverIdentityId?.trim() || null;
    const serviceName = useAccountServiceDisplayName({
        url: endpoint.url,
        serverIdentityId,
        savedName: endpoint.displayName,
    });
    const [read, setRead] = React.useState<Readonly<{
        key: string;
        kind: NonNullable<AccountServiceSignIn['credentialReadKind']>;
        subjectId: string | null;
    }> | null>(null);
    const key = `${endpoint.url}|${serverIdentityId ?? ''}`;
    const [mutationGeneration, setMutationGeneration] = React.useState(0);
    React.useEffect(() => subscribeAccountDirectoryCredentialMutations(
        () => setMutationGeneration((generation) => generation + 1),
    ), []);
    React.useEffect(() => {
        if (!serverIdentityId) return;
        let cancelled = false;
        void accountDirectoryCredentialStorage.read({ endpoint: endpoint.url, serverIdentityId })
            .then((result) => {
                if (!cancelled) setRead({ key, kind: result.kind,
                    subjectId: result.kind === 'valid' ? readTokenAccountId(result.value) ?? null : null });
            });
        return () => {
            cancelled = true;
        };
    }, [endpoint.url, key, mutationGeneration, rereadKey, serverIdentityId]);
    const credentialReadKind = read?.key === key ? read.kind : null;
    const signedIn = credentialReadKind === 'valid' ? true : credentialReadKind === 'absent' ? false : null;
    const subjectId = read?.key === key ? read.subjectId : null;
    return React.useMemo(() => ({ serviceName, signedIn, credentialReadKind, subjectId }), [serviceName, signedIn, credentialReadKind, subjectId]);
}

