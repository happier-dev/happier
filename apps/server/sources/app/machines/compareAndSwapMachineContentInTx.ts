import { encodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import * as privacyKit from "privacy-kit";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import type { MachineKeyBasisV1 } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import type { Tx } from "@/storage/inTx";

/** The shared opaque whole-content CAS for Account migration and Machine key conversion. */
export async function compareAndSwapMachineContentInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    expected: MachineKeyBasisV1;
    next: Readonly<{
        metadata: string;
        daemonState: string | null;
        dataEncryptionKey: string | null;
        contentPublicKeyFingerprint?: string | null;
    }>;
    currentness?: Readonly<{
        installationId: string | null;
        revokedAt: Date | null;
        replacedByMachineId: string | null;
    }>;
}>): Promise<boolean> {
    const updated = await params.tx.machine.updateMany({
        where: {
            accountId: params.accountId,
            id: params.machineId,
            metadataVersion: params.expected.metadataVersion,
            daemonStateVersion: params.expected.daemonStateVersion,
            dataEncryptionKey: params.expected.dataEncryptionKey === null
                ? null
                : privacyKit.decodeBase64(params.expected.dataEncryptionKey),
            ...params.currentness,
        },
        data: encodeMachineStoredContent({
            metadata: params.next.metadata,
            metadataVersion: params.expected.metadataVersion + 1,
            daemonState: params.next.daemonState,
            daemonStateVersion: params.expected.daemonStateVersion + 1,
            dataEncryptionKey: params.next.dataEncryptionKey === null
                ? null
                : privacyKit.decodeBase64(params.next.dataEncryptionKey),
            ...(params.next.contentPublicKeyFingerprint !== undefined
                ? { contentPublicKeyFingerprint: params.next.contentPublicKeyFingerprint }
                : {}),
            updatedAt: new Date(),
            ...(isPlainMachineDataKeyMarker(params.next.dataEncryptionKey) ? { installationKeySelfBindingV1: null } : {}),
            // A new Machine data key leaves the copy sealed to the installation stale;
            // clearing it lets the trusted owner deliver the new key.
            ...(params.next.dataEncryptionKey !== params.expected.dataEncryptionKey ? { installationDataEncryptionKey: null } : {}),
        }),
    });
    return updated.count === 1;
}
