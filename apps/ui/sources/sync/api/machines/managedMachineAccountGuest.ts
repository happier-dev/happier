import { applyManagedMachineEnrollmentPolicies, ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { readHostReviewedParentV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { decodeBase64 } from '@/encryption/base64';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { projectManagedAgentStartActionInputV1, readManagedAcquireSessionStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { ManagedControllerContextOutputV1Schema,
    type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { resolveManagedMachineEnrollmentAdminAccessV1, resolveManagedMachineEnrollmentAgentIsolationV1, type ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ExternalActionRequesterInvocationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { watchManagedMachineChanges } from '@/sync/domains/machines/watchManagedMachineChanges';
import { createUiManagedAccountHomeRequest, normalizeUiManagedAccountMachine, type UiManagedAccountMachineNormalizer } from './managedMachineAccountHome';

/** Retained creation follows up through the invoking Account's existing child executor. */
export async function completeUiManagedAccountGuest(params: Readonly<{
    account: LazyActionAccountContext;
    context: ActionExecutorContext;
    input: Pick<ManagedAcquireInputV1, 'agentStart'>;
    machine: ManagedMachineFullV1;
    requestId: string;
    signal?: AbortSignal;
    resumeCreation?: boolean;
    normalizer?: UiManagedAccountMachineNormalizer;
}>): Promise<ManagedMachineFullV1> {
    const hasEnrollmentPolicies = resolveManagedMachineEnrollmentAdminAccessV1(params.machine.enrollmentIdentity)
        || resolveManagedMachineEnrollmentAgentIsolationV1(params.machine.enrollmentIdentity);
    const sessionStart = readManagedAcquireSessionStartV1(params.input.agentStart);
    if (!sessionStart && !hasEnrollmentPolicies) return params.machine;
    const post = createUiManagedAccountHomeRequest(params);
    const retained = await post('context', {
        homeId: params.machine.homeId, managedId: params.machine.id,
        expectedIntentRevision: params.machine.intentRevision, requestId: params.requestId,
        ...(hasEnrollmentPolicies ? { includeEnrollmentInstallation: true } : {}),
    }, ManagedControllerContextOutputV1Schema);
    const machine = normalizeUiManagedAccountMachine(params.normalizer, retained.machine);
    const port = params.context.hostReviewedChild;
    if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('enrollment_retired');
    params.signal?.throwIfAborted();
    const managedContinuation = {
        managedId: machine.id, creationRequestId: retained.requestId, expectedIntentRevision: machine.intentRevision,
    };
    if (hasEnrollmentPolicies) {
        const { account, signal } = params;
        const installation = retained.enrollmentInstallation;
        if (installation?.machineId !== machine.enrolledMachineId || account.serverIdentityId !== machine.homeId
            || account.accountId !== (machine.enrollmentAccountId ?? machine.custodianAccountId)) {
            throw new ManagedMachineControllerError('enrollment_retired');
        }
        const { executeOriginalAccountActionTransport, readOriginalAccountActionAuthentication } = await import('../externalActionAccountTransport');
        const authentication = readOriginalAccountActionAuthentication(account.credentials.token);
        if (!authentication) throw new ManagedMachineControllerError('admission_unavailable');
        const accountMode = await account.resolveAccountMode(params.signal);
        const reviewedParent = readHostReviewedParentV1(params.context);
        const requester = reviewedParent ? ExternalActionRequesterInvocationV1Schema.safeParse({
            caller: params.context.actionCaller ?? { kind: 'host' },
            surface: params.context.surface,
            authority: params.context.authority,
            callerPermissionMode: params.context.callerPermissionMode,
            callerInputConstraints: params.context.callerInputConstraints,
            workspaceWrites: params.context.workspaceWrites,
            ...(params.context.defaultSessionId != null ? { defaultSessionId: params.context.defaultSessionId } : {}),
            reviewedParent,
        }) : null;
        if (requester && !requester.success) throw new ManagedMachineControllerError('admission_unavailable');
        await applyManagedMachineEnrollmentPolicies({ machine, resumeCreation: params.resumeCreation, dispatch: request =>
            executeOriginalAccountActionTransport({ account, accountMode, input: request.input, authority: params.context.authority,
                binding: { serverIdentityId: machine.homeId, accountId: account.accountId, authentication,
                    actionId: request.actionId, requestId: retained.requestId, target: { kind: 'machine', machineId: installation.machineId } },
                machineCustody: { accountMode, installationId: installation.installationId,
                    installationPublicKey: decodeBase64(installation.installationPublicKey, 'base64url'),
                    custodian: { accountId: account.accountId } },
                ...(requester?.success ? { invocation: requester.data } : {}),
                managedContinuation, signal }),
        });
    }
    if (!sessionStart) return machine;
    let ready = machine;
    if (!machine.controller && isSetupInProgress(machine)) {
        const { account } = params;
        ready = await withActionAccountRequestSignal(account, params.signal, signal =>
            watchManagedMachineChanges({ serverId: account.serverId, managedId: machine.id, signal }, async nextChange => {
                let current = machine;
                while (isSetupInProgress(current)) {
                    const changed = nextChange();
                    signal?.throwIfAborted();
                    account.assertCurrent();
                    const latest = await post('context', {
                        homeId: machine.homeId, managedId: machine.id, requestId: retained.requestId,
                        expectedIntentRevision: machine.intentRevision,
                    }, ManagedControllerContextOutputV1Schema, signal);
                    current = normalizeUiManagedAccountMachine(params.normalizer, latest.machine);
                    if (current.enrolledMachineId !== machine.enrolledMachineId || current.creationState !== 'active'
                        || current.allocation !== 'bound' || current.desired !== 'start') {
                        throw new ManagedMachineControllerError('enrollment_retired');
                    }
                    if (isSetupInProgress(current)) await changed;
                }
                signal?.throwIfAborted();
                return current;
            }));
    }
    // Return the enrolled computer so its existing Setup recovery remains available.
    if (ready.machineSetup?.state === 'failed') return ready;
    const invocationServices = { managedMachine: ready, managedContinuation };
    if (!port) throw new ManagedMachineControllerError('enrollment_retired');
    const result = await port.invoke({ action: 'session.spawn_new', role: 'session.spawn_new',
        input: projectNativeJsonValueForTransport(projectManagedAgentStartActionInputV1(sessionStart, {
            executionTarget: { serverId: params.context.serverId ?? machine.homeId, machineId: machine.enrolledMachineId },
            managedCreation: { homeId: machine.homeId, managedId: machine.id,
                ...(machine.controller ? { controller: machine.controller } : {}) },
            ...(params.normalizer?.presetProjectFiles ? { projectFiles: params.normalizer.presetProjectFiles } : {}),
        })), invocationServices });
    if (!result.ok) throw new ManagedMachineControllerError(result.errorCode);
    const spawn = SessionSpawnNewActionResultV1Schema.safeParse(result.result);
    if (!spawn.success) throw new ManagedMachineControllerError('invalid_action_output');
    if (spawn.data.type === 'error') throw new ManagedMachineControllerError(spawn.data.code);
    if (spawn.data.type === 'pending') {
        params.context.operationOwnerUpdate?.update({ observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' } });
    } else params.context.operationOwnerUpdate?.update({ observation: null });
    return ready;
}

function isSetupInProgress(machine: ManagedMachineFullV1): boolean {
    return machine.machineSetup?.state === 'pending' || machine.machineSetup?.state === 'running';
}
