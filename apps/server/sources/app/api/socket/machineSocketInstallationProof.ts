import { readMachineDaemonOwnershipMetadataFromSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';

export const VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY = "verifiedMachineInstallationId";

export type MachineSocketInstallationRow = Readonly<{
    installationId: string | null;
    installationPublicKey: Uint8Array | null;
    installationMlDsa65PublicKey?: Uint8Array | null;
}>;

export type MachineSocketInstallationIdentity =
    | Readonly<{ kind: 'verified'; installationId: string }>
    | Readonly<{ kind: 'unverified' }>
    | Readonly<{ kind: 'displaced' }>;

/**
 * The names say which installation connects: one that the row no longer holds is displaced. Only the proof under the
 * row's ML-DSA-65 key verifies it, so a computer that hasn't registered that key stays unverified.
 */
export function resolveMachineSocketInstallationIdentity(params: Readonly<{
    accountId: string;
    machineId: string;
    machine: MachineSocketInstallationRow;
    socketAuth: unknown;
}>): MachineSocketInstallationIdentity {
    const { accountId, machineId, machine } = params;
    const { installationId, installationPublicKey, installationProof } = readMachineDaemonOwnershipMetadataFromSocketAuth(params.socketAuth);
    if (!installationId || !installationProof) return { kind: 'unverified' };
    if (machine.installationId !== installationId || (machine.installationPublicKey && installationPublicKey
        && encodeBase64(machine.installationPublicKey, 'base64url') !== installationPublicKey)) return { kind: 'displaced' };
    return machine.installationMlDsa65PublicKey && verifyMachineInstallationProof({
        payload: { version: 1, installationId, machineId, accountId },
        proof: installationProof, publicKey: machine.installationMlDsa65PublicKey,
    }) ? { kind: 'verified', installationId } : { kind: 'unverified' };
}

/** Existing attestation consumers need only the verified installation, not the refusal classification. */
export function resolveVerifiedMachineSocketInstallationId(
    params: Parameters<typeof resolveMachineSocketInstallationIdentity>[0],
): string | null {
    const identity = resolveMachineSocketInstallationIdentity(params);
    return identity.kind === 'verified' ? identity.installationId : null;
}

/** Reads only the identity the Socket authentication owner has attested. */
export function readVerifiedMachineSocketInstallationIdFromSocketData(socketData: unknown): string | null {
    if (!socketData || typeof socketData !== "object" || Array.isArray(socketData)) return null;
    const installationId = (socketData as Record<string, unknown>)[
        VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY
    ];
    if (typeof installationId !== "string") return null;
    const trimmed = installationId.trim();
    return trimmed || null;
}
