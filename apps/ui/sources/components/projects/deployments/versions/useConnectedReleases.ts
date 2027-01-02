import * as React from 'react';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '../useDeploymentReads';
import { createDeploymentPosthogReleaseTransport } from '../deploymentPosthogProjects';
import {
    createConnectedReleaseRead, type ConnectedReleaseKind, type ConnectedReleaseRead, type ConnectedReleaseRow,
    type ConnectedReleaseSnapshot, type ConnectedReleaseSwitchResult,
} from './connectedReleaseRead';

export type { ConnectedReleaseRow } from './connectedReleaseRead';

const loading: ConnectedReleaseSnapshot = { status: 'loading', rows: [] };
const none: ConnectedReleaseSnapshot = { status: 'none', rows: [] };
const getLoading = () => loading;
const subscribeIdle = () => () => {};
const noRequest = async () => {};

type Address = Readonly<{ projectSourceId: string; environmentId: string }>;

export function useConnectedReleases(
    lifetime: ServerAccountScopeLifetime | null, address: Address, kind: ConnectedReleaseKind, demand: DeploymentReadDemandV1,
) {
    const { projectSourceId, environmentId } = address;
    const { controller, connectedReleaseRead } = useDeploymentProject(lifetime, projectSourceId, demand);
    const environment = useDeploymentEnvironmentRecord(controller, environmentId, demand);
    const detail = environment.snapshot.status === 'ready' && environment.snapshot.value?.environment.projectSourceId === projectSourceId
        ? environment.snapshot.value : null;
    const content = detail?.content;
    const choice = content?.posthogProject ?? null;
    const ownerLifetime = lifetime && readServerAccountScopeOwnerLifetime(lifetime);
    const [bound, setBound] = React.useState<{
        owner: typeof connectedReleaseRead; key: string; read: ConnectedReleaseRead;
    } | null>(null);
    const key = React.useMemo(() => JSON.stringify([environmentId, kind, choice]), [environmentId, kind, choice]);
    const read = bound?.owner === connectedReleaseRead && bound?.key === key ? bound.read : null;
    const hasContent = content != null;
    React.useEffect(() => {
        if (!ownerLifetime?.isCurrent() || !connectedReleaseRead || !hasContent) return;
        const read = connectedReleaseRead(environmentId, kind, choice, () => createConnectedReleaseRead(
            createDeploymentPosthogReleaseTransport(ownerLifetime), ownerLifetime.scope.accountId, choice, kind));
        setBound({ owner: connectedReleaseRead, key, read });
    }, [choice, connectedReleaseRead, environmentId, hasContent, key, kind, ownerLifetime]);

    const visible = isDeploymentReadDemandActiveV1(demand);
    React.useEffect(() => {
        if (visible && hasContent && lifetime?.isCurrent()) return read?.present();
    }, [hasContent, lifetime, read, visible]);

    const getSnapshot = read?.getSnapshot ?? getLoading;
    const snapshot = React.useSyncExternalStore(read?.subscribe ?? subscribeIdle, getSnapshot, getSnapshot);
    const result: ConnectedReleaseSnapshot = environment.snapshot.status === 'unavailable' || (detail && !hasContent)
        ? { status: 'unavailable', rows: [], failure: { class: 'environment', code: 'deployment_content_unavailable',
            ...environment.snapshot.failure } }
        : hasContent ? (choice ? snapshot : none) : loading;
    return {
        ...result,
        more: visible && hasContent && read ? read.more : noRequest,
        refresh: visible ? hasContent && read ? read.refresh : environment.refresh : noRequest,
        retry: visible ? hasContent && read ? read.refresh : environment.refresh : noRequest,
        async setEnabled(row: ConnectedReleaseRow, enabled: boolean): Promise<ConnectedReleaseSwitchResult> {
            return visible && hasContent && read && lifetime?.isCurrent() ? read.setEnabled(row, enabled)
                : { kind: 'refused', failure: { class: 'action', code: 'connected_release_not_current' } };
        },
    };
}
