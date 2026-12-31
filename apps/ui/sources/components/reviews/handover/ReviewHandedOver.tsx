import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { readSessionAgentLabel } from '@/components/sessions/companion/summary/useSessionSummaryModel';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { useSideChatRecordHistory } from '@/components/sessions/sideChat/useSideChatRecordHistory';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { reviewHandoverRecord } from './reviewHandover';

const MARK_PX = 34;

/** Who has it since the round was given away. */
export function ReviewHolderCard(props: Readonly<{ name: string; mark: React.ReactNode; round: number; worker: string }>) {
    return <View testID="review-detail:handed-over" style={styles.card}>
        <View style={styles.who}>
            {props.mark}
            <Text role="heading" aria-level={2} variant="heading" emphasis="semiBold" style={styles.name}>{t('reviewImprove.hasIt', { name: props.name })}</Text>
        </View>
        <Text variant="reading" style={styles.line}>{t('reviewImprove.hasItLine', { round: props.round, name: props.worker })}</Text>
    </View>;
}

export function useReviewHandoverHistory(scope: ServerAccountScope | null, reviewId: string | null, round: number | null) {
    const record = React.useMemo(() => reviewId !== null && round !== null ? reviewHandoverRecord(reviewId, round) : null,
        [reviewId, round]);
    const { rows, loading, failed, retry } = useSideChatRecordHistory(scope, record);
    const sessionId = rows[0]?.sessionId ?? null;
    return React.useMemo(() => ({ sessionId, loading, failed, retry, canGive: !loading && !failed && sessionId === null }),
        [sessionId, loading, failed, retry]);
}

/** Its record couldn't be read, so the page doesn't claim that nobody has it. */
export function ReviewHolderUnknown({ checking, onRetry }: Readonly<{ checking: boolean; onRetry: () => unknown }>) {
    return <SurfaceStateCard kind="error" size="line" title={t('reviewImprove.holderUnknown')} accessibilitySemantics="status"
        action={{ testID: 'review-detail:handover-history:retry', label: t('common.retry'), disabled: checking, onPress: () => { void onRetry(); } }} />;
}

type ReviewHandedOverProps = Readonly<{
    scope: ServerAccountScope;
    history: ReturnType<typeof useReviewHandoverHistory>;
    round: number;
    worker: string;
    children?: React.ReactNode;
}>;

/** Show who has the round, or offer the ways on once history confirms it is still open. */
export function ReviewHandedOver({ scope, history, round, worker, children }: ReviewHandedOverProps) {
    const { sessionId, loading, failed, retry } = history;
    const address = React.useMemo(() => sessionId === null ? [] : [{ sessionId, serverId: scope.serverId }], [scope.serverId, sessionId]);
    useSessionContentDemand(address, { tag: 'reviews.handedOver', hydrate: 'unsettled', contentDemand: 'list-display' });
    const agentId = useSessionSelector(sessionId ?? '', scope.serverId, session => session ? readSessionPresentationAgentId(session) : null);
    const name = useSessionSelector(sessionId ?? '', scope.serverId, session => session ? readSessionAgentLabel(session) : null);
    const holder = sessionId === null ? null : <ReviewHolderCard name={name ?? t('newSession.wizardSection.agent')} round={round} worker={worker}
        mark={<SessionAgentCatalogIdentityIcon agentId={agentId ?? ''} machineId={null} serverId={scope.serverId} size={MARK_PX} />} />;
    if (failed) return <>{holder}<ReviewHolderUnknown checking={loading} onRetry={retry} /></>;
    if (holder) return holder;
    if (loading) return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} accessibilitySemantics="status" />;
    return <>{children}</>;
}

const styles = StyleSheet.create((theme) => ({
    card: { width: '100%', padding: 18, borderRadius: theme.borderRadius.xl + 2, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    who: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, marginBottom: theme.space.s14 },
    name: { flex: 1, minWidth: 0 },
    line: { color: theme.colors.text.secondary, marginTop: theme.space.s4 },
}));
