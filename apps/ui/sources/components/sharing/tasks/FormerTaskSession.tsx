import * as React from 'react';

import { TaskStillSharedLine } from './TaskFollowing';
import { useTaskSessionAudience } from './useTaskSessionAudience';

/** A Session of the viewer's own that no longer works on the Task: said for as long as somebody can still read it. */
export function FormerTaskSession(props: Parameters<typeof useTaskSessionAudience>[0] & Readonly<{ onSharing: () => void }>) {
    const { audience, failed, stopSharing } = useTaskSessionAudience(props);
    const shared = audience !== null && (audience.recipients.length > 0 || audience.sharedWithOthers);
    const [wasShared, setWasShared] = React.useState(false);
    if (audience && wasShared !== shared) setWasShared(shared);
    if (!shared && !(failed && wasShared)) return null;
    return <TaskStillSharedLine unread={failed} losesView={audience?.losesView ?? []} onSharing={props.onSharing}
        onStop={async named => (await stopSharing(named)).kind === 'stopped'} />;
}
