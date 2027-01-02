import * as React from 'react';
import { HappierWorkSummary } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { Typography } from '@/constants/Typography';

import { useAgentActivityClockNow, useWorkRelativeTime } from './agentActivityClock';
import {
    formatAgentActivityElapsed,
    type SessionAgentActivityPresentation,
} from './sessionAgentActivityPresentation';

/**
 * One unit of Session agent work, drawn the same way everywhere (agents lab AG1).
 *
 * Deliberately a LEAF, not a card: it owns the identity block — the Agent's mark with its state in
 * the corner (a live ring while working, an amber dot while it waits on a person), the title, and
 * one line that says where it stands — and nothing else: no surface, no padding, no press
 * behaviour. The roster row, the Details overview card and a conversation's run reference each wrap
 * it in their own geometry.
 *
 * **One line, one loud fact.** The subtitle leads with the fact that matters: what the agent needs
 * from you, how long it has been working (a live clock), or how it ended — in the one work-status
 * treatment, so a timeout asks for attention and a failure reads as trouble here as on every surface.
 * The remaining facts follow quietly and give way first: how it ended or how long it runs stays whole.
 * Nothing is a pill: a dense roster of pills cannot be scanned.
 *
 * The leaf's anatomy is the shared `HappierWorkSummary` (`@happier-dev/plugin-ui/presentation`, the
 * owner plugin authors use too); this binding supplies core's Agent mark, activity spinner, live
 * clock, theme and text owner, and decides which fact leads.
 */

/**
 * A pane row's mark tile: the Agent mark is drawn at a little over half of it (`ExecutionRunAgentMark`), so this tile
 * draws the column's 16 px glyph, centred in the row's 20 px glyph box (it overhangs the box evenly, unseen).
 */
const MARK_SIZE = 28;

/** A running clock, re-rendering only itself once a second. */
const ElapsedClock = React.memo((props: Readonly<{ startedAtMs: number; testID?: string }>) => {
    const nowMs = useAgentActivityClockNow();
    return (
        <Text testID={props.testID} style={[Typography.tabular(), workStatusWordStyle('neutral')]}>
            {formatAgentActivityElapsed(nowMs - props.startedAtMs)}
        </Text>
    );
});

const RelativeClock = React.memo((props: Readonly<{ atMs: number }>) => {
    const value = useWorkRelativeTime(props.atMs);
    return value;
});

export const SessionAgentActivitySummary = React.memo((props: Readonly<{
    presentation: SessionAgentActivityPresentation;
    /** Prefix for this instance's test ids, so a host keeps its existing addressing. */
    testID?: string;
    /** Dates a waiting or finished row (the roster): at the trailing edge, or ending its line where the state word stands there. */
    showTime?: boolean;
    /**
     * The owner's state word at the trailing edge (Work rows, unified-work lab `session-A`): the row
     * then says where the work stands once, on the right, and the line keeps only its facts.
     */
    trailingState?: Readonly<{ word: string; tone: 'neutral' | 'attention' | 'danger' }>;
    /** The owner's status mark at the trailing edge, where a working row has neither time nor word. */
    trailingMark?: React.ReactNode;
    /** Said in place of the facts. */
    said?: React.ReactNode;
    /** Drawn in place of the Agent's mark and of what turns at it. */
    mark?: React.ReactNode;
    /** Where the title's distinguishing end starts; that end stays whole when the row truncates. */
    titleTailStart?: number;
}>) => {
    const { theme } = useUnistyles();
    const workTheme = useWorkTheme();
    const { presentation, testID } = props;
    const { phase } = presentation;

    // Running is said by the ring and the clock; any other in-progress state (queued, starting,
    // blocked on a dependency) is still named, because the ring alone would claim it is working.
    const trailingState = props.trailingState ?? null;
    const lead = trailingState ? null : phase === 'attention' && presentation.attention
        ? <Text testID={testID ? `${testID}:state:label` : undefined} style={workStatusWordStyle('attention')}>{presentation.attention.label}</Text>
        : phase === 'live' && presentation.statusShownByActivity !== true
            ? <Text testID={testID ? `${testID}:state:label` : undefined}>{presentation.statusLabel}</Text>
            : null;
    const ending = !trailingState && (phase === 'finished' || phase === 'idle') && presentation.statusLabel !== ''
        ? (
            <Text
                testID={testID ? `${testID}:state:label` : undefined}
                style={workStatusWordStyle(presentation.statusTone)}
            >
                {presentation.statusLabel}
            </Text>
        )
        : phase === 'live' && presentation.startedAtMs !== null
            ? <ElapsedClock startedAtMs={presentation.startedAtMs} testID={testID ? `${testID}:elapsed` : undefined} />
            : null;
    const facts: React.ReactNode[] = [];
    if (lead) facts.push(lead);
    if (props.said !== undefined) facts.push(props.said);
    else for (const fact of presentation.facts) facts.push(fact);
    const trailingTime = props.showTime === true && phase !== 'live' && presentation.atMs !== null
        ? <RelativeClock atMs={presentation.atMs} />
        : null;

    return (
        <HappierWorkSummary
            testID={testID}
            accessibilityLabel={presentation.accessibilityLabel}
            title={presentation.title}
            titleTailStart={props.titleTailStart}
            phase={phase === 'idle' ? 'finished' : phase}
            mark={props.mark ?? <ExecutionRunAgentMark agentId={presentation.agentId} iconName={presentation.iconName} size={MARK_SIZE} />}
            liveIndicator={props.mark ? null : <ActivitySpinner size={9} color={theme.colors.text.secondary} />}
            facts={facts}
            factsTail={ending ?? (trailingState ? trailingTime : null)}
            trailingTime={trailingState ? null : trailingTime}
            unread={presentation.unread}
            trailingState={trailingState}
            trailingMark={props.trailingMark}
            theme={workTheme}
            host={WORK_HOST}
        />
    );
});
