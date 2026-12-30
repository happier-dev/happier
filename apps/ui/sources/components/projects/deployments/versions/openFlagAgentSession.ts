import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { buildProjectNewSessionOrigin, buildProjectNewSessionSeed } from '@/components/projects/detail/projectRouteState';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { listReachableFlagCheckouts } from './flagCheckout';

const versionContextInstruction = 'For a browser event, call window.happierAnalytics.capture(name, properties) on the installed tag so it attaches the active version. '
    + 'For an event your server confirms, send window.happierAnalytics.readVersionContext?.() with the app request and call capture(name, properties, { versionContext }) on the server analytics client after success. '
    + 'If your server gets the answer itself via createServerDeploymentVersions({ endpoint, authorization }).load(visit, audience), map its assignment to { kind: "test", testId, round, allocationRevision, version: versionId, visitorId } for versionContext. '
    + 'Forward an assignment only with tracking consent. Do not invent one when the answer has none.';

export async function openFlagAgentSession(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, prompt }: Readonly<{ projectSourceId: string; prompt: string }>,
): Promise<{ status: 'opened' } | { status: 'refused'; code: string }> {
    if (!lifetime?.isCurrent()) return { status: 'refused', code: 'action_account_scope_changed' };
    const [target] = listReachableFlagCheckouts(lifetime, projectSourceId);
    if (!target) return { status: 'refused', code: 'workspace_unavailable' };
    const origin = buildProjectNewSessionOrigin({
        scope: lifetime.scope, workspace: workspaceAddressFromRefV2(target.checkout), page: 'overview', routeParams: {},
    });
    if (!origin) return { status: 'refused', code: 'origin_invalid' };
    const outcome = await openSessionAuthoringAction({
        seed: { ...buildProjectNewSessionSeed(target.scope, origin), prompt: `${prompt}\n\n${versionContextInstruction}` },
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
