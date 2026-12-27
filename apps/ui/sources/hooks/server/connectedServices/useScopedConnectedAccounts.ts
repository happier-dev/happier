import * as React from 'react';
import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type Accounts = AccountProfile['connectedAccountsV4'];
type Result = Readonly<{ key: string; accounts: Accounts; status: 'loading' | 'ready' | 'failed'; errorCode?: string }>;
const EMPTY: Accounts = [];

/** A picker-open read of the selected Home's own Account, through its captured profile owner. */
export function useScopedConnectedAccounts(scope: ServerAccountScope | null, enabled: boolean) {
    const [result, setResult] = React.useState<Result>({ key: '', accounts: EMPTY, status: 'loading' });
    const readRef = React.useRef<{ key: string; promise: Promise<Result> } | null>(null);
    const serverId = enabled ? scope?.serverId : undefined;
    const accountId = enabled ? scope?.accountId : undefined;
    const key = serverId && accountId ? JSON.stringify([serverId, accountId]) : '';
    const startRead = React.useCallback((refresh = false): Promise<Result> => {
        if (!serverId || !accountId) return Promise.resolve({ key, accounts: EMPTY, status: 'loading' });
        const current = readRef.current;
        if (!refresh && current?.key === key) return current.promise;
        setResult({ key, accounts: EMPTY, status: 'loading' });
        const promise = (async (): Promise<Result> => {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const { readConnectedMetadataProfileInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
            const account = await captureLazyActionAccountContext(serverId, undefined, undefined, { serverId, accountId });
            try {
                const profile = await readConnectedMetadataProfileInContext(account);
                return { key, accounts: profile.connectedAccountsV4 ?? EMPTY, status: 'ready' };
            } finally { account.dispose(); }
        })().catch((error: unknown): Result => ({ key, accounts: EMPTY, status: 'failed',
            errorCode: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                ? error.code : 'profile_unavailable' })).then(next => {
            if (readRef.current?.promise === promise) setResult(next);
            return next;
        });
        readRef.current = { key, promise };
        return promise;
    }, [accountId, key, serverId]);
    React.useEffect(() => { void startRead(); }, [startRead]);
    const read = React.useCallback(async () => {
        const promise = startRead();
        const next = await promise;
        // Deliver the failure to the child before its Retry starts another profile read.
        if (next.status === 'failed' && readRef.current?.promise === promise) readRef.current = null;
        return next;
    }, [startRead]);
    const retryRead = React.useCallback(() => { void startRead(true); }, [startRead]);
    return { ...(result.key === key ? result : { key, accounts: EMPTY, status: 'loading' as const }), read, retry: retryRead };
}
