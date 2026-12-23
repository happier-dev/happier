import * as React from 'react';

import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot,
} from '@/voice/session/voiceSessionStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserWork, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';

const noSubscription = () => () => {};
const readNothing = () => null;

/** What the running Voice attempt is doing in the Browser tab it was given, or nothing. */
export function useVoiceBrowserWork(scope: ServerAccountScope | null): Readonly<{ work: VoiceBrowserWork; state: VoiceBrowserWorkState }> | null {
    const readAttempt = () => getGlobalVoiceVisualAttemptId(scope);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const [mounted, setMounted] = React.useState<Readonly<{ attemptId: string; work: VoiceBrowserWork }> | null>(null);
    React.useEffect(() => {
        const registration = attemptId ? getRegisteredVoiceVisualFeature(attemptId) : null;
        if (!attemptId || !registration) return;
        let listening = true;
        fireAndForget(registration.then(feature => {
            if (listening && feature?.available) setMounted({ attemptId, work: feature.browserWork });
        }), { tag: 'VoiceBrowserWork.register' });
        return () => { listening = false; };
    }, [attemptId]);
    const work = mounted?.attemptId === attemptId ? mounted.work : null;
    const read = work?.read ?? readNothing;
    const state = React.useSyncExternalStore(work?.subscribe ?? noSubscription, read, read);
    return work && state ? { work, state } : null;
}
