import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES, XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { RestrictedArmingDelegationContextV1 } from '../../deployments/machineSecretGrantV1.js';
import type { XWingDraft11Recipient } from '../../crypto/xWingBoxV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { verifyMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from './machineInstallationBindingV1.js';

/**
 * Restricted Machines receive data keys sealed to their own installation
 * X-Wing key instead of Account material. The context is the exact tuple the
 * Account signed in the installation binding, plus the Session for Session
 * keys, so an envelope opens only on the Home, Account, Machine, installation
 * and Session it was sealed for.
 */
export type MachineInstallationDataKeyScopeV1 =
    | Readonly<{ purpose: 'session'; sessionId: string }>
    | Readonly<{ purpose: 'machine' }>
    | Readonly<{ purpose: 'session-follow-source'; requesterAccountId: string; sourceSessionId: string;
        destinationSessionId: string; attachedAt: number }>
    /** The one-request key of a limited API token's call. */
    | Readonly<{ purpose: 'external-action-request'; requestId: string }>;

export type MachineInstallationRecipientV1 = Readonly<{
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
}>;

const textEncoder = new TextEncoder();

export function machineInstallationDataKeyContextV1(
    recipient: MachineInstallationRecipientV1,
    scope: MachineInstallationDataKeyScopeV1,
): Uint8Array {
    const { homeId, accountId, machineId, installationId } = recipient;
    return textEncoder.encode(createCanonicalJsonSigningInput({
        domain: 'happier:machine-installation-data-key:v1',
        purpose: scope.purpose,
        homeId, accountId, machineId, installationId,
        ...(scope.purpose === 'session' ? { sessionId: scope.sessionId } : {}),
        ...(scope.purpose === 'session-follow-source' ? {
            requesterAccountId: scope.requesterAccountId,
            sourceSessionId: scope.sourceSessionId,
            destinationSessionId: scope.destinationSessionId,
            attachedAt: scope.attachedAt,
        } : {}),
        ...(scope.purpose === 'external-action-request' ? { requestId: scope.requestId } : {}),
    }));
}

/**
 * Seals only to an installation the Account signed: `accountMlDsa65Pk` comes
 * from the sealer's trusted scope and `expected` from current Machine facts.
 * Returns null when the binding does not verify.
 */
export async function sealMachineInstallationDataKeyEnvelopeV1(input: Readonly<{
    dataKey: Uint8Array;
    binding: unknown;
    expected: MachineInstallationBindingPayloadV1;
    accountMlDsa65Pk: string;
    delegated?: RestrictedArmingDelegationContextV1;
    scope: MachineInstallationDataKeyScopeV1;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<Uint8Array<ArrayBuffer> | null> {
    const verified = await verifyMachineInstallationBindingV1({
        binding: input.binding, expected: input.expected, accountMlDsa65Pk: input.accountMlDsa65Pk,
        delegated: input.delegated,
    });
    if (!verified || (input.delegated && verified.v !== 2)) return null;
    return sealAdmittedMachineInstallationDataKeyEnvelopeV1({ ...input, installation: verified });
}

/**
 * Seals to installation facts their caller has already admitted: a verified Account
 * signature, or the key a Full Machine registered with its Home.
 */
export async function sealAdmittedMachineInstallationDataKeyEnvelopeV1(input: Readonly<{
    dataKey: Uint8Array;
    installation: MachineInstallationRecipientV1 & Pick<MachineInstallationBindingPayloadV1, 'installationXWingPk'>;
    scope: MachineInstallationDataKeyScopeV1;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<Uint8Array<ArrayBuffer> | null> {
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(input.installation.installationXWingPk, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!recipientPublicKey) return null;
    const { loadXWingDraft11 } = await import('../../crypto/xWingDraft11.js');
    return sealEncryptedDataKeyEnvelopeV1({
        suite: 'other',
        purpose: input.scope.purpose === 'session-follow-source' ? 'session' : input.scope.purpose,
        context: machineInstallationDataKeyContextV1(input.installation, input.scope),
        dataKey: input.dataKey,
        recipientPublicKey,
        kem: await loadXWingDraft11(),
        randomBytes: input.randomBytes,
    });
}

/** Returns null for any foreign, classical, truncated or mis-bound envelope. */
export async function openMachineInstallationDataKeyEnvelopeV1(input: Readonly<{
    envelope: Uint8Array;
    recipient: MachineInstallationRecipientV1;
    installationXWing: XWingDraft11Recipient;
    scope: MachineInstallationDataKeyScopeV1;
}>): Promise<Uint8Array | null> {
    const { loadXWingDraft11 } = await import('../../crypto/xWingDraft11.js');
    const opened = openEncryptedDataKeyEnvelopeV1({
        envelope: input.envelope,
        recipient: input.installationXWing,
        purpose: input.scope.purpose === 'session-follow-source' ? 'session' : input.scope.purpose,
        context: machineInstallationDataKeyContextV1(input.recipient, input.scope),
        kem: await loadXWingDraft11(),
    });
    return opened?.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES ? opened : null;
}
