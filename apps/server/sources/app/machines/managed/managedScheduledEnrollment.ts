import type { Tx } from '@/storage/inTx';
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { resolveMachinePresetForAcquireInTx } from './machinePresetService';
import { readManagedEnrollmentAccessInTx } from './restrictedControllerEnrollment';
import { applyManagedCreationScopeEndInTx, readScheduledManagedCreationRunInTx, scheduledManagedCreationRunWhere } from './managedCreationBirth';
import { ManagedMachineError, readManagedController, readManagedEnrollmentAccountId, type StoredManagedMachine } from './managedRows';

type ScheduledManagedCreationRun = NonNullable<Awaited<ReturnType<typeof readScheduledManagedCreationRunInTx>>>;

/** Pairing is the admission boundary for the guest's starter-owned sign-in. */
export async function readScheduledEnrollmentRefusalInTx(tx: Tx, row: StoredManagedMachine, run: ScheduledManagedCreationRun) {
    if (!run.automationId) return 'automation_disabled';
    const enabledAutomation = { id: run.automationId, accountId: run.accountId, enabled: true, deletedAt: null };
    const enabledSource = run.triggerId
        ? await tx.automationTrigger.findFirst({
            where: { id: run.triggerId, enabled: true, deletedAt: null, automation: enabledAutomation },
            select: { id: true },
        })
        : await tx.automation.findFirst({ where: enabledAutomation, select: { id: true } });
    if (!enabledSource) return 'automation_disabled';
    const account = await tx.account.findUnique({ where: { id: run.accountId }, select: { encryptionMode: true } });
    if (account?.encryptionMode !== 'plain') return 'automation_rearm_required';
    if ((await readManagedEnrollmentAccessInTx(tx, row)).unattendedSignIn !== 'full') return 'automation_rearm_required';
    const controller = readManagedController(row);
    if (!controller || !row.presetId) return 'admission_unavailable';
    try {
        const preset = await resolveMachinePresetForAcquireInTx(tx, {
            accountId: run.accountId, homeId: row.homeId, id: row.presetId, boundController: controller, checkCapacity: false,
        });
        if (preset.kind === 'refused') return preset.code;
        if (preset.kind !== 'ready' || preset.preset.controller?.machineId !== controller.machineId
            || preset.preset.controller.installationId !== controller.installationId
            || preset.custodianAccountId !== row.custodianAccountId) return 'controller_unavailable';
    } catch (error) {
        if (error instanceof ManagedMachineError) return error.code;
        throw error;
    }
    return null;
}

export async function retireScheduledEnrollmentInTx(tx: Tx, row: StoredManagedMachine, run: ScheduledManagedCreationRun, errorCode: string) {
    const now = new Date();
    const { changed } = await failAutomationRunWithoutContentInTx({
        tx, runId: run.id, accountId: run.accountId, previousState: 'queued',
        where: { ...scheduledManagedCreationRunWhere(row), managedCreationId: row.id },
        settleWorkflowCustody: run.workflowCustodyState !== null, now, errorCode, tellPerson: true,
    });
    if (!changed) throw new ManagedMachineError('intent_changed');
    await applyManagedCreationScopeEndInTx(tx, {
        managedId: row.id, accountId: run.accountId, endedAt: now.getTime(),
        source: { kind: 'run', source: { kind: 'workflow_run', runId: run.id } },
    });
}
