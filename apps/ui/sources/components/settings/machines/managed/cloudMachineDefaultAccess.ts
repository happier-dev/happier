import * as React from 'react';
import { ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1, CloudMachineDefaultAccessV1Schema, type MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/** Reads or saves what this Account chose for its new cloud Machines; `null` when the Home doesn't offer the choice. */
export async function requestCloudMachineDefaultAccess(account: ServerAccountScopeLifetime, signal: AbortSignal,
    next?: MachineAccessClassV1): Promise<MachineAccessClassV1 | null> {
    return await runWithServerRequestAuthorityForServerAccountScope({
        scope: account.scope, signal, activeRequest: serverFetch,
    }, async authority => {
        if (signal.aborted || !account.isCurrent()) return null;
        const response = await authority.request(ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1,
            next === undefined ? { method: 'GET', signal } : {
                method: 'PUT',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cloudMachineDefaultAccess: next }),
            }, { retry: 'none' });
        if (next === undefined && (response.status === 404 || response.status === 403)) return null;
        if (!response.ok) throw new Error('Cloud Machine default request failed');
        return CloudMachineDefaultAccessV1Schema.parse(await response.json()).cloudMachineDefaultAccess;
    });
}

/** Whether this Account chose Restricted. Nothing is read without an account; an unread choice counts as not chosen. */
export function useChoseRestrictedCloudMachines(account: ServerAccountScopeLifetime | null): boolean {
    const [restrictedFor, setRestrictedFor] = React.useState<ServerAccountScopeLifetime | null>(null);
    React.useEffect(() => {
        if (!account) return;
        const abort = new AbortController();
        requestCloudMachineDefaultAccess(account, abort.signal).then(choice => {
            if (!abort.signal.aborted) setRestrictedFor(choice === 'restricted' ? account : null);
        }, () => { /* The sentence without the choice stays true. */ });
        return () => abort.abort();
    }, [account]);
    return account !== null && restrictedFor === account;
}
