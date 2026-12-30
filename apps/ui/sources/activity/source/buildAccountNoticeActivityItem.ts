import { projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readSessionAwarenessPresentationRankV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { REVIEW_TRIAGE_SOURCE_V1 } from '@happier-dev/triage-protocol';

import { taskAskNoticeTitle } from '@/components/inbox/taskAskNoticeTitle';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { ActivityAttentionItem } from '../attention/activityAttentionTypes';
import { activityItemInstanceKey } from './activityItemInstanceKey';

export function buildAccountNoticeActivityItem(
    { artifact, header }: AccountNoticeArtifact,
    scope: ServerAccountScope,
    nowMs: number,
): ActivityAttentionItem | null {
    const source = header.source;
    // Review's publication has the same Triage notice identity as other Triage items.
    if (source.kind === 'plugin' ? source.pluginId !== REVIEW_TRIAGE_SOURCE_V1.pluginId : source.topic !== 'task_ask') return null;
    const activity = header.noticeActivity;
    const review: ActivityAttentionItem['review'] = activity?.kind === 'review' ? {
        verdictOwed: activity.verdictOwed, findingsBySeverity: activity.findingsBySeverity, blockingCount: activity.blockingCount,
        ...(activity.result && { result: activity.result }),
    } : header.reviewAttention ? { verdictOwed: header.reviewAttention.requestedVerdict } : undefined;
    const hasReviewResult = review?.result !== undefined;

    const focus = { kind: 'notice', id: artifact.id, serverId: scope.serverId } as const;
    const pageRoute = resolveInboxItemPageRoute(focus, { notice: header });
    const row = projectAccountNoticeInboxItemV1({ artifactId: artifact.id, serverId: scope.serverId,
        createdAt: artifact.createdAt, header, pageRoute, nowMs });
    if (!row && !(header.status === 'open' && header.resolved && hasReviewResult)) return null;

    const needsYou = row?.view === 'needs_you' && (row.type === 'decision' || review?.verdictOwed === true);
    const attentionState = needsYou ? 'action_required' : 'ready';
    const subject = source.kind === 'plugin'
        ? { kind: 'account_notice' as const, artifactId: artifact.id, pluginId: source.pluginId, itemId: source.itemId }
        : { kind: 'account_notice' as const, artifactId: artifact.id, itemId: artifact.id };
    const sourceKey = JSON.stringify(['account_notice', subject.pluginId ?? null, subject.itemId]);
    const { kind: _kind, ...triage } = activity?.kind === 'triage' ? activity : { kind: undefined };
    return {
        // Review and Triage share notice custody and keep their own presentation.
        kind: 'item', glyph: review ? 'review' : 'triage', scope, subject,
        ...(review && { review }), ...(activity?.kind === 'triage' && { triage }),
        sourceKey, occurrenceKey: artifact.id, activityInstanceKey: activityItemInstanceKey(scope, sourceKey),
        meaningfulActivityAt: artifact.updatedAt, active: true, hasAttention: needsYou,
        sinceMs: artifact.createdAt,
        attentionState, priority: readSessionAwarenessPresentationRankV1(attentionState),
        workStatus: { state: header.type, bucket: needsYou ? 'needs_you' : hasReviewResult ? 'finished' : 'idle',
            tone: needsYou ? 'attention' : 'neutral',
            glyph: needsYou ? 'attention' : hasReviewResult ? 'check' : 'waiting',
            word: needsYou ? t('reviewWalkthrough.collection.needsYourDecision')
                : hasReviewResult ? t('workStatus.buckets.finished') : t('inbox.updates'),
            attentionType: needsYou ? 'decision' : 'update' },
        title: row?.taskAsk ? taskAskNoticeTitle(row.taskAsk) : header.title,
        subtitle: header.reviewAttention?.requestedVerdict ? t('reviewWalkthrough.detail.requestedFromYou') : null,
        openTarget: focus, openRoute: pageRoute, template: needsYou ? 'needs_you' : 'status',
    };
}
