import { auth } from "@/app/auth/auth";
import type { Tx } from "@/storage/inTx";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import { matchesMachineInstallationIdentity, type VerifiedMachineInstallationIdentity } from "./installationProof";

/**
 * The owner's persistent Full installations that may hold the Account's current content root once their own
 * acknowledgement is ready: Session targets, the Machine key change and the acknowledgement itself. The owner's
 * Cloud Machines are included. Restricted and deployment App installations never hold the root.
 */
export const ownPersistentMachineContentReaderWhere = {
    kind: "persistent",
    accessClass: "full",
    revokedAt: null,
    replacedByMachineId: null,
    deploymentAppDeploymentId: null,
} as const;

/** Installations that predate the Account's migration and can hold up its switch. A Cloud Machine never does. */
export const ownPersistentMachinePredecessorWhere = {
    ...ownPersistentMachineContentReaderWhere,
    managedResource: { is: null },
} as const;

type PredecessorInstallation = Readonly<{
    machineId: string;
    installationId: string;
    installationPublicKey: Uint8Array;
}>;

function readIncumbentPredecessorRows(tx: Pick<Tx, "machine">, accountId: string, machineId?: string) {
    return tx.machine.findMany({
        where: {
            accountId, id: machineId, ...ownPersistentMachinePredecessorWhere,
            signInId: null, installationKeyIsPredecessor: true,
            installationId: { not: null }, installationPublicKey: { not: null },
            account: { status: "active", encryptionMode: "e2ee", legacySignInsRevoked: false },
        },
        select: { id: true, installationId: true, installationPublicKey: true, dataEncryptionKey: true },
    });
}

function readIncumbentPredecessor(
    row: Awaited<ReturnType<typeof readIncumbentPredecessorRows>>[number],
): PredecessorInstallation | null {
    if (!row.installationId || row.installationPublicKey?.byteLength !== 32
        || isPlainMachineDataKeyMarker(row.dataEncryptionKey)) return null;
    return { machineId: row.id, installationId: row.installationId, installationPublicKey: row.installationPublicKey };
}

/** Enrollment takes this finite set under the Account mutation fence. Presence is immaterial. */
export async function readMachinePredecessorInstallationsInTx(tx: Tx, accountId: string): Promise<PredecessorInstallation[]> {
    return (await readIncumbentPredecessorRows(tx, accountId)).flatMap(row => {
        const installation = readIncumbentPredecessor(row);
        return installation ? [installation] : [];
    });
}

/** Read one live member for an already admitted holder or installation. */
export async function readMachinePredecessorInstallationInTx(
    tx: Pick<Tx, "machine">, accountId: string, machineId: string,
): Promise<PredecessorInstallation | null> {
    const [row] = await readIncumbentPredecessorRows(tx, accountId, machineId);
    return row ? readIncumbentPredecessor(row) : null;
}

/** Exact admission under the Account fence, after the operation's installation signature is verified. */
export async function readCurrentMachinePredecessorInstallationInTx(tx: Tx, input: Readonly<{
    machineId: string;
    credential: Readonly<{ userId: string; legacySignIn?: true; tokenEpoch?: number }>;
    installation: Pick<VerifiedMachineInstallationIdentity, "installationId" | "installationPublicKey">;
}>): Promise<PredecessorInstallation | null> {
    if (!input.credential.legacySignIn || !await auth.isSignedCredentialCurrent(tx, {
        accountId: input.credential.userId, tokenEpoch: input.credential.tokenEpoch, legacySignIn: true,
    })) return null;
    const row = await readMachinePredecessorInstallationInTx(tx, input.credential.userId, input.machineId);
    return row && matchesMachineInstallationIdentity(row, input.installation) ? row : null;
}
