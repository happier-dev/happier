import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-sdk/ui/theme-surfaces';
import {
    View,
    StyleProp,
    ViewStyle,
    TextStyle,
    Platform,
    type LayoutChangeEvent,
} from 'react-native';
import { Typography } from '@/constants/Typography';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    flattenItemGroupElementChildren,
    withItemGroupDividers,
    withItemGroupSheetRows,
    type ItemGroupVirtualizedSegment,
} from './ItemGroup.dividers';
import { ItemGroupRowPositionProvider } from './ItemGroupRowPosition';
import { countSelectableItems } from './ItemGroup.selectableCount';
import { Eyebrow } from '@/components/ui/text/Eyebrow';
import { resolveThemeCardChromeStyle, resolveThemeSurfaceFinish } from '@/components/ui/surfaces/themeRaisedEdge';
import { GlassSurface, renderThemeMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { projectPluginUiHostPalette } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ItemGroupColumns } from './ItemGroupColumns';
import {
    ITEM_GROUP_COLUMN_GAP_PX,
    ITEM_GROUP_COLUMN_ROW_GAP_PX,
    resolveItemGroupColumnCountForWidth,
} from './itemGroupColumnLayout';
import {
    ITEM_GROUP_CONTAINER_HORIZONTAL_PADDING_PX,
    ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX,
    ITEM_GROUP_HEADER_HORIZONTAL_PADDING_PX,
    ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX,
} from './itemGroupSpacing';
import { PANE_TEXT_INSET_PX } from '@/components/ui/layout/headerBand';
import { Text } from '@/components/ui/text/Text';
import { BareSectionRowsContext, MenuSectionRowsContext, PageFrameWidthsContext, useFloatingListSurface, useListPresentation, usePageListInsets, usePageSectionRhythm, useSidePaneTextEdge, useWidgetBodyRowEdge } from './listPresentation';
import { MENU_ROW_METRICS } from './itemDensityMetrics';
import { SelectionListSectionHeader } from '@/components/ui/selectionList/SelectionListSectionHeader';
import { SelectionListOptionPresentationContext } from '@/components/ui/selectionList/SelectionListOptionPresentationContext';
import { GROUPED_SURFACE_RADIUS_PX, PAGE_LIST_METRICS } from './pageListMetrics';
import { SectionItemDensityProvider, SectionRowRoleProvider, usePageRowDensityOverride, useResolvedItemDensity, type ResolvedItemDensity } from './useResolvedItemDensity';
import { ITEM_ROW_PADDING_HORIZONTAL } from './itemDensityMetrics';
import { SectionLeadingColumnProvider, useIsInsideItemSection } from './sectionLeadingColumn';
import { BarePageContentInsetContext, BareRowBleedContext, SectionRowBleedContext } from './bareRowBleed';
import {
    HAPPIER_CHOICE_ROW_METRICS,
    HappierItemGroupBehavior,
    HappierItemGroupSelectionContext,
    HappierPageSectionDefaultSurfaceContext,
    HappierPageSectionHeader,
    HappierPageSheet,
    type HappierPageSectionHeaderProps,
    type HappierPageSheetProps,
    happierPageTextMetrics,
    isHappierPageRowNarrow,
    resolveHappierItemGroupConstraints,
    useHappierPageSection,
} from '@happier-dev/plugin-ui/presentation';

/** A side pane's text edge measured inside the group container, which keeps its own small padding. */
const SIDE_PANE_TEXT_INSET_IN_GROUP_PX = PANE_TEXT_INSET_PX - (Platform.select(ITEM_GROUP_CONTAINER_HORIZONTAL_PADDING_PX) ?? 4);

export { withItemGroupDividers } from './ItemGroup.dividers';

export { HappierItemGroupSelectionContext as ItemGroupSelectionContext } from '@happier-dev/plugin-ui/presentation';

export interface ItemGroupProps {
    /** Identifies the whole section (header and rows) for tests and automation. */
    testID?: string;
    /**
     * `none` gives this section's header and its leading space to whatever contains or precedes it (a sheet, a card,
     * the page header's tabs, the caller's own gap). A section that only has no title omits `title` instead: on a page
     * it still starts one section gap below what precedes it, a banner included.
     */
    header?: 'section' | 'none';
    title?: string | React.ReactNode;
    /**
     * What this section is about, read before its rows. Page presentation renders it under the
     * section title; grouped presentation (menus, pickers, sheets) renders it as the footer. Rich
     * content (a localized sentence around an `InlineCode`) is set in the same description text.
     */
    description?: React.ReactNode;
    /** A compact section-level action (e.g. "Check now", "Add"), aligned with the section title. */
    action?: React.ReactNode;
    /** The shared header's fit-aware inline default, or its narrow-page adaptive layout. */
    actionLayout?: HappierPageSectionHeaderProps['actionLayout'];
    /**
     * A short live fact read with the title and set beside it ("Machines ● 2 online · ● 1 offline").
     * Page sections only; it never replaces the description.
     */
    titleAccessory?: React.ReactNode;
    /**
     * Where a page section's description sits: under the title (default), or `inline`, read after the title and its
     * accessory as the title row's quiet meta ("Agents 3  what sessions here can run"). Inline takes a short phrase.
     */
    descriptionPlacement?: 'below' | 'inline';
    /**
     * An identity mark set before a page section title (a lead Session's agent mark, a run's glyph),
     * for sections that are about one thing. Page sections only.
     */
    titleLeading?: React.ReactNode;
    /** None for a section that is only a heading over content drawn beneath it. */
    children?: React.ReactNode;
    accessibilityRole?: 'radiogroup';
    /** The group's accessible name; a string title is the default. */
    accessibilityLabel?: string;
    style?: StyleProp<ViewStyle>;
    headerStyle?: StyleProp<ViewStyle>;
    titleStyle?: StyleProp<TextStyle>;
    /**
     * `label`: the quiet label over a group of choices in a dialog (lab f1src "Your code", "Start something new"):
     * secondary ink at the meta role, not a section heading. Page sections keep the heading.
     */
    titleRole?: 'heading' | 'label';
    containerStyle?: StyleProp<ViewStyle>;
    constrainToContentWidth?: boolean;
    /** Clips edge-to-edge child surfaces to the rounded inner card boundary. */
    clipContent?: boolean;
    /** Joins independently virtualized chunks into one logical group surface. */
    virtualizedSegment?: ItemGroupVirtualizedSegment;
    /**
     * Lay the rows out as a grid of standalone cards instead of one shared card,
     * up to this many columns. Collapses back to the single shared card whenever
     * the available width cannot give every column a usable minimum width, so
     * phones and narrow panes are unaffected.
     *
     * Mutually exclusive with `virtualizedSegment` (which models one CONTINUOUS
     * surface) and with `accessibilityRole="radiogroup"` (whose arrow-key roving
     * follows child order, which stops matching what the eye sees once rows are
     * dealt across columns). Both combinations throw rather than render wrong.
     */
    columns?: 1 | 2 | 3 | 4;
    /**
     * `sheet` (default) draws the shared card. `none` lays the children out on the page with the same
     * insets and no card, for a section whose content is its own surface (action tiles, a button row).
     * `choices`: a flow sheet's rows beside a choice list (`HappierRadioChoiceList` rows), in that list's own box.
     */
    surface?: 'sheet' | 'none' | 'choices';
    /**
     * The density of every row in this section. Row height follows content: a long index-style list of
     * single-line rows (shortcuts, languages) is `compact`; leave it unset for rows that carry a
     * description or a control beneath. On a configuration page `compact` asks for the list shape of
     * the user's list-density preference (`resolvePageRowMetrics`), so the preference still reaches it;
     * elsewhere it replaces the preference.
     */
    density?: ResolvedItemDensity;
    /**
     * `facts`: the rows are facts about one thing (Includes, Licence), not settings. On a page their labels take the
     * regular face in secondary ink and each value leads in primary ink, at the user's density.
     */
    rows?: 'rows' | 'facts';
    /**
     * Performance: when you already know how many selectable rows are inside the group,
     * pass this to avoid walking the full React children tree on every render.
     */
    selectableItemCountOverride?: number;
}

const stylesheet = StyleSheet.create((theme) => {
    // The one in-flow card (W3 on light): its hairline, lip and grounding.
    const surfaceChromeStyle = resolveThemeCardChromeStyle(theme);

    // ONE card-chrome definition, shared by the single shared card and by each
    // standalone card in the multi-column layout, so the two can never drift.
    const cardChrome = {
        // A card: one step of the dark surface ladder above the page (the page under a breath of ink on light).
        backgroundColor: theme.colors.edge.cardFill,
        borderRadius: GROUPED_SURFACE_RADIUS_PX,
        ...surfaceChromeStyle,
        // IMPORTANT: allow popovers to overflow this rounded container.
        overflow: 'visible' as const,
    };

    return {
        wrapper: {
            alignItems: 'center',
        },
        container: {
            width: '100%',
            // A group its parent stretches (cards of one row sharing a height) carries that height to its sheet; a group at
            // its content height is unchanged.
            flexGrow: 1,
            paddingHorizontal: Platform.select(ITEM_GROUP_CONTAINER_HORIZONTAL_PADDING_PX),
        },
        sheetBodyFill: {
            flexGrow: 1,
        },
        containedContainer: {
            paddingHorizontal: 0,
        },
        containedContent: {
            marginHorizontal: 0,
        },
        header: {
            paddingTop: Platform.select({ ios: 26, default: 20 }),
            paddingBottom: Platform.select({ ios: 8, default: 8 }),
            paddingHorizontal: Platform.select(ITEM_GROUP_HEADER_HORIZONTAL_PADDING_PX),
        },
        headerNoTitle: {
            paddingTop: Platform.select(ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX),
        },
        // On a page every block — a titled section, an untitled sheet, a banner, a button row — starts
        // one section gap below what precedes it (the page header included), so the header → first
        // block distance is the same whatever the first block is.
        pageHeaderNoTitle: {
            paddingTop: PAGE_LIST_METRICS.sectionGapPx,
        },
        // U8.5 craft S2: grouped section titles (menus, pickers, sheets) are sentence case in the
        // secondary colour, medium weight — never an uppercase eyebrow.
        groupedHeaderRow: {
            flexDirection: 'row',
            alignItems: 'center',
            columnGap: theme.space.s6,
        },
        groupedHeaderTitle: {
            flex: 1,
            minWidth: 0,
        },
        headerText: {

            color: theme.colors.text.secondary,
            ...Typography.variant('body', 'medium'),


            textTransform: 'none',
        },
        contentContainerOuter: {
            ...cardChrome,
            marginHorizontal: Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX),
        },
        contentContainerBare: {
            marginHorizontal: Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX),
        },
        // A bare page section in a side pane stands its content on the pane's text edge, as its flat sections do.
        contentContainerBareSidePane: {
            marginHorizontal: SIDE_PANE_TEXT_INSET_IN_GROUP_PX,
        },
        contentContainerInner: {
            borderRadius: GROUPED_SURFACE_RADIUS_PX,
        },
        contentContainerInnerClipped: {
            overflow: 'hidden',
        },
        // The element the columned body measures itself by. It carries no inset
        // of its own, so its width is the group's content box in BOTH column
        // states — measuring the card instead would shrink by the content margin
        // at one column and oscillate across the breakpoint.
        columnsMeasureHost: {
            width: '100%',
        },
        // NOTE: no `marginHorizontal` here. The columns root is `width: '100%'`,
        // and margin sits OUTSIDE a resolved width — the grid would occupy
        // 100% + 2*margin and overrun the single card's box. The matching inset
        // is applied as PADDING via the `paddingHorizontal` prop instead.
        columnsBody: {
            width: '100%',
        },
        // One cell per ROW, always. The resolved column count is expressed as the
        // cell's `flexBasis` so the wrapping grid re-flows on resize instead of
        // the rows being re-parented into a different container.
        columnCell: {
            minWidth: 0,
        },
        // Cards of one grid row share its height (as SelectionTiles' cards do), so a row of cards reads as one band.
        columnCardOuter: { ...cardChrome, flexGrow: 1 },
        virtualizedSurfaceSegment: {
            boxShadow: 'none',
            shadowOpacity: 0,
            elevation: 0,
        },
        virtualizedSurfaceContinuesBefore: {
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            borderTopWidth: 0,
        },
        virtualizedSurfaceContinuesAfter: {
            borderBottomLeftRadius: 0,
            borderBottomRightRadius: 0,
            borderBottomWidth: 0,
            marginBottom: 0,
        },
        pageTitleLabel: {
            ...Typography.variant('meta'),
            color: theme.colors.text.secondary,
        },
        pageTitle: {
            ...Typography.default('bold'),
            ...happierPageTextMetrics('sectionTitle'),
            color: theme.colors.text.primary,
        },
        pageTitleRow: {
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: theme.space.s10,
            rowGap: theme.space.s2,
        },
        pageTitleName: {
            flexDirection: 'row',
            alignItems: 'center',
            flexShrink: 1,
            minWidth: 0,
            columnGap: theme.space.s10,
        },
        pageTitleText: {
            flexShrink: 1,
            minWidth: 0,
        },
        pageDescription: {
            ...Typography.default('regular'),
            ...happierPageTextMetrics('sectionDescription'),
            color: theme.colors.text.secondary,
            marginTop: theme.space.s2,
        },
        // The same description words read as the title row's meta (`descriptionPlacement="inline"`).
        pageDescriptionInline: {
            ...Typography.default('regular'),
            ...happierPageTextMetrics('sectionDescription'),
            color: theme.colors.text.secondary,
            flexShrink: 1,
            minWidth: 0,
        },
        // An inspector pane's section description reads at the meta step, under a body-sized row list.
        pageDescriptionInspector: {
            ...Typography.variant('meta'),
        },
        // An inspector's untitled section keeps the column heading's air above it (the heading itself takes the
        // column rhythm from `HappierPageSectionHeader`).
        pageHeaderNoTitleInspector: {
            paddingTop: PAGE_LIST_METRICS.sectionHeadingGapAbovePx,
        },
        // A page section's sheet sits on the same content margin as the grouped card; its look is the
        // shared page sheet's (`HappierPageSheet`).
        // A flat sheet's rows are full-bleed: they reach into the margin by their own padding on both sides, so
        // their glyphs and text start, and their values and chevrons end, on the content's edges; the
        // hairlines run from the text to that trailing edge (`happierPageRowDividerInset`, unframed).
        pageSheetFlat: {
            marginHorizontal: (Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX) ?? 12)
                + PAGE_LIST_METRICS.headingOpticalInsetPx - PAGE_LIST_METRICS.rowPaddingHorizontalPx,
            marginBottom: PAGE_LIST_METRICS.flatSectionEndGapPx,
        },
        // In a side pane there is no sheet edge to sit inside: the rows' glyphs and the heading start on the
        // pane's text edge, the line its header title starts on, and their trailing ends on the line its
        // header's close ends on.
        pageSheetFlatSidePane: {
            marginHorizontal: SIDE_PANE_TEXT_INSET_IN_GROUP_PX - PAGE_LIST_METRICS.rowPaddingHorizontalPx,
        },
        // Where the section adds no inset of its own (a dialog's column, a section inside a section without a sheet), its
        // heading stands on the column's edge and the flat rows' glyphs and text join it there.
        pageSheetFlatFlush: {
            marginHorizontal: -PAGE_LIST_METRICS.rowPaddingHorizontalPx,
            marginBottom: 0,
        },
        choicesFrame: {
            marginHorizontal: 0,
            marginBottom: 0,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.border.default,
            borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
            overflow: 'hidden',
        },
        pageSheet: {
            marginHorizontal: Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX),
            // IMPORTANT: allow popovers to overflow the sheet (as the grouped card does).
            overflow: 'visible',
        },
        footer: {
            paddingTop: Platform.select({ ios: 6, default: 8 }),
            paddingBottom: Platform.select({ ios: 8, default: 16 }),
            paddingHorizontal: Platform.select(ITEM_GROUP_HEADER_HORIZONTAL_PADDING_PX),
        },
        footerText: {
            ...Typography.variant('body'),
            color: theme.colors.text.secondary,
        },
        // A section on a floating surface is a menu section (the anatomy `ActionListSection` draws): no
        // card inside the floating card, the label and rows on the menu's text edge, the menu's rhythm.
        menuSection: {
            width: '100%',
            paddingVertical: MENU_ROW_METRICS.sectionPaddingVerticalPx,
        },
        menuSectionRows: {},
        menuSectionDescription: {
            paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
            paddingBottom: MENU_ROW_METRICS.paddingVerticalPx - MENU_ROW_METRICS.sectionPaddingVerticalPx,
        },
        menuSectionDescriptionText: {
            ...Typography.variant('meta'),
            color: theme.colors.text.secondary,
        },
    };
});

/**
 * The role a section's body takes on the web: its own (a radio group), else a named group, as a plugin page section
 * is (`ItemGroupPageSheet`). A name on a role-less box is never read (axe aria-prohibited-attr).
 */
function itemGroupWebRole(role: 'radiogroup' | undefined, label: string | undefined): 'radiogroup' | 'group' | undefined {
    if (Platform.OS !== 'web') return undefined;
    return role ?? (label ? 'group' : undefined);
}

/**
 * The default layout: every row inside one shared card, separated by dividers.
 * Owns the group-level accessibility container and the virtualized-chunk
 * surface joins.
 */
const ItemGroupSharedCardBody = React.memo(function ItemGroupSharedCardBody(props: Readonly<{
    children: React.ReactNode;
    accessibilityRole?: 'radiogroup';
    accessibilityLabel?: string;
    virtualizedSegment?: ItemGroupVirtualizedSegment;
    containerStyle?: StyleProp<ViewStyle>;
    clipContent?: boolean;
    bare?: boolean;
    /** A bare page section in a side pane: its content stands on the pane's text edge. */
    sidePane?: boolean;
}>) {
    const styles = stylesheet;
    const { virtualizedSegment } = props;
    if (props.bare) {
        return (
            <View
                accessibilityRole={Platform.OS === 'web' ? undefined : props.accessibilityRole}
                accessibilityLabel={props.accessibilityLabel}
                aria-label={Platform.OS === 'web' ? props.accessibilityLabel : undefined}
                role={itemGroupWebRole(props.accessibilityRole, props.accessibilityLabel)}
                style={[props.sidePane ? styles.contentContainerBareSidePane : styles.contentContainerBare, props.containerStyle]}
            >
                {/* Without the card the rows still have positions: the last one draws no hairline. */}
                {withItemGroupDividers(props.children, virtualizedSegment)}
            </View>
        );
    }
    return (
        <GlassSurface surfaceGroup="card" nested finishRole="card"
            accessibilityRole={Platform.OS === 'web' ? undefined : props.accessibilityRole}
            accessibilityLabel={props.accessibilityLabel}
            aria-label={Platform.OS === 'web' ? props.accessibilityLabel : undefined}
            role={itemGroupWebRole(props.accessibilityRole, props.accessibilityLabel)}
            style={[
                styles.contentContainerOuter,
                virtualizedSegment ? styles.virtualizedSurfaceSegment : undefined,
                virtualizedSegment?.first === false
                    ? styles.virtualizedSurfaceContinuesBefore
                    : undefined,
                virtualizedSegment?.last === false
                    ? styles.virtualizedSurfaceContinuesAfter
                    : undefined,
                props.containerStyle,
            ]}
        >
            <View style={[
                styles.contentContainerInner,
                props.clipContent ? styles.contentContainerInnerClipped : undefined,
                virtualizedSegment?.first === false
                    ? styles.virtualizedSurfaceContinuesBefore
                    : undefined,
                virtualizedSegment?.last === false
                    ? styles.virtualizedSurfaceContinuesAfter
                    : undefined,
            ]}>
                {withItemGroupDividers(props.children, virtualizedSegment)}
            </View>
        </GlassSurface>
    );
});

/**
 * A page section's body: its rows on the shared page sheet (`HappierPageSheet`, on the host palette),
 * the object plugin page sections draw too. The sheet decides the hairlines, gives its rows the sheet
 * anatomy (row inset, divider colour) and lays out `HappierPageSheetGroup`s; this adds the group's
 * accessible container, each row's position, and the joins of a virtualized section's chunks.
 */
export const ItemGroupPageSheetBody = React.memo(function ItemGroupPageSheetBody(props: Readonly<{
    children: React.ReactNode;
    accessibilityRole?: 'radiogroup';
    accessibilityLabel?: string;
    virtualizedSegment?: ItemGroupVirtualizedSegment;
    containerStyle?: StyleProp<ViewStyle>;
    clipContent?: boolean;
    /** `flat`: the same rows laid on the pane, without the card (and, in a side pane, without hairlines). */
    flat?: boolean;
    /** Flat in a side pane: the rows start on the pane's text edge. */
    sidePane?: boolean;
    /** Flat where the section adds no inset: `flush` with its column's edge, or on the rows it is nested among. */
    edge?: 'page' | 'flush' | 'rows';
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { virtualizedSegment } = props;
    // The same palette plugin pages draw with: one card, one row seam, no core-only override.
    const colors = React.useMemo(() => projectPluginUiHostPalette(theme), [theme]);
    return (
        <View
            accessibilityRole={Platform.OS === 'web' ? undefined : props.accessibilityRole}
            accessibilityLabel={props.accessibilityLabel}
            aria-label={Platform.OS === 'web' ? props.accessibilityLabel : undefined}
            role={itemGroupWebRole(props.accessibilityRole, props.accessibilityLabel)}
            style={styles.sheetBodyFill}
        >
            <HappierPageSheet
                colors={colors}
                surface={props.flat ? 'flat' : undefined}
                // The Happier sidebar anatomy (lab session-orchestration-1126 Info, Automations, Connections):
                // open rows with no hairlines between them; space and section headings carry the structure.
                rowDividers={props.flat && props.sidePane ? false : undefined}
                gradient={resolveThemeSurfaceFinish(theme, 'card')}
                renderMaterialSurface={renderThemeMaterialSurface}
                // App callers pass React Native layout styles; the shared sheet keeps its own look under them.
                style={[
                    styles.pageSheet,
                    // Without a card, the rows' glyphs and text start on the section heading's edge; the
                    // press fill and hairlines take the row padding into the margin.
                    props.flat ? (props.sidePane ? styles.pageSheetFlatSidePane : styles.pageSheetFlat) : undefined,
                    props.clipContent ? styles.contentContainerInnerClipped : undefined,
                    // A virtualized section's chunks read as one sheet: no grounding between them.
                    virtualizedSegment ? styles.virtualizedSurfaceSegment : undefined,
                    virtualizedSegment?.first === false ? styles.virtualizedSurfaceContinuesBefore : undefined,
                    virtualizedSegment?.last === false ? styles.virtualizedSurfaceContinuesAfter : undefined,
                    props.containerStyle,
                    props.flat && props.edge === 'flush' ? styles.pageSheetFlatFlush : undefined,
                ] as HappierPageSheetProps['style']}
            >
                {withItemGroupSheetRows(props.children, virtualizedSegment)}
            </HappierPageSheet>
        </View>
    );
});

type ItemGroupRowProps = { showDivider?: boolean };

/**
 * The layout used by groups that asked for columns.
 *
 * ONE renderer, at every width and every row count. The resolved column count is
 * a measured, transient value, so it may only decide STYLE — never which
 * component renders a row, and never which container a row lives in. Rows are
 * always the direct cells of a single wrapping grid; collapsing to one column is
 * `flexBasis: '100%'` on those same cells, and the shared-card chrome moves onto
 * a surface View that is present in both states. A resize is therefore a pure
 * re-layout: every row keeps its identity, state, in-flight animation, expansion
 * and measured height.
 *
 * Collapsed to one column this is VISUALLY the shared card — same chrome, same
 * dividers, same row corners — but it is NOT the same tree: the grid root, one
 * cell View per row, and a per-row rounding View sit between the card and the
 * rows, and `contentContainerInner`'s radius lands per row instead of once. All
 * three are transparent, full-width and unclipped, so they move no pixel; they
 * are the price of never swapping renderers. What the group genuinely owes in
 * both states is its accessible name, which is why it is applied here too.
 *
 * Lives in its own component so the measurement — and the column-count state it
 * owns — is paid for ONLY by groups that actually asked for columns.
 */
const ItemGroupColumnedBody = React.memo(function ItemGroupColumnedBody(props: Readonly<{
    children: React.ReactNode;
    columns: number;
    accessibilityLabel?: string;
    containerStyle?: StyleProp<ViewStyle>;
    contentMarginPx?: number;
}>) {
    const styles = stylesheet;

    // The column count comes from THIS GROUP's own measured width, never from
    // `useWindowDimensions`: an ItemGroup is routinely a `flex: 1` pane beside a
    // fixed rail — settings panes, docked columns — where the window width is
    // unrelated to the room a row actually gets, and a narrow pane inside a wide
    // window would be dealt columns far below ITEM_GROUP_COLUMN_MIN_WIDTH_PX.
    // SelectionList reads the same resolver off its own container for the same
    // reason. Before the first layout there is no width, and the resolver falls
    // to one column rather than guessing from the viewport.
    //
    // The COUNT is the state, not the width. A web ResizeObserver reports a
    // fresh width for every sub-pixel reflow, and holding the raw number would
    // re-render the whole group each time for an identical layout. The width
    // lives in a ref because nothing renders it — it is only ever this
    // resolver's input.
    const measuredContentWidthRef = React.useRef<number | undefined>(undefined);
    const [widthColumns, setWidthColumns] = React.useState(1);
    const resolveColumnCountForContentWidth = React.useCallback((contentWidthPx: number | undefined): number => {
        if (contentWidthPx === undefined) return 1;
        return resolveItemGroupColumnCountForWidth({
            availableWidthPx: contentWidthPx,
            requestedColumns: props.columns,
        });
    }, [props.columns]);
    // Holding the count rather than the width would otherwise strand a stale
    // count whenever the resolver's OWN input moves — a caller narrowing
    // `columns`. No-op on mount, where both sides are already 1.
    React.useEffect(() => {
        const next = resolveColumnCountForContentWidth(measuredContentWidthRef.current);
        setWidthColumns((current) => (current === next ? current : next));
    }, [resolveColumnCountForContentWidth]);

    const contentMarginPx = props.contentMarginPx ?? Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX) ?? 0;
    const handleMeasureLayout = React.useCallback((event: LayoutChangeEvent) => {
        const measuredWidthPx = event.nativeEvent.layout.width;
        if (!Number.isFinite(measuredWidthPx) || measuredWidthPx <= 0) return;
        // The cards sit inside the group's content margin on both edges, so what
        // the columns actually share is the measured box less those two insets.
        const contentWidthPx = measuredWidthPx - (2 * contentMarginPx);
        measuredContentWidthRef.current = contentWidthPx;
        const next = resolveColumnCountForContentWidth(contentWidthPx);
        setWidthColumns((current) => (current === next ? current : next));
    }, [contentMarginPx, resolveColumnCountForContentWidth]);

    const rows = React.useMemo(
        () => flattenItemGroupElementChildren(props.children),
        [props.children],
    );

    // A lone row (or a solitary empty state) must not render as a half-width
    // card next to dead space, and the count can never exceed the rows there are
    // to deal out. Both are layout facts about this render, so they land on the
    // resolved column count and stop there.
    const activeColumns = rows.length < 2 ? 1 : Math.min(widthColumns, rows.length);
    const isGrid = activeColumns > 1;

    // The gutter is per-cell PADDING rather than the grid's `columnGap`: a
    // percentage `flexBasis` plus a gap sums to more than 100% and wraps every
    // cell onto its own line. Half the gutter on each cell makes the gap between
    // two adjacent cards exactly ITEM_GROUP_COLUMN_GAP_PX, and the grid takes
    // the remainder of the content margin so the outer card edges still land
    // exactly where the single shared card's edges do.
    const cellGutterPx = isGrid ? ITEM_GROUP_COLUMN_GAP_PX / 2 : 0;
    const cellStyle = React.useMemo<ViewStyle>(() => ({
        flexBasis: `${100 / activeColumns}%`,
        paddingHorizontal: cellGutterPx,
    }), [activeColumns, cellGutterPx]);

    return (
        <View
            // The measuring host, and the group's accessibility container. It
            // carries no inset, so the width it reports is the same content box
            // in both column states: measuring the card itself would lose the
            // content margin at one column and oscillate across the breakpoint.
            style={styles.columnsMeasureHost}
            onLayout={handleMeasureLayout}
            accessibilityLabel={props.accessibilityLabel}
            aria-label={Platform.OS === 'web' ? props.accessibilityLabel : undefined}
            role={itemGroupWebRole(undefined, props.accessibilityLabel)}
        >
            <GlassSurface surfaceGroup="card" nested enabled={!isGrid} solidColor={isGrid ? 'transparent' : undefined} finishRole={isGrid ? null : 'card'}
                style={[
                    // Collapsed to one column the group IS the single shared card,
                    // so the chrome sits here — on a View that exists in both
                    // states — instead of on a second, competing body component.
                    isGrid ? undefined : styles.contentContainerOuter,
                    props.containerStyle,
                ]}
            >
                <ItemGroupColumns
                    activeColumns={activeColumns}
                    style={isGrid && contentMarginPx < cellGutterPx
                        ? [styles.columnsBody, { width: 'auto', marginHorizontal: contentMarginPx - cellGutterPx }]
                        : styles.columnsBody}
                    paddingHorizontal={isGrid ? Math.max(0, contentMarginPx - cellGutterPx) : 0}
                    paddingVertical={0}
                    columnGap={0}
                    rowGap={isGrid ? ITEM_GROUP_COLUMN_ROW_GAP_PX : 0}
                >
                    {rows.map((row, index) => {
                        const isLast = index === rows.length - 1;
                        // Each card is its own surface, so it is simultaneously
                        // first and last and draws no divider. Collapsed, the rows
                        // share one surface again and the dividers come back.
                        const showDivider = isGrid
                            ? false
                            : !isLast && (row.props as ItemGroupRowProps).showDivider !== false;
                        return (
                            <View
                                key={row.key ?? `item-group-cell-${index}`}
                                style={[styles.columnCell, cellStyle]}
                            >
                                <GlassSurface surfaceGroup="card" nested enabled={isGrid} solidColor={isGrid ? undefined : 'transparent'} finishRole={isGrid ? 'card' : null} style={isGrid ? styles.columnCardOuter : styles.contentContainerInner}>
                                    <ItemGroupRowPositionProvider
                                        value={isGrid
                                            ? { isFirst: true, isLast: true }
                                            : { isFirst: index === 0, isLast }}
                                    >
                                        {React.cloneElement(row, { showDivider } as ItemGroupRowProps)}
                                    </ItemGroupRowPositionProvider>
                                </GlassSurface>
                            </View>
                        );
                    })}
                </ItemGroupColumns>
            </GlassSurface>
        </View>
    );
});

/**
 * The surface a section takes when it does not choose one: the person's choice at the app's root
 * (`PageSectionSurfacePreference`), or a nearer surface's own. A page hosted in a side pane (Session Info
 * beside its conversation, lab csinfo I2) lays its sections flat on the pane — open rows, no card (and in a
 * side pane no hairlines) — so it reads as the pane's own content rather than a page of cards squeezed beside a page.
 */
export function ItemGroupDefaultSurfaceProvider(props: Readonly<{ value: 'sheet' | 'flat'; children?: React.ReactNode }>) {
    return <HappierPageSectionDefaultSurfaceContext.Provider value={props.value}>{props.children}</HappierPageSectionDefaultSurfaceContext.Provider>;
}

export const ItemGroup = React.memo<ItemGroupProps>((props) => {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const maxWidth = useLayoutMaxWidth();

    const presentation = useListPresentation();
    const isPage = presentation === 'page';
    const pageFrameWidthPx = isPage ? React.use(PageFrameWidthsContext)?.column : undefined;
    // A contained scope (a column or widget body that owns its padding) adds no second inset, page or grouped.
    const contained = usePageListInsets() === 'contained';
    // A page section inside another section (a capture view's banner) stands where that section placed it: it adds no
    // second inset, and an untitled one no second gap. A titled one keeps its heading's own top spacing, because an
    // ItemGroup's children stack flush (Variables' disclosed value under its table).
    const nested = useIsInsideItemSection() && isPage;
    // A grouped contained scope is a widget body (WidgetFrame): its rows reach the card's edges at any card width,
    // never the reading column centred inside a wide card.
    const widgetBody = contained && !isPage;
    const {
        title,
        description,
        action,
        actionLayout,
        titleAccessory,
        descriptionPlacement,
        titleLeading,
        children,
        accessibilityRole,
        accessibilityLabel,
        style,
        headerStyle,
        titleStyle,
        titleRole,
        containerStyle,
        constrainToContentWidth = true,
        selectableItemCountOverride,
        virtualizedSegment,
        columns,
        clipContent = false,
        surface: surfaceProp,
        density,
        rows = 'rows',
        testID,
    } = props;
    const defaultSurface = React.useContext(HappierPageSectionDefaultSurfaceContext);
    const floatingSurface = useFloatingListSurface();
    const sidePaneTextEdge = useSidePaneTextEdge();
    const inspector = usePageRowDensityOverride() === 'inspector';
    // An inspector pane and a dialog body are columns: their sections stand at the column heading rhythm.
    const sectionRhythm = usePageSectionRhythm();
    const columnRhythm = inspector || sectionRhythm === 'column';
    // An inline description is the title row's meta: only a page section with a plain title and a short phrase has one,
    // in a column with room for it beside the title. A phone's column has none: the phrase would wrap onto a line of its
    // own and read as a lower-case fragment, so there it is the section's description, a sentence under the title (R4-12).
    const wantsInlineDescription = descriptionPlacement === 'inline' && isPage && typeof title === 'string' && Boolean(description);
    const inlineDescription = wantsInlineDescription && !isHappierPageRowNarrow(pageFrameWidthPx);
    const belowDescription = wantsInlineDescription && !inlineDescription && typeof description === 'string'
        ? description.charAt(0).toLocaleUpperCase() + description.slice(1) : description;
    const renderPageDescription = (content: React.ReactNode) => (
        <Text style={[styles.pageDescription, inspector ? styles.pageDescriptionInspector : null]}>{content}</Text>
    );
    // Only page sections that choose no surface take it: menus and pickers opened from the pane reset to
    // grouped rows, and a section laid out as its own surface (`none`) stays as it is.
    const inChoicesFrame = surfaceProp === 'choices';
    const surface = surfaceProp === 'choices' ? 'sheet' : surfaceProp ?? 'sheet';
    const hasRows = React.Children.toArray(children).length > 0;
    const flatSheet = isPage && (inChoicesFrame || (surfaceProp === undefined && defaultSurface === 'flat'));
    // A flat page section in a side pane (Session Info) keeps the pane's text edge, not a page's optical inset.
    const sidePaneFlat = sidePaneTextEdge && flatSheet && !inChoicesFrame;
    const enclosingSection = useHappierPageSection();
    // A flat section among another section's rows keeps those rows' edge; one that adds no inset otherwise is flush.
    const nestedInRows = flatSheet && nested && enclosingSection !== null;
    const flatEdge = inChoicesFrame ? 'page' : nestedInRows ? 'rows' : contained || nested ? 'flush' : 'page';
    const resolvedAccessibilityLabel = accessibilityLabel ?? (typeof title === 'string' ? title : undefined);
    // Bare rows in a contained scope (a widget body or flow, grouped or page) bleed by their own padding: their
    // marks and titles keep the column's edge (the frame header's mark, a flow's Name and section titles), while
    // the press fill and dividers reach into the column's padding. Only the rows bleed (each row reads the
    // amount through `useSectionRowBleedStyle`); the section itself stays in the column, so its tiles and notes are never cut at a clipping edge.
    const groupedRowPaddingPx = ITEM_ROW_PADDING_HORIZONTAL[useResolvedItemDensity(density)];
    const rowPaddingPx = isPage ? PAGE_LIST_METRICS.rowPaddingHorizontalPx : groupedRowPaddingPx;
    const wantsColumns = (columns ?? 1) > 1;
    // A column grid's cells are cards of their own: their rows stay in their cells. A widget body's rows already
    // stand on the body edge with no inset of their own (`useWidgetBodyRowEdge`), so there is nothing to bleed by:
    // bleeding them put their marks a row inset outside the body (the Machines widget, LABPARITY-ACCEPT-B fix 12).
    const bodyEdgeRows = useWidgetBodyRowEdge();
    const bleedRows = contained && surface === 'none' && !wantsColumns && !bodyEdgeRows;
    // A bare page section's rows stand on the section's content edge, where its tiles and collections stand and
    // (by the heading's optical inset) its title: glyphs and chevrons on those edges, fills reaching into the margin,
    // as a flat sheet's rows do. The margin is wider than the bleed, so nothing reaches a clipping edge.
    // In a side pane the section's content edge is the pane's text edge itself (no heading optical inset), so its rows
    // bleed by their whole padding and their glyphs stand on that edge.
    const sidePaneBare = sidePaneTextEdge && isPage && surface === 'none' && !wantsColumns && !contained && !nested;
    const rowBleedPx = bleedRows ? rowPaddingPx
        : sidePaneBare ? rowPaddingPx
        : isPage && surface === 'none' && !wantsColumns ? rowPaddingPx - PAGE_LIST_METRICS.headingOpticalInsetPx : 0;
    // Free content in that bare page section (a fact strip, a note) stands where its rows' text and its title stand.
    const pageContentInsetPx = isPage && surface === 'none' && !wantsColumns && !bleedRows && !sidePaneBare
        ? rowPaddingPx - rowBleedPx : 0;
    const resolvedContainerStyle = inChoicesFrame ? [styles.choicesFrame, containerStyle]
        : contained || nested ? [styles.containedContent, containerStyle] : containerStyle;
    // A section on a popover, menu or its phone sheet, carded or not: a floating surface draws no card, so
    // both take the menu anatomy and every row there shares the menu's text edge (a flat group kept the
    // grouped margin and sat 12 px in from the carded rows beside it). A column grid, a virtualized chunk
    // or a contained scope keeps its own composition.
    const floatingMenuSection = floatingSurface && !isPage && !contained && (surface === 'sheet' || surface === 'none')
        && !wantsColumns && !virtualizedSegment;
    if (wantsColumns && clipContent) {
        throw new Error('ItemGroup clipContent cannot be combined with columns');
    }
    resolveHappierItemGroupConstraints({
        role: accessibilityRole,
        accessibilityLabel: resolvedAccessibilityLabel,
        columns: columns ?? 1,
        virtualized: Boolean(virtualizedSegment),
    });

    const selectableItemCount = React.useMemo(() => {
        if (typeof selectableItemCountOverride === 'number') {
            return selectableItemCountOverride;
        }
        return countSelectableItems(children);
    }, [children, selectableItemCountOverride]);

    if (floatingMenuSection) {
        return (
            <View testID={testID} style={[styles.menuSection, style]}>
                {/* The title stands on the menu's one text edge, with its rows (HAPPIER_MENU_ROW_METRICS). */}
                {props.header === 'none' ? null : typeof title === 'string'
                    ? <SelectionListOptionPresentationContext.Provider value="menu"><SelectionListSectionHeader title={title} /></SelectionListOptionPresentationContext.Provider>
                    : title ?? null}
                <MenuSectionRowsContext.Provider value={true}>
                <BareSectionRowsContext.Provider value={false}>
                <SectionRowBleedContext.Provider value={0}>
                    {/* Free content (a button row, a details head) stands on the menu rows' text edge, as rows bring
                        their own padding: `BareSectionContent` takes this inset back. */}
                    <BareRowBleedContext.Provider value={MENU_ROW_METRICS.paddingHorizontalPx}>
                    <BarePageContentInsetContext.Provider value={0}>
                    <SectionItemDensityProvider value={density}>
                        <HappierItemGroupBehavior
                            accessibilityRole={accessibilityRole}
                            accessibilityLabel={resolvedAccessibilityLabel}
                            selectableItemCount={selectableItemCount}
                            renderContent={(projectedChildren) => (
                                <View
                                    accessibilityRole={Platform.OS === 'web' ? undefined : accessibilityRole}
                                    accessibilityLabel={resolvedAccessibilityLabel}
                                    aria-label={Platform.OS === 'web' ? resolvedAccessibilityLabel : undefined}
                                    role={itemGroupWebRole(accessibilityRole, resolvedAccessibilityLabel)}
                                    style={[styles.menuSectionRows, containerStyle]}
                                >
                                    {projectedChildren}
                                </View>
                            )}
                        >
                            {children}
                        </HappierItemGroupBehavior>
                    </SectionItemDensityProvider>
                    </BarePageContentInsetContext.Provider>
                    </BareRowBleedContext.Provider>
                </SectionRowBleedContext.Provider>
                </BareSectionRowsContext.Provider>
                </MenuSectionRowsContext.Provider>
                {description ? (
                    <View style={styles.menuSectionDescription}>
                        <Text style={styles.menuSectionDescriptionText}>{description}</Text>
                    </View>
                ) : null}
            </View>
        );
    }

    return (
        <View testID={testID} {...{ dataSet: isPage ? themeSurfaceDataSet('settings-section', 'root', 'default') : undefined }} style={[styles.wrapper, style]}>
            <View style={[styles.container, contained || nested ? styles.containedContainer : null, constrainToContentWidth && !widgetBody ? { maxWidth } : undefined]}>
                {/* Header */}
                {props.header === 'none' ? null : isPage && (title || description || action) ? (
                    <HappierPageSectionHeader
                        title={(titleAccessory || titleLeading || inlineDescription) && typeof title === 'string' ? (
                            <View style={styles.pageTitleRow}>
                                {/* The mark stays beside the first line of its name; only the accessory wraps below. */}
                                <View style={styles.pageTitleName}>
                                    {titleLeading}
                                    <Text accessibilityRole="header" aria-level={2} style={[styles.pageTitle, styles.pageTitleText, titleStyle]}>{title}</Text>
                                </View>
                                {titleAccessory}
                                {inlineDescription ? <Text style={styles.pageDescriptionInline}>{description}</Text> : null}
                            </View>
                        ) : title}
                        description={inlineDescription ? undefined : typeof belowDescription === 'string' ? belowDescription : belowDescription ? renderPageDescription(belowDescription) : undefined}
                        action={action ?? undefined}
                        actionLayout={actionLayout}
                        columnWidthPx={pageFrameWidthPx}
                        insetPx={contained ? 0
                            : nested ? (nestedInRows ? enclosingSection.rowInsetPx : 0)
                            : sidePaneFlat ? SIDE_PANE_TEXT_INSET_IN_GROUP_PX
                            : (Platform.select(ITEM_GROUP_CONTENT_MARGIN_HORIZONTAL_PX) ?? 12) + PAGE_LIST_METRICS.headingOpticalInsetPx}
                        renderText={(input) => input.role === 'sectionTitle'
                            ? <Text accessibilityRole="header" aria-level={2} style={[titleRole === 'label' ? styles.pageTitleLabel : styles.pageTitle, titleStyle]}>{input.text}</Text>
                            : renderPageDescription(input.text)}
                        // The heading's rule opens a run of flat rows; a section laid out as cards has none to open.
                        ruleColor={flatSheet && !sidePaneFlat && !wantsColumns ? theme.colors.border.default : undefined}
                        // App callers pass React Native layout styles; the shared header keeps its own anatomy under them.
                        // An inspector (a side pane's sections) or a dialog body is a column: its headings stand close to their rows.
                        rhythm={columnRhythm ? 'column' : 'page'}
                        style={headerStyle as HappierPageSectionHeaderProps['style']}
                    />
                ) : isPage ? (
                    virtualizedSegment?.first !== false && !nested ? <View style={[styles.pageHeaderNoTitle, columnRhythm ? styles.pageHeaderNoTitleInspector : null, headerStyle]} /> : null
                ) : title ? (
                    // A grouped list (a picker, a dialog's list) draws the same mark and trailing action a page section
                    // does, on the eyebrow's quieter line (lab session-orchestration N1: "✓ From Happier · 10").
                    <View style={[styles.header, titleLeading || action ? styles.groupedHeaderRow : null, headerStyle]}>
                        {titleLeading ?? null}
                        {typeof title === 'string' ? (
                            <Eyebrow style={[styles.headerText, titleLeading || action ? styles.groupedHeaderTitle : null, titleStyle]}>
                                {title}
                            </Eyebrow>
                        ) : (
                            title
                        )}
                        {action ?? null}
                    </View>
                ) : virtualizedSegment?.first !== false ? (
                    // Add top margin when there's no title
                    <View style={[styles.headerNoTitle, headerStyle]} />
                ) : null}

                {/* Content Container. A page section decides its rows' leading column once; only page
                    rows register with it (see `sectionLeadingColumn.tsx`). */}
                {/* A section with no rows (its only row is conditional and absent) keeps its heading but draws no
                    empty sheet: an empty card reads as a stray rule (QA-RERUN-1113 F7). */}
                {hasRows ? <SectionLeadingColumnProvider>
                {/* A section laid out as its own surface (`none`: an index of services, machines, accounts) is always flat,
                    and so is what it holds: a page list inside takes no card of its own under either section style (R4-18). */}
                <HappierPageSectionDefaultSurfaceContext.Provider value={surfaceProp === 'none' ? 'flat' : defaultSurface}>
                <SectionItemDensityProvider value={density}>
                <SectionRowRoleProvider value={rows}>
                <BareSectionRowsContext.Provider value={surface === 'none' && !bleedRows}>
                <BareRowBleedContext.Provider value={0}>
                <BarePageContentInsetContext.Provider value={pageContentInsetPx}>
                <SectionRowBleedContext.Provider value={rowBleedPx}>
                    <HappierItemGroupBehavior
                        accessibilityRole={accessibilityRole}
                        accessibilityLabel={resolvedAccessibilityLabel}
                        selectableItemCount={selectableItemCount}
                        renderContent={(projectedChildren) => wantsColumns ? (
                            <ItemGroupColumnedBody
                                columns={columns ?? 1}
                                accessibilityLabel={resolvedAccessibilityLabel}
                                containerStyle={resolvedContainerStyle}
                                contentMarginPx={contained ? 0 : undefined}
                            >
                                {projectedChildren}
                            </ItemGroupColumnedBody>
                        ) : isPage && surface === 'sheet' ? (
                            <ItemGroupPageSheetBody
                                accessibilityRole={accessibilityRole}
                                accessibilityLabel={resolvedAccessibilityLabel}
                                virtualizedSegment={virtualizedSegment}
                                containerStyle={resolvedContainerStyle}
                                clipContent={clipContent}
                                flat={flatSheet}
                                sidePane={sidePaneFlat}
                                edge={flatEdge}
                            >
                                {projectedChildren}
                            </ItemGroupPageSheetBody>
                        ) : (
                            <ItemGroupSharedCardBody
                                accessibilityRole={accessibilityRole}
                                accessibilityLabel={resolvedAccessibilityLabel}
                                virtualizedSegment={virtualizedSegment}
                                containerStyle={resolvedContainerStyle}
                                clipContent={clipContent}
                                bare={surface === 'none'}
                                sidePane={sidePaneBare}
                            >
                                {projectedChildren}
                            </ItemGroupSharedCardBody>
                        )}
                    >
                        {children}
                    </HappierItemGroupBehavior>
                </SectionRowBleedContext.Provider>
                </BarePageContentInsetContext.Provider>
                </BareRowBleedContext.Provider>
                </BareSectionRowsContext.Provider>
                </SectionRowRoleProvider>
                </SectionItemDensityProvider>
                </HappierPageSectionDefaultSurfaceContext.Provider>
                </SectionLeadingColumnProvider> : null}

                {/* Footer (grouped presentation only; a page reads it as the section description) */}
                {!isPage && description && (
                    // A contained footer sits on the rows' text edge, one row inset in from the card.
                    <View style={[styles.footer, contained ? { paddingHorizontal: rowPaddingPx } : null]}>
                        <Text style={styles.footerText}>
                            {description}
                        </Text>
                    </View>
                )}
            </View>
        </View>
    );
});
