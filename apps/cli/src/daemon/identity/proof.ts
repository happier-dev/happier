import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signMachineInstallationPredecessorProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import type { ContentPublicKeyFingerprint, MachineInstallationIdentityV1, MachineInstallationProofPayloadV1, MachineInstallationProofV1, MachineReplacementReason, MachineReplacementRegistrationIntent } from '@happier-dev/protocol';
import type { MachineRegistrationProofV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';

import { signCliEd25519Message, signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import { readInstallationMlDsa65PublicKey } from './readInstallationMlDsa65PublicKey';

export type InstallationMachineProofBundle<Proof = MachineInstallationProofV1> = Readonly<{
    installationId: string;
    installationPublicKey: string;
    installationXWingPublicKey?: string;
    installationProof: Proof;
    payload: MachineInstallationProofPayloadV1;
    contentPublicKeyFingerprint?: ContentPublicKeyFingerprint;
    replacesMachineId?: string;
    replacementReason?: MachineReplacementReason;
}>;

type InstallationProofParams = Readonly<{
    identity: MachineInstallationIdentityV1;
    machineId: string;
    token: string;
    contentPublicKeyFingerprint?: ContentPublicKeyFingerprint;
    replacementIntent?: MachineReplacementRegistrationIntent | null;
    rePairSignInId?: string;
    installationXWingPublicKey?: string;
}>;

function buildInstallationProofPayload(params: InstallationProofParams): MachineInstallationProofPayloadV1 {
    const { contentPublicKeyFingerprint } = params;
    const accountId = readAccountIdFromToken(params.token) ?? undefined;
    return {
        version: 1,
        installationId: params.identity.installationId,
        machineId: params.machineId,
        ...(params.replacementIntent?.replacesMachineId
            ? { replacesMachineId: params.replacementIntent.replacesMachineId }
            : null),
        ...(params.replacementIntent?.replacementReason
            ? { replacementReason: params.replacementIntent.replacementReason }
            : null),
        ...(contentPublicKeyFingerprint ? { contentPublicKeyFingerprint } : null),
        ...(accountId ? { accountId } : null),
        ...(params.installationXWingPublicKey ? { installationXWingPublicKey: params.installationXWingPublicKey } : {}),
        ...(params.rePairSignInId ? { rePairSignInId: params.rePairSignInId } : null),
    };
}

function bundleInstallationProof<Proof>(params: InstallationProofParams, payload: MachineInstallationProofPayloadV1,
    installationProof: Proof): InstallationMachineProofBundle<Proof> {
    const { contentPublicKeyFingerprint } = params;
    return {
        installationId: params.identity.installationId,
        installationPublicKey: params.identity.publicKey,
        ...(params.installationXWingPublicKey ? { installationXWingPublicKey: params.installationXWingPublicKey } : {}),
        installationProof,
        payload,
        ...(contentPublicKeyFingerprint ? { contentPublicKeyFingerprint } : null),
        ...(params.replacementIntent?.replacesMachineId
            ? {
                replacesMachineId: params.replacementIntent.replacesMachineId,
                replacementReason: params.replacementIntent.replacementReason,
            }
            : null),
    };
}

export function buildInstallationProofForMachine(params: InstallationProofParams): InstallationMachineProofBundle {
    const payload = buildInstallationProofPayload(params);
    return bundleInstallationProof(params, payload, signMachineInstallationProof(
        { payload, privateKey: params.identity.privateKey }, signCliMachineInstallationMessage));
}

/** What the Home's row for this computer names as its keys. The row decides which proof registers it. */
type RegisteredInstallationKeys = Pick<MachinePublishedRowV1, 'installationPublicKey' | 'installationMlDsa65PublicKey'>;

/**
 * A registration names both keys of this computer. A computer from 0.2 whose row has no ML-DSA-65 key yet
 * registers it once, signed with the Ed25519 key in that row.
 */
export function buildMachineRegistrationProof(params: InstallationProofParams & Readonly<{ row: RegisteredInstallationKeys | null }>):
InstallationMachineProofBundle<MachineRegistrationProofV1> & Readonly<{ installationMlDsa65PublicKey: string }> {
    const { identity, row } = params;
    const installationMlDsa65PublicKey = readInstallationMlDsa65PublicKey(identity);
    const payload: MachineInstallationProofPayloadV1 = {
        ...buildInstallationProofPayload(params), installationPublicKey: identity.publicKey, installationMlDsa65PublicKey,
    };
    const registersFromPredecessor = row !== null && !row.installationMlDsa65PublicKey
        && row.installationPublicKey === Buffer.from(identity.publicKey, 'base64url').toString('base64');
    const signed = { payload, privateKey: identity.privateKey };
    return { ...bundleInstallationProof<MachineRegistrationProofV1>(params, payload, registersFromPredecessor
        ? signMachineInstallationPredecessorProof(signed, signCliEd25519Message)
        : signMachineInstallationProof(signed, signCliMachineInstallationMessage)), installationMlDsa65PublicKey };
}
