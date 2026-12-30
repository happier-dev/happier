import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { PlanFundingScreen } from '@/components/settings/plans/PlanFundingScreen';
import { usePlanSurfaceVisibility } from '@/components/settings/plans/usePlanSurfaceVisibility';

export function WorkspaceRouteBody() {
    const visibility = usePlanSurfaceVisibility();
    if (!visibility.paidPlans) {
        if (!visibility.resolved || !visibility.paidPlansResolved) return null;
        return <Redirect href={visibility.visible ? SETTINGS_ROUTES.plan : SETTINGS_ROUTES.general} />;
    }
    return <PlanFundingScreen />;
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
