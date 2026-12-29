import { useIsPresented } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { StoreKindSurface } from '@/components/store/StoreKindSurface';

export function WorkspaceRouteBody() {
    return <StoreKindSurface kind="bot" mode="browse" presented={useIsPresented()} />;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
