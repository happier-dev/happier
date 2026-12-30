import { createHash, randomUUID } from 'node:crypto';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readManagedMachinePresetPreparationPreferenceV1,
    type ManagedMachinePresetPreparationBindingV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import { ManagedMachinePresetListResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { createManagedPresetHydrator } from './presetHydration';
import { withUnattendedPresetPreparationDeliveryV1, type UnattendedPresetPreparationEvidenceV1 } from '@happier-dev/protocol/actions/managedPresetPreparationApproval';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MachinePresetActionOutputSchemasV1, MACHINE_PRESET_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { dispatchOriginalAccountAction, readExternalActionRequesterInvocation, type ReadInstalledMachine } from '@/api/externalActionExecutionAuthorization';
import { observeManagedChildApprovalExecution } from '@/api/managedChildApproval';
import { logger } from '@/ui/logger';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { ManagedMachineControllerError } from './controllerErrors';
import type { ManagedMachineReconciliationInput } from './reconcile';

type PreparationProviderFacts = Pick<Extract<UnattendedPresetPreparationEvidenceV1, { savedRebuildConsent?: undefined }>,
    'provisionerBilling' | 'selectedBilling' | 'placement' | 'prices'>;
type PreparationDelivery = Pick<UnattendedPresetPreparationEvidenceV1, 'accountId' | 'installationId'>
    & (PreparationProviderFacts | Readonly<{ savedRebuildConsent: true }>);

type FirstUsePreparation = Readonly<{
    input: ManagedMachineReconciliationInput['input'];
    options: ManagedMachineReconciliationInput['options'];
    machine: ManagedMachineReconciliationInput['machine'];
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
async function dispatchFirstUsePreparation(params: FirstUsePreparation, background: PreparationDelivery): Promise<boolean> {
    const { input, options, machine } = params;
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
                withMachineDelivery: (childAuthorization, deliver) => withUnattendedPresetPreparationDeliveryV1(
                    childAuthorization, { ...background, input: preparation }, deliver),
            });
            return observeManagedChildApprovalExecution({ execution, signal: options.signal,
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
    savedRebuildConsent?: true;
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
            const status = prior?.status;
            if (prior && (status === 'failed' || status === 'cancelled') && sameStrictJsonValue(prior.binding, binding)) return;

            const identity = createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({
                homeId: machine.homeId, presetId, controller, binding,
            }));
            const key = createHash('sha256').update(identity).digest('hex');
            if (ownedAttempts.has(key)) return;
            ownedAttempts.add(key);

            phase = 'execute_prepare';
            const evidence = params.savedRebuildConsent ? { savedRebuildConsent: true as const } : params.providerFacts;
            const started = await dispatchFirstUsePreparation({ ...params, options: { ...options, signal,
                context: { ...context, externalActionExecutionAuthorization: retained.authorization },
            } }, { ...evidence, accountId: original.binding.accountId, installationId: original.binding.installationId });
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

/** The online builder revisits the current saved choices once per daemon start. */
export async function rebuildManagedPresetsAfterUpdate(params: Readonly<{
    credentials: StoredCredentials;
    accountId: string;
    installationId: string;
    homeId: string;
    machineId: string;
    serverId: string;
    serverUrl: string;
    signal: AbortSignal;
    list: NonNullable<ActionExecutorDeps['machinePresetAction']>;
    readMachine: ReadInstalledMachine;
    waitForCompletion: NonNullable<ManagedMachineReconciliationInput['input']['waitForActionOperationCompletion']>;
}>): Promise<void> {
    const { credentials, accountId, installationId, homeId, machineId, serverId, serverUrl, signal } = params;
    const authority = 'account_automation' as const;
    const surface = 'rpc' as const;
    const caller = { kind: 'host' as const };
    const context = { authority, surface, actionCaller: caller, serverId, serverIdentityId: homeId };
    const hydrator = createManagedPresetHydrator({ credentials, serverUrl });
    const target = { kind: 'machine' as const, machineId };
    let cursor: string | undefined;
    do {
        signal.throwIfAborted();
        const rawPage = await params.list({ actionId: 'machines.presets.list', input: { homeId, ...(cursor ? { cursor } : {}) },
            context, signal });
        const page = ManagedMachinePresetListResultV1Schema.safeParse(rawPage);
        if (!page.success || page.data.kind !== 'listed') return;
        cursor = page.data.cursor;
        for (const preset of page.data.presets) {
            signal.throwIfAborted();
            if (preset.archivedAt !== undefined || (preset.owner.kind === 'account' && preset.owner.accountId !== accountId)) continue;
            try {
                const rebuild = await hydrator.withPresetDefinition(preset, async content => {
                    const status = content.prepared?.status;
                    const preference = readManagedMachinePresetPreparationPreferenceV1(content.launch?.provider, content.preparation);
                    return preference?.enabled === true && preference.whenHappierUpdates === 'rebuild-automatically'
                        && content.prepared?.binding.machineId === machineId
                        && (status === 'ready' || status === 'building' || content.prepared.previousImage !== undefined);
                }, signal, { requireAccountAuthorship: true, verifyPresetTeam: true });
                if (!rebuild) continue;
                const input = { homeId, id: preset.id, expectedRevision: preset.revision, machineId };
                const result = await dispatchOriginalAccountAction({ actionId: MACHINE_PRESET_PREPARE_ACTION_ID_V1, input,
                    requestId: randomUUID(), target, credentials, readExecutorMachine: params.readMachine,
                    serverHttpBaseUrl: serverUrl, serverIdentityId: homeId, authority, invocation: { caller, authority, surface }, signal,
                    withMachineDelivery: (authorization, deliver) => withUnattendedPresetPreparationDeliveryV1(
                        authorization, { input, accountId, installationId, savedRebuildConsent: true }, deliver),
                });
                if (!result?.ok) {
                    // Team listings include members with read access. Home checks Manage before dispatch.
                    if (preset.owner.kind === 'team' && result?.errorCode === 'credential_scope_denied'
                        && result.effectAttempted === false) continue;
                    logger.warnLocalFile('[managed-preset.background-prepare] Startup admission refused', {
                        presetId: preset.id, code: result?.errorCode, phase: result?.failureCause?.phase,
                    });
                    continue;
                }
                const accepted = MachinePresetActionOutputSchemasV1[MACHINE_PRESET_PREPARE_ACTION_ID_V1].safeParse(result.result);
                if (accepted.success) await params.waitForCompletion({ accountId, machineId }, accepted.data.operationId);
            } catch (error) {
                if (signal.aborted) return;
                logger.warnLocalFile('[managed-preset.background-prepare] Startup preparation failed', {
                    presetId: preset.id, ...readUnexpectedActionErrorDiagnosticV1(error),
                });
            }
        }
    } while (cursor);
}
