import * as React from 'react';

import { FollowSessionMark } from '@/components/sessions/follow/FollowSessionMark';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useSessionListRowSelector } from '@/sync/store/hooks';

const readWholeSessionListRow = <T,>(row: T) => row;

/** The mark of the Agent that wrote a message or brought a Task back, read when the Session list doesn't hold it. */
export const InboxProducerMark = React.memo(function InboxProducerMark({ session }: Readonly<{ session: SessionAddress }>) {
    useSessionContentDemand([session], { tag: 'inbox.hydrateProducerMark', hydrate: 'unsettled', contentDemand: 'list-display' });
    const row = useSessionListRowSelector(session.serverId, session.sessionId, readWholeSessionListRow);
    return <FollowSessionMark session={row} serverId={session.serverId} rowGlyph />;
});
