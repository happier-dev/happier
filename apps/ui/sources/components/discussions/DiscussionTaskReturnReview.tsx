import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { type DiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { SURFACE_CARD_RADIUS_PX } from '@/components/ui/cards/surfaceCardMetrics';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { describeDiscussionAudience, useDiscussionReviewedAudience } from './discussionAudience';
import { ParticipantAgentMark } from './DiscussionParticipantsPopover';
import { DiscussionTaskEyebrow, DiscussionTaskResultWords } from './DiscussionTaskResult';
import { useDiscussionTitles, useHomeDiscussionRepository } from './useDiscussionTitles';

const DRAFT_LINES = 6;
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

type ReviewProps = Readonly<{ testID: string; draft: DiscussionDraftApproval; review: DiscussionTaskReturnReviewState }>;

/** On the request's page: the result as it would be posted, and under it where it goes and who can read it. */
export function DiscussionTaskReturnReview(props: ReviewProps) {
    return <View style={styles.review}>
        <DraftResult testID={props.testID} draft={props.draft} />
        <DiscussionTaskReturnFacts testID={props.testID} review={props.review} />
    </View>;
}

/** In the thread: what an agent's Task brought back, still a private draft that only this person sees. */
export function DiscussionTaskReturnDraft(props: ReviewProps & Readonly<{
    cardTestID: string;
    serverId: string;
    agent: Readonly<{ id: string | null; machineId: string | null; name: string }>;
    /** What the thread insets its text by: the frame starts at the faces. */
    outset: number;
    footer: (facts: React.ReactElement) => React.ReactElement;
}>) {
    const { agent, testID } = props;
    return <View testID={props.cardTestID} style={[styles.frame, { marginLeft: -props.outset }]}>
        <View style={styles.head}>
            <ParticipantAgentMark agentId={agent.id} machineId={agent.machineId} serverId={props.serverId} size={ICON_SIZE.md} />
            <Text variant="label" emphasis="semiBold" numberOfLines={1} style={styles.name}>{agent.name}</Text>
            <StatusPill variant="neutral" hideDot labelVariant="phrase" label={t('session.collaboration.discussion.work.draft')} />
        </View>
        <SurfaceCard style={styles.result}><DraftResult testID={testID} draft={props.draft} /></SurfaceCard>
        {props.footer(<DiscussionTaskReturnFacts testID={testID} review={props.review} />)}
    </View>;
}

function DraftResult(props: Readonly<{ testID: string; draft: DiscussionDraftApproval }>) {
    const { draft, testID } = props;
    return <>
        {draft.returnedTask ? <DiscussionTaskEyebrow testID={`${testID}-task`} title={draft.returnedTask.title} /> : null}
        {draft.answer ? <DiscussionTaskResultWords testID={testID} words={draft.answer} lines={DRAFT_LINES} /> : null}
    </>;
}

function DiscussionTaskReturnFacts(props: Readonly<{ testID: string; review: DiscussionTaskReturnReviewState }>) {
    const { review, testID } = props;
    return <View style={styles.facts}>
            <Fact testID={`${testID}-private`} icon="lock" text={t('session.collaboration.discussion.draftReview.onlyYou')} />
            <Fact testID={`${testID}-destination`} icon="chats-circle" text={review.discussionTitle} />
            {review.readers ? <Fact testID={`${testID}-readers`} icon="eye"
                text={review.homeReadable ? `${review.readers} · ${t('session.collaboration.discussion.reviewedAudience.homeReadable')}` : review.readers} />
                : review.loading ? <Fact testID={`${testID}-readers`} icon="eye" text={t('common.loading')} />
                    : <View style={styles.unavailable}>
                        <Fact testID={`${testID}-readers`} icon="eye" text={t('session.collaboration.discussion.reviewedAudience.unavailable')} />
                        <TextLinkButton testID={`${testID}-readers-retry`} size="meta" label={t('common.retry')} onPress={review.retry} />
                    </View>}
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
    facts: { gap: theme.space.s4, flexShrink: 1 },
    frame: { gap: theme.space.s10, padding: theme.space.s12, borderRadius: SURFACE_CARD_RADIUS_PX + theme.space.s4,
        borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.inset },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    name: { flexShrink: 1 },
    result: { gap: theme.space.s8 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    factText: { flexShrink: 1, color: theme.colors.text.secondary },
    unavailable: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));
