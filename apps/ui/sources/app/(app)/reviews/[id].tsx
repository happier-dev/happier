import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { readPluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';
import { readArtifactThreadRouteParam, readReviewTaskRouteParam } from '@/components/artifacts/artifactViewRoute';

/** A typed Review link opens the Review and its comments through the named Home. */
export function ReviewDetailRoute(): React.ReactElement {
    const params = useLocalSearchParams<{ id: string; thread?: string; serverId?: string; roundOrdinal?: string; step?: string; compare?: string; oneByOne?: string;
        taskOwnerAccountId?: string; taskId?: string; pluginId?: string; localId?: string; pluginPath?: string; view?: string }>();
    const router = useRouter();
    const requestedRound = typeof params.roundOrdinal === 'string' ? Number(params.roundOrdinal) : NaN;
    const roundOrdinal = Number.isSafeInteger(requestedRound) && requestedRound > 0 ? requestedRound : undefined;
    return <ReviewDetailHost roundOrdinal={roundOrdinal} onChooseRound={ordinal => router.setParams({ roundOrdinal: String(ordinal) })} key={params.serverId} reviewId={params.id} serverId={params.serverId}
        task={readReviewTaskRouteParam(params)}
        focusThreadId={readArtifactThreadRouteParam(params.thread)} step={typeof params.step === 'string' ? params.step : undefined} comparing={params.compare === '1'} oneByOne={params.oneByOne === '1'} pluginPageSelection={readPluginReviewPageSelection(params)} />;
}
export { ReviewDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ReviewDetailRoute} />; }
