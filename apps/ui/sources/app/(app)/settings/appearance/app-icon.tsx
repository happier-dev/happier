import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { Redirect } from '@/components/appShell/workspace/destinationRoute';
import { AppIconScreen } from '@/components/settings/appearance/appIcon/AppIconScreen';
import { resolveAppIconHost } from '@/components/settings/appearance/appIcon/appIconHost';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

export function WorkspaceRouteBody() {
    const host = resolveAppIconHost();
    return host ? <AppIconScreen host={host} /> : <Redirect href={SETTINGS_ROUTES.appearance} />;
}

export default function AppIconRoute() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
