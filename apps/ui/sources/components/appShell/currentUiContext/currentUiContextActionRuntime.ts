import { PluginActionSurfaceV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createPluginSurfaceActionFailureError, projectPluginActionFailure } from '@/components/plugins/surfaces/actionFailure';
import { projectActionExecuteFailure, withActionAutomationNoticesV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import type { CurrentUiContextVoiceActionSchemas, CurrentUiContextVoiceToolPort, CurrentUiContextVoiceInvocationOutcome } from './currentUiContextVoiceToolPort';
import type { PluginSurfaceActionInvocationSurface, PluginSurfaceHostActionBinding } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import type { CurrentUiContextReader } from './CurrentUiContextProvider';
import { canActivateCurrentUiContextMount, type CurrentUiContextMountedCommand } from './currentUiContextModel';
import { isVoiceDictationActionId } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { PluginError, type Disposable } from '@happier-dev/plugin-sdk';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { executeCapturedScopeContributedAction } from './contributedActionInvocation';
import type { CurrentUiContextCommandInvokeInput, CurrentUiContextCommandInvokeOutput, CurrentUiContextReadInput, CurrentUiContextRevealInput } from '@happier-dev/protocol/actions/actionSpecs';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { CURRENT_UI_CONTEXT_READ_ACTION_ID, CURRENT_UI_CONTEXT_REVEAL_ACTION_ID, isCurrentUiContextActionId } from '@happier-dev/protocol/actions/actionIds';

import { readSideChatRendererId } from './sideChatCurrentUiRoute';

/** Deliver an ordinary Action's typed settlement through its mounted command. */
export function projectActionResultForCurrentUiCommand(outcome: ActionExecuteResult): CurrentUiContextVoiceInvocationOutcome {
    if (!outcome.ok) {
        const details = PluginJsonValueV2Schema.safeParse(outcome.details);
        return {
            ...projectPluginActionFailure({ ...outcome, code: outcome.errorCode, message: outcome.error,
                details: details.success ? details.data : undefined }),
            errorCode: outcome.errorCode,
            actionFailure: projectActionExecuteFailure(outcome),
            automationNotices: outcome.automationNotices,
        };
    }
    return { ok: true, result: projectNativeJsonValueForTransport(outcome.result ?? null), automationNotices: outcome.automationNotices };
}

type PortFactory = (surface: PluginSurfaceActionInvocationSurface, hostAction?: PluginSurfaceHostActionBinding) => CurrentUiContextVoiceToolPort | null;
let mountedPortFactory: PortFactory | null = null;

/** UI intents resolve their exact published command, then use the ordinary admitted dispatcher. */
export async function executeMountedCurrentUiContextCommand(input: Readonly<{
    reader: CurrentUiContextReader | null;
    command: CurrentUiContextMountedCommand | undefined;
    input?: PluginUiJsonValueV1;
    /** The person's own press on the mounted control. An open details tab holds the current area for agents only. */
    pressedByPerson?: boolean;
    execute(actionId: 'ui.current_context.read' | 'ui.current_context.command.invoke', input: unknown): Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult> {
    const unavailable = (): ActionExecuteResult => ({ ok: false, errorCode: 'unsupported_action', error: 'current_ui_command_unavailable' });
    if (!input.reader || !input.command) return unavailable();
    const read = await input.execute('ui.current_context.read', {});
    if (!read.ok) return read;
    const snapshot = CurrentUiContextSnapshotV1Schema.safeParse(read.result);
    if (!snapshot.success) return unavailable();
    const descriptor = snapshot.data.commands.find(candidate => {
        const resolved = input.reader?.resolveCurrentUiCommand(candidate.id);
        return resolved != null && resolved.command === input.command && !resolved.retirementSignal.aborted;
    });
    if (!descriptor && input.pressedByPerson && snapshot.data.navigation.area === 'workspace' && input.command.kind === 'hostLocal') {
        return projectCurrentUiContextActionOutcome(await input.command.invoke({ signal: new AbortController().signal, input: input.input,
            context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }));
    }
    return descriptor ? input.execute('ui.current_context.command.invoke', { commandId: descriptor.id,
        ...(input.input === undefined ? {} : { input: input.input }) }) : unavailable();
}

/** Borrows the provider's reader/dispatcher for this AppShell lifetime, without copying its context. */
export function registerCurrentUiContextActionPort(createPort: PortFactory): () => void {
    mountedPortFactory = createPort;
    return () => { if (mountedPortFactory === createPort) mountedPortFactory = null; };
}

/** Declaration discovery shares the committed AppShell projection; the executor filters caller surfaces. */
export function listCurrentUiContextContributedActionDefinitions(
    selection?: Parameters<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>>[0],
): readonly ActionDefinitionSummaryV1[] {
    return mountedPortFactory?.('ui')?.listCurrentContributedActionDefinitions?.('allSurfaces', selection) ?? [];
}

/** The schemas of one Action from that same listing, for a caller that asks what the Action takes. */
export async function readCurrentUiContextContributedActionSchemas(
    id: string,
    signal?: AbortSignal,
): Promise<CurrentUiContextVoiceActionSchemas | null> {
    return await mountedPortFactory?.('ui')?.readCurrentContributedActionSchemas?.(id, signal, 'allSurfaces') ?? null;
}

/** Ordinary host reads observe through the same exact current registration as invocation. */
export async function observeCurrentUiContextContributedAction(
    request: Parameters<NonNullable<CurrentUiContextVoiceToolPort['observeAction']>>[0],
    hostAction: PluginSurfaceHostActionBinding,
): Promise<Disposable> {
    const surface = PluginActionSurfaceV2Schema.safeParse(hostAction.context?.surface);
    const port = surface.success ? mountedPortFactory?.(surface.data, hostAction) : null;
    if (!port?.observeAction || request.signal?.aborted || !request.isCurrent()) {
        throw new PluginError({ code: 'contributed_action_unavailable' });
    }
    return port.observeAction(request);
}

/** Typed host Actions resolve through the incumbent current record, never a second mount registry. */
export function readCurrentUiContextActionReader(context: Pick<ActionExecutorContext, 'surface' | 'signal'>,
    hostAction?: PluginSurfaceHostActionBinding): CurrentUiContextVoiceToolPort | null {
    const surface = PluginActionSurfaceV2Schema.safeParse(context.surface);
    return surface.success && surface.data !== 'plugin' && !context.signal?.aborted
        ? mountedPortFactory?.(surface.data, hostAction) ?? null : null;
}

/** A declared Settings operation borrows its exact current command; no focus or retained-controller fallback. */
export async function invokeCurrentUiContextSettingCommand(input: Readonly<{
    anchor: string;
    accountScope?: ServerAccountScope;
    context: ActionExecutorContext;
}>): Promise<boolean> {
    const port = readCurrentUiContextActionReader(input.context);
    if (!port || !input.accountScope) return false;
    const descriptor = port.readCurrentUiContext()?.commands.find(candidate => {
        const record = port.resolveCurrentUiCommand(candidate.id);
        const command = record?.command;
        return record && !record.retirementSignal.aborted && command?.kind === 'hostLocal'
            && command.setting?.anchor === input.anchor
            && areServerAccountScopesEqual(command.setting.scope, input.accountScope);
    });
    if (!descriptor) return false;
    return (await port.invokeCurrentUiCommand?.({ commandId: descriptor.id, signal: input.context.signal, context: input.context }))?.ok === true;
}

export async function executeCurrentUiContextAction(
    request: Parameters<NonNullable<ActionExecutorDeps['uiCurrentContextAction']>>[0]
        | Parameters<NonNullable<ActionExecutorDeps['accountHomeContinuationAction']>>[0]
        | Parameters<NonNullable<ActionExecutorDeps['voiceConversationAction']>>[0],
    hostAction?: PluginSurfaceHostActionBinding,
    currentUiPort?: CurrentUiContextVoiceToolPort | null,
    projection?: 'voice',
): Promise<ActionExecuteResult> {
    const route = isCurrentUiContextActionId(request.actionId) ? request.context.sideChatUiRouteV1 : undefined;
    const rendererUnavailable = () => ({ ok: false as const, errorCode: 'client_not_available', error: 'client_not_available' });
    if (route && (!route.rendererId || route.rendererId !== readSideChatRendererId())) return rendererUnavailable();
    const surface = PluginActionSurfaceV2Schema.safeParse(request.context.surface);
    // Declared field effects borrow the mounted UI reader, not generic plugin
    // current-context admission. The effect retains its original context below.
    const invocationSurface = surface.success
        ? surface.data === 'plugin' ? isVoiceDictationActionId(request.actionId) ? 'ui' : null : surface.data
        : null;
    const port = currentUiPort === undefined && invocationSurface
        ? mountedPortFactory?.(invocationSurface, hostAction)
        : currentUiPort;
    if (!port || request.context.signal?.aborted) {
        if (route) return rendererUnavailable();
        if (request.actionId.startsWith('ui.voice_global.dictation.')) return { ok: true,
            result: { status: 'unavailable', code: 'dictation_field_unmounted' } };
        return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_context_not_mounted' };
    }
    if (request.actionId.startsWith('ui.voice_global.')) {
        if (!isVoiceDictationActionId(request.actionId)) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return port.invokeVoiceDictation?.({ actionId: request.actionId, input: request.input as Readonly<{ commandId: string }>, context: request.context })
            ?? { ok: true, result: { status: 'unavailable', code: 'dictation_field_unmounted' } };
    }
    const requesterAccountId = request.context.expectedAccountId ?? request.context.runtimeAccountId;
    const requesterScope: ServerAccountScope | undefined = request.context.serverId && requesterAccountId
        ? { serverId: request.context.serverId, accountId: requesterAccountId }
        : undefined;
    if (request.actionId === CURRENT_UI_CONTEXT_READ_ACTION_ID) {
        const input = request.input as CurrentUiContextReadInput;
        const snapshot = port.readCurrentUiContext(route?.recordPin, requesterScope, input?.includeRevealTargets, projection);
        if (snapshot !== null) return { ok: true, result: snapshot };
        if (route) return rendererUnavailable();
        return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_context_unavailable' };
    }
    if (request.actionId === 'account.home_continuation.invoke') {
        return port.invokeAccountHomeContinuation?.({ input: request.input, context: request.context })
            ?? { ok: false, errorCode: 'unsupported_action', error: 'current_account_continuation_unavailable' };
    }
    if (request.actionId === CURRENT_UI_CONTEXT_REVEAL_ACTION_ID) {
        const { targetId, settingAnchor } = request.input as CurrentUiContextRevealInput;
        if (settingAnchor !== undefined) {
            if (port.readCurrentUiContext(route?.recordPin, requesterScope) === null) return rendererUnavailable();
            const { resolveSettingAnchorHref } = await import('@/components/settings/catalog/settingAnchorHref');
            const [href, { router }] = await Promise.all([resolveSettingAnchorHref(settingAnchor), import('expo-router')]);
            if (href === null) return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_target_unavailable' };
            const foreground = port.readCurrentUiContext(route?.recordPin, requesterScope);
            if (request.context.signal?.aborted || foreground === null) return rendererUnavailable();
            if (!canActivateCurrentUiContextMount(foreground)) return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_target_unavailable' };
            // The row marks itself on arrival, exactly as it does for a person who opened it from search.
            router.push(href as Parameters<typeof router.push>[0]);
            return { ok: true, result: { opening: true } };
        }
        const target = targetId === undefined ? null : port.resolveCurrentUiCommand(targetId, route?.recordPin, requesterScope, 'reveal');
        if (target?.command.kind !== 'hostReveal' || target.retirementSignal.aborted) {
            if ((route || requesterScope) && port.readCurrentUiContext(route?.recordPin, requesterScope) === null) return rendererUnavailable();
            return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_target_unavailable' };
        }
        target.command.reveal();
        return { ok: true, result: { revealed: true } };
    }
    // The ordinary Action executor has already admitted this strict input.
    const input = request.input as CurrentUiContextCommandInvokeInput;
    const outcome = await port.invokeCurrentUiCommand?.({ commandId: input.commandId, includeCommandTitle: true, signal: request.context.signal,
        ...(route?.recordPin ? { recordPin: route.recordPin } : {}),
        ...(requesterScope ? { recordScope: requesterScope } : {}),
        ...(input.input === undefined ? {} : { input: input.input }) });
    if (outcome?.ok) {
        const settlement = { ok: true, result: outcome.result ?? null } as const;
        // A nested approval defers settlement of the mounted command.
        if (isDeferredApprovalResult(settlement)) {
            return withActionAutomationNoticesV1(settlement, outcome.automationNotices);
        }
        const result: CurrentUiContextCommandInvokeOutput = {
            value: settlement.result,
            ...(outcome.commandTitle ? { commandTitle: outcome.commandTitle } : {}),
        };
        return withActionAutomationNoticesV1({ ok: true, result }, outcome.automationNotices);
    }
    if (outcome) return projectCurrentUiContextActionOutcome(outcome, outcome.code);
    return { ok: false, errorCode: 'unsupported_action', error: 'current_ui_command_unavailable' };
}

/** The generic executor borrows the mounted dispatcher, including its nested host services. */
export async function executeCurrentUiContextContributedAction(
    request: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0],
    hostAction: PluginSurfaceHostActionBinding,
    accountLifetime?: ServerAccountScopeLifetime,
): Promise<ActionExecuteResult> {
    // Session preparation already selected this exact live dispatcher. A
    // mounted AppShell is presentation, not a replacement execution origin.
    const retained = hostAction.context?.contributedActionInvocation;
    if (retained?.resume) return retained.resume(request, hostAction);
    const surface = PluginActionSurfaceV2Schema.safeParse(request.context.surface);
    const port = surface.success ? mountedPortFactory?.(surface.data, hostAction) : null;
    const invokeMounted = async (expectedOccurrenceId?: string): Promise<ActionExecuteResult> => {
        const input = PluginJsonValueV2Schema.safeParse(request.input ?? null);
        if (!port?.invokeAction || request.signal?.aborted || !input.success) {
            return { ok: false, errorCode: 'contributed_action_unavailable', error: 'current_ui_context_not_mounted', details: { actionHandlerInvocation: 'notStarted' } };
        }
        const expectedContributorOccurrenceId = request.context.expectedContributedActionOccurrenceId ?? expectedOccurrenceId;
        const outcome = await port.invokeAction({
            action: request.action,
            input: input.data,
            ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}),
            ...(expectedContributorOccurrenceId === undefined ? {} : { expectedContributorOccurrenceId }),
            ...(request.context.defaultSessionId ? { defaultSessionId: request.context.defaultSessionId } : {}),
            ...(request.requiredDangerLevel ? { requiredDangerLevel: request.requiredDangerLevel } : {}),
            ...(request.signal ? { signal: request.signal } : {}),
        });
        return projectCurrentUiContextActionOutcome(outcome);
    };
    if (accountLifetime && surface.success && surface.data === 'ui') {
        if (!port?.invokeAction || request.context.interactivePresentation === 'unavailable') {
            return executeCapturedScopeContributedAction(request, hostAction, accountLifetime);
        }
        if (request.clientId === undefined
            && request.context.actionCaller?.kind !== 'plugin' && !hostAction.context?.resourceActionInvocation) {
            return executeCapturedScopeContributedAction(request, hostAction, accountLifetime, {
                invoke: invokeMounted, bindActionNavigation: port.bindActionNavigation,
            });
        }
    }
    return invokeMounted();
}

/** Preserve the mounted dispatcher's authored settlement at every Action adapter. */
export function projectCurrentUiContextActionOutcome(
    outcome: CurrentUiContextVoiceInvocationOutcome,
    fallbackErrorCode = 'contributed_action_unavailable',
): ActionExecuteResult {
    if (outcome.ok) return withActionAutomationNoticesV1({ ok: true as const, result: outcome.result ?? null }, outcome.automationNotices);
    if (outcome.actionFailure) return outcome.actionFailure;
    const errorCode = outcome.code === 'outcome_unknown' ? PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE
        : outcome.errorCode ?? (outcome.code === 'denied' ? 'permission_denied' : fallbackErrorCode);
    const failure = normalizeActionExecutorThrownError(createPluginSurfaceActionFailureError({
        ...outcome, code: errorCode, reason: errorCode,
    }));
    return withActionAutomationNoticesV1({ ok: false, ...failure,
        ...(outcome.requestId === undefined ? {} : { requestId: outcome.requestId }),
        ...(outcome.effectAttempted === undefined ? {} : { effectAttempted: outcome.effectAttempted }),
        ...(outcome.actionHandlerInvocation ? { details: {
            ...(failure.details !== null && typeof failure.details === 'object' && !Array.isArray(failure.details) ? failure.details : {}),
            actionHandlerInvocation: outcome.actionHandlerInvocation,
        } } : {}),
    }, outcome.automationNotices);
}
