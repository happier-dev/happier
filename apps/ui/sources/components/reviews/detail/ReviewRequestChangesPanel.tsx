import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { describeDiscussionAudience } from '@/components/discussions/discussionAudience';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { useTaskDiscussionCorrection, type TaskDiscussionCorrection } from '@/components/discussions/useTaskDiscussionCorrection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useOpenResource } from '@/utils/url/openResource';

type Finding = Readonly<{ title: string; summary: string }>;

/**
 * Request changes on the Review of a Task: the same box as Submit your review (lab `10`, `detail-submit`), sent to
 * the responsible person in the Task's discussion with the findings chosen in the list below.
 */
export function ReviewRequestChangesPanel({ lifetime, reviewId, roundOrdinal, task, selection, findings, onClose }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    reviewId: string;
    roundOrdinal: number;
    task: TaskResourceAddressV1;
    selection: ListMultiSelectionStore;
    findings: ReadonlyMap<string, Readonly<{ finding: Finding }>>;
    onClose: () => void;
}>): React.ReactElement {
    const { serverId, accountId } = lifetime.scope;
    const correction = useTaskDiscussionCorrection({ lifetime, task, reviewId, roundOrdinal,
        onPosted: () => { selection.exit(); onClose(); } });
    const copy = useClipboardWriteResult(lifetime.scope);
    const { openResource } = useOpenResource({ serverId, expectedAccountId: accountId });
    const { selectedKeys } = React.useSyncExternalStore(selection.subscribe, selection.getSnapshot);
    const chosen = Array.from(selectedKeys, key => findings.get(key)).flatMap(row => row ? [row.finding] : []);
    const { pullRequestUrl } = correction;
    return <ReviewRequestChangesForm correction={correction} viewerAccountId={accountId} chosen={chosen} onClose={onClose}
        onCopy={text => void copy(text).then(result => {
            if (!result.ok) alertActionExecutionFailure(result, { fallbackMessage: t('items.failedToCopyToClipboard') });
        })}
        onOpenPullRequest={pullRequestUrl ? () => {
            if (lifetime.isCurrent()) void openResource({ kind: 'pullRequest', url: pullRequestUrl,
                publishReview: { reviewId, commentIds: Array.from(selectedKeys), roundOrdinal, verdict: 'requestChanges' } });
        } : undefined} />;
}

/** The person sees the Task but may not write in its discussion. */
const READS_ONLY: ReadonlySet<string> = new Set(['discussion_publication_read_only', 'discussion_post_denied', 'discussion_access_forbidden']);

/** Why the Task or who reads its discussion couldn't be read. */
function describeReadFailure(code: string): string {
    if (code === 'task_not_found') return t('shareSheet.tasks.errors.notFound');
    if (code === 'task_subject_not_found') return t('reviewWalkthrough.detail.requestChangesOtherTask');
    if (READS_ONLY.has(code)) return t('session.collaboration.discussion.locked');
    return resolveActionExecutionErrorMessage({ code }, code.startsWith('discussion')
        ? discussionFailureLabel(code) : t('reviewWalkthrough.detail.requestChangesTaskUnread'), { safeToRetry: true });
}

export function ReviewRequestChangesForm({ correction, viewerAccountId, chosen, onClose, onCopy, onOpenPullRequest }: Readonly<{
    correction: TaskDiscussionCorrection;
    viewerAccountId: string;
    chosen: readonly Finding[];
    onClose: () => void;
    onCopy: (text: string) => void;
    onOpenPullRequest?: () => void;
}>): React.ReactElement {
    const { audience, failure, hasPendingDelivery, isSending, pendingText, readErrorCode, responsible, sender } = correction;
    const composed = [correction.text.trim(), chosen.map(finding => `- ${finding.title}: ${finding.summary}`).join('\n')].filter(Boolean).join('\n\n');
    // Words on their way stay drawn as they were written; reopened later, the saved message stands whole in the field.
    const savedWords = pendingText !== null && pendingText !== composed ? pendingText : null;
    const text = pendingText ?? composed;
    const retrying = hasPendingDelivery && !isSending;
    const sendFailure = failure?.errorCode === 'discussion_task_share_required' && responsible
        ? t('reviewWalkthrough.detail.requestChangesShareFirst', { name: responsible.name })
        : failure ? resolveActionExecutionErrorMessage(failure, discussionFailureLabel(failure.errorCode),
            { safeToRetry: true, outcomeUnknownMessage: discussionFailureLabel('outcome_unknown') })
        // Reopened later, the saved message still says why it waits.
        : retrying ? discussionFailureLabel('outcome_unknown') : null;
    const nobody = audience !== null && responsible === null;
    const askOwner = (nobody || readErrorCode?.startsWith('discussion')) && sender && sender.accountId !== viewerAccountId
        ? t('reviewWalkthrough.detail.requestChangesAsk', { name: sender.name }) : null;
    const note = nobody ? [t('reviewWalkthrough.detail.requestChangesNobody'), askOwner].filter(Boolean).join(' ')
        : askOwner ?? (audience ? describeDiscussionAudience(audience.preview, viewerAccountId, audience.cannotOpen) : null);

    return <ItemGroup title={t('reviewWalkthrough.detail.requestChanges')} testID="review-detail:task-correction"
        titleAccessory={responsible ? <Text variant="meta" numberOfLines={1} style={styles.quiet} testID="review-detail:task-correction:responsible">
            {t('reviewWalkthrough.detail.requestChangesTo', { name: responsible.name })}
        </Text> : undefined}>
        {readErrorCode && !hasPendingDelivery ? <SurfaceStateCard kind="warning" size="line" testID="review-detail:task-correction:failure"
            title={describeReadFailure(readErrorCode)}
            action={{ label: t('common.retry'), testID: 'review-detail:task-correction:retry-read', onPress: () => { void correction.retry(); } }} /> : null}
        <View style={styles.body}>
            <FieldTextInput testID="review-detail:task-correction:text" value={savedWords ?? correction.text} onChangeText={correction.setText}
                editable={!hasPendingDelivery} multiline minLines={2} growWithText
                placeholder={chosen.length > 0 ? t('reviewWalkthrough.detail.summaryPlaceholder') : undefined}
                accessibilityLabel={t('reviewWalkthrough.detail.requestChanges')} error={sendFailure} />
            {savedWords === null && chosen.length > 0 ? <View style={styles.findings}>
                {chosen.map((finding, index) => <View key={index} style={styles.finding}>
                    <Text variant="body" style={[styles.number, styles.quiet]}>{`${index + 1}.`}</Text>
                    <View style={styles.words}>
                        <Text variant="body">{finding.title}</Text>
                        <Text variant="meta" numberOfLines={2} style={styles.quiet}>{finding.summary}</Text>
                    </View>
                </View>)}
            </View> : null}
            <View style={styles.foot}>
                <View style={styles.note}>
                    <Text variant="meta" style={styles.quiet} testID="review-detail:task-correction:audience">{note}</Text>
                    {onOpenPullRequest ? <Text variant="meta" style={styles.quiet} testID="review-detail:task-correction:pull-request-audience">
                        {t('reviewWalkthrough.detail.requestChangesPullRequestReaders')}
                    </Text> : null}
                </View>
                <View style={styles.buttons}>
                    {onOpenPullRequest ? <RoundButton size="small" display="inverted" testID="review-detail:task-correction:pull-request"
                        title={t('sessionsList.library.pullRequest')} onPress={onOpenPullRequest} /> : null}
                    <RoundButton size="small" display="inverted" testID="review-detail:task-correction:copy" title={t('common.copy')}
                        disabled={!text} onPress={() => onCopy(text)} />
                    <RoundButton size="small" display="inverted" title={t('common.cancel')} onPress={onClose} />
                    <RoundButton size="small" testID="review-detail:task-correction:send" title={retrying ? t('common.retry') : t('common.send')}
                        disabled={isSending || (!hasPendingDelivery && (!correction.canPost || !text))} loading={isSending}
                        onPress={() => void (hasPendingDelivery ? correction.retry() : correction.send(text))} />
                </View>
            </View>
        </View>
    </ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    body: { padding: theme.space.s16, gap: theme.space.s12 },
    findings: { gap: theme.space.s8 },
    finding: { flexDirection: 'row', gap: theme.space.s6 },
    number: { minWidth: 16, fontVariant: ['tabular-nums'] },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    // The line keeps its height while the readers are looked up, so nothing below it moves.
    note: { flexGrow: 1, flexShrink: 1, flexBasis: 240, minHeight: 18 },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', marginLeft: 'auto', gap: theme.space.s8 },
}));
