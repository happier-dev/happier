import { MachineContentRootUpgradeSlotV1Schema } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import { readEndedMachineSignInIdsInTx } from "@/app/auth/accountSignIns";
import type { Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/db";
import { encodeCanonicalBase64Url } from "@happier-dev/protocol/machines/peer/mediation/strictBase64Url";

type MachineContentRootReadinessRow = Readonly<{
    id: string;
    installationId: string | null;
    installationPublicKey: Uint8Array | null;
    signInId: string | null;
    installationXWingPublicKey?: Uint8Array | null;
    contentRootUpgradeV1: unknown;
}>;

type MachineContentRootScope = Readonly<{
    homeId: string;
    accountId: string;
    xWingDraft11Pk: string;
}>;

/** Match a durable acknowledgement to the admitted Account binding and current Machine row. */
export function isMachineContentRootUpgradeReady(
    row: MachineContentRootReadinessRow,
    expected: MachineContentRootScope,
): boolean {
    if (!row.installationId || row.installationPublicKey?.byteLength !== 32) return false;
    const slot = MachineContentRootUpgradeSlotV1Schema.safeParse(row.contentRootUpgradeV1);
    if (!slot.success || slot.data.phase !== "ready") return false;

    const { request } = slot.data.request;
    return slot.data.acknowledgement.accountXWingPk === expected.xWingDraft11Pk
        && request.homeId === expected.homeId
        && request.accountId === expected.accountId
        && request.machineId === row.id
        && request.installationId === row.installationId
        && request.signInId === row.signInId
        && (!row.installationXWingPublicKey
            || request.xwingPk === encodeCanonicalBase64Url(row.installationXWingPublicKey))
        && request.installationEd25519Pk === encodeCanonicalBase64Url(row.installationPublicKey);
}

/** Machines still waiting for a trusted device. Their change row can be replaced before a device opens. */
export async function listPendingMachineContentRootIdsInTx(tx: Tx, accountId: string): Promise<string[]> {
    const rows = await tx.machine.findMany({
        where: { accountId, revokedAt: null, contentRootUpgradeV1: { not: getActivePrismaRuntime().DbNull } },
        select: { id: true, contentRootUpgradeV1: true },
    });
    return rows.flatMap(row => {
        const slot = MachineContentRootUpgradeSlotV1Schema.safeParse(row.contentRootUpgradeV1);
        return slot.success && slot.data.phase === "pending" ? [row.id] : [];
    });
}

/** A legacy reconnect can retain its existing custody, but cannot restore an L-only reader after the switch. */
export async function requiresLegacyMachineRegistrationRePairInTx(
    tx: Tx,
    accountId: string,
    machineId: string,
): Promise<boolean> {
    const ids = await listLegacyMachineRegistrationRePairIdsInTx(tx, accountId, [machineId]);
    return ids.has(machineId);
}

/** Read the one readiness decision for a Machine projection batch. */
export async function listLegacyMachineRegistrationRePairIdsInTx(
    tx: Tx,
    accountId: string,
    machineIds: readonly string[],
): Promise<ReadonlySet<string>> {
    if (machineIds.length === 0) return new Set();
    // Defer this import. The predecessor cohort depends on authentication, which reads Machine admission.
    const { ownPersistentMachinePredecessorWhere } = await import("./machinePredecessorInstallations");
    const rows = await tx.machine.findMany({
        where: {
            id: { in: [...machineIds] }, accountId, ...ownPersistentMachinePredecessorWhere,
            account: { encryptionMode: "e2ee", accountScopedWriteV2At: { not: null } },
        },
        select: {
            id: true, installationId: true, installationPublicKey: true, installationXWingPublicKey: true,
            signInId: true, dataEncryptionKey: true, contentRootUpgradeV1: true,
        },
    });
    const candidates = rows.filter(row => !isPlainMachineDataKeyMarker(row.dataEncryptionKey));
    if (candidates.length === 0) return new Set();
    const { readAdmittedAccountPqEnrollmentInTx } = await import("@/app/encryption/accountContentKeyAdmission");
    const enrollment = await readAdmittedAccountPqEnrollmentInTx(tx, accountId);
    if (!enrollment) return new Set(candidates.map(row => row.id));
    return new Set(candidates.flatMap(row => isMachineContentRootUpgradeReady(row, enrollment.binding) ? [] : [row.id]));
}

/** Read the one pairing-status decision for eligible owned Machines. */
export async function listMachinePairingRequiredIdsInTx(
    tx: Tx,
    accountId: string,
    machines: readonly Readonly<{ id: string; signInId: string | null; legacySignInsRevoked: boolean }>[],
): Promise<ReadonlySet<string>> {
    if (machines.length === 0) return new Set();
    const endedSignIns = await readEndedMachineSignInIdsInTx(tx, accountId,
        machines[0]?.legacySignInsRevoked === true, machines.map(machine => machine.signInId));
    const contentRootPairingRequiredIds = await listLegacyMachineRegistrationRePairIdsInTx(tx, accountId,
        machines.map(machine => machine.id));
    return new Set(machines.flatMap(machine =>
        contentRootPairingRequiredIds.has(machine.id) || endedSignIns.has(machine.signInId) ? [machine.id] : []));
}
