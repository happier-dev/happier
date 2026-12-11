
import { isFiniteTransferRecipientPublicKeyBase64, type FiniteCarrierAdmission } from '../finiteTransferEncryption.js';

export type TransferEnvelopeFormat = 'chunk_envelope_v1' | 'finite_manifest_v1';
export type TransferEnvelope =
    | Readonly<{ format: 'chunk_envelope_v1' }>
    | Readonly<{ format: 'finite_manifest_v1'; admission: FiniteCarrierAdmission }>;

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
    const format = isFiniteTransferRecipientPublicKeyBase64(input.recipientPublicKeyBase64)
        ? 'finite_manifest_v1' : 'chunk_envelope_v1';
    if (format !== 'finite_manifest_v1') return unavailableTransferEnvelope;
    return bindTransferEnvelope(input.admission, format);
}
