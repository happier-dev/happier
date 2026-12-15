import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { SessionsLibrary } from '@/components/sessions/library/SessionsLibrary';

export { SessionsLibrary as WorkspaceRouteBody };
export default function SessionsRoute() { return <WorkspaceRouteEntry Body={SessionsLibrary} />; }
