import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { storage } from '@/sync/domains/state/storageStore';

/** The Crew of the newest Session of your own that a Crew started, among the Sessions this device has loaded. */
export function readLastUsedCrewId(sessions: ReturnType<typeof storage.getState>['sessions']): string | null {
    let crewId: string | null = null;
    let newest = -Infinity;
    for (const session of Object.values(sessions)) {
        // Someone else's Session shared with you says nothing about what you used.
        if (!session || session.accessLevel !== undefined || session.createdAt <= newest) continue;
        const roles = readSessionRolesV1(readSessionOwnerMetadataView(session));
        // An agent the lead started carries the same Crew; only the lead's own Session was started as one.
        const source = roles?.startedCrewRow ? undefined : roles?.crew?.source;
        const crew = source?.kind === 'session_edit' ? source.crew : source?.kind === 'crew' ? source : undefined;
        if (!crew) continue;
        crewId = crew.crewId;
        newest = session.createdAt;
    }
    return crewId;
}
