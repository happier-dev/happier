import * as React from 'react';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { DeploymentVersionDraftLinksV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildSessionDetailsHref } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sessionScmPullRequestGet } from '@/sync/ops/sessionScm';

import { buildDeploymentEnvironmentHref } from '../deploymentNavigation';
import type { DeploymentTestAddress } from './useDeploymentTestLinks';

type PullRequestRead = Awaited<ReturnType<typeof sessionScmPullRequestGet>>;
type Draft = Readonly<{ environmentId: string; key: string; links?: DeploymentVersionDraftLinksV1 }>;

export type TestNextStep =
    | Readonly<{ kind: 'pullRequestOpen' | 'merged' | 'closed'; open(): void }>
    | Readonly<{ kind: 'refused'; result: Extract<PullRequestRead, { success: false }>; retry(): void }>
    | Readonly<{ kind: 'none' | 'reading' }>;

/** This read belongs to the shown draft and Session. It does not participate in Start. */
export function useTestNextStep(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, environmentId }: DeploymentTestAddress,
    draft: Draft | null,
    demand: DeploymentReadDemandV1,
): TestNextStep {
    const { push } = useRouter();
    const key = draft?.key;
    const draftEnvironmentId = draft?.environmentId;
    const sessionId = draft?.links?.session?.id;
    const url = draft?.links?.pullRequest?.url;
    const target = React.useMemo(() => {
        if (!lifetime || !projectSourceId || draftEnvironmentId !== environmentId || !key || !sessionId || !url) return null;
        return { lifetime, projectSourceId, environmentId, sessionId, url };
    }, [lifetime, projectSourceId, environmentId, draftEnvironmentId, key, sessionId, url]);
    const presented = isDeploymentReadDemandActiveV1(demand);
    const [asked, setAsked] = React.useState(0);
    const [settled, setSettled] = React.useState<{ target: NonNullable<typeof target>; result: PullRequestRead }>();

    React.useEffect(() => {
        if (!presented || !target?.lifetime.isCurrent()) return;
        const { lifetime, sessionId, url } = target;
        const { serverId, accountId } = lifetime.scope;
        let active = true;
        void sessionScmPullRequestGet(sessionId, { prReference: { url } }, serverId, accountId).then(result => {
            if (active && lifetime.isCurrent()) setSettled({ target, result });
        });
        return () => { active = false; };
    }, [asked, presented, target]);

    if (!target?.lifetime.isCurrent()) return { kind: 'none' };
    if (settled?.target !== target) return { kind: presented ? 'reading' : 'none' };
    const { result } = settled;
    if (!result.success) return { kind: 'refused', result, retry: () => setAsked(count => count + 1) };
    if (!result.pullRequest) return { kind: 'none' };

    const { serverId } = target.lifetime.scope;
    const session = { serverId, sessionId: target.sessionId };
    const open = (href: string) => () => { if (target.lifetime.isCurrent()) push(href as Href); };
    switch (result.pullRequest.state) {
        case 'open':
        case 'draft':
            return { kind: 'pullRequestOpen', open: open(buildSessionDetailsHref({ ...session, details: { kind: 'scmPullRequest' } })) };
        case 'closed':
            return { kind: 'closed', open: open(buildScopedSessionRouteHref(session)) };
        case 'merged':
            return { kind: 'merged', open: open(buildDeploymentEnvironmentHref({ serverId, projectSourceId, environmentId, tab: 'history' })) };
        case 'unknown':
            return { kind: 'none' };
    }
}
