import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceFileDetailsView } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import { PageBottomBarSeatProvider } from '@/components/ui/layout/useFloatingChromeClearance';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { normalizeWorkspaceScopeBase, tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { readCapturedFileReviewContext, readCapturedFileWorkspace } from '@/utils/url/sessionFileDeepLink';

/** The ordinary File viewer, opened on immutable Machine-owned evidence rather than a live checkout. */
export function WorkspaceRouteBody() {
    const params = useLocalSearchParams();
    const target = parseSessionPaneUrlState({ ...params, details: 'file' })?.details;
    const workspace = readCapturedFileWorkspace(params.managedWorkspace);
    const validWorkspace = params.managedWorkspace === undefined || (workspace?.serverId === params.serverId
        && workspace?.controller.machineId === params.machineId);
    const scope = validWorkspace && typeof params.serverId === 'string' && typeof params.machineId === 'string' && typeof params.rootPath === 'string'
        ? normalizeWorkspaceScopeBase({ serverId: params.serverId, machineId: params.machineId, rootPath: params.rootPath, workspace }) : null;
    if (!scope || target?.kind !== 'file' || !target.changes?.comparisonId) {
        return <SurfaceStateCard replacesContent kind="error" title={t('common.unavailable')} />;
    }
    return <PageBottomBarSeatProvider><WorkspaceFileDetailsView scopeId={`captured-file:${tryBuildWorkspaceCacheKey(scope)}:${target.changes.comparisonId}`}
        scope={scope} filePath={target.path} initialChanges={target.changes}
        initialView={{ view: 'changes' }} evidenceOnly presentation="screen" review={readCapturedFileReviewContext(params)}
        sessionIdForAugmentation={typeof params.evidenceSessionId === 'string' ? params.evidenceSessionId : undefined} /></PageBottomBarSeatProvider>;
}

export default function CapturedFileRoute() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
