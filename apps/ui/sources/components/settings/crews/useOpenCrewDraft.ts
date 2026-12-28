import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { peekTempData, storeTempData } from '@/utils/sessions/tempDataStore';

import { newCrewRoute } from './crewCollectionRoutes';
import { readCrewDraftAccount, type PreparedPortableCrewDraft } from './preparePortableCrewDraft';

type CrewDraftSeed = Readonly<{
    kind: 'crew-draft';
    crew: CrewArtifactV1;
    lifetime: ServerAccountScopeLifetime;
}> & Partial<Pick<PreparedPortableCrewDraft, 'save' | 'roles' | 'presets' | 'storeCopy' | 'readSavedDestination'>>;

/** Hands an unsaved copy to the ordinary Crew editor for the source Home. */
export function useOpenCrewDraft() {
    const router = useRouter();
    return useEventCallback((draft: CrewArtifactV1 | PreparedPortableCrewDraft, scope: ServerAccountScope): boolean => {
        const lifetime = readCrewDraftAccount(scope);
        if (!lifetime) return false;
        const seed = 'crew' in draft ? draft : { crew: draft };
        const crewDraftId = storeTempData({ kind: 'crew-draft', ...seed, lifetime } satisfies CrewDraftSeed);
        router.push({ pathname: newCrewRoute(), params: { crewDraftId, serverId: lifetime.scope.serverId } } as Href);
        return true;
    });
}

/** Route IDs are opaque and carry no authority to open a different Account's draft. */
export function readCrewDraft(crewDraftId: string, scope: ServerAccountScope): Omit<CrewDraftSeed, 'kind' | 'lifetime'> | null {
    const seed = peekTempData<CrewDraftSeed>(crewDraftId);
    return seed?.kind === 'crew-draft' && seed.lifetime.isCurrent() && areServerAccountScopesEqual(seed.lifetime.scope, scope)
        ? seed : null;
}
