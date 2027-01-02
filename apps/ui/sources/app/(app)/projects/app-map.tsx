import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { SavedAppMapPage } from '@/components/reviews/tryIt/appMap/SavedAppMapPage';

export { SavedAppMapPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={SavedAppMapPage} />; }
