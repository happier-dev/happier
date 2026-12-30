import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import { useDiscussionTitleReadings } from '@/components/discussions/useDiscussionTitles';
import { useTranscriptSessionReferenceIdentities } from '@/components/sessions/transcript/references/useTranscriptSessionIdentity';
import type { PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from './workflowEditorDraftStore';

const NO_IDS: readonly string[] = [];

/**
 * "From Release 3.0": the Session or Discussion a workflow was made from, as a header fact that opens it. A Session
 * this person can't open is named without a link; one that is gone, or a Discussion they can't read, says nothing.
 * The source lives in the workflow's own Home, so its address is that Home's here.
 */
export function useWorkflowOriginFact(draftStore: WorkflowEditorDraftStore, serverId: string | null): readonly PageHeaderMetaFact[] | undefined {
    const router = useRouter();
    const sessionId = useWorkflowEditorSelector(draftStore, draft => draft?.sessionCaptureProvenance?.session.sessionId ?? '');
    const discussionId = useWorkflowEditorSelector(draftStore, draft => draft?.captureProvenance?.discussion.discussionId ?? '');
    const session = useHydrateSession(serverId === null ? '' : sessionId, 'workflows.editor.origin',
        { ...(serverId === null ? {} : { serverId }), hydrateMessages: false });
    const sessionIds = React.useMemo(() => sessionId ? [sessionId] : NO_IDS, [sessionId]);
    const identity = useTranscriptSessionReferenceIdentities(sessionIds, serverId)[0];
    const discussionIds = React.useMemo(() => discussionId ? [discussionId] : NO_IDS, [discussionId]);
    const address = React.useMemo(() => serverId === null ? null : { serverId }, [serverId]);
    const discussions = useDiscussionTitleReadings({ address, discussionIds });
    const discussionTitle = discussions.titles.get(discussionId);
    const discussionPending = discussions.resolving.has(discussionId);
    const sessionTitle = identity?.title ?? null;
    const sessionState = identity?.deleted === true || session.kind === 'missing' && session.cause === 'not_found' ? 'gone'
        : session.kind === 'loading' && sessionTitle === null ? 'pending'
            : session.kind === 'available' ? 'open' : 'closed';

    return React.useMemo(() => {
        if (serverId === null || !sessionId && !discussionId) return undefined;
        const fact = { key: 'origin', testID: 'workflow-editor-origin', icon: sessionId ? 'chat-circle' as const : 'chats-circle' as const,
            text: sessionId ? sessionTitle === null ? t('workflows.run.origin.fromSession') : t('workflows.start.capture.subtitle', { title: sessionTitle })
                : t('workflows.start.capture.subtitle', { title: discussionTitle ?? '' }) };
        if (sessionId ? sessionState === 'gone' : discussionTitle === undefined && !discussionPending) return undefined;
        if (sessionId ? sessionState === 'pending' : discussionTitle === undefined) return [{ ...fact, text: t('workflows.run.origin.fromSession'), pending: true }];
        if (sessionId && sessionState === 'closed') return [fact];
        return [{ ...fact, accessibilityLabel: fact.text, onPress: () => router.push(sessionId
            ? buildScopedSessionRouteHref({ sessionId, serverId }) as never
            : buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId }, discussionId } }) as never) }];
    }, [discussionId, discussionPending, discussionTitle, router, serverId, sessionId, sessionState, sessionTitle]);
}
