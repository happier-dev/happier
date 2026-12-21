import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

import { ProfileDetailScreen } from '@/components/settings/profiles/ProfileDetailScreen';

export function ProfileDetailRoute() {
    const params = useLocalSearchParams<{ presetId?: string | string[] }>();
    const presetId = Array.isArray(params.presetId) ? params.presetId[0] : params.presetId;
    if (!presetId) return null;
    return <ProfileDetailScreen key={presetId} target={{ kind: 'profile', profileId: presetId }} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { ProfileDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ProfileDetailRoute} />; }
