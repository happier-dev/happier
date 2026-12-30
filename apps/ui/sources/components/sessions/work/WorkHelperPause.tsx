import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WORK_PANE_METRICS, HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useSessionWorkSources } from './sessionWorkSources';
import type { WorkPiece } from './workPieces';
import type { WorkItem } from './workProjection';
import { SaveWorkAsTasksContext, type WorkRowAction } from './WorkRowEnd';
import { readSelectedWorkStopTarget } from './selectedWorkStop';
import { useWorkStops } from './workStops';

const executeAction = createFrontDoorActionExecute();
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
 */
export function useWorkHelperPause(item: WorkItem, props: Readonly<{ name: string; onOpen: () => void; inset?: false }>): WorkHelperPause {
    const { inset } = props;
    const { theme } = useUnistyles();
    const sources = useSessionWorkSources();
    const lifetime = sources?.operationBinding;
    const pieces = sources?.projection.piecesByWorkerKey.get(item.key) ?? NO_PIECES;
    const waiting = pieces.filter(piece => piece.pause !== undefined);
    const held = waiting.filter(piece => piece.pause === 'held');
    const mounted = useMountedRef();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [asked, setAsked] = React.useState(false);
    const { lead, stop } = useWorkStops();
    const saveAsTasks = React.useContext(SaveWorkAsTasksContext);
    const stopTarget = lead && readSelectedWorkStopTarget(item, lead);
    const write = async (pieces: readonly WorkPiece[], hold: Readonly<{ reason?: string }> | null): Promise<boolean> => {
        if (!lifetime?.isCurrent()) return false;
        setBusy(true);
        const { serverId, accountId } = lifetime.scope;
        const failures = await Promise.all(pieces.map(async ({ ref }): Promise<string | null> => {
            if (ref.kind !== 'task') return null;
            const failure = (code: string, message?: string) => resolveActionExecutionErrorMessage({ code, message }, t('errors.operationFailed'));
            try {
                const response = await executeAction('tasks.internal.edit',
                    { ownerAccountId: ref.ownerAccountId, taskId: ref.taskId, fields: { hold } },
                    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId });
                if (!response.ok) return failure(response.errorCode, response.error);
                const result = response.result as Readonly<{ status?: string; reason?: string }>;
                return result.status === 'applied' ? null : failure(result.reason ?? 'invalid_action_output');
            } catch {
                return t('errors.operationFailed');
            }
        }));
        const reason = failures.find(value => value !== null) ?? null;
        if (mounted.current && lifetime.isCurrent()) {
            setBusy(false);
            setError(reason);
        }
        return reason === null;
    };
    /** New work held or allowed: the lead's chat says so once it was accepted. */
    const hold = async (pieces: readonly WorkPiece[], next: Readonly<{ reason?: string }> | null) => {
        if (!await write(pieces, next) || !lifetime || !sources) return;
        recordSessionWorkEvent({ lifetime, leadSessionId: sources.sessionId, kind: next ? 'paused' : 'allowed',
            helpers: [{ name: props.name, ...(item.open.kind === 'session' ? { sessionId: item.open.sessionId } : {}) }] });
    };
    const paused = held.length > 0;
    const frame = [styles.line, inset === false ? null : styles.inset];
    if (waiting.length === 0) {
        if (pieces.length > 0 || !stopTarget || item.status.bucket !== 'working') return NO_PAUSE;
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
    const reason = held.find(piece => piece.pauseReason)?.pauseReason ?? '';
    const own = held.filter(piece => piece.pausedByMe);
    return {
        paused,
        text: !paused ? null : item.status.bucket === 'working' ? t('stepIn.pause.completes') : t('stepIn.pause.waits', { count: held.length }),
        actions: held.length === waiting.length ? NO_ACTIONS : [{
            id: 'pause-new', testID: `session-work-pause:${item.key}`, title: t('stayInCharge.pauseNew'), subtitle: t('stepIn.pause.what'),
            icon: <Icon name="pause" size={18} color={theme.colors.text.primary} />, disabled: busy,
            onSelect: () => fireAndForget(hold(waiting, {}), { tag: 'WorkHelperPause.pause' }),
        }],
        line: paused || error ? <View testID={`session-work-paused:${item.key}`} style={frame}>
            {paused ? <View style={styles.why}>
                <Icon name="pause" size={14} color={theme.colors.text.secondary} />
                {/* Whoever paused it says why; anybody who may change these Tasks can allow it. */}
                {own.length > 0 ? <View style={styles.field}>
                    <HappierFieldBoxHeightScope heightPx={HAPPIER_PAGE_METRICS.smallControlHeightPx}>
                        <CommitOnBlurField testID={`session-work-pause-reason:${item.key}`} value={reason} placeholder={t('stepIn.pause.sayWhy')}
                            accessibilityLabel={t('stepIn.pause.why')} onCommit={value => write(own, { reason: value.trim() })} />
                    </HappierFieldBoxHeightScope>
                </View> : reason ? <Text variant="meta" style={styles.text}>{reason}</Text> : null}
                <RoundButton testID={`session-work-allow:${item.key}`} size="small" display="secondary" title={t('stayInCharge.allowNew')}
                    loading={busy} onPress={() => fireAndForget(hold(held, null), { tag: 'WorkHelperPause.allow' })} />
            </View> : null}
            {error ? <Text variant="meta" style={styles.error} accessibilityRole="alert">{error}</Text> : null}
        </View> : null,
    };
}

const styles = StyleSheet.create(theme => ({
    line: { alignItems: 'flex-start', gap: theme.space.s8 },
    inset: { paddingBottom: theme.space.s10, paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx, paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
    why: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
    field: { width: 160, minWidth: 0, flexShrink: 1 },
    panel: { alignSelf: 'stretch', paddingHorizontal: 13, paddingTop: 11, paddingBottom: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    ways: { marginTop: theme.space.s10 },
    lead: { color: theme.colors.text.primary, ...Typography.default('semiBold') },
    text: { color: theme.colors.text.secondary, flexShrink: 1 },
    error: { color: theme.colors.state.danger.foreground },
}));
