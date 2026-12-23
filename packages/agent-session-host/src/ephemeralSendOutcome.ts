export type BoundedStructuredError = Readonly<{
    name: string;
    message: string;
    stack?: string;
    code?: string;
    cause?: BoundedStructuredError;
}>;

export type EphemeralSendFailureReason =
    | 'disconnected'
    | 'prepare_failed'
    | 'serialize_failed'
    | 'observe_failed'
    | 'emit_failed'
    | 'transport_unavailable'
    | 'connection_epoch_changed';

export type EphemeralSendOutcome =
    | Readonly<{ accepted: true; epoch: number }>
    | Readonly<{
        accepted: false;
        epoch: number;
        reason: EphemeralSendFailureReason;
        error?: BoundedStructuredError;
    }>;

export type EphemeralSendResult = EphemeralSendOutcome | Promise<EphemeralSendOutcome>;

function isValidEpoch(epoch: unknown): epoch is number {
    return typeof epoch === 'number' && Number.isFinite(epoch) && epoch >= 0;
}

/** An invalid local receipt cannot establish a live transcript baseline. */
export function hasAcceptedEphemeralSendOutcome(value: unknown): value is Extract<EphemeralSendOutcome, { accepted: true }> {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return record.accepted === true && isValidEpoch(record.epoch);
}
