import * as React from 'react';
import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type Accounts = AccountProfile['connectedAccountsV4'];
type Result = Readonly<{ key: string; accounts: Accounts; status: 'loading' | 'ready' | 'failed'; errorCode?: string }>;
const EMPTY: Accounts = [];

/** A picker-open read of the selected Home's own Account, through its captured profile owner. */
export function useScopedConnectedAccounts(scope: ServerAccountScope | null, enabled: boolean) {
    const [retry, setRetry] = React.useState(0);
    const [result, setResult] = React.useState<Result>({ key: '', accounts: EMPTY, status: 'loading' });
    const readRef = React.useRef<{ key: string; promise: Promise<Result> } | null>(null);
    const key = scope && enabled ? JSON.stringify([scope.serverId, scope.accountId, retry]) : null;
    React.useEffect(() => {
        if (!key || !scope) return;
        let current = true;
        setResult({ key, accounts: EMPTY, status: 'loading' });
        if (readRef.current?.key !== key) {
            const promise = (async (): Promise<Result> => {
                const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                const { readConnectedMetadataProfileInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
                try {
                    const profile = await readConnectedMetadataProfileInContext(account);
                    return { key, accounts: profile.connectedAccountsV4 ?? EMPTY, status: 'ready' };
                } finally { account.dispose(); }
            })().catch((error: unknown): Result => ({ key, accounts: EMPTY, status: 'failed',
                errorCode: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : 'profile_unavailable' }));
            readRef.current = { key, promise };
        }
        void readRef.current.promise.then(next => { if (current) setResult(next); });
        return () => { current = false; };
    }, [key, scope?.serverId, scope?.accountId]);
    const retryRead = React.useCallback(() => setRetry(value => value + 1), []);
    return { ...(result.key === key ? result : { key: key ?? '', accounts: EMPTY, status: 'loading' as const }), retry: retryRead };
}
