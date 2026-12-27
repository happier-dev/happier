import type {
    BrowserRecordingPolicyStateV1,
    BrowserRecordingSessionV1} from '@happier-dev/protocol/browser/recording/v1';
import type { BrowserRecordingAvailabilityReason } from '@happier-dev/protocol/browser/recording/captureProfiles';
export type { BrowserRecordingAvailabilityInput } from '@happier-dev/protocol/browser/recording/captureProfiles';

export type BrowserRecordingUnavailableReasonCode =
    | BrowserRecordingAvailabilityReason['reasonCode']
    // The Machine's video encoder, shared with Computer recording (daemon encoderFailure.ts).
    | 'encoder_unavailable'
    | 'encoder_failed';

export type BrowserRecordingUnavailableReason = Readonly<{
    reasonCode: BrowserRecordingUnavailableReasonCode;
    policyState: BrowserRecordingPolicyStateV1;
    message: string;
}>;

export type BrowserRecordingState = Readonly<{
    sessionsById: Readonly<Record<string, BrowserRecordingSessionV1>>;
    sessionOrder: readonly string[];
    activeRecordingIdByViewId: Readonly<Record<string, string>>;
}>;
