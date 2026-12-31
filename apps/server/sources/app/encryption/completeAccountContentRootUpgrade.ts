import type { AccountPqCurrentBinding } from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import type { AccountPqEnrollmentV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";

import { isMachineContentRootUpgradeReady } from "@/app/machines/machineContentRootReadiness";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import type { Tx } from "@/storage/inTx";
import { publishAccountEncryptionCurrentnessAfterTx } from "./accountEncryptionCurrentness";

async function* findBlockingMachineReadersInTx(
    tx: Tx,
    accountId: string,
    legacySignInsRevoked: boolean,
    { binding }: Readonly<{ binding: AccountPqCurrentBinding }>,
): AsyncGenerator<string> {
    const { isMachinePredecessorInstallationEnrolled, ownPersistentMachinePredecessorWhere } =
        await import("@/app/machines/machinePredecessorInstallations");
    const readers = await tx.machine.findMany({
        where: { accountId, ...ownPersistentMachinePredecessorWhere },
        select: { id: true, installationId: true, installationPublicKey: true, signInId: true, installationKeyIsPredecessor: true,
            dataEncryptionKey: true, contentRootUpgradeV1: true, installationXWingPublicKey: true },
        orderBy: { id: "asc" },
    });
    const signIns = readers.some(reader => reader.signInId !== null) ? new Set((await tx.accountSignIn.findMany({
        where: { accountId, kind: { in: ["account", "terminal"] } }, select: { id: true },
    })).map(signIn => signIn.id)) : null;
    for (const reader of readers) {
        if (isPlainMachineDataKeyMarker(reader.dataEncryptionKey)) continue;
        // Without its own sign-in, a computer blocks only if its installation was enrolled for automatic delivery.
        if (reader.signInId === null
            ? legacySignInsRevoked || !reader.installationKeyIsPredecessor || !isMachinePredecessorInstallationEnrolled(binding, reader)
            : !signIns?.has(reader.signInId)) continue;
        if (!isMachineContentRootUpgradeReady(reader, binding)) yield reader.id;
    }
}

export async function readAccountUpgradeBlockingMachineIdsInTx(tx: Tx, accountId: string): Promise<string[]> {
    const account = await tx.account.findUnique({
        where: { id: accountId, status: "active", encryptionMode: "e2ee", accountScopedWriteV2At: null },
        select: { pqSigningPublicKey: true, xWingContentPublicKey: true, legacySignInsRevoked: true },
    });
    if (!account?.pqSigningPublicKey || !account.xWingContentPublicKey) return [];
    const current = await (await import("./accountContentKeyAdmission")).readCurrentAccountPqBindingInTx(tx, accountId);
    if (!current) return [];
    const ids: string[] = [];
    for await (const id of findBlockingMachineReadersInTx(tx, accountId, account.legacySignInsRevoked, current.proof)) ids.push(id);
    return ids;
}

/** The caller acquires exclusive admission at entry, before changing enrollment or reader eligibility. */
export async function completeAccountContentRootUpgradeInTx(
    tx: Tx,
    accountId: string,
    admittedEnrollment?: AccountPqEnrollmentV1,
    transition: "initial_enrollment" | "recovery_rotation" | "account_mode_conversion" = "initial_enrollment",
): Promise<boolean> {
    const account = await tx.account.findUnique({
        where: { id: accountId, status: "active", encryptionMode: "e2ee",
            ...(transition !== "recovery_rotation" ? { accountScopedWriteV2At: null } : {}) },
        select: { pqSigningPublicKey: true, xWingContentPublicKey: true, legacySignInsRevoked: true, tokenEpoch: true, accountScopedWriteV2At: true },
    });
    if (!account?.pqSigningPublicKey || !account.xWingContentPublicKey) return false;
    const proof = admittedEnrollment ?? (await (await import("./accountContentKeyAdmission"))
        .readCurrentAccountPqBindingInTx(tx, accountId))?.proof;
    if (!proof || proof.binding.accountId !== accountId) return false;
    if (transition === "recovery_rotation" && (proof.binding.v !== 2 || !account.legacySignInsRevoked || account.tokenEpoch < 1)) return false;

    for await (const _ of findBlockingMachineReadersInTx(tx, accountId, account.legacySignInsRevoked, proof)) return false;

    await tx.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: account.accountScopedWriteV2At ?? new Date() }, select: { id: true } });
    // A mode conversion already owns the Account replay cursor and currentness publication.
    if (transition !== "account_mode_conversion") {
        await markAccountChanged(tx, { accountId, kind: "account", entityId: "self" });
        await publishAccountEncryptionCurrentnessAfterTx(tx, accountId);
    }
    return true;
}
