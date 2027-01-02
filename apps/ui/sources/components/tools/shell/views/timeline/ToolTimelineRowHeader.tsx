import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-sdk/ui/theme-surfaces';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveToolRowPaint } from '../toolRowPaint';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { RowActionDeferredIcon, RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { useCoarsePrimaryPointer, useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import {
    shouldShowTranscriptRowActions,
    shouldShowTranscriptRowPinAction,
} from '@/components/sessions/transcript/transcriptRowActionVisibility';
import { ToolTimelineIconFrame } from './ToolTimelineIconFrame';
import { ICON_SIZE, Icon, type IconName } from '@/components/ui/icons/Icon';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import type { ToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';
import type { ToolHeaderModel } from '../../presentation/buildToolHeaderModel';
import { resolveAskUserQuestionHeaderSubtitle } from '../../presentation/resolveToolHeaderTextPresentation';
import { resolveToolWorkKind } from '../../presentation/toolWorkKind';
import { resolveTranscriptRhythmLayout, resolveTranscriptRunPitchPx } from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';
import { TRANSCRIPT_FOLD_GUTTER_PX } from '@/components/sessions/transcript/fold/TranscriptFoldHeader';
import type { TranscriptFindRowSnapshot } from '@/components/sessions/transcript/find/transcriptFindRowStore';

export const TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID = 'tool-timeline-row-reveal-slot';
export const TOOL_TIMELINE_ROW_PIN_SLOT_TEST_ID = 'tool-timeline-row-pin-slot';
export const TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID = 'tool-timeline-row-hover-host';

const TOOL_TIMELINE_ROW_OPEN_SLOT_WIDTH = 26;
const TOOL_TIMELINE_ROW_REVEAL_ACTION_WIDTH = 28;

export type ToolTimelineRowDensity = 'comfortable' | 'compact';

type IoniconName = IconName;

export type ToolTimelineRowHeaderDisclosure =
    | { behavior: 'hover'; state: 'collapsed' | 'expanded' }
    | { behavior: 'persistent'; state: 'collapsed' | 'expanded' };

/** Reads put the path beside the label, edits in the title. Give either the compact row's full width. */
export function resolveToolTimelineHeaderText(
    { normalizedToolName, title, subtitle, toolForRendering }: Pick<ToolHeaderModel, 'normalizedToolName' | 'title' | 'subtitle' | 'toolForRendering'>,
    detail: ToolViewDetailLevel,
    bodyVisible = detail === 'summary' || detail === 'full',
) {
    const compact = detail === 'title' || detail === 'compact';
    const readPath = (normalizedToolName === 'Read' || normalizedToolName === 'read') && subtitle;
    const kind = resolveToolWorkKind(normalizedToolName);
    const pathTitle = (kind === 'edit' || kind === 'read') && /[\\/]/.test(title);
    const visibleSubtitle = normalizedToolName === 'AskUserQuestion'
        ? resolveAskUserQuestionHeaderSubtitle(toolForRendering, subtitle, detail, bodyVisible)
        : detail === 'title' && !readPath ? null : subtitle;
    return {
        title,
        subtitle: visibleSubtitle,
        compactPath: compact ? readPath || (pathTitle ? title : null) : null,
        wrapTitle: !compact && pathTitle,
        wrapPathDetail: !compact && Boolean(readPath),
    };
}

export const ToolTimelineRowHeader = React.memo(function ToolTimelineRowHeader(props: {
    testID?: string;
    openActionTestID?: string;
    density: ToolTimelineRowDensity;
    icon: React.ReactNode;
    title: string;
    compactPath?: string | null;
    wrapTitle?: boolean;
    wrapPathDetail?: boolean;
    findRanges?: TranscriptFindRowSnapshot['ranges'];
    findRevealBlockId?: string;
    subtitle?: string | null;
    /**
     * The subtitle is a sentence to read whole (a Happier Action's own line): when it does not fit beside the
     * title it drops to its own line under it instead of ending in a one-word ellipsis.
     * `whole` shows every line, for a row whose subtitle a person decides about.
     */
    subtitleWraps?: boolean | 'whole';
    statusText?: string | null;
    /** Why a refused or failed call ended, in words: its own quiet line under the title, so a narrow row never clips it. */
    causeText?: string | null;
    onPress?: (() => void) | null;
    canOpen?: boolean;
    onOpen?: (() => void) | null;
    rightElement?: React.ReactNode | null;
    /**
     * How the call ended (failed, refused, blocked). It closes the row after the reveal slots, so every
     * row's outcome sits in one column that lines up with the group header's own status.
     */
    terminalStatus?: React.ReactNode | null;
    /** The status is a failure with its reason: on a phone every failed row gives it its own line. */
    terminalStatusFails?: boolean;
    /** `terminalStatus` keeps its place on the title's line at every width; the title gives way. */
    terminalStatusOnLine?: boolean;
    /**
     * Hover-revealed row action (the pin). It owns its own reveal slot so a
     * pinned row can keep the pin visible without dragging the open-details
     * icon into view; both slots still follow this header's single hover state.
     */
    revealAction?: React.ReactNode | null;
    /** Keeps `revealAction` visible without hover (a pinned row). */
    revealActionSticky?: boolean;
    disclosure?: ToolTimelineRowHeaderDisclosure | null;
}) {
    const { theme } = useUnistyles();

    const compactPath = props.findRevealBlockId ? null : props.compactPath;
    const showSubtitleInline = !compactPath && Boolean(props.subtitle && String(props.subtitle).trim().length > 0);
    const subtitleWraps = props.wrapPathDetail ? 'whole' : props.subtitleWraps;
    const showStatusInline = Boolean(props.statusText && String(props.statusText).trim().length > 0);
    const canOpen = props.canOpen === true && typeof props.onOpen === 'function';
    const disclosure = props.disclosure ?? null;
    const hoverEnabled = Platform.OS === 'web' && disclosure?.behavior === 'hover' && Boolean(props.onPress);
    const revealAction = props.revealAction ?? null;
    const hasRevealSlot = canOpen || revealAction != null;
    const trackHoverState = hoverEnabled || (Platform.OS === 'web' && (Boolean(props.onPress) || hasRevealSlot));
    // The hover host is the whole header, not the row's pressable: the reveal slots sit beside the
    // pressable, so a pressable-only host hid the open action again as the pointer crossed toward it.
    const { isHovered, hoverIn: handleHoverIn, hoverOut: handleHoverOut, hoverProps } = useRowActionHoverHost();
    const handleOpenPress = React.useCallback((event?: { stopPropagation?: () => void }) => {
        event?.stopPropagation?.();
        props.onOpen?.();
    }, [props]);

    const rowActionVisibility = {
        platformOS: Platform.OS,
        isRowHovered: isHovered,
        coarsePrimaryPointer: useCoarsePrimaryPointer(),
    } as const;
    // A pinned row keeps its pin visible; the open-details icon still waits for
    // hover, so pinning a row does not permanently add chrome to it.
    const pinRevealed = !props.onPress || shouldShowTranscriptRowPinAction({
        ...rowActionVisibility,
        pinned: props.revealActionSticky === true,
    });
    const openRevealed = !props.onPress || shouldShowTranscriptRowActions(rowActionVisibility);

    const chevronSize = props.density === 'compact' ? 16 : 18;
    const disclosureChevronName: IoniconName | null =
        disclosure?.state === 'expanded' ? 'caret-up' : disclosure?.state === 'collapsed' ? 'caret-down' : null;

    return (
        <>
        <View
            testID={TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID}
            {...{ dataSet: themeSurfaceDataSet('tool-row', 'root', 'default') }}
            style={[styles.container, props.terminalStatusOnLine ? styles.containerOneLine : null, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'root', state: 'default' })]}
            onPointerEnter={trackHoverState ? hoverProps.onPointerEnter : undefined}
            onPointerMove={trackHoverState ? hoverProps.onPointerMove : undefined}
            onPointerLeave={trackHoverState ? hoverProps.onPointerLeave : undefined}
        >
            {/* The title and its reveal slots stay one line; only the outcome after them moves beneath. */}
            <View style={styles.titleLine}>
            <Pressable
                testID={props.testID}
                onPress={props.onPress ?? undefined}
                disabled={!props.onPress}
                style={({ pressed }) => [
                    styles.row,
                    pressed && styles.rowPressed,
                ]}
            >
                <View {...{ dataSet: themeSurfaceDataSet('tool-row', 'icon', 'default') }} style={[styles.icon, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'icon', state: 'default' })]}>
                    {disclosure?.behavior === 'persistent' && disclosureChevronName ? (
                        <Icon name={disclosureChevronName} size={chevronSize} color={theme.colors.text.secondary} />
                    ) : hoverEnabled && disclosureChevronName ? (
                        <View style={styles.iconStack}>
                            <View
                                style={[
                                    styles.iconLayer,
                                    isHovered ? styles.iconLayerHidden : null,
                                ]}
                            >
                                <ToolTimelineIconFrame icon={props.icon} />
                            </View>
                            <View
                                style={[
                                    styles.iconLayer,
                                    styles.iconLayerOverlay,
                                    isHovered ? null : styles.iconLayerHidden,
                                ]}
                            >
                                <Icon
                                    name={disclosureChevronName}
                                    size={chevronSize}
                                    color={theme.colors.text.secondary}
                                />
                            </View>
                        </View>
                    ) : (
                        <ToolTimelineIconFrame icon={props.icon} />
                    )}
                </View>
                <View style={[styles.text, subtitleWraps ? styles.textWrapping : null]}>
                    {compactPath ? (
                        <MiddleEllipsisText
                            dataSet={themeSurfaceDataSet('tool-row', 'title', 'default')}
                            style={[styles.title, styles.titleCompact, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'title', state: 'default' })]}
                            value={compactPath.replaceAll('\\', '/')}
                            accessibilityLabel={compactPath === props.title ? props.title : `${props.title} ${compactPath}`}
                            highlightRanges={props.findRanges?.(compactPath === props.title ? 'tool-title' : 'tool-subtitle')}
                        />
                    ) : (
                        <Text
                            {...{ dataSet: themeSurfaceDataSet('tool-row', 'title', 'default') }}
                            style={[styles.title, showSubtitleInline || showStatusInline ? styles.titleBesideDetail : null, props.density === 'compact' ? styles.titleCompact : null, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'title', state: 'default' })]}
                            numberOfLines={props.wrapTitle || props.findRevealBlockId === 'tool-title' ? undefined : 1}
                        >
                            {props.findRanges?.('tool-title')?.length ? <FindHighlightedText text={props.title} ranges={props.findRanges?.('tool-title')} /> : props.title}
                        </Text>
                    )}
                    {showSubtitleInline ? (
                        <Text {...{ dataSet: themeSurfaceDataSet('tool-row', 'detail', 'default') }} style={[styles.subtitleInline, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'detail', state: 'default' })]} numberOfLines={props.findRevealBlockId === 'tool-subtitle' ? undefined : subtitleWraps === 'whole' ? undefined : subtitleWraps ? 3 : 1}>
                            {props.findRanges?.('tool-subtitle')?.length ? <FindHighlightedText text={props.subtitle!} ranges={props.findRanges?.('tool-subtitle')} /> : props.subtitle}
                        </Text>
                    ) : null}
                    {showStatusInline ? (
                        <Text {...{ dataSet: themeSurfaceDataSet('tool-row', 'detail', 'default') }} style={[styles.statusInline, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'detail', state: 'default' })]} numberOfLines={props.findRevealBlockId === 'tool-status' ? undefined : 1}>
                            {' · '}{props.findRanges?.('tool-status')?.length ? <FindHighlightedText text={props.statusText!} ranges={props.findRanges?.('tool-status')} /> : props.statusText}
                        </Text>
                    ) : null}
                </View>
                {props.rightElement ? <View style={styles.actions}>{props.rightElement}</View> : null}
            </Pressable>
            {hasRevealSlot ? (
                <View style={styles.revealSlotGroup}>
                    {revealAction != null ? (
                        <RowActionRevealSlot
                            revealed={pinRevealed}
                            reserveWidth={TOOL_TIMELINE_ROW_REVEAL_ACTION_WIDTH}
                            style={styles.revealSlot}
                            onFocus={trackHoverState ? handleHoverIn : undefined}
                            onBlur={trackHoverState ? handleHoverOut : undefined}
                            testID={TOOL_TIMELINE_ROW_PIN_SLOT_TEST_ID}
                        >
                            {revealAction}
                        </RowActionRevealSlot>
                    ) : null}
                    {canOpen ? (
                        <RowActionRevealSlot
                            revealed={openRevealed}
                            reserveWidth={TOOL_TIMELINE_ROW_OPEN_SLOT_WIDTH}
                            style={styles.revealSlot}
                            onFocus={trackHoverState ? handleHoverIn : undefined}
                            onBlur={trackHoverState ? handleHoverOut : undefined}
                            testID={TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID}
                        >
                            <Pressable
                                testID={props.openActionTestID}
                                onPress={handleOpenPress}
                                accessibilityRole="button"
                                accessibilityLabel={t('toolView.open')}
                                style={({ pressed }) => [styles.open, pressed && styles.openPressed]}
                            >
                                <RowActionDeferredIcon size={ICON_SIZE.xs}>
                                    <Icon name="arrow-square-out" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                                </RowActionDeferredIcon>
                            </Pressable>
                        </RowActionRevealSlot>
                    ) : null}
                </View>
            ) : null}
            </View>
            {props.terminalStatus ? (
                <Pressable
                    testID="tool-timeline-row-status-slot"
                    onPress={props.onPress ?? undefined}
                    disabled={!props.onPress}
                    style={[styles.terminalStatusSlot, props.terminalStatusFails ? styles.terminalFailureSlot : null, props.terminalStatusOnLine ? styles.terminalStatusSlotOneLine : null]}
                >
                    {props.terminalStatus}
                </Pressable>
            ) : null}
        </View>
        {props.causeText ? (
            <Text testID="tool-timeline-row-cause" style={styles.cause}>{props.causeText}</Text>
        ) : null}
        </>
    );
});

const styles = StyleSheet.create((theme, rt) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s6,
        rowGap: theme.space.s2,
        // Phones recompose: when the title and how the call ended do not share one line, the outcome moves
        // beneath (still at the trailing edge) so the tool title stays whole instead of ending in an ellipsis (C10b).
        // Wider, the outcome always stands on the row, so a group's rows show it in one place.
        // It stays in this style: on web, two merged styles that both read the theme or the width stop following a resize.
        flexWrap: resolveTranscriptRhythmLayout(rt.breakpoint) === 'phone' ? 'wrap' : 'nowrap',
    },
    containerOneLine: {
        flexWrap: 'nowrap',
    },
    titleLine: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    terminalStatusSlot: {
        marginLeft: 'auto',
        // The title and its subtitle keep priority on a narrow row: the status shrinks (and ellipsizes) after
        // taking at most half of it, instead of leaving the title a few characters. Wider, a long title gives way.
        flexShrink: resolveTranscriptRhythmLayout(rt.breakpoint) === 'phone' ? 1 : 0,
        minWidth: 0,
        maxWidth: '50%',
        // The outcome fills the slot (its own content right-aligned) so a narrow slot ellipsizes its word rather than
        // letting it spill over the row's actions.
        alignItems: 'stretch',
        justifyContent: 'center',
    },
    terminalStatusSlotOneLine: {
        flexShrink: 0,
    },
    terminalFailureSlot: resolveTranscriptRhythmLayout(rt.breakpoint) === 'phone'
        // Under the title, like the cause line: short and long reasons start at one edge.
        ? { flexBasis: '100%', maxWidth: '100%', alignItems: 'flex-start', paddingLeft: TRANSCRIPT_FOLD_GUTTER_PX + theme.space.s6, paddingBottom: theme.space.s4 } : {},
    cause: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        // Under the title: the icon column and its gap, so the cause reads as part of the row.
        paddingLeft: TRANSCRIPT_FOLD_GUTTER_PX + theme.space.s6,
        paddingBottom: theme.space.s4,
    },
    row: {
        // Sized from its content (not a zero basis) so a narrow row shares the shortfall with the terminal status
        // instead of handing the status its whole half first and leaving the title a few characters.
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 0,
        paddingVertical: 0,
        gap: theme.space.s6,
        borderRadius: 10,
        // A run row: the transcript's one run pitch at every density, with no vertical padding
        // (`messageActionNeighbourGap.ts`). Density sizes the glyph and title, not the row.
        minHeight: resolveTranscriptRunPitchPx(resolveTranscriptRhythmLayout(rt.breakpoint)),
    },
    rowPressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    icon: {
        width: TRANSCRIPT_FOLD_GUTTER_PX,
        height: TRANSCRIPT_FOLD_GUTTER_PX,
        alignItems: 'center',
        justifyContent: 'center',
    },
    iconStack: {
        position: 'relative',
        width: 18,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
    },
    iconLayer: {
        opacity: 1,
    },
    iconLayerOverlay: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    iconLayerHidden: {
        opacity: 0,
    },
    text: {
        flex: 1,
        flexDirection: 'row',
        minWidth: 0,
        alignItems: 'center',
        justifyContent: 'flex-start',
        gap: theme.space.s8,
        fontSize: 13,
    },
    textWrapping: {
        flexWrap: 'wrap',
        rowGap: 0,
    },
    title: {
        ...Typography.variant('body', 'semiBold'),
        color: resolveToolRowPaint(theme, 'title').foreground.color,
        // The title keeps its width and the subtitle gives way first. Alone on its line it may use the whole line
        // and ends in an ellipsis only when that is full, so the row never pushes past its edge (C10b).
        flexShrink: 0,
        maxWidth: '100%',
    },
    titleBesideDetail: {
        // With a subtitle or status beside it, the title leaves that detail some room (lab `.l12-tl .tt`).
        maxWidth: '70%',
    },
    titleCompact: {
        fontSize: 13,
        lineHeight: 18,
    },
    subtitleInline: {
        // Counts and durations change while a call runs; equal-width digits keep the line still.
        fontVariant: ['tabular-nums'],
        ...Typography.variant('body'),
        color: resolveToolRowPaint(theme, 'detail').foreground.color,
        minWidth: 0,
        flexShrink: 1,
    },
    statusInline: {
        ...Typography.variant('body'),
        color: resolveToolRowPaint(theme, 'detail').foreground.color,
        minWidth: 0,
        flexShrink: 1,
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minWidth: 0,
        flexShrink: 1,
        justifyContent: 'flex-end',
    },
    revealSlotGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
    },
    revealSlot: {
        alignItems: 'center',
        justifyContent: 'flex-end',
    },
    open: {
        padding: theme.space.s4,
        borderRadius: 10,
    },
    openPressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
}));
