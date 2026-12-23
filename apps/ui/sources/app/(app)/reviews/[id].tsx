import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { readPluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';

/** A typed Review link opens the Review and its comments through the named Home. */
export function ReviewDetailRoute(): React.ReactElement {
    const params = useLocalSearchParams<{ id: string; thread?: string; serverId?: string;
        pluginId?: string; localId?: string; pluginPath?: string; view?: string }>();
    return <ReviewDetailHost key={params.serverId} reviewId={params.id} serverId={params.serverId}
        focusThreadId={params.thread} pluginPageSelection={readPluginReviewPageSelection(params)} />;
}
export { ReviewDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ReviewDetailRoute} />; }
