import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserStep, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';
import type { VoiceWaitingCards, VoiceWaitingRequest } from '@/voice/visual/voiceWaitingRequest';

import { useVoiceVisualRegistration } from './useVoiceVisualFeature';

const noSubscription = () => () => {};
const NOTHING: readonly VoiceWaitingRequest[] = [];
const readNothing = () => NOTHING;
const EMPTY_CARDS: VoiceWaitingCards = { waiting: NOTHING, failedSend: null };
const readEmptyCards = () => EMPTY_CARDS;

/** What Voice asked for in this call: the person still has to answer it, or it is on its way. */
export function useVoiceWaitingRequests(scope: ServerAccountScope | null): readonly VoiceWaitingRequest[] {
    const requests = useVoiceVisualRegistration(scope)?.waitingRequests;
    const read = requests?.read ?? readNothing;
    return React.useSyncExternalStore(requests?.subscribe ?? noSubscription, read, read);
}

/** The on-card requests and the latest send refusal. */
export function useVoiceWaitingApprovalCards(scope: ServerAccountScope | null): VoiceWaitingCards {
    const requests = useVoiceVisualRegistration(scope)?.waitingRequests;
    const read = requests?.readCards ?? readEmptyCards;
    return React.useSyncExternalStore(requests?.subscribe ?? noSubscription, read, read);
}

/** The Browser step that waits for an approval. */
export const findAskedBrowserStep = (state: VoiceBrowserWorkState): VoiceBrowserStep | undefined =>
    state.phase === 'working' ? state.steps.find(step => step.status === 'asked') : undefined;

/** The Voice card holds something the person has to decide: a request, a Browser step or a form to send. Otherwise, whether it still sends what they decided. */
export function useVoiceCardStatus(scope: ServerAccountScope | null): 'needs_you' | 'working' | null {
    const feature = useVoiceVisualRegistration(scope);
    // Only the answer: the whole Voice projection reads this, and most steps don't change it.
    const { subscribe, read } = React.useMemo(() => ({
        subscribe: (listener: () => void) => {
            const stops = feature ? [feature.waitingRequests.subscribe(listener), ...(feature.available ? [feature.browserWork.subscribe(listener)] : [])] : [];
            return () => { for (const stop of stops) stop(); };
        },
        read: () => {
            if (!feature) return null;
            const browser = feature.available ? feature.browserWork.read() : null;
            const requests = feature.waitingRequests.read();
            if (requests.some(request => !request.sending) || !!browser && browser.hold !== 'taken'
                && (browser.phase === 'review' || findAskedBrowserStep(browser) !== undefined)) return 'needs_you';
            return requests.length > 0 ? 'working' : null;
        },
    }), [feature]);
    return React.useSyncExternalStore(subscribe, read, read);
}
