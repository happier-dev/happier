import * as React from 'react';

import { useSessionVisualPresentationActive } from '@/components/sessions/board/useSessionVisualPresentationActive';
import { useSessionTranscriptPresentation } from '@/components/sessions/shell/sessionSurfacePresence';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';

const subscribeStandalone = () => () => {};
const readStandalone = () => true;

/** A hosted Overview waits for its own Chat. The standalone phone scene owns its presentation. */
export function useSessionOverviewDemand(address: SessionAddress | null): boolean {
    const presented = useSessionVisualPresentationActive();
    const transcript = useSessionTranscriptPresentation();
    const revealed = React.useSyncExternalStore(
        transcript?.subscribe ?? subscribeStandalone,
        transcript?.get ?? readStandalone,
        transcript?.get ?? readStandalone,
    );
    return presented && address !== null
        && (transcript === null || transcript.addressKey === sessionAddressKey(address)) && revealed;
}
