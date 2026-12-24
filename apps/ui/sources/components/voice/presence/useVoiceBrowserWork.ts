import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserWork, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';

import { useVoiceVisualFeature } from './useVoiceVisualFeature';

const noSubscription = () => () => {};
const readNothing = () => null;

/** What the running Voice attempt is doing in the Browser tab it was given, or nothing. */
export function useVoiceBrowserWork(scope: ServerAccountScope | null): Readonly<{ work: VoiceBrowserWork; state: VoiceBrowserWorkState }> | null {
    const work = useVoiceVisualFeature(scope)?.browserWork ?? null;
    const read = work?.read ?? readNothing;
    const state = React.useSyncExternalStore(work?.subscribe ?? noSubscription, read, read);
    return work && state ? { work, state } : null;
}
