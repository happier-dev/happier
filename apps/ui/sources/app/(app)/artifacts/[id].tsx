import * as React from 'react';
import { Redirect, useLocalSearchParams, type Href } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

import { opensInArtifactView, resolveArtifactOpenRoute } from '@/components/artifacts/artifactBrowserModel';
import { ArtifactView } from '@/components/artifacts/ArtifactView';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { AddressedArtifactRoute } from '@/components/artifacts/AddressedArtifactRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useArtifact } from '@/sync/domains/state/storage';
import { readPluginReviewPageSelection, type PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';

export function ArtifactDetailScreen(): React.ReactElement {
    const params = useLocalSearchParams<{ id: string; thread?: string; serverId?: string; pluginId?: string; localId?: string; pluginPath?: string; view?: string }>();
    const { id, thread, serverId } = params;
    const pluginPageSelection = readPluginReviewPageSelection(params);
    if (serverId !== undefined) {
        return <AddressedArtifactRoute key={serverId} serverId={serverId}>
            {lifetime => <ArtifactDetailContent id={id} artifact={null} lifetime={lifetime}
                focusThreadId={thread} pluginPageSelection={pluginPageSelection} />}
        </AddressedArtifactRoute>;
    }
    return <ActiveArtifactDetail id={id} focusThreadId={thread} pluginPageSelection={pluginPageSelection} />;
}

function ActiveArtifactDetail(props: Readonly<{ id: string; focusThreadId?: string; pluginPageSelection?: PluginReviewPageSelection | null }>) {
    const artifact = useArtifact(props.id);
    return <ArtifactDetailContent {...props} artifact={artifact} />;
}

export { ArtifactDetailScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ArtifactDetailScreen} />; }

/** A kind with its own destination (a board, a workflow, a prompt…) opens there; a document opens here. */
export function ArtifactDetailContent(props: Readonly<{ id: string; artifact: DecryptedArtifact | null; focusThreadId?: string; pluginPageSelection?: PluginReviewPageSelection | null;
    lifetime?: ServerAccountScopeLifetime }>): React.ReactElement {
    if (props.artifact && !opensInArtifactView(props.artifact)) return <Redirect href={resolveArtifactOpenRoute(props.artifact) as Href} />;
    return <ArtifactView artifactId={props.id} artifact={props.artifact} presentation="page" focusThreadId={props.focusThreadId} pluginPageSelection={props.pluginPageSelection}
        lifetime={props.lifetime} />;
}
