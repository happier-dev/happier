import { buildMachineInstallationProofPayloadBytes, type MachineInstallationProofPayloadV1 } from './installationIdentity.js';
import type { MachineInstallationProofV1 } from './installationKeySchemas.js';
import { signMachineInstallationMessage, signMachineInstallationStatement, verifyMachineInstallationProofBytes } from './installationSignature.js';

export function signMachineInstallationProof(params: Readonly<{
    payload: MachineInstallationProofPayloadV1;
    privateKey: string | Uint8Array;
}>, signMessage = signMachineInstallationMessage): MachineInstallationProofV1 {
    return {
        version: 1,
        algorithm: 'ml-dsa-65',
        signature: signMachineInstallationStatement(buildMachineInstallationProofPayloadBytes(params.payload), params.privateKey, signMessage),
    };
}

export function verifyMachineInstallationProof(params: Readonly<{
    payload: MachineInstallationProofPayloadV1;
    proof: MachineInstallationProofV1;
    publicKey: string | Uint8Array;
}>): boolean {
    return verifyMachineInstallationProofBytes({
        buildPayloadBytes: () => buildMachineInstallationProofPayloadBytes(params.payload),
        proof: params.proof,
        publicKey: params.publicKey,
    });
}
