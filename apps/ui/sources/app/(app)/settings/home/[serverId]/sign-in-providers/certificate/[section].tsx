import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';
import { HomeCertificateSectionScreen } from '@/components/settings/home/signInProviders/certificate/HomeCertificateSectionScreen';

export function HomeCertificateSectionRoute() {
    const params = useLocalSearchParams<{ serverId?: string | string[]; section?: string | string[] }>();
    return <HomeCertificateSectionScreen serverId={firstRouteParam(params.serverId)} section={firstRouteParam(params.section)} />;
}
export { HomeCertificateSectionRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={HomeCertificateSectionRoute} />; }
