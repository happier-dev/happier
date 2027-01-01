import * as React from 'react';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveSelectionListPaint } from './selectionListPaint';
import { SelectionListThemeSurfaceContext } from './SelectionListThemeSurfaceContext';
import { View, Platform, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { resolveItemGroupHeaderHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { ITEM_ICON_BOX_SIZE, ITEM_ICON_MARGIN_RIGHT, ITEM_ROW_PADDING_HORIZONTAL, MENU_ROW_METRICS, resolveItemTextColumnInset } from '@/components/ui/lists/itemDensityMetrics';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { MenuGroupSeparator } from '@/components/ui/lists/MenuGroupSeparator';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';

import { buildSelectionListSectionHeaderGridA11yProps } from './buildSelectionListOptionA11yProps';
import { SELECTION_LIST_CARD_CONTENT_INSET_PX } from './_constants';
import { SelectionListPageTextEdgeContext } from './SelectionListPageTextEdgeContext';
import { SELECTION_LIST_SELECTED_MARK_GAP_PX, SelectionListOptionPresentationContext, SelectionListPartedSectionContext, SelectionListRosterContext, SelectionListSelectedMarkContext } from './SelectionListOptionPresentationContext';
import type { SelectionListSectionAction } from './_types';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';


/**
 * R6 — Premium UI design polish (Fix 1): a lighter, command-bar-style section
 * header used for SelectionList sections on web. Replaces the heavy `ItemGroup`
 * chrome (background card + 32pt padded title bar) that gave the picker a
 * settings-list feel.
 *
 * Visual contract:
 *  - Web: a flat label rendered with a thin top border so consecutive sections
 *    read as a continuous command-bar list.
 *  - Native: keeps the iOS-style padding/typography that `ItemGroup` already
 *    provides (we render the same shape but without the surface card around
 *    rows; the orchestrator owns row chrome).
 *
 * The component is presentational: it doesn't own selection state, dividers
 * between rows, or any interactivity. It is rendered by `SelectionList.tsx`
 * directly above the option rows for non-virtualized sections, and by the
 * virtualized section helper above the virtualized list host.
 */
export type SelectionListSectionHeaderProps = Readonly<{
    /** Section title, rendered in its own (sentence) case. May be undefined. */
    title?: string;
    /**
     * Optional count rendered to the right of the title with tabular-nums so
     * width stays stable as numbers tick.
     */
    count?: number;
    /** The title is a path or identifier, set in the mono role. */
    monoTitle?: boolean;
    /** What the section holds, finishing the heading's thought on its own line in quieter ink. */
    description?: string;
    /** One sentence true of every row below, read in full on its own line under the heading. */
    note?: string;
    /** A small mark before the title, on the heading's row (static sections only). */
    titleLeading?: React.ReactNode;
    /** Optional section-owned action rendered at the trailing edge. */
    rightAccessory?: React.ReactNode;
    /** The section's one quiet destination, drawn as a text link at the trailing edge. */
    action?: SelectionListSectionAction;
    /** In the hidden copy that measures the list: the same height, with nothing to press or name. */
    measureMode?: boolean;
    /** Stable testID anchor (e.g. `<sectionTestId>:header`). */
    testID?: string;
    /** Whose header this is, so one section can be parted ({@link SelectionListPartedSectionContext}). */
    sectionId?: string;
    /** A section is drawn before this one: in a {@link SelectionListRosterContext} roster it opens with the rule. */
    followsSection?: boolean;
    /** Optional host-owned layout override; typography and accessory behavior remain canonical here. */
    containerStyle?: StyleProp<ViewStyle>;
    /**
     * The header's identity as a GRID ROW, when the popup composes its rows
     * with the grid pattern. A grid may own only rows, and this header renders
     * text, so it takes a row of its own containing one full-width
     * `columnheader` — see `buildSelectionListSectionHeaderGridA11yProps`.
     *
     * Absent in `listbox` mode and in the identity-free measure mirror, both of
     * which keep the historical role-free markup.
     */
    gridRow?: Readonly<{
        /** Popup-wide 1-based `aria-rowindex`, from the shared row model. */
        rowIndex: number;
        /** The grid's declared column count — what this header spans. */
        columnCount: number;
    }>;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        // R13 (Fix 4): drop the full-width 1pt top border that R6 used. The
        // command-bar surface reads as a continuous list without an explicit
        // divider — section grouping comes from typography + vertical rhythm.
        ...(Platform.select({
            web: {
                paddingHorizontal: theme.space.s16,
                paddingTop: theme.space.s10,
                paddingBottom: theme.space.s4,
            },
            default: {
                paddingHorizontal: theme.space.s16,
                paddingTop: Platform.select({ ios: 16, default: 14 }),
                paddingBottom: Platform.select({ ios: 6, default: 6 }),
            },
        }) as object),
    },
    label: {
        flex: 1,
        // U8.5 craft S1: a sentence-case group label in the secondary text colour, medium weight —
        // the group reads by weight and rhythm, not by an uppercase eyebrow.

        color: resolveSelectionListPaint(theme, 'provider').foreground.color,
        ...Typography.variant('meta', 'medium'),

    },
    action: {

        color: theme.colors.text.secondary,
        ...Typography.variant('meta', 'medium'),

    },
    // Over a card grid the heading starts where the cards' text does, not at the list-row inset.
    cardContainer: {
        paddingHorizontal: SELECTION_LIST_CARD_CONTENT_INSET_PX,
    },
    // Menu presentation: the title starts where the edge-to-edge menu rows start (their shared inset).
    menuContainer: {
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
    },
    // The list is the page: the title starts under the page's own title.
    pageTextEdgeContainer: {
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
    },
    // Section presentation: the title starts where a grouped `ItemGroup` title does, in its type role.
    sectionContainer: {
        paddingHorizontal: resolveItemGroupHeaderHorizontalInsetPx(),
    },
    sectionLabel: {
        ...Typography.variant('body', 'medium'),
    },
    sectionDescription: {
        ...Typography.variant('body'),
    },
    // A heading with a box leads its rows: the label role in full ink, its box in the rows' own leading column
    // (`Item`'s padding, glyph box and gap at the person's density).
    checkboxLabel: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'semiBold'),
    },
    checkbox: {
        alignItems: 'center',
    },
    // Paths are mono (DESIGN.md), one step quieter than the proportional label.
    monoLabel: {
        ...Typography.mono(),
    },
    labelBesideTrailing: {
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: 'auto',
    },
    trailingGap: {
        flex: 1,
        minWidth: theme.space.s8,
    },
    actionSeparator: {
        marginRight: theme.space.s6,
        marginLeft: theme.space.s6,
    },
    // The rule a section opens with (machine-pick-1204 p-cols): the rows above end the rhythm's half-step over it.
    rule: {
        height: StyleSheet.hairlineWidth,
        marginTop: theme.space.s6,
        backgroundColor: theme.colors.border.default,
    },
    // Outside a menu the hairline spans the choices it closes.
    parted: {
        marginHorizontal: 0,
    },
    // A roster's titles stand the same step under the line above them, the search field's or a section's rule.
    rosterContainer: {
        paddingTop: theme.space.s14,
    },
    markReserve: {
        width: ICON_SIZE.sm + SELECTION_LIST_SELECTED_MARK_GAP_PX,
    },
    // A mark before the title stands on the title's line, a word space from it.
    titleLeading: {
        marginRight: theme.space.s6,
        alignItems: 'center',
        justifyContent: 'center',
    },
    // The heading's second half: the title's type, one ink step quieter, the gap a word space would leave.
    descriptionFill: {
        flexGrow: 1,
        flexBasis: 0,
    },
    description: {
        flexShrink: 1,
        minWidth: 0,
        marginLeft: theme.space.s8,
        color: theme.colors.text.tertiary,
        ...Typography.variant('meta'),
    },
    // The note takes the line under the heading and wraps there.
    containerWithNote: {
        flexWrap: 'wrap',
    },
    note: {
        flexBasis: '100%',
        color: theme.colors.text.secondary,
        ...Typography.variant('meta'),
    },
    count: {
        color: theme.colors.text.tertiary,
        fontSize: Platform.select({ ios: 13, default: 12 }),
        lineHeight: Platform.select({ ios: 18, default: 16 }),
        marginLeft: theme.space.s8,
    },
}));

/**
 * Render a SelectionList section header. Intentionally tiny: only paints
 * typography + the optional count accessory. Empty titles render nothing.
 */
export function SelectionListSectionHeader(
    props: SelectionListSectionHeaderProps,
): React.ReactElement | null {
    const styles = stylesheet;
    const presentation = React.useContext(SelectionListOptionPresentationContext);
    const surface = React.useContext(SelectionListThemeSurfaceContext)?.sectionTitle;
    const themeSurfaceEnabled = useHappierThemeSurfaceOverridesEnabled();
    const isCard = presentation === 'card';
    const density = useResolvedItemDensity();
    const roster = React.useContext(SelectionListRosterContext);
    const parted = React.useContext(SelectionListPartedSectionContext);
    const pageTextEdge = React.useContext(SelectionListPageTextEdgeContext);
    const inCheckboxList = React.useContext(SelectionListSelectedMarkContext) === 'checkbox';
    // A menu's untitled group after another (its operations after its choices) starts with the menu's group
    // separator, as `SelectableMenuResults` draws it, so it never reads as the group above. A roster keeps its rule.
    const rule = props.followsSection !== true ? null
        : roster ? <View style={styles.rule} />
        : (presentation === 'menu' || (parted !== null && props.sectionId === parted)) && (props.title === undefined || props.title.length === 0)
            ? <MenuGroupSeparator testID={props.testID === undefined ? undefined : `${props.testID}:group-separator`}
                style={presentation === 'menu' ? undefined : styles.parted} />
            : null;
    if (props.title === undefined || props.title.length === 0) return rule;
    const title = props.title;
    // A header with trailing context (a list's column names) keeps its count and action beside its title, "Presets 5 ·
    // Manage", and gives the trailing edge to that context; otherwise the action holds the trailing edge.
    const selectionState = props.action?.selectionState;
    // In a checkbox list a heading stands on its rows' columns: its box over their boxes, or, without one (a subgroup),
    // its words over their words. Every "Select all" says which section it selects.
    const trailing = props.rightAccessory != null && props.rightAccessory !== false;
    const sectionAction = props.action;
    const actionLabel = selectionState === 'all'
        ? sectionAction?.clearSelectionLabel ?? t('transcript.selection.deselectAll')
        : sectionAction?.label;
    const action = sectionAction && !props.measureMode ? (
        <>
            {trailing ? <Text style={[styles.count, styles.actionSeparator]}>·</Text> : null}
            <HappierPressable
                testID={sectionAction.testID}
                accessibilityRole="link"
                accessibilityLabel={inCheckboxList ? `${actionLabel}, ${title}` : actionLabel}
                onPress={sectionAction.onPress}
            >
                <Text style={styles.action}>{actionLabel}</Text>
            </HappierPressable>
        </>
    ) : null;
    // In `grid` mode the header's own box becomes the row's single cell, so the
    // visible chrome — padding, typography, the count accessory — stays on the
    // exact same node it has always been on, and only a role-carrying row is
    // added around it.
    const gridAria = props.gridRow === undefined
        ? null
        : buildSelectionListSectionHeaderGridA11yProps({
            pattern: 'grid',
            rowIndex: props.gridRow.rowIndex,
            columnCount: props.gridRow.columnCount,
        });
    const boxStyle = [styles.checkbox, { width: ITEM_ICON_BOX_SIZE[density], marginRight: ITEM_ICON_MARGIN_RIGHT[density] }];
    const boxGlyph = <SelectionCheckGlyph state={selectionState === 'some' ? 'mixed' : selectionState === 'all' ? 'checked' : 'unchecked'} />;
    const header = (
        <View
            testID={props.testID}
            style={[styles.container, props.note ? styles.containerWithNote : null, isCard ? styles.cardContainer : null, presentation === 'menu' ? styles.menuContainer : null, presentation === 'section' ? styles.sectionContainer : null, roster ? styles.rosterContainer : null, pageTextEdge ? styles.pageTextEdgeContainer : null, inCheckboxList ? { paddingLeft: selectionState === undefined ? resolveItemTextColumnInset(density) : ITEM_ROW_PADDING_HORIZONTAL[density], paddingRight: ITEM_ROW_PADDING_HORIZONTAL[density] } : null, props.containerStyle]}
            {...(gridAria === null ? {} : (gridAria.cell as unknown as Record<string, never>))}
        >
            {props.action && selectionState !== undefined ? (
                props.measureMode ? <View style={boxStyle}>{boxGlyph}</View> : (
                    <HappierPressable
                        testID={props.testID === undefined ? undefined : `${props.testID}:selection`}
                        accessibilityRole="checkbox"
                        accessibilityLabel={title}
                        checked={selectionState === 'some' ? 'mixed' : selectionState === 'all'}
                        onPress={props.action.onPress}
                        style={boxStyle}
                    >
                        {boxGlyph}
                    </HappierPressable>
                )
            ) : null}
            {props.titleLeading != null && props.titleLeading !== false ? <View style={styles.titleLeading}>{props.titleLeading}</View> : null}
            <Text
                {...(surface ? { dataSet: { ...surface, state: surface.state ?? 'default' } } : {})}
                style={[styles.label, trailing || props.description ? styles.labelBesideTrailing : null, presentation === 'section' ? styles.sectionLabel : null, selectionState === undefined ? null : styles.checkboxLabel, props.monoTitle ? styles.monoLabel : null, themeSurfaceStyles.surface(themeSurfaceEnabled ? surface : undefined)]}
            >{title}</Text>
            {typeof props.count === 'number' ? (
                <Text style={[styles.count, Typography.tabular()]}>{String(props.count)}</Text>
            ) : null}
            {props.description ? (
                <Text numberOfLines={1} style={[styles.description, trailing ? null : styles.descriptionFill, presentation === 'section' ? styles.sectionDescription : null]}>{props.description}</Text>
            ) : null}
            {trailing ? action : null}
            {trailing ? <View style={styles.trailingGap} /> : null}
            {props.rightAccessory}
            {roster && trailing ? <View style={styles.markReserve} /> : null}
            {trailing ? null : action}
            {props.note ? <Text testID={props.testID === undefined ? undefined : `${props.testID}:note`} style={styles.note}>{props.note}</Text> : null}
        </View>
    );
    if (gridAria === null) return rule ? <View>{rule}{header}</View> : header;
    return (
        <View {...(gridAria.row as unknown as Record<string, never>)}>
            {rule}
            {header}
        </View>
    );
}
