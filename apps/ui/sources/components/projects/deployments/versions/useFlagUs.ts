import * as React from 'react';

import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { FlagUs } from './CrowdFaces';

const MOST_FACES = 3;

/** Who "only us" is: the people the Project belongs to, this person first. Undefined while they are read, null when that can't be said. */
export function useFlagUs(lifetime: ServerAccountScopeLifetime, projectSourceId: string, enabled: boolean): FlagUs | null | undefined {
    const { scope } = lifetime;
    const { source, status } = useProjectSource(enabled ? lifetime : null, projectSourceId);
    const read = source?.source ?? null;
    const principals = React.useMemo(() => read ? [read.owner, ...read.audience.map((grant) => grant.principal)] : [], [read]);
    const teams = principals.flatMap((principal) => principal.kind === 'team' ? [principal.teamId] : []);
    const teamId = teams[0] ?? null;
    const address = React.useMemo(() => teamId ? { serverId: scope.serverId, teamId } : null, [scope.serverId, teamId]);
    const roster = useTeamMembersRoster({ scope, address, filter: 'all', enabled: enabled && address !== null });
    const accountIds = React.useMemo(() => principals.flatMap((principal) => principal.kind === 'account' ? [principal.accountId] : []), [principals]);
    const profiles = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: enabled && accountIds.length > 0, accountLifetime: lifetime });
    const reading = read ? (address !== null && roster.rows.length === 0 && roster.status === 'loading') || (accountIds.length > 0 && profiles.status === 'loading') : status === 'initial' || status === 'loading';
    return React.useMemo(() => {
        if (reading) return undefined;
        const everybody = new Map<string, FlagUs['people'][number]>();
        for (const accountId of accountIds) {
            const actor = profiles.accounts.get(accountId);
            const view = actor ? resolveAccountActorPresentation(actor, scope) : null;
            everybody.set(accountId, { id: accountId, name: view?.name ?? null, avatarUrl: view?.avatar.imageUrl ?? null });
        }
        for (const { accountId, account } of roster.rows) {
            const { name, avatar } = resolveAccountActorPresentation({ v: 1, serverId: scope.serverId, accountId, profile: account }, scope);
            everybody.set(accountId, { id: accountId, name, avatarUrl: avatar.imageUrl ?? null });
        }
        if (everybody.size === 0) return null;
        const people = [...everybody.values()].sort((a, b) => Number(b.id === scope.accountId) - Number(a.id === scope.accountId));
        const all = teams.length <= 1 && (address === null || !roster.hasMore) && principals.every(({ kind }) => kind === 'account' || kind === 'team');
        return { people: people.slice(0, MOST_FACES), more: all && people.length > MOST_FACES ? people.length - MOST_FACES : null };
    }, [reading, accountIds, profiles.accounts, roster.rows, roster.hasMore, scope, teams.length, address, principals]);
}
