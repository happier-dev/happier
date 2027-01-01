import { projectPortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { prepareCrewUpdateV1, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { CrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { preparePortableCrewDraft, type PreparedPortableCrewDraft } from '@/components/settings/crews/preparePortableCrewDraft';
import type { CrewDraftPortability } from '@/components/settings/crews/useOpenCrewDraft';
import { readCrewPublicationSources } from '@/components/store/publish/readCrewPublicationSources';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionGivenTitle } from '@/utils/sessions/sessionUtils';

import { projectSessionCrewDraft } from './projectSessionCrewDraft';

type OpenedCrew = Pick<Extract<Awaited<ReturnType<CrewEditorActions['get']>>, { ok: true }>['value'], 'crew' | 'revision'>;

/** The Crew a Session's list came from, also after the list was edited there. */
export function readSessionCrewOrigin(roles: SessionRolesV1 | null) {
    const source = roles?.crew?.source;
    return source?.kind === 'session_edit' ? source.crew : source?.kind === 'crew' ? source : undefined;
}

/** The title a Session was given, or null: its first message never names a Crew. */
export function readSessionCrewTitle(session: Session | null, roles: SessionRolesV1 | null): string | null {
    return roles?.startedCrewRow?.title ?? (session ? readSessionGivenTitle(session) : null);
}

/**
 * The unsaved Crew a Session becomes. The menu and the Session's Work open it, and its editor makes it again after a
 * reload. Edits to a list that came from a Crew go on top of `opened`, the newest saved version of that Crew.
 */
export async function prepareSessionCrewDraft({ session, roles, title, opened, scope, signal }: Readonly<{
    session: ExistingSessionAuthoringSnapshotSession | null;
    roles: SessionRolesV1 | null;
    title: string | null;
    opened: OpenedCrew | null;
    scope: ServerAccountScope;
    signal: AbortSignal;
}>): Promise<Readonly<{ draft: CrewArtifactV1 | PreparedPortableCrewDraft; portability?: CrewDraftPortability }> | null> {
    const roster = roles?.crew;
    const crew = opened && roster ? prepareCrewUpdateV1({ roster, crew: opened.crew, revision: opened.revision }).crew
        : projectSessionCrewDraft({ title, roles, session });
    if (readSessionCrewOrigin(roles)) return { draft: crew };
    return await prepareUnsavedCrewCopy(crew, scope, signal);
}

/** An unsaved Crew without what only its author's computer and accounts have, and which of that it left. */
export async function prepareUnsavedCrewCopy(crew: CrewArtifactV1, scope: ServerAccountScope, signal: AbortSignal):
    Promise<Readonly<{ draft: PreparedPortableCrewDraft; portability: CrewDraftPortability }> | null> {
    const { copy, removed, omittedRoleRows } = await projectPortableCrewV1(crew, readCrewPublicationSources(scope, signal));
    if (signal.aborted) return null;
    return { draft: await preparePortableCrewDraft(copy, scope), portability: { removed, omittedRoleRows } };
}
