import type { LocalVoiceCaptureOwner } from '@/voice/runtime/input/LocalVoiceCaptureOwner';
import type { DictationCaptureOwner } from './VoiceDictationController';

export function adaptLocalDictationCapture(
    owner: Pick<LocalVoiceCaptureOwner, 'startCapture' | 'stopCapture' | 'stopSession'>,
): DictationCaptureOwner {
    return {
        startCapture: args => {
            if (args.provider === 'hosted') throw new Error('Expected local dictation capture');
            return owner.startCapture({ ...args, provider: args.provider });
        },
        stopCapture: args => {
            if (args.provider === 'hosted') throw new Error('Expected local dictation capture');
            return owner.stopCapture({ ...args, provider: args.provider });
        },
        stopSession: sessionId => owner.stopSession(sessionId),
    };
}
