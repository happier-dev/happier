import { ApprovalProfileSettingsView } from '@/components/settings/actions/ApprovalProfileSettingsRoutes';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

export { ApprovalProfileSettingsView as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ApprovalProfileSettingsView} />; }
