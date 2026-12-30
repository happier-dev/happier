import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { NumberCheckPage } from '@/components/workflows/checks/NumberCheckPage';

export { NumberCheckPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NumberCheckPage} />; }
