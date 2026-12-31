import * as React from 'react';

import { FollowSessionMark } from '@/components/sessions/follow/FollowSessionMark';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionListRowSelector } from '@/sync/store/hooks';

const readWholeSessionListRow = <T,>(row: T) => row;

/** The mark of the Agent that wrote a message or brought a Task back, as the Session list knows it. */
export const InboxProducerMark = React.memo(function InboxProducerMark({ session }: Readonly<{ session: SessionAddress }>) {
    const row = useSessionListRowSelector(session.serverId, session.sessionId, readWholeSessionListRow);
    return <FollowSessionMark session={row} serverId={session.serverId} rowGlyph />;
});
