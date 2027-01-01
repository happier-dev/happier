import * as React from 'react';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { newCrewFromRunHref } from '@/components/settings/crews/crewCollectionRoutes';
import { newProfileFromRunRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { projectRunCrewDraft, projectRunPresetSetup } from './projectRunSetup';

/** What a finished Run can start again with. Each opens the editor that owns it, unsaved; nothing is written. */
export function useRunUseAgain(content: Parameters<typeof projectRunCrewDraft>[0] | null, scope: ServerAccountScope | null) {
    const router = useRouter();
    return React.useMemo(() => {
        if (!content || !scope) return undefined;
        const runId = content.run.id;
        return {
            onPreset: projectRunPresetSetup(content, scope) ? () => router.push(newProfileFromRunRoute(runId, scope) as Href) : undefined,
            onCrew: projectRunCrewDraft(content, scope.accountId) ? () => router.push(newCrewFromRunHref(runId, scope.serverId)) : undefined,
        };
    }, [content, router, scope]);
}
