import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

import { ProfileDetailRoute } from '../[profileId]';

export function WorkspaceRouteBody() {
    return <ProfileDetailRoute />;
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
