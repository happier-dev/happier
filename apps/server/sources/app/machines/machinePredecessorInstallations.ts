import { auth } from "@/app/auth/auth";
import type { Tx } from "@/storage/inTx";
import type { AccountPqCurrentBinding } from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import { computeAccountPqEnrollmentPredecessorInstallationId } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import { machineInstallationPublicKeysEqual } from "./installationProof";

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

const LEGACY_MACHINE_INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;

type PredecessorInstallation = Readonly<{
    machineId: string;
    installationId: string;
    installationPublicKey: Uint8Array;
    /** Null until the updated computer registers it; its socket needs it. */
    installationMlDsa65PublicKey?: Uint8Array | null;
}>;

function readIncumbentPredecessorRows(
    tx: Pick<Tx, "machine">, accountId: string, only: Readonly<{ id: string } | { lastActiveAtOrAfter: Date }>,
) {
    return tx.machine.findMany({
        where: {
            accountId, ...ownPersistentMachinePredecessorWhere,
            ...("id" in only ? only : { lastActiveAt: { gte: only.lastActiveAtOrAfter } }),
            signInId: null, installationKeyIsPredecessor: true,
            installationId: { not: null }, installationPublicKey: { not: null },
            account: { status: "active", ...("id" in only ? {} : { encryptionMode: "e2ee" }), legacySignInsRevoked: false },
        },
        select: { id: true, installationId: true, installationPublicKey: true, installationMlDsa65PublicKey: true, dataEncryptionKey: true },
    });
}

function readIncumbentPredecessor(
    row: Readonly<{ id: string; installationId: string | null; installationPublicKey: Uint8Array | null;
        installationMlDsa65PublicKey?: Uint8Array | null }>,
): PredecessorInstallation | null {
    if (!row.installationId || row.installationPublicKey?.byteLength !== 32) return null;
    return { machineId: row.id, installationId: row.installationId, installationPublicKey: row.installationPublicKey,
        installationMlDsa65PublicKey: row.installationMlDsa65PublicKey };
}

/** Enrollment freezes the recently used installations of an encrypted Account under its mutation fence. */
export async function readMachinePredecessorInstallationsInTx(tx: Tx, accountId: string): Promise<PredecessorInstallation[]> {
    const lastActiveAtOrAfter = new Date(Date.now() - LEGACY_MACHINE_INACTIVITY_MS);
    return (await readIncumbentPredecessorRows(tx, accountId, { lastActiveAtOrAfter })).flatMap(row => {
        const installation = isPlainMachineDataKeyMarker(row.dataEncryptionKey) ? null : readIncumbentPredecessor(row);
        return installation ? [installation] : [];
    });
}

/** The signed enrollment is the authority for which legacy installations can upgrade automatically. */
export function isMachinePredecessorInstallationEnrolled(
    binding: AccountPqCurrentBinding,
    row: Parameters<typeof readIncumbentPredecessor>[0],
): boolean {
    const installation = readIncumbentPredecessor(row);
    return binding.v === 1 && installation !== null && binding.predecessorInstallations.includes(
        computeAccountPqEnrollmentPredecessorInstallationId(installation.machineId, installation.installationPublicKey),
    );
}

/**
 * The one live computer that keeps its 0.2 sign-in, for an already admitted holder or installation. That doesn't
 * depend on the Account's encryption; `machineContentRootUpgradeInTx` decides who receives the content root.
 */
export async function readMachinePredecessorInstallationInTx(
    tx: Pick<Tx, "machine">, accountId: string, machineId: string,
): Promise<PredecessorInstallation | null> {
    const [row] = await readIncumbentPredecessorRows(tx, accountId, { id: machineId });
    return row ? readIncumbentPredecessor(row) : null;
}

/** Exact admission under the Account fence, after the operation's installation signature is verified. */
export async function readCurrentMachinePredecessorInstallationInTx(tx: Tx, input: Readonly<{
    machineId: string;
    credential: Readonly<{ userId: string; legacySignIn?: true; tokenEpoch?: number }>;
    installation: Pick<PredecessorInstallation, "installationId" | "installationPublicKey">;
}>): Promise<PredecessorInstallation | null> {
    if (!input.credential.legacySignIn || !await auth.isSignedCredentialCurrent(tx, {
        accountId: input.credential.userId, tokenEpoch: input.credential.tokenEpoch, legacySignIn: true,
    })) return null;
    const row = await readMachinePredecessorInstallationInTx(tx, input.credential.userId, input.machineId);
    return row?.installationId === input.installation.installationId
        && machineInstallationPublicKeysEqual(row.installationPublicKey, input.installation.installationPublicKey) ? row : null;
}
