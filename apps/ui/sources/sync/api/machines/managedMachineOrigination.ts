import { WORKFLOW_COMPUTER_REQUIRES_FULL_ACCESS } from '@/sync/domains/workflows/workflowComputerStartRefusal';
import { isManagedMetadataControlActionIdV1, isManagedStartV1, MACHINE_PROVISIONERS_LIST_ACTION_ID_V1, MANAGED_EXEC_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1, MANAGED_RETIRE_ACTION_ID_V1,
    readManagedProvisionerCredentialRootRoleV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { unwrapManagedMachineReadV1, ManagedMachineActionInputSchemasV1, ManagedMetadataControlAdmissionOutputV1Schema,
    projectManagedMetadataControlResultV1, isManagedPresetAcquireInputV1, resolveManagedAcquireReviewV1,
    type ManagedMachineActionIdV1, type ManagedMachineActionOutputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachinePoolResolveInputV1 } from '@happier-dev/protocol/machines/pools';
import type { ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { ExternalActionRequesterInvocationV1Schema, isManagedControllerCodecActionV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectExternalActionManagedAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { listActionOperations } from '@/sync/ops/actionOperations';
import { machineCollectBugReportDiagnostics } from '@/sync/ops/machines';
import { readsManagedLogFromComputer } from '@/sync/ops/actions/managedProvisionerAction';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { isManagedHomeOwnedControlV1, type ManagedControllerAccessV1, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ActionOperationActionInputSchemasV1, ActionOperationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/specs/actionOperations';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createManagedMachineActionClient, ManagedMachineActionError } from './managedMachineActions';
import { readManagedMachineActionOutputV1 } from './managedMachineResponse';
import { executeOriginalAccountActionTransport, executeOriginalAccountMachineAction, readOriginalAccountActionAuthentication,
    readCurrentOwnActionMachine, readOriginalAccountActionMachine, resolveOriginalAccountPluginInvocation, type UiActionResponseRecovery, type UiActionSentRequest } from '@/sync/api/externalActionAccountTransport';
import { bindPresentUserActionConfirmation } from '@/sync/ops/actions/presentUserConfirmation';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/teams';
import { bindManagedPresetAcquireOriginV1, ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { executeUiManagedAccountAcquire, executeUiManagedAccountRecovery } from './managedMachineAccountAcquire';
import { executeUiManagedAccountControl } from './managedMachineAccountControl';
import { createUiManagedAccountHomeRequest, type ManagedAcquireResponseRecovery } from './managedMachineAccountHome';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { UiManagedMachineEnrollmentDependencies } from './managedMachineEnrollment';
import { isHostAdmittedReviewedChildPolicyV1, readHostReviewedChildOperationV1,
    readHostReviewedParentV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { isOrdinaryMachineSetupNativeActionIdV1, isMachineSetupCombinedActionIdV1, isMachineSetupOperationActionIdV1,
    MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_REMOVE_ACTION_ID_V1, MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1,
    SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedAcquireInputV1Schema, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createMachinePresetActionClient, MachinePresetActionError } from './managedMachinePresets';

import { bindUiManagedPresetAcquireOriginV1 } from './managedPresetAcquireOrigin';
export { prepareUiManagedPresetAcquire } from './managedPresetAcquireOrigin';

const failure = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode });

export { isManagedRetainedControlInvocation as isManagedMachineRetainedControlAction } from '@happier-dev/protocol/machines/managed/actionsV1';

type ManagedMachineNativeActionParams = Readonly<{
    account: LazyActionAccountContext;
    actionId: ManagedMachineActionIdV1 | 'action.operations.list' | 'action.operations.get';
    input: unknown;
    context: ActionExecutorContext & { managedAcquireResponseRecovery?: ManagedAcquireResponseRecovery; managedAcquireSentRequest?: UiActionSentRequest };
    confirmInFlow?: boolean;
    /** The receiving Machine's carried review this in-flow confirmation answers. */
    reviewDigest?: string;
    retainedMachine?: ManagedMachineActionOutputV1<'machines.managed.get'>;
    /** Exact local structural origin for a newly selected Preset; never sent to Home. */
    presetOrigin?: Parameters<typeof bindManagedPresetAcquireOriginV1>[0]['preset'];
    /** The mounted UI Action executor's canonical Pool route. */
    resolvePresetPool?: (input: MachinePoolResolveInputV1) => Promise<ActionExecuteResult>;
    signal?: AbortSignal;
    /** Optional host strategy for transferring the actual guest payload bytes. */
    installNativePayload?: UiManagedMachineEnrollmentDependencies['installNativePayload'];
}>;

/** Ordinary captured Account ingress. The server, not this client, admits and signs the native role. */
export async function executeManagedMachineNativeAction(params: ManagedMachineNativeActionParams): Promise<ActionExecuteResult> {
    params.signal?.throwIfAborted();
    const { account, actionId } = params;
    let context = params.context;
    const acquireRecovery = actionId === 'machines.managed.acquire' ? context.managedAcquireResponseRecovery : undefined;
    account.assertCurrent();
    // Parent replay can read the setup Plan through its captured Account; effect children use their own reviewed port.
    const pluginCaller = context.surface === 'plugin' && context.actionCaller?.kind === 'plugin'
        && context.authority === 'account_automation';
    // Approved metadata changes settle on the retained Home record.
    const replayingMetadataControl = isManagedMetadataControlActionIdV1(actionId) && context.approvedActionReplay?.artifactId !== undefined;
    // The captured Account owner already resolved authority with its preference.
    if ((context.bypassApprovals && !replayingMetadataControl && actionId !== SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action)
        || (!pluginCaller && ((context.surface !== 'ui' && context.surface !== 'voice')
            || context.authority === undefined))) return failure('admission_unavailable');
    const invocation = resolveOriginalAccountPluginInvocation(context.actionCaller);
    if (!invocation.ok) return invocation;
    if (!account.serverIdentityId || !context.actionRequestId) return failure('admission_unavailable');
    const requestId = context.actionRequestId;
    const authentication = readOriginalAccountActionAuthentication(account.credentials.token);
    if (!authentication) return failure('admission_unavailable');
    const operationActionId = actionId === 'action.operations.list' || actionId === 'action.operations.get' ? actionId : null;
    const parsedInput = actionId === 'action.operations.list' || actionId === 'action.operations.get'
        ? ActionOperationActionInputSchemasV1[actionId].safeParse(params.input)
        : ManagedMachineActionInputSchemasV1[actionId].safeParse(params.input);
    if (!parsedInput.success) return actionInputValidationFailure(parsedInput.error);
    let input = parsedInput.data;
    let acquireInput = actionId === 'machines.managed.acquire' ? ManagedAcquireInputV1Schema.parse(input) : undefined;
    let review = acquireInput ? resolveManagedAcquireReviewV1(acquireInput) : null;
    const managedObservation = 'managed' in input ? input.managed : undefined;
    if (operationActionId && !managedObservation) return failure('admission_unavailable');
    const homeId = review?.homeId ?? managedObservation?.homeId ?? ('homeId' in input ? input.homeId : undefined);
    if (homeId !== account.serverIdentityId) return failure('server_target_mismatch');
    const validateExecution = (execution: ActionExecuteResult): ActionExecuteResult => {
        if (!execution.ok) return execution;
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(execution.result);
        if (approval.success && approval.data.actionId === actionId) return { ok: true, result: approval.data };
        const output = actionId === 'action.operations.list' || actionId === 'action.operations.get'
            ? ActionOperationActionOutputSchemasV1[actionId].safeParse(execution.result)
            : readManagedMachineActionOutputV1(actionId, execution.result);
        return output.success ? { ok: true, result: output.data } : failure('managed_response_invalid');
    };
    let scopedControllerAccess: ManagedControllerAccessV1 | undefined;
    let presetSnapshot: ManagedMachinePresetV1 | undefined;
    let presetOrigin = params.presetOrigin ?? context.managedPresetOrigin;
    // A public Action reference carries an exact revision but may lack the picker's
    // local origin. Resolve placement before starting any Account-hosted recipe.
    if (acquireInput && isManagedPresetAcquireInputV1(acquireInput) && !acquireInput.controller && !presetOrigin
        && !context.externalActionExecutionAuthorization) {
        try {
            const read = await createMachinePresetActionClient({ request: account.request }).execute('machines.presets.get', {
                homeId: acquireInput.selection.homeId, id: acquireInput.selection.id,
            }, { signal: params.signal });
            params.signal?.throwIfAborted();
            account.assertCurrent();
            if (read.kind === 'refused') return failure(read.code);
            presetSnapshot = read.preset;
            presetOrigin = presetSnapshot;
        } catch (error) {
            if (error instanceof MachinePresetActionError) return failure(error.errorCode);
            throw error;
        }
    }
    const requiresOwnWorkflowComputer = context.workflowComputerStart && acquireInput
        && await account.resolveAccountMode(params.signal) === 'e2ee';
    if (requiresOwnWorkflowComputer && acquireInput) {
        // Until a Run can carry its own keys, this new computer must come from the starter's own controller and Preset.
        if (isManagedPresetAcquireInputV1(acquireInput)) {
            if (acquireInput.homeFunding || presetOrigin?.homeCreates) return failure(WORKFLOW_COMPUTER_REQUIRES_FULL_ACCESS);
            if (!presetSnapshot) {
                const { homeId, id } = acquireInput.selection;
                try {
                    const read = await createMachinePresetActionClient({ request: account.request }).execute('machines.presets.get',
                        { homeId, id }, { signal: params.signal });
                    if (read.kind === 'refused') return failure(read.code);
                    presetSnapshot = read.preset;
                } catch (error) {
                    if (error instanceof MachinePresetActionError) return failure(error.errorCode);
                    throw error;
                }
            }
            account.assertCurrent();
            if (presetSnapshot.revision !== acquireInput.selection.revision) return failure('request_conflict');
            if (presetSnapshot.owner.kind !== 'account' || presetSnapshot.owner.accountId !== account.accountId)
                return failure(WORKFLOW_COMPUTER_REQUIRES_FULL_ACCESS);
        }
    }
    if (acquireInput && presetOrigin) {
        let poolFailure: Extract<ActionExecuteResult, { ok: false }> | undefined;
        const bound = await bindUiManagedPresetAcquireOriginV1({
            account, signal: params.signal,
            input: acquireInput,
            preset: presetOrigin,
            requestKey: requestId,
            resolvePool: async poolInput => {
                const result = await (params.resolvePresetPool?.(poolInput) ?? Promise.resolve(failure('admission_unavailable')));
                if (result.ok) return result.result;
                poolFailure = result;
                return null;
            },
        });
        params.signal?.throwIfAborted();
        account.assertCurrent();
        if (poolFailure) return poolFailure;
        if (bound.kind === 'refused') return failure(bound.code);
        acquireInput = bound.input;
        input = acquireInput;
        review = resolveManagedAcquireReviewV1(acquireInput);
        scopedControllerAccess = bound.controllerAccess;
    }
    if (requiresOwnWorkflowComputer && acquireInput && isManagedPresetAcquireInputV1(acquireInput)
        && scopedControllerAccess?.custodian.accountId !== account.accountId)
        return failure(WORKFLOW_COMPUTER_REQUIRES_FULL_ACCESS);
    if (isOrdinaryMachineSetupNativeActionIdV1(actionId) || isMachineSetupCombinedActionIdV1(actionId)) {
        const selected = ManagedMachineActionInputSchemasV1[actionId].parse(input);
        const addressedContext = { ...context, externalActionTarget: context.externalActionTarget?.kind === 'machine'
            ? context.externalActionTarget : { kind: 'machine' as const, machineId: selected.machineId } };
        const reviewedOperation = actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 && isPresentUserHostInvocation(context)
            ? readHostReviewedChildOperationV1(context, actionId, selected) : null;
        const admittedChild = reviewedOperation && isHostAdmittedReviewedChildPolicyV1(reviewedOperation, actionId, selected);
        // The host's private exact child is the person's reviewed Apply. Rebind
        // the parent's marker to that child through the ordinary Account path.
        context = admittedChild || params.confirmInFlow
            ? bindPresentUserActionConfirmation(actionId, selected,
                admittedChild ? { ...addressedContext, presentUserConfirmation: undefined } : addressedContext, params.reviewDigest)
            : addressedContext;
        const confirmation = context.presentUserConfirmation?.inputDigest === undefined ? undefined : context.presentUserConfirmation;
        const parent = readHostReviewedParentV1(context);
        // The requester-side Team review has already bound the ordinary Apply above.
        const reviewedParent = admittedChild && parent?.actionId === TEAM_SETUP_RUN_ACTION_ID_V1 ? null : parent;
        const requester = confirmation || reviewedParent ? ExternalActionRequesterInvocationV1Schema.safeParse({
            caller: context.actionCaller ?? { kind: 'host' }, surface: context.surface, authority: context.authority,
            callerPermissionMode: context.callerPermissionMode, callerInputConstraints: context.callerInputConstraints,
            workspaceWrites: context.workspaceWrites,
            ...(context.defaultSessionId != null ? { defaultSessionId: context.defaultSessionId } : {}),
            ...(confirmation ? { presentUserConfirmation: confirmation } : {}),
            ...(reviewedParent ? { reviewedParent } : {}),
        }) : null;
        if (requester && !requester.success) return failure('admission_unavailable');
        if (actionId === MACHINE_SETUP_REMOVE_ACTION_ID_V1 && context.surface === 'ui' && isPresentUserHostInvocation(context)) {
            const operation = getActionSpec(actionId).operation;
            if (operation) actionOperationPresentationCoordinator.register({
                serverId: account.serverId, accountId: account.accountId, requestId, onStart: operation.presentation.onStart,
            });
        }
        const execution = validateExecution(await executeOriginalAccountMachineAction({ account, actionId, input: selected,
            machineId: selected.machineId, requestId, authority: context.authority,
            machineTarget: addressedContext.externalActionTarget,
            ...(requester?.success ? { invocation: requester.data } : {}),
            ...(context.invocationServices?.managedContinuation
                ? { managedContinuation: context.invocationServices.managedContinuation } : {}),
            ...(context.actionCaller ? { actionCaller: context.actionCaller } : {}),
            ...(params.signal ? { signal: params.signal } : {}) }));
        if (execution.ok || execution.errorCode !== 'outcome_unknown'
            || !isMachineSetupOperationActionIdV1(actionId) || actionId === MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1) return execution;

        // Only this dispatch has the exact identity, including after an in-flow confirmation issues a new request.
        // Attach the daemon's receipt and let the existing progress observer follow its lifecycle.
        const { serverId, accountId } = account;
        const { machineId } = addressedContext.externalActionTarget;
        try {
            const page = await withActionAccountRequestSignal(account, params.signal, signal => listActionOperations({
                serverId, accountId, machineId, signal, request: { requestIdentity: { actionId, requestId } },
            }));
            account.assertCurrent();
            const operation = page.items.find(item => item.actionId === actionId && item.requestId === requestId
                && item.scope.accountId === accountId && item.scope.machineId === machineId);
            if (!operation) return execution;
            actionOperationStore.mergeSnapshots({ serverId, snapshots: [operation] });
            const receipt = readManagedMachineActionOutputV1(actionId, operation.result);
            return { ok: true, result: receipt.success && receipt.data.operationId === operation.operationId
                ? receipt.data : { operationId: operation.operationId } };
        } catch {
            return execution;
        }
    }
    let controller = review?.controller ?? ('controller' in input ? input.controller : undefined);
    const managedId = managedObservation?.managedId ?? ('managedId' in input ? input.managedId
        : 'managedMachineId' in input ? input.managedMachineId : undefined);
    let foreignManagedCustody = false;
    let retainedMachine: ManagedMachineV1 | undefined;
    if (managedId) {
        let read: ManagedMachineActionOutputV1<'machines.managed.get'>;
        try {
            read = params.retainedMachine ?? await createManagedMachineActionClient({ request: account.request }).execute('machines.managed.get', {
                homeId, managedId,
            }, { signal: params.signal });
        } catch (error) {
            if (error instanceof ManagedMachineActionError) {
                if (actionId === 'machines.managed.power.set' && error.code === 'permission_denied') {
                    const power = ManagedMachineActionInputSchemasV1[actionId].parse(input);
                    return validateExecution(await executeUiManagedAccountControl(params, { action: 'machines.managed.power.set', input: power }));
                }
                return failure(error.code);
            }
            throw error;
        }
        account.assertCurrent();
        const row = unwrapManagedMachineReadV1(read);
        if (row.id !== managedId || row.homeId !== homeId) return failure('managed_response_invalid');
        retainedMachine = row;
        foreignManagedCustody = row.custodianAccountId !== account.accountId;
        if (actionId === MANAGED_EXEC_ACTION_ID_V1 && foreignManagedCustody) {
            if (!row.controllerAccess) return failure('controller_unavailable');
            scopedControllerAccess = row.controllerAccess;
        }
        if ((actionId === 'machines.managed.bootstrap.retry' || actionId === 'machines.managed.inspect' || actionId === 'machines.managed.delete' || operationActionId)
            && row.enrollmentAccountId === account.accountId) {
            if (foreignManagedCustody && !row.controllerAccess) return failure('controller_unavailable');
            scopedControllerAccess = row.controllerAccess;
        }
        // Whoever may start it needs no access to the computer that manages it.
        if (foreignManagedCustody && isManagedStartV1({ actionId, input })) scopedControllerAccess = row.controllerAccess;
        // Move is admitted at its selected receiver; other retained operations
        // still execute through the resource's current controller.
        if (actionId !== 'machines.managed.controller.update') controller = row.controller;
    }
    if (!controller && acquireInput) {
        try {
            return validateExecution({ ok: true, result: await executeUiManagedAccountAcquire({
                account, context, requestId, input: acquireInput, presetSnapshot,
                acquireResponseRecovery: acquireRecovery,
                signal: params.signal, installNativePayload: params.installNativePayload,
            }) });
        } catch (error) {
            if (error instanceof ManagedMachineControllerError) return error.toActionFailure(actionId);
            if (error instanceof SystemTaskExecutionError) {
                return { ok: false, ...normalizeActionExecutorThrownError(error, actionId) };
            }
            throw error;
        }
    }
    if (!controller && actionId === MANAGED_RESIZE_ACTION_ID_V1) {
        return validateExecution(await executeUiManagedAccountControl(params, { action: actionId,
            input: ManagedMachineActionInputSchemasV1[actionId].parse(input) }));
    }
    if (!controller && actionId === 'machines.managed.power.set') {
        const power = ManagedMachineActionInputSchemasV1[actionId].parse(input);
        return validateExecution(await executeUiManagedAccountControl(params, { action: 'machines.managed.power.set', input: power }));
    }
    if (actionId === 'machines.managed.cancel') {
        const cancel = ManagedMachineActionInputSchemasV1[actionId].parse(input);
        const canceled = await createManagedMachineActionClient({ request: account.request }).execute(actionId,
            cancel, { signal: params.signal }).catch((error: unknown) => {
                if (error instanceof ManagedMachineActionError) return failure(error.code);
                throw error;
            });
        if ('ok' in canceled) return canceled;
        if (cancel.runId || canceled.machine.controller || canceled.machine.allocation === 'confirmed-absent'
            || isManagedHomeOwnedControlV1(canceled.machine, actionId, {})) {
            return validateExecution({ ok: true, result: canceled });
        }
        const deletion = await executeUiManagedAccountControl(params, { action: 'machines.managed.delete', input: {
            homeId: canceled.machine.homeId, managedId: canceled.machine.id, intent: 'delete', when: 'now',
            expectedRevision: canceled.machine.intentRevision, reviewedDependencies: true,
        } });
        if (!deletion.ok) return deletion;
        const read = await createManagedMachineActionClient({ request: account.request }).execute('machines.managed.get', {
            homeId: canceled.machine.homeId, managedId: canceled.machine.id,
        }, { signal: params.signal });
        const machine = unwrapManagedMachineReadV1(read);
        return validateExecution({ ok: true, result: { machine } });
    }
    if (!controller && actionId === 'machines.managed.delete') {
        return await executeUiManagedAccountControl(params, { action: actionId,
            input: ManagedMachineActionInputSchemasV1[actionId].parse(input) });
    }
    if (retainedMachine && readsManagedLogFromComputer(retainedMachine, actionId, input)) {
        const machineId = retainedMachine.enrolledMachineId;
        const unavailable = (code: string) => ({ status: 'unavailable' as const, code, requestId });
        const snapshot = machineId && !foreignManagedCustody ? await machineCollectBugReportDiagnostics(machineId, {
            serverId: account.serverId, accountId: account.accountId, signal: params.signal,
            logSelection: { daemon: true, session: false, provider: false } }) : null;
        params.signal?.throwIfAborted();
        account.assertCurrent();
        return validateExecution({ ok: true, result: { machine: retainedMachine, guestDiagnostics: foreignManagedCustody
            ? unavailable('permission_denied') : !machineId ? unavailable('guest_not_enrolled') : !snapshot ? unavailable('machine_unreachable')
                : { status: 'collected' as const, snapshot: { daemonState: snapshot.daemonState, sessionDiagnostics: snapshot.sessionDiagnostics } } } });
    }
    // The Home that rents this computer observes it; the row just read is the answer to Check now.
    if (!controller && retainedMachine?.homeStop === true && actionId === 'machines.managed.inspect') {
        return validateExecution({ ok: true, result: { machine: retainedMachine } });
    }
    if (!controller && retainedMachine && (actionId === 'machines.managed.inspect' || actionId === 'machines.managed.bootstrap.retry')) {
        try {
            return validateExecution({ ok: true, result: await executeUiManagedAccountRecovery({
                account, context, requestId, action: actionId, input: ManagedMachineActionInputSchemasV1[actionId].parse(input),
                machine: retainedMachine, signal: params.signal, installNativePayload: params.installNativePayload,
            }) });
        } catch (error) {
            if (error instanceof ManagedMachineControllerError || error instanceof SystemTaskExecutionError) {
                return { ok: false, ...normalizeActionExecutorThrownError(error, actionId) };
            }
            throw error;
        }
    }
    if (isManagedMetadataControlActionIdV1(actionId) && (!controller || actionId === MANAGED_RETIRE_ACTION_ID_V1)) {
        try {
            const output = await createUiManagedAccountHomeRequest(params)('admit-control',
                { action: actionId, input, requestId }, ManagedMetadataControlAdmissionOutputV1Schema);
            const { machine } = output;
            if (actionId === MANAGED_RETIRE_ACTION_ID_V1 && machine.archivedAt != null && machine.workspaceAttachment) {
                const forgotten = await createUiProjectAccountRowsClient(account).forgetManagedAttachment({
                    serverId: machine.homeId, managedId: machine.id, signal: params.signal,
                }, context);
                if (!forgotten.ok) return forgotten;
            }
            return validateExecution({ ok: true, result: projectManagedMetadataControlResultV1(output) });
        } catch (error) {
            if (error instanceof ManagedMachineControllerError) return { ok: false, ...normalizeActionExecutorThrownError(error, actionId) };
            throw error;
        }
    }
    if (replayingMetadataControl && context.bypassApprovals) return failure('admission_unavailable');
    if (!controller) return failure('admission_unavailable');
    if (operationActionId && (!('machineId' in input) || input.machineId !== controller.machineId)) return failure('controller_retired');
    const accountMode = await account.resolveAccountMode(params.signal);
    params.signal?.throwIfAborted();
    const target = { kind: 'machine' as const, machineId: controller.machineId };
    const addressedContext = { ...context, externalActionTarget: context.externalActionTarget ?? target };
    context = params.confirmInFlow ? bindPresentUserActionConfirmation(actionId, input, addressedContext, params.reviewDigest) : addressedContext;
    const confirmation = context.presentUserConfirmation?.inputDigest === undefined ? undefined : context.presentUserConfirmation;
    const binding: ExternalActionEncryptionBindingV2 = { serverIdentityId: account.serverIdentityId, accountId: account.accountId,
        authentication, actionId, requestId, target };
    const provisionerRole = readManagedProvisionerCredentialRootRoleV1(actionId);
    // Both controller catalog forms read credential metadata for the admitted requester.
    const provisionerRead = actionId === MACHINE_PROVISIONERS_LIST_ACTION_ID_V1 || provisionerRole === 'check' || provisionerRole === 'options';
    let usesControllerCodec = false;
    let machineCustody: Parameters<typeof executeOriginalAccountActionTransport>[0]['machineCustody'];
    if (accountMode === 'e2ee' || actionId === 'machines.managed.acquire' || foreignManagedCustody || confirmation || provisionerRead) {
        if (scopedControllerAccess) {
            machineCustody = { accountMode, installationId: controller.installationId,
                installationPublicKey: decodeBase64(scopedControllerAccess.installationPublicKey, 'base64url'),
                custodian: scopedControllerAccess.custodian };
        } else {
            // Read-only provisioner discovery/check on an owned controller reuses the settled
            // local Machine admission when it already proves matching installation custody;
            // unsettled, mismatched, foreign, acquire, and confirmed actions still read fresh from Home.
            const settledOwnRow = provisionerRead && !foreignManagedCustody && !confirmation
                ? readCurrentOwnActionMachine(account, target.machineId) : null;
            const reusableOwnRow = settledOwnRow
                && settledOwnRow.kind === 'persistent'
                && settledOwnRow.installationId === controller.installationId
                && settledOwnRow.installationPublicKey !== null
                && settledOwnRow.revokedAt === null
                && settledOwnRow.replacedByMachineId === null
                && settledOwnRow.access?.accessState === 'ready'
                && settledOwnRow.access.resourceMode === accountMode
                ? settledOwnRow : null;
            const row = reusableOwnRow ?? await readOriginalAccountActionMachine(account, target.machineId, params.signal);
            const access = row?.access;
            const foreignController = access !== undefined && access.custodian.accountId !== account.accountId;
            if ((foreignController || confirmation || provisionerRead) && row && access) {
                if (!row.installationId || !row.installationPublicKey) return failure('content_unavailable');
                machineCustody = { accountMode, installationId: row.installationId,
                    installationPublicKey: row.installationPublicKey, custodian: access.custodian };
            }
            // Own acquisition still proves controller custody; foreign custody has its own exact private carrier.
            if (actionId === 'machines.managed.acquire' && !foreignController
                && row?.access?.custodian.accountId !== account.accountId) return failure('admission_unavailable');
            if (!row || row.kind !== 'persistent' || row.installationId !== controller.installationId
                || row.revokedAt !== null || row.replacedByMachineId !== null
                || (row.access && (row.access.accessState !== 'ready'
                    || (!foreignController && row.access.resourceMode !== accountMode)))) return failure('content_unavailable');
        }
        usesControllerCodec = Boolean(machineCustody && machineCustody.custodian.accountId !== account.accountId
            && isManagedControllerCodecActionV1({ actionId, managedAdmission: projectExternalActionManagedAdmissionV1(actionId, input) }));
    }
    // Narrow the authenticated Account carrier before the installed daemon's
    // canonical Action policy creates the Ask. Human replay stays with that owner.
    params.signal?.throwIfAborted();
    const codecInvocation = usesControllerCodec || confirmation || provisionerRead ? ExternalActionRequesterInvocationV1Schema.safeParse({
        caller: context.actionCaller ?? { kind: 'host' }, surface: context.surface, authority: context.authority,
        callerPermissionMode: context.callerPermissionMode, callerInputConstraints: context.callerInputConstraints,
        workspaceWrites: context.workspaceWrites,
        ...(context.defaultSessionId != null ? { defaultSessionId: context.defaultSessionId } : {}),
        ...(confirmation ? { presentUserConfirmation: confirmation } : {}),
    }) : undefined;
    if (codecInvocation && !codecInvocation.success) return failure('admission_unavailable');
    const responseRecovery: UiActionResponseRecovery | undefined = acquireRecovery ? {} : undefined;
    const execution = await executeOriginalAccountActionTransport({ account, accountMode, binding, input, authority: context.authority,
        ...(codecInvocation?.success ? { invocation: codecInvocation.data } : {}),
        ...(invocation.pluginInvocation ? { pluginInvocation: invocation.pluginInvocation } : {}),
        ...(machineCustody ? { machineCustody } : {}),
        ...(responseRecovery ? { responseRecovery } : {}),
        ...(actionId === 'machines.managed.acquire' && context.managedAcquireSentRequest ? { sentRequest: context.managedAcquireSentRequest } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(actionId === MANAGED_EXEC_ACTION_ID_V1 && context.onTransportIssued ? { onTransportIssued: context.onTransportIssued } : {}),
        invalidResponseCode: 'managed_response_invalid', requestFailureCode: 'managed_request_failed' });
    const resume = responseRecovery?.resume;
    if (acquireRecovery && resume) {
        acquireRecovery.resume = () => acquireRecovery.withAccount(async (current, signal) => validateExecution(await resume({
            account: current, signal,
            // The approval observer validates this Artifact against the original
            // Action, Account, Home and request before consuming its result.
            readApproval: async artifactId => await current.fetchArtifact(artifactId, { signal, prepareRecipientKeys: false })
                ? { ok: true, result: { kind: 'approval_request_created', artifactId, actionId } }
                : null,
        })));
    }
    return validateExecution(execution);
}
