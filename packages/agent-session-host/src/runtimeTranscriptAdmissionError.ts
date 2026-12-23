export type RuntimeTranscriptRequiredAdmissionFailureReason =
  | 'admission_expired'
  | 'durable_enqueue_unavailable'
  | 'durable_enqueue_failed'
  | 'durable_custody_rejected'
  | 'delivery_not_confirmed'
  | 'streamed_finalization_failed'
  | 'streamed_final_not_durable';

export class RuntimeTranscriptRequiredAdmissionError extends Error {
  readonly code = 'runtime_transcript_required_admission_failed' as const;

  constructor(
    readonly reason: RuntimeTranscriptRequiredAdmissionFailureReason,
    readonly eventKind: string,
    options?: ErrorOptions,
  ) {
    super(`Required runtime transcript admission failed: ${reason}`, options);
    this.name = 'RuntimeTranscriptRequiredAdmissionError';
  }
}
