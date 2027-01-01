import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';
import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionPresentationRequestCompletion } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatMoment, readMomentParts } from '@/utils/datetime/formatMoment';
import { buildPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';
import { joinList } from '@/utils/text/joinList';
import { readMorningBriefDecisionOccurrence, type MorningBriefGap, type MorningBriefNews } from './morningBrief';

const MARK_PX = 20;
type Source = MorningDigestV1['leads'][number]['source'];
type Decision = MorningDigestV1['needsYou'][number]['decision'];

/** The lead as it is called now; the name the brief was made with where this device doesn't hold it. */
export function useLeadName(source: Source, serverId: string): string {
    return useConversationName(serverId, source.sessionId) ?? source.title ?? t('message.provenanceSession');
}

/** A Bot by its face, any other lead by its agent's mark. */
export function LeadMark({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string }>) {
    const session = useSession(sessionId, serverId);
    const face = React.useMemo(() => session && readSessionBotFaceFacts(session, serverId), [serverId, session]);
    return face ? <SessionBotFace facts={face} size={MARK_PX} motion="interaction" />
        : <AgentMarkGlyph agentId={session ? readSessionPresentationAgentId(session) : null} size={MARK_PX} />;
}

/** Opens a lead, at the exact question when there is one. */
function useOpenLead(serverId: string) {
    const router = useRouter();
    return React.useCallback((sessionId: string, request?: Readonly<{ occurrence: PendingRequestOccurrence; settled: boolean }>) => {
        router.push(buildPermissionToolCallRoute({ serverId, sessionId, location: null }) as never);
        if (request) setPendingNavigationLanding({ serverId, sessionId }, request.occurrence.requestId, request.settled ? 'settled' : 'pending', 'prompt', undefined, request.occurrence, 'exact');
    }, [router, serverId]);
}

const dayOf = (at: number | null, now: number): string | undefined => {
    if (at === null) return undefined;
    const { time, day, date } = readMomentParts(at, now);
    return date ?? day ?? time;
};

/** How a question ended, in the Inbox's own words; the answer itself where the brief keeps it. */
function settledWords(decision: Pick<Decision, 'kind' | 'answer'>, status: 'approved' | 'denied' | 'canceled'): string {
    if (decision.answer) return decision.answer;
    if (status === 'canceled') return t('inbox.work.history.canceled');
    if (decision.kind === 'approval') return t(status === 'denied' ? 'inbox.work.history.denied' : 'inbox.work.history.approved');
    return t(status === 'denied' ? 'inbox.work.history.dismissed' : 'morningBrief.answered');
}

/** A question that waited when the brief was made. Answered since, it says so and leads to the answer. */
export function NeedsYouRow({ testID, row, serverId, now }: Readonly<{ testID: string; row: MorningDigestV1['needsYou'][number]; serverId: string; now: number }>) {
    const { sessionId } = row.source;
    const { decision } = row;
    const name = useLeadName(row.source, serverId);
    const session = useSession(sessionId, serverId);
    const occurrence = readMorningBriefDecisionOccurrence(serverId, sessionId, decision);
    const completion = session && readSessionPresentationRequestCompletion(session, occurrence);
    const open = useOpenLead(serverId);
    const onPress = () => open(sessionId, { occurrence, settled: Boolean(completion) });
    return <Item testID={testID} leftElement={<LeadMark sessionId={sessionId} serverId={serverId} />} title={decision.subject ?? name} titleLines={0} subtitleLines={0}
        subtitle={joinHappierFacts(decision.subject ? name : null, completion ? settledWords(decision, completion) : row.at === null ? null : formatMoment(row.at, now))}
        showChevron={Boolean(completion)} onPress={onPress}
        rightElement={completion ? undefined : <RoundButton testID={`${testID}.answer`} size="small" display="secondary" title={t('inbox.work.question.answer')} onPress={onPress} />} />;
}

/** One thing that is new: what a lead did, how a question ended, or what came of it. */
export function NewsRow({ testID, news, serverId, now }: Readonly<{ testID: string; news: MorningBriefNews; serverId: string; now: number }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const open = useOpenLead(serverId);
    const { source, at } = news.row;
    const name = useLeadName(source, serverId);
    const glyph = (icon: 'check-circle' | 'file-text') => <Icon name={icon} size={MARK_PX} color={theme.colors.text.secondary} />;
    const shared = { testID, detail: dayOf(at, now), titleLines: 0, subtitleLines: 0, showChevron: false } as const;
    if (news.kind === 'lead') return <Item {...shared} leftElement={<LeadMark sessionId={source.sessionId} serverId={serverId} />}
        title={name} subtitle={news.row.recap.text} onPress={() => open(source.sessionId)} />;
    if (news.kind === 'decision') {
        const { decision } = news.row;
        const occurrence = readMorningBriefDecisionOccurrence(serverId, source.sessionId, decision);
        return <Item {...shared} leftElement={glyph('check-circle')} title={decision.subject ?? name}
            subtitle={joinHappierFacts(decision.status === 'pending' ? null : settledWords(decision, decision.status), decision.subject ? name : null)}
            onPress={() => open(source.sessionId, { occurrence, settled: true })} />;
    }
    const { artifactId, bodyVersion } = news.row.link;
    return <Item {...shared} leftElement={glyph('file-text')} title={news.row.title ?? name} subtitle={news.row.title ? name : undefined}
        onPress={() => router.push(artifactViewRoute(artifactId, { serverId, bodyVersion }) as never)} />;
}

/** What it couldn't read (lab discovery "Left out"): that something is missing first, whose on demand. */
export function LeftOutCard({ testID, gaps, serverId }: Readonly<{ testID: string; gaps: readonly MorningBriefGap[]; serverId: string }>) {
    const { theme } = useUnistyles();
    const [shown, setShown] = React.useState(false);
    return <SurfaceCard testID={testID} padding="none">
        <View style={styles.leftOut}>
            <View style={styles.leftOutHead}>
                <Icon name="eye-slash" size={16} color={theme.colors.text.secondary} />
                <Text variant="label" emphasis="semiBold" style={styles.words}>{t('morningBrief.leftOut', { count: gaps.length })}</Text>
                {shown ? null : <RoundButton testID={`${testID}.which`} size="small" display="ghost" title={t('morningBrief.which')} onPress={() => setShown(true)} />}
            </View>
            <Text variant="body" style={styles.quiet}>{t('morningBrief.leftOutBody')}</Text>
        </View>
        {shown ? gaps.map((gap, index) => <GapRow key={gap.source.sessionId} testID={`${testID}.${gap.source.sessionId}`} gap={gap} serverId={serverId} showDivider={index < gaps.length - 1} />) : null}
    </SurfaceCard>;
}

function GapRow({ testID, gap, serverId, showDivider }: Readonly<{ testID: string; gap: MorningBriefGap; serverId: string; showDivider: boolean }>) {
    const open = useOpenLead(serverId);
    const say = (reads: MorningBriefGap['missing']) => joinList(reads.map(read => t(`morningBrief.reads.${read}`)));
    return <Item testID={testID} showDivider={showDivider} leftElement={<LeadMark sessionId={gap.source.sessionId} serverId={serverId} />} title={useLeadName(gap.source, serverId)} subtitleLines={0}
        subtitle={[gap.missing.length ? t('morningBrief.missing', { what: say(gap.missing) }) : null, gap.partly.length ? t('morningBrief.partly', { what: say(gap.partly) }) : null].filter(Boolean).join(' ')}
        onPress={() => open(gap.source.sessionId)} />;
}

const styles = StyleSheet.create((theme) => ({
    leftOut: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, gap: theme.space.s4 },
    leftOutHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 32 },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
