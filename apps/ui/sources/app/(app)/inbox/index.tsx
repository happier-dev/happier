import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { readInboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { InboxView } from '@/components/navigation/shell/InboxView';
import { useRequireInboxAvailable } from '@/hooks/inbox/useRequireInboxAvailable';

/** The Inbox destination retains item focus and view; InboxView reads the view parameter. */
export function InboxPage() {
    const enabled = useRequireInboxAvailable();
    const params = useLocalSearchParams<{ item?: string | string[]; invocationId?: string | string[]; invocationAttempt?: string | string[]; review?: string | string[]; jumpSeq?: string | string[] }>();
    const rawItem = Array.isArray(params.item) ? params.item[0] : params.item;
    const focusedItem = React.useMemo(() => readInboxItemFocus(rawItem, params.invocationId, params.jumpSeq, params.invocationAttempt, params.review),
        [rawItem, params.invocationId, params.jumpSeq, params.invocationAttempt, params.review]);
    if (!enabled) return null;
    return <InboxView focusedItem={focusedItem} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { InboxPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={InboxPage} />; }
