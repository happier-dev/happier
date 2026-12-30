import * as React from 'react';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, type SessionPendingRequest } from '@happier-dev/session-core/pending';
import {
    markPendingNavigationSettled,
    usePendingNavigationLanding,
    type PendingNavigationLanding,
} from '@/activity/source/pendingNavigationRuntime';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';

function PendingNavigationSettlementObserver(props: Readonly<{
    landing: PendingNavigationLanding;
    source: SessionTranscriptSource;
    locatingTranscript: boolean;
}>) {
    const requests = props.source.usePendingRequests();
    const history = props.source.history.useState();
    const connection = props.source.useConnectionState();
    const { landing } = props;
    const expected = landing.occurrence;
    const matches = (request: SessionPendingRequest) => matchesPendingRequestOccurrence(expected,
        { ...landing.address, requestId: request.id, ...pendingRequestOccurrenceFacts(request) });
    const waiting = requests.permissionRequests.some(matches) || requests.userActionRequests.some(matches);
    React.useEffect(() => {
        // An unread/offline source is not evidence that another client answered the request.
        if (!history.isLoaded || (connection !== 'live' && connection !== 'static') || waiting
            || (props.locatingTranscript && history.hasOlder)) return;
        markPendingNavigationSettled(landing);
    }, [connection, history.hasOlder, history.isLoaded, landing, props.locatingTranscript, waiting]);
    return null;
}

/** The requested card can settle while navigation is in progress; retain that truthful outcome. */
export function PendingNavigationSettledNotice(props: Readonly<{ address: SessionAddress | null }>) {
    const landing = usePendingNavigationLanding(props.address);
    const source = useOptionalSessionTranscriptSource();
    if (!landing) return null;
    if (landing.state === 'pending') {
        if (!source || source.serverId !== landing.address.serverId || source.sessionId !== landing.address.sessionId) return null;
        return <PendingNavigationSettlementObserver landing={landing} source={source}
            locatingTranscript={landing.focusTarget === 'prompt' && !isSessionActionConfirmationRequest({ source: landing.requestSource })} />;
    }
    if (landing.matchTranscript === 'exact') return null;
    return <SurfaceStateCard testID="pending-navigation-settled" kind="success" size="line"
        title={t('pendingNavigation.answeredElsewhere')} accessibilitySemantics="status" />;
}
