import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { BackgroundTasksSettingsView } from '@/components/settings/llmTasks/BackgroundTasksSettingsView';

export { BackgroundTasksSettingsView as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={BackgroundTasksSettingsView} />; }
