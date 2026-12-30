import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import type { HappierHitReach } from '@happier-dev/plugin-ui/environment';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';

import type { ToolCallMessage } from "@happier-dev/session-core/messages";
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import type { TranscriptToolChromeCommon } from '@/components/sessions/transcript/transcriptSessionCommon';

import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { resolveInactiveSessionToolCallFailure } from '@/components/tools/shell/permissions/resolveInactiveSessionToolCallFailure';

import type { GroupedToolCallChromeMode } from './groupedToolCallRowRenderDecision';
import { Icon } from '@/components/ui/icons/Icon';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { workStatusGlyphColor } from '@/components/work/status/workStatusTreatment';
import { shouldShowToolCallsGroupStatusIndicator } from '../resolveToolCallsGroupPresentation';

export type ToolCallsGroupChromeVariant = 'cards' | 'feed' | 'feed_background';
export type ToolCallsGroupUnitPosition = 'header' | 'middle' | 'footer';
import type { ToolCallsGroupStatus, ToolCallsGroupSummary } from '../resolveToolCallsGroupPresentation';
import { TranscriptFoldHeader, TRANSCRIPT_FOLD_CARET_SIZE_PX } from '@/components/sessions/transcript/fold/TranscriptFoldHeader';
import { TranscriptActivityLineRow } from '@/components/sessions/transcript/TranscriptSessionActivityLine';
import { useHeldRunningCall, type ToolCallsGroupRunningCall } from '../toolCallsGroupRunLine';
export { resolveToolCallsGroupSummary, type ToolCallsGroupStatus, type ToolCallsGroupSummary } from '../resolveToolCallsGroupPresentation';

export function resolveToolCallsGroupChromeVariant(
    toolChromeCommon: TranscriptToolChromeCommon,
): ToolCallsGroupChromeVariant {
    if (toolChromeCommon.toolViewTimelineChromeMode !== 'activity_feed') return 'cards';
    return toolChromeCommon.transcriptToolCallsGroupShowBackground === true ? 'feed_background' : 'feed';
}

export function toolCallsGroupChromeModeForVariant(
    variant: ToolCallsGroupChromeVariant,
): GroupedToolCallChromeMode {
    return variant === 'cards' ? 'cards' : 'activity_feed';
}

export function resolveToolCallMessageForSession(
    message: ToolCallMessage,
    interaction: Pick<TranscriptInteraction, 'permissionDisabledReason' | 'machineOffline' | 'processLost'>,
): ToolCallMessage {
    const nextTool = resolveInactiveSessionToolCallFailure({
        tool: message.tool,
        permissionDisabledReason: interaction.permissionDisabledReason,
        machineOffline: interaction.machineOffline,
        processLost: interaction.processLost,
    });
    if (nextTool === message.tool) return message;
    return { ...message, tool: nextTool };
}

export function resolveToolCallsGroupUnitContainerStyle(
    variant: ToolCallsGroupChromeVariant,
    position: ToolCallsGroupUnitPosition,
): StyleProp<ViewStyle> {
    const pieces: StyleProp<ViewStyle>[] = [unitStyles.container];
    if (variant === 'cards') {
        pieces.push(unitStyles.unitCards);
        if (position === 'header') pieces.push(unitStyles.unitCardsHeaderCap);
        if (position === 'footer') pieces.push(unitStyles.unitCardsFooterCap);
        return pieces;
    }
    if (variant === 'feed_background') {
        pieces.push(unitStyles.unitFeedBackground);
        if (position === 'header') pieces.push(unitStyles.unitFeedBackgroundHeaderCap);
        if (position === 'footer') pieces.push(unitStyles.unitFeedBackgroundFooterCap);
        return pieces;
    }
    pieces.push(unitStyles.unitFeed);
    return pieces;
}

/**
 * Per-unit row frame: every unit carries the grouped card's horizontal margin and
 * width constraint; the card's single container chrome is split into position caps
 * (header top cap / square middle / footer bottom cap) so streamed appends never
 * re-style an existing row.
 */
export function ToolCallsGroupUnitRowFrame(props: Readonly<{
    variant: ToolCallsGroupChromeVariant;
    position: ToolCallsGroupUnitPosition;
    unitTestID: string;
    children: React.ReactNode;
}>) {
    const centeredContentMaxWidthStyle = useLayoutMaxWidthStyle();

    return (
        <View style={unitStyles.centered}>
            <View style={[unitStyles.centeredContent, centeredContentMaxWidthStyle]}>
                <View
                    testID={props.unitTestID}
                    style={resolveToolCallsGroupUnitContainerStyle(props.variant, props.position)}
                >
                    {props.children}
                </View>
            </View>
        </View>
    );
}

/**
 * Gutter-line + body-indent scaffold for middle unit rows (tool / expand rows).
 * Each row renders its own full-height gutter-line segment; together the segments
 * recompose the grouped card's continuous line. The line now terminates at the
 * footer boundary instead of 7px above it (accepted sub-pixel-class deviation).
 */
export function ToolCallsGroupUnitRowScaffold(props: Readonly<{ children: React.ReactNode }>) {
    return (
        <View style={unitStyles.scaffoldRow}>
            <View style={unitStyles.scaffoldGutter}>
                <View testID="transcript-tool-calls-unit-gutter-line" style={unitStyles.scaffoldGutterLine} />
            </View>
            <View style={unitStyles.scaffoldBody}>{props.children}</View>
        </View>
    );
}

/**
 * The grouped tool-calls header row: icon, title + count, status indicator, and the
 * disclosure affordance in both states. Shared between the whole-card
 * ToolCallsGroupView and the per-unit header row.
 */
/** One word per outcome: the header says what the failed row says, and both outcomes when the group has both. */
export function resolveGroupFailureLabel(outcomes: ToolCallsGroupSummary | undefined): string {
    if (outcomes && outcomes.failed > 0 && outcomes.refused > 0) {
        if (outcomes.refusalLabel) return `${t('toolView.actionOutcome.failed')}: ${outcomes.failed} · ${outcomes.refusalLabel}: ${outcomes.refused}`;
        return t('toolView.actionOutcome.mixed', { failed: outcomes.failed, refused: outcomes.refused });
    }
    return outcomes?.failuresAreActionOutcomes ? t('toolView.actionOutcome.failed') : t('common.error');
}

export const ToolCallsGroupHeaderChrome = React.memo(function ToolCallsGroupHeaderChrome(props: Readonly<{
    chromeMode: GroupedToolCallChromeMode;
    status: ToolCallsGroupStatus;
    /** How many calls failed or were refused, so the header names the outcomes the rows show. */
    outcomes?: ToolCallsGroupSummary;
    count: number;
    expanded: boolean;
    onToggleExpanded: () => void;
    showToolCalls?: boolean;
    hasVisibleTools: boolean;
    /** How far the header's hit area may reach past its drawn box, where a neighbour contends for the room. */
    hitReach?: HappierHitReach;
    /** The group as one line (`toolCallsGroupRunLine.ts`, #996): a digest title, and the call in flight. */
    runLine?: Readonly<{ title: string | null; count: number; running: ToolCallsGroupRunningCall | null }>;
}>) {
    const { theme } = useUnistyles();
    const terminalStatusLabel =
        props.status === 'error'
            ? resolveGroupFailureLabel(props.outcomes)
            : props.status === 'refused'
                ? props.outcomes?.refusalLabel ?? t('toolView.actionOutcome.refused')
                : props.status === 'permission_denied'
                ? props.outcomes?.singleWriteRefusalLabel ?? t('errors.permissionDenied')
                : props.status === 'stopped' ? t('machineGuard.session.stopped')
                : props.status === 'machine_offline' ? props.outcomes?.machinePowerWord ?? t('sessionWork.workerFollow.offline')
                : null;

    // A fast call keeps the line for its hold. A stopped or unsuccessful group clears it immediately.
    const runLine = terminalStatusLabel === null ? props.runLine : undefined;
    const running = useHeldRunningCall(runLine?.running ?? null, terminalStatusLabel === null);
    const title = runLine?.title ?? t('session.toolCalls');
    const count = runLine?.count ?? props.count;
    const showCount = runLine?.title == null && count > 0;

    const refusalAlreadyVisible = props.chromeMode === 'activity_feed'
        && props.hasVisibleTools
        && props.outcomes?.singleWriteRefusalLabel !== undefined;
    const status = !refusalAlreadyVisible && shouldShowToolCallsGroupStatusIndicator(props) ? (
        terminalStatusLabel ? (
            <ToolOutcomeStatus
                testID={`tool-calls-group-status:${props.status}`}
                label={terminalStatusLabel}
                glyph={props.status === 'error' ? 'warning-circle' : 'minus-circle'}
                tone={props.status === 'refused' || props.status === 'stopped' || props.status === 'machine_offline' ? 'quiet' : 'danger'}
            />
        ) : (
            <View testID={`tool-calls-group-status:${props.status}`} style={chromeStyles.statusIconRight}>
                {props.status === 'running' ? (
                    <ActivitySpinner size={iconMatchedSpinnerSize(GROUP_STATUS_ICON_SIZE_PX)} color={workStatusGlyphColor(theme.colors, 'neutral')} />
                ) : (
                    // Done is quiet: the group's check stays in the ink.
                    <Icon name="check-circle" size={GROUP_STATUS_ICON_SIZE_PX} color={workStatusGlyphColor(theme.colors, 'neutral')} />
                )}
            </View>
        )
    ) : null;

    // The header is the group's disclosure in both states: the transcript's one fold row, its caret turned by its state.
    // While no row shows the call in flight, one live line under it names that call and updates in place.
    return (
        <View>
            <TranscriptFoldHeader
                testID="transcript-tool-calls-header"
                caretTestID="transcript-tool-calls-header-caret"
                accessibilityLabel={showCount ? `${title}: ${count}` : title}
                expanded={props.expanded}
                onToggle={props.onToggleExpanded}
                pressFeedback={props.chromeMode === 'activity_feed' ? 'fill' : 'dim'}
                {...(props.hitReach === undefined ? {} : { hitReach: props.hitReach })}
                leading={<Icon name="wrench" size={16} color={theme.colors.text.secondary} />}
                title={(
                    <Text style={chromeStyles.title} numberOfLines={1}>
                        {title}
                        {showCount ? <Text style={chromeStyles.subtitle}> · {count}</Text> : null}
                    </Text>
                )}
                trailing={status}
            />
            {running ? (
                <TranscriptActivityLineRow
                    testID="transcript-tool-calls-running"
                    words={running.name}
                    sinceMs={running.startedAt}
                    animate={true}
                />
            ) : null}
        </View>
    );
});

export { ToolCallsGroupExpandMoreChrome } from './ToolCallsGroupExpandMoreChrome';

const GROUP_STATUS_ICON_SIZE_PX = 16;

/**
 * The header ends in its caret, so its status stops this far from the group's edge. The rows under it
 * end here too, which puts every outcome (header and rows) in one column.
 */
export function groupTrailingColumnPx(space: Readonly<{ s8: number }>): number {
    return TRANSCRIPT_FOLD_CARET_SIZE_PX + space.s8;
}

const chromeStyles = StyleSheet.create((theme) => ({
    title: {
        flexGrow: 1,
        color: theme.colors.text.secondary,
        ...Typography.variant('body', 'semiBold'),
    },
    // The count is a quiet fact after the title: the title's size, not its weight, in the quietest ink (lab `.tt .n`).
    subtitle: {
        color: theme.colors.text.tertiary,
        ...Typography.variant('body'),
    },
    statusIconRight: {
        width: GROUP_STATUS_ICON_SIZE_PX,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

const unitStyles = StyleSheet.create((theme) => ({
    centered: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'center',
    },
    centeredContent: {
        flexGrow: 1,
        flexBasis: 0,
    },
    container: {
        marginHorizontal: theme.space.s16,
    },
    unitCards: {
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors),
    },
    unitCardsHeaderCap: {
        borderTopLeftRadius: theme.borderRadius.xl,
        borderTopRightRadius: theme.borderRadius.xl,
        overflow: 'hidden',
    },
    unitCardsFooterCap: {
        borderBottomLeftRadius: theme.borderRadius.xl,
        borderBottomRightRadius: theme.borderRadius.xl,
        overflow: 'hidden',
    },
    unitFeed: {
        backgroundColor: 'transparent',
    },
    unitFeedBackground: {
        backgroundColor: glassContentFill(theme.colors.feed?.card?.background ?? theme.colors.surface.elevated, theme.colors),
        paddingHorizontal: theme.space.s10,
    },
    unitFeedBackgroundHeaderCap: {
        borderTopLeftRadius: theme.borderRadius.xl,
        borderTopRightRadius: theme.borderRadius.xl,
        overflow: 'hidden',
        paddingTop: theme.space.s6,
    },
    unitFeedBackgroundFooterCap: {
        borderBottomLeftRadius: theme.borderRadius.xl,
        borderBottomRightRadius: theme.borderRadius.xl,
        overflow: 'hidden',
        paddingBottom: theme.space.s6,
    },
    scaffoldRow: {
        flexDirection: 'row',
        alignItems: 'stretch',
    },
    scaffoldGutter: {
        width: 18,
        alignItems: 'center',
    },
    scaffoldGutterLine: {
        flex: 1,
        width: 2,
        borderRadius: 2,
        backgroundColor: theme.colors.message.event.foreground,
        opacity: 0.1,
    },
    scaffoldBody: {
        flex: 1,
        minWidth: 0,
        paddingLeft: theme.space.s6,
        paddingRight: groupTrailingColumnPx(theme.space),
    },
}));
