import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { SessionStatusLabelKeyV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { LocalActivityItemForm } from '@happier-dev/protocol/activity/live/remoteUpdates';

export type ActivitySurfaceSessionViewModel = Pick<LocalActivityItemForm, 'executionRun'> & Readonly<{
    serverId: string | null;
    serverUrl?: string | null;
    serverName?: string | null;
    sessionId: string;
    contextLine?: string | null;
    title: string;
    subtitle: string | null;
    previewText: string | null;
    statusText: string | null;
    statusLabelKey?: SessionStatusLabelKeyV1;
    attentionState: SessionActivityAttention['attentionState'];
    route: string;
    target: string;
    defaultTarget: string;
    activityName?: string | null;
    activityInstanceKey?: string | null;
    canExecuteDirectActions?: boolean;
    updatedAt: number;
    isPrimary: boolean;
}>;

export type ActivitySurfaceCountsViewModel = Readonly<{
    attentionCount: number;
    runningCount: number;
    permissionCount: number;
}>;
