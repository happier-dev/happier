import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type StyleProp, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { COPY_ICON_BUTTON_SIZE } from '@/components/ui/copy/CopyIconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { HorizontalOverflowScrollView } from '@/components/ui/scroll/HorizontalOverflowScrollView';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Modal } from '@/modal';
import { t } from '@/text';

import { MARKDOWN_TABLE_ACTION_ICON_SIZE, MarkdownTableCopyFooter } from './MarkdownTableCopyFooter';
import {
    MarkdownTableBodyRows,
    MarkdownTableHeaderRow,
    markdownTableSheetFadeStyles,
    useMarkdownTableLayout,
    type MarkdownTableContent,
    type RenderMarkdownTableCell,
} from './MarkdownTableRows';
import { usePinnedTableColumn } from './pinnedTableColumn';
import { MarkdownWorkspaceFileLinksContext } from '../rendering/MarkdownLinkPolicyContext';
import { MarkdownTableViewerModal } from './MarkdownTableViewerModal';

// Outer frame border on both sides.
const FRAME_BORDER_WIDTH = 1;
// Room for the three footer actions plus gaps and padding, so a tiny table never clips them; its
// columns grow to fill the frame instead.
const FRAME_MIN_WIDTH = COPY_ICON_BUTTON_SIZE * 3 + 24;
const OVERFLOW_FADE_SIZE = 16;
const FADE_EDGES = { left: true, right: true } as const;

/**
 * A transcript table: rows wrap their cells within content-estimated column widths, so the table is
 * as wide as its content up to the available width and scrolls horizontally only when even the
 * narrowest readable columns do not fit. A soft edge fade marks the side that has more columns.
 */
export function MarkdownTableBlock(props: MarkdownTableContent & Readonly<{
    first: boolean;
    last: boolean;
    selectable: boolean;
    textStyle?: StyleProp<TextStyle>;
    renderCell: RenderMarkdownTableCell;
    /** Cell renderer for the full-size viewer (no streaming reveal or find decorations). */
    renderViewerCell: RenderMarkdownTableCell;
    /** The document itself instead of a table in a text: as wide as its page, its first column always in view. */
    sheet?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { headers, rows, alignments, selectable, textStyle, renderViewerCell, sheet: isSheet = false } = props;
    const pin = usePinnedTableColumn();
    const sheet = isSheet ? pin : undefined;
    const layout = useMarkdownTableLayout(headers, rows, isSheet);
    const fades = useScrollEdgeFades({ enabledEdges: FADE_EDGES, overflowThreshold: 2, edgeThreshold: 2 });
    const { onContentSizeChange } = fades;
    const onContentLayout = React.useCallback((event: LayoutChangeEvent) => {
        onContentSizeChange(event.nativeEvent.layout.width, event.nativeEvent.layout.height);
    }, [onContentSizeChange]);

    const frameSizeStyle = React.useMemo(
        () => ({ width: Math.max(FRAME_MIN_WIDTH, layout.naturalWidth + FRAME_BORDER_WIDTH * 2) }),
        [layout.naturalWidth],
    );
    const contentSizeStyle = React.useMemo(
        () => ({ width: '100%' as const, minWidth: layout.floorWidth }),
        [layout.floorWidth],
    );

    const workspaceFileLinks = React.useContext(MarkdownWorkspaceFileLinksContext);
    const openViewer = React.useCallback(() => {
        Modal.show({
            component: MarkdownTableViewerModal,
            props: { headers, rows, alignments, selectable, textStyle, renderCell: renderViewerCell, workspaceFileLinks },
        });
    }, [alignments, headers, renderViewerCell, rows, selectable, textStyle, workspaceFileLinks]);

    return (
        <View style={[styles.frame, isSheet ? styles.sheet : frameSizeStyle, props.first && styles.first, props.last && styles.last]}>
            <View style={[styles.viewport, isSheet && styles.sheetViewport]} onLayout={fades.onViewportLayout}>
                <HorizontalOverflowScrollView
                    testID="markdown-table-scroll"
                    scrollRef={sheet?.scrollRef}
                    showsHorizontalScrollIndicator={true}
                    style={styles.scrollView}
                    contentContainerStyle={[styles.content, contentSizeStyle]}
                    onScroll={fades.onScroll}
                >
                    <View onLayout={onContentLayout}>
                        <MarkdownTableHeaderRow {...props} layout={layout} sheet={sheet} />
                        <MarkdownTableBodyRows {...props} layout={layout} sheet={sheet} />
                    </View>
                </HorizontalOverflowScrollView>
                <ScrollEdgeFades color={theme.colors.surface.base} size={OVERFLOW_FADE_SIZE} edges={fades.visibility}
                    {...(isSheet ? markdownTableSheetFadeStyles(layout) : null)} />
            </View>
            <MarkdownTableCopyFooter headers={headers} rows={rows} alignments={alignments} beforeCopy={(
                <IconButton
                    testID="markdown-table-open"
                    size={COPY_ICON_BUTTON_SIZE}
                    iconSize={MARKDOWN_TABLE_ACTION_ICON_SIZE}
                    variant="plain"
                    onPress={openViewer}
                    accessibilityLabel={t('markdown.table.open')}
                    icon={<Icon name="arrows-out" size={MARKDOWN_TABLE_ACTION_ICON_SIZE} color={theme.colors.text.secondary} />}
                />
            )} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    frame: {
        marginVertical: 8,
        borderWidth: FRAME_BORDER_WIDTH,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        alignSelf: 'flex-start',
        maxWidth: '100%',
        overflow: Platform.OS === 'web' ? 'visible' : 'hidden',
    },
    first: {
        marginTop: 0,
    },
    last: {
        marginBottom: 0,
    },
    sheet: {
        alignSelf: 'stretch',
    },
    viewport: {
        position: 'relative',
    },
    sheetViewport: {
        overflow: 'hidden',
        borderTopLeftRadius: 7,
        borderTopRightRadius: 7,
    },
    scrollView: {
        flexGrow: 0,
        flexShrink: 0,
        maxWidth: '100%',
    },
    content: {
        flexDirection: 'column',
    },
}));
