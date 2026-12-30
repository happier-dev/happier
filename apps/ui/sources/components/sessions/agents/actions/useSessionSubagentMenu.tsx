import * as React from 'react';
import type { View } from 'react-native';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { ContextMenu } from '@/components/ui/forms/dropdown/ContextMenu';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { t } from '@/text';

import { useSessionSubagentActions } from './useSessionSubagentActions';

/**
 * A subagent row's operations, one gesture away (right-click / long-press), for every row that draws
 * one: the roster's own and a Crew tree's. `menu` is a sibling of the row, never its child: a portal
 * still bubbles React events to its ancestors, and a press on a menu item must not also open the row.
 */
export function useSessionSubagentMenu(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    subagent: SessionSubagent;
    onOpenFull: (() => void) | null;
    onStop?: () => void;
}>) {
    const { serverId, subagent } = props;
    const router = useRouter();
    const actions = useSessionSubagentActions(props);
    const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const [open, setOpen] = React.useState(false);
    const hasActions = actions.items.length > 0;
    const openMenu = React.useCallback(() => setOpen(true), []);
    const onContextMenu = React.useCallback((event: unknown) => {
        if (event && typeof event === 'object' && 'preventDefault' in event && typeof event.preventDefault === 'function') event.preventDefault();
        setOpen(true);
    }, []);
    const approvalId = actions.approval.approvalPending ? actions.approval.approvalId : null;
    return {
        anchorRef,
        actions,
        gestures: hasActions ? { onLongPress: openMenu, onContextMenu } : undefined,
        menu: <>
            {approvalId && serverId ? (
                <ActionApprovalPendingNotice testID={`session-subagent-stop-approval:${subagent.id}`}
                    message={t('approvals.status.open')}
                    onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(approvalId)}?serverId=${encodeURIComponent(serverId)}`)} />
            ) : null}
            {hasActions ? (
                <ContextMenu
                    testID={`session-subagent-actions:${subagent.id}`}
                    anchorRef={anchorRef}
                    open={open}
                    onOpenChange={setOpen}
                    items={actions.items}
                    onSelect={(itemId) => {
                        setOpen(false);
                        actions.select(itemId);
                    }}
                />
            ) : null}
        </>,
    };
}
