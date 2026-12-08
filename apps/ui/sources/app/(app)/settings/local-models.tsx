import { LocalModelsSettingsView } from '@/components/settings/localModels/LocalModelsSettingsView';

export { LocalModelsSettingsView as WorkspaceRouteBody };
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export default function RouteEntry() { return <WorkspaceRouteEntry Body={LocalModelsSettingsView} />; }
