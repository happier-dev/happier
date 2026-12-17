import { router } from 'expo-router';
import { PluginUiOpenAutomationEventRequestV1Schema, type PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1, MachineServiceHealthCheckSubjectV1Schema } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import { consumeWorkflowEditorDraftSeed } from '@/sync/domains/workflows/workflowEditorDraftSeed';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiMethodHandler, type PluginSurfaceHostApiRequestOptions } from './createPluginSurfaceHostApi';

type AutomationEventRoute = NonNullable<ReturnType<typeof prepareWorkflowSentenceEditorEntry>>;

/** The host opens intent only; the existing Event and trigger owners retain every write. */
export function createPluginOpenAutomationEventHandler(input: Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    isCurrent: () => boolean;
    lifetimeSignal?: AbortSignal;
    navigate?: (route: AutomationEventRoute) => void;
}>) {
    return async (payload: unknown, options?: PluginSurfaceHostApiRequestOptions): Promise<PluginUiJsonValueV1> => {
        const parsed = PluginUiOpenAutomationEventRequestV1Schema.safeParse(payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload', ['automation_event_seed_invalid']);
        const { newSourceSetup, ...eventSeed } = parsed.data;
        const showHealthSetup = newSourceSetup
            ? (await import('@/components/projects/deployments/AddCheckSetup')).showHealthCheckSetup
            : null;
        if (!input.isCurrent() || !input.accountLifetime.isCurrent()) return createPluginSurfaceHostApiError('stale_surface');
        if (!areServerAccountScopesEqual(input.accountLifetime.scope, getActiveServerAccountScope())) {
            return createPluginSurfaceHostApiError('unavailable', ['automation_event_active_account_required']);
        }
        if (input.lifetimeSignal?.aborted || options?.signal?.aborted) return createPluginSurfaceHostApiError('unavailable', ['automation_event_open_aborted']);
        if (showHealthSetup) {
            const subject = MachineServiceHealthCheckSubjectV1Schema.safeParse(eventSeed.setupInput.subject);
            if (!subject.success || buildQualifiedPluginContributionKey(eventSeed.eventRef) !== buildQualifiedPluginContributionKey(HEALTH_CHECK_EVENT_REFS_V1.status)
                || !eventSeed.monitoringMachineId || eventSeed.sourceInstanceId !== createHealthCheckSourceInstanceIdV1(subject.data)) {
                return createPluginSurfaceHostApiError('invalid_payload', ['automation_event_seed_invalid']);
            }
            return showHealthSetup(input.accountLifetime, eventSeed)
                ? null
                : createPluginSurfaceHostApiError('unavailable', ['automation_event_navigation_unavailable']);
        }
        const route = prepareWorkflowSentenceEditorEntry({ name: '', eventSeed }, input.accountLifetime);
        if (route === null) return createPluginSurfaceHostApiError('stale_surface');
        try {
            (input.navigate ?? ((entry) => router.push(entry)))(route);
            return null;
        } catch {
            consumeWorkflowEditorDraftSeed(route.params.definitionDraftSeedId);
            return createPluginSurfaceHostApiError('unavailable', ['automation_event_navigation_unavailable']);
        }
    };
}

export function createPluginOpenAutomationEventHostApiHandler(input: Parameters<typeof createPluginOpenAutomationEventHandler>[0]): PluginSurfaceHostApiMethodHandler {
    const open = createPluginOpenAutomationEventHandler(input);
    return (request, options) => request.method === 'openAutomationEvent' ? open(request.payload, options)
        : createPluginSurfaceHostApiError('unsupported_method');
}
