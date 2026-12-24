import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserStep, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';
import type { VoiceWaitingRequest } from '@/voice/visual/voiceWaitingRequest';

import { useVoiceVisualRegistration } from './useVoiceVisualFeature';

const noSubscription = () => () => {};
const NOTHING: readonly VoiceWaitingRequest[] = [];
const readNothing = () => NOTHING;

/** What Voice asked for in this call and the person still has to answer. */
export function useVoiceWaitingRequests(scope: ServerAccountScope | null): readonly VoiceWaitingRequest[] {
    const requests = useVoiceVisualRegistration(scope)?.waitingRequests;
    const read = requests?.read ?? readNothing;
    return React.useSyncExternalStore(requests?.subscribe ?? noSubscription, read, read);
}

/** The Browser step that waits for an approval. */
export const findAskedBrowserStep = (state: VoiceBrowserWorkState): VoiceBrowserStep | undefined =>
    state.phase === 'working' ? state.steps.find(step => step.status === 'asked') : undefined;

/** The Voice card holds something the person has to decide: a request, a Browser step or a form to send. */
export function useVoiceCardWaitsForPerson(scope: ServerAccountScope | null): boolean {
    const feature = useVoiceVisualRegistration(scope);
    // Only the answer: the whole Voice projection reads this, and most steps don't change it.
    const { subscribe, read } = React.useMemo(() => ({
        subscribe: (listener: () => void) => {
            const stops = feature ? [feature.waitingRequests.subscribe(listener), ...(feature.available ? [feature.browserWork.subscribe(listener)] : [])] : [];
            return () => { for (const stop of stops) stop(); };
        },
        read: () => {
            if (!feature) return false;
            const browser = feature.available ? feature.browserWork.read() : null;
            return feature.waitingRequests.read().length > 0 || !!browser && browser.hold !== 'taken'
                && (browser.phase === 'review' || findAskedBrowserStep(browser) !== undefined);
        },
    }), [feature]);
    return React.useSyncExternalStore(subscribe, read, read);
}
