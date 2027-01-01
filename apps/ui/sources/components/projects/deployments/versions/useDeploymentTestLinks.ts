import * as React from 'react';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { projectPluginUiOpenSurfaceFailureCauseV1 } from '@happier-dev/protocol/plugins/ui';
import type { DeploymentVersionDraftLinksV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildDesignStudioOpenRequest } from '@/components/artifacts/designStudioOpenRequest';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Modal } from '@/modal';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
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
    const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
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
                open() {
                    if (!lifetime.isCurrent()) return;
                    if (design.buildNumber === undefined) {
                        push(artifactViewRoute(design.ref.artifactId, { serverId: design.ref.serverId, bodyVersion: design.revision.bodyVersion }));
                        return;
                    }
                    const request = buildDesignStudioOpenRequest(design.ref.artifactId, {
                        built: { number: design.buildNumber, ...(design.frameId === undefined ? {} : { frameId: design.frameId }) },
                    });
                    const unavailable = t('pluginSurfaces.openRefusal.plugin_surface_open_unavailable');
                    if (!openSurface || !request || !areServerProfileIdentifiersEquivalent(design.ref.serverId, serverId)) {
                        Modal.alert(t('common.error'), unavailable);
                        return;
                    }
                    fireAndForget(Promise.resolve(openSurface(request, lifetime.scope)).then((result) => {
                        if (result.ok || !lifetime.isCurrent()) return;
                        Modal.alert(t('common.error'), resolveActionExecutionFailureMessage({
                            ok: false, errorCode: result.code, failureCause: projectPluginUiOpenSurfaceFailureCauseV1(result.reason),
                        }, unavailable) ?? unavailable);
                    }), { tag: 'deployment-design-built' });
                },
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
    }, [lifetime, sources, push, openSurface, projectSourceId, environmentId, choices]);
}
