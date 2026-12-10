import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import * as privacyKit from "privacy-kit";
import { isDeepStrictEqual } from 'node:util';
import {
    MachineContentKeyTransitionInputV1Schema,
    type MachineContentKeyTransitionInputV1,
    type MachineContentKeyTransitionResultV1,
    type MachineContentKeyTransitionSnapshotV1,
} from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import { isPlainMachineDataKeyMarker, machineStoredContentMatchesAccountMode } from '@happier-dev/protocol/machines/machineStoredContent';
import { parseEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { canWriteClassicalRecipientEnvelopeSetInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readOwnSessionContentRootTargetInTx } from "@/app/session/create/readOwnSessionContentRootTargetInTx";
import { markAccountsChanged } from "@/app/changes/markAccountChanged";
import { acquireMachineAccessPublicationLocksInTx } from './machineAccess';
import { afterTx, type Tx } from "@/storage/inTx";
import { buildUpdateMachineUpdate, eventRouter } from "@/app/events/eventRouter";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { compareAndSwapMachineContentInTx } from "./compareAndSwapMachineContentInTx";
import { MACHINE_SERIALIZATION_ROW_SELECT, serializeMachineKeyBasis, serializeMachineRow } from "./machineSerialization";
import { readMachineDevcontainerChildInTx } from './managed/managedRows';
import { resolveCurrentMachineRecipientAccountIdsInTx } from "./machineAccess";
import { classifyMachineAvailabilityState } from './machineStateGuards';
import { withManagedWakeAvailabilityInTx } from './managed/managedWakeAvailability';

/** Only the custodian may inspect raw historical content that ordinary mode-aware readers lock. */
export async function readMachineContentKeySnapshotInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
}>): Promise<MachineContentKeyTransitionSnapshotV1 | null> {
    const machine = await params.tx.machine.findUnique({ where: { id: params.machineId },
        select: MACHINE_SERIALIZATION_ROW_SELECT }).then(decodeMachineStoredContent);
    if (!machine || machine.accountId !== params.accountId || machine.kind !== "persistent"
        || classifyMachineAvailabilityState(machine) !== 'available') return null;
    const account = await params.tx.account.findUnique({ where: { id: params.accountId }, select: {
        encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true,
    } });
    if (!account || deriveAccountEncryptionCurrentnessFromRow(account).status !== "ready") return null;
    const row = serializeMachineRow((await withManagedWakeAvailabilityInTx(params.tx, [machine]))[0], {
        storageMode: isPlainMachineDataKeyMarker(machine.dataEncryptionKey) ? "plain" : "e2ee",
        devcontainerChild: await readMachineDevcontainerChildInTx(params.tx, machine.id),
    });
    const current = pqcWriterActivationEnabled && account.encryptionMode === 'e2ee'
        ? (await readCurrentAccountResourceRecipientsInTx(params.tx, [params.accountId])).get(params.accountId) : undefined;
    return { machine: row, ...(current ? { accountRecipient: { signedXWingRecipient: current.signedXWingRecipient,
        recipientEd25519Pk: current.recipientEd25519Pk } } : {}) };
}

/** Owner conversion commits the matching envelope and both opaque ciphertexts as one basis. */
export async function transitionMachineContentKeyInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    input: MachineContentKeyTransitionInputV1;
}>): Promise<MachineContentKeyTransitionResultV1<ReturnType<typeof serializeMachineRow>>> {
    const { tx, accountId } = params;
    const input = MachineContentKeyTransitionInputV1Schema.parse(params.input);
    await acquireMachineAccessPublicationLocksInTx(tx, input.machineId);
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            id: true, accountId: true, kind: true, installationId: true,
            revokedAt: true, replacedByMachineId: true,
            metadata: true, metadataBytes: true, metadataVersion: true,
            daemonState: true, daemonStateBytes: true, daemonStateVersion: true,
            dataEncryptionKey: true,
        },
    }).then(decodeMachineStoredContent);
    if (!machine || machine.accountId !== accountId) return { kind: "refused", code: "forbidden" };
    if (machine.kind !== "persistent" || classifyMachineAvailabilityState(machine) !== 'available') {
        return { kind: "refused", code: "machine_unavailable" };
    }
    const account = await tx.account.findUnique({ where: { id: accountId }, select: {
        encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true,
    } });
    if (!account) return { kind: "refused", code: "forbidden" };
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== "ready") return { kind: "refused", code: "encryption_material_unavailable" };
    const targetMode = currentness.currentness.encryptionMode;
    const current = serializeMachineKeyBasis(machine);
    if (!isDeepStrictEqual(current, input.expected)) {
        return { kind: "conflict", current };
    }
    if (!machineStoredContentMatchesAccountMode({
        mode: "e2ee", metadata: machine.metadata,
        ...(machine.daemonState === null ? {} : { daemonState: machine.daemonState }),
        dataEncryptionKey: machine.dataEncryptionKey,
    })) return { kind: "refused", code: "machine_storage_mode_mismatch" };
    // An absent legacy owner envelope is convertible. Present malformed
    // material cannot be silently reinterpreted or replaced through this owner.
    if (machine.dataEncryptionKey !== null && !parseEncryptedDataKeyEnvelopeV1(machine.dataEncryptionKey)) {
        return { kind: "refused", code: "encryption_material_unavailable" };
    }
    if (!machineStoredContentMatchesAccountMode({
        mode: targetMode, metadata: input.next.metadata,
        ...(input.next.daemonState === null ? {} : { daemonState: input.next.daemonState }),
        dataEncryptionKey: input.next.dataEncryptionKey,
    })) return { kind: "refused", code: "machine_storage_mode_mismatch" };
    let nextEnvelope: ReturnType<typeof privacyKit.decodeBase64>;
    try {
        nextEnvelope = privacyKit.decodeBase64(input.next.dataEncryptionKey);
    } catch {
        return { kind: "refused", code: "encryption_material_unavailable" };
    }
    if (privacyKit.encodeBase64(nextEnvelope) !== input.next.dataEncryptionKey) {
        return { kind: "refused", code: "encryption_material_unavailable" };
    }
    if (targetMode === "e2ee") {
        // Entry admission already holds the owner's Account fence, so the binding read
        // here is the one rotation cannot replace before commit. Protected proposals
        // name the binding that sealed the opaque envelope. A stale proposal is refused
        // even after this installation re-acknowledges the current root.
        const nextTag = readEncryptedDataKeyEnvelopeV1Tag(nextEnvelope);
        const admitted = pqcWriterActivationEnabled
            ? nextTag === ENCRYPTED_DATA_KEY_OTHER_TAG && machine.installationId !== null
                && input.recipientContentPublicKeyFingerprint !== undefined
                && (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId)?.recipient.bindingFingerprint
                    === input.recipientContentPublicKeyFingerprint
                && await readOwnSessionContentRootTargetInTx(tx, {
                    accountId, machineId: machine.id, installationId: machine.installationId,
                }) === "ready"
            : nextTag === ENCRYPTED_DATA_KEY_LEGACY_TAG && await canWriteClassicalRecipientEnvelopeSetInTx(tx, [accountId]);
        if (!admitted) return { kind: "refused", code: "encryption_material_unavailable" };
    }
    const applied = await compareAndSwapMachineContentInTx({
        tx, accountId, machineId: machine.id, expected: input.expected,
        next: { ...input.next, ...(targetMode === "plain" ? { contentPublicKeyFingerprint: null } : {}) },
        currentness: { installationId: machine.installationId, revokedAt: null, replacedByMachineId: null },
    });
    if (!applied) {
        const fresh = await tx.machine.findUnique({
            where: { id: machine.id },
            select: {
                accountId: true, revokedAt: true, replacedByMachineId: true,
                dataEncryptionKey: true, metadataVersion: true, daemonStateVersion: true,
            },
        });
        if (!fresh || fresh.accountId !== accountId || classifyMachineAvailabilityState(fresh) !== 'available') {
            return { kind: "refused", code: "machine_unavailable" };
        }
        return { kind: "conflict", current: serializeMachineKeyBasis(fresh) };
    }
    const committed = await tx.machine.findUniqueOrThrow({ where: { id: machine.id },
        select: MACHINE_SERIALIZATION_ROW_SELECT }).then(decodeMachineStoredContent);
    const devcontainerChild = await readMachineDevcontainerChildInTx(tx, machine.id);
    // Recipient tuples are bound to the retired owner wrapping. Wake their
    // existing row readers without publishing the new owner-only wrapping as a
    // caller-openable key; C41 will project pending until delivery is current.
    const cursors = await markAccountsChanged(tx, { accountIds: [accountId,
        ...await resolveCurrentMachineRecipientAccountIdsInTx(tx, machine.id)], kind: "machine", entityId: machine.id });
    const cursor = cursors.find(recipient => recipient.accountId === accountId);
    if (cursor === undefined) throw new Error("Machine owner is missing from its publication audience");
    afterTx(tx, () => {
        eventRouter.emitUpdate({
            userId: accountId,
            payload: buildUpdateMachineUpdate(machine.id, cursor.resolveCursor(), randomKeyNaked(12),
                { value: committed.metadata, version: committed.metadataVersion },
                { value: committed.daemonState, version: committed.daemonStateVersion },
                { dataEncryptionKey: privacyKit.encodeBase64(nextEnvelope), keyBasis: serializeMachineKeyBasis(committed), devcontainerChild }),
            recipientFilter: { type: "machine-scoped-only", machineId: machine.id },
        });
    });
    return { kind: "committed", machine: serializeMachineRow((await withManagedWakeAvailabilityInTx(tx, [committed]))[0], { storageMode: targetMode, devcontainerChild }) };
}
