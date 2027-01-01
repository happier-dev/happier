import type { PortableCrewOmittedRoleRowV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import type { DraftSource } from '@/components/profiles/draftSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { peekTempData, storeTempData } from '@/utils/sessions/tempDataStore';

import { crewRoute, newCrewRoute } from './crewCollectionRoutes';
import { readCrewDraftAccount, type PreparedPortableCrewDraft } from './preparePortableCrewDraft';

/** The Session a draft or a just updated Crew came from, for the page it opens; nothing stores it. */
export type CrewSourceSession = Readonly<{ sessionId: string; name: string }>;

export type CrewDraftPortability = Readonly<{
    removed: readonly PortableStartOmissionV1[];
    omittedRoleRows: readonly PortableCrewOmittedRoleRowV1[];
}>;

type CrewDraftSeed = Readonly<{
    kind: 'crew-draft';
    crew: CrewArtifactV1;
    madeFrom?: DraftSource;
    portability?: CrewDraftPortability;
    lifetime: ServerAccountScopeLifetime;
}> & Partial<Pick<PreparedPortableCrewDraft, 'save' | 'roles' | 'presets' | 'storeCopy' | 'readSavedDestination'>>;

/** What the Crew editor reads of an unsaved draft. */
export type OpenedCrewDraft = Omit<CrewDraftSeed, 'kind' | 'lifetime'>;

export function createCrewDraftSeed(draft: CrewArtifactV1 | PreparedPortableCrewDraft, madeFrom?: DraftSource, portability?: CrewDraftPortability): OpenedCrewDraft {
    return { ...('crew' in draft ? draft : { crew: draft }), madeFrom, portability };
}

/** Hands an unsaved copy to the ordinary Crew editor for the source Home. Its address names the Session, for a reload. */
export function useOpenCrewDraft() {
    const router = useRouter();
    return useEventCallback((draft: CrewArtifactV1 | PreparedPortableCrewDraft, scope: ServerAccountScope, fromSession?: CrewSourceSession, portability?: CrewDraftPortability): boolean => {
        const lifetime = readCrewDraftAccount(scope);
        if (!lifetime) return false;
        const crewDraftId = storeTempData({ kind: 'crew-draft', ...createCrewDraftSeed(draft, fromSession, portability), lifetime } satisfies CrewDraftSeed);
        router.push({ pathname: newCrewRoute(), params: { crewDraftId, serverId: lifetime.scope.serverId,
            ...(fromSession ? { fromSession: fromSession.sessionId } : {}) } } as Href);
        return true;
    });
}

/** Route IDs are opaque and carry no authority to open a different Account's draft. */
export function readCrewDraft(crewDraftId: string, scope: ServerAccountScope): OpenedCrewDraft | null {
    const seed = peekTempData<CrewDraftSeed>(crewDraftId);
    return seed?.kind === 'crew-draft' && seed.lifetime.isCurrent() && areServerAccountScopesEqual(seed.lifetime.scope, scope)
        ? seed : null;
}

type CrewUpdateSeed = Readonly<{ kind: 'crew-update'; fromSession: CrewSourceSession; lifetime: ServerAccountScopeLifetime }>;

/** Opens a Crew right after a Session updated it; its page names that Session once. */
export function useOpenUpdatedCrew() {
    const router = useRouter();
    return useEventCallback((crewId: string, scope: ServerAccountScope, fromSession: CrewSourceSession) => {
        const lifetime = readCrewDraftAccount(scope);
        router.push({ pathname: crewRoute(crewId), params: { serverId: scope.serverId,
            ...(lifetime ? { crewUpdateId: storeTempData({ kind: 'crew-update', fromSession, lifetime } satisfies CrewUpdateSeed) } : {}) } } as Href);
    });
}

export function readCrewUpdateSource(crewUpdateId: string, scope: ServerAccountScope): CrewSourceSession | null {
    const seed = peekTempData<CrewUpdateSeed>(crewUpdateId);
    return seed?.kind === 'crew-update' && seed.lifetime.isCurrent() && areServerAccountScopesEqual(seed.lifetime.scope, scope)
        ? seed.fromSession : null;
}
