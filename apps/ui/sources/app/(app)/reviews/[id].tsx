import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { ArtifactDetailScreen } from '../artifacts/[id]';

/** A Review's page: the Artifact reader under the Reviews destination (J5 P2). */
export function ReviewDetailRoute(): React.ReactElement { return <ArtifactDetailScreen />; }
export { ReviewDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={ReviewDetailRoute} />; }
