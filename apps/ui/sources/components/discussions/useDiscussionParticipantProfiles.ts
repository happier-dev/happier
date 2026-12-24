import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getAdmittedAccountProfile, readAccountProfiles } from '@/components/account/readAccountProfiles';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';

/** Safe display facts alongside the admitted roster, never another people inventory or grant owner. */
export function useDiscussionParticipantProfiles(input: Readonly<{
    scope: ServerAccountScope;
    roster: DiscussionParticipantRoster | null;
    /** Complete scoped profiles already admitted by the Discussion summary owner. */
    participantAccounts?: readonly SessionMessageAccountActorV1[];
    /** People the roster doesn't name: a New Discussion's chosen people, or somebody mentioned who reads it through a Team. */
    accountIds?: readonly string[];
    enabled: boolean;
    accountLifetime: ServerAccountScopeLifetime | null;
}>): Readonly<{ owner: TranscriptAccountActor | null; accounts: ReadonlyMap<string, TranscriptAccountActor>;
    status: 'loading' | 'ready' | 'unavailable' }> {
    const { scope, roster, enabled, accountLifetime } = input;
    const subscribe = React.useCallback((notify: () => void) => {
        const retirement = accountLifetime?.onRetire(notify);
        return () => retirement?.dispose();
    }, [accountLifetime]);
    const isCurrent = React.useSyncExternalStore(subscribe,
        () => accountLifetime?.isCurrent() === true && areServerAccountScopesEqual(accountLifetime.scope, scope),
        () => false);
    const viewerProfile = useShareViewerProfile(scope);
    const accountIds = React.useMemo(() => [...new Set([
        ...(roster ? [roster.ownerAccountId, ...roster.grants.flatMap(grant =>
            grant.principal.kind === 'account' ? [grant.principal.accountId] : [])] : []),
        ...(input.accountIds ?? []),
    ])].sort(), [roster, input.accountIds]);
    const accountIdsKey = React.useMemo(() => JSON.stringify(accountIds), [accountIds]);
    const profileSubscriptionScope = React.useMemo(
        () => ({ profileScope: true as const, users: accountIds }),
        [accountIds],
    );
    const cachedProfiles = useStorage(useShallow(state => areServerAccountScopesEqual(state.profileScope, scope)
        ? accountIds.map(id => state.users[id]) : []), profileSubscriptionScope);
    const admittedAccounts = React.useMemo(() => {
        const actors = new Map<string, SessionMessageAccountActorV1>();
        for (const [index, profile] of cachedProfiles.entries()) {
            if (profile === undefined) continue;
            actors.set(accountIds[index]!, { v: 1, accountId: accountIds[index]!, profile: profile ? {
                name: profile.name ?? null, firstName: profile.firstName, lastName: profile.lastName,
                username: profile.username, avatarUrl: profile.avatar?.url ?? null,
            } : null });
        }
        for (const actor of input.participantAccounts ?? []) actors.set(actor.accountId, actor);
        // The demanded roster is the current relationship owner. Its explicit
        // accessibility beats a retained summary/profile for the same Account.
        for (const actor of roster?.accountActors ?? []) actors.set(actor.accountId, actor);
        return actors;
        // The sorted id key is the complete cache-selection input.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cachedProfiles, accountIdsKey, input.participantAccounts, roster?.accountActors]);
    const missingIdsKey = JSON.stringify(accountIds.filter(id => !admittedAccounts.has(id)));
    const key = serverAccountScopedResourceKey(scope, roster?.discussionId ?? '', accountIdsKey);
    const [resolved, setResolved] = React.useState<Readonly<{
        key: string; missingIdsKey: string; lifetime: ServerAccountScopeLifetime; profiles: ReadonlyMap<string, AccountDisplayProfileV1 | null>;
        status: 'ready' | 'unavailable';
    }> | null>(null);

    React.useEffect(() => {
        if (!enabled || !isCurrent || !accountLifetime || missingIdsKey === '[]') return;
        const abort = new AbortController();
        const retirement = accountLifetime.onRetire(() => abort.abort());
        const ids: string[] = JSON.parse(missingIdsKey);
        void readAccountProfiles(accountLifetime, ids, abort.signal).then(profiles => {
            if (!abort.signal.aborted && accountLifetime.isCurrent()) setResolved({ key, missingIdsKey, lifetime: accountLifetime, profiles, status: 'ready' });
        }).catch(() => {
            // Failure settles presentation without inventing former members or erasing admitted names.
            if (!abort.signal.aborted && accountLifetime.isCurrent()) setResolved({ key, missingIdsKey, lifetime: accountLifetime, profiles: new Map(), status: 'unavailable' });
        });
        return () => { retirement.dispose(); abort.abort(); };
    }, [missingIdsKey, enabled, key, scope.serverId, scope.accountId, accountLifetime, isCurrent]);

    return React.useMemo(() => {
        const accounts = new Map<string, TranscriptAccountActor>();
        if (!isCurrent) return { owner: null, accounts, status: 'unavailable' as const };
        for (const grant of roster?.grants ?? []) {
            if (grant.principal.kind !== 'account') continue;
            accounts.set(grant.principal.accountId, { v: 1, serverId: scope.serverId, accountId: grant.principal.accountId,
                profile: { name: grant.display.name, username: grant.display.username ?? null,
                    firstName: null, lastName: null, avatarUrl: null } });
        }
        if (enabled && accountLifetime) for (const accountId of accountIds) {
            if (admittedAccounts.has(accountId)) continue;
            const profile = getAdmittedAccountProfile(accountLifetime, accountId);
            if (profile) accounts.set(accountId, { v: 1, serverId: scope.serverId, accountId, profile });
        }
        if (resolved?.key === key && resolved.lifetime === accountLifetime) for (const [accountId, profile] of resolved.profiles) {
            accounts.set(accountId, { v: 1, serverId: scope.serverId, accountId, profile });
        }
        // Canonical current observations beat earlier fallback reads, including
        // explicit null profiles that withdraw a previously displayed face/name.
        for (const actor of admittedAccounts.values()) accounts.set(actor.accountId, { ...actor, serverId: scope.serverId });
        // A default/unnamed loading profile must not erase an acknowledged Home name.
        if (roster && viewerProfile && formatAccountDisplayName(viewerProfile)
            && (roster.ownerAccountId === scope.accountId || accounts.has(scope.accountId))) {
            accounts.set(scope.accountId, { ...accounts.get(scope.accountId), v: 1, serverId: scope.serverId,
                accountId: scope.accountId, profile: viewerProfile });
        }
        const status = missingIdsKey === '[]' ? 'ready'
            : resolved?.key === key && resolved.missingIdsKey === missingIdsKey && resolved.lifetime === accountLifetime ? resolved.status : 'loading';
        return { owner: roster ? accounts.get(roster.ownerAccountId) ?? null : null, accounts, status };
    }, [admittedAccounts, accountIds, enabled, key, resolved, roster, scope.serverId, scope.accountId, viewerProfile, accountLifetime, isCurrent, missingIdsKey]);
}
