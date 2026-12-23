import { CrewSettingsHome } from '@/components/settings/crews/CrewSettingsHome';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

export { CrewSettingsHome as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={CrewSettingsHome} />; }
