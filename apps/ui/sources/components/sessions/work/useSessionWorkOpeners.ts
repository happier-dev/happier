import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { useOptionalDetailsTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionSubagentDetailsTab } from '@/components/sessions/agents/navigation/createSessionSubagentDetailsTab';
import { resolveSessionSubagentFullRoute } from '@/components/sessions/agents/navigation/resolveSessionSubagentFullRoute';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { useDeviceType } from '@/utils/platform/responsive';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import type { SessionAgentActivityState } from '@/hooks/session/useSessionAgentActivity';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';

import { createSessionPeekDetailsTab } from './createSessionPeekDetailsTab';
import { createWorkflowRunPeekDetailsTab } from './createWorkflowRunPeekDetailsTab';
import { resolveWorkItemContextActions, type WorkItem } from './workProjection';

/**
 * Where each Work item opens — one owner for the Work list, the Work map and the ⤢ map, so the three
 * cannot send the same item to different places.
 *
 * Beside the lead a Session or a workflow run opens its peek (a Details tab) and a background run its
 * Run details; a phone, where a Details tab would open out of sight, pushes the Session or the Run
 * instead. Work that needs the person opens the same way: the peek or page holds the one set of answer
 * controls, and no row or node answers anything itself (S-1).
 */
export function useSessionWorkOpeners(params: Readonly<{
    sessionId: string;
    serverId: string | null;
    scopeId: string;
    subagents: readonly SessionSubagent[];
    agentActivity?: SessionAgentActivityState | null;
}>) {
    const router = useRouter();
    const deviceType = useDeviceType();
    const openDetailsTab = useOptionalDetailsTabOpener(params.scopeId);
    const { sessionId, serverId, subagents } = params;

    const readSubagentFullPress = React.useCallback((subagent: SessionSubagent) => {
        const route = resolveSessionSubagentFullRoute({ sessionId, serverId, subagent });
        return route ? () => router.push(route as never) : null;
    }, [router, serverId, sessionId]);
    const readSubagentPreviewPress = React.useCallback((subagent: SessionSubagent) => {
        if (deviceType === 'phone' || !subagent.capabilities.canOpen || !openDetailsTab) return readSubagentFullPress(subagent);
        return () => { openDetailsTab(createSessionSubagentDetailsTab(subagent), { intent: 'preview' }); };
    }, [deviceType, openDetailsTab, readSubagentFullPress]);
    const openSubagentPreview = React.useCallback((subagent: SessionSubagent) => {
        readSubagentPreviewPress(subagent)?.();
    }, [readSubagentPreviewPress]);

    const { agentActivity } = params;
    const readParentRunPress = React.useCallback((runId: string) => {
        const run = agentActivity?.readExecutionRunEntry(runId);
        const subagent = run ? agentActivity?.readSubagentForEntry(run.id) : null;
        return subagent ? readSubagentPreviewPress(subagent) ?? undefined : undefined;
    }, [agentActivity, readSubagentPreviewPress]);

    const readWorkflowRunPress = React.useCallback((runId: string, title: string) => {
        if (deviceType === 'phone' || !openDetailsTab) {
            return () => router.push(createWorkflowRunRoute(runId, serverId) as never);
        }
        return () => { openDetailsTab(createWorkflowRunPeekDetailsTab({ runId, serverId, title }), { intent: 'preview' }); };
    }, [deviceType, openDetailsTab, router, serverId]);

    const readItemPress = React.useCallback((item: WorkItem): (() => void) | null => {
        const target = item.open;
        switch (target.kind) {
            case 'session':
                if (deviceType === 'phone' || !openDetailsTab) {
                    return () => router.push(buildScopedSessionRouteHref({ sessionId: target.sessionId, serverId }) as never);
                }
                return () => { openDetailsTab(createSessionPeekDetailsTab({ sessionId: target.sessionId, title: item.title }),
                    { intent: 'preview' }); };
            case 'workflow_run':
                return readWorkflowRunPress(target.runId, item.title);
            case 'action_operation':
                return () => { openActionOperationDetail(target); };
            case 'agent_activity': {
                if (target.parentRunId) return readParentRunPress(target.parentRunId) ?? null;
                const subagent = subagents.find(candidate => candidate.id === target.subagentId);
                return subagent ? readSubagentPreviewPress(subagent) : null;
            }
        }
    }, [deviceType, openDetailsTab, readSubagentPreviewPress, readParentRunPress, readWorkflowRunPress, router, serverId, subagents]);
    const canOpenItem = React.useCallback((item: WorkItem) => readItemPress(item) !== null, [readItemPress]);
    const openItem = React.useCallback((item: WorkItem) => { readItemPress(item)?.(); }, [readItemPress]);

    const showItemInTranscript = React.useCallback((item: WorkItem) => {
        const origin = resolveWorkItemContextActions(item).transcript;
        if (origin) router.push(buildScopedSessionRouteHref(origin) as never);
    }, [router]);
    return { openItem, canOpenItem, readParentRunPress, readWorkflowRunPress, showItemInTranscript, openSubagentPreview, readSubagentFullPress };
}
