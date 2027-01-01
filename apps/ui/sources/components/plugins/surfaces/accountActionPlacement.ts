import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { randomUUID } from '@/platform/randomUUID';
import { PluginError } from '@happier-dev/plugin-sdk';
import { readPluginActionFailureAuthorPayload, readPluginActionFailureHandlerInvocation } from '@happier-dev/protocol/plugins/actions/invocation';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { ActionExecuteResultSchema, actionTargetUnavailable } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { readContributedActionReview } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginActionExecutionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiAccountAction, resolveUiAccountActionReceiverMachineId } from '@/sync/ops/actions/accountActionDeps';
import { confirmOwnUiRefusal, reissueConfirmedActionRequest } from '@/sync/ops/actions/executeMachineActionAtDaemon';
import { bindPresentUserActionConfirmation } from '@/sync/ops/actions/presentUserConfirmation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readRuntimeFetchHost } from '@/utils/system/runtimeFetch';
import { resumeActionExecutionResult } from '@/components/approvals/actionApprovalContinuation';
import { resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { readActionFailureDetails } from './actionFailure';

type ContributedActionRuntimePlacement = Readonly<{
    accountScope: ServerAccountScope;
    action: PluginContributionIdentityV1;
    execution: PluginActionExecutionV2;
    input: unknown;
    /** Machine that supplied the mounted declaration. */
    sourceMachineId?: string;
    /** Machine the calling surface runs on; serves the Action while it offers it. */
    preferredMachineId?: string;
    context: ActionExecutorContext;
}>;

function hasLocalAccountActionPlacement(params: ContributedActionRuntimePlacement): boolean {
    const purpose = params.context.invocationServices?.connectedAccountPurposeBinding;
    return params.execution.target === 'account' && params.execution.requiresNativeHttp !== true
        && (params.execution.invokingUi === true || !!(purpose?.managedOperation
        && purpose.identity.pluginId === params.action.pluginId && purpose.identity.localId === params.action.localId
        && readHostReviewedChildOperationV1(params.context, formatQualifiedPluginActionId(params.action), params.input)));
}

async function hasNativeAccountActionPlacement(params: ContributedActionRuntimePlacement): Promise<boolean> {
    if (params.context.externalActionTarget || params.sourceMachineId) return false;
    const endpointUrl = getServerProfileById(params.accountScope.serverId)?.serverUrl ?? params.accountScope.serverId;
    return await readRuntimeFetchHost(endpointUrl) === 'native';
}

/** Choose the executor before opening any Session operands. */
export async function resolvesAccountActionLocally(params: ContributedActionRuntimePlacement): Promise<boolean> {
    return hasLocalAccountActionPlacement(params) || await hasNativeAccountActionPlacement(params);
}

/** Whole contributed Actions share selected-host admission and requester transport. */
export function executeContributedActionAtRuntimeHost(params: ContributedActionRuntimePlacement & Readonly<{
    expectedContributorOccurrenceId?: string;
    /** The installed hosted-web bridge admitted the action in its own active UI. */
    activeOwnHostedUi?: boolean;
    /** The mounted declaration admits these operands as a read. */
    readOnly?: boolean;
    waitForAccountReadiness?: true;
    signal: AbortSignal;
    /** Produced only after the mounted presenter approved and its gate admitted. */
    confirmedInvocation?: Readonly<{ input: unknown; inputDigest: string }>;
    /** The serving Machine was chosen before Session admission. */
    useSelectedHost?: true;
    /** This App's localized Action definition, when a declaration supplied the invocation. */
    definition: ActionDefinitionSummaryV1 | undefined;
    onRelayAdmitted?(): void;
    executeLocal(): unknown;
}>): unknown {
    // The managed owner already selected this host for the whole operation.
    // Its private exact child proof retains that placement with its custody.
    if (!params.useSelectedHost && hasLocalAccountActionPlacement(params)) return params.executeLocal();
    return executeOnSelectedHost();

    async function executeOnSelectedHost() {
        if (!params.useSelectedHost && await hasNativeAccountActionPlacement(params)) {
            return await params.executeLocal();
        }
        const account = await captureLazyActionAccountContext(params.accountScope.serverId, params.signal);
        try {
            const actionInput = { action: params.action,
                ...(params.input === undefined ? {} : { input: params.input }) };
            const pinnedTarget = params.context.externalActionTarget
                ?? (params.sourceMachineId && !params.readOnly ? { kind: 'machine' as const, machineId: params.sourceMachineId } : undefined);
            const receiver = pinnedTarget && pinnedTarget.kind !== 'machine' ? null
                : await resolveUiAccountActionReceiverMachineId(account, { actionId: ACTION_INVOKE_ACTION_ID_V1, input: actionInput,
                    context: { ...params.context, externalActionTarget: pinnedTarget }, signal: params.signal },
                params.preferredMachineId, params.waitForAccountReadiness);
            if (receiver && typeof receiver === 'object') {
                const reason = receiver.details?.diagnostic.reason;
                if (params.execution.target === 'account' && params.execution.requiresNativeHttp !== true
                    && !params.useSelectedHost && !pinnedTarget
                    && !params.sourceMachineId && !params.context.executionRunTargetMachineId
                    && receiver.errorCode === 'target_unavailable'
                    && (reason === 'own_reachable_machine_absent' || reason === 'plugin_action_declaration_absent')) {
                    return await params.executeLocal();
                }
                const message = receiver.errorCode === 'target_unavailable'
                    ? resolveMachineTargetUnavailableReasonCopy(receiver.details) ?? receiver.error
                    : receiver.error;
                throw new PluginError({ code: receiver.errorCode, message, details: receiver.details });
            }
            const target = pinnedTarget ?? (receiver ? { kind: 'machine' as const, machineId: receiver } : undefined);
            if (!target) {
                const failure = actionTargetUnavailable('own_reachable_machine_absent');
                throw new PluginError({ code: failure.errorCode,
                    message: resolveMachineTargetUnavailableReasonCopy(failure.details) ?? failure.error, details: failure.details });
            }
            // A declaration supplier can show an Account read without hosting its
            // executable. Bind a different receiver by Action identity, not by the
            // supplier's runtime occurrence.
            const occurrenceId = params.sourceMachineId && !pinnedTarget && receiver !== params.sourceMachineId
                ? undefined : params.expectedContributorOccurrenceId;
            const input = { ...actionInput, ...(occurrenceId === undefined ? {} : { expectedContributorOccurrenceId: occurrenceId }) };
            const requestId = params.context.actionRequestId ?? randomUUID();
            const confirmation = params.confirmedInvocation && sameStrictJsonValue(params.confirmedInvocation.input, input)
                ? { actionId: ACTION_INVOKE_ACTION_ID_V1, inputDigest: params.confirmedInvocation.inputDigest, requestId,
                    accountId: params.accountScope.accountId, serverId: account.serverIdentityId ?? account.serverId, target } : undefined;
            const caller = params.context.actionCaller ?? { kind: 'host' as const };
            const context: ActionExecutorContext = {
                ...params.context, presentUserConfirmation: confirmation, actionRequestId: requestId, serverId: account.serverId,
                ...(account.serverIdentityId ? { serverIdentityId: account.serverIdentityId } : {}),
                runtimeAccountId: params.accountScope.accountId, externalActionTarget: target,
                actionCaller: caller, signal: params.signal,
                // The person answered this exact question for the App itself, so the App sends it as theirs.
                ...(confirmation && caller.kind === 'host' ? { authority: resolveInvocationAuthority({
                    credential: account.credentialAuthorityKind, surface: params.context.surface ?? 'ui' }) } : {}),
                mountedHostedUiAction: params.activeOwnHostedUi && account.credentialAuthorityKind === 'account' ? true : undefined,
            };
            const execute = createUiAccountAction({ account });
            // The carrier unwraps successful results, including deferred approval receipts.
            const dispatch = async (context: ActionExecutorContext) => {
                const response = await execute({ actionId: ACTION_INVOKE_ACTION_ID_V1, input, signal: params.signal, context });
                const parsed = ActionExecuteResultSchema.safeParse(response);
                if (parsed.success && !parsed.data.ok) {
                    return { ...parsed.data, requestId: parsed.data.requestId ?? context.actionRequestId ?? undefined };
                }
                const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(response);
                if (approval.success && approval.data.actionId !== ACTION_INVOKE_ACTION_ID_V1) {
                    return { ok: true, result: approval.data } as const;
                }
                return await resumeActionExecutionResult({ result: { ok: true, result: response },
                    actionId: ACTION_INVOKE_ACTION_ID_V1, actionInput: input, requestId: context.actionRequestId ?? undefined,
                    scope: params.accountScope });
            };
            params.onRelayAdmitted?.();
            const result = await dispatch(context);
            const { definition } = params;
            // Present the receiver's exact review before projecting it into an author error.
            // A UI-local reconstruction can describe the same operation with a different digest.
            const settled = !result.ok && result.errorCode === 'action_interactive_review_required'
                ? await confirmOwnUiRefusal(ACTION_INVOKE_ACTION_ID_V1, input, context, result,
                    async request => (await import('@/sync/ops/actions/actionConfirmationPresenter'))
                        .createActionConfirmationPresenter(account)(request),
                    (reviewedInput, reviewDigest) => sameStrictJsonValue(reviewedInput, input)
                        ? dispatch(bindPresentUserActionConfirmation(ACTION_INVOKE_ACTION_ID_V1, input,
                            reissueConfirmedActionRequest(context), reviewDigest))
                        : Promise.resolve(result),
                    definition === undefined ? undefined : async ({ input: reviewed, defaultPreview }) => ({ ...defaultPreview,
                        contributedAction: readContributedActionReview({ listContributedActionDefinitions: () => [definition] }, reviewed)?.presentation }))
                : result;
            if (!settled.ok) {
                const failure = settled;
                const failureDetails = readActionFailureDetails(failure.details);
                const authored = readPluginActionFailureAuthorPayload(failureDetails);
                const details = authored.details === undefined ? failureDetails : authored.details;
                const failureCause = failure.failureCause ?? authored.failureCause;
                const data = { code: failure.errorCode, message: failure.error, ...authored,
                    ...(details === undefined ? {} : { details }),
                    ...(failure.requestId && (details === undefined || isJsonObject(details))
                        ? { details: { ...details, requestId: failure.requestId } } : {}),
                    ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
                    ...(failureCause === undefined ? {} : { failureCause }) };
                throw readPluginActionFailureHandlerInvocation({ code: failure.errorCode, message: failure.error, data: failure.details })
                    ? createPluginActionHandlerNotStartedError(data) : new PluginError(data);
            }
            return settled.result;
        } finally { account.dispose(); }
    }
}
