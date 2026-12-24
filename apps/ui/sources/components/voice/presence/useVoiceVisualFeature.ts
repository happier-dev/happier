import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot,
} from '@/voice/session/voiceSessionStore';

type Registered = Awaited<NonNullable<ReturnType<typeof getRegisteredVoiceVisualFeature>>>;
type AvailableFeature = Extract<Registered, { available: true }>;

/** What the running Voice attempt of this Account registered, also when this build can show it nothing. */
export function useVoiceVisualRegistration(scope: ServerAccountScope | null): Registered | null {
    const readAttempt = () => getGlobalVoiceVisualAttemptId(scope);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const [mounted, setMounted] = React.useState<Readonly<{ attemptId: string; feature: Registered }> | null>(null);
    React.useEffect(() => {
        const registration = attemptId ? getRegisteredVoiceVisualFeature(attemptId) : null;
        if (!attemptId || !registration) return;
        let listening = true;
        fireAndForget(registration.then(feature => {
            if (listening && feature) setMounted({ attemptId, feature });
        }), { tag: 'VoiceVisualFeature.register' });
        return () => { listening = false; };
    }, [attemptId]);
    return mounted?.attemptId === attemptId ? mounted.feature : null;
}

/** What the running Voice attempt of this Account can show, once it is registered. */
export function useVoiceVisualFeature(scope: ServerAccountScope | null): AvailableFeature | null {
    const registered = useVoiceVisualRegistration(scope);
    return registered?.available ? registered : null;
}
