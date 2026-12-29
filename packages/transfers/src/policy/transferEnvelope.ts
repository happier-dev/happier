
import { isFiniteTransferRecipientPublicKeyBase64, type FiniteCarrierAdmission } from '../finiteTransferEncryption.js';

export type TransferEnvelope = Readonly<{ format: 'finite_manifest_v1'; admission: FiniteCarrierAdmission }>;

const unavailableTransferEnvelope = Object.freeze({ format: 'unavailable', errorCode: 'machine_carrier_unavailable' } as const);

/** Require a verified carrier before opening the source or requesting bytes. */
export function bindTransferEnvelope(
    admission: FiniteCarrierAdmission | undefined,
): TransferEnvelope | typeof unavailableTransferEnvelope {
    if (!admission?.homeId || !admission.accountId || !admission.grantId) {
        return unavailableTransferEnvelope;
    }
    return { format: 'finite_manifest_v1', admission };
}

/** Require the finite-transfer recipient key from the prepare response. */
export function bindPreparedUploadEnvelope(input: Readonly<{
    recipientPublicKeyBase64: string;
    admission: FiniteCarrierAdmission | undefined;
}>): TransferEnvelope | typeof unavailableTransferEnvelope {
    if (!isFiniteTransferRecipientPublicKeyBase64(input.recipientPublicKeyBase64)) return unavailableTransferEnvelope;
    return bindTransferEnvelope(input.admission);
}
