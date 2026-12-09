import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { getUserProfiles } from '@/sync/api/social/apiFriends';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createScopedBatchResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

type Profile = AccountDisplayProfileV1 | null;
const profiles = createScopedBatchResolutionSingleFlight<Profile>();

const admitted = new WeakMap<ServerAccountScopeLifetime, Map<string, AccountDisplayProfileV1>>();

export function getAdmittedAccountProfile(lifetime: ServerAccountScopeLifetime, id: string): AccountDisplayProfileV1 | undefined {
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    return lifetime.isCurrent() && owner.isCurrent() ? admitted.get(owner)?.get(id) : undefined;
}

/** Exact Account display facts outlive viewport borrowers. Current roster/store facts still take precedence. */
export async function readAccountProfiles(lifetime: ServerAccountScopeLifetime, ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, Profile>> {
    signal.throwIfAborted();
    if (!lifetime.isCurrent()) return new Map();
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    const held = new Map<string, Profile>();
    const missing = ids.filter(id => {
        const profile = admitted.get(owner)?.get(id);
        if (!profile) return true;
        held.set(id, profile);
        return false;
    });
    if (missing.length === 0) return held;

    const incoming = await profiles.run('people', missing, async (ids, signal) =>
        await runWithServerRequestAuthorityForServerAccountScope({ scope: lifetime.scope,
            activeRequest: async () => { throw new Error('People profiles require captured Home credentials'); },
        }, async authority => {
            const users = await getUserProfiles({ token: authority.context.token }, [...ids], { retry: 'none',
                request: (path, init, options) => authority.request(path, { ...init, signal }, { retry: options?.retry }),
            });
            const byId = new Map(users.map(user => [user.id, user]));
            return new Map(ids.map(id => {
                const user = byId.get(id);
                return [id, user ? { name: user.name ?? null, firstName: user.firstName,
                    lastName: user.lastName, username: user.username, avatarUrl: user.avatar?.url ?? null } : null] as const;
            }));
        }), { scope: owner, signal });
    if (!lifetime.isCurrent() || !owner.isCurrent()) return new Map();
    let cache = admitted.get(owner);
    if (!cache) {
        cache = new Map();
        admitted.set(owner, cache);
        owner.onRetire(() => { admitted.delete(owner); });
    }
    for (const [id, profile] of incoming) {
        // An omitted profile can become readable later. It is not a retained grant or a negative cache.
        if (profile) cache.set(id, profile);
        held.set(id, profile);
    }
    return held;
}
