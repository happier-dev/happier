import { teamAddressKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';

import type { TeamsDirectoryRow } from '../teamsDirectoryViewState';
import { createHappierCollectionVisitMemory, resolveHappierCollectionInitialKey } from '@happier-dev/plugin-ui/presentation';

const TEAMS_ROOT_SEGMENTS = ['settings', 'teams'] as const;

/** The addressed Team may be readable to a Home administrator without membership.
 * Keep that observed identity alongside the member directory, not a false empty
 * list. This does not turn a member page sequence into an administered directory.
 */
export function resolveTeamsCollectionRows(rows: readonly TeamsDirectoryRow[], selected: TeamsDirectoryRow | null) {
    if (!selected || selected.team.archivedAt !== null || rows.some((row) => teamAddressKey(row.address) === teamAddressKey(selected.address))) {
        return { rows, supplemented: false };
    }
    return { rows: [...rows, selected], supplemented: true };
}

/**
 * The Team a Teams-collection pathname is about (`/settings/teams/<serverId>/<teamId>/…`), so the
 * rail can show it selected on every destination of that Team. `null` on the index and `new`.
 */
export function resolveSelectedTeamAddress(pathname: string): TeamAddress | null {
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    if (segments[0] !== TEAMS_ROOT_SEGMENTS[0] || segments[1] !== TEAMS_ROOT_SEGMENTS[1]) return null;
    const serverId = segments[2];
    const teamId = segments[3];
    if (!serverId || !teamId || serverId === 'new') return null;
    try {
        return { serverId: decodeURIComponent(serverId), teamId: decodeURIComponent(teamId) };
    } catch {
        return null;
    }
}

/**
 * The member a Teams-collection pathname is about (`…/<teamId>/members/<membershipId>`), so the
 * Members rail can stand beside the open person. The roster selects the collection with no person;
 * `null` on the add page and
 * everywhere else in the Team.
 */
export function resolveSelectedTeamMember(
    pathname: string,
): Readonly<{ address: TeamAddress; membershipId: string | null }> | null {
    const address = resolveSelectedTeamAddress(pathname);
    if (!address) return null;
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    const membershipId = segments[5];
    if (segments[4] !== 'members') return null;
    if (segments.length === 5) return { address, membershipId: null };
    if (!membershipId || membershipId === 'add' || segments.length !== 6) return null;
    try {
        return { address, membershipId: decodeURIComponent(membershipId) };
    } catch {
        return null;
    }
}

/**
 * Where a wide Teams collection lands when its route names no Team: the Team opened last, while it
 * is still listed, else the first Team. A Team is its Home and id together; the same id on another
 * Home is another Team.
 */
export function resolveTeamsCollectionLanding(
    rows: readonly TeamsDirectoryRow[],
    lastVisited: TeamAddress | null,
): TeamAddress | null {
    const landingKey = resolveHappierCollectionInitialKey({
        keys: rows.map((row) => teamAddressKey(row.address)),
        lastVisited: lastVisited ? teamAddressKey(lastVisited) : null,
    });
    return rows.find((row) => teamAddressKey(row.address) === landingKey)?.address ?? null;
}

/**
 * The Team opened last in the Teams collection during this app session. Session memory only: a
 * navigation convenience, not a preference, so it is neither persisted nor synced.
 */
const teamVisits = createHappierCollectionVisitMemory<TeamAddress>();

export const recordTeamsCollectionVisit = teamVisits.record;
export const readLastVisitedTeamsCollectionTeam = teamVisits.read;

/** A person opened in a Team's Members collection: one Team's person, never carried to another Team. */
export type TeamMembersCollectionVisit = Readonly<{ address: TeamAddress; membershipId: string }>;

const teamMemberVisits = createHappierCollectionVisitMemory<TeamMembersCollectionVisit>();

export const recordTeamMembersCollectionVisit = teamMemberVisits.record;
export const teamMembersCollectionVisitKey = (visit: TeamMembersCollectionVisit) => `${teamAddressKey(visit.address)}\u0000${visit.membershipId}`;

/**
 * Where a wide Members collection lands when its route names no person: the same "always selected" policy as the
 * Teams collection (the person opened last in this Team while still listed, else the first), decided from the rows
 * the roster already holds, so the landing is known on the first paint.
 */
export function resolveTeamMembersCollectionLanding(
    membershipIds: readonly string[],
    address: TeamAddress,
): string | null {
    const lastVisited = teamMemberVisits.read();
    return resolveHappierCollectionInitialKey({
        keys: membershipIds,
        lastVisited: lastVisited && teamAddressKey(lastVisited.address) === teamAddressKey(address) ? lastVisited.membershipId : null,
    });
}
