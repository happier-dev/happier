import type { MicSession } from '@/voice/runtime/mic/MicSession';

import type { TurnEndpointSignal } from './TurnEndpointController';
import type { TurnPolicy } from './turnPolicyMachine';

type WebVadControllerDeps = Readonly<{
    now?: () => number;
    onEndpointSignal: (signal: TurnEndpointSignal) => void;
    onSpeechCandidateStart?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => void;
    onSpeechCandidateFalseAlarm?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => void;
    turnPolicy?: Partial<TurnPolicy>;
    getLatestPartialTranscript?: () => string | null | undefined;
    reuseDuringCapture?: boolean;
}>;

type StartWebVadSessionArgs = Readonly<{
    minSpeechMs: number;
    redemptionMs: number;
    sessionId: string;
    micSession?: MicSession | null;
}>;

export type WebVadController = Readonly<{
    isActiveSession: (sessionId: string | null | undefined) => boolean;
    startSession: (args: StartWebVadSessionArgs) => Promise<boolean>;
    stopSession: (sessionId?: string | null) => Promise<void>;
}>;

/**
 * Native/default fallback for the browser-only detector. Metro selects
 * `WebVadController.web.ts` on web, where the detector loads as a browser-native
 * module from the web asset producer. Native callers use their own VAD owner.
 */
export function createWebVadController(_deps: WebVadControllerDeps): WebVadController {
    return {
        isActiveSession: () => false,
        startSession: async () => false,
        stopSession: async () => {},
    };
}
