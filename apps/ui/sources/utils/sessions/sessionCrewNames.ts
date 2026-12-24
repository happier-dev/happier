import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { SessionDisplayNameSource } from '@/sync/domains/state/storage';

import { sessionDisplayTitle } from './sessionDisplayTitle';

/** The saved Crew a Session's roster came from, also once the roster was edited here. */
export function sessionCrewName(roles: Pick<SessionRolesV1, 'crew'> | null): string | undefined {
    const source = roles?.crew?.source;
    return source?.kind === 'crew' ? source.crewName : source?.kind === 'session_edit' ? source.crew?.crewName : undefined;
}

/** How a Session is named among its Crew: by the row it was started as, otherwise by its title. */
export function sessionNameInCrew(session: SessionDisplayNameSource, roles: Pick<SessionRolesV1, 'startedCrewRow'> | null, serverId?: string | null): string {
    return roles?.startedCrewRow?.title ?? sessionDisplayTitle(session, serverId);
}
