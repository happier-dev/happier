import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceBrowserStep, VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';
import type { VoiceWaitingRequest } from '@/voice/visual/voiceWaitingRequest';

import { useVoiceBrowserWork } from './useVoiceBrowserWork';
import { useVoiceVisualFeature } from './useVoiceVisualFeature';

const noSubscription = () => () => {};
const NOTHING: readonly VoiceWaitingRequest[] = [];
const readNothing = () => NOTHING;

/** What Voice asked for and only the person's own tap can start. */
export function useVoiceWaitingRequests(scope: ServerAccountScope | null): readonly VoiceWaitingRequest[] {
    const requests = useVoiceVisualFeature(scope)?.waitingRequests;
    const read = requests?.read ?? readNothing;
    return React.useSyncExternalStore(requests?.subscribe ?? noSubscription, read, read);
}

/** The Browser step that waits for an approval. */
export const findAskedBrowserStep = (state: VoiceBrowserWorkState): VoiceBrowserStep | undefined =>
    state.phase === 'working' ? state.steps.find(step => step.status === 'asked') : undefined;

/** The Voice card holds something the person has to decide: a request, a Browser step or a form to send. */
export function useVoiceCardWaitsForPerson(scope: ServerAccountScope | null): boolean {
    const requests = useVoiceWaitingRequests(scope);
    const browser = useVoiceBrowserWork(scope)?.state;
    return requests.length > 0 || !!browser && browser.hold !== 'taken'
        && (browser.phase === 'review' || findAskedBrowserStep(browser) !== undefined);
}
