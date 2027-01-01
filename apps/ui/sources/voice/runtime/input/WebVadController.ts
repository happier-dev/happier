import type { MicSession } from '@/voice/runtime/mic/MicSession';

import type { RecordedSpeechPreviewDisposition, TurnEndpointSignal } from './TurnEndpointController';
import type { TurnPolicy } from './turnPolicyMachine';

type WebVadControllerDeps = Readonly<{
    now?: () => number;
    onEndpointSignal?: (signal: TurnEndpointSignal) => void;
    beginSpeechSegment?: (sessionId: string) => Readonly<{
        finish: (signal: TurnEndpointSignal, audio: Float32Array) => void;
        beginPreview: () => ((signal: TurnEndpointSignal, audio: Float32Array) => Promise<RecordedSpeechPreviewDisposition>) | undefined;
    }> | undefined;
    onSpeechActivity?: (sessionId: string) => void;
    onAcousticPause?: (signal: TurnEndpointSignal) => void;
    onSpeechCandidateStart?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => boolean | void;
    onSpeechCandidateFalseAlarm?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => void;
    turnPolicy?: Partial<TurnPolicy>;
    getLatestPartialTranscript?: () => string | null | undefined;
    reuseDuringCapture?: boolean;
}>;

type StartWebVadSessionArgs = Readonly<{
    minSpeechMs: number;
    redemptionMs: number | null;
    sessionId: string;
    micSession?: MicSession | null;
}>;

export type WebVadController = Readonly<{
    isActiveSession: (sessionId: string | null | undefined) => boolean;
    isInterruptionSegmentActive: (sessionId: string) => boolean;
    startSession: (args: StartWebVadSessionArgs) => Promise<boolean>;
    stopSession: (sessionId?: string | null) => Promise<void>;
    finishSpeech: (sessionId: string) => Promise<void>;
}>;

/**
 * Native/default fallback for the browser-only detector. Metro selects
 * `WebVadController.web.ts` on web, where the detector loads as a browser-native
 * module from the web asset producer. Native callers use their own VAD owner.
 */
export const supportsRecordedVoiceHandsFree = () => false;

export function createWebVadController(_deps: WebVadControllerDeps): WebVadController {
    return {
        isActiveSession: () => false,
        isInterruptionSegmentActive: () => false,
        startSession: async () => false,
        stopSession: async () => {},
        finishSpeech: async () => {},
    };
}
