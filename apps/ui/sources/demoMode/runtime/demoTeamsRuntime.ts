import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { TeamsListInputV1Schema, teamDirectoryQueryKeyV1 } from '@happier-dev/protocol/teams/projections';
import { normalizeTeamNameV1 } from '@happier-dev/protocol/teams';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { applyTeamProjection, applyTeamsDirectoryPage } from '@/sync/store/teams/teamsSnapshots';
import type { DemoBackend } from './demoBackend';

export function registerDemoTeams(backend: DemoBackend, story: DemoStory) {
    const { summary, members, connections } = story.team;
    const scope = { serverId: story.serverId, accountId: story.profile.id };
    const directory = { v: 1, scope: 'member', archived: 'active' } as const;
    const address = { serverId: scope.serverId, teamId: summary.id };
    applyTeamsDirectoryPage({ scope, queryKey: teamDirectoryQueryKeyV1(directory), items: [summary], observedAt: story.nowMs });
    applyTeamProjection({ scope, address, team: summary, observedAt: story.nowMs });
    const missing = { ok: false as const, errorCode: 'not_found', error: 'not_found' };
    backend.registerAction('teams.list', input => {
        const query = TeamsListInputV1Schema.parse(input);
        const needle = normalizeTeamNameV1(query.query ?? '').toLowerCase();
        const matches = !query.cursor && query.archived === 'active' && query.scope === 'member'
            && summary.name.toLowerCase().includes(needle);
        return { ok: true, result: { items: matches ? [summary] : [], nextCursor: null } };
    });
    backend.registerAction('teams.get', input => {
        const query = getActionSpec('teams.get').inputSchema.parse(input);
        return query.teamId === summary.id ? { ok: true, result: summary } : missing;
    });
    backend.registerAction('teams.members.list', input => {
        const query = getActionSpec('teams.members.list').inputSchema.parse(input);
        if (query.teamId !== summary.id) return missing;
        const search = query.query?.trim().toLowerCase();
        const matches = members.filter(member => {
            if (search && ![member.account.name, member.account.username].some(value => value?.toLowerCase().includes(search))) return false;
            switch (query.filter) {
                case 'owners_admins': return member.role === 'owner' || member.role === 'admin';
                case 'members': return member.role === 'member';
                case 'guests': return member.role === 'guest';
                case 'suspended': return member.status === 'suspended';
                case 'all': return true;
            }
        });
        const cursorIndex = query.cursor ? matches.findIndex(member => member.id === query.cursor) : -1;
        const items = query.cursor && cursorIndex < 0 ? [] : matches.slice(cursorIndex + 1, cursorIndex + 1 + (query.limit ?? matches.length));
        const nextCursor = cursorIndex + 1 + items.length < matches.length ? items.at(-1)?.id ?? null : null;
        return { ok: true, result: { items, nextCursor } };
    });
    backend.registerAction('teams.members.get', input => {
        const query = getActionSpec('teams.members.get').inputSchema.parse(input);
        const member = query.teamId === summary.id && members.find(item => item.id === query.membershipId);
        return member ? { ok: true, result: member } : missing;
    });
    backend.registerAction('teams.identity.connections.list', input => {
        const query = getActionSpec('teams.identity.connections.list').inputSchema.parse(input);
        const admissionModeApplicability = { v: 1, modes: {
            invite_only: { status: 'available' },
            provisioned: { status: 'unavailable', reason: 'directory_source_required' },
            jit: { status: 'unavailable', reason: 'home_policy_unavailable' },
        } } as const;
        return query.teamId === summary.id ? { ok: true, result: { items: connections, eligibleProviders: [], admissionModeApplicability, memberSignInUrl: null } } : missing;
    });
    backend.registerAction('teams.directory.sources.list', input => {
        const query = getActionSpec('teams.directory.sources.list').inputSchema.parse(input);
        return query.teamId === summary.id ? { ok: true, result: { items: [], nextCursor: null } } : missing;
    });
}
