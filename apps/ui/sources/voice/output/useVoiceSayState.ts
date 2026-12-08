import { useSyncExternalStore } from 'react';
import {
    readSharedVoiceSayState,
    subscribeSharedVoiceSay,
    type LocalVoiceSayState,
} from '@/voice/backends/tts/localVoiceSayStore';

/** Read-only presentation; Stop is dispatched through ui.voice_global.say.stop. */
export function useVoiceSayState(): LocalVoiceSayState {
    return useSyncExternalStore(subscribeSharedVoiceSay, readSharedVoiceSayState, readSharedVoiceSayState);
}
