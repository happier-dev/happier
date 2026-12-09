import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';

import { isFiniteTransferRecipientPublicKeyBase64, type FiniteCarrierAdmission } from '../finiteTransferEncryption.js';

export type TransferEnvelopeFormat = 'chunk_envelope_v1' | 'finite_manifest_v1';
export type TransferEnvelope =
    | Readonly<{ format: 'chunk_envelope_v1' }>
    | Readonly<{ format: 'finite_manifest_v1'; admission: FiniteCarrierAdmission }>;

const predecessorTransferEnvelope = Object.freeze({ format: 'chunk_envelope_v1' } as const);
const unavailableTransferEnvelope = Object.freeze({ format: 'unavailable', errorCode: 'machine_carrier_unavailable' } as const);

/** Choose once, at setup. Some admitted carriers used the finite format before PQC activation. */
export function selectTransferEnvelopeFormat(hasFiniteCarrier = false): TransferEnvelopeFormat {
    return hasFiniteCarrier || pqcWriterActivationEnabled
        ? 'finite_manifest_v1' : 'chunk_envelope_v1';
}

/** Bind the choice to the verified carrier before opening the source or requesting bytes. */
export function bindTransferEnvelope(
    admission: FiniteCarrierAdmission | undefined,
    agreedFormat?: TransferEnvelopeFormat,
): TransferEnvelope | typeof unavailableTransferEnvelope {
    const hasFiniteCarrier = agreedFormat === undefined ? admission !== undefined : agreedFormat === 'finite_manifest_v1';
    const format = selectTransferEnvelopeFormat(hasFiniteCarrier);
    if (format === 'chunk_envelope_v1') return predecessorTransferEnvelope;
    if (!admission?.homeId || !admission.accountId || !admission.grantId) {
        return unavailableTransferEnvelope;
    }
    return { format, admission };
}

/** The prepare response's existing key encoding identifies the receiver's choice. */
export function bindPreparedUploadEnvelope(input: Readonly<{
    requiredFormat: TransferEnvelopeFormat;
    recipientPublicKeyBase64: string;
    admission: FiniteCarrierAdmission | undefined;
}>): TransferEnvelope | typeof unavailableTransferEnvelope {
    const format = isFiniteTransferRecipientPublicKeyBase64(input.recipientPublicKeyBase64)
        ? 'finite_manifest_v1' : 'chunk_envelope_v1';
    const requiredFormat = selectTransferEnvelopeFormat(input.requiredFormat === 'finite_manifest_v1');
    if (requiredFormat === 'finite_manifest_v1' && format !== requiredFormat) return unavailableTransferEnvelope;
    return bindTransferEnvelope(input.admission, format);
}
