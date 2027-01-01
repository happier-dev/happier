import * as React from 'react';

import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useOptionalDetailsRegionTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { usePaneRegion } from '@/components/appShell/panes/paneRegionContext';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';

import { createArtifactDetailsTab, type ArtifactDetailsResource } from './artifactDetailsTab';
import { artifactViewRoute } from './artifactViewRoute';

/**
 * Opens an Artifact named in a conversation: beside it where this Session's side pane stands, else as its own page (a
 * phone, a conversation shown inside another page). False: there is nowhere to go.
 */
export function useArtifactOpener(input: Readonly<{ sessionId: string; serverId: string | null; navigate: ((href: string) => void) | null }>) {
    const { serverId, navigate } = input;
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(input.sessionId, serverId));
    const openInScope = useOptionalDetailsRegionTabOpener();
    const beside = useDetailsPaneAvailable();
    const inPage = usePaneRegion() === 'main';
    return React.useCallback((target: Omit<ArtifactDetailsResource, 'kind'>, title?: string): boolean => {
        if (beside && inPage && openInScope?.(scopeId, createArtifactDetailsTab(target, title), undefined, 'heldScopeOnly')) return true;
        navigate?.(artifactViewRoute(target.artifactId, { serverId: serverId ?? undefined, bodyVersion: target.bodyVersion, filePosition: target.filePosition }));
        return navigate !== null;
    }, [beside, inPage, navigate, openInScope, scopeId, serverId]);
}
