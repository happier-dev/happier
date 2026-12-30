import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type {
    PluginCancellationOptions,
    PluginReference,
} from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
    PLUGIN_UI_HOST_API_VERSION_V1,
    PluginUiExecuteActionRequestV1Schema,
} from '@happier-dev/protocol/plugins/ui';

import {
    dispatchPluginSurfaceAction,
    type PluginSurfaceContributedActionDescriptorResolver,
    type PluginSurfaceContributedActionTransport,
    type PluginSurfaceHostActionBinding,
} from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import {
} from '@/components/plugins/surfaces/pluginSurfaceFeedback';
import type { PluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { machinePluginStructuredMessageActionExecute } from '@/sync/ops/machineContributionRegistryProjection';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

export type AppShellPluginUiActionExecute = (
    machineId: string,
    opts: Parameters<typeof machinePluginStructuredMessageActionExecute>[1],
) => Promise<Awaited<ReturnType<typeof machinePluginStructuredMessageActionExecute>>>;

function invocationError(
    code: string,
    identity: Readonly<{ pluginId: string; contributionId: string; occurrenceId: string }>,
): PluginError {
    return new PluginError({
        code,
        details: {
            pluginId: identity.pluginId,
            contributionId: identity.contributionId,
            occurrenceId: identity.occurrenceId,
        },
    });
}

export function composeAppShellInvocationSignal(
    invocationSignal: AbortSignal,
    operationSignal: AbortSignal | undefined,
): Readonly<{ signal: AbortSignal; dispose(): void }> {
    if (!operationSignal || operationSignal === invocationSignal) {
        return Object.freeze({ signal: invocationSignal, dispose() {} });
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (invocationSignal.aborted || operationSignal.aborted) controller.abort();
    else {
        invocationSignal.addEventListener('abort', abort, { once: true });
        operationSignal.addEventListener('abort', abort, { once: true });
    }
    return Object.freeze({
        signal: controller.signal,
        dispose() {
            invocationSignal.removeEventListener('abort', abort);
            operationSignal.removeEventListener('abort', abort);
        },
    });
}

/**
 * AppShell-owned producer for non-mounted plugin UI operations (Voice).
 *
 * It is a **thin adapter over the canonical dispatcher** (plan §3.5): it owns
 * only transport plumbing — composing the caller's cancellation signal with the
 * invocation signal and shaping the failure as a public `PluginError`. It
 * contains no independent action parsing, policy evaluation, currentness
 * decision or result interpretation. All other UI methods fail closed because
 * there is no mounted surface or presentation target in this lifecycle.
 */
export function createAppShellPluginUiInvocationHost(input: Readonly<{
    pluginId: string;
    contributionId: string;
    occurrenceId: string;
    machineId: string;
    serverId?: string | null;
    /** Current raw V2 Action lookup supplied by the projection owner. */
    resolveContributedAction?: PluginSurfaceContributedActionDescriptorResolver;
    hostAction?: PluginSurfaceHostActionBinding;
    /** Reads the AppShell's incumbent destination binding at Action invocation time. */
    readNavigationBinding?: () => PluginSurfaceDestinationNavigationBinding | null | undefined;
    signal: AbortSignal;
    timeoutMs?: number;
    isCurrent(): boolean;
    execute?: AppShellPluginUiActionExecute;
    /** Admitted UI projection; resolves declared confirmation wording. */
    pluginUiProjection?: PluginUiProjectionModel | null;
}>): PluginUiHostApi {
    const identity = Object.freeze({
        pluginId: input.pluginId,
        contributionId: input.contributionId,
        occurrenceId: input.occurrenceId,
    });
    const clientActionOpenSurface: PluginSurfaceDestinationNavigationBinding['openSurface'] | undefined = input.readNavigationBinding
        ? (request) => {
            const binding = input.readNavigationBinding?.();
            return binding
                ? binding.openSurface(request)
                : { ok: false, code: 'unavailable', reason: 'plugin_surface_open_unavailable' };
        }
        : undefined;
    const hostAction: PluginSurfaceHostActionBinding = input.hostAction ?? {
        execute: createFrontDoorActionExecute(),
        context: { serverId: input.serverId ?? undefined,
            externalActionTarget: { kind: 'machine', machineId: input.machineId } },
    };
    const clientAction = Object.freeze({
        ...(clientActionOpenSurface ? { openSurface: clientActionOpenSurface } : {}),
    });
    const unavailable = (): never => {
        throw invocationError('plugin_ui_method_unavailable', identity);
    };
    const executeAction = async (
        action: PluginReference,
        actionInput?: JsonValue,
        options?: PluginCancellationOptions,
    ): Promise<JsonValue> => {
        const operation = composeAppShellInvocationSignal(input.signal, options?.signal);
        try {
            const actionRequest = PluginUiExecuteActionRequestV1Schema.safeParse({
                action,
                ...(actionInput === undefined ? {} : { input: actionInput }),
            });
            if (!actionRequest.success) {
                throw invocationError('plugin_surface_action_reference_invalid', identity);
            }
            const outcome = await dispatchPluginSurfaceAction({
                // Voice has a caller-local Action namespace but no mounted UI
                // surface. Supplying a contribution id/binding here would
                // manufacture the mounted provenance arm, which is invalid on
                // the truthful `voice` execution surface.
                callerPluginId: input.pluginId,
                action: actionRequest.data.action,
                ...(actionRequest.data.input === undefined ? {} : { input: actionRequest.data.input }),
                ...(input.resolveContributedAction
                    ? { resolveContributedAction: input.resolveContributedAction }
                    : {}),
                clientAction,
                hostAction,
                invocationSurface: 'voice',
                contributedAction: {
                    machineId: input.machineId,
                    serverId: input.serverId ?? null,
                    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
                    ...(input.execute
                        ? { execute: input.execute as PluginSurfaceContributedActionTransport }
                        : {}),
                },
                signal: operation.signal,
                isCurrent: input.isCurrent,
            });
            if (!outcome.ok) throw invocationError(outcome.reason, identity);
            return outcome.result as JsonValue;
        } finally {
            operation.dispose();
        }
    };

    return Object.freeze({
        version: () => Object.freeze({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: 1,
            methods: Object.freeze(['executeAction'] as const),
        }),
        context: async () => unavailable(),
        setPageNavigation: async () => unavailable(),
        openResource: async () => unavailable(),
        widgetArea: async () => unavailable(),
        actionControl: async () => unavailable(),
        readEntityDragItem: async () => unavailable(),
        updateEntityDragDrop: async () => unavailable(),
        watchEntityDragDrop: async () => unavailable(),
        watchContext: unavailable,
        publishCurrentUiContext: unavailable,
        watchResource: async () => unavailable(),
        activeComposer: async () => unavailable(),
        readComposer: async () => unavailable(),
        readDiscussionComposer: async () => unavailable(),
        watchComposer: async () => unavailable(),
        applyComposer: async () => unavailable(),
        focusComposer: async () => unavailable(),
        setComposerDecorations: async () => unavailable(),
        acquireComposerInputLock: async () => unavailable(),
        pickComposerMedia: async () => unavailable(),
        inspectComposerContent: async () => unavailable(),
        releaseComposerContent: async () => unavailable(),
        readSession: async () => unavailable(),
        readMachineDisplayName: async () => ({ status: 'unavailable' as const }),
        readStoredImage: async () => unavailable(),
        watchSession: async () => unavailable(),
        watchLiveStream: async () => unavailable(),
        watchPresence: async () => unavailable(),
        respondToSessionPermission: async () => unavailable(),
        selectActionInput: async () => unavailable(),
        openNewSession: async () => unavailable(),
        openSideChat: async () => unavailable(),
        openAutomationEvent: async () => unavailable(),
        revealSessionInput: async () => unavailable(),
        pickWorkspaceFile: async () => unavailable(),
        openConnectedAccounts: async () => unavailable(),
        openManagedMachineConfiguration: async () => unavailable(),
        openDeployment: async () => unavailable(),
        settleEphemeralInput: async () => unavailable(),
        executeAction: executeAction as PluginUiHostApi['executeAction'],
        downloadFile: async () => unavailable(),
        admitAction: async () => unavailable(),
        readResource: async () => unavailable(),
        statOpenableContent: async () => unavailable(),
        watchOpenableContent: async () => unavailable(),
        readOpenableContent: async () => unavailable(),
        openSurface: async () => unavailable(),
        replacePageLocation: async () => unavailable(),
        setUnsavedChanges: async () => unavailable(),
        deviceState: async () => unavailable(),
        notify: async () => unavailable(),
        confirm: async () => unavailable(),
        diagnostic: () => {},
        readClipboard: async () => unavailable(),
        writeClipboard: async () => unavailable(),
        openExternalLink: async () => unavailable(),
    });
}
