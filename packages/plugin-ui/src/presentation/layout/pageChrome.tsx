import { createContext, useContext, useEffect, type ReactNode, type RefCallback, type RefObject } from 'react';

import type { PluginUiDetailAttentionFact, PluginUiDetailFact } from '../../presentationHost/context.js';
import type { HappierPageHeaderBackRender } from './PageHeader.js';

/**
 * The navigation chrome a page is mounted in, as page-anatomy facts: whether
 * the chrome already shows the page title (a native stack header on phones),
 * the back control it hands the page header, and the content column the page
 * is laid out in.
 *
 * Happier core's own pages read these from their navigation owners directly;
 * a same-realm host installs them around a mounted plugin page so the public
 * `PageHeader` and page sections behave exactly as core's do. Absent (a
 * hosted-web frame, the author fixture), the page shows its title, has no back
 * control and fills its pane.
 */
export type HappierPageChrome = Readonly<{
  showsTitle: boolean;
  /**
   * Whether the navigation chrome itself shows a Back that leaves this page (a phone's stack header over a pushed
   * screen). It draws that Back, so `renderBack` stays empty; the page still has its way back.
   */
  showsBack?: boolean;
  renderBack?: HappierPageHeaderBackRender | null;
  columnMaxWidthPx?: number;
}>;

/**
 * Where a page header's actions live under navigation chrome that shows the title. `detail`: a pushed detail's icon
 * buttons stand in that chrome beside its Back, as the detail draws them; its text buttons fold as for `navigation`.
 */
export type HappierPageActionsPlacement = 'navigation' | 'page' | 'detail';

/** What a pushed detail stands inside, below the page it was opened from: outermost first, each opening its own page. */
export type HappierDetailPlaceItem = Readonly<{ key: string; label: string; onPress: () => void }>;

export type HappierDetailPlace = Readonly<{
  items: readonly HappierDetailPlaceItem[];
  /** The detail is a place itself, such as a job others stand in: a line parts its path from what it says. */
  ruled: boolean;
}>;

/** The title line of an item that fills a pane's tab, as its author gave it. */
export type HappierPaneTabHeader = Readonly<{
  title: string;
  subtitle?: string | readonly PluginUiDetailFact[];
  leading?: ReactNode;
  subtitleLeading?: ReactNode;
  subtitleAttention?: PluginUiDetailAttentionFact;
  actions?: ReactNode;
  testID?: string;
}>;

export type HappierPaneTabMenu = Readonly<{
  items: readonly Readonly<{ id: string; label: string; disabled?: boolean }>[];
  onSelect: (id: string) => void;
}>;

/** The host's header over a detail, while it says the detail's path beside its title. `null`: the detail says it itself. */
export const HappierDetailPlaceContext = createContext<((place: HappierDetailPlace | null) => void) | null>(null);

type HappierPageLentItem = Readonly<{ id: string; label: string; icon?: string; disabled?: boolean }>;

/**
 * A toolbar's `⋯` and primary, handed to the host with its actions: the `⋯` as drawn in the toolbar's row and its
 * rows, and the primary's label with its press or its menu, so a header above the page that claims the page's
 * actions (a Project's header) draws them as its own `+` and `⋯` instead.
 */
export type HappierPageFoldedAction = Readonly<{
  item: import('../../components/Overlay.js').MenuItem;
  onSelect: (anchor?: RefObject<unknown>) => void;
}>;

export type HappierPageLentMenu = Readonly<{
  menu: ReactNode;
  foldedMenu?: (leading?: HappierPageFoldedAction) => ReactNode;
  items: readonly HappierPageLentItem[];
  onSelect: (id: string) => void;
  primary?: Readonly<{ label: string } & (
    | { onPress: () => unknown; menu?: undefined }
    | { menu: Readonly<{ items: readonly HappierPageLentItem[]; onSelect: (id: string) => void }>; onPress?: undefined }
  )>;
}>;

/** The toolbar can give up a route action’s suffix, using its full rendering’s actual width. */
export type HappierPageRouteActionMeasuredSuffix = Readonly<{
  getBoundingClientRect?(): Readonly<{ width: number; height: number }>;
  measureInWindow(read: (x: number, y: number, width: number, height: number) => void): void;
}>;

type HappierPageRouteActionFit = Readonly<{
  compact: boolean;
  suffixRef: RefCallback<HappierPageRouteActionMeasuredSuffix>;
}>
  | Readonly<{ rail: true; publishLeading: (action: HappierPageFoldedAction | undefined) => void }>;

/** Same-realm host binding only; not part of the public page-chrome contract. */
export type HappierPageChromeInternal = HappierPageChrome & Readonly<{
  /**
   * The host's controls for this page's header row (its route controls, its pane's Hide) joined to the page's
   * own actions. `navigation` (the default) lets the host hoist them into navigation chrome that shows the title;
   * `page` keeps them in the page header row, as an entity header keeps its actions by its identity.
   * `yieldsRouteActions`: a header inside a list leaves the route controls to that list's toolbar or title line.
   */
  renderNavigationActions?: (actions: ReactNode, placement?: HappierPageActionsPlacement, more?: HappierPageLentMenu, routeActionFit?: HappierPageRouteActionFit, yieldsRouteActions?: boolean) => ReactNode;
  /**
   * Joins the host's own way between this page's pages to the pushed item's `⋯`, on the one line where the host draws
   * the item's Back. Absent, the `⋯` stands alone.
   */
  renderPageMenu?: (menu: ReactNode) => ReactNode;
  /**
   * Wraps the page's list. `answered` turns true with its first answer: until then its toolbar can still change shape,
   * so the host can wait before it draws a control there.
   */
  renderListScope?: (list: ReactNode, state: Readonly<{ answered: boolean }>) => ReactNode;
  /**
   * The navigation's own Back is showing and would return the page to a step it declared rather than leave it,
   * so a pushed detail draws no Back of its own beside it.
   */
  navigationBackSpendsStep?: boolean;
  /**
   * Navigation chrome that shows a band above the page (a phone) draws this press as its Back, beside the route's
   * own controls, so a pushed detail has one band over it rather than a second row. `null` withdraws it.
   */
  publishBack?: (press: (() => void) | null, label?: string) => void;
  /** Gives native navigation the visible local detail’s close action for the lifetime of its header. */
  registerDetailBack?: (close: () => void) => () => void;
  /** What the pushed detail stands inside, drawn after the published Back's own words. `null` withdraws it. */
  publishPlace?: (place: readonly HappierDetailPlaceItem[] | null) => void;
  /**
   * Hands the page title to navigation chrome that shows it (a phone's stack header), as Happier's own
   * `PageHeader` does; the page header then omits its title. `undefined` withdraws it.
   */
  publishTitle?: (title: string | undefined) => void;
  /**
   * The page fills a tab of a pane beside other content, so the pane's Close takes it away. An item that is the page
   * then has no Back of its own: the host draws its title line with the pane's controls at its end.
   */
  renderPaneTabHeader?: (header: HappierPaneTabHeader) => ReactNode;
  /** What that pane's folded tab strip offered (keep the tab): rows for the page's own `⋯`. */
  paneTabMenu?: HappierPaneTabMenu;
  /** The presented detail names its containing tab independently of navigation chrome. */
  publishPageTitle?: (title: string | undefined) => void;
  /** The page itself names the tab that holds it (`useHappierPageName`), kept apart from an open detail's title. */
  publishPageName?: (name: string | undefined) => void;
  /**
   * The navigation chrome leaves the page's name to the page, drawn as its large title under the navigation row:
   * a phone's top-level collection page, as core's Inbox tab (lab `phone-P4`). A `Collection` that is the page
   * (it carries `title`) leads with it above its toolbar.
   */
  largeTitle?: boolean;
  /**
   * The host's magnifier, for a page whose large title keeps its search behind it (a phone main screen, as core's
   * `MainScreenHeader`): the same control every main screen's title line draws. Absent, the search stays open.
   */
  renderSearchToggle?: (toggle: HappierPageSearchToggle) => ReactNode;
}>;

/** What the host's magnifier draws and does (`useHappierSearchDisclosure`). */
export type HappierPageSearchToggle = Readonly<{
  open: boolean;
  onPress: () => void;
  accessibilityLabel: string;
  testID?: string;
  /** Receives the control, so closing the field hands focus back to it. */
  controlRef?: (instance: Readonly<{ focus?: () => void }> | null) => void;
}>;

const HappierPageChromeContext = createContext<HappierPageChromeInternal | null>(null);

/**
 * @internal A Collection that is the page has drawn the page's name as its large title (a phone's top-level page).
 * A page header inside it keeps only its purpose line, so the name never stands twice (TRIAGE-UI-ACCEPT-1119 F1).
 */
export const HappierPageLargeTitleDrawnContext = createContext(false);

/** @internal The surface bridge re-provides this across the host's details pane (`components/surfaceBridge.tsx`). */
export const HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL = HappierPageChromeContext;

export function HappierPageChromeProvider(props: Readonly<{ chrome: HappierPageChrome; children?: ReactNode }>) {
  return <HappierPageChromeContext.Provider value={props.chrome}>{props.children}</HappierPageChromeContext.Provider>;
}

export function useHappierPageChrome(): HappierPageChrome | null {
  return useContext(HappierPageChromeContext);
}

/**
 * Names the tab that holds this page after what the page shows: a database, an app, a record. Pass `undefined` while
 * there is nothing to name yet, and the tab shows the page's own label. The name is withdrawn when the page unmounts.
 * The host uses it only for the plugin's own app page or details tab; anywhere else the containing page keeps its title.
 */
export function useHappierPageName(name: string | undefined): void {
  const publish = useContext(HappierPageChromeContext)?.publishPageName;
  useEffect(() => {
    if (publish === undefined || name === undefined) return undefined;
    publish(name);
    return () => publish(undefined);
  }, [name, publish]);
}

/** @internal Public adapters delegate navigation placement to the incumbent host owner. */
export function useHappierPageChromeInternal(): HappierPageChromeInternal | null {
  return useContext(HappierPageChromeContext);
}
