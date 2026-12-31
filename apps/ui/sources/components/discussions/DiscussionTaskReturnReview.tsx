import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { type DiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { ResultRow, ResultSheet } from '@/components/results/ReturnedResults';
import { createTaskReturnEditionApproval } from '@/sync/ops/discussions/returnTaskEdition';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { EditionReadersWithoutKeyError } from '@/sync/ops/discussions/taskReturnEditionShareError';
import { t } from '@/text';
import { describeDiscussionAudience, describeUnableReasons, useDiscussionReviewedAudience } from './discussionAudience';
import { ParticipantAgentMark } from './DiscussionParticipantsPopover';
import { DiscussionDraftFrame } from './DiscussionDraftFrame';
import { DiscussionTaskEyebrow, DiscussionTaskResultWords } from './DiscussionTaskResult';
import { describeCopyClosedTo, useCopyReaders } from './useCopyReaders';
import { useDiscussionTitles, useHomeDiscussionRepository } from './useDiscussionTitles';

const DRAFT_LINES = 6;
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_OMISSIONS: ReadonlySet<string> = new Set();

/**
 * What has to be in view before a Task's result is posted: where it goes and who can read it there. Post carries the
 * readers that were shown, so the Home refuses it when there are more by then. Null for every other draft.
 */
export function useDiscussionTaskReturnReview(draft: DiscussionDraftApproval | null, serverId: string | null) {
    const discussionId = draft?.returnedTask ? draft.discussionId : null;
    const address = React.useMemo(() => discussionId && serverId ? { serverId } : null, [discussionId, serverId]);
    const { repository, supportResolving, accountId, scope } = useHomeDiscussionRepository(address);
    const discussionIds = React.useMemo(() => discussionId ? [discussionId] : NO_IDS, [discussionId]);
    const title = useDiscussionTitles({ address, discussionIds }).get(discussionId ?? '') ?? null;
    const readAudience = React.useCallback((signal?: AbortSignal) => repository && discussionId
        ? repository.participants(discussionId, signal, true) : Promise.resolve(null), [discussionId, repository]);
    const localId = draft?.returnLocalId ?? null;
    const subject = repository && scope && discussionId ? JSON.stringify([scope.serverId, scope.accountId, discussionId, localId]) : null;
    const { audience, retry } = useDiscussionReviewedAudience({ subject, readAudience });
    const { closedTo, unsaid } = useCopyReaders(scope, audience);
    const prepareEditions = React.useMemo(() => subject && scope ? createTaskReturnEditionApproval(scope) : null, [subject, scope]);
    const [selection, setSelection] = React.useState<{ subject: string; omitted: ReadonlySet<string> } | null>(null);
    const omitted = selection && selection.subject === subject ? selection.omitted : NO_OMISSIONS;
    const toggleEdition = React.useCallback((id: string) => {
        if (!subject) return;
        setSelection(previous => {
            const next = new Set(previous?.subject === subject ? previous.omitted : NO_OMISSIONS);
            if (!next.delete(id)) next.add(id);
            return { subject, omitted: next };
        });
    }, [subject]);
    const editions = draft?.returnedEditions;
    return React.useMemo(() => discussionId === null ? null : {
        discussionTitle: title ?? t('session.collaboration.discussion.encryptedTitle'),
        readers: audience.status === 'ready' && accountId ? describeDiscussionAudience(audience.preview, accountId, audience.cannotOpen) : null,
        homeReadable: audience.status === 'ready' && audience.preview.homeReadable,
        // Named before the answer, so one reader who holds no key yet doesn't keep the result from the others.
        unable: audience.status === 'ready' && audience.cannotOpen.length > 0 ? { reasons: describeUnableReasons(audience.cannotOpen) } : null,
        copyClosedTo: editions?.some(edition => !omitted.has(edition.copyId)) ? describeCopyClosedTo(unsaid) : null,
        draftUnavailable: editions === null,
        loading: audience.status === 'loading' || !repository && supportResolving,
        prepareApprove: audience.status !== 'ready' || !editions ? null
            : editions.every(edition => omitted.has(edition.copyId)) ? async () => ({ narrowedInput: {
                reviewedAudience: audience.receipt, ...(omitted.size ? { omittedEditionIds: [...omitted] } : {}) } })
            : repository && prepareEditions ? () => prepareEditions({
                shown: audience.roster, reviewedAudience: audience.receipt, editions, omitted, closedTo,
                readCurrent: () => repository.participants(discussionId, undefined, true, audience.receipt),
            }).catch((error: unknown) => {
                // Somebody's key went since: the review names them before the next answer.
                if (error instanceof EditionReadersWithoutKeyError) retry();
                throw error;
            }) : null,
        omitted, toggleEdition, retry,
    }, [accountId, audience, closedTo, discussionId, editions, omitted, prepareEditions, repository, retry, supportResolving, title, toggleEdition, unsaid]);
}

export type DiscussionTaskReturnReviewState = NonNullable<ReturnType<typeof useDiscussionTaskReturnReview>>;

type ReviewProps = Readonly<{ testID: string; draft: DiscussionDraftApproval; review: DiscussionTaskReturnReviewState }>;

/** On the request's page: the result as it would be posted, and under it where it goes and who can read it. */
export function DiscussionTaskReturnReview(props: ReviewProps) {
    return <View style={styles.review}>
        <DraftResult {...props} />
        <DiscussionTaskReturnFacts testID={props.testID} review={props.review} />
    </View>;
}

/** In the thread: what an agent's Task brought back, still a private draft that only this person sees. */
export function DiscussionTaskReturnDraft(props: ReviewProps & Readonly<{
    cardTestID: string;
    serverId: string;
    agent: Readonly<{ id: string | null; machineId: string | null; name: string }>;
    outset?: number;
    /** The Home refused to post because other people can read it by now: they are named before the next answer. */
    readersChanged: boolean;
    footer: (facts: React.ReactElement) => React.ReactElement;
}>) {
    const { agent, testID } = props;
    return <DiscussionDraftFrame testID={props.cardTestID} outset={props.outset} head={<>
            <ParticipantAgentMark agentId={agent.id} machineId={agent.machineId} serverId={props.serverId} size={ICON_SIZE.md} />
            <Text variant="label" emphasis="semiBold" numberOfLines={1} style={styles.name}>{agent.name}</Text>
            <StatusPill variant="neutral" hideDot labelVariant="phrase" label={t('session.collaboration.discussion.work.draft')} />
        </>}>
        <SurfaceCard style={styles.result}><DraftResult testID={testID} draft={props.draft} review={props.review} /></SurfaceCard>
        {props.footer(<DiscussionTaskReturnFacts testID={testID} review={props.review} inThread={{ readersChanged: props.readersChanged }} />)}
    </DiscussionDraftFrame>;
}

function DraftResult({ draft, review, testID }: ReviewProps) {
    return <>
        {draft.returnedTask ? <DiscussionTaskEyebrow testID={`${testID}-task`} title={draft.returnedTask.title} /> : null}
        {draft.answer ? <DiscussionTaskResultWords testID={testID} words={draft.answer} lines={DRAFT_LINES} /> : null}
        {draft.returnedEditions?.length ? <ResultSheet>{draft.returnedEditions.map((edition, index) => {
            const editionId = `${testID}-edition-${edition.copyId}`;
            return <ResultRow key={edition.copyId} testID={editionId} icon="file-text"
                title={edition.title || t('artifacts.untitled')} divided={index > 0}
                // A link stands at the top of its box; the box stands in the middle of the row.
                trailing={<View><TextLinkButton testID={`${editionId}-omit`} size="meta"
                    label={t(review.omitted.has(edition.copyId) ? 'common.undo' : 'common.remove')}
                    onPress={() => review.toggleEdition(edition.copyId)} /></View>} />;
        })}</ResultSheet> : null}
    </>;
}

/** In the thread the header already says where this is and who reads it, so only what it doesn't say joins the first line. */
function DiscussionTaskReturnFacts(props: Readonly<{ testID: string; review: DiscussionTaskReturnReviewState; inThread?: Readonly<{ readersChanged: boolean }> }>) {
    const { review, testID, inThread } = props;
    const unavailable = !review.readers && !review.loading;
    const showsReaders = !inThread || inThread.readersChanged || review.homeReadable || review.unable !== null || unavailable;
    return <View style={styles.facts}>
            <Fact testID={`${testID}-private`} icon="lock" text={t('session.collaboration.discussion.draftReview.onlyYou')} />
            {inThread ? null : <Fact testID={`${testID}-destination`} icon="chats-circle" text={review.discussionTitle} />}
            {!showsReaders ? null : review.readers ? <Fact testID={`${testID}-readers`} icon="eye"
                text={review.homeReadable ? `${review.readers} · ${t('session.collaboration.discussion.reviewedAudience.homeReadable')}` : review.readers} />
                : review.loading ? <Fact testID={`${testID}-readers`} icon="eye" text={t('common.loading')} />
                    : <View style={styles.unavailable}>
                        <Fact testID={`${testID}-readers`} icon="eye" text={t('session.collaboration.discussion.reviewedAudience.unavailable')} />
                        <TextLinkButton testID={`${testID}-readers-retry`} size="meta" label={t('common.retry')} onPress={review.retry} />
                    </View>}
            {review.unable?.reasons ? <Fact testID={`${testID}-unable`} icon="lock" text={review.unable.reasons} /> : null}
            {review.copyClosedTo ? <Fact testID={`${testID}-closed-to`} icon="lock" text={review.copyClosedTo} /> : null}
            {review.draftUnavailable ? <Fact testID={`${testID}-draft-unavailable`} icon="warning-circle"
                text={t('approvals.cannotRun')} /> : null}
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
    name: { flexShrink: 1 },
    result: { gap: theme.space.s8 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    factText: { flexShrink: 1, color: theme.colors.text.secondary },
    unavailable: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));
