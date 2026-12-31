import * as React from 'react';
import { View } from 'react-native';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { describeDiscussionAudience } from '@/components/discussions/discussionAudience';
import { useTaskDiscussionCorrection } from '@/components/discussions/useTaskDiscussionCorrection';
import { describePieceRefusal } from '@/components/sessions/work/editOwnTask';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useOpenResource } from '@/utils/url/openResource';

type Finding = Readonly<{ finding: Readonly<{ title: string; summary: string }> }>;

export function ReviewRequestChangesPanel({ lifetime, reviewId, task, selection, findings, onClose }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    reviewId: string;
    task: TaskResourceAddressV1;
    selection: ListMultiSelectionStore;
    findings: ReadonlyMap<string, Finding>;
    onClose: () => void;
}>): React.ReactElement {
    const { serverId, accountId } = lifetime.scope;
    const correction = useTaskDiscussionCorrection({ lifetime, task, onPosted: onClose, reviewId });
    const copy = useClipboardWriteResult(lifetime.scope);
    const { openResource } = useOpenResource({ serverId, expectedAccountId: accountId });
    const { selectedKeys } = React.useSyncExternalStore(selection.subscribe, selection.getSnapshot);
    const chosen = Array.from(selectedKeys, key => findings.get(key)).flatMap(row => row ? [row.finding] : []);
    const excerpts = chosen.map(finding => `- ${finding.title}: ${finding.summary}`).join('\n');
    const text = correction.pendingText ?? [correction.text.trim(), excerpts].filter(Boolean).join('\n\n');
    const pullRequestUrl = correction.pullRequestUrl;
    const reason = correction.errorCode?.startsWith('task_') ? describePieceRefusal(correction.errorCode)
        : correction.errorCode ? resolveActionExecutionFailureMessage({ ok: false, errorCode: correction.errorCode }, t('common.requestFailed'), { safeToRetry: true }) : null;

    return <ItemGroup title={t('reviewWalkthrough.detail.requestChanges')} testID="review-detail:task-correction">
        {pullRequestUrl ? <RoundButton size="small" display="secondary"
            testID="review-detail:task-correction:pull-request" title={t('sessionsList.library.pullRequest')}
            onPress={() => { if (lifetime.isCurrent()) void openResource({ kind: 'pullRequest', url: pullRequestUrl,
                publishReview: { reviewId, commentIds: Array.from(selectedKeys) } }); }} /> : null}
        <Text>{t('session.collaboration.discussion.title')}</Text>
        {correction.audience ? <Text testID="review-detail:task-correction:audience">
            {describeDiscussionAudience(correction.audience.preview, accountId, correction.audience.cannotOpen)}
        </Text> : null}
        {correction.responsible ? <Text testID="review-detail:task-correction:responsible">@{correction.responsible.name}</Text> : null}
        {!correction.canPost && correction.sender ? <Text testID="review-detail:task-correction:sender">
            {t('teams.role.owner')}: {correction.sender.name}
        </Text> : null}
        <FieldTextInput value={correction.pendingText ?? correction.text} onChangeText={correction.setText}
            editable={!correction.hasPendingDelivery} multiline
            accessibilityLabel={t('reviewWalkthrough.detail.requestChanges')} testID="review-detail:task-correction:text" />
        {!correction.hasPendingDelivery && excerpts ? <Text selectable>{excerpts}</Text> : null}
        {reason ? <Text accessibilityLiveRegion="polite" testID="review-detail:task-correction:failure">{reason}</Text> : null}
        {reason && !correction.hasPendingDelivery ? <RoundButton size="small" display="secondary"
            testID="review-detail:task-correction:retry-read" title={t('common.retry')} onPress={correction.retryRead} /> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            <RoundButton size="small" display="secondary" title={t('common.cancel')} onPress={onClose} />
            <RoundButton size="small" display="secondary" title={t('common.copy')} testID="review-detail:task-correction:copy"
                disabled={!text} onPress={() => void copy(text).then(result => {
                    if (!result.ok) alertActionExecutionFailure(result, { fallbackMessage: t('items.failedToCopyToClipboard') });
                })} />
            <RoundButton size="small" testID="review-detail:task-correction:send"
                title={correction.hasPendingDelivery ? t('common.retry') : t('common.send')}
                disabled={!correction.hasPendingDelivery && (!correction.canPost || !text)} loading={correction.isSending}
                onPress={() => void (correction.hasPendingDelivery ? correction.retry() : correction.send(text))} />
        </View>
    </ItemGroup>;
}
