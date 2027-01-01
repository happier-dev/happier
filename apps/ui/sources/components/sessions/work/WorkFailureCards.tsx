import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { PieceMark } from '@happier-dev/plugin-ui/presentation';

import { useConnectedAccountReconnect, type SessionConnectedAccount } from '@/components/sessions/transcript/events/ConnectedAccountReconnect';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { WorkCauseRepair } from './workFailureCause';
import { groupPiecesByCause, type WorkCauseGroup, type WorkPiece } from './workPieces';
import { indexWorkItems } from './workBoardEntries';
import { WorkGoOnWithout } from './WorkGoOnWithout';
import type { WorkItem, WorkProjection } from './workProjection';
import { useOptionalWorkSelection } from './workSelection';
import { describeGoOnFailure, useWorkStops } from './workStops';

type OnRepair = (repair: WorkCauseRepair) => void;

/** Several that one thing stopped or holds up stand together: one reason, one press. */
export function WorkFailureCards({ groups, onRepair, overPicture, projection }: Readonly<{ projection: WorkProjection; groups: readonly WorkCauseGroup[]; onRepair?: OnRepair; /** The picture below shows the pieces already. */ overPicture?: boolean }>) {
    const workers = React.useMemo(() => [...indexWorkItems(projection).values()], [projection]);
    return <View style={styles.cards}>{groups.map((group, index) => {
        if (!group.cause.waits) return <WorkFailureCard key={group.key} group={group} />;
        const card = { first: index === 0, group, overPicture, workers, onRepair };
        return group.cause.account ? <WorkAccountWaitCard key={group.key} {...card} account={group.cause.account} /> : <WorkWaitCard key={group.key} {...card} />;
    })}</View>;
}

/** The Map and agents-only List show the same sign-in requests above their helper rows. */
export function WorkConnectedAccountCards({ projection }: Readonly<{ projection: WorkProjection }>) {
    const groups = React.useMemo(() => groupPiecesByCause(projection).filter(group => group.cause.standing), [projection]);
    return groups.length === 0 ? null : <WorkFailureCards projection={projection} groups={groups} overPicture />;
}

function CauseMarks({ asks = false, pieces }: Pick<WorkCauseGroup, 'pieces'> & Readonly<{ asks?: boolean }>) {
    const theme = useWorkTheme();
    const many = pieces.length > (asks ? LARGE_ASKING_MARKS : LARGE_MARKS);
    return (
        <View style={[styles.marks, asks ? styles.askingMarks : null, many ? styles.manyMarks : null]} accessible={false} importantForAccessibility="no-hide-descendants">
            {pieces.map(piece => <PieceMark key={piece.key} state={piece.group} size={many ? 13 : asks ? 25 : 22} theme={theme} />)}
        </View>
    );
}

/** Under a finger they stand as tall as a sheet's actions. */
const useCardButtonSize = () => useDeviceType() === 'phone' ? 'sheet' as const : 'small' as const;

function RepairButton({ onRepair, repair, strong = false }: Readonly<{ repair: WorkCauseRepair; strong?: boolean; onRepair: OnRepair }>) {
    const size = useCardButtonSize();
    if (repair.kind === 'preset') return <PresetButton onRepair={onRepair} repair={repair} />;
    return <RoundButton testID="session-work-cause-repair" size={size} display={strong ? 'default' : 'secondary'}
        title={repair.kind === 'sign_in' ? t('session.accountSignedOut.action') : t('stepIn.flow.open')} onPress={() => onRepair(repair)} />;
}

/** Its limit is changed on the preset's page, by whoever may open that. */
function PresetButton({ onRepair, repair }: Readonly<{ repair: Extract<WorkCauseRepair, { kind: 'preset' }>; onRepair: OnRepair }>) {
    const size = useCardButtonSize();
    const { state: { value: preset } } = useMachinePreset(repair.serverId, repair.presetId);
    return preset ? <RoundButton testID="session-work-cause-repair" size={size} display="secondary" title={t('machinePresets.openPreset')} onPress={() => onRepair(repair)} /> : null;
}

/** Lets the helpers that failed on these pieces go on: the press, and what it says where it reaches only some of them. */
function useTryAgain(pieces: readonly WorkPiece[], display: 'secondary' | 'ghost') {
    const { failedHelpers, tryAgain } = useWorkStops();
    const size = useCardButtonSize();
    const helpers = [...new Set(pieces.flatMap(piece => piece.workerKeys))].flatMap(key => failedHelpers.get(key) ?? []);
    const able = helpers.filter(({ outcome }) => outcome?.status !== 'pending' && outcome?.status !== 'done');
    const trying = helpers.some(({ outcome }) => outcome?.status === 'pending');
    // Where only some of them can go on, it says how many the press reaches.
    const reached = pieces.filter(piece => piece.workerKeys.some(key => failedHelpers.has(key))).length;
    const notes = [
        ...(helpers.length > 0 && reached < pieces.length ? [t('stepIn.coverage', { what: t('sessionWork.workflowCapacity.retry'), applies: reached, total: pieces.length })] : []),
        ...new Set(able.flatMap(({ outcome }) => describeGoOnFailure(outcome) ?? [])),
    ];
    return {
        button: able.length > 0 || trying ? (
            <RoundButton testID="session-work-failed-together-retry" size={size} display={display} title={t('sessionWork.workflowCapacity.retry')} loading={trying}
                onPress={() => fireAndForget(tryAgain(able.map(({ key }) => key)), { tag: 'WorkFailureCards.tryAgain' })} />
        ) : null,
        note: notes.length === 0 ? null : <Text variant="meta" testID="session-work-failed-together-note" style={styles.note}>{notes.join(' ')}</Text>,
    };
}

type WaitCardProps = Readonly<{ first: boolean; workers: readonly WorkItem[]; group: WorkCauseGroup; overPicture?: boolean; onRepair?: OnRepair }>;

/** Names the connected account they wait for, and signs it in from here while it still needs that. */
function WorkAccountWaitCard({ account, ...card }: WaitCardProps & Readonly<{ account: SessionConnectedAccount }>) {
    // Whose account it is stands in the helper's own Session, which may never have been opened here.
    useHydrateSession(account.sessionId, 'session-work.reconnect', { serverId: account.serverId ?? undefined, hydrateMessages: false, includeTurnsProjection: false });
    return <WorkWaitCard {...card} signIn={useConnectedAccountReconnect(account)} />;
}

/** The cause once, how many wait for it, and the press that deals with it. */
function WorkWaitCard({ first, group: { behind, cause, column, helpers, pieces }, onRepair, overPicture, signIn, workers }: WaitCardProps & Readonly<{ signIn?: ReturnType<typeof useConnectedAccountReconnect> }>) {
    const { theme } = useUnistyles();
    const repair = onRepair && cause.repair;
    const asks = column === 'needs_you';
    const again = useTryAgain(pieces, 'ghost');
    const size = useCardButtonSize();
    const [said, setSaid] = React.useState('');
    return (
        <View testID="session-work-waiting-together" style={[styles.card, asks ? styles.asks : null]}>
            {asks ? <View style={styles.askMark}><Icon name="chat-dots" size={21} color={theme.colors.state.attention.textForeground} /></View> : null}
            <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.title}>{signIn?.connected ? t('connectedServices.detail.profiles.connected') : cause.summary}</Text>
            {signIn?.name ? <Text variant="body" testID="session-work-cause-account" style={[styles.cause, asks ? styles.askingCause : null]}>{signIn.name}</Text> : null}
            {helpers.map(helper => <Text key={helper.key} variant="body" style={[styles.cause, asks ? styles.askingCause : null]}>{helper.title}</Text>)}
            {pieces.length > 0 ? <Text variant="body" style={[styles.cause, asks ? styles.askingCause : null]}>{[cause.reset, t('sessionWork.waitingTogether.pieces', { count: pieces.length, behind })].filter(Boolean).join(' ')}</Text> : null}
            {overPicture || pieces.length === 0 ? null : <CauseMarks asks={asks} pieces={pieces} />}
            {repair || signIn?.onReconnect || cause.source || again.button ? (
                <View style={[styles.actions, asks ? styles.askingActions : null]}>
                    {repair && onRepair ? <RepairButton strong={asks && first} repair={repair} onRepair={onRepair} /> : null}
                    {signIn?.onReconnect ? <RoundButton testID="session-work-cause-repair" size={size} display={asks && first ? 'default' : 'secondary'}
                        title={signIn.actionLabel ?? t('session.accountSignedOut.action')} onPress={signIn.onReconnect} /> : null}
                    {cause.source ? <WorkGoOnWithout source={cause.source} pieces={pieces} workers={workers} size={size} onSaid={setSaid} /> : null}
                    {again.button}
                </View>
            ) : null}
            {again.note}
            {said ? <Text variant="meta" testID="session-work-go-without-note" accessibilityLiveRegion="polite" style={styles.note}>{said}</Text> : null}
        </View>
    );
}

function WorkFailureCard({ group: { cause, pieces } }: Readonly<{ group: WorkCauseGroup }>) {
    const selection = useOptionalWorkSelection();
    const size = useCardButtonSize();
    const again = useTryAgain(pieces, 'secondary');
    const count = pieces.length;
    const keys = pieces.map(({ key }) => key);
    const chosen = selection !== null && keys.every(key => selection.keys.has(key));
    return (
        <View testID="session-work-failed-together" style={[styles.card, chosen ? styles.chosen : null]}>
            <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.title}>{t('sessionWork.failedTogether.title', { count })}</Text>
            <Text variant="body" style={styles.cause}>{[cause.summary, cause.reset].filter(Boolean).join(' ')}</Text>
            <CauseMarks pieces={pieces} />
            <View style={styles.actions}>
                {again.button}
                {selection === null ? null : (
                    <RoundButton testID="session-work-failed-together-choose" size={size} display="inverted"
                        title={chosen ? t('sessionWork.failedTogether.chosen') : t('sessionWork.failedTogether.choose', { count })}
                        onPress={() => selection.select(chosen ? [...selection.keys].filter(key => !keys.includes(key)) : [...selection.keys, ...keys])} />
                )}
            </View>
            {again.note}
        </View>
    );
}

/** Up to here each piece keeps the size it has on a card. */
const LARGE_MARKS = 8;
const LARGE_ASKING_MARKS = 24;

const styles = StyleSheet.create((theme) => ({
    cards: { gap: 12 },
    card: {
        padding: 13, paddingBottom: 11, borderRadius: 13, borderWidth: 1, borderCurve: 'continuous',
        borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.inset,
    },
    asks: { padding: 14, paddingBottom: 14, borderWidth: 0, backgroundColor: theme.colors.state.attention.background },
    askMark: { marginBottom: 7 },
    askingCause: { color: theme.colors.text.primary, marginTop: 4 },
    askingMarks: { columnGap: 6, rowGap: 4, marginTop: 11 },
    askingActions: { marginTop: 13 },
    // Half a pixel more edge, taken from the inset, so nothing moves.
    chosen: { borderColor: theme.colors.text.primary, borderWidth: 1.5, padding: 12.5, paddingBottom: 10.5 },
    title: { color: theme.colors.text.primary },
    cause: { color: theme.colors.text.secondary, marginTop: 3 },
    marks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 4, rowGap: 3, marginTop: 7 },
    manyMarks: { columnGap: 3 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 },
    note: { color: theme.colors.text.secondary, marginTop: 7 },
}));
