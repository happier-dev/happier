import { PaneMainRestoreChip, usePaneMainRestoreChipVisible } from './mainColumn/PaneMainColumnControls';
import { useContainingGlassSurfaceGroup } from '@/components/ui/glass/GlassSurface';
import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type StyleProp, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBreadcrumb, HappierPressable, HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_PAGE_METRICS, HAPPIER_PAGE_TEXT, HAPPIER_PRESS_FEEDBACK_V1, happierPageTextMetrics, useHappierMaterialColorResolver, useHappierTextPresentation, type HappierBreadcrumbItem } from '@happier-dev/plugin-ui/presentation';
import type { PluginUiDetailsPanePresentation } from '@happier-dev/plugin-ui/advanced';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { BACK_GLYPH_INK_INSET_PX, DefaultBackButton } from '@/components/navigation/Header';
import { useHeaderControlMetrics, type HeaderControlMetrics } from '@/components/ui/icons/iconButtonGlyphSize';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import {
    HEADER_BAND_HORIZONTAL_PADDING_PX,
    HEADER_BAND_SUBTITLE_TEXT,
    HEADER_BAND_TITLE_TEXT,
} from '@/components/ui/layout/headerBand';
import { pageTitleTypography, usePageTitleMaxLines } from '@/components/ui/layout/pageTitleTypography';
import { Text } from '@/components/ui/text/Text';
import { capHostFontScale, TextGrowthCapContext } from '@/components/ui/text/textGrowthCap';
import { Typography } from '@/constants/Typography';
import { useLocalSetting } from '@/sync/store/hooks';
import { t } from '@/text';
import { useHeaderHeight } from '@/utils/platform/responsive';
import { usePresentationWindowFontScale } from '@/utils/platform/useWindowWidth';

import type { PaneHeaderLine, PaneHeaderLineSegment } from './paneHeaderSlot';
import { PaneHeaderShade } from './paneHeaderScroll';
import { PANE_HEADER_BAND_TRAILING_PADDING_PX, resolvePaneHeaderColumnMaxWidthPx } from './paneHeaderColumn';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';

export type { PaneHeaderLine, PaneHeaderLineSegment } from './paneHeaderSlot';

const NO_BREAK_SPACE = '\u00A0';

/** `+4 −2` reads as one fact: two change counts in a row are spaced, not dotted. */
function isToneSegment(segment: PaneHeaderLineSegment): boolean {
    return typeof segment !== 'string' && 'tone' in segment;
}

function isLinkSegment(segment: PaneHeaderLineSegment): boolean {
    return typeof segment !== 'string' && ('icon' in segment || 'link' in segment || 'failure' in segment) && segment.onPress !== undefined;
}

function readSegmentText(segment: PaneHeaderLineSegment): string {
    return typeof segment === 'string' ? segment : segment.text;
}

function isShrinkSegment(segment: PaneHeaderLineSegment): boolean {
    return typeof segment !== 'string' && 'shrink' in segment && segment.shrink === true;
}

/** A fact that has not arrived: it holds its room on the line and is neither seen nor spoken. */
function isPendingSegment(segment: PaneHeaderLineSegment): boolean {
    return typeof segment !== 'string' && 'pending' in segment;
}

function readSpokenLine(segments: readonly PaneHeaderLineSegment[]): string {
    return segments.filter(segment => !isPendingSegment(segment)).map(readSegmentText).join(', ');
}

const PENDING_FACT_STYLE = { opacity: 0 } as const;
/** The pending fact's box, separator included, is out of the accessibility tree (native reads each text node). */
const PENDING_FACT_HIDDEN = { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } as const;

/** A phone's large header gives its facts up to two lines; the band keeps one. */
const LARGE_FACTS_LINES = 2;
/** Where a folder path takes the first line, what ends the facts (who changed the file) keeps a line of its own to wrap to. */
const LARGE_PATH_FACTS_LINES = LARGE_FACTS_LINES + 1;

/**
 * The height of one line of facts as the facts' own text lays out. The row clips to whole lines of
 * this height, so it must follow everything that enlarges that text: the in-app text size, the OS
 * font scale and a browser's minimum font size, which no style value sees. A hidden one-line probe
 * in the facts' style reports the laid-out line; until its first layout the row uses the
 * type-scale line at the known scales, which is the same height at the default text size.
 */
function useFactsLine(large: boolean, probeStyle: StyleProp<TextStyle>): Readonly<{ lineHeight: number; probe: React.ReactNode }> {
    const uiFontScale = useLocalSetting('uiFontScale');
    const { metricScale } = useHappierTextPresentation({ textScale: uiFontScale });
    const fontScale = capHostFontScale(usePresentationWindowFontScale(), React.useContext(TextGrowthCapContext));
    const hostScale = Platform.OS === 'web' ? 1 : fontScale;
    const estimate = (large ? happierPageTextMetrics('meta').lineHeight : HEADER_BAND_SUBTITLE_TEXT.lineHeight) * metricScale * hostScale;
    const [measured, setMeasured] = React.useState<number | null>(null);
    // A hidden pane reads 0; keep the last laid-out line.
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { height } = event.nativeEvent.layout;
        if (height > 0) setMeasured(height);
    }, []);
    const probe = (
        <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
            numberOfLines={1} onLayout={onLayout} style={[probeStyle, stylesheet.factsProbe]}>{NO_BREAK_SPACE}</Text>
    );
    return { lineHeight: measured ?? estimate, probe };
}

/**
 * The pane header's live line (a leading mark, then real nouns joined by " · "). One owner for the
 * band's line and for any host that states the same facts inline, such as the Session Board tab.
 */
export const PaneHeaderLineView = React.memo(function PaneHeaderLineView(props: Readonly<{
    line: PaneHeaderLine | null;
    large?: boolean;
    testID?: string;
    /** An inline affordance belonging to the final fact (copying its identifier). */
    lineEnd?: React.ReactNode;
    /** View controls aligned with the facts. */
    lineTrailing?: React.ReactNode;
    /** Reports the space available to the inline facts and controls. */
    onLineLayout?: (event: LayoutChangeEvent) => void;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { line, large } = props;
    const testID = props.testID ?? 'pane-header';
    const leadingIsWords = line?.leadingSeparated === true;
    const leadingSeparated = leadingIsWords && line.segments.length > 0;
    const hasLink = line?.segments.some(isLinkSegment) === true;
    const subtitleStyle = [styles.subtitle, large ? styles.largeSubtitle : null];
    const factsLine = useFactsLine(large === true, subtitleStyle);
    // Why the thing asks for the person leads the line: the tone's dot, then its words in that ink.
    const attention = line?.attention;
    const attentionFact = attention === undefined ? null : (
        <View key="attention" testID={`${testID}.attention`} style={styles.attentionFact}>
            <View style={[styles.attentionDot, { backgroundColor: attention.tone === 'danger'
                ? theme.colors.state.danger.foreground : theme.colors.state.attention.foreground }]} />
            <Text numberOfLines={1} style={[subtitleStyle, attention.tone === 'danger' ? styles.failure : styles.attention]}>{attention.text}</Text>
        </View>
    );
    // Which facts give way when the line runs out of room: the one the line names (a machine's name), else the first.
    const namedShrink = line?.segments.some(isShrinkSegment) === true;
    const holdsWhole = (segment: PaneHeaderLineSegment, index: number) => namedShrink ? !isShrinkSegment(segment) : index !== 0;
    // What ends the line (who wrote the file) stays whole while the words and facts before it have room left to give.
    const sharesLineEnd = (index: number) => large === true && Boolean(props.lineEnd) && index === (line?.segments.length ?? 0) - 1;
    const factRoom = (segment: PaneHeaderLineSegment, index: number) => sharesLineEnd(index)
        ? styles.beforeLineEnd : holdsWhole(segment, index) ? styles.followingFact : null;
    // One fact, after the `separator` that joins it to the one before (the band's " · ", or none).
    const renderFact = (segment: PaneHeaderLineSegment, index: number, separator: string): React.ReactNode => {
        if (isPendingSegment(segment)) {
            return (
                <Text key={index} numberOfLines={large ? LARGE_FACTS_LINES : 1} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                    style={[styles.subtitle, large ? styles.largeSubtitle : null, holdsWhole(segment, index) ? styles.followingFact : null, PENDING_FACT_STYLE]}>
                    {separator}{readSegmentText(segment)}
                </Text>
            );
        }
        if (typeof segment !== 'string' && ('icon' in segment || 'link' in segment)) {
            // A glyph-led or pressable fact stays one item: the separator, its glyph, then its words.
            const onPress = segment.onPress;
            const prefix = 'link' in segment ? segment.prefix : undefined;
            const fact = (hovered: boolean) => <>
                {'icon' in segment ? <Icon name={segment.icon} size={ICON_SIZE.xs} color={hovered ? theme.colors.text.primary : theme.colors.text.secondary} /> : null}
                <Text numberOfLines={1} style={[styles.subtitle, large ? styles.largeSubtitle : null, 'icon' in segment ? styles.iconFactText : null, prefix ? styles.linkUnderlined : null, hovered ? styles.linkHovered : null]}>{segment.text}</Text>
            </>;
            return (
                <View key={index} style={[styles.iconFact, factRoom(segment, index)]}>
                    {separator ? <Text style={[styles.subtitle, large ? styles.largeSubtitle : null]}>{separator}</Text> : null}
                    {prefix ? <Text style={[styles.subtitle, large ? styles.largeSubtitle : null]}>{`${prefix} `}</Text> : null}
                    {onPress ? (
                        <HappierPressable testID={segment.testID} accessibilityRole="link" accessibilityLabel={segment.accessibilityLabel ?? segment.text}
                            onPress={onPress} style={(state) => [styles.iconFact, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                            {(state) => fact(state.hovered || state.focused)}
                        </HappierPressable>
                    ) : fact(false)}
                </View>
            );
        }
        if (typeof segment !== 'string' && 'failure' in segment && segment.onPress) {
            // A failure count that leads to its list ("3 problems" opens Problems).
            const onPress = segment.onPress;
            return (
                <View key={index} style={[styles.iconFact, factRoom(segment, index)]}>
                    {separator ? <Text style={[styles.subtitle, large ? styles.largeSubtitle : null]}>{separator}</Text> : null}
                    <HappierPressable testID={segment.testID} accessibilityRole="link" accessibilityLabel={segment.accessibilityLabel ?? segment.text}
                        onPress={onPress} style={(state) => [state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                        {(state) => (
                            <Text numberOfLines={1} style={[styles.subtitle, large ? styles.largeSubtitle : null, styles.failure,
                                state.hovered || state.focused ? styles.failureHovered : null]}>{segment.text}</Text>
                        )}
                    </HappierPressable>
                </View>
            );
        }
        return (
            <Text
                key={index}
                // A large header's fact wraps inside its two lines; the band's, and one that shares its line with what ends it, stay on one.
                numberOfLines={large && !sharesLineEnd(index) ? LARGE_FACTS_LINES : 1}
                style={[styles.subtitle, large ? styles.largeSubtitle : null, factRoom(segment, index)]}
            >
                {separator}
                {typeof segment === 'string'
                    ? segment
                    : 'tone' in segment
                        ? <Text style={segment.tone === 'added' ? styles.added : styles.removed}>{segment.text}</Text>
                        : 'attention' in segment
                            ? <Text style={styles.attention}>{segment.text}</Text>
                            : 'failure' in segment
                                ? <Text style={styles.failure}>{segment.text}</Text>
                            : 'emphasis' in segment
                                ? <Text style={styles.emphasis}>{segment.text}</Text>
                            : segment.text}
            </Text>
        );
    };
    // The band's facts: each fact is its own flex item, where web collapses a leading space; a no-break space keeps the gap.
    // The first fact brings the separator after leading words, so the two drop together.
    const bandSeparator = (index: number): string => index === 0 || !line ? (leadingSeparated ? `·${NO_BREAK_SPACE}` : '')
        : isToneSegment(line.segments[index]!) && isToneSegment(line.segments[index - 1]!) ? NO_BREAK_SPACE : `${NO_BREAK_SPACE}·${NO_BREAK_SPACE}`;
    if (large && line && (line.segments.length > 0 || line.leading || attentionFact)) {
        // Every wrapped row starts at the title's text edge. Separators sit in the gap before their
        // facts, so the clip hides the one that would open each row.
        const items: React.ReactNode[][] = [];
        // Items that hold a pending fact's room: their separator stays unseen with them.
        const pendingItems = new Set<number>();
        if (attentionFact) items.push([attentionFact]);
        if (line.leading) items.push([<View key="leading" style={[styles.lineLeading, leadingIsWords ? styles.leadingWords : styles.largeLeading]}>{line.leading}</View>]);
        line.segments.forEach((segment, index) => {
            const previous = index === 0 ? null : line.segments[index - 1]!;
            // `+4 −2` stays together; a mark's first fact follows it directly.
            const joined = previous ? isToneSegment(segment) && isToneSegment(previous) : line.leading !== undefined && line.leading !== null && !leadingSeparated;
            const fact = renderFact(segment, index, joined && previous ? NO_BREAK_SPACE : '');
            if (joined && items.length > 0) items[items.length - 1]!.push(fact);
            else {
                items.push([fact]);
                if (isPendingSegment(segment)) pendingItems.add(items.length - 1);
            }
        });
        // The final fact's own trailing words (who wrote it, a copy control) wrap with that fact, inside the row.
        // With no fact to join, it wraps on its own rather than being cut off beside the leading words (a folder path).
        if (props.lineEnd && line.segments.length === 0 && line.leadingSeparated === true) items.push([<React.Fragment key="lineEnd">{props.lineEnd}</React.Fragment>]);
        else if (props.lineEnd) items[items.length - 1]!.push(<View key="lineEnd" style={styles.largeLineEnd}>{props.lineEnd}</View>);
        const visibleLines = leadingSeparated && props.lineEnd ? LARGE_PATH_FACTS_LINES : LARGE_FACTS_LINES;
        const firstVisibleItem = items.findIndex((_, index) => !pendingItems.has(index));
        return (
            <View style={[styles.line, styles.largeLine]}>
                <View
                    testID={`${testID}.subtitle`}
                    accessible={!hasLink && !line.leading && !attentionFact}
                    accessibilityLabel={hasLink || line.leading || attentionFact ? undefined : readSpokenLine(line.segments)}
                    style={[styles.facts, styles.largeFacts, { maxHeight: factsLine.lineHeight * visibleLines }]}
                >
                    <View style={styles.largeFlow}>
                        {items.map((nodes, index) => (
                            <View key={index} style={[styles.largeItem, pendingItems.has(index) ? PENDING_FACT_STYLE : null]} {...(pendingItems.has(index) ? PENDING_FACT_HIDDEN : {})}>
                                {nodes}
                                {firstVisibleItem >= 0 && index > firstVisibleItem && !pendingItems.has(index) ? (
                                    <View aria-hidden {...PENDING_FACT_HIDDEN} style={styles.largeSeparator}>
                                        <Text style={subtitleStyle}>·</Text>
                                    </View>
                                ) : null}
                            </View>
                        ))}
                    </View>
                    {factsLine.probe}
                </View>
                {props.lineTrailing ? <View style={styles.lineTrailing}>{props.lineTrailing}</View> : null}
            </View>
        );
    }
    return (
        <View testID={props.onLineLayout ? `${testID}.line` : undefined} onLayout={props.onLineLayout} style={styles.line}>
            {attentionFact === null ? null : <View style={styles.leadingSeparated}>{attentionFact}<Text style={subtitleStyle}>·</Text></View>}
            {line?.leading ? (
                <View style={[styles.lineLeading, line.segments.length === 0 && !props.lineEnd ? styles.leadingOnly : null,
                    leadingIsWords ? styles.leadingWords : styles.leadingGlyph, leadingIsWords && props.lineEnd ? styles.beforeLineEnd : null]}>
                    {line.leading}
                </View>
            ) : null}
            {line && line.segments.length > 0 ? (
                // One line of facts. A fact that does not fit wraps below the clip and drops whole, so
                // the band never ends on half a word ("6 wo…"); a lone long fact still ellipsizes.
                <View
                    testID={`${testID}.subtitle`}
                    // One spoken line, unless a fact on it is a link of its own to reach.
                    accessible={!hasLink}
                    accessibilityLabel={hasLink ? undefined : readSpokenLine(line.segments)}
                    // A line with a fact that gives way stays one row: that fact ellipsizes instead of the rest wrapping out.
                    style={[styles.facts, leadingSeparated ? props.lineEnd ? styles.factsBeforeLineEnd : styles.factsAfterWords : null, line.segments.some(isShrinkSegment) ? styles.factsOneRow : null, { height: factsLine.lineHeight }]}
                >
                    {line.segments.map((segment, index) => renderFact(segment, index, bandSeparator(index)))}
                    {factsLine.probe}
                </View>
            ) : null}
            {props.lineEnd && leadingIsWords ? <View style={styles.lineEnd}>{props.lineEnd}</View> : props.lineEnd}
            {props.lineTrailing ? <View style={styles.lineTrailing}>{props.lineTrailing}</View> : null}
        </View>
    );
});

/** What a pane says about itself at the top: a title, an optional subtitle, optional actions. */
export type PaneHeaderContent = Readonly<{
    title: string;
    subtitle?: string | null;
    /**
     * The live line under the title (a branch, a count, what is waiting): real nouns joined by " · ".
     * Takes the subtitle's place when both are given.
     */
    line?: PaneHeaderLine | null;
    /** Trailing actions (icon buttons), before the close button. */
    actions?: React.ReactNode;
    /**
     * A band's own control that takes the band's free room and stands against the actions, such as a view switch
     * (lab workflow-canvas-v2 `wc-eh`). A long name ellipsizes, down to a readable room, before the control gives up
     * any of its own width. Band only.
     */
    toolbar?: React.ReactNode;
    /** Nothing in the toolbar can get narrower: where both don't fit, the name gives up its readable room too. */
    toolbarKeepsWidth?: boolean;
    /** The name and its line stay whole, up to two fifths of the row: the page folds its toolbar where that leaves it too little. */
    identityKeepsWidth?: boolean;
    /** View controls aligned with the facts rather than with the title actions. */
    lineTrailing?: React.ReactNode;
}>;

export type PaneHeaderProps = PaneHeaderContent & Readonly<{
    /** Semantic focus binding supplied by the pane content owner. */
    headingRef?: PluginUiDetailsPanePresentation['headingRef'];
    /** Identity mark beside the title; it has no backing tile. */
    leading?: React.ReactNode;
    /**
     * A title that is itself a control, such as a named-object switcher. As a function it wraps the band's
     * own title text, so the switcher keeps the one title size this header owns.
     */
    titleControl?: React.ReactNode | ((title: React.ReactElement) => React.ReactNode);
    /** null allows a long title to wrap; the default pane band stays on one line. */
    titleNumberOfLines?: number | null;
    titleTextStyle?: StyleProp<TextStyle>;
    /** An inline affordance belonging to the final fact (copying its identifier). */
    lineEnd?: React.ReactNode;
    /** Shows the close button. */
    onClose?: () => void;
    /** Leads the band with Back: the pane is a sub-page of the column it sits in (lab AR1 EFv). */
    onBack?: () => void;
    /**
     * Names where Back returns, beside its glyph: a tab showing one of its own sub-views goes back to the tab
     * (storage-view lab scene 5 A, "‹ Details"). Without it Back is the glyph alone.
     */
    backLabel?: string;
    /** Draws `backLabel` as the glyph's accessible name and tooltip only. */
    backGlyphOnly?: boolean;
    /**
     * A phone screen's navigation band (calm-shell `cshead.H1p`): Back to the previous screen leads it,
     * and with `includeTopInset` the band also clears the status bar.
     */
    navigation?: Readonly<{ onBack: () => void; includeTopInset?: boolean; backTestID?: string;
        /** The way back of the page this band stands over, drawn in place of the band's own. */
        back?: React.ReactNode }>;
    /** A real fact above the title (a reporting Session's leads). */
    overline?: React.ReactNode;
    /**
     * Whether this band draws the scroll-linked shade beneath itself (default). A host that stacks rows
     * under the band (Details controls, a notice) draws the one shade under its whole stack instead.
     */
    shade?: boolean;
    /**
     * This pane is the hidden main column's neighbour: while main is hidden its restore chip leads
     * the band (lab ade-shell H1–H3).
     */
    mainRestoreChip?: boolean;
    /**
     * A large header while main is hidden: main's restore control and what the thing stands inside lead the title on
     * its own line, quiet and in its size ("Tasks / New checkout / Build"). `ruled` parts that line from the facts
     * beneath it. Without it, and beside main, the header is its title alone. A page of its own has no main to restore
     * (`mainRestoreChip` unset), and its items are the whole way there.
     */
    path?: Readonly<{ items: readonly HappierBreadcrumbItem[]; ruled: boolean }>;
    /**
     * `band` (default): the side pane's header, in the session header's band. `large`: a phone
     * screen's large title over the same live line, below the navigation bar.
     */
    size?: 'band' | 'large';
    /** Reports the title row's own width (mark and name, unshrunk), so a host can leave the name its room. */
    onTitleNaturalWidth?: (width: number) => void;
    /** Reports the band's laid-out line, inside the identity mark and actions. */
    onBandLineLayout?: (event: LayoutChangeEvent) => void;
    /**
     * The width of the content column under the band (a Session's conversation column). The band still spans the
     * pane; its title and controls stand on that column's edges (`resolvePaneHeaderColumnMaxWidthPx`).
     */
    columnMaxWidthPx?: number;
    testID?: string;
}>;

/**
 * The header of a side pane (the right sidebar and the details pane). It sits in the same band as
 * the session header beside it — same height, inset and text — so the two read as one line.
 */
export const PaneHeader = React.memo(function PaneHeader(props: PaneHeaderProps) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const height = useHeaderHeight();
    const testID = props.testID ?? 'pane-header';
    const large = props.size === 'large';
    // A phone's large title is a page title: it wraps before it truncates (owner round 2 item 4); the band keeps one line.
    const pageTitleMaxLines = usePageTitleMaxLines();
    // The name's readable room beside a large header's controls, at the reader's text size.
    const uiFontScale = useLocalSetting('uiFontScale');
    const { metricScale } = useHappierTextPresentation({ textScale: uiFontScale });
    // A host drawing bar chrome caps the system text size its words take; the band's room follows the same cap.
    const fontScale = capHostFontScale(usePresentationWindowFontScale(), React.useContext(TextGrowthCapContext));
    const textGrowth = metricScale * (Platform.OS === 'web' ? 1 : fontScale);
    const nameRoomPx = HAPPIER_PAGE_METRICS.sectionTextMinWidthPx * textGrowth;
    const line = props.line ?? (props.subtitle ? { segments: [props.subtitle] } : null);
    const chipVisible = usePaneMainRestoreChipVisible() && props.mainRestoreChip === true;
    const path = large && (chipVisible || props.mainRestoreChip !== true) ? props.path : undefined;
    const insets = useChromeSafeAreaInsets();
    const onNavigationPlane = useContainingGlassSurfaceGroup() === 'sidebar';
    const topInset = props.navigation?.includeTopInset ? insets.top : 0;
    const navigationBandEdges = useNavigationBandEdges();
    const hasTitle = props.title.trim().length > 0 || Boolean(props.leading) || Boolean(props.titleControl) || chipVisible;
    // The identity (mark, overline, title and its live line) centres on the band as one unit, level with the
    // band's controls (owner 11-16: the title and its subtitle read as one unit centred on the mark).
    const titleText = (
        <Text
            ref={props.headingRef}
            tabIndex={props.headingRef ? -1 : undefined}
            testID={`${testID}.title`}
            numberOfLines={path?.ruled ? 1 : props.titleNumberOfLines === null ? undefined : props.titleNumberOfLines ?? (large ? pageTitleMaxLines : 1)}
            accessibilityRole="header"
            style={[large ? styles.largeTitle : styles.title, styles.titleText, props.titleTextStyle]}
        >
            {props.title}
        </Text>
    );
    // A band over a centred content column keeps the pane-wide paint and shade; its contents stand on the column's edges.
    const columnMaxWidthPx = !large && props.columnMaxWidthPx !== undefined && Number.isFinite(props.columnMaxWidthPx)
        ? resolvePaneHeaderColumnMaxWidthPx(props.columnMaxWidthPx) : null;
    // A live status (`lineEnd`, such as a save state) still speaks on a band that has no facts yet.
    const hasLineView = Boolean((line && (line.segments.length > 0 || line.leading || line.attention)) || props.lineEnd || props.lineTrailing);
    // The band is the platform's height, which holds its words at the default text size. A larger text size
    // grows it to hold them whole (QA-LAYOUT V3: at 200% a pane's live line ran over the content beneath).
    const bandGrowth = (() => {
        if (large || textGrowth <= 1) return null;
        const titleLinePx = hasTitle ? HEADER_BAND_TITLE_TEXT.lineHeight * textGrowth : 0;
        const belowPx = hasLineView ? HEADER_BAND_SUBTITLE_TEXT.lineHeight * textGrowth + HEADER_BAND_SUBTITLE_TEXT.marginTop : 0;
        const wordsPx = Math.ceil(titleLinePx + belowPx);
        return wordsPx <= height ? null : { heightPx: wordsPx, topPx: 0, bottomPx: 0 };
    })();
    const lineView = hasLineView ? (
        <PaneHeaderLineView
            line={line}
            large={large}
            testID={testID}
            lineEnd={props.lineEnd}
            lineTrailing={props.lineTrailing}
            onLineLayout={props.onBandLineLayout}
        />
    ) : null;
    const titleRow = hasTitle ? <View style={styles.titleRow}>
            {typeof props.titleControl === 'function' ? props.titleControl(titleText) : props.titleControl ?? titleText}
            {props.onTitleNaturalWidth && !props.titleControl ? (
                <View testID={`${testID}.titleMeasure`} aria-hidden pointerEvents="none" style={[styles.titleRow, styles.titleMeasure]}
                    onLayout={(event) => props.onTitleNaturalWidth?.(Math.ceil(event.nativeEvent.layout.width))}>
                    {props.leading ? <View style={styles.identityMark}>{props.leading}</View> : null}
                    <Text numberOfLines={1} style={[large ? styles.largeTitle : styles.title, props.titleTextStyle]}>{props.title}</Text>
                </View>
            ) : null}
            </View> : null;
    // A large header is a page header with its mark on the title's row (`PageHeader` `markSpan="title"`): the mark's
    // slot is one title line tall, so the mark centres on the title's first line however the name wraps, and the
    // facts line runs under the whole row, controls included, from the mark's left edge, the page header's line gap
    // below the title (polish-1130): only the name shares its room with the controls, as in the page header's `hang`.
    // Without a name the line stands alone, beside the controls.
    const lineAlone = !hasTitle && !path?.ruled;
    const titleLine = { height: Math.ceil(HAPPIER_PAGE_TEXT.pageTitle.lineHeight * textGrowth) };
    const identity = large ? (
        <View style={styles.largeIdentityColumn}>
            {props.overline ?? null}
            <View style={[styles.largeIdentityRow, path === undefined ? null : styles.pathRow]}>
                {path !== undefined ? <>
                    {chipVisible ? <View style={styles.pathMain}><PaneMainRestoreChip crumb /></View> : null}
                    {path.items.length === 0 ? null : <>
                        {chipVisible ? <Text style={styles.pathText}>/</Text> : null}
                        <HappierBreadcrumb testID={`${testID}.path`} items={path.items} style={styles.pathItems}
                            colors={{ focus: theme.colors.border.focus, hover: theme.colors.surface.selected }} linkStyle={styles.pathLink}
                            separator={<Text style={styles.pathText}>/</Text>}
                            renderLabel={(item) => <Text numberOfLines={1} style={[styles.pathText, styles.titleText]}>{item.label}</Text>} />
                    </>}
                    <Text style={styles.pathText}>/</Text>
                </> : chipVisible ? <PaneMainRestoreChip /> : null}
                {props.leading ? <View testID={`${testID}.mark`} style={[styles.largeMarkSlot, titleLine]}>{props.leading}</View> : null}
                {/* A host that already names the thing (a breadcrumb ending on it) passes no title: the live line stands alone. */}
                {/* As tall as the mark's slot, so a shorter title (a crumb) stands on the mark's centre too. */}
                <View style={path === undefined ? [styles.titleBlock, hasTitle ? { minHeight: titleLine.height } : null] : styles.pathTitle}>{titleRow}</View>
            </View>
            {lineAlone ? lineView : null}
        </View>
    ) : (
        <View style={[styles.identity, props.toolbar ? styles.identityBesideToolbar : null, props.toolbarKeepsWidth ? styles.identityYields : null, props.toolbar && props.identityKeepsWidth ? styles.identityKept : null]}>
        {chipVisible ? <PaneMainRestoreChip /> : null}
        {props.leading ? <View style={styles.identityMarkCentered}>{props.leading}</View> : null}
        <View style={styles.titleBlock}>
            {props.overline ?? null}
            {/* A host that already names the thing (a breadcrumb ending on it) passes no title: the live line stands alone. */}
            {titleRow}
            {/* The live line starts on the title's own text edge, beneath it, in the band. */}
            {lineView}
        </View>
        </View>
    );
    const contents = (
        <>
            {props.navigation?.back != null ? <View style={styles.pageBack}>{props.navigation.back}</View> : props.navigation ? (
                // The phone's one Back (`DefaultBackButton`): its ink on the page's text edge, as on every bar.
                <DefaultBackButton
                    testID={props.navigation.backTestID ?? `${testID}.back`}
                    tintColor={theme.colors.chrome.header.foreground}
                    // The identity mark sits one band gap to its right: Back's hit area takes half of it.
                    trailingReachPx={theme.space.s2 / 2}
                    onPress={props.navigation.onBack}
                />
            ) : null}
            {props.onBack && props.backLabel && !props.backGlyphOnly ? (
                // Where Back returns reads as its own word: a step apart from the sub-view's name after it.
                <View style={styles.labelledBack}>
                    <DefaultBackButton
                        testID={`${testID}.back`}
                        tintColor={theme.colors.chrome.header.foreground}
                        label={props.backLabel}
                        trailingReachPx={theme.space.s2 / 2}
                        onPress={props.onBack}
                    />
                </View>
            ) : props.onBack ? (
                <IconButton
                    testID={`${testID}.back`}
                    iconName="caret-left"
                    accessibilityLabel={props.backLabel ?? t('panes.mainColumn.backToTranscript')}
                    tooltip={props.backLabel ?? t('panes.mainColumn.backToTranscript')}
                    variant="plain"
                    interactiveTargetEdgesPx={{ trailing: theme.space.s2 / 2 }}
                    onPress={props.onBack}
                />
            ) : null}
            {/* One identity block. In the band the mark stands beside the text and the overline, title and live
                line all start on the title's own text edge (lab cshead H1). A large header hangs the mark and its
                controls from the title's line; the name keeps a readable room (`nameRoomPx`) beside them, and where
                it cannot (a narrow phone, a large text size) the controls take their own line above it, so the name
                wraps between words, never inside one. */}
            {large ? <View style={[styles.largeIdentity, { flexBasis: nameRoomPx }]}>{identity}</View> : identity}
            {large ? <View style={[styles.largeTrailing, lineAlone ? null : titleLine]}>
            {props.actions ? <View style={styles.actions}>{props.actions}</View> : null}
            {props.onClose ? (
                <IconButton
                    testID={`${testID}.close`}
                    iconName="x"
                    accessibilityLabel={t('common.close')}
                    tooltip={props.size === 'large' ? undefined : t('common.close')}
                    variant="plain"
                    onPress={props.onClose}
                />
            ) : null}
            </View> : <>
            {props.toolbar ? <View style={[styles.toolbar, props.toolbarKeepsWidth ? styles.toolbarKept : null]}>{props.toolbar}</View> : null}
            {props.actions ? <View style={props.navigation?.back != null ? [styles.actions, styles.pageActions] : styles.actions}>{props.actions}</View> : null}
            {props.onClose ? (
                <IconButton
                    testID={`${testID}.close`}
                    iconName="x"
                    accessibilityLabel={t('common.close')}
                    tooltip={t('common.close')}
                    variant="plain"
                    onPress={props.onClose}
                />
            ) : null}
            </>}
        </>
    );
    return (
        <View testID={testID} style={[large ? styles.large : [styles.band, bandGrowth === null
            ? { height: height + topInset, paddingTop: topInset }
            : { height: bandGrowth.heightPx + topInset, paddingTop: topInset + bandGrowth.topPx, paddingBottom: bandGrowth.bottomPx }],
            props.navigation ? navigationBandEdges : props.onBack ? styles.bandWithBack : null,
            columnMaxWidthPx === null ? null : styles.bandOverColumn,
            // On the navigation plane (a side panel standing on the canvas) the band takes the plane's paint.
            { backgroundColor: onNavigationPlane ? 'transparent' : materialColor(theme.colors.surface.base, 'transparent') }]}>
            {large ? <><View style={styles.largeTop}>{contents}</View>
                {path?.ruled ? <View testID={`${testID}.rule`} style={[styles.pathRule, lineView ? null : styles.pathRuleLast]} /> : null}
                {lineAlone ? null : lineView}</> : columnMaxWidthPx === null ? contents : (
                <View testID={`${testID}.column`} style={[styles.column, { maxWidth: columnMaxWidthPx }]}>{contents}</View>
            )}
            {props.shade === false ? null : <PaneHeaderShade />}
        </View>
    );
});

const NAVIGATION_BAND_POINTER_CONTROL: HeaderControlMetrics = Object.freeze({ sizePx: HAPPIER_PAGE_METRICS.controlHeightPx, glyphPx: ICON_SIZE.md });

/**
 * A phone screen's navigation band stands on the page's edges (phone-system lab D1): Back's chevron ink starts on
 * the page text line, and the trailing action's glyph box ends on the same line from the other side, so its 44 pt
 * hit area stops 8 pt short of the screen edge.
 */
function useNavigationBandEdges(): Readonly<{ paddingLeft: number; paddingRight: number }> {
    const control = useHeaderControlMetrics(NAVIGATION_BAND_POINTER_CONTROL);
    // The band stands in the page column's top corner, where the Side Chat launcher floats: its trailing actions end
    // before the launcher instead of under it (DBW 390: the launcher covered "More actions").
    const launcherReservePx = useSideChatLauncherReservePx();
    return React.useMemo(() => ({
        paddingLeft: HAPPIER_PAGE_METRICS.pageTextInsetPx - BACK_GLYPH_INK_INSET_PX,
        paddingRight: HAPPIER_PAGE_METRICS.pageTextInsetPx - (control.sizePx - control.glyphPx) / 2 + launcherReservePx,
    }), [control.glyphPx, control.sizePx, launcherReservePx]);
}

const stylesheet = StyleSheet.create((theme) => ({
    // The band stands above its body, so the shade beneath it overlays the content scrolling under it.
    band: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        position: 'relative',
        zIndex: 1,
        paddingLeft: HEADER_BAND_HORIZONTAL_PADDING_PX,
        paddingRight: PANE_HEADER_BAND_TRAILING_PADDING_PX,
        gap: theme.space.s2,
        backgroundColor: theme.colors.surface.base,
    },
    // The contents' column is centred in the band (`columnMaxWidthPx`).
    bandOverColumn: {
        justifyContent: 'center',
    },
    column: {
        flex: 1,
        minWidth: 0,
        alignSelf: 'stretch',
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s2,
    },
    // Back takes the band's leading inset: its glyph sits where the title would start.
    bandWithBack: {
        paddingLeft: HEADER_BAND_HORIZONTAL_PADDING_PX / 2,
    },
    pageActions: { marginLeft: 'auto' },
    pageBack: { flexShrink: 1, minWidth: 0 },
    labelledBack: {
        marginRight: theme.space.s12,
    },
    large: {
        flexShrink: 0,
        position: 'relative',
        zIndex: 1,
        // A phone's large title is page text, not the band's chrome: it stands on the page text line (18), with
        // the page's title, purpose and section labels (phone lab: bare text on 18).
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s12,
        backgroundColor: theme.colors.surface.base,
    },
    // The title row and its controls. Wrapping in reverse puts controls that leave the name too little room on a
    // line above it; `flex-end` is the line's top edge here, so inline controls hang from the title's first line.
    largeTop: {
        flexDirection: 'row',
        flexWrap: 'wrap-reverse',
        alignItems: 'flex-end',
        columnGap: theme.space.s8,
        rowGap: theme.space.s4,
    },
    // One title line tall, so controls taller than the name never push the facts away from it.
    largeTrailing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2, marginLeft: 'auto' },
    identity: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // So much more than the toolbar's 1 that its share stays under a pixel's fraction: less ends its words with an ellipsis.
    identityBesideToolbar: { flexGrow: 0, flexShrink: 100_000, flexBasis: 'auto', minWidth: HAPPIER_PAGE_METRICS.sectionTextMinWidthPx },
    toolbar: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0, marginLeft: theme.space.s8, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
    identityYields: { minWidth: 0 },
    identityKept: { flexShrink: 0, maxWidth: '40%' },
    toolbarKept: { flexShrink: 0 },
    // A large header's identity: the mark and title on one row.
    largeIdentity: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    largeIdentityColumn: { minWidth: 0 },
    largeIdentityRow: { minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    // Too narrow for all of it, the parts between give way first; the restore control and the thing's own name go last.
    pathRow: { gap: theme.space.s8 },
    pathMain: { flexShrink: 0, maxWidth: '40%' },
    pathItems: { flexShrink: 1000, gap: theme.space.s8 },
    pathLink: { borderRadius: theme.borderRadius.sm, paddingHorizontal: theme.space.s4, marginHorizontal: -theme.space.s4 },
    pathText: { ...pageTitleTypography(), ...Typography.default(), color: theme.colors.text.secondary },
    pathTitle: { flexShrink: 1, minWidth: 0 },
    pathRule: {
        height: StyleSheet.hairlineWidth,
        marginTop: theme.space.s12,
        marginBottom: theme.space.s12,
        marginHorizontal: -HAPPIER_PAGE_METRICS.pageTextInsetPx,
        backgroundColor: theme.colors.border.default,
    },
    // With nothing beneath it the line is the header's own edge.
    pathRuleLast: { marginBottom: -theme.space.s12 },
    // The mark's slot is one title line tall (height set from the title's line), the mark centred in it.
    largeMarkSlot: { flexShrink: 0, justifyContent: 'center', alignItems: 'center' },
    titleBlock: {
        flex: 1,
        minWidth: 0,
        justifyContent: 'center',
    },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
    titleText: { flexShrink: 1, minWidth: 0 },
    // The title row at its natural width, out of flow and unseen (`onTitleNaturalWidth`).
    titleMeasure: { position: 'absolute', left: 0, top: 0, opacity: 0 },
    identityMark: { flexShrink: 0, alignSelf: 'flex-start', marginTop: theme.space.s2 },
    // In the band the identity is one element (owner, 2026-12-01): the mark centres on the whole identity text (title
    // over its live line), and the element centres on the band, the shell's one title row.
    identityMarkCentered: { flexShrink: 0 },
    // Controls aligned with the band's one line of facts keep their own line: the facts give way (they drop
    // whole or ellipsize), since controls wrapped inside the fixed band would spill over the content beneath it.
    lineTrailing: { flexShrink: 0, maxWidth: '100%', marginLeft: 'auto' },
    largeTitle: {
        ...pageTitleTypography(),
        color: theme.colors.text.primary,
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 0,
        gap: theme.space.s4,
    },
    largeLine: {
        marginTop: theme.space.s4,
    },
    // A mark that leads the facts (a detail's source) stands the one glyph → label gap from its first fact, as every
    // row's and label's glyph does (round 2, decision 15); the line's own gap covers the first s4 of it.
    lineLeading: {
        flexShrink: 0,
        marginTop: HEADER_BAND_SUBTITLE_TEXT.marginTop,
    },
    leadingGlyph: {
        marginRight: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap - theme.space.s4,
    },
    // On a phone's large header a glyph and its first fact share one wrapping item, so the band's row gap
    // never reaches between them: the glyph keeps the same step from its words here.
    largeLeading: {
        marginRight: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
    },
    leadingOnly: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        ...HEADER_BAND_TITLE_TEXT,
        ...Typography.default('semiBold'),
        color: theme.colors.chrome.header.foreground,
    },
    // The facts' row is exactly one line tall (height set from useFactsLine), two at most on a phone's
    // large header: what wraps beneath that is clipped.
    facts: {
        flexShrink: 1,
        minWidth: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        overflow: 'hidden',
        marginTop: HEADER_BAND_SUBTITLE_TEXT.marginTop,
    },
    // Words that lead the band (a branch, a folder) shorten rather than run under the actions, but only once the
    // facts after them have given up their room.
    leadingWords: {
        flexShrink: 1,
        minWidth: 0,
    },
    factsAfterWords: {
        flexShrink: 1000,
    },
    // So much more than the line end's 1 that its share stays under a pixel's fraction: less ends its words in dots.
    // With no room left at all, the arrows between folders stay in here rather than run onto the author.
    beforeLineEnd: {
        flexShrink: 100_000,
        minWidth: 0,
        overflow: 'hidden',
    },
    factsBeforeLineEnd: {
        flexShrink: 100_000_000,
    },
    lineEnd: {
        flexShrink: 1,
        minWidth: 0,
    },
    factsOneRow: {
        flexWrap: 'nowrap',
    },
    // Out of the flow and unseen: it only reports the facts' laid-out line height.
    factsProbe: {
        position: 'absolute',
        left: 0,
        top: 0,
        opacity: 0,
        pointerEvents: 'none',
    },
    largeFacts: {
        marginTop: 0,
        flexGrow: 1,
    },
    largeFlow: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'flex-start',
        columnGap: theme.space.s16,
    },
    largeItem: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 1,
        minWidth: 0,
    },
    // As far from its fact as the band's own gap.
    largeLineEnd: {
        flexShrink: 1,
        minWidth: 0,
        marginLeft: theme.space.s4,
    },
    largeSeparator: {
        position: 'absolute',
        end: '100%',
        pointerEvents: 'none',
        top: 0,
        bottom: 0,
        width: theme.space.s16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    leadingSeparated: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    subtitle: {
        ...HEADER_BAND_SUBTITLE_TEXT,
        ...Typography.default(),
        marginTop: 0,
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.text.secondary,
    },
    // A fact after the first keeps its own width: it either fits whole or wraps away.
    followingFact: {
        flexShrink: 0,
    },
    iconFact: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 1,
        minWidth: 0,
    },
    iconFactText: {
        marginLeft: theme.space.s4,
    },
    linkUnderlined: {
        textDecorationLine: 'underline',
    },
    linkHovered: {
        color: theme.colors.text.primary,
    },
    largeSubtitle: {
        // The page header's facts line, so an item reads the same in the pane and as its own page.
        ...happierPageTextMetrics('meta'),
        marginTop: 0,
    },
    emphasis: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    attentionFact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 0 },
    attentionDot: {
        width: HAPPIER_COLLECTION_LIST_METRICS.troubleDotSize,
        height: HAPPIER_COLLECTION_LIST_METRICS.troubleDotSize,
        borderRadius: HAPPIER_COLLECTION_LIST_METRICS.troubleDotSize / 2,
    },
    attention: {
        ...Typography.default('semiBold'),
        // The attention text role: the readable amber words, while the dot keeps the attention amber.
        color: theme.colors.state.attention.textForeground,
    },
    failure: {
        color: theme.colors.state.danger.textForeground,
        fontVariant: ['tabular-nums'],
    },
    failureHovered: {
        textDecorationLine: 'underline',
    },
    added: {
        color: theme.colors.diff.success,
        fontVariant: ['tabular-nums'],
    },
    removed: {
        color: theme.colors.diff.error,
        fontVariant: ['tabular-nums'],
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s2,
        // The band leaves 2 px between the identity block and the actions; with this, 6: the leading action's
        // hit area reaches half of the 6 px actions keep from each other, and a flush control of the identity
        // block (a lineage link) keeps the other half, so the two never overlap.
        marginLeft: theme.space.s4,
    },
}));
