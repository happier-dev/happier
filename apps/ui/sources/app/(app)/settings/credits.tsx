import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { CreditsScreen } from '@/components/settings/credits/CreditsScreen';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';

export function WorkspaceRouteBody() {
    const supporter = useFeatureDecision('supporter');
    if (supporter === null) return null;
    if (supporter.state !== 'enabled') return <Redirect href={SETTINGS_ROUTES.general} />;
    return <CreditsScreen />;
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
