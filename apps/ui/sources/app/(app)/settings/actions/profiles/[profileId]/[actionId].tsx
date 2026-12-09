import { ApprovalProfileActionSettingsView } from '@/components/settings/actions/ApprovalProfileSettingsRoutes';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

export { ApprovalProfileActionSettingsView as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ApprovalProfileActionSettingsView} />; }
