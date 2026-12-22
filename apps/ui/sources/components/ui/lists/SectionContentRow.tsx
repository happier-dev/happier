import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageRowDividerWidth, useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

import { SectionRowBleedContext, useSectionRowBleedStyle } from './bareRowBleed';
import { MENU_ROW_METRICS } from './itemDensityMetrics';
import { MenuSectionRowsContext, usePageRowLeadingSpanPx } from './listPresentation';
import { PAGE_LIST_METRICS } from './pageListMetrics';

/**
 * Free-form content that sits directly in a page section (a visual picker the section title already
 * names), with the same insets and row divider as an `Item`. `ItemGroup` injects `showDivider`.
 * `continuesRow` places it directly under the row above (which then draws no divider), for content
 * that belongs to that row, such as a preview of its choice. `leading` (an identity mark or glyph)
 * sits in the page row's leading column, so the content's text starts on the same edge as the titles
 * of the `Item` rows around it. `inset="text"` starts content with no mark of its own on that same edge, for the
 * body of an open row whose title it belongs under.
 */
export function SectionContentRow(props: Readonly<{
    children: React.ReactNode;
    showDivider?: boolean;
    continuesRow?: boolean;
    leading?: React.ReactNode;
    inset?: 'text';
    testID?: string;
}>) {
    const bleedStyle = useSectionRowBleedStyle();
    // On a popover or menu (`ItemGroup`'s floating menu section) it stands on the menu's one text edge, with the
    // menu's rows, and like them draws no divider unless asked.
    const menuRow = React.useContext(MenuSectionRowsContext);
    const showDivider = props.showDivider ?? !menuRow;
    // A flat section has no sheet edge for the line to meet: it runs from the row's text to the rows' inset, as their
    // own hairlines do.
    const section = useHappierPageSection();
    const flatRule = showDivider && section?.framed === false;
    const leadingSpanPx = usePageRowLeadingSpanPx();
    const textInset = !props.leading && props.inset === 'text';
    const textStartPx = props.leading ? PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx
        : textInset ? leadingSpanPx : 0;
    const row = (
        <View
            testID={props.testID}
            style={[styles.row, menuRow ? styles.menuRow : null, bleedStyle, props.continuesRow ? styles.continuesRow : null, showDivider && !flatRule ? styles.divider : null]}
        >
            {props.leading ? (
                <View style={styles.leadingRow}>
                    <View style={styles.leading}>{props.leading}</View>
                    <View style={styles.content}>{props.children}</View>
                </View>
            ) : textInset ? <View style={{ paddingLeft: leadingSpanPx }}>{props.children}</View> : props.children}
            {flatRule ? (
                <View role="separator" style={[styles.flatRule, { left: section.rowInsetPx + textStartPx, right: section.rowInsetPx, backgroundColor: section.rowDividerColor }]} />
            ) : null}
        </View>
    );
    // Only the section's own rows bleed: a row drawn inside this one does not.
    return bleedStyle ? <SectionRowBleedContext.Provider value={0}>{row}</SectionRowBleedContext.Provider> : row;
}

const styles = StyleSheet.create((theme) => ({
    row: {
        paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
        paddingTop: PAGE_LIST_METRICS.rowPaddingVerticalPx + 2,
        paddingBottom: PAGE_LIST_METRICS.rowPaddingVerticalPx,
    },
    menuRow: {
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
    },
    leadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: PAGE_LIST_METRICS.rowLeadingGapPx,
    },
    // The same column an `Item`'s leading mark sits in: at least the glyph column, wider for a larger mark.
    leading: {
        minWidth: PAGE_LIST_METRICS.rowLeadingColumnPx,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    content: {
        flex: 1,
        minWidth: 0,
    },
    continuesRow: {
        paddingTop: 0,
    },
    flatRule: {
        position: 'absolute',
        bottom: 0,
        height: happierPageRowDividerWidth(),
    },
    divider: {
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.subtle,
    },
}));
