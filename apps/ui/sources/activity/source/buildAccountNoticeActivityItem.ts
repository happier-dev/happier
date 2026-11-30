import { projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readSessionAwarenessPresentationRankV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { REVIEW_TRIAGE_SOURCE_V1 } from '@happier-dev/triage-protocol';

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
    if (source.kind !== 'plugin' || source.pluginId !== REVIEW_TRIAGE_SOURCE_V1.pluginId) return null;

    const focus = { kind: 'notice', id: artifact.id, serverId: scope.serverId } as const;
    const pageRoute = resolveInboxItemPageRoute(focus, { notice: header });
    const row = projectAccountNoticeInboxItemV1({ artifactId: artifact.id, serverId: scope.serverId,
        createdAt: artifact.createdAt, header, pageRoute, nowMs });
    if (!row) return null;

    const needsYou = row.view === 'needs_you' && (row.type === 'decision' || header.reviewAttention?.requestedVerdict === true);
    const attentionState = needsYou ? 'action_required' : 'ready';
    const sourceKey = JSON.stringify(['account_notice', source.pluginId, source.itemId]);
    const activity = header.noticeActivity;
    const review = activity?.kind === 'review' ? {
        verdictOwed: activity.verdictOwed, findingsBySeverity: activity.findingsBySeverity, blockingCount: activity.blockingCount,
    } : header.reviewAttention ? { verdictOwed: header.reviewAttention.requestedVerdict } : undefined;
    const triage = activity?.kind === 'triage' ? {
        sourceLabel: activity.sourceLabel, outstandingCount: activity.outstandingCount, blockingCount: activity.blockingCount,
    } : undefined;
    return {
        // A requested Review verdict is a Review; every other Triage notice is a Triage entry.
        kind: 'item', glyph: review ? 'review' : 'triage', scope, subject: { kind: 'account_notice', artifactId: artifact.id, pluginId: source.pluginId, itemId: source.itemId },
        ...(review && { review }), ...(triage && { triage }),
        sourceKey, occurrenceKey: artifact.id, activityInstanceKey: activityItemInstanceKey(scope, sourceKey),
        meaningfulActivityAt: artifact.updatedAt, active: true, hasAttention: needsYou,
        sinceMs: row.createdAt,
        attentionState, priority: readSessionAwarenessPresentationRankV1(attentionState),
        workStatus: { state: row.type, bucket: needsYou ? 'needs_you' : 'idle', tone: needsYou ? 'attention' : 'neutral',
            glyph: needsYou ? 'attention' : 'waiting',
            word: needsYou ? t('reviewWalkthrough.collection.needsYourDecision') : t('inbox.updates'),
            attentionType: needsYou ? 'decision' : 'update' },
        title: row.title,
        subtitle: header.reviewAttention?.requestedVerdict ? t('reviewWalkthrough.detail.requestedFromYou') : null,
        openTarget: row.focus, openRoute: row.pageRoute, template: needsYou ? 'needs_you' : 'status',
    };
}
