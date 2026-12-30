import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { Platform, View, type ScrollView, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveCodeBlockFramePaint } from './codeBlockPaint';

import { FIND_MATCH_CURRENT_TEST_ID } from '@/components/ui/text/findMarkTestIds';
import { NativeFindMarkContext, readNativeFindMarkPlace, type NativeFindMark } from '@/components/ui/text/nativeFindMark';
import { Text } from '@/components/ui/text/Text';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { HorizontalOverflowScrollView } from '@/components/ui/scroll/HorizontalOverflowScrollView';
import { resolveCodeMonoFontFamily } from '../codeTypography';
import { CopyIconButton, COPY_ICON_BUTTON_SIZE } from '@/components/ui/copy/CopyIconButton';
import { resolveHappierCodeBlockLayout } from '@happier-dev/plugin-ui/presentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { readFocusReturnTarget, restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import type { DrawnCode } from './useDrawnCode';

export type CodeBlockViewFrameProps = Readonly<{
    code: string;
    language?: string | null;
    showHeaderRow?: boolean;
    selectable?: boolean;
    wrap?: boolean;
    showCopyButton?: boolean;
    headerLeft?: React.ReactNode;
    headerRight?: React.ReactNode;
    scrollTestID?: string;
    containerStyle?: StyleProp<ViewStyle>;
    /** 1-based lines drawn on a failure band behind the code; an unwrapped block keeps one line per row, so it can place them. */
    markedLines?: readonly number[];
    /** The code is drawn in part: how much of it, and the way to the next part. `code` stays whole for Copy. */
    rest?: DrawnCode['rest'];
    /** Where Find's current match starts: on the web a new one scrolls sideways into view. On a phone the mark itself asks. */
    currentFindStart?: number;
    children: React.ReactNode;
}>;

/** The code line height: both code views set it, and marked bands sit on it. */
export const CODE_BLOCK_LINE_HEIGHT = 20;
/** The code's own horizontal padding inside the well. */
const CODE_PADDING_HORIZONTAL = 12;

/** Placement around the copy button; its hit area may take this much of the block's padding. */
const COPY_BUTTON_OVERLAY_OFFSET = 8;
const HEADER_ROW_PADDING_HORIZONTAL = 12;
/**
 * How far the code's viewport stops short of the block's right edge while the copy button is overlaid,
 * so a command scrolls or wraps beside the button instead of running under it.
 */
export const CODE_BLOCK_OVERLAY_COPY_INSET = COPY_BUTTON_OVERLAY_OFFSET
    + COPY_ICON_BUTTON_SIZE;

/** How much code stays to the left of a match on a phone: narrow enough that the match itself fits beside it. */
const NATIVE_FIND_LEAD_PX = 120;

/** Find's jump places the row up and down; a match on a long line also needs this block's own sideways scroll. */
function revealSideways(mark: Element | null, block: HTMLElement | null) {
    let well = mark?.parentElement;
    while (well && well !== block && !/auto|scroll/.test(getComputedStyle(well).overflowX)) well = well.parentElement;
    if (!mark || !well || well === block) return;
    const markRect = mark.getBoundingClientRect();
    const wellRect = well.getBoundingClientRect();
    if (markRect.left >= wellRect.left && markRect.right <= wellRect.right) return;
    well.scrollLeft += (markRect.left + markRect.right - wellRect.left - wellRect.right) / 2;
}

/** Bands sit behind the text and extend across the code's horizontal padding. */
function MarkedCodeLines({ lines, scrollTestID }: Readonly<{ lines: readonly number[]; scrollTestID?: string }>) {
    const { theme } = useUnistyles();
    const scaledLineHeight = CODE_BLOCK_LINE_HEIGHT * useResolvedUiTextScale();
    const rowHeight = Platform.OS === 'web' ? scaledLineHeight : Math.max(CODE_BLOCK_LINE_HEIGHT, scaledLineHeight);
    return (
        <View pointerEvents="none" style={styles.markedLines}>
            {lines.map((line) => (
                <View key={line} testID={scrollTestID ? `${scrollTestID}-marked-${line}` : undefined}
                    style={[styles.markedLine, { top: (line - 1) * rowHeight, height: rowHeight, backgroundColor: theme.colors.state.danger.background }]} />
            ))}
        </View>
    );
}

export const CodeBlockViewFrame = React.memo<CodeBlockViewFrameProps>(({
    code,
    language = null,
    showHeaderRow = true,
    selectable = true,
    wrap = false,
    showCopyButton = false,
    headerLeft,
    headerRight,
    scrollTestID,
    containerStyle,
    markedLines,
    rest,
    currentFindStart,
    children,
}) => {
    const { theme } = useUnistyles();
    const blockRef = React.useRef<React.ElementRef<typeof View>>(null);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || wrap || currentFindStart === undefined) return;
        const block = blockRef.current as unknown as HTMLElement | null;
        revealSideways(block?.querySelector(`[data-testid="${FIND_MATCH_CURRENT_TEST_ID}"]`) ?? null, block);
    }, [currentFindStart, wrap]);
    const wellRef = React.useRef<ScrollView>(null);
    const contentRef = React.useRef<View>(null);
    const onMarkInTranscript = React.useContext(NativeFindMarkContext);
    const onMark = React.useCallback((mark: NativeFindMark) => {
        const place = contentRef.current && readNativeFindMarkPlace(mark, contentRef.current);
        // The code before the match stays in view: a line's start says more than what follows the match.
        if (place) wellRef.current?.scrollTo({ x: Math.max(0, place.x - NATIVE_FIND_LEAD_PX), animated: false });
        return onMarkInTranscript?.(mark) ?? (() => {});
    }, [onMarkInTranscript]);
    // The last press removes its own button. The block takes the focus first and stays able to hold it, so Tab goes on
    // from here and not from the top of the page.
    const [holdsFocus, setHoldsFocus] = React.useState(false);
    const showNextPart = () => {
        if (rest?.last) {
            setHoldsFocus(true);
            restoreFocusToBestTarget({ current: readFocusReturnTarget(blockRef.current) });
        }
        rest?.showMore();
    };
    const marked = !wrap && markedLines?.length
        ? <MarkedCodeLines lines={markedLines} scrollTestID={scrollTestID} />
        : null;
    const body = Platform.OS === 'web' ? children : (
        <NativeFindMarkContext.Provider value={onMark}>
            <View ref={contentRef} collapsable={false}>{children}</View>
        </NativeFindMarkContext.Provider>
    );
    const paint = resolveCodeBlockFramePaint(theme);
    const behavior = resolveHappierCodeBlockLayout({
        language,
        showHeaderRow,
        showCopyButton,
        hasHeaderLeft: Boolean(headerLeft),
        hasHeaderRight: Boolean(headerRight),
    });
    const shouldRenderHeaderRow = behavior.shouldRenderHeaderRow;
    const shouldOverlayCopyButton = behavior.shouldOverlayCopyButton;
    const contentPaddingStyle = shouldOverlayCopyButton
        ? [styles.codePadding]
        : (shouldRenderHeaderRow ? styles.codePaddingWithHeader : styles.codePadding);
    const besideOverlaidCopy = showCopyButton && shouldOverlayCopyButton ? styles.besideOverlaidCopy : null;

    const copyButton = showCopyButton ? (
        <CopyIconButton
            text={code}
            variant={shouldOverlayCopyButton ? 'outlined' : 'plain'}
            style={shouldOverlayCopyButton ? styles.copyButtonOverlay : null}
            // Overlaid, the button's hit area takes the padding beside it, never the code viewport; in the header it takes the row's padding.
            interactiveTargetEdgesPx={shouldOverlayCopyButton
                ? { leading: 0, trailing: COPY_BUTTON_OVERLAY_OFFSET, top: COPY_BUTTON_OVERLAY_OFFSET, bottom: COPY_BUTTON_OVERLAY_OFFSET }
                : { leading: 4, trailing: HEADER_ROW_PADDING_HORIZONTAL }}
        />
    ) : null;

    const header = shouldRenderHeaderRow ? (
        <View {...{ dataSet: themeSurfaceDataSet('code-block', 'header', 'default') }} style={[styles.headerRow, themeSurfaceStyles.surface({ surface: 'code-block', part: 'header', state: 'default' })]}>
            <View style={styles.headerLeft}>
                {headerLeft ? (
                    headerLeft
                ) : behavior.language ? (
                    <Text selectable={selectable} style={[styles.headerText, { color: paint.headerForeground.color }]}>
                        {behavior.language}
                    </Text>
                ) : (
                    <View />
                )}
            </View>
            <View style={styles.headerRight}>
                {headerRight}
                {copyButton}
            </View>
        </View>
    ) : null;

    return (
        <View
            ref={blockRef}
            {...((rest?.last || holdsFocus) && Platform.OS === 'web' ? { tabIndex: -1 as const } : {})}
            // Selection sources (Ask about a transcript code block) find the block they sit in.
            {...{ dataSet: {
                ...themeSurfaceDataSet('code-block', 'root', 'default'),
                ...(Platform.OS === 'web' ? {
                    happierCodeBlock: 'true',
                    happierCodeLanguage: behavior.language ?? undefined,
                } : {}),
            } }}
            style={[
                styles.container,
                showCopyButton && shouldOverlayCopyButton ? styles.containerWithOverlaidCopy : null,
                // Working content: solid it is its own fill; over glass content the material's inner translucent fill, never the cleared page plane.
                { backgroundColor: paint.background.color, borderColor: paint.border.color },
                containerStyle,
                themeSurfaceStyles.surface({ surface: 'code-block', part: 'root', state: 'default' }),
            ]}
        >
            {header}
            {shouldOverlayCopyButton ? copyButton : null}
            {wrap ? (
                <View testID={scrollTestID} {...{ dataSet: themeSurfaceDataSet('code-block', 'body', 'default') }} style={[contentPaddingStyle, besideOverlaidCopy, themeSurfaceStyles.surface({ surface: 'code-block', part: 'body', state: 'default' })]}>
                    {children}
                </View>
            ) : (
                <HorizontalOverflowScrollView
                    scrollRef={wellRef}
                    dataSet={themeSurfaceDataSet('code-block', 'body', 'default')}
                    keepNativeTextSelection={!showCopyButton}
                    testID={scrollTestID}
                    showsHorizontalScrollIndicator={false}
                    style={[styles.scroll, besideOverlaidCopy, themeSurfaceStyles.surface({ surface: 'code-block', part: 'body', state: 'default' })]}
                    // A marked block's content is at least the well's width, so its band runs edge to edge past short lines.
                    contentContainerStyle={marked ? [contentPaddingStyle, styles.markedContent] : contentPaddingStyle}
                >
                    {marked ? <View style={styles.markedBody}>{marked}{body}</View> : body}
                </HorizontalOverflowScrollView>
            )}
            {rest ? (
                <View style={styles.rest}>
                    <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
                        {t('toolView.partShown', { shown: formatWithCachedNumberFormatter(rest.shown), total: formatWithCachedNumberFormatter(rest.total) })}
                    </Text>
                    <TextLinkButton size="meta" label={t('toolView.showNextPart')} onPress={showNextPart} />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    markedContent: {
        flexGrow: 1,
        minWidth: '100%',
    },
    markedBody: {
        flexGrow: 1,
    },
    markedLines: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
    // Across the code's horizontal padding (codePadding), so the band runs edge to edge of the well.
    markedLine: {
        position: 'absolute',
        left: -CODE_PADDING_HORIZONTAL,
        right: -CODE_PADDING_HORIZONTAL,
    },
    container: {
        width: '100%',
        alignSelf: 'stretch',
        borderRadius: theme.parts.codeBlock.radius,
        borderWidth: 1,
        overflow: 'hidden',
        position: 'relative',
    },
    containerWithOverlaidCopy: {
        // The button and the padding its hit area may reach into stay inside the block's clipping boundary.
        minHeight: COPY_BUTTON_OVERLAY_OFFSET * 2 + COPY_ICON_BUTTON_SIZE,
    },
    scroll: {
        width: '100%',
        alignSelf: 'stretch',
    },
    besideOverlaidCopy: {
        width: 'auto',
        marginRight: CODE_BLOCK_OVERLAY_COPY_INSET,
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: HEADER_ROW_PADDING_HORIZONTAL,
        paddingVertical: 4,
    },
    headerLeft: {
        flex: 1,
        minWidth: 0,
        paddingRight: 8,
    },
    headerText: {
        fontFamily: resolveCodeMonoFontFamily(),
        fontSize: 12,
    },
    headerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    // Beneath the code and outside its sideways scroll, on the code's own text edge.
    rest: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: 8,
        paddingHorizontal: CODE_PADDING_HORIZONTAL,
        paddingBottom: 12,
    },
    copyButtonOverlay: {
        position: 'absolute',
        top: COPY_BUTTON_OVERLAY_OFFSET,
        right: COPY_BUTTON_OVERLAY_OFFSET,
        zIndex: 10,
    },
    codePadding: {
        paddingHorizontal: CODE_PADDING_HORIZONTAL,
        paddingVertical: 12,
    },
    codePaddingWithHeader: {
        paddingHorizontal: CODE_PADDING_HORIZONTAL,
        paddingTop: 4,
        paddingBottom: 12,
    },
}));
