import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DiscussionDraftAnswer, type DiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { describeDiscussionAudience, useDiscussionReviewedAudience } from './discussionAudience';
import { DiscussionTaskEyebrow } from './DiscussionTaskResult';
import { useDiscussionTitles, useHomeDiscussionRepository } from './useDiscussionTitles';

const NO_IDS: readonly string[] = Object.freeze([]);

/**
 * What has to be in view before a Task's result is posted: where it goes and who can read it there. Post carries the
 * readers that were shown, so the Home refuses it when there are more by then. Null for every other draft.
 */
export function useDiscussionTaskReturnReview(draft: DiscussionDraftApproval | null, serverId: string | null) {
    const discussionId = draft?.returnedTask ? draft.discussionId : null;
    const address = React.useMemo(() => discussionId && serverId ? { serverId } : null, [discussionId, serverId]);
    const { repository, supportResolving, accountId } = useHomeDiscussionRepository(address);
    const discussionIds = React.useMemo(() => discussionId ? [discussionId] : NO_IDS, [discussionId]);
    const title = useDiscussionTitles({ address, discussionIds }).get(discussionId ?? '') ?? null;
    const readAudience = React.useCallback((signal?: AbortSignal) => repository && discussionId
        ? repository.participants(discussionId, signal, true) : Promise.resolve(null), [discussionId, repository]);
    const { audience, retry } = useDiscussionReviewedAudience({ subject: repository ? discussionId : null, readAudience });
    return React.useMemo(() => discussionId === null ? null : {
        discussionTitle: title ?? t('session.collaboration.discussion.encryptedTitle'),
        readers: audience.status === 'ready' && accountId ? describeDiscussionAudience(audience.preview, accountId) : null,
        homeReadable: audience.status === 'ready' && audience.preview.homeReadable,
        loading: audience.status === 'loading' || !repository && supportResolving,
        approveOptions: audience.status === 'ready' ? { narrowedInput: { reviewedAudience: audience.receipt } } : null,
        retry,
    }, [accountId, audience, discussionId, repository, retry, supportResolving, title]);
}

export type DiscussionTaskReturnReviewState = NonNullable<ReturnType<typeof useDiscussionTaskReturnReview>>;

/** The result as it would be posted, and under it where it goes and who can read it. */
export function DiscussionTaskReturnReview(props: Readonly<{ testID: string; draft: DiscussionDraftApproval; review: DiscussionTaskReturnReviewState }>) {
    const { draft, review, testID } = props;
    return <View style={styles.review}>
        {draft.returnedTask ? <DiscussionTaskEyebrow testID={`${testID}-task`} title={draft.returnedTask.title} /> : null}
        {draft.answer ? <DiscussionDraftAnswer testID={testID} answer={draft.answer} /> : null}
        <View style={styles.facts}>
            <Fact testID={`${testID}-destination`} icon="chats-circle" text={review.discussionTitle} />
            {review.readers ? <Fact testID={`${testID}-readers`} icon="eye"
                text={review.homeReadable ? `${review.readers} · ${t('session.collaboration.discussion.reviewedAudience.homeReadable')}` : review.readers} />
                : review.loading ? <Fact testID={`${testID}-readers`} icon="eye" text={t('common.loading')} />
                    : <View style={styles.unavailable}>
                        <Fact testID={`${testID}-readers`} icon="eye" text={t('session.collaboration.discussion.reviewedAudience.unavailable')} />
                        <TextLinkButton testID={`${testID}-readers-retry`} size="meta" label={t('common.retry')} onPress={review.retry} />
                    </View>}
        </View>
    </View>;
}

function Fact(props: Readonly<{ testID: string; icon: IconName; text: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.fact}>
        <Icon name={props.icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text testID={props.testID} variant="meta" accessibilityLiveRegion="polite" style={styles.factText}>{props.text}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    review: { gap: theme.space.s8 },
    facts: { gap: theme.space.s4, paddingBottom: theme.space.s8 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    factText: { flexShrink: 1, color: theme.colors.text.secondary },
    unavailable: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));
