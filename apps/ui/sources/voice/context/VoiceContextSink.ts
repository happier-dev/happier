import type { HostAuthoredContextClass, VoiceHostAuthoredContextScope } from '@/voice/session/types';

export interface VoiceContextSink {
    /** Which host-authored context the active provider's execution authorizes. */
    hostAuthoredContext: VoiceHostAuthoredContextScope;
    sendContextualUpdate: (sessionId: string, update: string, contextClass: HostAuthoredContextClass) => void;
    sendTextMessage: (sessionId: string, update: string, context?: string, admit?: () => boolean, continuesPersonTurn?: boolean) => void;
    announceAssistantText?: (sessionId: string, text: string, admit?: () => boolean) => void;
}
