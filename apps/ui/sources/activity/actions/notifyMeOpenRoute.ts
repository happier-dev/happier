import { ANALYTICS_VIEW_DETAIL_SURFACE_V1, analyticsViewDetailLocationV1 } from '@happier-dev/database-protocol/v1';
import type { NotificationsNotifyMeOpenV1 } from '@happier-dev/protocol/account/notifications/notifyMeV1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { withInternalRouteQueryParams } from '@/utils/path/routeUtils';

import { createActivitySurfaceSessionRoute } from './activitySurfaceTargets';

export function createNotifyMeOpenRoute(open: NotificationsNotifyMeOpenV1, serverId?: string | null): string {
    switch (open.kind) {
        case 'session':
            return createActivitySurfaceSessionRoute(open.sessionId, serverId);
        case 'workflow_run':
            return createWorkflowRunRoute(open.runId, serverId);
        case 'data_view':
            return createChartNoticeRoute(open.artifactId, serverId);
    }
}

export function createChartNoticeRoute(artifactId: string, serverId?: string | null): string {
    const href = buildPluginAppPageRoutePath({
        ...ANALYTICS_VIEW_DETAIL_SURFACE_V1,
        ...analyticsViewDetailLocationV1({ artifactId }),
    });
    return serverId ? withInternalRouteQueryParams(href, { serverId }) : href;
}
