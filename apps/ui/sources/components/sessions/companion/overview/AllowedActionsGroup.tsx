import * as React from 'react';
import { HappierPageSectionContext, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { InboxRelativeTime } from '@/components/inbox/InboxRelativeTime';
import { InboxWorkRow } from '@/components/inbox/InboxWorkRow';
import type { useAllowedActions } from '@/components/results/useAllowedActions';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { buildScopedSessionRouteHref, formatSessionCutoffJumpSeq } from '@/hooks/session/sessionRouteServerScope';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { OverviewGroup, OverviewRowCard } from './OverviewGroup';

export type AllowedActions = ReturnType<typeof useAllowedActions>;
type AllowedActionEntry = AllowedActions['entries'][number];

/** What the group shows at first; the rest stands behind its "Show all", never just one more. */
const FOLDED_CARDS = 5;
/** The Agent's mark as the groups above draw it. */
const MARK_SIZE = 28;

/**
 * What agents changed under a Session's own Allow, the last group of an Overview (lab agents-at-work, story 6).
 * The same thing done many times is one card that unfolds to the single times.
 */
export function AllowedActionsGroup({ actions, namesConversation, testID }: Readonly<{
    actions: AllowedActions;
    /** The entries come from several conversations, so each one says which. */
    namesConversation?: boolean;
    testID: string;
}>): React.ReactElement | null {
    const { entries, loading, failed, hasMore } = actions;
    const [showsAll, setShowsAll] = React.useState(false);
    const cards = React.useMemo(() => gatherEqual(entries), [entries]);
    if (entries.length === 0 && !failed) return null;
    const folded = !showsAll && cards.length > FOLDED_CARDS + 1;
    // Only what is loaded is counted, and a count with more behind it says so.
    const counted = (count: number) => hasMore ? `${count}+` : String(count);
    return (
        <OverviewGroup testID={testID} title={t('sessionCompanion.overview.doneWithoutAsking')} count={entries.length > 0 ? counted(entries.length) : undefined}>
            {(folded ? cards.slice(0, FOLDED_CARDS) : cards).map(({ key, equal }) => <OverviewRowCard key={key}>
                {equal.length === 1
                    ? <AllowedActionRow entry={equal[0]!} namesConversation={namesConversation === true} testID={`${testID}:${equal[0]!.rowId}`} />
                    : <EqualAllowedActions entries={equal} times={t('sessionCompanion.overview.times', { count: counted(equal.length) })}
                        namesConversation={namesConversation === true} testID={testID} />}
            </OverviewRowCard>)}
            {folded ? <View style={styles.all}>
                <TextLinkButton testID={`${testID}-all`} size="body" onPress={() => setShowsAll(true)}
                    label={hasMore ? t('common.more') : t('sessionCompanion.overview.showAll', { count: entries.length })} />
            </View> : null}
            {failed ? (
                <SurfaceStateCard testID={`${testID}-failed`} size="line" kind="error" title={t('common.unavailable')}
                    action={{ label: t('common.retry'), onPress: actions.retry }} />
            ) : hasMore && !folded ? (
                <View style={styles.all}>
                    <RoundButton testID={`${testID}-more`} size="small" display="secondary" title={t('common.more')} loading={loading} onPress={actions.loadMore} />
                </View>
            ) : null}
        </OverviewGroup>
    );
}

/** Equal entries (one conversation, one title, one outcome) stand together where the newest of them stands. */
function gatherEqual(entries: readonly AllowedActionEntry[]): readonly Readonly<{ key: string; equal: readonly AllowedActionEntry[] }>[] {
    const cards = new Map<string, AllowedActionEntry[]>();
    for (const entry of entries) {
        const key = JSON.stringify([entry.sessionId, entry.title, entry.outcome]);
        const equal = cards.get(key);
        if (equal) equal.push(entry);
        else cards.set(key, [entry]);
    }
    return [...cards].map(([key, equal]) => ({ key, equal }));
}

/** A stored title may be an Action's one-sentence description: as a title it stands without that sentence's full stop. */
function displayTitle({ title }: AllowedActionEntry): string {
    return /[^.]\.$/.test(title) && !/[.!?…]\s/.test(title) ? title.slice(0, -1) : title;
}

function AllowedActionRow({ entry, namesConversation, testID }: Readonly<{ entry: AllowedActionEntry; namesConversation: boolean; testID: string }>) {
    const facts = useAllowedActionFacts(entry, namesConversation);
    return <InboxWorkRow testID={testID} narrow phase="finished" strongTitle title={displayTitle(entry)} facts={facts}
        mark={<ConversationAgentMark entry={entry} testID={`${testID}.agent`} />}
        time={<InboxRelativeTime timestamp={entry.settledAtMs} />} onPress={useOpenChatAt(entry)} />;
}

/** One card for the same thing done several times: closed, how often and when last; open, each time with its place in the chat. */
function EqualAllowedActions({ entries, times, namesConversation, testID }: Readonly<{
    entries: readonly AllowedActionEntry[]; times: string; namesConversation: boolean; testID: string;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    const newest = entries[0]!;
    const facts = useAllowedActionFacts(newest, namesConversation);
    // The card keeps its name when a newer equal entry joins it in front.
    const cardID = `${testID}:equal:${entries.at(-1)!.rowId}`;
    return (
        <ExpandableItem testID={cardID} expanded={expanded} onExpandedChange={setExpanded} showDivider={false}
            header={({ headerProps }) => <InboxWorkRow testID={`${cardID}-row`} narrow phase="finished" strongTitle title={displayTitle(newest)} facts={[times, ...facts]}
                mark={<ConversationAgentMark entry={newest} testID={`${cardID}-row.agent`} />}
                time={<InboxRelativeTime timestamp={newest.settledAtMs} />} expanded={expanded} onPress={headerProps.onPress} />}>
            {/* The single times are a list inside the card: the compact row, not a page's. */}
            <HappierPageSectionContext.Provider value={null}>
                <View style={styles.single}>
                    {entries.map(entry => <AllowedActionTime key={entry.rowId} entry={entry} testID={`${testID}:${entry.rowId}`} />)}
                </View>
            </HappierPageSectionContext.Provider>
        </ExpandableItem>
    );
}

function AllowedActionTime({ entry, testID }: Readonly<{ entry: AllowedActionEntry; testID: string }>) {
    const at = formatWithCachedDateTimeFormatter(entry.settledAtMs, undefined, { dateStyle: 'medium', timeStyle: 'short' });
    return <InboxWorkRow testID={testID} narrow phase="finished" title={at} accessibilityLabel={joinHappierFacts(displayTitle(entry), at)} onPress={useOpenChatAt(entry)} />;
}

/** The Agent of the entry's conversation; while this device doesn't know it, its place stays empty and the titles in line. */
function ConversationAgentMark({ entry, testID }: Readonly<{ entry: AllowedActionEntry; testID: string }>) {
    const agentId = useSessionListRowSelector(entry.chatTarget.serverId, entry.sessionId, row => row && readSessionRowPresentationAgentId(row));
    return agentId ? <ExecutionRunAgentMark agentId={agentId} size={MARK_SIZE} testID={testID} /> : <View />;
}

function useAllowedActionFacts(entry: AllowedActionEntry, namesConversation: boolean): readonly string[] {
    const conversation = useConversationName(entry.chatTarget.serverId, namesConversation ? entry.sessionId : null);
    return [describeOutcome(entry.outcome), conversation].filter(fact => fact !== null);
}

function useOpenChatAt({ chatTarget }: AllowedActionEntry): () => void {
    const router = useRouter();
    return () => router.push(buildScopedSessionRouteHref({
        sessionId: chatTarget.sessionId, serverId: chatTarget.serverId,
        // The chat draws no line for the entry itself: it opens at the nearest one before it.
        query: { jumpSeq: formatSessionCutoffJumpSeq(chatTarget.jumpToSeq) },
    }) as never);
}

function describeOutcome(outcome: AllowedActionEntry['outcome']): string | null {
    switch (outcome) {
        case 'done': return null;
        case 'partly': return t('sessionCompanion.overview.partlyDone');
        case 'unknown': return t('sessionCompanion.overview.outcomeUnknown');
    }
}

const styles = StyleSheet.create(theme => ({
    all: { alignItems: 'flex-start' },
    /** On the card's title, past the Agent's mark. */
    single: { paddingStart: theme.space.s40, paddingBottom: theme.space.s8 },
}));
