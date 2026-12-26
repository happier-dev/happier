import { arePluginMachineExecutionOriginsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { withActionAutomationNoticesV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createPluginSurfaceActionFailureError } from '@/components/plugins/surfaces/actionFailure';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { resolvePluginUiClientActionRegistration, resolvePluginUiClientActionRefusal, type PluginUiClientActionRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
import { isPluginUiClientActionPending, isPluginUiClientExecutableAccountCurrent, waitForPluginUiClientActivation,
    type PluginUiClientActionAdmissionSource } from '@/components/plugins/reactNative/clientActionAdmission';
import { readPluginUiAccountExecutableOrigin, type PluginUiAccountExecutableOrigin } from '@/components/plugins/reactNative/executableModuleHost';
import { dispatchPluginSurfaceAction, isPluginSurfaceClientActionOccurrencePinned, type PluginSurfaceHostActionBinding } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { CurrentUiContextVoiceToolPort } from './currentUiContextVoiceToolPort';
import { createPluginUiProjectedActionResolver, type PluginUiActionProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin, resolvePluginUiExecutionDeclaration, type PluginUiContributionOriginV1 } from '@/sync/domains/plugins/ui/projectionUnion';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readCommittedAppShellClientActionAdmission, readCurrentAppShellDeclarationsPending,
    readCurrentAppShellPluginUiExecutionOriginSelectionPending, readCurrentAppShellPluginUiProjection } from '../plugins/committedPluginUiProjection';

export type CurrentContributedAction = Readonly<{ action: PluginUiActionProjection }> & (
    | Readonly<{ kind: 'machine'; origin: PluginUiContributionOriginV1 }>
    | Readonly<{ kind: 'account'; origin: PluginUiAccountExecutableOrigin; accountRegistration: PluginUiClientActionRegistration }>
);

/** Both mounted and captured-scope invocations borrow the producer's exact current registration. */
export function resolveCurrentContributedAction(readProjection: () => PluginUiProjectionModel | null,
    identity: PluginContributionIdentityV1): CurrentContributedAction | null {
    return resolveDeclaredContributedAction(createPluginUiProjectedActionResolver(readProjection()?.actionsById)(identity));
}

function resolveDeclaredContributedAction(action: PluginUiActionProjection | null): CurrentContributedAction | null {
    const machineOrigin = action ? readPluginUiContributionOrigin(action) : null;
    if (action && ('hostAccountOrigin' in action || !machineOrigin && action.execution.target === 'account' && action.execution.invokingUi)) {
        const origin = readPluginUiAccountExecutableOrigin(action);
        const accountRegistration = resolvePluginUiClientActionRegistration({ action, platform: resolvePluginUiClientExecutablePlatform() });
        if (!origin || !accountRegistration || accountRegistration.registration.accountLifetime?.isCurrent() === false
            || accountRegistration.registration.lifecycle.signal.aborted || !accountRegistration.registration.lifecycle.isCurrent()) return null;
        return Object.freeze({ kind: 'account', action, origin, accountRegistration });
    }
    if (!action || machineOrigin?.phase !== 'current' || machineOrigin.interactionEnabled !== true) return null;
    // A Machine can publish its new declaration before AppShell registers its executable.
    if (action.execution.target === 'client' && !resolvePluginUiClientActionRegistration({
        action, platform: resolvePluginUiClientExecutablePlatform(),
    })) return null;
    return Object.freeze({ kind: 'machine', action, origin: machineOrigin });
}

/** Wait for AppShell discovery, then borrow its exact lazy activation without starting another. */
export async function acquireCurrentContributedAction(input: Readonly<{
    readProjection(): PluginUiProjectionModel | null;
    machineAction?: true;
    preparedProjection?: PluginUiProjectionModel;
    identity: PluginContributionIdentityV1;
    admission?: PluginUiClientActionAdmissionSource;
    expectedAction?: PluginUiActionProjection;
    waitForExpectedDeclaration?: true;
    callerLifetime?: ServerAccountScopeLifetime;
    scope?: ServerAccountScope | null;
    signal?: AbortSignal;
    isCurrent(): boolean;
}>): Promise<CurrentContributedAction | null> {
    if (input.signal?.aborted || !input.isCurrent()) return null;
    const readAction = () => createPluginUiProjectedActionResolver(input.readProjection()?.actionsById)(input.identity);
    const readExpectedAction = (action: PluginUiActionProjection | null) => input.expectedAction
        ? resolvePluginUiExecutionDeclaration(input.expectedAction, { current: action }) : action;
    const declaration = readAction();
    const resolved = resolveDeclaredContributedAction(readExpectedAction(declaration));
    if (resolved) return resolved;
    const source = input.admission;
    const owner = source?.read()?.accountLifetime;
    if (!source || !owner || !owner.isCurrent()
        || input.scope && !areServerAccountScopesEqual(input.scope, owner.scope)) return null;
    const isCurrent = () => !input.signal?.aborted && input.isCurrent() && owner.isCurrent();
    const availability = input.scope && (input.waitForExpectedDeclaration || (!declaration && !input.expectedAction))
        ? (await import('@/sync/domains/plugins/availability/projection')).readPluginAccountAvailability(owner.scope) : null;
    if (availability && !input.expectedAction && isCurrent()) {
        // First-paint bindings can name a Client Action whose declaration is
        // lazy. Waiting for registration alone cannot start that load.
        await availability.ensureCurrentAccountExecution(input.identity.pluginId);
    }
    if (!isCurrent()) return null;
    const isPending = () => {
        const admission = source.read();
        if (!isPluginUiClientExecutableAccountCurrent(admission?.accountLifetime, owner)) return false;
        const currentAction = readAction();
        const action = readExpectedAction(currentAction);
        const projectionScope = { scope: owner.scope, declarationsOnly: true } as const;
        // The Account declaration can still be queued for AppShell while a
        // different Machine's declaration occupies the same qualified Action.
        if (!action && availability) {
            const accountProjection = availability.readAccountUiProjection();
            if (accountProjection && readExpectedAction(createPluginUiProjectedActionResolver(accountProjection.actionsById)(input.identity))
                && readCurrentAppShellDeclarationsPending(projectionScope, accountProjection)) return true;
        }
        if (input.expectedAction && !action) {
            return input.waitForExpectedDeclaration === true && !currentAction
                && readCurrentAppShellDeclarationsPending(projectionScope);
        }
        if (resolveDeclaredContributedAction(action)) return false;
        // Administration's selected source can still be answering the surface's
        // declaration demand. Unopened alternative Machines never hold this wait.
        if (!input.machineAction && readCurrentAppShellPluginUiExecutionOriginSelectionPending(input.identity.pluginId, projectionScope)) return true;
        // A committed Machine publication can precede the AppShell value that
        // owns its executable activation. Borrow that publication's settlement.
        if (action && (input.machineAction
            ? input.preparedProjection && !admission?.mountedActionProjections?.some(source => source.projection === input.preparedProjection)
            : action !== createPluginUiProjectedActionResolver(admission?.projection?.actionsById)(input.identity))) return true;
        if (admission?.accountCensusPending) {
            return !action || !resolvePluginUiClientActionRefusal({ action, platform: admission.platform });
        }
        return isPluginUiClientActionPending({ admission, accountLifetime: owner, action, currentAction: action });
    };
    const pending = waitForPluginUiClientActivation({ source, isPending, isCurrent, signal: input.signal,
        lifetimes: input.callerLifetime && input.callerLifetime !== owner ? [owner, input.callerLifetime] : [owner],
        ...(availability ? { subscribe: listener => availability.subscribe(listener, input.identity.pluginId) } : {}) });
    if (pending) await pending;
    if (!isCurrent()) return null;
    // Borrow only the registration current after the settlement await;
    // no earlier declaration owns this not-yet-started observation.
    return resolveDeclaredContributedAction(readExpectedAction(readAction()));
}

export function isResolvedContributedActionCurrent(readProjection: () => PluginUiProjectionModel | null,
    identity: PluginContributionIdentityV1, resolved: CurrentContributedAction): boolean {
    const current = resolveCurrentContributedAction(readProjection, identity);
    if (!current || !resolvePluginUiExecutionDeclaration(resolved.action, { current: current.action })) return false;
    if (resolved.kind === 'account') return current.kind === 'account'
        && current.accountRegistration.registration === resolved.accountRegistration.registration;
    return current.kind === 'machine' && current.origin.machineId === resolved.origin.machineId
        && current.origin.serverId === resolved.origin.serverId
        && (current.origin.executionOrigin === resolved.origin.executionOrigin
            || (current.origin.executionOrigin !== null && resolved.origin.executionOrigin !== null
                && arePluginMachineExecutionOriginsEqual(current.origin.executionOrigin, resolved.origin.executionOrigin)));
}

/** An explicit host scope needs no mounted command, navigation reader or plugin caller identity. */
export async function executeCapturedScopeContributedAction(
    request: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0],
    hostAction: PluginSurfaceHostActionBinding,
    accountLifetime: ServerAccountScopeLifetime,
    mounted?: Readonly<{
        invoke(expectedOccurrenceId?: string): Promise<ActionExecuteResult>;
        bindActionNavigation?: CurrentUiContextVoiceToolPort['bindActionNavigation'];
    }>,
): Promise<ActionExecuteResult> {
    const refused = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode,
        details: { actionHandlerInvocation: 'notStarted' } });
    const scope = accountLifetime.scope;
    const readProjection = () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true });
    const target = request.context.externalActionTarget;
    const machineId = target?.kind === 'machine' ? target.machineId : undefined;
    const declaration = createPluginUiProjectedActionResolver(readProjection()?.actionsById)(request.action);
    const committed = resolveDeclaredContributedAction(declaration);
    let resolved = machineId && committed?.kind === 'machine' && committed.origin.machineId !== machineId ? null : committed;
    const parsedInput = PluginJsonValueV2Schema.safeParse(request.input ?? null);
    if (!parsedInput.success || request.signal?.aborted || !accountLifetime.isCurrent()) {
        return refused('contributed_action_unavailable');
    }
    if (resolved && (!areServerProfileIdentifiersEquivalent(resolved.origin.serverId, scope.serverId)
        || resolved.kind === 'account' && resolved.origin.accountId !== scope.accountId)) return refused('action_account_scope_changed');
    if (resolved && request.context.expectedContributedActionOccurrenceId !== undefined
        && request.context.expectedContributedActionOccurrenceId !== resolved.action.occurrenceId) return refused('plugin_action_generation_retired');
    let expectedOccurrenceId = request.context.expectedContributedActionOccurrenceId;
    let capturedClientDeclaration: PluginUiActionProjection | undefined;
    if (!resolved && declaration?.execution.target === 'client') {
        const accountOrigin = readPluginUiAccountExecutableOrigin(declaration);
        const machineOrigin = accountOrigin ? null : readPluginUiContributionOrigin(declaration);
        const origin = accountOrigin ?? machineOrigin;
        // An external Machine can be the handler's operand while the executable belongs to the Account.
        const matchesTarget = accountOrigin ? accountOrigin.accountId === scope.accountId : machineOrigin?.machineId === machineId;
        if (origin && matchesTarget && areServerProfileIdentifiersEquivalent(origin.serverId, scope.serverId)) {
            if (expectedOccurrenceId !== undefined && expectedOccurrenceId !== declaration.occurrenceId) {
                return refused('plugin_action_generation_retired');
            }
            expectedOccurrenceId = declaration.occurrenceId;
            if (mounted) return mounted.invoke(expectedOccurrenceId);
            // The declaration can commit before the executable and presentation
            // port. Borrow the same AppShell readiness in the captured entry.
            capturedClientDeclaration = declaration;
            resolved = await acquireCurrentContributedAction({
                readProjection, identity: request.action, expectedAction: declaration,
                admission: readCommittedAppShellClientActionAdmission(), callerLifetime: accountLifetime, scope, signal: request.signal,
                isCurrent: () => accountLifetime.isCurrent(),
            });
        }
    }
    if (resolved && mounted) return mounted.invoke();
    const followsAccountPublication = resolved?.action.execution.target === 'client'
        && !isPluginSurfaceClientActionOccurrencePinned({ hostAction,
            expectedContributorOccurrenceId: expectedOccurrenceId });
    const readCurrentAction = (identity: PluginContributionIdentityV1) =>
        createPluginUiProjectedActionResolver(readProjection()?.actionsById)(identity);
    const isCurrent = () => !request.signal?.aborted && accountLifetime.isCurrent()
        && (resolved
            ? followsAccountPublication || isResolvedContributedActionCurrent(readProjection, request.action, resolved)
            : !capturedClientDeclaration || resolvePluginUiExecutionDeclaration(
                capturedClientDeclaration, { current: readCurrentAction(request.action) }) !== null);
    // The fallback can find an Account declaration before AppShell publishes it,
    // or borrow the addressed Machine's declaration when the Account has none.
    const daemonMachineId = resolved
        ? resolved.kind === 'machine' && resolved.action.execution.target === 'daemon' ? resolved.origin.machineId : undefined
        : capturedClientDeclaration ? undefined
            : machineId ?? request.context.executionRunTargetMachineId ?? request.context.defaultSessionMachineId;
    const sessionId = request.context.defaultSessionId ?? request.messageActionReference?.sessionId;
    // Account acquisition may find a client declaration before the mounted
    // projection can dispatch it. The original caller still owns presentation.
    const openSurface = mounted?.bindActionNavigation?.(isCurrent, scope);
    const outcome = await dispatchPluginSurfaceAction({
        action: request.action, input: parsedInput.data,
        ...(request.context.invocationServices?.connectedAccountPurposeBinding
            ? { connectedAccountPurposeBinding: request.context.invocationServices.connectedAccountPurposeBinding } : {}),
        ...(request.context.invocationServices?.managedBootstrapCredential
            ? { managedBootstrapCredential: request.context.invocationServices.managedBootstrapCredential } : {}),
        ...(request.context.actionRequestId ? { actionRequestId: request.context.actionRequestId } : {}),
        // Only the host runs a `requestDataFor` Action; people, Agents and commands never see it.
        ...(request.context.surface === 'plugin' && resolved?.action.execution.target === 'account' && resolved.action.execution.requestDataFor
            ? { invocationSurface: 'plugin' as const, originSurface: 'ui' as const } : { invocationSurface: 'ui' as const }), hostAction, actionAccountLifetime: accountLifetime, pluginUiProjection: readProjection(),
        ...(followsAccountPublication ? { readPluginUiProjection: readProjection } : {}),
        ...(resolved || capturedClientDeclaration ? { resolveContributedAction: readCurrentAction } : {}),
        ...(followsAccountPublication || (!resolved && !capturedClientDeclaration) ? {
            settleAcquiredAccountClientAction: async expectedAction => {
                await acquireCurrentContributedAction({ readProjection, identity: request.action, expectedAction, waitForExpectedDeclaration: true,
                    admission: readCommittedAppShellClientActionAdmission(), callerLifetime: accountLifetime, scope, signal: request.signal, isCurrent });
            },
        } : {}),
        requiredDangerLevel: request.requiredDangerLevel,
        expectedContributorOccurrenceId: expectedOccurrenceId,
        clientAction: { ...(sessionId ? { sessionId } : {}),
            ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}),
            ...(openSurface ? { openSurface } : {}) },
        ...(daemonMachineId ? {
            contributedAction: { machineId: daemonMachineId, serverId: scope.serverId, accountLifetime,
                ...(sessionId ? { sessionId } : {}),
                ...(request.messageActionReference ? { messageActionReference: request.messageActionReference } : {}) },
        } : {}),
        ...(request.signal ? { signal: request.signal } : {}), isCurrent,
    });
    if (outcome.ok) return withActionAutomationNoticesV1({ ok: true, result: outcome.result }, outcome.automationNotices);
    return withActionAutomationNoticesV1({ ok: false,
        ...normalizeActionExecutorThrownError(createPluginSurfaceActionFailureError(outcome)) }, outcome.automationNotices);
}
