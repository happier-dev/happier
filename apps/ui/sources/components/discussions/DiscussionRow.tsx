import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';

import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { DiscussionRowMark, discussionRowLabels, readConversationLine, readDiscussionRowAccountAvatar, readDiscussionRowSubtitle, readLatestNamedSessionIds,
    readLatestPreview, resolveDiscussionRowSummary, type DiscussionRowLabels } from './discussionRowContent';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import type { DiscussionListAttention } from '@/activity/attention/buildDiscussionListAttention';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { CollectionRequestPeek } from '@/components/ui/lists/collection/CollectionRequestPeek';
import type { CollectionRequestRef } from '@/components/ui/lists/collection/collectionRequestRef';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { Item } from '@/components/ui/lists/Item';
import { collectionListStyles, useCollectionRowSelectedOnPlaneFill } from '@/components/ui/lists/collection/CollectionList';
import { useCompactRowIdentityMetrics } from '@/components/ui/lists/collection/CollectionRowContent';
import { resolveHappierCollectionListRowPadding } from '@happier-dev/plugin-ui/presentation';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { ITEM_SUBTITLE_TEXT_METRICS, ITEM_TITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { useSessionDisplayNameProjections } from '@/sync/store/hooks';
import { useDiscussionSessionLabelProjection } from './discussionSessionLabel';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';

/** The protocol supplies at most three recent authors. */
const AUTHOR_AVATAR_PX = 20;

const styles = StyleSheet.create((theme) => ({
    title: {
        ...Typography.default(),
        ...ITEM_TITLE_TEXT_METRICS.compact,
        color: theme.colors.text.primary,
    },
    titleUnread: { ...Typography.default('semiBold') },
    subtitle: {
        ...Typography.default(),
        ...ITEM_SUBTITLE_TEXT_METRICS.compact,
        color: theme.colors.text.secondary,
    },
    trailing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 0 },
    time: {
        ...Typography.default(),
        ...ITEM_SUBTITLE_TEXT_METRICS.tight,
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
}));

/** One spoken name for the row: the title, the attention the badges carry, the subtitle, the time. */
export function buildDiscussionRowAccessibilityLabel(input: Readonly<{
    title: string;
    subtitle: readonly string[];
    unreadCount: number;
    unreadMentionCount: number;
    relativeTime: string;
    labels: Pick<DiscussionRowLabels, 'unread' | 'mentions'>;
}>): string {
    const facts = [
        input.unreadMentionCount > 0 ? input.labels.mentions(input.unreadMentionCount) : '',
        input.unreadCount > 0 ? input.labels.unread(input.unreadCount) : '',
        ...input.subtitle,
        input.relativeTime,
    ].filter((value) => value.length > 0);
    return `${input.title}. ${facts.join(', ')}`;
}

/** Only a visible subtitle that names a Session needs the Session name and privacy subscriptions. */
function DiscussionSessionNamePreview(props: Readonly<{
    discussion: DiscussionOpenedSummaryV1;
    viewerAccountId: string;
    fallback: string;
    serverId: string;
    addresses: ReadonlyArray<Readonly<{ sessionId: string; serverId: string }>>;
}>): string {
    const names = useSessionDisplayNameProjections(props.addresses, useDiscussionSessionLabelProjection(true));
    const isSessionVisible = useSessionRecordingVisibility();
    const preview = readLatestPreview(props.discussion, props.viewerAccountId, (sessionId) => {
        const index = props.addresses.findIndex((address) => address.sessionId === sessionId);
        return names[index] ?? null;
    }, sessionId => isSessionVisible({ serverId: props.serverId, sessionId }));
    return readConversationLine(props.discussion, preview ?? props.fallback);
}

function renderDiscussionPreview(discussion: DiscussionOpenedSummaryV1, viewerAccountId: string, serverId: string, fallback: string): React.ReactNode {
    // An agent that wrote or is mentioned reads by its name, as the thread names it, never as "Session participant" (R2-5).
    const sessionIds = readLatestNamedSessionIds(discussion);
    if (sessionIds.length > 0) return <DiscussionSessionNamePreview
        discussion={discussion}
        viewerAccountId={viewerAccountId}
        serverId={serverId}
        addresses={sessionIds.map((sessionId) => ({ sessionId, serverId }))}
        fallback={fallback}
    />;
    return readConversationLine(discussion, readLatestPreview(discussion, viewerAccountId) ?? fallback);
}

/**
 * One conversation in the Collaboration pane (lab C1): up to three recent authors, the title (bold
 * while unread), who wrote last and how many messages, then the mention indicator, unread count and the
 * time at the row's end.
 */
export const DiscussionRow = React.memo(function DiscussionRow(props: Readonly<{
    discussion: DiscussionOpenedSummaryV1;
    /** The viewing Account, so its own last message reads "You". */
    viewerAccountId: string;
    onOpenDiscussion: (discussionId: string, title?: string | null) => void;
    /** The Discussion's own page: open-in-tab/split and drag carry it while the row is not selecting. */
    href?: string | null;
    selected?: boolean;
    multiSelection?: ListMultiSelectionStore;
    /** `column`: a row of the Discussions column, on the list anatomy's gutter and selected chip. */
    geometry?: 'pane' | 'column';
    /** A mixed list distinguishes a Discussion when no other person supplies a leading mark. */
    showKindMark?: boolean;
    /** What needs the viewer here, from the list's attention projection. */
    attentionReason: DiscussionListAttention['attentionReason'];
    attentionType: DiscussionListAttention['attentionType'];
    word?: DiscussionListAttention['word'];
    agentName?: string | null;
    /** Qualified by the list's existing scoped approval join; the row never loads an inventory. */
    serverId: string;
    approvalArtifactId?: string;
    statusWords?: boolean;
    presented?: boolean;
    pluginContext?: string | null;
    pluginMark?: string | null;
}>): React.ReactElement {
    const { discussion } = props;
    const selection = useCollectionRowSelection(props.multiSelection, discussion.id);
    const workStatus = resolveWorkStatusTone({ kind: 'discussion', facts: props });
    const selectedFill = useCollectionRowSelectedOnPlaneFill();
    const requestRef = React.useMemo<CollectionRequestRef | null>(() => props.serverId && props.approvalArtifactId
        ? { kind: 'approval', serverId: props.serverId, artifactId: props.approvalArtifactId } : null,
    [props.approvalArtifactId, props.serverId]);
    const title = discussion.title ?? t('session.collaboration.discussion.encryptedTitle');
    const unread = discussion.unreadCount > 0;
    const mentioned = unread && discussion.unreadMentionCount > 0;
    const relativeTime = formatShortRelativeTime(discussion.latestMessage.createdAt);
    const subtitle = readDiscussionRowSubtitle(discussion, props.viewerAccountId);
    const column = props.geometry === 'column';
    const { markSize: columnMarkPx, slotSize: columnSlotPx } = useCompactRowIdentityMetrics();
    const viewerScope = { serverId: props.serverId, accountId: props.viewerAccountId };
    // The column leads with who is in it (or what it is about), in one slot, so every title keeps one edge
    // (owner 2026-11-05). In a pane the row leads with one mark, its latest author, in the pane's icon column, so the
    // title shares the text edge of every other row there; the second line says who wrote.
    const paneAuthorId = column ? undefined : discussion.recentAuthorAccountIds[0];
    const paneAvatar = paneAuthorId ? readDiscussionRowAccountAvatar(discussion.latestMessage.accountActor, paneAuthorId, viewerScope) : null;
    const selected = selection.isSelectionMode ? selection.isSelected : props.selected ?? false;
    // The amber dot alone says it needs the viewer (ruling 2026-11-01): the "Needs you" heading carries the meaning,
    // and the word sits beside the dot only with status words on; the dot is also the request's peek.
    const statusGlyph = (column || requestRef !== null) && resolveWorkStatusRowMark(workStatus) !== 'none'
        && workStatus.state !== 'unread' ? workStatus : null;
    // The second line is what the Discussion is, from the list's summary facts (round outcome, open comments); a Doc
    // conversation without one says so before its latest message (lab T2-L "On a doc").
    const summaryLine = resolveDiscussionRowSummary(discussion, discussionRowLabels);
    const fallback = subtitle.join(' · ');
    const secondLine = summaryLine ?? renderDiscussionPreview(discussion, props.viewerAccountId, props.serverId, fallback);
    const statusContent = statusGlyph ? <View style={styles.trailing}>
        {props.statusWords && statusGlyph.word ? <Text testID={`session-discussion-row-status-word-${discussion.id}`}
            variant="meta" numberOfLines={1} style={workStatusWordStyle(statusGlyph.tone)}>{statusGlyph.word}</Text> : null}
        <WorkStatusRowMark status={statusGlyph} testIDSuffix={`discussion-${discussion.id}`} animationEnabled={props.presented !== false} />
    </View> : null;
    const statusControl = statusContent && requestRef ? <CollectionRequestPeek request={requestRef}
        description={title} presented={props.presented} testID={`discussion-request-peek:${discussion.id}`}>
        {statusContent}
    </CollectionRequestPeek> : statusContent;
    const mark = column ? <DiscussionRowMark discussion={discussion} viewerScope={viewerScope} showKindMark={props.showKindMark}
        slotSize={columnSlotPx} markSize={columnMarkPx} /> : null;
    const trailing = <View style={styles.trailing} accessible={false} importantForAccessibility={requestRef ? 'auto' : 'no-hide-descendants'}>
                {mentioned && !column ? (
                    <TabBadge testID={`session-discussion-row-mention-${discussion.id}`} variant="dot" inline tone={workStatus.tone === 'neutral' ? 'neutral' : 'attention'} />
                ) : null}
                {unread ? (
                    <TabBadge testID={`session-discussion-row-unread-${discussion.id}`} variant="count" inline value={discussion.unreadCount} tone="neutral" />
                ) : null}
                {/* One status slot: the state's glyph, or how long ago it last spoke; both when it needs the viewer. */}
                {statusControl}
                {relativeTime && (!statusGlyph || (statusGlyph.tone === 'attention' && !props.statusWords))
                    ? <Text testID={`session-discussion-row-time-${discussion.id}`} style={styles.time}>{relativeTime}</Text> : null}
            </View>;
    return (
        <WorkspaceDestinationRow href={props.href ?? null} dragSource={!selection.isSelectionMode}>
        <Item
            rowRole="item"
            testID={`session-discussion-row-${discussion.id}`}
            accessibilityRole={selection.isSelectionMode ? 'checkbox' : 'button'}
            accessibilityChecked={selection.isSelectionMode ? selection.isSelected : undefined}
            accessibilityLabel={buildDiscussionRowAccessibilityLabel({
                title,
                // The glyph's state is spoken first, as its word.
                subtitle: [statusGlyph?.word ?? '', summaryLine ?? '', ...subtitle, props.pluginContext ?? '', props.pluginMark ?? ''],
                unreadCount: discussion.unreadCount,
                unreadMentionCount: mentioned ? discussion.unreadMentionCount : 0,
                relativeTime,
                labels: discussionRowLabels,
            })}
            selected={selected}
            rightElementOutsidePressable={requestRef !== null}
            onPress={event => { if (!selection.selectOnPress(event)) props.onOpenDiscussion(discussion.id, discussion.title); }}
            onLongPress={selection.onLongPress}
            pressableRef={props.multiSelection ? selection.pressableRef : undefined}
            onFocus={selection.onFocus}
            onKeyDown={props.multiSelection ? selection.onKeyDown : undefined}
            {...(column ? {
                pressableStyle: selected ? [collectionListStyles.row, selectedFill] : collectionListStyles.row,
                style: resolveHappierCollectionListRowPadding(0),
                iconBoxSize: columnSlotPx,
            } : {})}
            density="compact"
            showChevron={false}
            showDivider={false}
            {...(selection.isSelectionMode ? { leftElement: <ListSelectionMark selected={selection.isSelected} /> } : column ? { leftElement: mark } : {
                // A pane row's one face takes the pane's icon slot itself, so its title starts on the same
                // text edge as Followers and Following beneath it.
                icon: paneAvatar ? <View testID={`session-discussion-row-recent-authors-${discussion.id}`}>
                    <View testID={`session-discussion-row-recent-author-${discussion.id}-${paneAuthorId}`}>
                        <Avatar id={paneAvatar.id} imageUrl={paneAvatar.imageUrl} size={AUTHOR_AVATAR_PX} />
                    </View>
                </View> : undefined,
            })}
            title={<Text
                    testID={`session-discussion-row-title-${discussion.id}`}
                    style={[styles.title, unread ? styles.titleUnread : null, column && selected ? collectionListStyles.rowTitleSelectedOnPlane : null]}
                    numberOfLines={1}
                >
                    {title}
                    {props.pluginMark ? <Text style={styles.subtitle}>{` · ${props.pluginMark}`}</Text> : null}
                </Text>}
            subtitle={<Text testID={`session-discussion-row-subtitle-${discussion.id}`} style={styles.subtitle} numberOfLines={1}>{secondLine}</Text>}
            subtitleAccessory={props.pluginContext ? <Text style={styles.subtitle} numberOfLines={1}>{props.pluginContext}</Text> : undefined}
            rightElement={trailing}
        />
        </WorkspaceDestinationRow>
    );
});

const SKELETON_TITLE_WIDTHS = ['62%', '78%', '54%'] as const;

/**
 * A conversation row's reserved shape while the first page is read: the author mark, the title and
 * the second line, at the row's own geometry so the list does not move when the rows arrive.
 */
export function DiscussionRowSkeleton(props: Readonly<{ index: number; column?: boolean; testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const color = theme.colors.surface.skeleton;
    const { slotSize: columnSlotPx } = useCompactRowIdentityMetrics();
    return (
        <View testID={props.testID} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Item
                rowRole="item"
                mode="info" density="compact" showChevron={false} showDivider={false}
                {...(props.column ? { pressableStyle: collectionListStyles.row, style: resolveHappierCollectionListRowPadding(0), iconBoxSize: columnSlotPx, leftElement: <AvatarStack size={columnSlotPx} slot entries={[{
                    key: 'author', avatar: false,
                    content: <HappierSkeletonBlock color={color} width={columnSlotPx} height={columnSlotPx} radius={columnSlotPx / 2} reducedMotion={reducedMotion} />,
                }]} /> } : {
                    // The row's face slot, where its one author arrives.
                    icon: <HappierSkeletonBlock color={color} width={AUTHOR_AVATAR_PX} height={AUTHOR_AVATAR_PX} radius={AUTHOR_AVATAR_PX / 2} reducedMotion={reducedMotion} />,
                })}
                title={<HappierSkeletonBlock color={color} width={SKELETON_TITLE_WIDTHS[props.index % SKELETON_TITLE_WIDTHS.length]} height={10} reducedMotion={reducedMotion} />}
                subtitle={<HappierSkeletonBlock color={color} width="36%" height={8} reducedMotion={reducedMotion} />}
            />
        </View>
    );
}
