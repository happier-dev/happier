import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserWork, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';

import { useVoiceVisualFeature } from './useVoiceVisualFeature';

const noSubscription = () => () => {};
const readNothing = () => null;

/** What the running Voice attempt is doing in the Browser tab it was given, or nothing. */
export function useVoiceBrowserWork(scope: ServerAccountScope | null): Readonly<{
    work: VoiceBrowserWork;
    state: VoiceBrowserWorkState;
    canStopSharedWork(): boolean;
}> | null {
    const feature = useVoiceVisualFeature(scope);
    const work = feature?.browserWork ?? null;
    const read = work?.read ?? readNothing;
    const state = React.useSyncExternalStore(work?.subscribe ?? noSubscription, read, read);
    return feature && work && state ? { work, state, canStopSharedWork: feature.canStopSharedWork } : null;
}
