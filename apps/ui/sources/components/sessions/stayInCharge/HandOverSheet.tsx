import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { SessionChooserModal, type SessionSelectionCandidate } from '@/components/sessions/selection/SessionChooserModal';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { setSessionManager } from '@/sync/ops/relations/setSessionManager';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { describeHelperPiles, readHelperHandOver, type HelperHandOver } from './handOverHelpers';
import { HandOverBoard, type HandOverGood } from './HandOverBoard';

type Helper = Readonly<{ key: string; title: string }>;
type Destination = Readonly<{ sessionId: string; title: string; agentId: string | null }>;
type Told = Readonly<{ state: 'moving' | 'over' } | { state: 'failed'; reason: string }>;

/** The helpers that answer to this chat itself; who works under one of them goes along with it. */
export function readHandOverHelpers(projection: WorkProjection | null | undefined): readonly Helper[] {
    return projection?.sessions.flatMap(({ title, open, parentKey }) =>
        parentKey === null && open.kind === 'session' ? [{ key: open.sessionId, title }] : []) ?? [];
}

/**
 * Another chat leads from now on: the helpers go over one by one, and the new lead is told once at least one of them
 * is there. This chat stays as it is.
 */
export function HandOverSheet(props: CustomModalInjectedProps & Readonly<{
    sessionId: string;
    title: string;
    agentId: string | null;
    helpers: readonly Helper[];
    lifetime: ServerAccountScopeLifetime;
}>) {
    const { helpers, lifetime, onClose, sessionId, title } = props;
    const { serverId, accountId } = lifetime.scope;
    const navigateToSession = useNavigateToSession();
    const [destination, setDestination] = React.useState<Destination | null>(null);
    const [stays, setStays] = React.useState<ReadonlySet<string>>(NOBODY);
    const [moves, setMoves] = React.useState<ReadonlyMap<string, HelperHandOver>>(NOT_BEGUN);
    const [told, setTold] = React.useState<Told | null>(null);
    const [wording, setWording] = React.useState<string | null>(null);
    const [endedAtMs, setEndedAtMs] = React.useState<number | null>(null);
    const going = helpers.filter(helper => !stays.has(helper.key));
    const message = wording ?? t('stayInCharge.handMessage', { title, names: formatAgentNameListFolded(going.map(helper => helper.title), 6) });
    const begun = moves.size > 0;
    const busy = told?.state === 'moving' || [...moves.values()].some(move => move.state === 'moving');

    const tell = async (to: Destination) => {
        if (!message.trim()) return;
        setTold({ state: 'moving' });
        const failure = await sendNoteToLead({ sessionId: to.sessionId, message, serverId, expectedAccountId: accountId });
        setTold(failure ? { state: 'failed', reason: failure.message ?? failure.title } : { state: 'over' });
    };
    const move = async (to: Destination, keys: readonly string[]) => {
        if (!lifetime.isCurrent()) return;
        setMoves(current => new Map([...current, ...keys.map(key => [key, { state: 'moving' }] as const)]));
        const settled = await Promise.all(keys.map(async (key): Promise<HelperHandOver> => {
            const result = await setSessionManager({ sessionId: key, managerSessionId: to.sessionId, expectedManagerSessionId: sessionId,
                serverId, expectedAccountId: accountId, confirmed: true }).catch(() => null);
            const outcome: HelperHandOver = result ? readHelperHandOver(result) : { state: 'maybe' };
            setMoves(current => new Map([...current, [key, outcome]]));
            return outcome;
        }));
        if (!settled.some(outcome => outcome.state === 'over')) return;
        setEndedAtMs(current => current ?? Date.now());
        if (told?.state !== 'over') await tell(to);
    };
    const choose = () => {
        const taken = new Set([sessionId, ...helpers.map(helper => helper.key)]);
        Modal.show({ component: SessionChooserModal, closeOnBackdrop: true, props: {
            title: t('stayInCharge.anotherChat'), subtitle: t('stayInCharge.anotherChatWhy'), testID: 'hand-over-chooser',
            searchPlaceholder: t('sessionWork.putUnder.search'), emptyStateLabel: t('transcript.selection.sendTo.noResults'), serverIds: [serverId],
            // Only a chat of one's own can lead one's helpers.
            selectSessions: (sessions: readonly SessionSelectionCandidate[]) => sessions.filter(session => {
                const own = session.owner === undefined && session.archivedAt == null && !taken.has(session.id);
                if (own) candidates.current.set(session.id, session);
                return own;
            }),
            onSelectSession: ({ sessionId: chosen }: Readonly<{ sessionId: string }>) => {
                const session = candidates.current.get(chosen);
                if (session) setDestination({ sessionId: chosen, title: sessionDisplayTitle(session, serverId), agentId: readSessionRowPresentationAgentId(session) });
            },
            onDismiss: () => undefined,
        } });
    };
    const candidates = React.useRef(new Map<string, SessionSelectionCandidate>());

    const go = useEventCallback(() => { if (destination) void move(destination, going.map(helper => helper.key)); });
    const openDestination = useEventCallback(() => { onClose(); if (destination) navigateToSession(destination.sessionId, { serverId }); });
    const ready = destination !== null && going.length > 0;
    const openTitle = destination && endedAtMs !== null ? t('stayInCharge.openHelper', { name: destination.title }) : null;
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const, title: t('stayInCharge.handOver'), testID: 'hand-over-sheet', phonePresentation: 'sheet' as const,
        scrollHost: 'bounded' as const, bodyScroll: 'auto' as const,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.86 },
        footer: <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'hand-over-close', ...(begun ? { title: t('common.close') } : {}) }}>
            {!begun ? <RoundButton testID="hand-over-go" size="normal" title={t('stayInCharge.handOver')} disabled={!ready} onPress={go} />
                : openTitle ? <RoundButton testID="hand-over-open" size="normal" title={openTitle} disabled={busy} onPress={openDestination} /> : null}
        </ModalCardFooterActions>,
    }), [begun, busy, go, onClose, openDestination, openTitle, ready]));

    const mark = (agentId: string | null) => agentId ? <AgentIcon agentId={agentId} size={26} /> : null;
    const goods: readonly HandOverGood[] = [
        ...describeHelperPiles({ helpers, stays, moves, onTryAgain: keys => { if (destination) void move(destination, keys); } }),
        ...(told ? [{ key: 'message', icon: 'chat', title: t('stayInCharge.handTell'), line: told.state === 'failed' ? told.reason : message, state: told.state,
            ...(told.state === 'failed' && destination ? { onTryAgain: () => { void tell(destination); } } : {}) } satisfies HandOverGood] : []),
    ];
    return <View style={styles.sheet}>
        <HandOverBoard goods={goods}
            from={{ title, mark: mark(props.agentId), past: endedAtMs !== null,
                line: endedAtMs === null ? t('stayInCharge.leadsUntilNow') : t('stayInCharge.ledUntil', { time: formatMoment(endedAtMs, endedAtMs) }) }}
            to={destination ? { title: destination.title, mark: mark(destination.agentId), line: destination.agentId ? formatAgentLikeIdForDisplay(destination.agentId) : '' } : null}
            choice={begun ? null : <RoundButton testID="hand-over-choose" size="normal" display="secondary"
                title={t('stayInCharge.anotherChat')} onPress={choose} />}
            notes={[{ key: 'stays', text: t('stayInCharge.handStays', { title }) }]}
            onToggleHelper={key => setStays(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; })} />
        {begun ? null : <View style={styles.tell}>
            <Text style={styles.tellLabel}>{t('stayInCharge.handTell')}</Text>
            <FieldTextInput testID="hand-over-message" value={message} onChangeText={setWording} multiline minLines={2} growWithText
                accessibilityLabel={t('stayInCharge.handTell')} />
        </View>}
    </View>;
}

export function showHandOver(params: Omit<React.ComponentProps<typeof HandOverSheet>, keyof CustomModalInjectedProps>): void {
    Modal.show({ component: HandOverSheet, props: params });
}

const NOBODY: ReadonlySet<string> = new Set();
const NOT_BEGUN: ReadonlyMap<string, HelperHandOver> = new Map();

const styles = StyleSheet.create(theme => ({
    sheet: { padding: theme.space.s16, gap: theme.space.s16 },
    tell: { gap: theme.space.s6 },
    tellLabel: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary },
}));
