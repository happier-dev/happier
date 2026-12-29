import { ReviewsSettingsView } from '@/components/settings/reviews/ReviewsSettingsView';

export { ReviewsSettingsView as WorkspaceRouteBody };
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ReviewsSettingsView} />; }
