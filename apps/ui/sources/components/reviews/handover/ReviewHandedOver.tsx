import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { useSideChatRecordHistory } from '@/components/sessions/sideChat/useSideChatRecordHistory';
import { useTranscriptSessionIdentity } from '@/components/sessions/transcript/references/useTranscriptSessionIdentity';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { retryAccountTaskInventory, useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { reviewHandoverRecord } from './reviewHandover';
import type { useReviewPersonHandover } from './reviewPersonHandover';

const MARK_PX = 34;
const PERSON_PX = 52;

function HolderCard(props: Readonly<{ title: string; mark: React.ReactNode; line: string; children?: React.ReactNode }>) {
    return <View testID="review-detail:handed-over" style={styles.card}>
        <View style={styles.who}>
            {props.mark}
            <Text role="heading" aria-level={2} variant="heading" emphasis="semiBold" style={styles.name}>{props.title}</Text>
        </View>
        <Text variant="reading" style={styles.line}>{props.line}</Text>
        {props.children}
    </View>;
}

/** Who has it since the round was given away. */
export function ReviewHolderCard(props: Readonly<{ name: string; mark: React.ReactNode; round: number; worker: string }>) {
    return <HolderCard title={t('reviewImprove.hasIt', { name: props.name })} mark={props.mark}
        line={t('reviewImprove.hasItLine', { round: props.round, name: props.worker })} />;
}

/** A person has it, with what they got; or the viewer was given it, with the message to them. */
function ReviewPersonHolderCard(props: Readonly<{
    /** Who has it, or who gave it to the viewer. */
    name: string;
    accountId: string;
    imageUrl?: string | null;
    mine: boolean;
    /** The viewer gave it. */
    byViewer?: boolean;
    rounds: number;
    worker: string | null;
    openCount: number | null;
    /** The message to the viewer; null if it can't be opened here. */
    message?: string | null;
    /** The message is in the discussion of the Task it came with. */
    onTask?: boolean;
    busy?: boolean;
    refusal?: string | null;
    onTakeBack?: () => unknown;
}>) {
    const { name, mine, openCount, message } = props;
    const mark = <Avatar id={props.accountId} imageUrl={props.imageUrl ?? null} size={PERSON_PX} />;
    /** The giver takes it back, whoever has it hands it back: either way nobody has it then. */
    const end = <>
        {props.refusal ? <SurfaceStateCard testID="review-detail:take-back-refused" kind="error" size="line" title={props.refusal} accessibilitySemantics="status" /> : null}
        {props.onTakeBack ? <View style={styles.action}><RoundButton testID={mine ? 'review-detail:not-now' : 'review-detail:take-back'} size="small" display="secondary"
            title={mine ? t('sessionWork.cameBack.person.notNow') : t('askSomebody.help.takeBack')}
            disabled={props.busy} loading={props.busy} onPress={() => { void props.onTakeBack?.(); }} /></View> : null}
    </>;
    if (mine) return <HolderCard title={t('reviewImprove.isYours')} mark={mark} line={[
        t('reviewImprove.gaveYou', { name }),
        openCount ? t('reviewImprove.gaveYouOpen', { count: openCount }) : null,
        props.onTask ? t('reviewImprove.messageOnTask') : null,
    ].filter(Boolean).join(' ')}>
        {message ? <Text testID="review-detail:handover-message" selectable variant="reading" style={styles.message}>{message}</Text>
            : message === null ? <SurfaceStateCard kind="warning" size="line" title={t('reviewImprove.messageLocked')} /> : null}
        {end}
    </HolderCard>;
    return <HolderCard title={t('reviewImprove.hasIt', { name })} mark={mark}
        line={[t('reviewImprove.personHasItLine', { name, rounds: props.rounds, yours: props.byViewer === true }),
            props.worker ? t('reviewImprove.workerDone', { name: props.worker }) : null].filter(Boolean).join(' ')}>
        {end}
    </HolderCard>;
}

export type ReviewPersonHandedOverProps = Readonly<{
    person: ReturnType<typeof useReviewPersonHandover>;
    rounds: number;
    worker: string | null;
    openCount: number | null;
    message?: string | null;
    canEdit: boolean;
    children?: React.ReactNode;
}>;

/** The person who has the round, in place of the ways on; the viewer who was given it keeps them under the message. */
export function ReviewPersonHandedOver({ person, rounds, worker, openCount, message, canEdit, children }: ReviewPersonHandedOverProps) {
    const { holder, mine, viewer } = person;
    if (person.failed) return <ReviewHolderUnknown checking={false} onRetry={person.retry} />;
    if (person.reading || (holder && person.naming)) return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} accessibilitySemantics="status" />;
    if (!holder) return <>{children}</>;
    const ref = { kind: 'account', accountId: mine ? holder.giverAccountId : holder.recipientAccountId } as const;
    const { displayName, avatar } = presentSharePrincipal({ ref, name: person.names?.get(sharePrincipalKey(ref)) ?? null, viewerAccountId: viewer });
    const byViewer = holder.giverAccountId === viewer;
    return <>
        <ReviewPersonHolderCard name={displayName} accountId={ref.accountId} imageUrl={avatar?.imageUrl} mine={mine} byViewer={byViewer} rounds={rounds} worker={worker}
            openCount={openCount} message={message} onTask={holder.onTask} busy={person.busy} refusal={person.refusal}
            onTakeBack={(holder.onTask ? canEdit && byViewer && !holder.taken : canEdit || mine) ? person.takeBack : undefined} />
        {mine ? children : null}
    </>;
}

export function useReviewHandoverHistory(scope: ServerAccountScope | null, reviewId: string | null, round: number | null,
    task?: TaskResourceAddressV1, lifetime?: ServerAccountScopeLifetime | null) {
    const record = React.useMemo(() => reviewId !== null && round !== null ? reviewHandoverRecord(reviewId, round) : null,
        [reviewId, round]);
    const history = useSideChatRecordHistory(scope, record);
    const inventory = useAccountTaskInventory(task && scope && record ? lifetime ?? null : null);
    const currentTask = task && inventory.status === 'ready'
        ? inventory.inventory.todos.find(item => (item.ownerAccountId ?? scope?.accountId) === task.ownerAccountId && item.id === task.taskId)
        : undefined;
    const loading = history.loading || inventory.status === 'loading';
    const failed = history.failed || Boolean(task && scope && !loading && !currentTask);
    const retry = React.useCallback(() => {
        if (history.failed) history.retry();
        if (task && lifetime) retryAccountTaskInventory(lifetime);
    }, [history.failed, history.retry, task, lifetime]);
    const sessionId = (task ? history.rows.find(row => row.sessionId === currentTask?.attemptBinding?.sessionId) : history.rows[0])?.sessionId ?? null;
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
    const { agentId } = useTranscriptSessionIdentity(sessionId, scope.serverId);
    const holder = sessionId === null ? null : <ReviewHolderCard name={agentId ? resolveAgentCatalogTitle(agentId) : t('newSession.wizardSection.agent')} round={round} worker={worker}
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
    message: { marginTop: theme.space.s14, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s12, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    action: { flexDirection: 'row', marginTop: theme.space.s14 },
}));
