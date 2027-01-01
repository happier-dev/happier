import { createPluginWidgetAreaHostPortV1, PluginUiWidgetAreaResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { BoundPluginSurfaceFacts } from './boundPluginSurfaceController';
import { dispatchPluginSurfaceAction, type PluginSurfaceHostActionBinding, type PluginSurfaceActionMountedBinding } from './pluginSurfaceActionDispatch';
import type { PluginSurfacePageOrigin } from '@/sync/domains/plugins/availability/pluginCodeOrigin';
import type { PluginSurfaceHostApiMethodHandler } from './createPluginSurfaceHostApi';
import { PluginUiJsonValueV1Schema } from '@happier-dev/protocol/plugins/ui';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

/** Admission comes from this exact normalized destination row, never a physical host name. */
export function createPluginWidgetAreaHostHandler(input: Readonly<{
    facts: BoundPluginSurfaceFacts; isCurrent(): boolean; lifetimeSignal: AbortSignal;
    hostAction: PluginSurfaceHostActionBinding; callerBinding: PluginSurfaceActionMountedBinding | null;
    callerPageOrigin?: PluginSurfacePageOrigin;
    /** Host-private presentation path; never decoded from a plugin request. */
    hostControl?: true;
    /** The same mounted-host readiness decision used by ordinary Host API failures. */
    isConnectionPending?: (reason: string) => boolean;
    /** The mount's own words for a Machine-owned refusal (names the Run-on Machine); the code stays the code. */
    describeUnavailable?: (reason: string) => string | undefined;
}>): PluginSurfaceHostApiMethodHandler | null {
    const { facts } = input;
    const scope = facts.accountLifetime?.scope;
    if (!scope || facts.serverId && scope.serverId !== facts.serverId) return null;
    if (!facts.widgetAreas?.length) return null;
    const port = createPluginWidgetAreaHostPortV1({ scope, pluginId: facts.pluginId, pageId: facts.contributionId,
            declarations: facts.widgetAreas, isCurrent: input.isCurrent,
            execute: async (actionId, actionInput, context) => {
                const outcome = input.hostControl
                    ? await input.hostAction.execute(actionId, actionInput, { ...input.hostAction.context, ...context,
                        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }).then(result => result.ok
                            ? { ok: true as const, result: PluginUiJsonValueV1Schema.parse(result.result) }
                            : { ok: false as const, code: 'unavailable' as const, reason: result.errorCode, message: result.error })
                    : await dispatchPluginSurfaceAction({ action: actionId, input: PluginUiJsonValueV1Schema.parse(actionInput),
                    ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}), callerPluginId: facts.pluginId, callerContributionLocalId: facts.contributionId,
                    ...(input.callerBinding ? { callerBinding: input.callerBinding } : {}),
                    ...(input.callerPageOrigin ? { callerPageOrigin: input.callerPageOrigin } : {}),
                    ...(facts.accountLifetime ? { actionAccountLifetime: facts.accountLifetime } : {}),
                    hostAction: { ...input.hostAction, context: { ...input.hostAction.context, ...context } },
                    isCurrent: input.isCurrent, ...(context.signal ? { signal: context.signal } : {}) });
                if (outcome.ok) return { ok: true, result: outcome.result };
                // Area results are nested payloads, so the generic Host API error enricher does
                // not see their refusals. Preserve its pending fact without admitting the Action.
                if (outcome.code === 'unavailable' && input.isConnectionPending?.(outcome.reason)) {
                    return { ok: false, errorCode: 'plugin_surface_connection_pending', error: 'plugin_surface_connection_pending' };
                }
                const error = outcome.message
                    ?? (outcome.code === 'unavailable' ? input.describeUnavailable?.(outcome.reason) : undefined)
                    ?? outcome.reason;
                return { ok: false, errorCode: outcome.reason, error };
            },
    });
    return async (request, options) => {
        const lifetime = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
        try {
            return PluginUiJsonValueV1Schema.parse(PluginUiWidgetAreaResultV1Schema.parse(await port.execute(request.payload, lifetime.signal, request.requestId)));
        } finally { lifetime.dispose(); }
    };
}
