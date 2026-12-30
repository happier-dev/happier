import { auth } from "@/app/auth/auth";
import { isSignedCredentialRecordCurrent, type SignedCredentialAccountRecord } from "@/app/auth/signedCredentialCurrentness";
import type { Socket } from 'socket.io';
import { inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import type { AccountAdmissionIntent } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { resolveCurrentMachineRecipientAccountIdsInTx, lockMachinePublicationInTx } from '@/app/machines/machineAccess';
import { isPlainMachineDataKeyMarker, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { parseMachinePublishedDaemonStateV1, parseMachinePublishedMetadataV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { readAccountStoredContentCompatibilityForSocket, buildAccountStoredContentSocketUpgradeError } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { readVerifiedMachineSocketInstallationIdFromSocketData } from './machineSocketInstallationProof';
import { buildMachineActivityEphemeral, eventRouter } from '@/app/events/eventRouter';
import { submitMachineRemoteAlerts } from '@/app/activity/remoteAlerts/submitMachineRemoteAlerts';
import type { MachineAliveAdmission } from '@/app/presence/presenceRecorder';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';
import * as privacyKit from 'privacy-kit';

export type AcquireMachinePublicationLocksOptions = Readonly<{
    intent?: AccountAdmissionIntent;
    /** Known custodian account for single-owner optimistic locking (1 WITH RECURSIVE instead of 2 on unshared Machines). */
    optimisticCustodianAccountId?: string;
    /** Request-local recipient hint captured from a prior attempt in the same inTx retry loop. */
    hintedAccountIds?: readonly string[];
    /** Reports the discovered audience before throwing TransactionReplayRequiredError so the retry locks all recipients first. */
    onAudienceDiscovered?: (accountIds: string[]) => void;
}>;

export async function acquireMachinePublicationLocksInTx(
    tx: Tx,
    machineId: string,
    additionalAccountIds: readonly string[] = [],
    options?: AcquireMachinePublicationLocksOptions,
): Promise<string[]> {
    // SQLite already admits one writer. PostgreSQL/MySQL use the same ordered
    // Account fence as the publication that follows the Machine CAS.
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") {
        return resolveCurrentMachineRecipientAccountIdsInTx(tx, machineId, options?.optimisticCustodianAccountId);
    }
    const hintedAccountIds = options?.hintedAccountIds
        ?? (options?.optimisticCustodianAccountId !== undefined
            ? [options.optimisticCustodianAccountId]
            : await resolveCurrentMachineRecipientAccountIdsInTx(tx, machineId));
    const accountsToLock = additionalAccountIds.length === 0
        ? hintedAccountIds
        : [...hintedAccountIds, ...additionalAccountIds];
    await acquireAccountChangePublicationLocksInTx(tx, accountsToLock, { includeSingleAccount: true, intent: options?.intent });
    // KEY SHARE admits concurrent content publishers. Read the revision and
    // installation only after the Machine row itself excludes another writer.
    await lockMachinePublicationInTx(tx, machineId);
    const lockedAccountIds = new Set(accountsToLock);
    const currentAccountIds = await resolveCurrentMachineRecipientAccountIdsInTx(tx, machineId, options?.optimisticCustodianAccountId);
    if (currentAccountIds.some(accountId => !lockedAccountIds.has(accountId))) {
        options?.onAudienceDiscovered?.(currentAccountIds);
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    // The stabilized admission supplies this finite publication. New grants
    // and withdrawals are observed by the next request, before its writes.
    return currentAccountIds;
}

export function readMarkedMachineSocketUpgradeRequired(
    socket: Socket,
    dataEncryptionKey: Uint8Array | null | undefined,
) {
    if (!isPlainMachineDataKeyMarker(dataEncryptionKey)) {
        return null;
    }
    const compatibility =
        readAccountStoredContentCompatibilityForSocket(socket);
    return compatibility.supportsCurrentProtocol
        ? null
        : buildAccountStoredContentSocketUpgradeError(compatibility).data;
}

export function readSocketMachineIdentity(socket: Socket): {
    clientType: unknown;
    machineId: string | null;
} {
    const data = socket.data as { clientType?: unknown; machineId?: unknown } | undefined;
    return {
        clientType: data?.clientType,
        machineId: typeof data?.machineId === 'string' && data.machineId
            ? data.machineId
            : null,
    };
}

export function readAuthenticatedMachineId(socket: Socket): string | null {
    const { clientType, machineId } = readSocketMachineIdentity(socket);
    return clientType === 'machine-scoped' ? machineId : null;
}

export function hasCurrentMachineSocketInstallation(socket: Socket, installationId: string | null): boolean {
    if (!readAuthenticatedMachineId(socket)) return true;
    if (installationId === null) return false;
    return readVerifiedMachineSocketInstallationIdFromSocketData(socket.data) === installationId;
}

/**
 * Handlers trust Machine and terminal-credential admission because withdrawal disconnects by
 * push to their resource or credential room. One read after joining (and after a possibly lost
 * cluster push) closes the window in which withdrawal could miss this socket. Never called per event.
 */
export async function isMachineScopedSocketAdmissionCurrent(socket: Socket, accountId: string): Promise<boolean> {
    const machineId = readAuthenticatedMachineId(socket);
    if (!machineId) return true;
    const machine = await db.machine.findFirst({ where: { accountId, id: machineId },
        select: { revokedAt: true, replacedByMachineId: true, installationId: true } });
    if (!machine || machine.revokedAt || machine.replacedByMachineId) return false;
    const verifiedInstallationId = readVerifiedMachineSocketInstallationIdFromSocketData(socket.data);
    return verifiedInstallationId === null || machine.installationId === verifiedInstallationId;
}

const RECONFIRM_BATCH_CHUNK_SIZE = 500;

type SignedCredentialIdentity = Parameters<typeof auth.isSignedCredentialCurrent>[1];

function canReconfirmSignedCredentialFromBatchedRecord(credential: SignedCredentialIdentity): boolean {
    return !credential.terminal && credential.expectedAccountMode === undefined && !credential.predecessorMachine;
}

function chunkStrings(values: ReadonlySet<string>, size: number): string[][] {
    const all = [...values];
    const chunks: string[][] = [];
    for (let index = 0; index < all.length; index += size) {
        chunks.push(all.slice(index, index + size));
    }
    return chunks;
}

/** Cluster backstop: reconfirm local Machine and terminal-credential sockets after a possibly lost push. */
export async function reconfirmMachineScopedSocketAdmissions(sockets: Iterable<Socket>): Promise<void> {
    type Candidate = {
        socket: Socket;
        accountId: string;
        machineId: string | null;
        signedCredential: SignedCredentialIdentity | undefined;
    };
    const candidates: Candidate[] = [];
    const machineIds = new Set<string>();
    const signInIds = new Set<string>();
    const accountOnlyIds = new Set<string>();

    for (const socket of [...sockets]) {
        const data = socket.data as {
            userId?: unknown;
            signInId?: unknown;
            signedCredential?: SignedCredentialIdentity;
        } | undefined;
        const accountId = data?.userId;
        const machineId = readAuthenticatedMachineId(socket);
        if (typeof accountId !== 'string' || (!machineId && typeof data?.signInId !== 'string')) continue;
        const signedCredential = data?.signedCredential;
        candidates.push({ socket, accountId, machineId, signedCredential });
        if (machineId) machineIds.add(machineId);
        if (signedCredential && signedCredential.tokenEpoch !== undefined
            && canReconfirmSignedCredentialFromBatchedRecord(signedCredential)) {
            if (signedCredential.signInId !== undefined) signInIds.add(signedCredential.signInId);
            else accountOnlyIds.add(signedCredential.accountId);
        }
    }
    if (candidates.length === 0) return;

    const machinesById = new Map<string, {
        id: string; accountId: string; revokedAt: Date | null; replacedByMachineId: string | null; installationId: string | null;
    }>();
    const signInsById = new Map<string, {
        id: string; accountId: string; account: SignedCredentialAccountRecord;
    }>();
    const accountsById = new Map<string, SignedCredentialAccountRecord>();

    try {
        for (const chunk of chunkStrings(machineIds, RECONFIRM_BATCH_CHUNK_SIZE)) {
            const rows = await db.machine.findMany({
                where: { id: { in: chunk } },
                select: { id: true, accountId: true, revokedAt: true, replacedByMachineId: true, installationId: true },
            });
            for (const row of rows) machinesById.set(row.id, row);
        }
        for (const chunk of chunkStrings(signInIds, RECONFIRM_BATCH_CHUNK_SIZE)) {
            const rows = await db.accountSignIn.findMany({
                where: { id: { in: chunk } },
                select: { id: true, accountId: true, account: { select: { tokenEpoch: true, status: true, legacySignInsRevoked: true } } },
            });
            for (const row of rows) signInsById.set(row.id, row);
        }
        for (const chunk of chunkStrings(accountOnlyIds, RECONFIRM_BATCH_CHUNK_SIZE)) {
            const rows = await db.account.findMany({
                where: { id: { in: chunk } },
                select: { id: true, tokenEpoch: true, status: true, legacySignInsRevoked: true },
            });
            for (const row of rows) accountsById.set(row.id, row);
        }
    } catch (error) {
        log({ module: 'websocket', level: 'warn', event: 'machine_socket_reconfirm_failed', error },
            'Machine socket admission re-check after a possibly lost cluster push failed; the socket stays connected');
        return;
    }

    for (const { socket, accountId, machineId, signedCredential } of candidates) {
        try {
            let credentialCurrent = true;
            if (signedCredential) {
                if (canReconfirmSignedCredentialFromBatchedRecord(signedCredential)) {
                    // The batch read the rows once above; the auth owner decides currentness on them.
                    const { signInId } = signedCredential;
                    const signIn = signInId === undefined ? undefined : signInsById.get(signInId);
                    const account = signInId === undefined
                        ? accountsById.get(signedCredential.accountId) ?? null
                        : signIn?.accountId === signedCredential.accountId ? signIn.account : null;
                    credentialCurrent = isSignedCredentialRecordCurrent(signedCredential, account);
                } else {
                    credentialCurrent = Boolean(await auth.isSignedCredentialCurrent(db, signedCredential));
                }
            }
            let machineCurrent = true;
            if (machineId) {
                const machine = machinesById.get(machineId);
                if (!machine || machine.accountId !== accountId || machine.revokedAt || machine.replacedByMachineId) {
                    machineCurrent = false;
                } else {
                    const verifiedInstallationId = readVerifiedMachineSocketInstallationIdFromSocketData(socket.data);
                    machineCurrent = verifiedInstallationId === null || machine.installationId === verifiedInstallationId;
                }
            }
            if (!credentialCurrent || !machineCurrent) socket.disconnect(true);
        } catch (error) {
            log({ module: 'websocket', level: 'warn', event: 'machine_socket_reconfirm_failed', error },
                'Machine socket admission re-check after a possibly lost cluster push failed; the socket stays connected');
        }
    }
}

export function encodedMachineEnvelope(dataEncryptionKey: Uint8Array<ArrayBuffer> | null): string | null {
    return dataEncryptionKey === null ? null : privacyKit.encodeBase64(dataEncryptionKey);
}

export function isSafePlainMachinePublication(input: Readonly<{ metadata: string } | { daemonState: string }>): boolean {
    try {
        if ('metadata' in input) {
            parseMachinePublishedMetadataV1(decodePlainMachineStoredContent(input.metadata));
        } else {
            parseMachinePublishedDaemonStateV1(decodePlainMachineStoredContent(input.daemonState));
        }
        return true;
    } catch {
        return false;
    }
}

export function resolveMachineScopedPayloadMachineId(socket: Socket, payloadMachineId: unknown): string | null {
    const authenticatedMachineId = readAuthenticatedMachineId(socket);
    if (!authenticatedMachineId) return null;
    if (typeof payloadMachineId === 'string' && payloadMachineId && payloadMachineId !== authenticatedMachineId) {
        return null;
    }
    return authenticatedMachineId;
}

export function resolveMachineMetadataTarget(
    socket: Socket,
    payloadMachineId: string | undefined,
): string | null {
    const { clientType } = readSocketMachineIdentity(socket);
    if (clientType === 'machine-scoped') {
        return resolveMachineScopedPayloadMachineId(socket, payloadMachineId);
    }
    if (clientType === 'user-scoped' || clientType === undefined) {
        return payloadMachineId ?? null;
    }
    return null;
}

export async function publishMachineAliveObservation(userId: string, machineId: string, timestamp: number,
    presence: MachineAliveAdmission, reconnected = false, workSummaryChanged = false): Promise<void> {
    if (presence.wasOffline || reconnected) {
        const payload = { ...buildMachineActivityEphemeral(machineId, true, timestamp),
            ...(reconnected ? { reconnected: true as const } : {}) };
        for (const accountId of presence.recipientAccountIds) eventRouter.emitEphemeral({
            userId: accountId, payload, recipientFilter: { type: 'user-scoped-only' },
        });
        if (presence.wasOffline) await submitMachineRemoteAlerts({
            machines: [{ machineId, accountId: userId, caretakingReturn: presence.caretakingReturn }], phase: 'recovered',
        });
    }
    if (workSummaryChanged) {
        const recipientAccountIds = presence.wasOffline ? presence.recipientAccountIds
            : await resolveCurrentMachineRecipientAccountIdsInTx(db, machineId, userId);
        for (const accountId of recipientAccountIds) eventRouter.emitEphemeral({
            userId: accountId, payload: { type: 'machine-work-summary-changed', machineId },
            recipientFilter: { type: 'user-scoped-only' },
        });
    }
}

