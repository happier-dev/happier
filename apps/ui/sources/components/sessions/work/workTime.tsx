import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import type { PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { formatMachineDuration } from '@/components/machines/durationWords';
import { useElapsedMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Text } from '@/components/ui/text/Text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { WorkItem } from './workProjection';

/** How long somebody has been at it ("24 min"). */
function WorkedFor(props: Readonly<{ startedAtMs: number }>) {
    return <Text variant="meta" style={styles.quiet}>{formatMachineDuration(useElapsedMs(props.startedAtMs))}</Text>;
}

/** While it is worked on: for how long. What came back or asks: since when. What waits says no time. */
export function renderWorkTime(group: PieceGroup, item: WorkItem | undefined, worker = item) {
    if (group === 'working') {
        const startedAtMs = worker?.timelineStartedAtMs;
        return startedAtMs == null ? null : <WorkedFor startedAtMs={startedAtMs} />;
    }
    const atMs = item === undefined || group === 'waiting' ? null : item.outcomeAtMs ?? item.atMs;
    return atMs == null ? null : <Text variant="meta" style={styles.quiet}>{formatMoment(atMs, Date.now())}</Text>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
}));
