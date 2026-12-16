import { ConnectAssistantScreen } from '@/components/settings/apiTokens/connect/ConnectAssistantScreen';

export { ConnectAssistantScreen as WorkspaceRouteBody };
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ConnectAssistantScreen} />; }
