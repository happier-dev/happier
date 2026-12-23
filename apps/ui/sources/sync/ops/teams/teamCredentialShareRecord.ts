import type { TeamCredentialShareRecordHost } from '@happier-dev/protocol/actions/executor/teamCredentialShare';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { createTeamCredentialShareStoreV1, readTeamCredentialShareStateV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1,
    type TeamCredentialShareStateV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import type { TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import { resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { createAccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

/** The App carries the Action out itself, so it can always record it or say why not. */
type AppShareRecordHost = Exclude<TeamCredentialShareRecordHost, Readonly<{ mode: 'no_record' }>>;
type Account = Pick<Awaited<ReturnType<typeof captureActionAccountTransport>>, 'accountLifetime' | 'credentials' | 'request'>;

/** The person's own record of shared accounts, for the captured Home and Account only. */
export async function openTeamCredentialShareRecord(account: Account, signal?: AbortSignal): Promise<AppShareRecordHost> {
    const { credentials, accountLifetime } = account;
    const request: Account['request'] = (path, init, options) => account.request(path, { ...init, signal }, options);
    try {
        const storage = await resolveAccountStorageContext(credentials, { request, usage: 'identity', acceptsRotatedContentRoot: true });
        if (storage.mode === 'plain') return { mode: 'plain' };
    } catch (error) {
        if (classifyAccountStorageReadFailure(error, signal) === 'encryption-material-unavailable') return { mode: 'needs_key' };
        throw error;
    }
    return { mode: 'e2ee', accountId: accountLifetime.scope.accountId, store: createTeamCredentialShareStoreV1(createAccountKvJsonTransport({
        credentials, key: TEAM_CREDENTIAL_SHARES_KV_KEY_V1, request, shouldContinue: () => !signal?.aborted && accountLifetime.isCurrent() })) };
}

async function withRecord<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    use: (host: AppShareRecordHost, account: Account) => Promise<T>): Promise<T> {
    const account = await captureActionAccountTransport(scope, signal);
    try { return await use(await openTeamCredentialShareRecord(account, signal), account); }
    finally { account.dispose(); }
}

export type TeamCredentialShareAvailability = Readonly<{ kind: 'unavailable' | 'needs_key' | 'ready' }>;

/** Whether this device can share at all, before any share exists. */
export async function readTeamCredentialShareAvailability(scope: ServerAccountScope, signal?: AbortSignal): Promise<TeamCredentialShareAvailability> {
    try {
        return await withRecord(scope, signal, async host => {
            if (host.mode === 'e2ee') await host.store.read();
            return { kind: host.mode === 'needs_key' ? 'needs_key' : 'ready' };
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        return { kind: 'unavailable' };
    }
}

export type TeamCredentialShareState = TeamCredentialShareStateV1 | Readonly<{ kind: 'unavailable' | 'needs_key' }>;

/** The state of the person's own shares, keyed by share id. */
export async function readTeamCredentialShareStates(scope: ServerAccountScope, resources: readonly TeamCredentialResourceSummaryV1[],
    signal?: AbortSignal): Promise<ReadonlyMap<string, TeamCredentialShareState>> {
    const own = resources.filter(resource => resource.custodianAccountId === scope.accountId);
    const all = (state: TeamCredentialShareState) => new Map(own.map(resource => [resource.id, state]));
    if (!own.length) return new Map();
    try {
        return await withRecord(scope, signal, async (host, account) => {
            if (host.mode === 'needs_key') return all({ kind: 'needs_key' });
            if (host.mode === 'plain') return all({ kind: 'shared', recorded: null });
            const document = await host.store.read();
            const pools = own.some(resource => resource.source?.kind === 'connected_pool')
                ? AccountProfileSchema.parse(await (await account.request('/v1/account/profile', { signal })).json()).connectedAccountGroupsV4 : [];
            return new Map(own.map(resource => {
                const target = resource.source?.kind === 'connected_pool' ? resource.source.target : null;
                const pool = target && pools.find(({ ref }) => ref.groupId === target.groupId
                    && ref.service.pluginId === target.service.pluginId && ref.service.localId === target.service.localId);
                return [resource.id, readTeamCredentialShareStateV1({ document, teamId: resource.teamId, resourceId: resource.id,
                    source: resource.source, routes: resource.deliveryPolicy.preferredAllowedModes,
                    poolAccountIds: pool ? pool.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4).map(member => member.connectedAccountId) : [] })];
            }));
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        return all({ kind: 'unavailable' });
    }
}
