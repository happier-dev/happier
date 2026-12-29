import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { createUiConnectedAccountMetadataSource } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import { createUiConnectedAccountCredentialPersistence } from '@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence';
import { parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { ManagedMachineControllerError, createManagedNativeObservationWait, prepareManagedMachineDeleteIntent, settleManagedMachineDeleteIntent, withManagedControlConnections,
    assertManagedPowerIntentConfirmed, executeManagedMachinePowerIntent, projectManagedDeleteTailnetWarning, settleManagedMachineResize, settleManagedNativeIntent } from '@happier-dev/cli-common/machines/managed';
import { ManagedControlAdmissionInputV1Schema, ManagedAdmissionOutputV1Schema, ManagedControllerSubmitOutputV1Schema,
    ManagedControllerMachineOutputV1Schema, ManagedControllerResizeReportV1Schema, ManagedOpaquePresetResizeInputV1Schema,
    type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isManagedHomeOwnedControlV1, isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { decodePlainMachineStoredContent, resolvePublishedMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { admitMachineRowPlainMode } from '@happier-dev/sync-client';
import { readAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readMachineRows } from './machineRowsApi';
import { createUiManagedAccountHome, createUiManagedAccountHomeRequest,
    normalizeUiManagedAccountMachine } from './managedMachineAccountHome';
import { createUiManagedAccountNative, readUiManagedAccountControlAdmission } from './managedMachineAccountNative';
import { createUiManagedAccountCredential } from './managedMachineAccountCredential';
import { hydrateUiManagedOpaquePreset, isUiManagedOpaquePresetCarrier,
    type UiManagedOpaquePresetHydration } from './managedMachineAccountAcquire';
import { log } from '@/log';
import { BrokerJobSuccessV1Schema, HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { signInstalledBrokerPress, withInstalledBrokerJobSigningSeed } from '@/sync/ops/actions/actionAccountAutomationArming';

type Control = Readonly<{ action: 'machines.managed.resize'; input: ManagedMachineActionInputV1<'machines.managed.resize'> }>
    | Readonly<{ action: 'machines.managed.power.set'; input: ManagedMachineActionInputV1<'machines.managed.power.set'> }>
    | Readonly<{ action: 'machines.managed.delete'; input: ManagedMachineActionInputV1<'machines.managed.delete'> }>;

async function readPublishedDeleteTailnetWarning(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal) {
    const readTransport = account.readTransport;
    try {
        return await withActionAccountRequestSignal(account, signal, async ownedSignal => {
            const expectedAccountMode = await account.resolveAccountMode(ownedSignal);
            if (expectedAccountMode !== 'plain') return;
            const rows = await readMachineRows({ ...(readTransport ? { readTransport } : { request: account.request }),
                machineIds: [machineId], signal: ownedSignal });
            account.assertCurrent();
            const row = rows.get(machineId);
            if (!row?.daemonState || resolvePublishedMachineDataEncryptionKeyV1({ machine: row, openedDataEncryptionKey: null,
                expectedAccountMode, viewerAccountId: account.accountId }).status !== 'plain') return;
            admitMachineRowPlainMode({ access: row.access, viewerAccountId: account.accountId,
                custody: readAccountE2eeCustody(account.credentials) });
            const opened = StoredMachinePublishedDaemonStateV1Schema.safeParse(decodePlainMachineStoredContent(row.daemonState));
            if (opened.success) return projectManagedDeleteTailnetWarning(opened.data);
        });
    } catch {
        signal?.throwIfAborted();
        account.assertCurrent();
    }
}

/** Home admits the intent once; the foreground Account continues its retained native effects. */
export async function executeUiManagedAccountControl(params: Readonly<{
    account: LazyActionAccountContext; context: ActionExecutorContext; signal?: AbortSignal;
}>, control: Control): Promise<ActionExecuteResult> {
    const requestId = params.context.actionRequestId!;
    const post = createUiManagedAccountHomeRequest(params);
    const failure = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode });
    try {
        const admission = await post('admit-control', ManagedControlAdmissionInputV1Schema.parse({ ...control, requestId }),
            ManagedAdmissionOutputV1Schema);
        const admittedMachine = admission.machine;
        if ('brokerRentalControl' in admission && admission.brokerRentalControl) {
            const rental = admission.brokerRentalControl;
            const { command, entryDigest } = rental;
            const requestedCommand = control.action === MANAGED_DELETE_ACTION_ID_V1 && control.input.when === 'now' ? 'delete'
                : control.action === MANAGED_POWER_SET_ACTION_ID_V1 && control.input.when === 'now'
                    && (control.input.intent === 'start' || control.input.intent === 'resume') ? 'wake' : null;
            if (command !== requestedCommand || !('managedId' in control.input)
                || admittedMachine.id !== control.input.managedId) return failure('broker_operation_unavailable');
            const binding = bindUiBrokerAccount(params.account, params.signal);
            if (binding.kind !== 'bound' || binding.broker.pin.homeId !== control.input.homeId) return failure('broker_signer_unavailable');
            const { pin, authority, post: send } = binding.broker;
            const operand = rental.command === 'wake'
                ? { kind: 'rental-control', command, managedIds: [control.input.managedId], lease: rental.lease }
                : { kind: 'rental-control', command, managedIds: [control.input.managedId] };
            const signing = await authority();
            const issuedAt = Date.now();
            const job = await withInstalledBrokerJobSigningSeed(signing, false, (homeId, seed) => signInstalledBrokerPress(seed, {
                v: 1, brokerId: pin.brokerId, homeId, operationId: requestId, actionId: control.action,
                requester: { accountId: params.account.accountId, sessionId: null },
                issuedAt, expiresAt: issuedAt + pin.proofLifetimeMs,
            }, operand, [entryDigest]));
            if (!job) return failure('broker_signer_unavailable');
            try {
                if (!BrokerJobSuccessV1Schema.safeParse(await send(HOME_BROKER_JOBS_PATH_V1, job)).success) {
                    return failure('broker_operation_unavailable');
                }
            } catch (error) {
                return parseActionExecuteFailure(error) ?? failure('broker_operation_unavailable');
            }
            return { ok: true, result: { kind: 'accepted', managedId: admittedMachine.id, intentRevision: admittedMachine.intentRevision,
                ...(params.context.operationAcceptance ? { operation: { operationId: params.context.operationAcceptance.operationId } } : {}) } };
        }
        // Home's hosted worker performs a funded row's Start, Stop and cleanup. A computer nobody made yet is gone with the Delete itself.
        if (control.action === MANAGED_DELETE_ACTION_ID_V1 && admittedMachine.allocation === 'confirmed-absent' || isManagedHomeOwnedControlV1(admittedMachine, control.action, control.input)) {
            return { ok: true, result: { kind: 'accepted', managedId: admittedMachine.id, intentRevision: admittedMachine.intentRevision,
                ...(params.context.operationAcceptance ? { operation: { operationId: params.context.operationAcceptance.operationId } } : {}) } };
        }
        const opaqueCarrier = isUiManagedOpaquePresetCarrier(admission) ? admission : null;
        if (isManagedOpaquePresetMachineV1(admittedMachine) && !opaqueCarrier) return failure('content_unavailable');
        const opaque = opaqueCarrier === null ? null : await hydrateUiManagedOpaquePreset({ account: params.account,
            carrier: opaqueCarrier, signal: params.signal });
        try {
            let machine = opaque?.machine ?? normalizeUiManagedAccountMachine(undefined, admittedMachine);
            if (control.action === MANAGED_RESIZE_ACTION_ID_V1) {
                let resolved: Awaited<ReturnType<UiManagedOpaquePresetHydration['prepareResize']>> | null = null;
                if (opaque !== null) {
                    const opaqueResize = ManagedOpaquePresetResizeInputV1Schema.safeParse(control.input);
                    if (!opaqueResize.success) return failure('content_unavailable');
                    resolved = await opaque.prepareResize(opaqueResize.data.presetContentOverride);
                    machine = resolved.machine;
                }
                const size = resolved?.size ?? ('size' in control.input ? control.input.size : null);
                if (!size) return failure('content_unavailable');
                const provisioner = opaque?.admission.provisioner ?? admission.resizeProvisioner;
                if (!provisioner) return failure('admission_unavailable');
                const admitted = { provisioner, providerPluginId: machine.launch.provider.pluginId };
                const client = createUiManagedAccountHome({ ...params, requestId, provisioner,
                    ...(opaque === null ? {} : { normalizer: opaque.normalizer }) });
                const credential = createUiManagedAccountCredential({ account: params.account, home: client.home, signal: params.signal });
                const native = createUiManagedAccountNative({ ...params, requestId }, admitted, () => machine, () => undefined, credential);
                const result = await settleManagedMachineResize({ machine, size, provisioner, invoke: native.invoke, requestId,
                    io: { signal: params.signal },
                    guestStartup: { transport: provisioner.bootstrapTransport },
                    waitForObservation: createManagedNativeObservationWait(params.signal),
                    onReportFailure: error => log.log(JSON.stringify(projectActionFailureCauseV1(error, control.action))),
                    report: async body => {
                        if (opaque === null) {
                            const { result, observation } = body;
                            await client.home.row('report-resize', ManagedControllerResizeReportV1Schema.parse(body), null);
                            return { result, ...(observation === undefined ? {} : { observation }) };
                        }
                        const report = await opaque.prepareResizeReport(body);
                        if (!report) throw new ManagedMachineControllerError('content_unavailable');
                        await post('report-resize', ManagedControllerResizeReportV1Schema.parse(report), ManagedControllerMachineOutputV1Schema, null);
                        return { result: report.result, presetContent: report.presetContent,
                            ...(report.observation === undefined ? {} : { observation: report.observation }) };
                    },
                });
                return { ok: true, result };
            }
            const accepted = (warning?: Awaited<ReturnType<typeof readPublishedDeleteTailnetWarning>>): ActionExecuteResult => ({ ok: true, result: { kind: 'accepted', managedId: machine.id,
                intentRevision: machine.intentRevision,
                ...(warning ? { warning } : {}),
                ...(params.context.operationAcceptance ? { operation: { operationId: params.context.operationAcceptance.operationId } } : {}) } });
            if (machine.desiredWhen !== 'now') return accepted();
            const admitted = opaque?.admission ?? readUiManagedAccountControlAdmission(params.account, machine);
            const client = createUiManagedAccountHome({ ...params, requestId, provisioner: admitted.provisioner,
                ...(opaque === null ? {} : { normalizer: opaque.normalizer }) });
            const credential = createUiManagedAccountCredential({ account: params.account, home: client.home, signal: params.signal });
            const native = createUiManagedAccountNative({ ...params, requestId }, admitted, () => machine, () => undefined, credential);
            const controlInvoke = withManagedControlConnections(native.invoke, () => machine,
                params.account.accountLifetime.scope.accountId === machine.custodianAccountId ? {
                    listAccounts: createUiConnectedAccountMetadataSource(params.account).listAccounts,
                    async readConfigurationValues(profile, signal) {
                        const persistence = createUiConnectedAccountCredentialPersistence(params.account, signal);
                        const row = await persistence.readConfiguration(profile.ref);
                        if (!row || row.revisionSemantics !== 'revisioned' || row.configurationRevision !== profile.configurationRevision
                            || row.target.kind !== 'account' || !sameQualifiedConnectedAccountRef(row.target.ref, profile.ref)) return;
                        const opened = await persistence.content.open('configuration', undefined, row.configurationContent);
                        return parseConnectedAccountConfigurationRecordContent(opened, row.configurationRevision, 'account').values;
                    },
                } : undefined);
            if (control.action === MANAGED_DELETE_ACTION_ID_V1) {
                machine = await prepareManagedMachineDeleteIntent({ machine, requestId, provisioner: admitted.provisioner,
                    home: client.home, invoke: controlInvoke, signal: params.signal });
                if (machine.allocation === 'confirmed-absent') return accepted();
            }
            const submitted = await post('submit-intent', client.home.correlation(machine), ManagedControllerSubmitOutputV1Schema);
            machine = normalizeUiManagedAccountMachine(opaque?.normalizer, submitted.machine);
            const outstanding = machine.submittedNativeEffect;
            if (!submitted.submitted && (control.action !== MANAGED_DELETE_ACTION_ID_V1 || outstanding?.intent !== 'delete')) {
                return failure('native_intent_unconfirmed');
            }
            const correlation = outstanding ? { ...client.home.correlation(machine), requestId: outstanding.requestId,
                expectedIntentRevision: outstanding.intentRevision, controller: outstanding.controller } : client.home.correlation(machine);
            if (control.action === MANAGED_DELETE_ACTION_ID_V1) {
                const warning = submitted.submitted && machine.enrolledMachineId
                    ? await readPublishedDeleteTailnetWarning(params.account, machine.enrolledMachineId, params.signal) : undefined;
                machine = await settleManagedMachineDeleteIntent({ machine, invoke: controlInvoke, io: { signal: params.signal },
                    report: async deletion => machine = await client.home.row('report-intent', { ...correlation, ...deletion }, null),
                    onNativeFailureReportError: error => log.log(JSON.stringify(projectActionFailureCauseV1(error, control.action))),
                });
                return accepted(warning);
            }
            const power = await settleManagedNativeIntent({
                invoke: () => executeManagedMachinePowerIntent({ machine, invoke: controlInvoke,
                    guestStartup: { transport: admitted.provisioner.bootstrapTransport },
                    io: { signal: params.signal }, waitForObservation: createManagedNativeObservationWait(params.signal) }),
                report: async outcome => { machine = await client.home.row('report-intent', { ...correlation, ...outcome }, null); },
                onReportFailure: error => log.log(JSON.stringify(projectActionFailureCauseV1(error, control.action))),
            });
            assertManagedPowerIntentConfirmed(machine, power);
            return accepted();
        } finally {
            opaque?.dispose();
        }
    } catch (error) {
        if (error instanceof ManagedMachineControllerError) {
            return error.toActionFailure(control.action);
        }
        throw error;
    }
}
