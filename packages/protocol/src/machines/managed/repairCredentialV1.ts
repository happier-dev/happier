import { z } from '../../zodRuntimePolicy.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { MachineInstallationProofV1Schema } from '../identity/installationIdentity.js';

/** A host/address only: the repair SSH identity is always happier-repair. */
const MACHINE_REPAIR_SSH_ADDRESS_PATTERN_V1 = '^(?!-)[^\\s\\r\\n\\u0000,@]+$';

/** An installed daemon's settled native SSH witness after the reviewed repair recipe Apply. */
export const MachineRepairSetupReceiptBodyV1Schema = z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    installationId: z.string().check(z.minLength(1)),
    publicKey: z.string().check(z.regex(/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/u)),
    address: z.string().check(z.minLength(1), z.regex(new RegExp(MACHINE_REPAIR_SSH_ADDRESS_PATTERN_V1, 'u'))),
    port: z.number().check(z.int(), z.minimum(1), z.maximum(65535)),
    hostKey: z.string().check(z.regex(/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}$/u)),
    /** Present only when the installed receipt producer proved the fixed dedicated Linux daemon topology. */
    daemonObservation: z.optional(z.strictObject({ kind: z.literal('dedicated-linux-v1') })),
});
export type MachineRepairSetupReceiptBodyV1 = z.infer<typeof MachineRepairSetupReceiptBodyV1Schema>;

export const MachineRepairSetupReceiptV1Schema = z.extend(MachineRepairSetupReceiptBodyV1Schema, {
    proof: MachineInstallationProofV1Schema,
});
export type MachineRepairSetupReceiptV1 = z.infer<typeof MachineRepairSetupReceiptV1Schema>;

export function computeMachineRepairSetupReceiptDigestV1(body: MachineRepairSetupReceiptBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-machine-repair-setup-v1', [createCanonicalJsonSigningInput(body)]);
}
