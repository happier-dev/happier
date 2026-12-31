import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierBodyEdgeContext, HappierPageSectionContext, resolveHappierIconSize } from '@happier-dev/plugin-ui/presentation';

import type { PageColumn } from '@/components/ui/layout/contentWidthMode';
import { PANE_TEXT_INSET_PX } from '@/components/ui/layout/headerBand';
import { ITEM_ROW_PADDING_HORIZONTAL } from '@/components/ui/lists/itemDensityMetrics';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionRowBleedContext, useSectionRowBleedStyle } from '@/components/ui/lists/bareRowBleed';

/**
 * How grouped list content is presented.
 *
 * - `grouped`: the compact inset-grouped look (sentence-case header, description under the card). It stays the
 *   look of menus, pickers, sheets and every list that is not a full configuration page.
 * - `page`: the configuration-page anatomy (sentence-case section heading with its description above
 *   the rows, a hairline sheet with row dividers, paper background). A full-page `ItemList` defaults to it
 *   and every `ItemGroup`/`Item` below it follows.
 *
 * Floating surfaces (menus, popovers) reset to `grouped` so a menu opened from a page never inherits
 * page anatomy — see `FloatingOverlay`.
 */
export type ListPresentation = 'grouped' | 'page';

const ListPresentationContext = React.createContext<ListPresentation>('grouped');
type PageListInsets = 'standard' | 'contained';
const PageListInsetsContext = React.createContext<PageListInsets>('standard');
const PageNoticeActiveContext = React.createContext(false);
/**
 * The scope's rows sit directly on a floating surface (a popover, menu or its phone sheet). Grouped
 * sections there take the menu anatomy instead of drawing a card inside the floating card.
 */
const FloatingListSurfaceContext = React.createContext(false);

/** True inside a floating surface's own list scope (see `ListPresentationProvider` `floating`). */
export function useFloatingListSurface(): boolean {
    return React.useContext(FloatingListSurfaceContext);
}

/**
 * A side pane's body (the right sidebar of a Session, a Project, a Discussion or the app): its text keeps
 * the pane's one edge, `PANE_TEXT_INSET_PX`, the inset its header title uses. Set once by each host under
 * its `RightSidebarPaneHeader`.
 */
const SidePaneBodyContext = React.createContext(false);

export function SidePaneBodyProvider(props: Readonly<{
    /** `false` inside a card drawn on the pane: its rows keep the card's own inset, the card stands on the edge. */
    active?: boolean;
    children: React.ReactNode;
}>) {
    return <SidePaneBodyContext.Provider value={props.active !== false}>{props.children}</SidePaneBodyContext.Provider>;
}

/**
 * Whether content here starts on a side pane's text edge: its section labels, its rows' leading marks and its
 * flat page sections. A floating surface opened from the pane (React context crosses portals) keeps its own.
 */
export function useSidePaneTextEdge(): boolean {
    const sidePane = React.useContext(SidePaneBodyContext);
    const floating = React.useContext(FloatingListSurfaceContext);
    return sidePane && !floating;
}

/** The side pane's text edge where content here starts on it, for a plugin's plain list; nothing elsewhere. */
export function useSidePaneTextEdgePx(): number | undefined {
    return useSidePaneTextEdge() ? PANE_TEXT_INSET_PX : undefined;
}

/**
 * Whether a list row here stands on a widget body's edge (`HappierBodyEdgeContext`, set by the widget frame): its
 * glyph lines up with the frame's mark and its meta with the frame's edge, so the row draws no inset of its own.
 * A floating surface opened from the body starts outside it again (see `ListPresentationProvider` `floating`).
 */
export function useWidgetBodyRowEdge(): boolean {
    return React.useContext(HappierBodyEdgeContext);
}

const PhoneBodyRowsContext = React.createContext(false);

/** A widget column that is a phone's whole page (a Session's Overview): its compact body rows take a page list's floor. */
export function PhoneBodyRowsProvider(props: Readonly<{ active: boolean; children: React.ReactNode }>) {
    return <PhoneBodyRowsContext.Provider value={props.active}>{props.children}</PhoneBodyRowsContext.Provider>;
}

/** Whether the widget column here is a phone's whole page. */
export function usePhoneWidgetPage(): boolean {
    return React.useContext(PhoneBodyRowsContext);
}

/** Whether a widget body's compact row here stands on a phone's own page, not in a card or a side column. */
export function usePhoneBodyRow(): boolean {
    const phonePage = usePhoneWidgetPage();
    return useWidgetBodyRowEdge() && phonePage;
}

/**
 * A side pane is a column: its page rows take the column's glyph box and gap (the sidebar's 16 px glyph 8 px from
 * its label), the box on the pane's text edge, so a pane's headings, row glyphs and row titles stand on the
 * sidebar's lines (owner 2026-12-01). Elsewhere a page row keeps the page's leading column.
 */
export const SIDE_PANE_ROW_GLYPH_BOX_PX = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox;
export const SIDE_PANE_ROW_GLYPH_GAP_PX = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap;
/** A side pane row's glyph, whatever density the row takes: 16 px from the pane's text edge (lab agents-at-work-1227, 11-5). */
export const SIDE_PANE_ROW_GLYPH_PX = resolveHappierIconSize('small');

/**
 * From a page row's text edge to its title (its leading column and gap) where this content stands: what a
 * description, an open row's body or a divider under a row with a mark aligns to.
 */
export function usePageRowLeadingSpanPx(): number {
    return useSidePaneTextEdge()
        ? SIDE_PANE_ROW_GLYPH_BOX_PX + SIDE_PANE_ROW_GLYPH_GAP_PX
        : PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx;
}

/**
 * The inset pane content (a rail's toolbar, rows and labels drawn outside `Item`) starts its text at: the side
 * pane's text edge there, else the compact row inset such content shares with compact rows.
 */
export function usePaneContentInsetPx(): number {
    return useSidePaneTextEdge() ? PANE_TEXT_INSET_PX : ITEM_ROW_PADDING_HORIZONTAL.compact;
}

/**
 * Set by a grouped section laid out as a menu section on a floating surface: its rows take the menu row
 * role (`Item` `rowRole="menu"`) unless they choose another.
 */
export const MenuSectionRowsContext = React.createContext(false);

/**
 * Rows of a section with no drawn sheet (`ItemGroup surface="none"`): nothing clips them, so their fills are
 * square and their keyboard ring stands outside the row with a gap, as on every other control.
 */
export const BareSectionRowsContext = React.createContext(false);

/**
 * Rows of a form card (Deploy an app's Setup map, lab deploy-target-step-1129 dt12): every field row reads as one
 * stacked anatomy, its label quiet above a field that spans the card, rows close together and no hairlines between
 * them. A switch or other inline control keeps its line.
 */
export const FieldCardRowsContext = React.createContext(false);

/**
 * Rows of a page directory laid out by core rows (Store Installed's sections, described or title-only): each row stands
 * on its section's edges by the one catalog-directory rule the Collection directory's rows take
 * (`resolveHappierCatalogDirectoryRowEdges`): mark on the section title's edge, trailing end on the section action's.
 */
export const PageDirectoryRowsContext = React.createContext(false);

/**
 * How far a page section stands below what precedes it: `page` (a page's section gap) or `column` (the one heading
 * rhythm of a column that stacks headed groups). A dialog body is a column under its card head (owner 2026-12-15).
 */
export type PageSectionRhythm = 'page' | 'column';
const PageSectionRhythmContext = React.createContext<PageSectionRhythm>('page');

export function usePageSectionRhythm(): PageSectionRhythm {
    return React.useContext(PageSectionRhythmContext);
}

/** Only repeated states explained by the current page notice defer to this fact. */
export function usePageNoticeActive(): boolean {
    return React.useContext(PageNoticeActiveContext);
}

/**
 * Starts a list presentation scope. The scope also starts outside any page sheet or bare section: a menu,
 * popover or picker opened from a sheet row (React context crosses portals) draws its own rows, never the
 * sheet's row inset and hairlines or a bare section's row bleed.
 */
export function ListPresentationProvider(props: Readonly<{
    value: ListPresentation;
    /** A contained column or widget body already owns its outer padding; sections add no second inset. */
    pageInsets?: PageListInsets;
    /** The page owns the cause and recovery; sections may omit repeats of that cause. */
    pageNoticeActive?: boolean;
    /** The scope is a floating surface's (`FloatingOverlay`); a nested scope starts outside it again. */
    floating?: boolean;
    /** Section spacing for this scope; a nested scope keeps its enclosing scope's unless it names its own. */
    sectionRhythm?: PageSectionRhythm;
    children: React.ReactNode;
}>) {
    const bodyEdge = React.useContext(HappierBodyEdgeContext);
    const enclosingRhythm = React.useContext(PageSectionRhythmContext);
    return (
        <HappierPageSectionContext.Provider value={null}>
          <SectionRowBleedContext.Provider value={0}>
            <PageListInsetsContext.Provider value={props.pageInsets ?? 'standard'}>
                <PageNoticeActiveContext.Provider value={props.value === 'page' && props.pageNoticeActive === true}>
                    <FloatingListSurfaceContext.Provider value={props.floating === true}>
                        {/* A floating surface opened from a widget body is off that body's edge: its rows keep their own inset.
                            One tree either way, so a scope that turns floating (a popover becoming a sheet) keeps its rows. */}
                        <HappierBodyEdgeContext.Provider value={props.floating === true ? false : bodyEdge}>
                            <PageSectionRhythmContext.Provider value={props.sectionRhythm ?? enclosingRhythm}>
                                <ListPresentationContext.Provider value={props.value}>
                                    {props.value === 'grouped'
                                        ? <PageColumnContext.Provider value={null}>{props.children}</PageColumnContext.Provider>
                                        : props.children}
                                </ListPresentationContext.Provider>
                            </PageSectionRhythmContext.Provider>
                        </HappierBodyEdgeContext.Provider>
                    </FloatingListSurfaceContext.Provider>
                </PageNoticeActiveContext.Provider>
            </PageListInsetsContext.Provider>
          </SectionRowBleedContext.Provider>
        </HappierPageSectionContext.Provider>
    );
}

export function useListPresentation(): ListPresentation {
    return React.useContext(ListPresentationContext);
}

/**
 * Whether content drawn outside `Item` (a state line, a work row) stands among a bare page section's rows
 * (`ItemGroup surface="none"`, page presentation): no sheet and no sheet row inset, so it starts on the rows'
 * own text edge (`PAGE_LIST_METRICS.rowPaddingHorizontalPx`) rather than a collection column's inset.
 */
export function useBareSectionRowEdge(): boolean {
    const bare = React.useContext(BareSectionRowsContext);
    const presentation = useListPresentation();
    return bare && presentation === 'page';
}

const BARE_SECTION_LINE_STYLE = { paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx } as const;

/**
 * The one edge of a state line (`SurfaceStateCard` or `EmptyState` at line size) among a bare page section's rows:
 * the rows' own text edge, with the line's glyph standing on it, rather than a collection list's inset. Elsewhere,
 * or when `enabled` is false (a line that fills its container, or one with menu or catalog density), it renders
 * its child unchanged.
 */
export function BareSectionLineEdge(props: Readonly<{ children: React.ReactNode; enabled?: boolean }>): React.ReactElement {
    const bare = useBareSectionRowEdge();
    // The line takes its section's row bleed, so its glyph stands where the rows' glyphs stand.
    const bleed = useSectionRowBleedStyle();
    // A contained bare section bleeds its rows by their inset (a dialog's Setup): its line takes the same edge, so its
    // glyph and words stand on the rows' text edge there too, not a line inset further in (R6 D10).
    if ((!bare && !bleed) || props.enabled === false) return <>{props.children}</>;
    return <View style={bleed ? [BARE_SECTION_LINE_STYLE, bleed] : BARE_SECTION_LINE_STYLE}><HappierBodyEdgeContext.Provider value>{props.children}</HappierBodyEdgeContext.Provider></View>;
}

export function usePageListInsets(): PageListInsets {
    return React.useContext(PageListInsetsContext);
}

/**
 * A configuration page's column, as its `ItemList` (or, for a page whose own list scrolls, a `PageColumnProvider`)
 * declares it; null where no page declared one. Everything in the page that sizes itself to the content column
 * (`useLayoutMaxWidth`) follows it, so the header, sections, bars and footers keep one edge.
 */
const PageColumnContext = React.createContext<PageColumn | null>(null);

/** The frame's border box for Back placement and its constrained content column for rows. */
export const PageFrameWidthsContext = React.createContext<Readonly<{ outer: number; column: number }> | null>(null);

/**
 * A contained surface (a card modal's body) is its page lists' column: a page list inside it takes the
 * container's width and text edge instead of the page reading column (R-APP-7). Lists keep the scope
 * across their own presentation scopes; a fullscreen modal does not start one.
 */
const ContainedPageScopeContext = React.createContext(false);
/** The contained surface's own gutter when it has one (a flow sheet's body edge, the same as its footer's). */
const ContainedPageGutterContext = React.createContext<number | null>(null);

export function ContainedPageScopeProvider(props: Readonly<{ contained?: boolean; gutterPx?: number; children: React.ReactNode }>) {
    const contained = props.contained !== false;
    return (
        <ContainedPageScopeContext.Provider value={contained}>
            <ContainedPageGutterContext.Provider value={contained ? props.gutterPx ?? null : null}>{props.children}</ContainedPageGutterContext.Provider>
        </ContainedPageScopeContext.Provider>
    );
}

export function useContainedPageScope(): boolean {
    return React.useContext(ContainedPageScopeContext);
}

/**
 * A scroller whose content ends at its own last row (a card's scrolling body, a flow sheet's list). What a control
 * draws past that row (a link's hover plate, a focus ring, a raised edge) is decoration, not content: clipped at the
 * content's edge on the scroll axis, it no longer gives a body that fits its content a few pixels to scroll. `clip`
 * keeps sticky children and the cross axis as they are. Web only; native scrollers measure their content's own box.
 */
export const SCROLL_CONTENT_EDGE_CLIP = Platform.OS === 'web' ? ({ overflowY: 'clip' } as unknown as ViewStyle) : null;

/** The gutter a contained list stands its content on; null keeps the sheet inset. */
export function useContainedPageGutterPx(): number | null {
    return React.useContext(ContainedPageGutterContext);
}

export function PageColumnProvider(props: Readonly<{ value: PageColumn | null; children: React.ReactNode }>) {
    return <PageColumnContext.Provider value={props.value}>{props.children}</PageColumnContext.Provider>;
}

export function usePageColumn(): PageColumn {
    return React.useContext(PageColumnContext) ?? 'reading';
}

/**
 * The column a page declared here (`PageColumnProvider`, a `PageFrame`), or null. A declared column makes a page
 * even where no page list is (a page whose own list scrolls), so its header and body share the column's edge; a
 * grouped scope (a menu, a picker, a floating surface) starts outside it again.
 */
export function useDeclaredPageColumn(): PageColumn | null {
    return React.useContext(PageColumnContext);
}
