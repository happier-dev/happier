import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import type { PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { formatElapsedDuration, formatMachineDuration } from '@/components/machines/durationWords';
import { useElapsedMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { WorkItem } from './workProjection';

const HOUR_MS = 3_600_000;

/** How long somebody has been at it ("24 min"). */
function WorkedFor(props: Readonly<{ startedAtMs: number; wholeHours: boolean }>) {
    const ms = useElapsedMs(props.startedAtMs);
    return <Text variant="meta" style={styles.quiet}>{formatMachineDuration(props.wholeHours && ms >= HOUR_MS ? Math.floor(ms / HOUR_MS) * HOUR_MS : ms)}</Text>;
}

/** "No word for 15 minutes", and how many can't go on without it. */
export const describeNoWord = (ms: number, waiting: number | null = 0) => t('stepIn.flow.noWord', { duration: formatElapsedDuration(ms, 'long'), waiting });

/** The same, going on by itself: stands inside a text. */
export function NoWordFor(props: Readonly<{ sinceMs: number; waiting?: number | null; strong?: boolean }>) {
    return <Text style={props.strong ? styles.strong : null}>{describeNoWord(useElapsedMs(props.sinceMs), props.waiting)}</Text>;
}

/** In the place of the time, at whoever gave no word for long. */
export function NoWordMark() {
    return <Icon name="hourglass" size={14} color={useWorkTheme().colors.text} />;
}

/** What a card's whole hours leave out: how long exactly. */
export function describeExactWorkTime(group: PieceGroup, worker: WorkItem | undefined): string | undefined {
    const startedAtMs = group === 'working' ? worker?.timelineStartedAtMs : null;
    const ms = startedAtMs == null ? 0 : Date.now() - startedAtMs;
    return ms >= HOUR_MS ? formatMachineDuration(ms) : undefined;
}

/** While it is worked on: for how long. What came back or asks: since when. What waits says no time. A card has room for whole hours only. */
export function renderWorkTime(group: PieceGroup, item: WorkItem | undefined, worker = item, wholeHours = false) {
    if (group === 'working') {
        if (worker?.quietSinceMs !== undefined) return <NoWordMark />;
        const startedAtMs = worker?.timelineStartedAtMs;
        return startedAtMs == null ? null : <WorkedFor startedAtMs={startedAtMs} wholeHours={wholeHours} />;
    }
    const atMs = item === undefined || group === 'waiting' ? null : item.outcomeAtMs ?? item.atMs;
    return atMs == null ? null : <Text variant="meta" style={styles.quiet}>{formatMoment(atMs, Date.now())}</Text>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    strong: { color: theme.colors.text.primary, fontWeight: '500' },
}));
