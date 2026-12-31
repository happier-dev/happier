import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { buildProjectNewSessionOrigin, buildProjectNewSessionSeed } from '@/components/projects/detail/projectRouteState';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { t } from '@/text';
import { listReachableFlagCheckouts } from './flagCheckout';

/** The calls that say which version a visitor had, in words around them. */
const VERSION_CALLS = {
    capture: 'window.happierAnalytics.capture(name, properties)',
    read: 'window.happierAnalytics.readVersionContext?.()',
    confirm: 'capture(name, properties, { versionContext })',
    answer: 'createServerDeploymentVersions({ endpoint, authorization }).load(visit, audience)',
    context: '{ kind: "test", testId, round, allocationRevision, version: versionId, visitorId }',
} as const;

export async function openFlagAgentSession(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, prompt, sendsEvent = false }: Readonly<{ projectSourceId: string; prompt: string; /** The agent writes or repairs an event, which tests count by version. */ sendsEvent?: boolean }>,
): Promise<{ status: 'opened' } | { status: 'refused'; code: string }> {
    if (!lifetime?.isCurrent()) return { status: 'refused', code: 'action_account_scope_changed' };
    const [target] = listReachableFlagCheckouts(lifetime, projectSourceId);
    if (!target) return { status: 'refused', code: 'workspace_unavailable' };
    const origin = buildProjectNewSessionOrigin({
        scope: lifetime.scope, workspace: workspaceAddressFromRefV2(target.checkout), page: 'overview', routeParams: {},
    });
    if (!origin) return { status: 'refused', code: 'origin_invalid' };
    const outcome = await openSessionAuthoringAction({
        seed: { ...buildProjectNewSessionSeed(target.scope, origin), prompt: sendsEvent ? `${prompt}\n\n${t('visitorVersions.eventVersionPrompt', VERSION_CALLS)}` : prompt },
    }, lifetime);
    switch (outcome.kind) {
        case 'opened': return { status: 'opened' };
        case 'refused': return { status: 'refused', code: outcome.errorCode };
        case 'invalid':
        case 'stale':
        case 'unavailable': return { status: 'refused', code: outcome.reason };
        case 'approvalPending': return { status: 'refused', code: 'approval_required' };
        case 'browser_tab_handoff_opened': return { status: 'refused', code: 'invalid_action_output' };
    }
}
