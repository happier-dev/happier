import { createHash } from 'node:crypto';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachinePresetPreparationBindingV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { withUnattendedPresetPreparationDeliveryV1, type UnattendedPresetPreparationEvidenceV1 } from '@happier-dev/protocol/actions/managedPresetPreparationApproval';
import { ActionExecuteFailureSchema, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MachinePresetActionOutputSchemasV1, MACHINE_PRESET_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetGetResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { dispatchOriginalAccountAction, readExternalActionRequesterInvocation } from '@/api/externalActionExecutionAuthorization';
import { observeManagedChildApprovalExecution } from '@/api/managedChildApproval';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { ManagedMachineControllerError } from './controllerErrors';
import type { ManagedMachineReconciliationInput } from './reconcile';
import { createManagedPresetHydrator, type ManagedPresetHydrator } from './presetHydration';

type PreparationProviderFacts = Pick<UnattendedPresetPreparationEvidenceV1,
    'provisionerBilling' | 'selectedBilling' | 'placement' | 'prices'>;

type FirstUsePreparation = Readonly<{
    input: ManagedMachineReconciliationInput['input'];
    options: ManagedMachineReconciliationInput['options'];
    machine: ManagedMachineReconciliationInput['machine'];
    hydrator: ManagedPresetHydrator;
}>;

function prepareAdmissionUnavailable(phase: 'prepare.admission_ports' | 'prepare.operation_result'): ManagedMachineControllerError {
    return new ManagedMachineControllerError('admission_unavailable', undefined, undefined, {
        phase, errorClass: 'ManagedMachineControllerError', errorCode: 'admission_unavailable', httpStatus: null,
    });
}

function readPrepareAdmissionStage(error: unknown) {
    if (!(error instanceof ManagedMachineControllerError) || error.code !== 'admission_unavailable') return undefined;
    switch (error.failureCause?.phase) {
        case 'prepare.admission_ports': return 'admission_ports';
        case 'prepare.operation_result': return 'operation_result';
        case 'dispatch.retained_requester': return 'retained_requester';
        case 'dispatch.retained_requester_installation': return 'retained_installation';
        default: return 'child_result';
    }
}

/** First-use preparation can spend only the starter's existing requester custody. */
export async function rebuildManagedPresetAtFirstUse(params: FirstUsePreparation, background?: Omit<UnattendedPresetPreparationEvidenceV1, 'input'>): Promise<boolean> {
    const { input, options, machine, hydrator } = params;
    const context = options.context;
    const authorization = context?.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionContext(authorization);
    const executeChild = context?.executeOrdinaryChildAction;
    const waitForCompletion = input.waitForActionOperationCompletion;
    // Codec-only controller custody carries no requester credential. Its warm
    // image remains usable with the ordinary CLI swap; it cannot start Prepare.
    if (!context || !authorization || !requester) return false;
    if (!executeChild || !waitForCompletion || !machine.preset || !machine.controller) {
        throw prepareAdmissionUnavailable('prepare.admission_ports');
    }
    const target = { kind: 'machine' as const, machineId: machine.controller.machineId };
    const preparation = { homeId: machine.homeId, id: machine.preset.id,
        expectedRevision: machine.preset.revision, machineId: target.machineId };
    const result = await executeChild(MACHINE_PRESET_PREPARE_ACTION_ID_V1, preparation, { externalActionTarget: target, signal: options.signal,
        execute: async (actionId, childInput, childContext) => {
            const childAuthority = readExternalActionBindingAuthority(authorization.binding, childContext.authority);
            const execution = await dispatchOriginalAccountAction({ actionId, input: childInput, requestId: childContext.actionRequestId!, target,
                credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl,
                serverIdentityId: machine.homeId, authority: childAuthority, requesterCustody: authorization,
                invocation: readExternalActionRequesterInvocation({ ...childContext, authority: childAuthority }), signal: options.signal,
                ...(background ? {
                    withMachineDelivery: (childAuthorization, deliver) => withUnattendedPresetPreparationDeliveryV1(
                        childAuthorization, { ...background, input: preparation }, deliver),
                } : {}) });
            return observeManagedChildApprovalExecution({ execution, ...(background ? {} : { context: childContext }), signal: options.signal,
                expectedOrigin: { actionId, requestId: childContext.actionRequestId!, accountId: authorization.binding.accountId,
                    serverIdentityId: machine.homeId, machineId: target.machineId },
                isCurrent: requester.isCustodyCurrent ?? requester.isCurrent,
                observeRecordedApprovalExecution: input.observeRecordedApprovalExecution });
        } });
    if (!result.ok) {
        // Home refuses Manage or a superseded preset revision before any Prepare effect is dispatched.
        if (result.effectAttempted === false && result.errorCode === 'credential_scope_denied') return false;
        throw ManagedMachineControllerError.fromActionFailure(result, MACHINE_PRESET_PREPARE_ACTION_ID_V1);
    }
    const accepted = MachinePresetActionOutputSchemasV1[MACHINE_PRESET_PREPARE_ACTION_ID_V1].parse(result.result);
    const completed = await waitForCompletion({ accountId: authorization.binding.accountId, machineId: target.machineId }, accepted.operationId);
    const terminal = completed ? readActionOperationTerminalResultV1(completed) : null;
    if (!terminal) throw prepareAdmissionUnavailable('prepare.operation_result');
    if (!terminal.ok) throw ManagedMachineControllerError.fromActionFailure(terminal, MACHINE_PRESET_PREPARE_ACTION_ID_V1);
    if (background) return true;
    const authority = readExternalActionBindingAuthority(authorization.binding, context.authority);
    const readContext: ActionExecutorContext = { surface: context.surface, authority, actionCaller: context.actionCaller };
    const deps = createAccountServerActionDeps({ token: requester.credentials.token, credentials: requester.credentials,
        serverId: context.serverId ?? configuration.activeServerId, serverHttpBaseUrl: requester.serverHttpBaseUrl,
        serverIdentityId: machine.homeId, isCredentialCurrent: requester.isCustodyCurrent ?? requester.isCurrent });
    const readPreset = async () => {
        const result = await deps.machinePresetAction!({ actionId: 'machines.presets.get',
            input: { homeId: machine.homeId, id: machine.preset!.id }, context: readContext, signal: options.signal });
        const failure = ActionExecuteFailureSchema.safeParse(result);
        if (failure.success) throw ManagedMachineControllerError.fromActionFailure(failure.data, 'machines.presets.get');
        return ManagedMachinePresetGetResultV1Schema.parse(result);
    };
    const requesterHydrator = createManagedPresetHydrator({ ...input, credentials: requester.credentials,
        token: requester.credentials.token, serverUrl: requester.serverHttpBaseUrl });
    const completedPreset = await readPreset();
    if (completedPreset.kind !== 'found') throw new ManagedMachineControllerError('credential_unavailable');
    await requesterHydrator.withPresetDefinition(completedPreset.preset, async completedContent => {
        const prepared = completedContent.prepared;
        if (!prepared) throw new ManagedMachineControllerError('credential_unavailable');
        await hydrator.replacePreparation(machine, prepared, options.signal);
    }, options.signal);
    return true;
}

// Different acquisitions can construct different drivers on the same daemon.
// The daemon signal identifies the owner and retires its complete attempt history.
const backgroundPreparation = new WeakMap<AbortSignal, Set<string>>();

export function scheduleManagedPresetPreparationAtFirstUse(params: FirstUsePreparation & Readonly<{
    content: Parameters<typeof createManagedMachinePresetPreparationBindingV1>[0]['content'] &
        Pick<ManagedMachinePresetContentV1, 'prepared'>;
    credentialConfigurations: ManagedMachinePresetPreparationBindingV1['credentialConfigurations'];
    readCliIdentity(signal: AbortSignal): Promise<string>;
    providerFacts: PreparationProviderFacts;
}>): void {
    const { input, machine, options } = params;
    const signal = input.preparationShutdownSignal;
    const context = options.context;
    const original = context?.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionContext(original);
    if (!signal || signal.aborted || !context || !original || !requester || !machine.preset || !machine.controller) return;

    let attempts = backgroundPreparation.get(signal);
    if (!attempts) backgroundPreparation.set(signal, attempts = new Set());
    const ownedAttempts = attempts;
    const presetId = machine.preset.id;
    const controller = machine.controller;
    const report = (error: unknown, phase: string) => {
        if (!signal.aborted) {
            const { errorClass, errorCode: reasonCode } = readUnexpectedActionErrorDiagnosticV1(error);
            const admissionStage = phase === 'execute_prepare' ? readPrepareAdmissionStage(error) : undefined;
            logger.warnLocalFile('[managed-preset.background-prepare] Failed', {
                presetId, code: error instanceof ManagedMachineControllerError ? error.code : 'background_preparation_failed',
                phase, errorClass, ...(reasonCode === null ? {} : { reasonCode }),
                ...(admissionStage === undefined ? {} : { admissionStage }),
            });
        }
    };
    void (async () => {
        // Borrow the installed snapshot before Acquire can retire it. The supplier and
        // Prepare then run against the daemon lifetime while the cold Session continues.
        const retained = requester.retainForOperation
            ? await requester.retainForOperation(signal)
            : { authorization: original, dispose: requester.retain() };
        let phase = 'read_cli_identity';
        try {
            const cliIdentity = await params.readCliIdentity(signal);
            signal.throwIfAborted();
            phase = 'bind_preparation';
            const binding = createManagedMachinePresetPreparationBindingV1({ content: params.content,
                credentialConfigurations: params.credentialConfigurations, machineId: controller.machineId, cliIdentity });
            const prior = params.content.prepared;
            if ((prior?.status === 'failed' || prior?.status === 'cancelled') && sameStrictJsonValue(prior.binding, binding)) return;

            const identity = createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({
                homeId: machine.homeId, presetId, controller, binding,
            }));
            const key = createHash('sha256').update(identity).digest('hex');
            if (ownedAttempts.has(key)) return;
            ownedAttempts.add(key);

            phase = 'execute_prepare';
            const started = await rebuildManagedPresetAtFirstUse({ ...params, options: { ...options, signal,
                context: { ...context, externalActionExecutionAuthorization: retained.authorization },
            } }, { ...params.providerFacts, accountId: original.binding.accountId, installationId: original.binding.installationId });
            if (!started) {
                // A Home refusal before effect does not consume this image's build.
                ownedAttempts.delete(key);
                report(new ManagedMachineControllerError('credential_scope_denied'), phase);
            }
        } catch (error) {
            report(error, phase);
        } finally {
            await retained.dispose().catch(error => report(error, 'release_requester'));
        }
    })().catch(error => report(error, 'retain_requester'));
}
