import * as React from 'react';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { getVoiceSessionSnapshot, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

function readCanStop(): boolean {
    return getVoiceSessionSnapshot().canStop === true;
}

/** The visible Home controls new starts. An admitted attempt keeps its transport. */
export function useVoiceTransportAvailability(): Readonly<{ enabled: boolean; showControls: boolean }> {
    const enabled = useFeatureEnabled('voice');
    const canStop = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readCanStop, readCanStop);
    return { enabled, showControls: enabled || canStop };
}
