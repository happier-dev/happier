import * as React from 'react';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { DeploymentVersionDraftLinksV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requestOpenExternalUrlResult } from '@/utils/url/requestOpenExternalUrl';

import { buildDeploymentEnvironmentHref } from '../deploymentNavigation';

export type DeploymentTestAddress = Readonly<{ projectSourceId: string; environmentId: string }>;

export type DeploymentTestLink = Readonly<{ id: string; title: string }> & (
    | Readonly<{ kind: 'session' | 'release'; open(): void }>
    | Readonly<{ kind: 'pullRequest'; open(): Promise<ActionExecuteResult> | undefined }>
    | Readonly<{ kind: 'design'; versionId: string; built: boolean; open(): void }>
);

const EMPTY_LINKS: readonly DeploymentTestLink[] = [];

export function useDeploymentTestLinks(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, environmentId }: DeploymentTestAddress,
    draft: Readonly<{
        environmentId: string;
        links?: DeploymentVersionDraftLinksV1;
        choices: readonly Readonly<{ id: string; name: string | null }>[];
    }>,
    demand: DeploymentReadDemandV1,
): readonly DeploymentTestLink[] {
    const { push } = useRouter();
    const { choices } = draft;
    const sources = lifetime?.isCurrent() && projectSourceId && draft.environmentId === environmentId
        && isDeploymentReadDemandActiveV1(demand) ? draft.links : undefined;
    return React.useMemo(() => {
        if (!lifetime || !sources) return EMPTY_LINKS;
        const { serverId, accountId } = lifetime.scope;
        const { session, pullRequest, designs, release } = sources;
        const links: DeploymentTestLink[] = [];
        if (session) {
            links.push({ kind: 'session', id: session.id, title: session.title ?? session.id, open() {
                if (lifetime.isCurrent()) push(buildScopedSessionRouteHref({ serverId, sessionId: session.id }));
            } });
        }
        if (pullRequest) {
            links.push({ kind: 'pullRequest', id: pullRequest.url, title: pullRequest.url, open() {
                if (lifetime.isCurrent()) return requestOpenExternalUrlResult(pullRequest.url, { serverId, expectedAccountId: accountId });
            } });
        }
        for (const design of designs ?? []) {
            links.push({
                kind: 'design',
                id: design.versionId,
                title: choices.find(({ id }) => id === design.versionId)?.name ?? design.ref.artifactId,
                versionId: design.versionId,
                built: design.buildNumber !== undefined,
                // The version it was built from, not what somebody drew since.
                open() { if (lifetime.isCurrent()) push(artifactViewRoute(design.ref.artifactId, { serverId: design.ref.serverId, bodyVersion: design.revision.bodyVersion })); },
            });
        }
        if (release) {
            links.push({ kind: 'release', id: release.id, title: release.title ?? release.id, open() {
                if (lifetime.isCurrent()) {
                    push(buildDeploymentEnvironmentHref({ serverId, projectSourceId, environmentId, deploymentId: release.id }));
                }
            } });
        }
        return links;
    }, [lifetime, sources, push, projectSourceId, environmentId, choices]);
}
