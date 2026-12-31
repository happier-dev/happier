import * as React from 'react';
import {
    ANALYTICS_VIEW_DETAIL_SURFACE_V1, ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1,
    AnalyticsViewArtifactIdV1Schema, AnalyticsViewSourcePlacementResultV1Schema, readAnalyticsViewDetailLocationV1,
} from '@happier-dev/database-protocol/v1';
import { isAnalyticsViewWidgetV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { useArtifactAudienceWake } from '@/components/artifacts/useArtifactAudience';
import type { PluginExecutionOriginContextualTarget } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

type Placement = Readonly<{
    target?: PluginExecutionOriginContextualTarget;
    hosted?: true;
    errorCode?: string;
}>;

async function readPlacement(
    artifactId: string, account: ServerAccountScopeLifetime, signal: AbortSignal,
): Promise<Placement> {
    const [{ executeCapturedScopeContributedAction }, { createFrontDoorActionExecute }] = await Promise.all([
        import('@/components/appShell/currentUiContext/contributedActionInvocation'),
        import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
    ]);
    const result = await executeCapturedScopeContributedAction({
        action: ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1, input: { artifactId }, signal,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: account.scope.serverId, runtimeAccountId: account.scope.accountId },
        requiredDangerLevel: 'safe',
    }, { execute: createFrontDoorActionExecute() }, account);
    if (!result.ok) return { errorCode: result.errorCode };
    const placement = AnalyticsViewSourcePlacementResultV1Schema.safeParse(result.result);
    if (!placement.success) return { errorCode: 'plugin_action_result_invalid' };
    if (placement.data === null) return {};
    if ('kind' in placement.data) return { hosted: true };
    const serverIdentityId = resolvePortableServerIdentityForRoutingId(account.scope.serverId);
    return serverIdentityId ? { target: { serverIdentityId, ...placement.data } }
        : { errorCode: 'plugin_surface_target_unavailable' };
}

/** The saved View owns the data address. Administration still admits the installation that can execute it. */
export function useSavedViewExecutionPlacement(params: Readonly<{
    surface?: PluginContributionIdentityV1;
    subPath?: string | null;
    launchInput?: unknown;
    account: ServerAccountScopeLifetime | null;
    active: boolean;
}>) {
    const { surface, launchInput, account, active } = params;
    const detail = surface?.pluginId === ANALYTICS_VIEW_DETAIL_SURFACE_V1.pluginId
        && surface.localId === ANALYTICS_VIEW_DETAIL_SURFACE_V1.localId;
    const widget = surface !== undefined && isAnalyticsViewWidgetV1(surface);
    const launchedId = (detail || widget) && launchInput && typeof launchInput === 'object' && 'artifactId' in launchInput
        ? (() => {
            const parsed = AnalyticsViewArtifactIdV1Schema.safeParse(launchInput.artifactId);
            return parsed.success ? parsed.data : undefined;
        })() : undefined;
    const artifactId = (detail ? readAnalyticsViewDetailLocationV1(params.subPath ?? undefined)?.artifactId : undefined) ?? launchedId;
    const wake = useArtifactAudienceWake(account?.scope.serverId ?? null, artifactId ?? null);
    const [resolved, setResolved] = React.useState<Readonly<{
        artifactId: string;
        account: ServerAccountScopeLifetime;
        wake: typeof wake;
        placement: Placement;
    }> | null>(null);
    const sameArtifactAccount = resolved !== null && resolved.artifactId === artifactId && resolved.account === account;
    const settledForWake = sameArtifactAccount && resolved.wake === wake;
    const placement = sameArtifactAccount && (settledForWake || !resolved.placement.errorCode) ? resolved.placement : undefined;
    const retryPlacement = React.useCallback(() => setResolved(null), []);
    React.useEffect(() => {
        if (!active || !artifactId || !account?.isCurrent() || settledForWake) return;
        const controller = new AbortController();
        const retirement = account.onRetire(() => controller.abort());
        const settle = (next: Placement) => {
            if (!controller.signal.aborted && account.isCurrent()) setResolved({ artifactId, account, wake, placement: next });
        };
        void readPlacement(artifactId, account, controller.signal).then(settle,
            () => settle({ errorCode: 'plugin_action_unavailable' }));
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [account, active, artifactId, settledForWake, wake]);
    return {
        target: artifactId && !placement ? null : placement?.target,
        hosted: placement?.hosted === true,
        errorCode: placement?.errorCode,
        pending: Boolean(active && artifactId && account && !placement),
        retry: retryPlacement,
    };
}
