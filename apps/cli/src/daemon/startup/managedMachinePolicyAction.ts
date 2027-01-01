import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionExecutorContext, ActionExecutorDeps, ActionsSettingsV1, createActionExecutor } from '@happier-dev/protocol';
import { readExplicitActionApprovalPreferenceV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { deriveManagedStartApprovalRequestIdV1 } from '@happier-dev/protocol/approvals/creation';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedPolicyPurposeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { ManagedMachineActionInputSchemasV1, type ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { hasEndedBoundSessionDeletion } from '@/machines/managed/managedRetentionPolicy';

/** The computer was made for the person whose daemon runs it, and no Team pays for it. */
function isOwnManagedMachine(machine: ManagedMachineReadSnapshotV1): boolean {
    return (machine.enrollmentAccountId ?? machine.custodianAccountId) === machine.custodianAccountId
        && machine.launch !== undefined && !machine.launch.credentials?.some(credential => 'teamId' in credential);
}

/** Run managed policy through its recorded consent or the shared approval flow. */
export async function executeManagedMachinePolicyAction<Machine extends ManagedMachineReadSnapshotV1>(input: Readonly<{
    machine: Machine;
    reviewedMachineRead?: ManagedMachineReadV1;
    /** The Home verified that this Account itself caused the start. */
    causedByCustodian?: true;
    /** The Home verified accepted work that this computer is set to wake for. */
    acceptedWork?: true;
    purpose: ManagedPolicyPurposeV1;
    context: ActionExecutorContext;
    serverId: string;
    runApproved(context: ActionExecutorContext): Promise<Machine>;
    /** The person's saved Action settings, given only by the daemon that runs their own computers. */
    readOwnActionsSettings?(): ActionsSettingsV1;
    createExecutor(options: Readonly<{
        hostActionApprovalLifetime: Readonly<{ operationId: string; signal: AbortSignal }>;
        managedMachineAction: NonNullable<ActionExecutorDeps['managedMachineAction']>;
        managedPolicyOperation: true;
    }>): Pick<ReturnType<typeof createActionExecutor>, 'execute'>;
}>): Promise<Machine> {
    const { machine, context } = input;
    const operationId = context.operationAcceptance?.operationId;
    const signal = context.signal;
    if (!operationId || !signal || !context.operationOwnerUpdate) {
        throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
    }
    // Cancel commits cleanup intent, and Archive ends an unused Fresh target's scope.
    // Home admits the exact policy and revision before the controller submits native work.
    const retainedDelete = input.purpose.kind === 'retention' && machine.retention.kind !== 'until-delete'
        && machine.retention.effect === 'delete' && machine.desired === 'delete';
    if (input.purpose.kind === 'creation-cleanup'
        || (input.purpose.kind === 'retention'
            && (retainedDelete && hasEndedBoundSessionDeletion(machine)
                || machine.retention.kind === 'unused' && machine.retention.effect === 'stop'
                    && (machine.desired === 'stop' || machine.desired === 'suspend')))) {
        return await input.runApproved(context);
    }
    const actionId = machine.desired === 'delete' ? MANAGED_DELETE_ACTION_ID_V1 : MANAGED_POWER_SET_ACTION_ID_V1;
    const actionInput = {
        homeId: machine.homeId, managedId: machine.id, intent: machine.desired,
        when: 'now', expectedRevision: machine.intentRevision,
        ...(machine.desired === 'delete' ? { reviewedDependencies: true } : {}),
    };
    // The approved effect is this Machine's Start at the reviewed revision.
    // Each Send retains its original identity and operation receipt outside the Ask.
    const actionRequestId = input.purpose.kind === 'accepted-input-start'
        && (machine.desired === 'start' || machine.desired === 'resume')
        && !context.externalActionExecutionAuthorization && !context.externalActionCredential
        ? deriveManagedStartApprovalRequestIdV1(actionInput)
        : context.actionRequestId;
    const externalActionTarget = context.externalActionTarget
        ?? (machine.controller ? { kind: 'machine' as const, machineId: machine.controller.machineId } : undefined);
    // The daemon starts this itself; its Action settings are those of the CLI surface.
    const surface = context.surface ?? 'cli';
    // Accepted work starts the computer unless the person whose daemon runs it saved Ask, also when they
    // made it for a Team member: who may send it work and whether work wakes it were decided before.
    // The person's saved Allow answers a power change of their own computer that they caused themselves; an
    // idle rule is theirs. A separate Delete request, other changes of a Team's or another person's computer,
    // and work somebody else caused or whose author isn't known still need a person's answer.
    const causedByOwner = input.purpose.kind === 'retention' || input.causedByCustodian === true;
    const ownSettings = (causedByOwner || input.acceptedWork) && actionId === MANAGED_POWER_SET_ACTION_ID_V1
        ? input.readOwnActionsSettings?.() : undefined;
    const savedPreference = ownSettings && readExplicitActionApprovalPreferenceV1(actionId, ownSettings, { surface });
    if (ownSettings && input.acceptedWork && savedPreference !== true) return await input.runApproved(context);
    const allowedBySetting = causedByOwner && savedPreference === false && isOwnManagedMachine(machine);
    let settledMachine: Machine | undefined;
    let approvedFailure: Readonly<{ error: unknown }> | undefined;
    const result = await input.createExecutor({
        hostActionApprovalLifetime: { operationId, signal },
        managedPolicyOperation: true,
        managedMachineAction: async request => {
            if (request.actionId === 'machines.managed.get') {
                const target = ManagedMachineActionInputSchemasV1['machines.managed.get'].safeParse(request.input);
                if (target.success && target.data.homeId === machine.homeId && 'managedId' in target.data && target.data.managedId === machine.id) {
                    return input.reviewedMachineRead ?? machine;
                }
            }
            if (request.actionId !== actionId
                || request.context.operationAcceptance?.operationId !== operationId
                || request.context.signal !== signal
                || request.context.operationOwnerUpdate !== context.operationOwnerUpdate) {
                throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            }
            try { settledMachine = await input.runApproved(request.context); }
            catch (error) { approvedFailure = { error }; throw error; }
            return { kind: 'accepted', managedId: settledMachine.id, intentRevision: settledMachine.intentRevision, operation: { operationId } };
        },
    }).execute(actionId, actionInput, { ...context, surface, actionRequestId, authority: 'account_automation',
        actionCaller: { kind: 'host' }, serverId: input.serverId,
        // The previewed retention rule supplies consent. Keep the executor's Action enablement check.
        ...(retainedDelete ? { bypassApprovals: true } : allowedBySetting ? {} : { approvalDeciderRequirement: 'person' as const }),
        ...(externalActionTarget ? { externalActionTarget } : {}) });
    if (!result.ok) {
        if (approvedFailure) throw approvedFailure.error;
        throw Object.assign(new Error(result.error), { code: result.errorCode, actionFailure: result });
    }
    if (!settledMachine) {
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        const errorCode = approval.success ? 'approval_required' : 'admission_unavailable';
        const failure = { ok: false as const, errorCode, error: errorCode,
            ...(approval.success ? { details: { approval: approval.data } } : {}) };
        throw Object.assign(new Error(errorCode), { code: errorCode, actionFailure: failure });
    }
    return settledMachine;
}
