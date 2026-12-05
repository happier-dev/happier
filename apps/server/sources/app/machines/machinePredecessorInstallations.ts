import { auth } from "@/app/auth/auth";
import type { Tx } from "@/storage/inTx";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import { matchesMachineInstallationIdentity, type VerifiedMachineInstallationIdentity } from "./installationProof";

type PredecessorInstallation = Readonly<{
    machineId: string;
    installationId: string;
    installationPublicKey: Uint8Array;
}>;

function readIncumbentPredecessorRows(tx: Tx, accountId: string, machineId?: string) {
    return tx.machine.findMany({
        where: {
            accountId, id: machineId, kind: "persistent",
            signInId: null, installationKeyIsPredecessor: true,
            installationId: { not: null }, installationPublicKey: { not: null },
            revokedAt: null, replacedByMachineId: null, deploymentAppDeploymentId: null,
            managedResource: { is: null },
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

/** Exact admission under the Account fence, after the operation's installation signature is verified. */
export async function readCurrentMachinePredecessorInstallationInTx(tx: Tx, input: Readonly<{
    machineId: string;
    credential: Readonly<{ userId: string; legacySignIn?: true; tokenEpoch?: number }>;
    installation: Pick<VerifiedMachineInstallationIdentity, "installationId" | "installationPublicKey">;
}>): Promise<PredecessorInstallation | null> {
    if (!input.credential.legacySignIn || !await auth.isSignedCredentialCurrent(tx, {
        accountId: input.credential.userId, tokenEpoch: input.credential.tokenEpoch, legacySignIn: true,
    })) return null;
    const [row] = await readIncumbentPredecessorRows(tx, input.credential.userId, input.machineId);
    if (!row || !matchesMachineInstallationIdentity(row, input.installation)) return null;
    return readIncumbentPredecessor(row);
}
