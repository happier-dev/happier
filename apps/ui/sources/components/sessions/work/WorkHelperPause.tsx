import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';
import type { WorkPiece } from './workPieces';
import type { WorkItem } from './workProjection';
import { SaveWorkAsTasksContext, type WorkRowAction } from './WorkRowEnd';
import { readSelectedWorkStopTarget } from './selectedWorkStop';
import { useWorkHold, WorkPauseLine } from './WorkPauseLine';
import { useWorkStops } from './workStops';

const NO_PIECES: readonly WorkPiece[] = [];
const NO_ACTIONS: readonly WorkRowAction[] = [];
const NO_PAUSE = { paused: false, text: null, actions: NO_ACTIONS, line: null } as const;

export type WorkHelperPause = Readonly<{
    paused: boolean;
    /** What the row says while it is paused, in place of what the helper does. */
    text: string | null;
    actions: readonly WorkRowAction[];
    line: React.ReactNode;
}>;

/**
 * New work of one helper, held and allowed again from its row: the Tasks that wait for it are held, the one it is on
 * goes through. A helper that works by itself has no next Task to hold: its row says so and offers what does work.
 * A running Workflow has a pause of its own (`useWorkflowPauseControl`).
 */
export function useWorkHelperPause(item: WorkItem, props: Readonly<{ name: string; onOpen: () => void; inset?: false }>): WorkHelperPause {
    const { inset } = props;
    const { theme } = useUnistyles();
    const sources = useSessionWorkSources();
    const lifetime = sources?.operationBinding;
    const pieces = sources?.projection.piecesByWorkerKey.get(item.key) ?? NO_PIECES;
    const waiting = pieces.filter(piece => piece.pause !== undefined);
    const tasksOf = (some: readonly WorkPiece[]) => some.flatMap(({ ref }) => ref.kind === 'task' ? [ref] : []);
    const open = waiting.filter(piece => piece.pause === 'open');
    const held = waiting.filter(piece => piece.pause === 'held');
    const { busy, error, hold, sayWhy, retry } = useWorkHold(lifetime, sources?.sessionId);
    const targets = (some: readonly WorkPiece[]) => {
        const named = { name: props.name, ...(item.open.kind === 'session' ? { sessionId: item.open.sessionId } : {}) };
        // Pieces use the job’s lead. Their edit receipt does not name a separate lead.
        return tasksOf(some).map(address => ({ address, named, pieceLeadSessionId: sources?.sessionId }));
    };
    const [asked, setAsked] = React.useState(false);
    const { lead, stop } = useWorkStops();
    const saveAsTasks = React.useContext(SaveWorkAsTasksContext);
    const stopTarget = lead && readSelectedWorkStopTarget(item, lead);
    const paused = held.length > 0;
    const frame = [styles.line, inset === false ? null : styles.inset];
    const reason = held.find(piece => piece.pauseReason)?.pauseReason ?? '';
    const own = held.filter(piece => piece.pausedByMe);
    const line = paused || error || retry ? <View testID={`session-work-paused:${item.key}`} style={frame}>
        <WorkPauseLine id={item.key} paused={paused} reason={reason} busy={busy} error={error} retry={retry}
            onSayWhy={own.length > 0 ? value => sayWhy(tasksOf(own), value) : undefined}
            onAllow={() => hold(targets(held), null)} />
    </View> : null;
    if (waiting.length === 0) {
        if (line) return { ...NO_PAUSE, line };
        if (pieces.length > 0 || item.workflowPause || !stopTarget || item.status.bucket !== 'working') return NO_PAUSE;
        const answer = (then: () => void) => () => { setAsked(false); then(); };
        return {
            paused: false, text: null,
            actions: [{ id: 'pause-new', testID: `session-work-pause:${item.key}`, title: t('stepIn.pause.ask'),
                icon: <Icon name="pause" size={18} color={theme.colors.text.primary} />, onSelect: () => setAsked(true) }],
            line: asked ? <View style={frame}><View testID={`session-work-cannot-pause:${item.key}`} style={styles.panel}>
                <Text variant="meta" style={styles.lead}>{t('stepIn.pause.cannot')}</Text>
                <Text variant="meta" style={styles.text}>{t('stepIn.pause.byItself', { name: props.name })}</Text>
                <View style={[styles.row, styles.ways]}>
                    {saveAsTasks ? <RoundButton testID={`session-work-pause-save:${item.key}`} size="small" display="secondary" title={t('session.planOutput.saveWorkAsTasks')} onPress={answer(saveAsTasks)} /> : null}
                    {item.changeAddress ? <RoundButton testID={`session-work-pause-write:${item.key}`} size="small" display="secondary" title={t('stepIn.pause.write')} onPress={answer(props.onOpen)} /> : null}
                    <RoundButton testID={`session-work-pause-stop:${item.key}`} size="small" display="secondary" title={t('stepIn.pause.stop')} onPress={answer(() => stop([stopTarget]))} />
                    <RoundButton testID={`session-work-pause-cancel:${item.key}`} size="small" display="inverted" title={t('common.cancel')} onPress={() => setAsked(false)} />
                </View>
            </View></View> : null,
        };
    }
    return {
        paused,
        text: !paused ? null : item.status.bucket === 'working' ? t('stepIn.pause.completes') : t('stepIn.pause.waits', { count: held.length }),
        actions: open.length === 0 || item.workflowPause ? NO_ACTIONS : [{
            id: 'pause-new', testID: `session-work-pause:${item.key}`, title: t('stayInCharge.pauseNew'), subtitle: t('stepIn.pause.what'),
            icon: <Icon name="pause" size={18} color={theme.colors.text.primary} />, disabled: busy,
            onSelect: () => hold(targets(open), {}),
        }],
        line,
    };
}

const styles = StyleSheet.create(theme => ({
    line: { alignSelf: 'stretch', alignItems: 'flex-start', gap: theme.space.s8 },
    inset: { paddingBottom: theme.space.s10, paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx, paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
    panel: { alignSelf: 'stretch', paddingHorizontal: 13, paddingTop: 11, paddingBottom: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    ways: { marginTop: theme.space.s10 },
    lead: { color: theme.colors.text.primary, ...Typography.default('semiBold') },
    text: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
