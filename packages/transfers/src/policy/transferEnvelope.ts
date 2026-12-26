
import { isFiniteTransferRecipientPublicKeyBase64, type FiniteCarrierAdmission } from '../finiteTransferEncryption.js';

export type TransferEnvelopeFormat = 'finite_manifest_v1';
export type TransferEnvelope = Readonly<{ format: TransferEnvelopeFormat; admission: FiniteCarrierAdmission }>;

const unavailableTransferEnvelope = Object.freeze({ format: 'unavailable', errorCode: 'machine_carrier_unavailable' } as const);

/** Fresh transfers use the finite manifest envelope. */
export function selectTransferEnvelopeFormat(_hasFiniteCarrier?: boolean): TransferEnvelopeFormat {
    return 'finite_manifest_v1';
}

/** Bind the choice to the verified carrier before opening the source or requesting bytes. */
export function bindTransferEnvelope(
    admission: FiniteCarrierAdmission | undefined,
    _agreedFormat?: TransferEnvelopeFormat,
): TransferEnvelope | typeof unavailableTransferEnvelope {
    if (!admission?.homeId || !admission.accountId || !admission.grantId) {
        return unavailableTransferEnvelope;
    }
    return { format: 'finite_manifest_v1', admission };
}

/** The prepare response's existing key encoding identifies the receiver's choice. */
export function bindPreparedUploadEnvelope(input: Readonly<{
    requiredFormat: TransferEnvelopeFormat;
    recipientPublicKeyBase64: string;
    admission: FiniteCarrierAdmission | undefined;
}>): TransferEnvelope | typeof unavailableTransferEnvelope {
    if (!isFiniteTransferRecipientPublicKeyBase64(input.recipientPublicKeyBase64)) return unavailableTransferEnvelope;
    return bindTransferEnvelope(input.admission);
}
