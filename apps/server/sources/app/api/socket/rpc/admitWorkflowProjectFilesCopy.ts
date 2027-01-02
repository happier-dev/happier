import type { Socket } from 'socket.io';
import { AutomationStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { openAutomationStoredWorkflowDefinitionV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineInstallationBindingV2Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readSessionProjectFilesCopySourceOperandV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import {
    SocketRpcWorkflowProjectFilesCopyOperandV1Schema,
    SocketRpcWorkflowProjectFilesCopyV1Schema,
    type SocketRpcMachineAdmissionContextV1,
    type SocketRpcWorkflowProjectFilesCopyAdmissionV1,
} from '@happier-dev/protocol/socketRpc';
import { canCopyWorkflowProjectFilesForCauseV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { placeWorkflowPoolRunV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { readManagedOpaquePresetContent } from '@/app/machines/managed/managedRows';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { workerLeaseActiveWhere } from '@/app/workers/workerLeaseContract';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { readCurrentSocketCredential } from '../socketCredentialCurrentness';

type WorkflowProjectFilesCopyRelayAdmission = Readonly<{
    source: SocketRpcMachineAdmissionContextV1;
    request: SocketRpcWorkflowProjectFilesCopyAdmissionV1;
    carrierPublicKey?: string;
}>;

async function matchesFrozenPlainOperand(tx: Tx, input: Readonly<{
    frozen: unknown;
    accountVersion: number;
    accountId: string;
    rawOperand: unknown;
    homeId: string;
    managedCreationId: string | null;
    sourceMachineId: string;
    receiverMachineId: string;
}>): Promise<boolean> {
    const operand = SocketRpcWorkflowProjectFilesCopyOperandV1Schema.safeParse(input.rawOperand);
    if (!operand.success) return false;
    const opened = openAutomationStoredWorkflowDefinitionV2({ workflow: input.frozen,
        encryption: { kind: 'available', witness: { mode: 'plain', version: input.accountVersion, contentKeyFingerprint: null } } });
    if (opened.kind !== 'available') return false;
    const placement = opened.definition.workspace?.sessionPlacement;
    const target = { serverId: input.homeId, machineId: input.receiverMachineId };
    if (!placement || ('homeId' in placement && placement.homeId !== target.serverId)
        || (placement.kind === 'machine' && (placement.target.serverId !== target.serverId
            || placement.target.machineId !== target.machineId))) return false;
    const selected = placement.kind === 'pool' ? placeWorkflowPoolRunV1(target, placement).sessionPlacement : placement;
    if (!selected) return false;
    let authorizedPresetFiles: SessionProjectFilesV1 | undefined;
    if (placement.kind === 'preset' && placement.projectFiles === undefined) {
        if (input.managedCreationId === null) return false;
        const retained = await tx.managedMachine.findFirst({ where: {
            id: input.managedCreationId, homeId: input.homeId, custodianAccountId: input.accountId,
            enrolledMachineId: input.receiverMachineId, presetId: placement.presetId,
        }, select: { presetId: true, launch: true } });
        if (!retained) return false;
        // Prove the requested policy belongs to this Run's named preset and accepted creation.
        try {
            const parsed = ManagedMachinePresetStoredContentV1Schema.safeParse(readManagedOpaquePresetContent(retained).content);
            if (!parsed.success || parsed.data.t !== 'plain') return false;
            authorizedPresetFiles = parsed.data.v.projectFiles;
        } catch {
            return false;
        }
    }
    const frozenCopy = readSessionProjectFilesCopySourceOperandV1({ placement: selected, projectFiles: authorizedPresetFiles });
    if (!frozenCopy || frozenCopy.input.serverId !== target.serverId || frozenCopy.input.machineId !== input.sourceMachineId) return false;
    const { input: source, projectFiles: { contentPolicy } } = frozenCopy;
    const expected = { source, ...(contentPolicy === undefined ? {} : { contentPolicy }) };
    return sameStrictJsonValue(expected, input.rawOperand);
}

/** An installed receiver spends its current automation Run claim to reach the exact own source installation. */
export async function admitWorkflowProjectFilesCopy(input: Readonly<{
    accountId: string;
    socket: Socket;
    receiverMachineId: string;
    receiverInstallationId: string;
    sourceMachineId: string;
    rawRequest: unknown;
    rawOperand: unknown;
}>): Promise<WorkflowProjectFilesCopyRelayAdmission | null> {
    const { accountId, socket, receiverMachineId, receiverInstallationId, sourceMachineId } = input;
    const parsed = SocketRpcWorkflowProjectFilesCopyV1Schema.safeParse(input.rawRequest);
    if (!parsed.success || sourceMachineId === receiverMachineId) return null;
    const { v, runId, attempt, operationId, carrierPublicKey } = parsed.data;
    const credential = await readCurrentSocketCredential(accountId, socket);
    if (!credential) return null;
    const restricted = credential.authTokenKind === 'restricted_machine' ? credential.restrictedMachine : undefined;
    const managedEnrollment = restricted?.managedEnrollment;
    if (restricted ? (restricted.machineId !== receiverMachineId || restricted.installationId !== receiverInstallationId
        || managedEnrollment?.requestId !== runId)
        : (credential.authTokenKind !== 'account' && credential.authTokenKind !== 'terminal'
            || socket.data.ephemeralRunnerAdmission != null)) return null;

    const homeId = await getOrCreateServerIdentityId();
    if (restricted && restricted.homeId !== homeId) return null;
    return await inReadSnapshot(async tx => {
        const [run, machines] = await Promise.all([
            tx.automationRun.findFirst({ where: {
                id: runId, accountId, originKind: 'automation',
                state: 'claimed', attempt, claimedByMachineId: receiverMachineId, leaseExpiresAt: workerLeaseActiveWhere(new Date()),
                assignments: { some: { machineId: receiverMachineId, admittedMachineInstallationId: receiverInstallationId } },
                workflowAcceptedSnapshotEnvelope: null,
            }, select: {
                causeKind: true, causeTriggerKind: true, causeInvokedByOwner: true,
                executionInputEnvelope: true, managedCreationId: true,
            } }),
            // This released flow serves the owner's own computers. There is no shared-Machine grant to spend here.
            tx.machine.findMany({ where: { accountId, id: { in: [sourceMachineId, receiverMachineId] } }, select: {
                id: true, installationId: true, installationBinding: true, accessClass: true,
                revokedAt: true, replacedByMachineId: true, account: { select: { seq: true, encryptionMode: true } },
            } }),
        ]);
        const source = machines.find(machine => machine.id === sourceMachineId);
        const receiver = machines.find(machine => machine.id === receiverMachineId);
        if (!run?.executionInputEnvelope || !canCopyWorkflowProjectFilesForCauseV1({
            causeKind: run.causeKind, triggerKind: run.causeTriggerKind,
            invokedByOwner: run.causeInvokedByOwner, restricted: restricted !== undefined,
        })) return null;
        if (!source?.installationId || source.accessClass !== 'full' || receiver?.installationId !== receiverInstallationId
            || classifyMachineAvailabilityState(source) !== 'available' || classifyMachineAvailabilityState(receiver) !== 'available'
            || (restricted ? managedEnrollment?.managedId !== run.managedCreationId || receiver.accessClass !== 'restricted'
                : receiver.accessClass !== 'full')) return null;

        let frozen: unknown;
        try { frozen = JSON.parse(run.executionInputEnvelope); } catch { return null; }
        const encryptionMode = source.account.encryptionMode;
        if (encryptionMode === 'plain') {
            if (!await matchesFrozenPlainOperand(tx, { frozen, accountVersion: source.account.seq, rawOperand: input.rawOperand,
                accountId, homeId, managedCreationId: run.managedCreationId, sourceMachineId, receiverMachineId })) return null;
        } else if (encryptionMode === 'e2ee') {
            const stored = AutomationStoredContentEnvelopeV1Schema.safeParse(frozen);
            if (!stored.success || stored.data.t !== 'encrypted' || typeof input.rawOperand !== 'string'
                || input.rawOperand.length === 0) return null;
            if (restricted) {
                // Enrollment verified this binding. The source verifies the Account and delegate proofs before it opens any files.
                const binding = MachineInstallationBindingV2Schema.safeParse(receiver.installationBinding);
                if (!binding.success || binding.data.homeId !== homeId || binding.data.accountId !== accountId
                    || binding.data.machineId !== receiverMachineId || binding.data.installationId !== receiverInstallationId) return null;
            }
        } else {
            return null;
        }
        return { source: { actorAccountId: accountId, custodianAccountId: accountId, machineId: sourceMachineId,
            installationId: source.installationId, role: 'manage', encryptionMode },
        request: { v, runId, attempt, operationId, receiverMachineId, receiverInstallationId,
            ...(managedEnrollment ? { receiverManagedId: managedEnrollment.managedId } : {}) },
        carrierPublicKey };
    }, { transactionClass: 'workflow-project-files-copy-admission' });
}
