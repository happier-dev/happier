import { isDeepStrictEqual } from 'node:util';
import type { Socket } from 'socket.io';
import type { Prisma } from '@prisma/client';
import {
    MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1,
    MachineRuntimeFactsPublicationRequestV1ReadSchema,
    type MachineRuntimeFactsPublicationRequestV1,
} from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { readMachineAdmissionFactsInTx, resolveMachineAdmissionFromFactsInTx } from '@/app/machines/machineAccess';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { log } from '@/utils/logging/log';
import { acquireMachinePublicationLocksInTx, hasCurrentMachineSocketInstallation, resolveMachineScopedPayloadMachineId } from './machinePublication';

async function writeMachineCapabilitiesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string | null;
    expectedRevision: number | null;
    capabilities: Prisma.InputJsonObject;
    recipientAccountIds: string[];
}>): Promise<number | null> {
    const nextRevision = (input.expectedRevision ?? 0) + 1;
    const { count } = await tx.machine.updateMany({
        where: { accountId: input.accountId, id: input.machineId, installationId: input.installationId,
            revokedAt: null, replacedByMachineId: null, operationProtocolCapabilitiesRevision: input.expectedRevision },
        data: { operationProtocolCapabilities: input.capabilities, operationProtocolCapabilitiesRevision: nextRevision },
    });
    if (count !== 1) return null;
    await markAccountsChanged(tx, { accountIds: input.recipientAccountIds, kind: 'machine', entityId: input.machineId });
    return nextRevision;
}

/** A new daemon must negotiate connection facts itself, even when its installation is unchanged. */
export async function withdrawMachineConnectionCapabilitiesForSocketClaim(input: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string | null;
    isCurrent: () => Promise<boolean>;
}>): Promise<boolean> {
    const isSqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    return inTx(async tx => {
        // On PostgreSQL/MySQL, take the publication fence even for an absent leaf so an
        // incumbent publisher admitted before this claim settles before this read. On
        // SQLite, inTx already holds the single-writer fence, so defer audience
        // resolution until a connection leaf actually requires withdrawal.
        const prefetchedRecipientAccountIds = isSqlite
            ? null
            : await acquireMachinePublicationLocksInTx(tx, input.machineId);
        if (!await input.isCurrent()) return false;
        const machine = await tx.machine.findFirst({
            where: { accountId: input.accountId, id: input.machineId, installationId: input.installationId },
            select: { operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true,
                revokedAt: true, replacedByMachineId: true },
        });
        if (!machine || classifyMachineAvailabilityState(machine) !== 'available') return false;
        const stored = machine.operationProtocolCapabilities;
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)
            || !Object.hasOwn(stored, 'requesterExecutionIsolation')
                && !Object.hasOwn(stored, 'connectedAccountAuthentication')) return true;
        const recipientAccountIds = prefetchedRecipientAccountIds
            ?? await acquireMachinePublicationLocksInTx(tx, input.machineId);
        // These connection facts belong to the replacing daemon; retain other and newer sibling leaves.
        const capabilities = { ...stored };
        delete capabilities.requesterExecutionIsolation;
        delete capabilities.connectedAccountAuthentication;
        return await writeMachineCapabilitiesInTx(tx, { ...input, recipientAccountIds, capabilities,
            expectedRevision: machine.operationProtocolCapabilitiesRevision }) !== null;
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'machine-operation-capabilities' });
}

async function readMachineCapabilitiesPublicationInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineId: string;
    socket: Socket;
    publication: MachineRuntimeFactsPublicationRequestV1;
    isCurrent?: () => Promise<boolean>;
}>) {
    if (input.isCurrent && !await input.isCurrent()) return { kind: 'unavailable' as const };
    const machine = await readMachineAdmissionFactsInTx(tx, { actorAccountId: input.accountId, machineId: input.machineId });
    const admission = await resolveMachineAdmissionFromFactsInTx(tx, machine, { actorAccountId: input.accountId, machineId: input.machineId });
    if (!machine || admission.kind !== 'admitted' || admission.custodianAccountId !== input.accountId
        || !hasCurrentMachineSocketInstallation(input.socket, admission.installationId)
        || classifyMachineAvailabilityState(machine) !== 'available') {
        return { kind: 'unavailable' as const };
    }
    const stored = machine.operationProtocolCapabilities;
    const previous = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const capabilities = 'capabilities' in input.publication
        ? {
            ...input.publication.capabilities,
            ...(previous.enrollmentRecovery !== undefined ? { enrollmentRecovery: previous.enrollmentRecovery } : {}),
        }
        : { ...previous, enrollmentRecovery: input.publication.enrollmentRecovery };
    const expectedRevision = machine.operationProtocolCapabilitiesRevision;
    if (expectedRevision !== null && expectedRevision > 0
        && isDeepStrictEqual(stored, capabilities)) {
        return { kind: 'unchanged' as const, revision: expectedRevision };
    }
    return { kind: 'change_required' as const, expectedRevision, installationId: admission.installationId, capabilities };
}

/** The installed current daemon publishes capabilities and Account-mode recovery facts. */
export function registerMachineOperationCapabilitiesHandler(accountId: string, socket: Socket, options: Readonly<{
    isCurrent?: () => Promise<boolean>;
}>): void {
    socket.on(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, async (
        request: unknown,
        callback?: (response: unknown) => void,
    ) => {
        const parsed = MachineRuntimeFactsPublicationRequestV1ReadSchema.safeParse(request);
        const machineId = parsed.success ? resolveMachineScopedPayloadMachineId(socket, parsed.data.machineId) : null;
        if (!parsed.success || !machineId) {
            callback?.({ v: 1, result: 'error', code: 'invalid_request' });
            return;
        }
        try {
            // Credential withdrawal closes this admitted stream through Socket.IO eviction.
            if (!socket.connected) {
                callback?.({ v: 1, result: 'error', code: 'machine_unavailable' });
                socket.disconnect(true);
                return;
            }
            const readPublication = (tx: Tx) => readMachineCapabilitiesPublicationInTx(tx, {
                accountId, machineId, socket, publication: parsed.data, isCurrent: options.isCurrent,
            });
            const observed = await inReadSnapshot(readPublication, { transactionClass: 'machine-operation-capabilities-read' });
            if (observed.kind !== 'change_required') {
                if (observed.kind === 'unchanged' && !socket.connected) {
                    callback?.({ v: 1, result: 'error', code: 'machine_unavailable' });
                    socket.disconnect(true);
                    return;
                }
                callback?.(observed.kind === 'unchanged'
                    ? { v: 1, result: 'success', revision: observed.revision }
                    : { v: 1, result: 'error', code: 'machine_unavailable' });
                return;
            }
            await inTx(async tx => {
                const recipientAccountIds = await acquireMachinePublicationLocksInTx(tx, machineId);
                // Ownership is checked after the same fence as lifecycle withdrawal.
                const admitted = await readPublication(tx);
                if (admitted.kind === 'unavailable') {
                    afterTx(tx, () => callback?.({ v: 1, result: 'error', code: 'machine_unavailable' }));
                    return;
                }
                if (admitted.kind === 'unchanged') {
                    afterTx(tx, () => callback?.({ v: 1, result: 'success', revision: admitted.revision }));
                    return;
                }
                const { expectedRevision, installationId, capabilities } = admitted;
                const nextRevision = await writeMachineCapabilitiesInTx(tx, { accountId, machineId, installationId,
                    expectedRevision, capabilities, recipientAccountIds });
                if (nextRevision === null) {
                    const fresh = await tx.machine.findFirst({ where: { accountId, id: machineId },
                        select: { revokedAt: true, replacedByMachineId: true, installationId: true } });
                    afterTx(tx, () => callback?.({ v: 1, result: 'error', code:
                        classifyMachineAvailabilityState(fresh) === 'available' && fresh?.installationId === installationId
                            ? 'internal_error' : 'machine_unavailable' }));
                    return;
                }
                afterTx(tx, () => callback?.({ v: 1, result: 'success', revision: nextRevision }));
            }, { isolationLevel: 'ReadCommitted', transactionClass: 'machine-operation-capabilities' });
        } catch {
            log({ module: 'websocket', level: 'error', event: MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1,
                errorCode: 'internal_error' }, 'Machine operation protocol capability update failed.');
            callback?.({ v: 1, result: 'error', code: 'internal_error' });
        }
    });
}
