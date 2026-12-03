import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { ConnectedServicesMultiProviderPoolsView } from '@/components/settings/connectedServices/ConnectedServicesMultiProviderPoolsView';

export { ConnectedServicesMultiProviderPoolsView as WorkspaceRouteBody };

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={ConnectedServicesMultiProviderPoolsView} />;
}
