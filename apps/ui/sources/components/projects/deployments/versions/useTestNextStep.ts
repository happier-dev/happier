import * as React from 'react';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { readPullRequestDeploymentEvidenceV1, type PullRequestDeploymentEvidenceV1 } from '@happier-dev/protocol/actions';
import type { DeploymentVersionDraftLinksV1, DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { buildSessionDetailsHref } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { sessionScmPullRequestGet } from '@/sync/ops/sessionScm';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { readDeploymentHomeWake } from '../deploymentHomeWake';
import { buildDeploymentEnvironmentHref } from '../deploymentNavigation';
import type { DeploymentTestAddress } from './useDeploymentTestLinks';

type PullRequestRead = Awaited<ReturnType<typeof sessionScmPullRequestGet>>;
type Draft = Readonly<{ environmentId: string; key: string; links?: DeploymentVersionDraftLinksV1; serving?: DeploymentVersionServingV1 }>;

/** A saved code alternative that nobody got yet: whether its code is online has to be read before a test starts. */
export function requiresTestDeploymentEvidence({ serving }: { serving: DeploymentVersionServingV1 }): boolean {
    const { originalVersionId, rules, test, versions } = serving;
    return versions.some(({ id, value }) => value.kind === 'branch' && id !== originalVersionId
        && !rules.some(rule => rule.versionId === id)
        && !test?.shares.some(share => share.versionId === id));
}
type DeploymentAnswer = Extract<PullRequestDeploymentEvidenceV1, { kind: string }>;
type Read =
    | { kind: 'pullRequest'; result: PullRequestRead }
    | { kind: 'deployment'; result: PullRequestDeploymentEvidenceV1 }
    | { kind: 'unknown' };

/** `start` is missing while the code is known not to be online; where that can't be known, the page says so beside it. */
export type TestNextStep = (
    | Readonly<{ kind: 'pullRequestOpen' | 'merged' | 'closed'; open(): void }>
    | Readonly<{ kind: 'refused'; result: Extract<PullRequestRead, { success: false }>; retry(): void }>
    | Readonly<{ kind: 'none' | 'reading' | 'unknown' }>
    | (Extract<DeploymentAnswer, { kind: 'not_deployed' }> & Readonly<{ openDeployment(): void }>)
    | (Extract<DeploymentAnswer, { kind: 'running' | 'failed' | 'cannot_compare' }> & Readonly<{ openReceipt(): void }>)
    | (Extract<DeploymentAnswer, { kind: 'deployed' }> & Readonly<{ openReceipt(): void }>)
    | (Extract<DeploymentAnswer, { kind: 'approval_request_created' }> & Readonly<{ openApproval(): void }>)
    | Readonly<{ kind: 'deploymentRefused'; result: Exclude<PullRequestDeploymentEvidenceV1, DeploymentAnswer>; retry(): void }>
) & Readonly<{ start?: () => void }>;

const execute = createFrontDoorActionExecute();

/** Reads the next step for the shown Environment and the Session that built the change. */
export function useTestNextStep(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, environmentId }: DeploymentTestAddress,
    draft: Draft | null,
    demand: DeploymentReadDemandV1,
    onStart?: () => void,
): TestNextStep {
    const { push, pushRetainingCurrent } = useRouter();
    const key = draft?.key;
    const draftEnvironmentId = draft?.environmentId;
    const needsRelease = draft?.serving ? requiresTestDeploymentEvidence({ serving: draft.serving }) : null;
    const previousStart = needsRelease ? draft?.serving?.test?.startedAtMs : undefined;
    const sessionId = draft?.links?.session?.id;
    const url = draft?.links?.pullRequest?.url;
    const matchesAddress = Boolean(projectSourceId && draftEnvironmentId === environmentId && key);
    const target = React.useMemo(() => {
        if (!lifetime || !matchesAddress || !projectSourceId || !environmentId || !key || !sessionId || !url || needsRelease === false) return null;
        return { lifetime, projectSourceId, environmentId, sessionId, url, previousStart };
    }, [lifetime, matchesAddress, projectSourceId, environmentId, key, sessionId, url, needsRelease, previousStart]);
    const presented = isDeploymentReadDemandActiveV1(demand);
    const [asked, setAsked] = React.useState(0);
    const [settled, setSettled] = React.useState<{ target: NonNullable<typeof target>; read: Read }>();

    React.useEffect(() => {
        if (!presented || !target?.lifetime.isCurrent()) return;
        const { lifetime, sessionId, url, projectSourceId, environmentId, previousStart } = target;
        const { serverId, accountId } = lifetime.scope;
        let active = true;
        let deploymentRead: AbortController | undefined;
        let unsubscribeHome: (() => void) | undefined;
        const stop = () => {
            active = false;
            deploymentRead?.abort();
            unsubscribeHome?.();
        };
        const retirement = lifetime.onRetire(stop);
        const refreshDeployment = () => {
            if (!active) return;
            deploymentRead?.abort();
            const request = new AbortController();
            deploymentRead = request;
            fireAndForget(readPullRequestDeploymentEvidenceV1((actionId, input, actionSessionId) => execute(actionId, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, expectedAccountId: accountId, signal: request.signal,
                ...(actionSessionId ? { defaultSessionId: actionSessionId, externalActionTarget: { kind: 'session', sessionId: actionSessionId } } : {}),
            }), { serverId, projectSourceId, environmentId, sessionId, prRef: { url } }).then(result => {
                if (!request.signal.aborted) setSettled({ target, read: { kind: 'deployment', result } });
            }), { tag: 'visitor-test-deployment-evidence', logError: false });
        };
        fireAndForget(sessionScmPullRequestGet(sessionId, { prReference: { url } }, serverId, accountId).then(result => {
            if (!active) return;
            const answer = { target, read: { kind: 'pullRequest' as const, result } };
            if (!result.success || result.pullRequest?.state !== 'merged') {
                setSettled(answer);
                return;
            }
            // A new round saves its alternatives before replacing the earlier round's PR link.
            if (previousStart !== undefined && result.pullRequest.mergedAtMs !== undefined && result.pullRequest.mergedAtMs <= previousStart) {
                setSettled({ target, read: { kind: 'unknown' } });
                return;
            }
            setSettled(previous => previous?.target === target ? previous : answer);
            unsubscribeHome = subscribeHomeAccountChange(event => {
                const wake = readDeploymentHomeWake(event);
                if (wake === 'all' || wake?.some(change => !change.activityChanged
                    && change.environmentId === environmentId
                    && (change.projectSourceId === undefined || change.projectSourceId === projectSourceId))) {
                    refreshDeployment();
                }
            }, { serverIds: [serverId] });
            refreshDeployment();
        }), { tag: 'visitor-test-pull-request', logError: false });
        return () => {
            retirement.dispose();
            stop();
        };
    }, [asked, presented, target]);

    if (!lifetime?.isCurrent() || !matchesAddress) return { kind: 'none' };
    const start = onStart ? () => { if (lifetime.isCurrent()) onStart(); } : undefined;
    if (needsRelease === false) return { kind: 'none', start };
    if (!target) return needsRelease ? { kind: 'unknown', start } : { kind: 'none' };
    if (settled?.target !== target) return { kind: presented ? 'reading' : 'none' };

    const { read } = settled;
    const { serverId } = target.lifetime.scope;
    const address = { serverId, projectSourceId: target.projectSourceId, environmentId: target.environmentId };
    const retry = () => setAsked(count => count + 1);
    const open = (href: Href) => () => { if (target.lifetime.isCurrent()) push(href); };
    if (read.kind === 'unknown') return { ...read, start };
    if (read.kind === 'deployment') {
        const { result } = read;
        // SCM refusals may carry additional provider fields, including a kind.
        if ('ok' in result || 'success' in result) return { kind: 'deploymentRefused', result, retry, start };
        switch (result.kind) {
            case 'not_deployed':
                return { ...result, openDeployment: open(buildDeploymentEnvironmentHref({ ...address, tab: 'overview' })) };
            case 'approval_request_created':
                return { ...result, openApproval: () => {
                    if (target.lifetime.isCurrent()) pushRetainingCurrent(buildApprovalHref(result.artifactId, serverId));
                } };
            case 'running':
            case 'failed':
            case 'cannot_compare':
            case 'deployed': {
                const openReceipt = open(buildDeploymentEnvironmentHref({ ...address, deploymentId: result.receipt.id }));
                return result.kind === 'deployed' || result.kind === 'cannot_compare' ? { ...result, openReceipt, start } : { ...result, openReceipt };
            }
        }
    }

    const { result } = read;
    if (!result.success) return { kind: 'refused', result, retry, start };
    if (!result.pullRequest) return { kind: 'none' };
    const session = { serverId, sessionId: target.sessionId };
    switch (result.pullRequest.state) {
        case 'open':
        case 'draft':
            return { kind: 'pullRequestOpen', open: open(buildSessionDetailsHref({ ...session, details: { kind: 'scmPullRequest' } })) };
        case 'closed':
            return { kind: 'closed', open: open(buildScopedSessionRouteHref(session)) };
        case 'merged':
            return { kind: 'merged', open: open(buildDeploymentEnvironmentHref({ ...address, tab: 'history' })) };
        case 'unknown':
            return { kind: 'none' };
    }
}
