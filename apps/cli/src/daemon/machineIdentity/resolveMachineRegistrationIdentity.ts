import type { MachineInstallationIdentityV1, MachineInstallationProofPayloadV1 } from '@happier-dev/protocol';

import type { MachineRegistrationIdentity } from '@/api/types';
import { readAccountIdFromToken, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { buildMachineRegistrationProof } from '@/daemon/identity/proof';
import { MachineSignInRePairUnavailableError } from '@/api/machine/machineRegistrationErrors';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';

import { readMachineReplacementCandidateForActiveServer } from './machineReplacementCandidates';
import { readPairedInstallationBinding } from './pairedInstallationBinding';

export type ResolvedMachineRegistrationIdentity = MachineRegistrationIdentity & Readonly<{
    payload: MachineInstallationProofPayloadV1;
}>;

export async function resolveMachineRegistrationIdentity(params: Readonly<{
    machineId: string;
    token: string;
    /** This computer's row at the Home, or null while the Home has none to show. */
    row: Parameters<typeof buildMachineRegistrationProof>[0]['row'];
    contentPublicKeyFingerprint?: string;
    rePairInstallation?: MachineInstallationIdentityV1;
}>): Promise<ResolvedMachineRegistrationIdentity> {
    const accountId = readAccountIdFromToken(params.token);
    const rePairSignInId = params.rePairInstallation ? readAccountSignInIdFromToken(params.token) : null;
    if (params.rePairInstallation && !rePairSignInId) {
        throw new MachineSignInRePairUnavailableError('The new terminal sign-in has no Home device sign-in ID.');
    }
    const identity = params.rePairInstallation ?? await readOrCreateInstallationIdentity();
    const replacementCandidate = params.rePairInstallation ? null : await readMachineReplacementCandidateForActiveServer({ accountId });
    const installationXWingPublicKey = await readInstallationXWingPublicKey(identity);
    const installationBinding = await readPairedInstallationBinding({
        machineId: params.machineId, accountId, installation: identity, installationXWingPublicKey,
    });
    const proof = buildMachineRegistrationProof({
        row: params.row,
        identity,
        installationXWingPublicKey,
        machineId: params.machineId,
        token: params.token,
        contentPublicKeyFingerprint: params.contentPublicKeyFingerprint,
        ...(rePairSignInId ? { rePairSignInId } : {}),
        replacementIntent: replacementCandidate
            ? {
                replacesMachineId: replacementCandidate.machineId,
                replacementReason: replacementCandidate.replacementReason,
            }
            : null,
    });

    return {
        installationId: proof.installationId,
        installationPublicKey: proof.installationPublicKey,
        installationMlDsa65PublicKey: proof.installationMlDsa65PublicKey,
        installationXWingPublicKey: proof.installationXWingPublicKey,
        installationProof: proof.installationProof,
        payload: proof.payload,
        ...(proof.replacesMachineId ? { replacesMachineId: proof.replacesMachineId } : null),
        ...(proof.replacementReason ? { replacementReason: proof.replacementReason } : null),
        ...(proof.contentPublicKeyFingerprint ? { contentPublicKeyFingerprint: proof.contentPublicKeyFingerprint } : null),
        ...(proof.replacesMachineId && accountId ? { replacementCandidateAccountId: accountId } : null),
        ...(installationBinding ? { installationBinding } : null),
    };
}
