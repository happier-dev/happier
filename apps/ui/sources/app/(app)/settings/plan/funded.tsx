import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { PlanFundingScreen } from '@/components/settings/plans/PlanFundingScreen';
import { usePlanSurfaceVisibility } from '@/components/settings/plans/usePlanSurfaceVisibility';

/** Plans › How Happier is funded: Happier Cloud only; anywhere else it is Plans (or Support Happier). */
export function WorkspaceRouteBody() {
    const visibility = usePlanSurfaceVisibility();
    const { serverUrl } = useActiveServerSnapshot();
    if (!visibility.paidPlans || !isHappierCloudServerUrl(serverUrl)) {
        if (!visibility.resolved) return null;
        return <Redirect href={visibility.visible ? SETTINGS_ROUTES.plan : SETTINGS_ROUTES.general} />;
    }
    return <PlanFundingScreen />;
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
