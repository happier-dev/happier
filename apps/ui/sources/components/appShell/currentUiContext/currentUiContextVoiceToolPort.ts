import * as React from 'react';
import type { Disposable } from '@happier-dev/plugin-sdk';
import type { BaseModalConfig } from '@/modal/types';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { MessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { ACTION_INVOKE_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { isPinnedCurrentUiContributedChildActionV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import type { ActionDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { AccountHomeContinuationInputV1 } from '@happier-dev/protocol/actions';
import { voiceDictationOperation, type VoiceDictationActionId } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { PluginJsonValueV2Schema, type PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type {
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { createAppShellClientActionAdmissionSource, useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
    usePluginSurfaceDestinationNavigationBinding,
    type PluginSurfaceDestinationNavigationBinding,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import {
    dispatchPluginSurfaceAction,
    isPluginSurfaceClientActionOccurrencePinned,
    type PluginSurfaceHostActionBinding,
    type PluginSurfaceHostActionExecute,
    type PluginSurfaceActionInvocationSurface,
    type DispatchPluginSurfaceActionInput,
    type PluginSurfaceActionDispatchOutcome,
} from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { PluginUiClientActionAdmissionSource } from '@/components/plugins/reactNative/clientActionAdmission';
import { observeCurrentContributedAction } from './contributedActionObservation';
import {
    createPluginUiProjectedActionResolver,
    isPluginProjectedActionExecutable,
    type PluginUiProjectionModel,
    type PluginUiActionProjection,
} from '@/sync/domains/plugins/ui/projection';
import { prepareCurrentAppShellMachineAction, readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection, type AppShellPluginUiProjectionRead } from '@/components/appShell/plugins/committedPluginUiProjection';
import { projectedActionToDefinition } from './contributedActionDefinition';
import { machinePluginActionSchemasRead } from '@/sync/ops/machineContributionRegistryProjection';
import type { PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { PluginAccountExecutionAdmission } from '@/sync/domains/plugins/availability/reader';
import { registerCurrentUiContextActionPort } from './currentUiContextActionRuntime';
import { useCurrentUiContextCommandBridge } from './CurrentUiContextCommands';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { withSpokenActionAuthority } from '@/voice/tools/executeSpokenAction';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { PluginActionSurfaceV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { unavailable } from './currentUiContextVoiceToolBinding';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveCurrentContributedAction as resolveCurrentAction, isResolvedContributedActionCurrent as isResolvedActionCurrent,
    acquireCurrentContributedAction,
    type CurrentContributedAction as CurrentUiContextVoiceResolvedAction } from './contributedActionInvocation';
export { bindCurrentUiContextVoiceToolPortToAdmission } from './currentUiContextVoiceToolBinding';

import {
    useOptionalCurrentUiContextReader,
    type CurrentUiContextReader,
    type CurrentUiContextResolvedCommand,
} from './CurrentUiContextProvider';

/**
 * The bounded settlement that the current-UI owner can give a Voice effect.
 * It deliberately omits the resolved semantic command, its input, and host
 * diagnostics: those remain local to the current-context and Action owners.
 */
export type CurrentUiContextVoiceInvocationOutcome = Pick<ActionExecuteResult, 'automationNotices'> & (
    | Readonly<{ ok: true; result?: PluginUiJsonValueV1; commandTitle?: string }>
    | Readonly<{ ok: false; code: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['code'] | 'outcome_unknown'; errorCode?: string; actionHandlerInvocation?: 'notStarted';
        message?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['message'];
        retryable?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['retryable'];
        remediation?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['remediation'];
        details?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['details'];
        requestId?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['requestId'];
        effectAttempted?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['effectAttempted'];
        failureCause?: Extract<PluginSurfaceActionDispatchOutcome, { ok: false }>['failureCause'];
        /** Host-local Actions already settled in the public failure contract. */
        actionFailure?: ActionExecuteFailure }>);

export type CurrentUiContextVoiceCommandInvocationInput = Readonly<{
    commandId: string;
    recordPin?: Parameters<CurrentUiContextReader['readCurrentUiContext']>[0];
    recordScope?: Parameters<CurrentUiContextReader['readCurrentUiContext']>[1];
    includeCommandTitle?: true;
    input?: PluginUiJsonValueV1;
    signal?: AbortSignal;
    /** Host-private Settings ingress retains its admitted caller through the same mounted command. */
    context?: ActionExecutorContext;
    spokenActionRequest?: DispatchPluginSurfaceActionInput['spokenActionRequest'];
}>;

export type CurrentUiContextVoiceActionInvocationInput = Readonly<{
    action: PluginContributionIdentityV1;
    spokenActionRequest?: DispatchPluginSurfaceActionInput['spokenActionRequest'];
    input?: PluginUiJsonValueV1;
    messageActionReference?: MessageActionReferenceV1;
    signal?: AbortSignal;
    expectedContributorOccurrenceId?: string;
    defaultSessionId?: string;
    requiredDangerLevel?: 'safe';
}>;

/**
 * The client-local current-context port carried into a Voice attempt. The
 * reader is sufficient for explicit reads; the optional effect members are
 * supplied only by the AppShell bridge that can delegate to the incumbent
 * navigation and Action owners. No consumer can recover semantic payloads
 * from an opaque command ID through this type.
 */
/** One contributed Action's declared schemas, read on demand (never listed). */
export type CurrentUiContextVoiceActionSchemas = Readonly<{
    inputSchema: PluginJsonSchemaV2;
    outputSchema?: PluginJsonSchemaV2;
}>;

export type CurrentUiContextVoiceToolPort = CurrentUiContextReader & Readonly<{
    /** Host-private React composition for client dialogs opened by an Action. */
    commandBridge?: BaseModalConfig['commandBridge'];
    invokeVoiceDictation?: (request: Readonly<{ actionId: VoiceDictationActionId; input: Readonly<{ commandId: string }>; context: ActionExecutorContext }>) => Promise<ActionExecuteResult>;
    /** Only the ordinary typed Action may reach this admitted mounted effect. */
    invokeAccountHomeContinuation?: (request: Readonly<{ input: AccountHomeContinuationInputV1; context: ActionExecutorContext }>) => Promise<ActionExecuteResult>;
    listCurrentContributedActionDefinitions?: (
        selection?: 'allSurfaces',
        exact?: Parameters<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>>[0],
    ) => readonly ActionDefinitionSummaryV1[];
    readCurrentContributedActionSchemas?: (
        id: string,
        signal?: AbortSignal,
        selection?: 'allSurfaces',
    ) => Promise<CurrentUiContextVoiceActionSchemas | null>;
    invokeCurrentUiCommand?: (
        input: CurrentUiContextVoiceCommandInvocationInput,
    ) => Promise<CurrentUiContextVoiceInvocationOutcome>;
    invokeAction?: (
        input: CurrentUiContextVoiceActionInvocationInput,
    ) => Promise<CurrentUiContextVoiceInvocationOutcome>;
    bindActionNavigation?: (isCurrent: () => boolean, scope?: ServerAccountScope) => PluginSurfaceOpenHandler;
    /** Ordinary host dependency observation, not a Voice-attempt capability. */
    observeAction?: (input: CurrentUiContextVoiceActionInvocationInput & Readonly<{
        invalidate(): void;
        isCurrent(): boolean;
    }>) => Promise<Disposable>;
}>;

type CurrentUiContextVoiceToolPortInput = Readonly<{
    commandBridge?: BaseModalConfig['commandBridge'];
    /** Voice callers omit this; ordinary host Actions retain their real surface. */
    invocationSurface?: PluginSurfaceActionInvocationSurface;
    hostAction?: PluginSurfaceHostActionBinding;
    reader: CurrentUiContextReader;
    /** Reads the latest AppShell projection at an effect boundary. */
    readProjection: () => PluginUiProjectionModel | null;
    clientExecutableAdmission?: PluginUiClientActionAdmissionSource;
    /** Reads the incumbent app-target navigation binding at an effect boundary. */
    readNavigationBinding: () => PluginSurfaceDestinationNavigationBinding | null;
}>;

function stale(): CurrentUiContextVoiceInvocationOutcome {
    return { ok: false, code: 'stale_surface' };
}

function internalError(): CurrentUiContextVoiceInvocationOutcome {
    return { ok: false, code: 'internal_error' };
}

function resolveListedAction(
    readProjection: () => PluginUiProjectionModel | null,
    action: PluginProjectedActionV2,
    surface: PluginSurfaceActionInvocationSurface | 'allSurfaces',
): CurrentUiContextVoiceResolvedAction | null {
    if (!isPluginProjectedActionExecutable(action) || surface !== 'allSurfaces' && !action.surfaces.includes(surface)) return null;
    const resolved = resolveCurrentAction(readProjection, {
        pluginId: action.pluginId,
        localId: action.id,
    });
    return resolved?.action === action ? resolved : null;
}

function readDeclaredActionSchemas(declaration: Pick<PluginActionContributionV2, 'inputSchema' | 'resultSchema'> | undefined): CurrentUiContextVoiceActionSchemas | null {
    return declaration ? Object.freeze({ inputSchema: declaration.inputSchema ?? {},
        ...(declaration.resultSchema === undefined ? {} : { outputSchema: declaration.resultSchema }) }) : null;
}

function readAccountDeclaredAction(selected: PluginAccountExecutionAdmission, localId: string,
    surface: PluginSurfaceActionInvocationSurface | 'allSurfaces'): PluginActionContributionV2 | undefined {
    return selected.kind !== 'available' ? undefined : selected.manifest.contributes.actions.find(({ id, surfaces }) => id === localId
        && (surface === 'allSurfaces' || surfaces.includes(surface)));
}

/**
 * Reads schemas for the exact listed occurrence: admitted Account declaration
 * or the existing projecting-Machine reader. The listing never carries them.
 * A retained Machine projection can remain visible after it can no longer describe the Action.
 */
async function readCurrentContributedActionSchemas(
    readProjection: () => PluginUiProjectionModel | null,
    admission: PluginUiClientActionAdmissionSource | undefined,
    id: string,
    signal: AbortSignal | undefined,
    surface: PluginSurfaceActionInvocationSurface | 'allSurfaces',
): Promise<CurrentUiContextVoiceActionSchemas | null> {
    if (signal?.aborted) return null;
    const identity = parseQualifiedPluginActionId(id);
    if (!identity) return null;
    const action = createPluginUiProjectedActionResolver(readProjection()?.actionsById)(identity);
    const resolved = action ? resolveListedAction(readProjection, action, surface) : null;
    if (!resolved) {
        const lifetime = admission?.read()?.accountLifetime;
        if (!lifetime?.isCurrent()) return null;
        const selected = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution(identity.pluginId);
        return signal?.aborted || !lifetime.isCurrent() ? null
            : readDeclaredActionSchemas(readAccountDeclaredAction(selected, identity.localId, surface));
    }
    if (resolved.kind === 'account') {
        const lifetime = resolved.accountRegistration.registration.accountLifetime;
        const selected = !resolved.action.accountActionDeclaration && lifetime
            ? await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution(identity.pluginId) : null;
        if (signal?.aborted || !isResolvedActionCurrent(readProjection, identity, resolved)) return null;
        const declaration = resolved.action.accountActionDeclaration ?? (selected?.kind === 'available'
            && selected.custodyId === resolved.action.occurrenceId
            ? selected.manifest.contributes.actions.find(action => action.id === identity.localId) : undefined);
        return readDeclaredActionSchemas(declaration);
    }
    const read = await machinePluginActionSchemasRead(resolved.origin.machineId, {
        serverId: resolved.origin.serverId,
        expectedOccurrenceId: resolved.action.occurrenceId,
        qualifiedActionId: buildQualifiedPluginContributionKey(identity),
        ...(signal ? { signal } : {}),
    });
    if (!read.supported || !read.result.ok) return null;
    return Object.freeze({
        inputSchema: read.result.inputSchema ?? {},
        ...(read.result.outputSchema === undefined ? {} : { outputSchema: read.result.outputSchema }),
    });
}

function listCurrentContributedActionDefinitions(
    readProjection: () => PluginUiProjectionModel | null,
    admission: PluginUiClientActionAdmissionSource | undefined,
    surface: PluginSurfaceActionInvocationSurface | 'allSurfaces' = 'voice',
    selection?: Parameters<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>>[0],
): readonly ActionDefinitionSummaryV1[] {
    const projection = readProjection();
    if (!projection) return [];
    const readSnapshot = () => projection;
    const identity = selection ? parseQualifiedPluginActionId(selection.id) : null;
    if (identity) {
        const selected = createPluginUiProjectedActionResolver(projection.actionsById)(identity);
        if (selected && resolveListedAction(readSnapshot, selected, surface)) {
            return [projectedActionToDefinition(selected, projection)];
        }
        const lifetime = admission?.read()?.accountLifetime;
        const execution = lifetime?.isCurrent() ? readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(identity.pluginId) : null;
        const declaration = execution ? readAccountDeclaredAction(execution, identity.localId, surface) : undefined;
        return execution?.kind === 'available' && declaration ? [projectedActionToDefinition({ ...declaration,
            pluginId: identity.pluginId, occurrenceId: execution.custodyId, available: true }, projection)] : [];
    }
    if (selection) return [];
    return Object.values(projection.actionsById)
        .filter((action) => resolveListedAction(readSnapshot, action, surface) !== null)
        .map((action) => projectedActionToDefinition(action, projection))
        .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The opaque ID is valid only while this exact private command record remains
 * the provider-local current record. It is deliberately a data/currentness
 * comparison, never a retained callback or an independently-owned registry.
 */
function isResolvedCommandCurrent(
    reader: CurrentUiContextReader,
    resolved: CurrentUiContextResolvedCommand,
    recordPin?: CurrentUiContextVoiceCommandInvocationInput['recordPin'],
    recordScope?: CurrentUiContextVoiceCommandInvocationInput['recordScope'],
): boolean {
    const current = reader.resolveCurrentUiCommand(resolved.id, recordPin, recordScope);
    return current !== null
        && current.id === resolved.id
        && current.command === resolved.command;
}

/**
 * AppShell-side bridge for the provider-local current-context reader. It owns
 * no navigation state or Action policy: opaque commands are re-resolved at the
 * reader and then delegated to the incumbent navigation/Action owners.
 */
export function createCurrentUiContextVoiceToolPort(
    providedInput: CurrentUiContextVoiceToolPortInput,
): CurrentUiContextVoiceToolPort {
    const context = providedInput.hostAction?.context;
    const scope = context?.serverId && context.expectedAccountId ? {
        serverId: resolveServerProfileScopeIdForIdentifier(context.serverId), accountId: context.expectedAccountId,
    } : null;
    // A mounted reader supplies presentation, never a substitute Account or
    // Action origin for a host invocation that already captured its scope.
    const input = scope ? { ...providedInput,
        readProjection: context?.contributedActionInvocation?.readProjection
            ?? (() => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true })),
    } : providedInput;
    const bindActionNavigation = (isCurrent: () => boolean, sourceAccount?: ServerAccountScope): PluginSurfaceOpenHandler =>
        async surfaceRequest => {
            const retired = { ok: false, code: 'stale_surface', reason: 'current_ui_action_retired' } as const;
            if (!isCurrent()) return retired;
            const navigation = input.readNavigationBinding();
            if (!navigation) {
                return { ok: false, code: 'unavailable', reason: 'current_ui_navigation_unavailable' };
            }
            if (!isCurrent()) return retired;
            try {
                return await navigation.openSurface(surfaceRequest, sourceAccount);
            } catch {
                return isCurrent()
                    ? { ok: false, code: 'internal_error', reason: 'current_ui_navigation_failed' }
                    : retired;
            }
        };
    const invokeProjectedAction = async (
        request: CurrentUiContextVoiceActionInvocationInput,
        isCallerCurrent: () => boolean,
        includeCurrentUiContext: boolean,
        readObservation?: DispatchPluginSurfaceActionInput['readObservation'],
        onInvocationAdmitted?: DispatchPluginSurfaceActionInput['onInvocationAdmitted'],
    ): Promise<CurrentUiContextVoiceInvocationOutcome> => {
        if (request.signal?.aborted) return unavailable();
        // One-shot catalog reads can arrive before their Account executable.
        // Join the same push-driven startup settlement as observed reads.
        const resolved = await acquireCurrentContributedAction({ readProjection: input.readProjection,
            identity: request.action, admission: input.clientExecutableAdmission, scope,
            signal: request.signal, isCurrent: isCallerCurrent });
        if (!resolved) return unavailable();
        if (request.expectedContributorOccurrenceId !== undefined && request.expectedContributorOccurrenceId !== resolved.action.occurrenceId) {
            return { ok: false, code: 'stale_surface', errorCode: 'plugin_action_generation_retired', actionHandlerInvocation: 'notStarted' };
        }
        const resource = input.hostAction?.context?.resourceActionInvocation;
        const executePinnedChild = context?.executeOrdinaryChildAction;
        const retainedInvocation = input.hostAction?.context?.contributedActionInvocation;
        const occurrenceBinding = {
            ...retainedInvocation?.caller,
            expectedContributorOccurrenceId: request.expectedContributorOccurrenceId,
            hostAction: input.hostAction,
            resourceCaller: resource?.resourceCaller,
            contributedAction: retainedInvocation?.contributedAction,
        };
        const followsAccountPublication = resolved.action.execution.target === 'client'
            && !isPluginSurfaceClientActionOccurrencePinned(occurrenceBinding);
        const admittedAccountLifetime = followsAccountPublication
            ? retainedInvocation?.caller.actionAccountLifetime ?? input.clientExecutableAdmission?.read()?.accountLifetime
            : undefined;
        const actionAccountLifetime = admittedAccountLifetime
            && (!scope || areServerAccountScopesEqual(scope, admittedAccountLifetime.scope))
            ? admittedAccountLifetime : undefined;
        const serverId = followsAccountPublication
            ? actionAccountLifetime?.scope.serverId ?? scope?.serverId : resolved.origin.serverId;
        const currentSessionId = input.reader.readCurrentSessionId?.() ?? null;
        const sessionId = request.defaultSessionId ?? request.messageActionReference?.sessionId ?? currentSessionId;
        // Only an implicit viewed-Session binding retires on navigation. An
        // explicitly invoking Session (or a global Action) does not borrow it.
        const followsViewedSession = includeCurrentUiContext
            || ((input.invocationSurface ?? 'voice') === 'voice'
                && request.defaultSessionId === undefined && resolved.action.scopes.includes('session'));
        // Observe this invocation through the existing committed-context owner.
        // Equality alone would revive an old binding after Session A → B → A.
        const sessionRetirement = new AbortController();
        const checkSession = () => {
            if (followsViewedSession && (input.reader.readCurrentSessionId?.() ?? null) !== currentSessionId) sessionRetirement.abort();
        };
        const unsubscribe = input.reader.subscribe(checkSession);
        const mergedSignal = mergeAbortSignals([sessionRetirement.signal, request.signal]);
        checkSession();
        const accountRegistration = resolved.kind === 'account' ? resolved.accountRegistration.registration : undefined;
        const isCurrent = (): boolean => (
            !mergedSignal.signal.aborted
            && (!followsViewedSession || (input.reader.readCurrentSessionId?.() ?? null) === currentSessionId)
            && isCallerCurrent()
            && (actionAccountLifetime?.isCurrent() !== false)
            && (followsAccountPublication || (accountRegistration
                ? accountRegistration.lifecycle.isCurrent() && accountRegistration.accountLifetime?.isCurrent() !== false
                : isResolvedActionCurrent(input.readProjection, request.action, resolved)))
        );
        if (!isCurrent()) {
            unsubscribe();
            mergedSignal.dispose();
            return stale();
        }
        try {
            const origin = PluginActionSurfaceV2Schema.safeParse(input.hostAction?.context?.actionCaller?.kind === 'plugin'
                ? input.hostAction.context.actionCaller.originSurface : undefined);
            const outcome = await dispatchPluginSurfaceAction({
                action: request.action,
                ...(request.spokenActionRequest ? { spokenActionRequest: request.spokenActionRequest } : {}),
                ...(input.hostAction?.context?.invocationServices?.connectedAccountPurposeBinding
                    ? { connectedAccountPurposeBinding: input.hostAction.context.invocationServices.connectedAccountPurposeBinding } : {}),
                ...(input.hostAction?.context?.invocationServices?.managedBootstrapCredential
                    ? { managedBootstrapCredential: input.hostAction.context.invocationServices.managedBootstrapCredential } : {}),
                ...(request.input === undefined ? {} : { input: request.input }),
                ...retainedInvocation?.caller,
                expectedContributorOccurrenceId: request.expectedContributorOccurrenceId,
                ...(actionAccountLifetime ? { actionAccountLifetime, readPluginUiProjection: input.readProjection } : {}),
                settleContributedAction: actionAccountLifetime ? async (identity, { signal }) => {
                    const current = await acquireCurrentContributedAction({ readProjection: input.readProjection,
                        identity, admission: input.clientExecutableAdmission, scope, signal, isCurrent });
                    return current ? { ok: true, binding: undefined } : {
                        ok: false, code: 'unavailable', reason: 'plugin_surface_client_action_unavailable',
                        actionHandlerInvocation: 'notStarted',
                    };
                } : undefined,
                ...(onInvocationAdmitted ? { onInvocationAdmitted } : {}),
                ...(onInvocationAdmitted && scope && context?.actionCaller?.kind === 'session'
                    && isPinnedCurrentUiContributedChildActionV1(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID,
                        ACTION_INVOKE_ACTION_ID_V1, context.sideChatUiRouteV1)
                    ? { admittedDaemonChild: { source: 'pinnedCommand', execute: executePinnedChild
                        ? (actionId, childInput, options) => executePinnedChild(actionId, childInput, {
                            ...options, serverId: context.serverId, expectedAccountId: scope.accountId,
                        }) : null } }
                    : {}),
                ...(resource ? { resourceCaller: resource.resourceCaller,
                    callerPluginId: resource.resourceCaller?.pluginId,
                    requiredReadOnly: resource.requiredReadOnly, readObservation: resource.readObservation } : {}),
                ...(readObservation ? { requiredReadOnly: true, readObservation } : {}),
                requiredDangerLevel: request.requiredDangerLevel,
                resolveContributedAction: (identity) => (
                    createPluginUiProjectedActionResolver(input.readProjection()?.actionsById)(identity)
                ),
                invocationSurface: input.invocationSurface ?? 'voice',
                ...(origin.success && origin.data !== 'plugin' ? { originSurface: origin.data } : {}),
                hostAction: {
                    execute: input.hostAction?.execute ?? createFrontDoorActionExecute(),
                    context: withSpokenActionAuthority({
                        ...input.hostAction?.context,
                        ...(input.hostAction?.context?.sessionTargetsV1 ? {} : serverId ? { serverId } : {}),
                        ...(sessionId ? { defaultSessionId: sessionId } : {}),
                    }, request.spokenActionRequest?.turnOrigin),
                },
                pluginUiProjection: input.readProjection(),
                clientAction: retainedInvocation?.clientAction ?? {
                    ...(sessionId ? { sessionId } : {}),
                    ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}),
                    openSurface: bindActionNavigation(isCurrent),
                    ...(includeCurrentUiContext
                        ? {
                            currentUiContext: () => isCurrent()
                                ? input.reader.readCurrentUiContext()
                                : null,
                        }
                        : {}),
                },
                ...(resolved.kind === 'machine' && resolved.action.execution.target === 'daemon'
                    ? {
                        contributedAction: retainedInvocation?.contributedAction ?? {
                            ...(sessionId ? { sessionId } : {}),
                            ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}),
                            machineId: resolved.origin.machineId,
                            serverId: resolved.origin.serverId,
                        },
                    }
                    : {}),
                signal: resource ? resource.signal : retainedInvocation?.signal ?? mergedSignal.signal,
                isCurrent: () => isCurrent() && resource?.isCurrent?.() !== false && retainedInvocation?.isCurrent?.() !== false,
            });
            if (outcome.ok) return { ok: true, result: outcome.result,
                ...(outcome.automationNotices ? { automationNotices: outcome.automationNotices } : {}) };
            const requestId = outcome.requestId ?? input.hostAction?.context?.actionRequestId;
            const author = {
                ...(outcome.automationNotices ? { automationNotices: outcome.automationNotices } : {}),
                ...(outcome.message === undefined ? {} : { message: outcome.message }),
                ...(outcome.retryable === undefined ? {} : { retryable: outcome.retryable }),
                ...(outcome.remediation === undefined ? {} : { remediation: outcome.remediation }),
                ...(outcome.details === undefined ? {} : { details: outcome.details }),
                ...(requestId ? { requestId } : {}),
                ...(outcome.effectAttempted === undefined ? {} : { effectAttempted: outcome.effectAttempted }),
                ...(outcome.failureCause === undefined ? {} : { failureCause: outcome.failureCause }),
            };
            if (outcome.reason === 'plugin_ui_action_outcome_unknown') {
                // An issued effect remains indeterminate even if its UI binding
                // retired while the acknowledgement was lost. Voice custody
                // retains this canonical terminal result by stable effect ID.
                return { ok: false, code: 'outcome_unknown', ...author };
            }
            return { ok: false, code: outcome.code, errorCode: outcome.reason, ...author,
                ...(outcome.actionHandlerInvocation ? { actionHandlerInvocation: outcome.actionHandlerInvocation } : {}) };
        } catch {
            return isCurrent() ? internalError() : stale();
        } finally {
            unsubscribe();
            mergedSignal.dispose();
        }
    };

    const invokeAction = async (
        request: CurrentUiContextVoiceActionInvocationInput,
    ): Promise<CurrentUiContextVoiceInvocationOutcome> => (
        invokeProjectedAction(request, () => true, false)
    );

    const observeAction: NonNullable<CurrentUiContextVoiceToolPort['observeAction']> = request => observeCurrentContributedAction({
        request, readProjection: input.readProjection, admission: input.clientExecutableAdmission, scope,
        invoke: (observation, signal, isCurrent) => invokeProjectedAction({ ...request, signal }, isCurrent, false, observation),
    });

    const invokeResolvedCurrentUiCommand = async (
        request: CurrentUiContextVoiceCommandInvocationInput,
        resolved: CurrentUiContextResolvedCommand,
    ): Promise<CurrentUiContextVoiceInvocationOutcome> => {
        const isCurrent = (): boolean => (
            request.signal?.aborted !== true
            && isResolvedCommandCurrent(input.reader, resolved, request.recordPin, request.recordScope)
        );
        if (!isCurrent()) return stale();

        // This parameterized command is consumed only by its typed origin Actions.
        if (resolved.command.kind === 'pluginExecutionOrigin' || resolved.command.kind === 'hostReveal') return unavailable();

        if (resolved.command.kind === 'voiceDictation') {
            const command = resolved.command;
            const mergedSignal = mergeAbortSignals([resolved.retirementSignal, request.signal]);
            try {
                const execute = input.hostAction?.execute ?? (async (...args: Parameters<PluginSurfaceHostActionExecute>) => {
                    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                    return createDefaultActionExecutor().execute(...args);
                });
                if (!isCurrent() || !command.account.isCurrent()) return stale();
                const result = await execute(`ui.voice_global.dictation.${command.operation}`, { commandId: resolved.id }, {
                    ...input.hostAction?.context, surface: input.invocationSurface ?? 'voice', signal: mergedSignal.signal,
                });
                if (!result.ok) return { ok: false, code: 'denied', errorCode: result.errorCode };
                const payload = PluginJsonValueV2Schema.safeParse(result.result ?? null);
                return payload.success ? { ok: true, result: payload.data } : internalError();
            } finally { mergedSignal.dispose(); }
        }

        if (resolved.command.kind === 'accountHomeContinuation') {
            const command = resolved.command;
            const mergedSignal = mergeAbortSignals([resolved.retirementSignal, request.signal]);
            try {
                const execute = input.hostAction?.execute ?? (async (...args: Parameters<PluginSurfaceHostActionExecute>) => {
                    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                    return await createDefaultActionExecutor().execute(...args);
                });
                if (!isCurrent() || !command.account.isCurrent()) return stale();
                const result = await execute('account.home_continuation.invoke', {
                    commandId: resolved.id, operation: command.operation,
                    ...(command.operation === 'choose' ? { homeServerIdentityId: command.homeServerIdentityId } : {}),
                }, { ...input.hostAction?.context, surface: input.invocationSurface ?? 'voice', signal: mergedSignal.signal });
                if (!result.ok) return { ok: false, code: 'denied', errorCode: result.errorCode };
                const payload = PluginJsonValueV2Schema.safeParse(result.result ?? null);
                return payload.success ? { ok: true, result: payload.data } : internalError();
            } finally { mergedSignal.dispose(); }
        }

        if (resolved.command.kind === 'hostLocal') {
            const mergedSignal = mergeAbortSignals([resolved.retirementSignal, request.signal]);
            try {
                if (!isCurrent() || mergedSignal.signal.aborted) return stale();
                // The local update may itself republish this mount. Preserve
                // its known settlement; the callback fences its effect boundary.
                return await resolved.command.invoke({ signal: mergedSignal.signal, callerSignal: request.signal,
                    context: withSpokenActionAuthority({
                        ...(request.context ?? input.hostAction?.context ?? { surface: input.invocationSurface ?? 'voice' }),
                        signal: mergedSignal.signal,
                    }, request.spokenActionRequest?.turnOrigin),
                    ...(request.input === undefined ? {} : { input: request.input }) });
            } catch {
                return isCurrent() ? internalError() : stale();
            } finally {
                mergedSignal.dispose();
            }
        }

        if (resolved.command.kind === 'executeAction') {
            const admission = new AbortController();
            const retire = () => admission.abort(resolved.retirementSignal.reason);
            const releaseRetirement = () => resolved.retirementSignal.removeEventListener('abort', retire);
            resolved.retirementSignal.addEventListener('abort', retire, { once: true });
            if (resolved.retirementSignal.aborted) retire();
            const mergedSignal = mergeAbortSignals([admission.signal, request.signal]);
            try {
                const { actionInputKeys } = resolved;
                const { action, input: authoredInput } = resolved.command;
                let admittedInput = authoredInput === undefined ? request.input : authoredInput;
                if (actionInputKeys !== undefined) {
                    if (request.input === null || typeof request.input !== 'object' || Array.isArray(request.input)
                        || Object.keys(request.input).some(key => !actionInputKeys.includes(key))
                        || authoredInput === null || typeof authoredInput !== 'object' || Array.isArray(authoredInput)) {
                        return { ok: false, code: 'denied', errorCode: 'invalid_input', actionHandlerInvocation: 'notStarted' };
                    }
                    admittedInput = { ...authoredInput, ...request.input };
                }
                // Admission resolves the exposed command. Its exact mounted
                // lifetime still governs the review while it covers the page.
                const isStillMounted = () => readHostActivelyViewed() && !resolved.retirementSignal.aborted
                    && !mergedSignal.signal.aborted;
                const outcome = await invokeProjectedAction({
                    action,
                    ...(request.spokenActionRequest ? { spokenActionRequest: request.spokenActionRequest } : {}),
                    ...(admittedInput === undefined ? {} : { input: admittedInput }),
                    signal: mergedSignal.signal,
                }, isStillMounted, true, undefined, releaseRetirement);
                const deliver = resolved.onActionResult;
                if (deliver && outcome.ok && admittedInput !== undefined && outcome.result !== undefined) {
                    const caller = (request.context ?? input.hostAction?.context)?.actionCaller;
                    const sessionId = caller?.kind === 'session' ? caller.sessionId : null;
                    const pending = ActionApprovalRequestCreatedResultSchema.safeParse(outcome.result);
                    if (!(pending.success && scope && sessionId && isPinnedCurrentUiContributedChildActionV1(
                        CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, ACTION_INVOKE_ACTION_ID_V1, context?.sideChatUiRouteV1))) {
                        const event = { action: action.localId, input: admittedInput, result: outcome.result };
                        fireAndForget(Promise.resolve().then(() => deliver(event, sessionId)), {
                            tag: 'current-ui-action-result-delivery', logError: false,
                        });
                    } else {
                        // The Session receives its pending receipt now. The mounted surface receives
                        // the terminal result through the existing exact-Home approval observer.
                        fireAndForget((async () => {
                            const [{ captureLazyActionAccountContext }, { waitForDeferredActionResult }] = await Promise.all([
                                import('@/sync/ops/actions/actionAccountContext'),
                                import('@/components/approvals/observeActionApprovalContinuation'),
                            ]);
                            const signal = resolved.retirementSignal;
                            const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                            try {
                                const settled = await waitForDeferredActionResult({
                                    result: { ok: true, result: pending.data }, actionId: ACTION_INVOKE_ACTION_ID_V1,
                                    targetAction: { qualifiedActionId: formatQualifiedPluginActionId(action), callerSessionId: sessionId },
                                    lifetime: account.accountLifetime, signal,
                                    fetchArtifact: (artifactId, readSignal) => account.fetchArtifact(artifactId,
                                        { signal: readSignal, prepareRecipientKeys: false }),
                                });
                                if (!settled.ok || signal.aborted) return;
                                const result = PluginJsonValueV2Schema.safeParse(settled.result);
                                if (result.success) deliver({ action: action.localId, input: admittedInput, result: result.data }, sessionId);
                            } finally {
                                account.dispose();
                            }
                        })(), { tag: 'current-ui-approved-action-result-delivery', logError: false });
                    }
                }
                return outcome;
            } finally {
                releaseRetirement();
                mergedSignal.dispose();
            }
        }

        const navigation = input.readNavigationBinding();
        if (!navigation) return unavailable();
        // The binding lookup itself can cross a render/currentness boundary;
        // the final re-resolution is immediately before the outward effect.
        if (!isCurrent()) return stale();
        try {
            const outcome = await navigation.openSurface({
                destination: resolved.command.destination,
                ...(resolved.command.input === undefined ? {} : { input: resolved.command.input }),
                ...(resolved.command.subPath === undefined ? {} : { subPath: resolved.command.subPath }),
                ...(resolved.command.instanceKey === undefined ? {} : { instanceKey: resolved.command.instanceKey }),
                ...(resolved.command.presentation === undefined ? {} : { presentation: resolved.command.presentation }),
            });
            // A known success remains authoritative even if the publishing
            // mount retires while navigation settles. The same holds for a
            // known failure: rewriting either result would make the incumbent
            // Voice barrier invite a blind retry.
            if (outcome.ok) return { ok: true };
            return { ok: false, code: outcome.code };
        } catch {
            return isCurrent() ? { ok: false, code: 'internal_error' } : stale();
        }
    };

    const invokeCurrentUiCommand: NonNullable<CurrentUiContextVoiceToolPort['invokeCurrentUiCommand']> = async request => {
        if (request.signal?.aborted) return unavailable();
        const resolved = input.reader.resolveCurrentUiCommand(request.commandId, request.recordPin, request.recordScope);
        if (!resolved) {
            if ((request.recordPin || request.recordScope) && input.reader.readCurrentUiContext(request.recordPin, request.recordScope) === null) {
                return { ok: false, code: 'unavailable', errorCode: 'client_not_available' };
            }
            return input.reader.readCurrentUiContext() === null ? unavailable()
                : { ok: false, code: 'unavailable', errorCode: 'unsupported_action' };
        }
        const outcome = await invokeResolvedCurrentUiCommand(request, resolved);
        return request.includeCommandTitle && outcome.ok && resolved.title
            ? { ...outcome, commandTitle: resolved.title }
            : outcome;
    };

    return Object.freeze({
        ...input.reader,
        commandBridge: input.commandBridge,
        invokeVoiceDictation: async (request: Readonly<{ actionId: VoiceDictationActionId; input: Readonly<{ commandId: string }>; context: ActionExecutorContext }>): Promise<ActionExecuteResult> => {
            const resolved = input.reader.resolveCurrentUiCommand(request.input.commandId);
            const command = resolved?.command;
            const unavailable = (): ActionExecuteResult => ({ ok: true, result: { status: 'unavailable', code: 'dictation_field_unmounted' } });
            if (!resolved || command?.kind !== 'voiceDictation' || !isResolvedCommandCurrent(input.reader, resolved)
                || command.operation !== voiceDictationOperation(request.actionId) || !command.account.isCurrent()
                || request.context.signal?.aborted || !request.context.serverId
                || !areServerProfileIdentifiersEquivalent(request.context.serverId, command.account.scope.serverId)
                || (request.context.expectedAccountId ?? request.context.runtimeAccountId) !== command.account.scope.accountId) return unavailable();
            const accountRetirement = new AbortController();
            const retirement = command.account.onRetire(() => accountRetirement.abort());
            const cancellation = mergeAbortSignals([resolved.retirementSignal, request.context.signal, accountRetirement.signal]);
            try {
                if (cancellation.signal.aborted || !isResolvedCommandCurrent(input.reader, resolved)) return unavailable();
                return { ok: true, result: await command.invoke({ signal: cancellation.signal, context: request.context }) };
            } finally { retirement.dispose(); cancellation.dispose(); }
        },
        invokeAccountHomeContinuation: async (request: Readonly<{ input: AccountHomeContinuationInputV1; context: ActionExecutorContext }>): Promise<ActionExecuteResult> => {
            const resolved = input.reader.resolveCurrentUiCommand(request.input.commandId);
            const command = resolved?.command;
            const unavailable = (): ActionExecuteResult => ({ ok: false, errorCode: 'action_account_scope_changed', error: 'current_account_continuation_unavailable' });
            if (!resolved || command?.kind !== 'accountHomeContinuation' || !isResolvedCommandCurrent(input.reader, resolved)
                || !command.account.isCurrent() || request.context.signal?.aborted
                || request.context.authority !== 'present_user'
                || !request.context.serverId || !areServerProfileIdentifiersEquivalent(request.context.serverId, command.account.scope.serverId)
                || (request.context.expectedAccountId ?? request.context.runtimeAccountId) !== command.account.scope.accountId
                || request.input.operation !== command.operation
                || (request.input.operation === 'choose' && (command.operation !== 'choose'
                    || request.input.homeServerIdentityId !== command.homeServerIdentityId))) return unavailable();
            const accountRetirement = new AbortController();
            const retirement = command.account.onRetire(() => accountRetirement.abort());
            const cancellation = mergeAbortSignals([resolved.retirementSignal, request.context.signal, accountRetirement.signal]);
            try {
                if (cancellation.signal.aborted || !command.account.isCurrent()
                    || !isResolvedCommandCurrent(input.reader, resolved)) return unavailable();
                // The same mounted operation settles its own durable result. Its
                // successful publication may retire this descriptor afterwards.
                return { ok: true, result: await command.invoke({ signal: cancellation.signal, context: request.context }) };
            } finally { retirement.dispose(); cancellation.dispose(); }
        },
        listCurrentContributedActionDefinitions: (selection, exact) => (
            listCurrentContributedActionDefinitions(input.readProjection, input.clientExecutableAdmission, selection ?? input.invocationSurface ?? 'voice', exact)
        ),
        readCurrentContributedActionSchemas: (id: string, signal?: AbortSignal, selection?: 'allSurfaces') => (
            readCurrentContributedActionSchemas(input.readProjection, input.clientExecutableAdmission, id, signal, selection ?? input.invocationSurface ?? 'voice')
        ),
        invokeCurrentUiCommand,
        invokeAction,
        bindActionNavigation,
        observeAction,
    });
}

/**
 * The stable attempt-local port follows current AppShell facts through refs,
 * so an already-created Voice attempt cannot recover a retired projection or
 * navigation binding from a prior render. All reads remain provider-local;
 * the ordinary Action adapter borrows this factory rather than mirroring context.
 */
function useCurrentUiContextToolPortFactory() {
    const reader = useOptionalCurrentUiContextReader();
    const commandBridge = useCurrentUiContextCommandBridge();
    const appShellProjection = useAppShellPluginUiProjectionSubscription();
    const navigationBinding = usePluginSurfaceDestinationNavigationBinding();
    const navigationBindingRef = React.useRef(navigationBinding);
    navigationBindingRef.current = navigationBinding;

    return React.useCallback(
        (invocationSurface: PluginSurfaceActionInvocationSurface, hostAction?: PluginSurfaceHostActionBinding) => reader
            ? createCurrentUiContextVoiceToolPort({
                reader,
                commandBridge,
                invocationSurface,
                hostAction,
                readProjection: () => appShellProjection.getSnapshot().pluginUiProjection,
                clientExecutableAdmission: createAppShellClientActionAdmissionSource(appShellProjection),
                readNavigationBinding: () => navigationBindingRef.current,
            })
            : null,
        [reader, commandBridge, appShellProjection],
    );
}

export function useCurrentUiContextVoiceToolPort(): CurrentUiContextVoiceToolPort | null {
    const createPort = useCurrentUiContextToolPortFactory();
    return React.useMemo(() => createPort('voice'), [createPort]);
}

let clientInvocationSchemasPromise: Promise<typeof import('@happier-dev/protocol/plugins/actions/clientInvocationV1')> | null = null;
function loadClientInvocationSchemas(): Promise<typeof import('@happier-dev/protocol/plugins/actions/clientInvocationV1')> {
    return clientInvocationSchemasPromise ??= import('@happier-dev/protocol/plugins/actions/clientInvocationV1').catch((error) => {
        clientInvocationSchemasPromise = null;
        throw error;
    });
}

/** Strict reverse ingress; execution still enters the ordinary Action front door. */
export function createCurrentUiContributedActionRpcHandler(input: Readonly<{
    machineId: string;
    serverId: string;
    accountId?: string;
    readProjection: (scope?: AppShellPluginUiProjectionRead) => PluginUiProjectionModel | null;
    isCurrent: () => boolean;
    canExecute?: () => boolean;
    execute: PluginSurfaceHostActionExecute;
}>) {
    const receive = async (params: unknown, context: Readonly<{ signal: AbortSignal }> | undefined, holdUntilSettled: (release: () => void) => void) => {
        const {
            UiContributedActionExecuteRequestV1Schema,
            UiContributedActionExecuteResponseV1Schema,
        } = await loadClientInvocationSchemas();
        const parsed = UiContributedActionExecuteRequestV1Schema.safeParse(params);
        if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', actionHandlerInvocation: 'notStarted' };
        const request = parsed.data;
        const invokingAccount = request.invokingAccountAction;
        const unavailable = () => ({ ok: false, errorCode: invokingAccount ? 'client_not_available' : 'contributed_action_unavailable',
            error: 'current_ui_action_unavailable', actionHandlerInvocation: 'notStarted' });
        const isCurrent = () => input.isCurrent() && input.canExecute?.() !== false && !context?.signal.aborted;
        if (!isCurrent() || invokingAccount && (request.surface !== 'agent' || invokingAccount.accountId !== input.accountId)) {
            return unavailable();
        }
        let expectedAccountId = invokingAccount?.accountId;
        let borrowedMachineId: string | undefined;
        let contributedActionInvocation: NonNullable<PluginSurfaceHostActionBinding['context']>['contributedActionInvocation'];
        if (invokingAccount) {
            const action = createPluginUiProjectedActionResolver(input.readProjection()?.actionsById)(request.action);
            const origin = action ? readPluginUiAccountExecutableOrigin(action) : null;
            // The ordinary Action front door acquires this occurrence's App registration.
            if (!action || action.execution.target !== 'account' || !action.execution.agentInvokingUi
                || origin?.accountId !== invokingAccount.accountId || origin.serverId !== input.serverId
                || action.occurrenceId !== request.expectedContributorOccurrenceId) return unavailable();
        } else {
            const scope = input.accountId ? { serverId: input.serverId, accountId: input.accountId } : undefined;
            const machineAction = { machineId: input.machineId, identity: request.action };
            const readProjection = scope ? () => input.readProjection({ scope, declarationsOnly: true, machineAction }) : input.readProjection;
            // Resolving starts nothing: a read that fails here is a refusal with that read's own reason, never "outcome unknown".
            let lookupFailure: Readonly<{ error: unknown }> | undefined;
            const lookUp = async <T,>(read: Promise<T> | undefined): Promise<T | null> => {
                try { return await read ?? null; } catch (error) { lookupFailure = { error }; return null; }
            };
            const acquire = (preparedProjection?: PluginUiProjectionModel) => lookUp(acquireCurrentContributedAction({
                readProjection, identity: request.action, admission: readCommittedAppShellClientActionAdmission(),
                ...(scope ? { machineAction: true, preparedProjection } : {}),
                scope, signal: context?.signal, isCurrent,
            }));
            let resolved = await acquire();
            if (!resolved && scope && isCurrent()) {
                // The requesting Machine may still need its declaration read or its executable mounted.
                const prepared = await lookUp(prepareCurrentAppShellMachineAction({ scope, ...machineAction,
                    ...(context?.signal ? { signal: context.signal } : {}) }));
                if (prepared && 'reasonCode' in prepared) return { ok: false, errorCode: prepared.reasonCode,
                    error: prepared.reasonCode, actionHandlerInvocation: 'notStarted' };
                if (prepared) {
                    holdUntilSettled(prepared.release);
                    resolved = await acquire(prepared.projection);
                }
            }
            if (!resolved && isCurrent()) {
                if (lookupFailure) {
                    const { errorCode, error } = normalizeActionExecutorThrownError(lookupFailure.error, undefined, 'contributed_action_unavailable');
                    return { ok: false, errorCode, error, actionHandlerInvocation: 'notStarted' };
                }
                // The Home refused or failed the Account's plugin list: that owner's reason, not "no such Action".
                const reason = scope && readPluginAccountAvailability(scope).readUiProjectionInputs()?.unavailableReasonCode;
                if (reason) return { ok: false, errorCode: reason, error: reason, actionHandlerInvocation: 'notStarted' };
            }
            if (!isCurrent() || !resolved || resolved.action.execution.target !== 'client'
                || resolved.action.occurrenceId !== request.expectedContributorOccurrenceId) return unavailable();
            if (resolved.kind === 'account') {
                if (resolved.origin.accountId !== input.accountId
                    || !areServerProfileIdentifiersEquivalent(resolved.origin.serverId, input.serverId)) return unavailable();
                expectedAccountId = resolved.origin.accountId;
                borrowedMachineId = input.machineId;
            } else if (resolved.origin.machineId !== input.machineId || resolved.origin.serverId !== input.serverId) {
                return unavailable();
            } else if (scope) {
                expectedAccountId = scope.accountId;
                const { action } = resolved;
                contributedActionInvocation = {
                    caller: {}, readProjection,
                    listContributedActionDefinitions: selection =>
                        selection && selection.id !== formatQualifiedPluginActionId(request.action)
                            ? [] : [projectedActionToDefinition(action, readProjection())],
                };
            }
        }
        try {
            const requestId = request.actionRequestId;
            const result = await input.execute('action.invoke', { action: request.action, input: request.input,
                ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}) }, {
                surface: request.surface,
                serverId: input.serverId,
                ...(request.actionRequestId ? { actionRequestId: request.actionRequestId } : {}),
                expectedContributedActionOccurrenceId: request.expectedContributorOccurrenceId,
                ...(expectedAccountId ? { expectedAccountId } : {}),
                // An Account Client Action borrows this Machine for its daemon children.
                ...(borrowedMachineId ? { defaultSessionMachineId: borrowedMachineId } : {}),
                ...(contributedActionInvocation ? { contributedActionInvocation } : {}),
                ...(invokingAccount ? {
                    authority: 'account_automation' as const,
                    actionCaller: invokingAccount.caller,
                    callerPermissionMode: invokingAccount.callerPermissionMode,
                    causalPermissionAuthority: invokingAccount.causalPermissionAuthority,
                    defaultSessionId: invokingAccount.caller.sessionId,
                    ...(requestId ? { executeOrdinaryChildAction: async (actionId, childInput, options) => {
                        const { executeAdmittedClientActionChildAtMachine } = await import('@/sync/ops/actions/admittedClientActionChild');
                        return await executeAdmittedClientActionChildAtMachine({
                            parent: { machineId: input.machineId, requestId },
                            accountId: invokingAccount.accountId, serverId: input.serverId, sessionId: invokingAccount.caller.sessionId,
                            actionId, input: childInput,
                            ...(options?.externalActionTarget?.kind === 'machine' ? { targetMachineId: options.externalActionTarget.machineId } : {}),
                            ...(options?.signal ? { signal: options.signal } : {}),
                        });
                    } } : {}),
                } : request.defaultSessionId ? { defaultSessionId: request.defaultSessionId } : {}),
                ...(request.requiredDangerLevel ? { requiredContributedActionDangerLevel: request.requiredDangerLevel } : {}),
                ...(context?.signal ? { signal: context.signal } : {}),
            });
            const notices = result.automationNotices ? { automationNotices: result.automationNotices } : {};
            const response = result.ok ? { ok: true, result: result.result ?? null, ...notices } : {
                ok: false, errorCode: result.errorCode, error: result.error,
                ...notices,
                ...(result.details !== null && typeof result.details === 'object' && Reflect.get(result.details, 'actionHandlerInvocation') === 'notStarted'
                    ? { actionHandlerInvocation: 'notStarted' } : {}),
            };
            const validated = UiContributedActionExecuteResponseV1Schema.safeParse(response);
            if (validated.success) return validated.data;
        } catch {
            // Once admitted, a lost or malformed settlement never proves the effect did not run.
        }
        return { ok: false, errorCode: PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE, error: PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE };
    };
    return async (params: unknown, context?: Readonly<{ signal: AbortSignal }>) => {
        let release: (() => void) | undefined;
        try { return await receive(params, context, held => { release = held; }); }
        finally { release?.(); }
    };
}

/** Binds ordinary host Actions to the same provider-local reader and dispatcher. */
export function CurrentUiContextActionHost(): null {
    const createPort = useCurrentUiContextToolPortFactory();
    React.useLayoutEffect(() => registerCurrentUiContextActionPort(createPort), [createPort]);
    return null;
}
