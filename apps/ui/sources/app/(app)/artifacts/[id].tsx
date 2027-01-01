import * as React from 'react';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { Redirect, useLocalSearchParams, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

import { opensInArtifactView, resolveArtifactOpenRoute } from '@/components/artifacts/artifactBrowserModel';
import { ArtifactView } from '@/components/artifacts/ArtifactView';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { AddressedArtifactRoute } from '@/components/artifacts/AddressedArtifactRoute';
import { t } from '@/text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import { readFilePositionParam } from '@/utils/url/sessionFileDeepLink';
import type { ArtifactFilePosition } from '@/components/artifacts/artifactDetailsTab';
import { readPluginReviewPageSelection, type PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';
import { readArtifactBodyVersionRouteParam, readArtifactTaskRouteParam, readArtifactThreadRouteParam } from '@/components/artifacts/artifactViewRoute';

export function ArtifactDetailScreen(): React.ReactElement {
    const params = useLocalSearchParams<{ id: string; thread?: string; serverId?: string; bodyVersion?: string; owningTask?: string; filePosition?: string; pluginId?: string; localId?: string; pluginPath?: string; view?: string }>();
    const { id, serverId } = params;
    const thread = readArtifactThreadRouteParam(params.thread);
    const pluginPageSelection = readPluginReviewPageSelection(params);
    const bodyVersion = readArtifactBodyVersionRouteParam(params.bodyVersion);
    const owningTask = bodyVersion === undefined ? undefined : readArtifactTaskRouteParam(params.owningTask);
    // The viewer opens at this place once, so the same address keeps the same value.
    const filePosition = React.useMemo(() => readFilePositionParam(params.filePosition), [params.filePosition]);
    if (serverId !== undefined) {
        return <HomeArtifactDetail key={serverId} serverId={serverId} id={id} bodyVersion={bodyVersion} owningTask={owningTask} filePosition={filePosition} focusThreadId={thread} pluginPageSelection={pluginPageSelection} />;
    }
    return <ActiveArtifactDetail id={id} bodyVersion={bodyVersion} owningTask={owningTask} filePosition={filePosition} focusThreadId={thread} pluginPageSelection={pluginPageSelection} />;
}

/** A link naming the current Home opens from its store at once; any other Home is read through its own Account. */
function HomeArtifactDetail({ serverId, ...props }: Readonly<{ serverId: string; id: string; bodyVersion?: number; owningTask?: TaskResourceAddressV1; filePosition?: ArtifactFilePosition; focusThreadId?: string; pluginPageSelection?: PluginReviewPageSelection | null }>) {
    const active = useActiveServerAccountScope();
    const current = active !== null && areServerProfileIdentifiersEquivalent(serverId, active.serverId);
    // A page already reading its named Home keeps that reader when the app arrives on the same Home.
    const [openedFromStore] = React.useState(current);
    if (openedFromStore && current) return <ActiveArtifactDetail {...props} />;
    return <AddressedArtifactRoute serverId={serverId} refusalTitle={t('artifacts.kind')}>
        {lifetime => <ArtifactDetailContent {...props} artifact={null} lifetime={lifetime} />}
    </AddressedArtifactRoute>;
}

function ActiveArtifactDetail(props: Readonly<{ id: string; bodyVersion?: number; owningTask?: TaskResourceAddressV1; filePosition?: ArtifactFilePosition; focusThreadId?: string; pluginPageSelection?: PluginReviewPageSelection | null }>) {
    const artifact = useArtifact(props.id);
    return <ArtifactDetailContent {...props} artifact={artifact} />;
}

export { ArtifactDetailScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ArtifactDetailScreen} />; }

/** A kind with its own destination (a board, a workflow, a prompt…) opens there; a document opens here. */
export function ArtifactDetailContent(props: Readonly<{ id: string; artifact: DecryptedArtifact | null; bodyVersion?: number; owningTask?: TaskResourceAddressV1; filePosition?: ArtifactFilePosition; focusThreadId?: string; pluginPageSelection?: PluginReviewPageSelection | null;
    lifetime?: ServerAccountScopeLifetime }>): React.ReactElement {
    const router = useRouter();
    if (props.bodyVersion === undefined && props.artifact && !opensInArtifactView(props.artifact)) return <Redirect href={resolveArtifactOpenRoute(props.artifact) as Href} />;
    return <ArtifactView artifactId={props.id} artifact={props.artifact} presentation="page" bodyVersion={props.bodyVersion} owningTask={props.owningTask} filePosition={props.filePosition} focusThreadId={props.focusThreadId} pluginPageSelection={props.pluginPageSelection}
        onChooseVersion={bodyVersion => router.setParams({ bodyVersion: String(bodyVersion), owningTask: undefined, filePosition: undefined })} lifetime={props.lifetime} />;
}
