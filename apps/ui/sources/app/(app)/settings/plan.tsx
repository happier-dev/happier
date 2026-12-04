import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { PlanSupporterScreen } from '@/components/settings/plans/PlanSupporterScreen';
import { usePlanSurfaceVisibility } from '@/components/settings/plans/usePlanSurfaceVisibility';

export function WorkspaceRouteBody() {
    const { offer, supporterCode, github } = useLocalSearchParams<{ offer?: string; supporterCode?: string; github?: string }>();
    const visibility = usePlanSurfaceVisibility();
    if (!visibility.visible) return visibility.resolved ? <Redirect href={SETTINGS_ROUTES.general} /> : null;
    return (
        <PlanSupporterScreen
            plans={visibility.plans}
            supporter={visibility.supporter}
            showSupporterOffer={visibility.supporter && offer === 'supporter'}
            prefilledSupporterCode={visibility.supporter && typeof supporterCode === 'string' ? supporterCode : null}
            githubReturned={visibility.supporter && typeof github === 'string'}
        />
    );
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
