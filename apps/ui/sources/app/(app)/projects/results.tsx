import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { AllResultsScreen } from '@/components/results/AllResultsScreen';

export { AllResultsScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={AllResultsScreen} />; }
