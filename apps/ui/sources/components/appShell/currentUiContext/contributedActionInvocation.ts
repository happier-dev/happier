import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { withActionAutomationNoticesV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createPluginSurfaceActionFailureError } from '@/components/plugins/surfaces/actionFailure';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { readPluginUiAccountExecutableOrigin } from '@/components/plugins/reactNative/executableModuleHost';
import { dispatchPluginSurfaceAction, isPluginSurfaceClientActionOccurrencePinned, type PluginSurfaceHostActionBinding } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { createPluginUiProjectedActionResolver, type PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin, resolvePluginUiExecutionDeclaration } from '@/sync/domains/plugins/ui/projectionUnion';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { ensureAccountActionExecutable } from '@/components/plugins/reactNative/addressedAccountExecutables';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/projection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { CurrentUiContextVoiceToolPort } from './currentUiContextVoiceToolPort';
import { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } from '../plugins/committedPluginUiProjection';
import { acquireCurrentContributedAction, isResolvedContributedActionCurrent, resolveDeclaredContributedAction } from '../plugins/currentContributedAction';

export { acquireCurrentContributedAction, isResolvedContributedActionCurrent, resolveCurrentContributedAction,
    type CurrentContributedAction } from '../plugins/currentContributedAction';

export function bindContributedActionOpenSurface(
    isCurrent: () => boolean, readOpenSurface: () => PluginSurfaceOpenHandler | undefined, sourceAccount?: ServerAccountScope,
): PluginSurfaceOpenHandler {
    return async request => {
        const retired = { ok: false, code: 'stale_surface', reason: 'current_ui_action_retired' } as const;
        if (!isCurrent()) return retired;
        const openSurface = readOpenSurface();
        if (!openSurface) return { ok: false, code: 'unavailable', reason: 'current_ui_navigation_unavailable' };
        if (!isCurrent()) return retired;
        try {
            return await openSurface(request, sourceAccount);
        } catch {
            return isCurrent() ? { ok: false, code: 'internal_error', reason: 'current_ui_navigation_failed' } : retired;
        }
    };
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
    const focusedScope = getActiveServerAccountScope();
    const addressed = focusedScope !== null && !areServerAccountScopesEqual(focusedScope, scope);
    const readProjection = () => addressed
        ? readPluginAccountAvailability(scope).readAccountUiProjection()
        : readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true });
    const target = request.context.externalActionTarget;
    const machineId = target?.kind === 'machine' ? target.machineId : undefined;
    const receivedProjection = readProjection();
    const resolveReceivedAction = createPluginUiProjectedActionResolver(receivedProjection?.actionsById);
    const declaration = resolveReceivedAction(request.action);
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
            if (mounted && !addressed) return mounted.invoke(expectedOccurrenceId);
            // The declaration can commit before the executable and presentation
            // port. Borrow the same AppShell readiness in the captured entry.
            capturedClientDeclaration = declaration;
            if (addressed) {
                await ensureAccountActionExecutable({ identity: request.action, action: declaration, accountLifetime,
                    platform: resolvePluginUiClientExecutablePlatform(), signal: request.signal, isCurrent: () => accountLifetime.isCurrent() });
                resolved = resolveDeclaredContributedAction(declaration);
            } else {
                resolved = await acquireCurrentContributedAction({
                    readProjection, identity: request.action, expectedAction: declaration,
                    admission: readCommittedAppShellClientActionAdmission(), callerLifetime: accountLifetime, scope, signal: request.signal,
                    isCurrent: () => accountLifetime.isCurrent(),
                });
            }
        }
    }
    // Carry the addressed Machine's declaration through dispatch when the mounted view changes.
    const useAddressedDaemon = machineId !== undefined && resolved?.kind === 'machine'
        && resolved.action.execution.target === 'daemon';
    if (resolved && mounted && !addressed && !useAddressedDaemon) return mounted.invoke();
    const followsAccountPublication = resolved?.action.execution.target === 'client'
        && !isPluginSurfaceClientActionOccurrencePinned({ hostAction,
            expectedContributorOccurrenceId: expectedOccurrenceId });
    const readCurrentAction = (identity: PluginContributionIdentityV1) =>
        createPluginUiProjectedActionResolver(readProjection()?.actionsById)(identity);
    const isCurrent = () => !request.signal?.aborted && accountLifetime.isCurrent()
        && (useAddressedDaemon || (resolved
            ? followsAccountPublication || isResolvedContributedActionCurrent(readProjection, request.action, resolved)
            : !capturedClientDeclaration || resolvePluginUiExecutionDeclaration(
                capturedClientDeclaration, { current: readCurrentAction(request.action) }) !== null));
    // The fallback can find an Account declaration before AppShell publishes it,
    // or borrow the addressed Machine's declaration when the Account has none.
    const daemonMachineId = resolved
        ? resolved.kind === 'machine' && resolved.action.execution.target === 'daemon' ? resolved.origin.machineId : undefined
        : capturedClientDeclaration ? undefined
            : machineId ?? request.context.executionRunTargetMachineId ?? request.context.defaultSessionMachineId;
    const sessionId = request.context.defaultSessionId ?? request.messageActionReference?.sessionId;
    // Account acquisition may find a client declaration before the mounted
    // projection can dispatch it. The original caller still owns presentation.
    const openSurface = hostAction.openSurface
        ? bindContributedActionOpenSurface(isCurrent, () => hostAction.openSurface, scope)
        : mounted?.bindActionNavigation?.(isCurrent, scope);
    const outcome = await dispatchPluginSurfaceAction({
        action: request.action, input: parsedInput.data,
        ...(request.context.invocationServices?.connectedAccountPurposeBinding
            ? { connectedAccountPurposeBinding: request.context.invocationServices.connectedAccountPurposeBinding } : {}),
        ...(request.context.invocationServices?.managedBootstrapCredential
            ? { managedBootstrapCredential: request.context.invocationServices.managedBootstrapCredential } : {}),
        ...(request.context.actionRequestId ? { actionRequestId: request.context.actionRequestId } : {}),
        // Only the host runs a `requestDataFor` Action; people, Agents and commands never see it.
        ...(request.context.surface === 'plugin' && resolved?.action.execution.target === 'account' && resolved.action.execution.requestDataFor
            ? { invocationSurface: 'plugin' as const, originSurface: 'ui' as const } : { invocationSurface: 'ui' as const }), hostAction, actionAccountLifetime: accountLifetime,
        pluginUiProjection: useAddressedDaemon ? receivedProjection : readProjection(),
        ...(followsAccountPublication ? { readPluginUiProjection: readProjection } : {}),
        ...(resolved || capturedClientDeclaration ? {
            resolveContributedAction: useAddressedDaemon ? resolveReceivedAction : readCurrentAction,
        } : {}),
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
