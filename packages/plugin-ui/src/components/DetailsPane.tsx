import { useHappierMaterialColorResolver } from '../presentation/layout/Surface.js';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { resolveHappierUiPalette, useHappierUiInsets, useOptionalHappierUiPalette } from '../environment/context.js';
import { HappierCollectionNavigationBackClosesDetailContext } from '../presentation/collection/collectionLayout.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';

import {
  useOptionalPluginUiPresentationHost,
  type PluginUiDetailsPaneHost,
  type PluginUiDetailAttentionFact,
  type PluginUiDetailFact,
  type PluginUiDetailTitlePresentation,
} from '../presentationHost/context.js';
import { HappierPageHeader, HappierPageHeadingBindingContext } from '../presentation/layout/PageHeader.js';
import type { HappierStyleProp } from '../presentation/portableTypes.js';
import { Button, IconButton, PluginUiPhoneSheetActionContext } from './Button.js';
import { Divider } from './Foundation.js';
import { Icon } from './Icon.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { usePluginUiSurfaceBridge } from './surfaceBridge.js';
import { useCollectionDetailHeadingBindingInternal } from './Focus.js';
import { HappierColumnEdgeContext, useHappierColumnEdgePx } from '../presentation/layout/columnEdge.js';
import { HappierPageBarFrameProvider, useHappierScrollOutlet } from '../presentation/layout/pageBarFrame.js';
import { HappierScrollArea } from '../presentation/layout/Layout.js';
import { HappierContentInset, HappierContentInsetPaddingContext } from '../presentation/layout/ContentInset.js';
import { HappierTextActionEdgeContext } from '../presentation/interaction/textActionEdge.js';
import { useHappierPageChromeInternal, HappierDetailPlaceContext, type HappierDetailPlaceItem, type HappierPageChromeInternal, type HappierPaneTabMenu } from '../presentation/layout/pageChrome.js';
import { normalizeHappierPageOperations } from '../presentation/layout/pageOperations.js';
import { resolveAuthorText } from './resolveAuthorText.js';

export type DetailsPaneProps = Readonly<{
  /** Whether the detail is open. The plugin keeps the open item in its own location (`replacePageLocation`). */
  open: boolean;
  /** The pane's title in its header band. Omit it when the detail draws its own heading and close control. */
  title?: string;
  /**
   * The line under the title. Separate facts (where it lives, who opened it, its branches) go as segments: the
   * header joins them and wraps whole facts, never inside one. A fact with `onPress` leads to the thing it names.
   */
  subtitle?: string | readonly PluginUiDetailFact[];
  /**
   * Where the item lives, outermost first, above the title in the pane's band ("owner/repo › #2476"). A detail
   * pushed as the page names its place in its facts line instead, so the pushed header does not draw it.
   */
  breadcrumb?: readonly string[];
  /** The item's identity mark beside the title (a kind glyph). It stands on its own: no tile, border or fill. */
  leading?: ReactNode;
  /** A mark leading the subtitle line (the source's brand mark). */
  subtitleLeading?: ReactNode;
  /** Why the item asks for the reader, leading the subtitle line before its mark as one word with its dot. */
  subtitleAttention?: PluginUiDetailAttentionFact;
  /** `crumb`: the band's title is the last crumb after `leading` ("[mark] Happier tasks ▾ › New task"). */
  titlePresentation?: PluginUiDetailTitlePresentation;
  /** The detail's actions, beside the pane's close button (icon buttons). */
  actions?: ReactNode;
  /** The pane asks to close: its close or back control, Escape, or a tap outside an overlay pane. */
  onClose: () => void;
  children?: ReactNode;
  /**
   * The detail's one primary, pinned in thumb reach when the detail is pushed (phones): under a flat
   * hairline at the foot of the page, above the home indicator and the keyboard, while the detail
   * scrolls above it. Beside the page (the details pane) it is not drawn: the primary lives in
   * `actions` there.
   */
  footer?: ReactNode;
  testID?: string;
}>;

const NO_PANE_HOST = null;
const BACK_LINE_GROW = { flexGrow: 1 } as const;

/**
 * Choose the pane placement from the current width. A detail opened where the host has no pane beside the page
 * (phones or side panes turned off) pushes in-page, and moves into the pane once the pane stands beside the page; an
 * open pane keeps the detail until close, filling the viewport when the page narrows.
 */
/** @internal The Collection reads it to choose its container. */
export function useDetailsPanePlacement(open: boolean) {
  const binding = useOptionalPluginUiPresentationHost()?.detailsPane ?? NO_PANE_HOST;
  return useBindingPlacement(binding, open);
}

/**
 * The host binding is installed once per mount, so the same hook runs on every render of a given
 * surface; where there is none a constant stands in.
 */
function useBindingPlacement(binding: PluginUiDetailsPaneHost | null, open: boolean) {
  const useAvailable = binding?.useAvailable ?? useNoPane;
  const beside = useAvailable();
  // The pane holding an open detail keeps it as the page narrows: it already fills the viewport there, and moving
  // children between the slot and the page remounts their owners. A detail pushed in-page holds nothing, so it follows
  // the width into the pane once the pane is beside the page, never keeping the phone's pushed page on a wide one.
  const [holder, setHolder] = useState<PluginUiDetailsPaneHost | null>(null);
  const held = open && holder !== null && holder === binding;
  const nextHolder = open && (held || beside) ? binding : null;
  if (nextHolder !== holder) setHolder(nextHolder);
  return { inPane: held || beside, beside };
}

function useNoPane(): boolean {
  return false;
}

function useDetailPageTitle(title: string | undefined, ownsTitle = true) {
  const publish = useHappierPageChromeInternal()?.publishPageTitle;
  useEffect(() => {
    if (!ownsTitle) return;
    publish?.(title);
    return () => publish?.(undefined);
  }, [ownsTitle, publish, title]);
}

/**
 * An item opened beside the page, in the page's **app details pane** — the same pane every Happier
 * page opens details in: one band with the title, the actions and a close button, the width the user
 * last gave it, docked beside the page or over it when the page would get too narrow, Escape and
 * focus return. Where there is no pane beside the page (phones, side panes turned off, a surface the
 * host placed in no pane host) the detail is pushed inside the page with a way back.
 *
 * The children render where the pane is, not where `DetailsPane` is declared: they keep this plugin's
 * context (theme, translation, the surface context, the Host API and every public component), and
 * they read the page's state through the props and closures you pass them. React context that your
 * own components provide above `DetailsPane` does not reach them; provide it inside the children.
 *
 * ```tsx
 * <DetailsPane open={entry !== null} title={entry?.title} actions={<OpenOnGitHub />}
 *   onClose={() => host.replacePageLocation('', { backLocation: '' })}>
 *   <EntryDetail entry={entry} />
 * </DetailsPane>
 * ```
 */
export function DetailsPane(props: DetailsPaneProps): ReactElement | null {
  useDetailPageTitle(props.open ? props.title : undefined);
  const headingRef = useCollectionDetailHeadingBindingInternal();
  const binding = useOptionalPluginUiPresentationHost()?.detailsPane ?? NO_PANE_HOST;
  const { inPane, beside } = useBindingPlacement(binding, props.open);
  const bridge = usePluginUiSurfaceBridge();
  if (binding !== null && inPane) {
    return (
      <>
        {binding.renderDetailsPane({
          open: props.open,
          ...(headingRef === undefined ? {} : { headingRef }),
          ...(props.title === undefined ? {} : { title: props.title }),
          ...(props.subtitle === undefined ? {} : { subtitle: props.subtitle }),
          ...(props.breadcrumb === undefined ? {} : { breadcrumb: props.breadcrumb }),
          ...(props.leading === undefined ? {} : { leading: bridge(props.leading) }),
          ...(props.subtitleLeading === undefined ? {} : { subtitleLeading: bridge(props.subtitleLeading) }),
          ...(props.subtitleAttention === undefined ? {} : { subtitleAttention: props.subtitleAttention }),
          ...(props.titlePresentation === undefined ? {} : { titlePresentation: props.titlePresentation }),
          ...(props.actions === undefined ? {} : { actions: bridge(props.actions) }),
          onClose: props.onClose,
          // One element whatever the title, so the detail never remounts when its band comes or goes.
          children: bridge(<>
            <DetailsPaneBody inset={props.title !== undefined}>{props.children}</DetailsPaneBody>
            {beside || props.footer === undefined ? null : (
              <DetailsPaneFooter testID={props.testID === undefined ? undefined : `${props.testID}:footer`}>{props.footer}</DetailsPaneFooter>
            )}
          </>),
          ...(props.testID === undefined ? {} : { testID: props.testID }),
        })}
      </>
    );
  }
  if (!props.open) return null;
  return <PushedDetailInPage {...props} />;
}

/**
 * A page that is one scroll area hands its pushed detail to the outlet beside that area: inside the content it would be
 * as tall as the page's content and scroll away with it. The page scrolled for the detail there, so here it scrolls itself.
 */
function PushedDetailInPage(props: DetailsPaneProps): ReactElement | null {
  const handedOver = useHappierScrollOutlet(
    <PushedDetail {...props}><HappierScrollArea>{props.children}</HappierScrollArea></PushedDetail>,
  );
  return handedOver ? null : <PushedDetail {...props} />;
}

/** The detail as the page: over the page's content, on the page's ground, a back control, the title and the actions. */
function PushedDetail(props: DetailsPaneProps): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const materialColor = useHappierMaterialColorResolver();
  const translate = usePluginTranslation();
  return (
    <View
      testID={props.testID}
      role="dialog"
      aria-modal={true}
      accessibilityViewIsModal
      accessibilityLabel={props.title ?? translate('happier.plugin-ui.detailsPane.back', 'Back')}
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        backgroundColor: materialColor(palette.page, 'transparent'),
      }}
    >
      <PushedDetailHeader {...props} />
      <DetailsPaneBody inset={props.title !== undefined}>{props.children}</DetailsPaneBody>
      {props.footer === undefined ? null : (
        <DetailsPaneFooter testID={props.testID === undefined ? undefined : `${props.testID}:footer`}>{props.footer}</DetailsPaneFooter>
      )}
    </View>
  );
}

/**
 * @internal The body of a detail. Where the platform draws its title (`inset`: the details pane's band, the
 * pushed detail's header) its content stands on the title's edge, the page's text edge (`pageTextInsetPx`), so its pills,
 * tabs and story start under the title and its facts line instead of 4 px outside them (delta check 33). It draws only the part of that edge its column does not draw already:
 * a pushed detail is the page, whose host column already stands on the edge (a plugin page's gutter), so it adds
 * nothing there and the body, the band and the story's title share one edge. The details pane (a new root, see
 * `usePluginUiSurfaceBridge`) and the detail beside its list (`Collection`) are columns of their own and start at `0`. Sheets, page states and headings inside keep their own edges
 * (`HappierColumnEdgeContext`); `DetailsPaneFooter` still spans the whole width.
 * It is the frame a bar inside the detail stands at the bottom of, in the pane, beside its list or as the page.
 */
export function DetailsPaneBody(props: Readonly<{ inset: boolean; children?: ReactNode }>): ReactElement {
  return (
    <HappierContentInset inset={props.inset} style={{ flex: 1, minHeight: 0 }}>
      <HappierPageBarFrameProvider>{props.children}</HappierPageBarFrameProvider>
    </HappierContentInset>
  );
}

/**
 * @internal The band that leads a detail which is the page (pushed): the one way back, then the title, its facts
 * line and actions. `DetailsPane` draws it where no pane sits beside the page; a `Collection` draws it above its
 * pushed detail, so every pushed detail has the same way back whatever its author draws. Without a title (the
 * author draws its own heading) the band is the back control alone, on the page's text edge.
 */
/**
 * @internal A pushed detail's hosted title, offered to the detail's own story (`useDetailPageLead`). `claim` reports
 * that the story draws it, so the Collection draws no fixed title band of its own.
 */
export type PushedDetailLeadInternal = Readonly<{
  header: ReactNode;
  claim: () => () => void;
  /** Says what the item stands inside after this detail's own Back, where the navigation's bar draws that Back. */
  publishPlace?: HappierPageChromeInternal['publishPlace'];
}>;

/** @internal Provided by `Collection` around a pushed detail with a hosted header. */
export const PushedDetailLeadContextInternal = createContext<PushedDetailLeadInternal | null>(null);

/**
 * Where a detail is the page (a phone's pushed detail), its hosted title as content: place it at the top of the
 * story that scrolls, and it scrolls away with the page as in the lab, the navigation band keeping the way back.
 * While a detail draws it, the Collection draws no fixed title band. `null` beside the list or without a hosted title.
 */
export function useDetailPageLead(): ReactNode | null {
  const lead = useContext(PushedDetailLeadContextInternal);
  const claim = lead?.claim;
  useLayoutEffect(() => claim?.(), [claim]);
  return lead?.header ?? null;
}

export type DetailPlaceItem = HappierDetailPlaceItem;

/**
 * What the open item stands inside (a Task's job), outermost first. On a phone the bar over a pushed detail says it
 * after its Back, and the details pane's header says it before the title while the item's list is hidden. There this
 * answers `true`: the detail then draws no path of its own. Anywhere else it answers `false` and the detail draws the
 * path itself. Keep `place` stable between renders. `ruled` is for an item that others stand in: the pane's header
 * draws a line under its path.
 */
export function useDetailPlace(place: readonly DetailPlaceItem[], options: Readonly<{ ruled?: boolean }> = {}): boolean {
  const publishInBar = useContext(PushedDetailLeadContextInternal)?.publishPlace;
  const publishInHeader = useContext(HappierDetailPlaceContext);
  const ruled = options.ruled === true;
  const publish = useMemo(() => publishInHeader === null ? publishInBar
    : (items: readonly DetailPlaceItem[] | null) => publishInHeader(items === null ? null : { items, ruled }), [publishInBar, publishInHeader, ruled]);
  const shown = publish !== undefined && (place.length > 0 || (ruled && publishInHeader !== null));
  // Before the first paint: a header drawn without its place would show the title at the edge, then push it aside.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    publish?.(place);
    return () => publish?.(null);
  }, [place, publish, shown]);
  return shown;
}

/**
 * @internal The one owner of where a pushed detail's title stands: its band above the detail (`band`, or `backOnly`
 * while the detail's story carries the title) and the lead it offers that story (`useDetailPageLead`). `Collection`
 * and `DetailPage` compose a detail that is the page through it, so both read alike.
 */
export function usePushedDetailPageInternal(
  renderHeader: (placement: PushedDetailHeaderPlacementInternal) => ReactNode,
  titleHosted: boolean,
): Readonly<{ band: ReactNode; lead: PushedDetailLeadInternal | null }> {
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((count) => count + 1);
    return () => { setClaims((count) => count - 1); };
  }, []);
  // The place stands after the Back this band publishes (`PushedDetailHeader`), or after the one a phone's own stack draws.
  const chrome = useHappierPageChromeInternal();
  const collectionBack = useContext(HappierCollectionNavigationBackClosesDetailContext);
  const publishPlace = collectionBack ? undefined : chrome?.publishPlace;
  return {
    band: renderHeader(titleHosted && claims > 0 ? 'backOnly' : 'band'),
    lead: titleHosted ? { header: renderHeader('story'), claim, ...(publishPlace === undefined ? {} : { publishPlace }) } : null,
  };
}

export type DetailPageProps = Readonly<Pick<DetailsPaneProps, 'title' | 'subtitle' | 'leading' | 'subtitleLeading' | 'subtitleAttention' | 'actions' | 'testID'> & {
  /**
   * The item's own `⋯`, last among its `actions`. Give it when the page keeps no action bar at its foot: on a phone
   * the host then puts what its bottom bar would hold on this line too.
   */
  menu?: ReactNode;
  /** The way back from this page: the list or page the item belongs to. */
  onBack: () => void;
  /** The name of the page `onBack` returns to ("PRs & Issues"): the way back reads as it. */
  backLabel?: string;
  /**
   * Below this measured width the detail is the page: the width at which this item's own list page stops splitting
   * (its list and detail minima together), so the item reads the same opened from its list or from its address.
   */
  pushedBelowWidthPx: number;
  /**
   * The detail. `pushed` says the detail is the page (pin its one primary in a `DetailsPaneFooter`); `headerHosted`
   * says this page draws its title band, so the detail leaves out its own and may lead its story with
   * `useDetailPageLead`. The same facts a `Collection` hands its `renderDetail`. `paneMenu` is what the pane around
   * the page offers beside its Close; the detail lists it in its own `⋯`.
   */
  children: (context: Readonly<{ pushed: boolean; headerHosted: boolean; paneMenu?: HappierPaneTabMenu }>) => ReactNode;
}>;

/**
 * An item that is its own page, opened by its address (a link to a pull request) rather than from a list on this
 * page. Narrower than `pushedBelowWidthPx` it is the detail pushed as the page, exactly as a `Collection`'s pushed
 * detail: the one way back, the title leading the detail's story and the body on the title's edge. Wider it is the
 * plain page and the detail draws its own header and actions. Like the Collection it is the narrow page until it has
 * measured, and the detail stays mounted when the page crosses between the two. In a tab of a pane beside other content
 * it is the detail beside that content at any width: one title line, ending in the pane's own Close, and no way back.
 */
export function DetailPage(props: DetailPageProps): ReactElement {
  const [widthPx, setWidthPx] = useState<number | null>(null);
  const chrome = useHappierPageChromeInternal();
  const renderPaneTabHeader = props.title === undefined ? undefined : chrome?.renderPaneTabHeader;
  const inPaneTab = renderPaneTabHeader !== undefined;
  const paneMenu = inPaneTab ? chrome?.paneTabMenu : undefined;
  useDetailPageTitle(props.title, inPaneTab);
  const pushed = !inPaneTab && (widthPx === null || widthPx < props.pushedBelowWidthPx);
  const headerHosted = inPaneTab || (pushed && props.title !== undefined);
  const actions = props.menu == null ? props.actions
    : <>{props.actions}{pushed && chrome?.renderPageMenu !== undefined ? chrome.renderPageMenu(props.menu) : props.menu}</>;
  const page = usePushedDetailPageInternal((placement) => (
    <PushedDetailHeader
      {...(props.title === undefined ? {} : { title: props.title })}
      {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
      {...(props.leading === undefined ? {} : { leading: props.leading })}
      {...(props.subtitleLeading === undefined ? {} : { subtitleLeading: props.subtitleLeading })}
      {...(props.subtitleAttention === undefined ? {} : { subtitleAttention: props.subtitleAttention })}
      {...(actions === undefined ? {} : { actions })}
      onClose={props.onBack}
      {...(props.backLabel === undefined ? {} : { backLabel: props.backLabel })}
      placement={placement}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    />
  ), pushed && headerHosted);
  return (
    <View
      style={{ flex: 1, minHeight: 0 }}
      onLayout={(event) => { setWidthPx(event.nativeEvent.layout.width); }}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      {renderPaneTabHeader !== undefined && props.title !== undefined ? renderPaneTabHeader({
        title: props.title,
        ...(props.subtitle === undefined ? {} : { subtitle: props.subtitle }),
        ...(props.leading === undefined ? {} : { leading: props.leading }),
        ...(props.subtitleLeading === undefined ? {} : { subtitleLeading: props.subtitleLeading }),
        ...(props.subtitleAttention === undefined ? {} : { subtitleAttention: props.subtitleAttention }),
        ...(actions === undefined ? {} : { actions }),
        ...(props.testID === undefined ? {} : { testID: props.testID }),
      }) : pushed ? page.band : null}
      <PushedDetailLeadContextInternal.Provider value={pushed ? page.lead : null}>
        <DetailsPaneBody inset={headerHosted}>{props.children({ pushed, headerHosted, ...(paneMenu === undefined ? {} : { paneMenu }) })}</DetailsPaneBody>
      </PushedDetailLeadContextInternal.Provider>
    </View>
  );
}

function readFactText(fact: PluginUiDetailFact): string {
  return typeof fact === 'string' ? fact : fact.prefix === undefined ? fact.text : `${fact.prefix} ${fact.text}`;
}

/**
 * Where a pushed detail's header stands: `band` (fixed above the detail, the default); `story`, the title leading the
 * detail's own scrolling story (`useDetailPageLead`), which leaves the way back to the band; `backOnly`, the band's
 * part while the story carries the title: the way back, and the compact title handed to navigation that shows one.
 * An inline split keeps its title and Close in the pane. A default landing item has no selection to close.
 */
export type PushedDetailHeaderPlacementInternal = 'band' | 'story' | 'backOnly' | 'inlineSplit' | 'inlineLanding';

export function PushedDetailHeader(props: Readonly<Pick<DetailsPaneProps, 'title' | 'subtitle' | 'leading' | 'subtitleLeading' | 'subtitleAttention' | 'titlePresentation' | 'actions' | 'onClose' | 'testID'>
  & {
    placement?: PushedDetailHeaderPlacementInternal;
    /** The page the way back returns to, by name ("‹ PRs & Issues"); without it the way back is the Back glyph. */
    backLabel?: string;
  }>): ReactElement {
  // The story mirrors the band's identity; the band remains the single publisher.
  const placement = props.placement ?? 'band';
  const inlineSplit = placement === 'inlineSplit' || placement === 'inlineLanding';
  useDetailPageTitle(props.title, placement !== 'story' && !inlineSplit);
  const headingRef = useCollectionDetailHeadingBindingInternal();
  const translate = usePluginTranslation();
  // The navigation's own Back already returns to the list here: one way back, not two.
  const chrome = useHappierPageChromeInternal();
  const chromeBack = chrome?.navigationBackSpendsStep === true;
  const collectionBack = useContext(HappierCollectionNavigationBackClosesDetailContext);
  const hostBack = collectionBack || chromeBack;
  const placeInBar = !collectionBack && chrome?.publishPlace !== undefined;
  // One band above a pushed detail: where the navigation draws one, the way back joins it (lab alert-detail-pr 390).
  // Never read from `chromeBack`: the published Back itself makes the navigation show one, and would withdraw itself.
  // Only one placement publishes the way back: the story's title leaves it to the band (never two publishers).
  const publishBack = collectionBack || placement === 'story' || inlineSplit ? undefined : chrome?.publishBack;
  const latestClose = useRef(props.onClose);
  latestClose.current = props.onClose;
  const registerDetailBack = placement === 'inlineSplit' || (!hostBack && (placement === 'band' || placement === 'backOnly'))
    ? chrome?.registerDetailBack : undefined;
  useEffect(() => registerDetailBack?.(() => { latestClose.current(); }), [registerDetailBack]);
  const backLabel = props.backLabel;
  const columnEdgePx = useHappierColumnEdgePx();
  useEffect(() => {
    if (publishBack === undefined) return undefined;
    publishBack(() => { latestClose.current(); }, backLabel);
    return () => publishBack(null);
  }, [backLabel, publishBack]);
  const backTestID = props.testID === undefined ? {} : { testID: `${props.testID}:back` };
  // The story's title publishes nothing, but its band does whenever the navigation takes a published way back.
  const backInBand = inlineSplit || hostBack || (placement === 'story' && !collectionBack ? chrome?.publishBack !== undefined : publishBack !== undefined);
  // A phone's local Back row takes the actions from the same host that lends them to the list toolbar.
  // When the route draws Back instead, the route already has the actions.
  const localBackActions = !backInBand && placement !== 'story' && chrome?.largeTitle === true
    ? chrome.renderNavigationActions?.(null, 'page') : null;
  // The scrolling story's item controls belong to its title: the way back above it (`backOnly`) stands alone, so
  // they are drawn once. Navigation controls stay beside Back.
  const actionsInBackRow = !backInBand && placement === 'band' && props.actions != null;
  // Where the navigation draws the way back, one line holds both: the detail's buttons stand at that line's end
  // (lab story 13 at 390). The fixed band hands them over, also while the story carries the title.
  const barTakesActions = !inlineSplit && !collectionBack && props.actions != null
    && chrome?.publishBack !== undefined && chrome.renderNavigationActions !== undefined;
  const bridgeSurface = usePluginUiSurfaceBridge();
  const barActions = barTakesActions && placement !== 'story' ? chrome.renderNavigationActions?.(bridgeSurface(
    normalizeHappierPageOperations(props.actions, (value, key) => resolveAuthorText(translate, value, key))), 'detail') : null;
  const actionsAboveTitle = placement === 'band' && backInBand && props.actions != null && !barTakesActions;
  const backRowActions = actionsInBackRow || localBackActions != null;
  const back = (style?: HappierStyleProp, textEdge: 'start' | null = null) => <View style={[style, !backRowActions ? null : {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  }]}><HappierTextActionEdgeContext.Provider value={textEdge}>{backLabel === undefined ? <IconButton
    icon={<Icon name="back" tone="secondary" />}
    accessibilityLabel={translate('happier.plugin-ui.detailsPane.back', 'Back')}
    onPress={props.onClose}
    {...backTestID}
  /> : <Button variant="plain" size="small" singleLine icon={<Icon name="back" tone="secondary" />} title={backLabel}
    onPress={props.onClose} {...backTestID} />}</HappierTextActionEdgeContext.Provider>
    {!backRowActions ? null : <View style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx }}>
      {actionsInBackRow ? props.actions : null}
      {localBackActions}
    </View>}
  </View>;
  // While the story carries the title the band is the way back alone: the title is said once, in the story that
  // scrolls (lab merged-detail-pr phone, "‹ PRs & Issues" above the large title; DESIGN-LIVE-225).
  if (props.title === undefined || placement === 'backOnly') {
    if (backInBand) return <View>{barActions}</View>;
    return back({
      flexDirection: 'row',
      alignItems: 'center',
      gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
      // The way back starts on the story's text edge: the column already brings its own edge (phone page),
      // and the plain label sits on that edge rather than its own padding (review P1, ~30 px in on 390).
      paddingHorizontal: Math.max(0, HAPPIER_PAGE_METRICS.pageTextInsetPx - HAPPIER_PAGE_METRICS.headingOpticalInsetPx - columnEdgePx),
      paddingTop: HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx,
    }, 'start');
  }
  return (
    <HappierPageHeadingBindingContext.Provider value={headingRef}>
      {barActions}
      {actionsAboveTitle ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end',
        gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx, marginBottom: HAPPIER_PAGE_METRICS.pageHeaderLineGapPx }}>{props.actions}</View> : null}
      <HappierPageHeader
        title={props.title}
        {...(backInBand && !inlineSplit ? { underChrome: true } : {})}
        // A line led by a mark is the item's facts line (the header's meta), its mark before the words.
        {...(props.subtitle === undefined ? {} : props.subtitleLeading === undefined && props.subtitleAttention === undefined
          ? { description: typeof props.subtitle === 'string' ? props.subtitle : props.subtitle.map(readFactText).join(' · ') }
          // Each fact its own meta item, so the line wraps between facts; the reason leads, then the mark leads the first.
          : { meta: [
            ...(props.subtitleAttention === undefined ? [] : [{ key: 'attention', text: props.subtitleAttention.text, tone: props.subtitleAttention.tone }]),
            ...(typeof props.subtitle === 'string' ? [props.subtitle] : props.subtitle).map((fact, index) => ({
              key: index === 0 ? 'subtitle' : `subtitle:${index}`,
              ...(typeof fact === 'string' || fact.prefix === undefined ? { text: readFactText(fact) } : { text: fact.text, prefix: fact.prefix }),
              ...(index === 0 ? { icon: props.subtitleLeading } : {}),
              // Where the bar above names the item's place, the way there stands in the bar.
              ...(typeof fact === 'string' || (placeInBar && fact.place) ? {} : { onPress: fact.onPress }),
            })),
          ] })}
        // A crumb title leads with a control only beside the list (the pane's band); the pushed page names itself.
        {...(props.leading === undefined || props.titlePresentation === 'crumb' ? {} : { leading: props.leading, markSpan: 'title' as const })}
        {...(placement === 'inlineSplit' ? { actions: <View style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx }}>
          {props.actions}
          <IconButton
            accessibilityLabel={translate('happier.plugin-ui.modalHeader.close', 'Close')}
            icon={<Icon name="close" tone="secondary" />}
            onPress={props.onClose}
          />
        </View> } : actionsInBackRow || actionsAboveTitle || barTakesActions ? {} : { actions: props.actions })}
        actionsLayout={placement === 'story' ? 'inline' : 'hang'}
        // On the header's back line (a row) the way back grows to the line's end, so its actions stand on the far edge.
        // Standing alone above the detail (a column) it already spans the width; growing there took the detail's height.
        renderBack={backInBand || placement === 'story' ? null : (style) => back([style, backRowActions ? BACK_LINE_GROW : null],
          // A named way back is text: it starts on the title's edge, not on its own padding.
          backLabel === undefined ? null : 'start')}
      />
      {inlineSplit ? <View style={{ paddingTop: HAPPIER_PAGE_METRICS.groupSeparatorGapPx }}>
        <Divider />
      </View> : null}
    </HappierPageHeadingBindingContext.Provider>
  );
}

/**
 * The pinned footer of a detail that is the page (pushed): page ground under a flat ink hairline, the page's edge
 * inset, the home-indicator inset below. It arrives with the page (no motion of its own), and the host's keyboard
 * owner, where there is one, keeps it above the keyboard.
 *
 * `DetailsPane` draws it for its `footer`. A `Collection` detail places it itself as the last child of its own
 * full-height column when `renderDetail` receives `pushed: true`; the story above it scrolls and the footer stays.
 * Written inside the content of a page's scroll area it stands at the end of that area instead of scrolling away.
 * Draw it only while pushed: beside the page the primary lives in the details pane's header actions.
 */
export function DetailsPaneFooter(props: Readonly<{ children: ReactNode; testID?: string | undefined }>): ReactElement | null {
  return useHappierScrollOutlet(<DetailsPaneFooterBand {...props} />) ? null : <DetailsPaneFooterBand {...props} />;
}

function DetailsPaneFooterBand(props: Readonly<{ children: ReactNode; testID?: string | undefined }>): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const materialColor = useHappierMaterialColorResolver();
  const { safeArea } = useHappierUiInsets();
  const host = useOptionalPluginUiPresentationHost();
  // Inside a detail's body (which pads its content) the footer still spans the detail's whole width.
  const edgePx = useContext(HappierContentInsetPaddingContext);
  // The pause a group edge makes: the page's existing measure for a seam inside its column.
  const gap = HAPPIER_PAGE_METRICS.groupSeparatorGapPx;
  const paddingBottom = Math.max(safeArea.bottom, gap);
  // An item that is the page has its actions under the thumb: they share the height a phone's sheets give theirs. A
  // foot drawn beside a list keeps the size its buttons ask for.
  const isPage = useContext(PushedDetailLeadContextInternal) !== null;
  const content = <HappierColumnEdgeContext.Provider value={0}>
    <PluginUiPhoneSheetActionContext.Provider value={isPage}>{props.children}</PluginUiPhoneSheetActionContext.Provider>
  </HappierColumnEdgeContext.Provider>;
  // The host's pinned bar owns the phone's bottom, so the shell's bar folds instead of stacking under this one.
  const hostBar = host?.renderPagePinnedBar?.({
    ...(props.testID === undefined ? {} : { testID: props.testID }),
    style: { paddingTop: gap, paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx },
    children: content,
  });
  const footer = hostBar ? <View style={{ marginHorizontal: -edgePx }}>{hostBar}</View> : (
    <View
      testID={props.testID}
      style={{
        backgroundColor: materialColor(palette.page, 'transparent'),
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: palette.rowDivider,
        paddingTop: gap,
        paddingBottom,
        paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
        marginHorizontal: -edgePx,
      }}
    >
      {content}
    </View>
  );
  return host?.renderKeyboardStickyFooter === undefined
    ? footer
    : <>{host.renderKeyboardStickyFooter({ offset: paddingBottom - gap, children: footer })}</>;
}
