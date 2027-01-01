import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { type DiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { ResultRow, ResultSheet } from '@/components/results/ReturnedResults';
import { readApprovalDecisionFailure } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import { createTaskReturnEditionApproval, type TaskReturnEdition } from '@/sync/ops/discussions/returnTaskEdition';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { EditionReadersWithoutKeyError } from '@/sync/ops/discussions/taskReturnEditionShareError';
import { t } from '@/text';
import { describeDiscussionAudience, useDiscussionReviewedAudience } from './discussionAudience';
import { ParticipantAgentMark } from './DiscussionParticipantsPopover';
import { DiscussionDraftFrame } from './DiscussionDraftFrame';
import { DiscussionTaskEyebrow, DiscussionTaskResultWords } from './DiscussionTaskResult';
import { describeCopyClosedTo, useCopyReaders } from './useCopyReaders';
import { useDiscussionTitles, useHomeDiscussionRepository } from './useDiscussionTitles';

const DRAFT_LINES = 6;
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_OMISSIONS: ReadonlySet<string> = new Set();

/** The copies this request's answers opened to the readers, by copy id, and whether its last answer was refused. */
type OpenedCopies = Readonly<{
    requestId: string;
    refused: boolean;
    copies: ReadonlyMap<string, Readonly<{ title: string; opened: true | 'perhaps' }>>;
}>;

/**
 * What has to be in view before a Task's result is posted: where it goes and who can read it there. Post carries the
 * readers that were shown, so the Home refuses it when there are more by then. No review for every other draft.
 * The copies open before the post goes out and stay open when it is refused, also once the request is settled:
 * `copiesOpen` says so until the next answer.
 */
export function useDiscussionTaskReturnReview(draft: DiscussionDraftApproval | null, serverId: string | null, requestId: string) {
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
    const [openedCopies, setOpenedCopies] = React.useState<OpenedCopies | null>(null);
    const setRefused = React.useCallback((refused: boolean) => setOpenedCopies(previous =>
        previous?.requestId === requestId ? { ...previous, refused } : previous), [requestId]);
    const onOpened = React.useCallback((opened: true | 'perhaps', { copyId, title: copyTitle }: TaskReturnEdition) => setOpenedCopies(previous => {
        const copies = new Map(previous?.requestId === requestId ? previous.copies : undefined);
        copies.set(copyId, { title: copyTitle, opened: copies.get(copyId)?.opened === true ? true : opened });
        return { requestId, refused: false, copies };
    }), [requestId]);
    /** An answer didn't get through: what it left open is said, and new readers are shown before the next one. */
    const refused = React.useCallback((error: unknown) => {
        setRefused(true);
        if (readApprovalDecisionFailure(error)?.errorCode === 'discussion_audience_changed') retry();
    }, [retry, setRefused]);
    const editions = draft?.returnedEditions;
    const discussionTitle = title ?? t('session.collaboration.discussion.encryptedTitle');
    const copiesOpen = openedCopies?.requestId === requestId && openedCopies.refused
        ? describeOpenedCopies(openedCopies.copies, discussionTitle) : null;
    const review = React.useMemo(() => discussionId === null ? null : {
        discussionTitle,
        readers: audience.status === 'ready' && accountId ? describeDiscussionAudience(audience.preview, accountId, audience.cannotOpen) : null,
        homeReadable: audience.status === 'ready' && audience.preview.homeReadable,
        // Named before the answer, so one reader who holds no key yet doesn't keep the result from the others.
        unable: audience.status === 'ready' && audience.cannotOpen.length > 0,
        copyClosedTo: editions?.some(edition => !omitted.has(edition.copyId)) ? describeCopyClosedTo(unsaid) : null,
        draftUnavailable: editions === null,
        loading: audience.status === 'loading' || !repository && supportResolving,
        prepareApprove: audience.status !== 'ready' || !editions ? null
            : editions.every(edition => omitted.has(edition.copyId)) ? async () => {
                setRefused(false);
                return { narrowedInput: {
                    reviewedAudience: audience.receipt, ...(omitted.size ? { omittedEditionIds: [...omitted] } : {}) } };
            }
            : repository && prepareEditions ? () => {
                setRefused(false);
                return prepareEditions({
                    shown: audience.roster, reviewedAudience: audience.receipt, editions, omitted, closedTo, onOpened,
                    readCurrent: () => repository.participants(discussionId, undefined, true, audience.receipt),
                }).catch((error: unknown) => {
                    // Somebody's key went since: the review names them before the next answer.
                    if (error instanceof EditionReadersWithoutKeyError) retry();
                    throw error;
                });
            } : null,
        omitted, toggleEdition, retry,
    }, [accountId, audience, closedTo, discussionId, discussionTitle, editions, omitted, onOpened, prepareEditions, repository, retry, setRefused, supportResolving, toggleEdition, unsaid]);
    return { review, copiesOpen, refused };
}

function describeOpenedCopies(copies: OpenedCopies['copies'], discussionTitle: string): string {
    const all = [...copies.values()];
    return [...all.filter(copy => copy.opened === true).map(copy =>
        t('session.collaboration.discussion.reviewedAudience.documentOpenAlready', { title: copy.title || t('artifacts.untitled') })),
        all.some(copy => copy.opened === 'perhaps') ? t('keptPages.snapshotCopyMayWait', { title: discussionTitle }) : null].filter(Boolean).join(' ');
}

export type DiscussionTaskReturnReviewState = NonNullable<ReturnType<typeof useDiscussionTaskReturnReview>['review']>;

type ReviewProps = Readonly<{ testID: string; draft: DiscussionDraftApproval; review: DiscussionTaskReturnReviewState; copiesOpen: string | null }>;

/** On the request's page: the result as it would be posted, and under it where it goes and who can read it. Once it is settled, only which copies are open. */
export function DiscussionTaskReturnReview({ draft, review, copiesOpen, testID }: Pick<ReviewProps, 'testID' | 'copiesOpen'>
    & Readonly<{ draft: DiscussionDraftApproval | null; review: DiscussionTaskReturnReviewState | null }>) {
    if (!draft || !review) return <CopiesOpen testID={testID} text={copiesOpen} />;
    return <View style={styles.review}>
        <DraftResult testID={testID} draft={draft} review={review} />
        <DiscussionTaskReturnFacts testID={testID} review={review} copiesOpen={copiesOpen} />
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
        {props.footer(<DiscussionTaskReturnFacts testID={testID} review={props.review} copiesOpen={props.copiesOpen} inThread={{ readersChanged: props.readersChanged }} />)}
    </DiscussionDraftFrame>;
}

function DraftResult({ draft, review, testID }: Omit<ReviewProps, 'copiesOpen'>) {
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
function DiscussionTaskReturnFacts(props: Readonly<{ testID: string; review: DiscussionTaskReturnReviewState; copiesOpen: string | null; inThread?: Readonly<{ readersChanged: boolean }> }>) {
    const { review, testID, inThread } = props;
    const unavailable = !review.readers && !review.loading;
    const showsReaders = !inThread || inThread.readersChanged || review.homeReadable || review.unable || unavailable;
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
            {review.copyClosedTo ? <Fact testID={`${testID}-closed-to`} icon="lock" text={review.copyClosedTo} /> : null}
            {review.draftUnavailable ? <Fact testID={`${testID}-draft-unavailable`} icon="warning-circle"
                text={t('approvals.cannotRun')} /> : null}
            <CopiesOpen testID={testID} text={props.copiesOpen} />
        </View>;
}

function CopiesOpen({ testID, text }: Readonly<{ testID: string; text: string | null }>) {
    return text ? <Fact testID={`${testID}-copies-open`} icon="eye" text={text} /> : null;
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
