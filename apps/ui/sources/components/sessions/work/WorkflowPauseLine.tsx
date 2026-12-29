import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowRunControlSubmit } from '@/components/workflows/run/useWorkflowRunControlSubmit';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { t } from '@/text';

import type { WorkRowAction } from './WorkRowEnd';
import type { WorkItem, WorkWorkflowPause } from './workProjection';

/** What a pause of this one Workflow holds and who goes on: the work under way inside it, and helpers outside it. */
export function describeWorkflowPause(pause: WorkWorkflowPause): string {
    return [
        pause.workingWithinCount > 0 ? t('stayInCharge.insideFinish', { count: pause.workingWithinCount }) : t('stayInCharge.insideNone'),
        pause.workingBesideCount > 0 ? t('stayInCharge.besideGoOn', { count: pause.workingBesideCount }) : null,
    ].filter(Boolean).join(' ');
}

/**
 * New work of a running Workflow, held and allowed again from its Work row. The menu says before the press what the
 * line under the row says after it.
 */
export function useWorkflowPauseControl(item: WorkItem): Readonly<{
    actions: readonly WorkRowAction[];
    state: Pick<WorkItem['status'], 'word' | 'tone'> | null;
    line: React.ReactNode;
}> {
    const pause = item.workflowPause ?? null;
    const accountLifetime = useActiveServerAccountScopeLifetime(pause !== null);
    const { submitControl, pendingControl, controlError } = useWorkflowRunControlSubmit({
        runId: pause?.runId ?? null, revision: pause?.expectedRevision, accountLifetime, canEdit: pause !== null,
    });
    if (!pause) return NO_CONTROL;
    const paused = pause.action === 'resume';
    return {
        actions: paused ? NO_ACTIONS : [{
            id: 'pause-new', testID: `session-work-pause:${item.key}`, title: t('stayInCharge.pauseNew'), subtitle: describeWorkflowPause(pause),
            disabled: pendingControl !== null, onSelect: () => { void submitControl('pause'); },
        }],
        state: paused ? { word: t('stayInCharge.newPaused'), tone: 'neutral' } : null,
        line: paused || controlError ? <View testID={`session-work-paused:${item.key}`} style={styles.line}>
            <Text variant="meta" style={controlError ? styles.refused : styles.text}>{controlError ? controlError.message : describeWorkflowPause(pause)}</Text>
            {paused ? <RoundButton testID={`session-work-allow:${item.key}`} size="small" display="secondary" title={t('stayInCharge.allowNew')}
                loading={pendingControl === 'resume'} onPress={() => { void submitControl('resume'); }} /> : null}
        </View> : null,
    };
}

const NO_ACTIONS: readonly WorkRowAction[] = [];
const NO_CONTROL = { actions: NO_ACTIONS, state: null, line: null } as const;

const styles = StyleSheet.create(theme => ({
    line: {
        alignItems: 'flex-start', gap: theme.space.s8, paddingBottom: theme.space.s10,
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx, paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
    },
    text: { color: theme.colors.text.secondary },
    refused: { color: theme.colors.state.danger.foreground },
}));
