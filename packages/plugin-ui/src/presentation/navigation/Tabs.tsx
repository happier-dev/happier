import {
  Children,
  Component,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { I18nManager, Platform, View, type ScrollView, type ViewStyle } from 'react-native';

import {
  HappierUiAnimationActivityProviderInternal,
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiLocalization,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { HAPPIER_SEGMENTED_METRICS } from '../form/SegmentedChoice.js';
import { resolveHappierRovingTabStop } from '../collection/semantics.js';
import { resolveHappierCollectionSpaceStripRevealX } from '../collection/CollectionSpacesStrip.js';
import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierScrollEvent } from '../portableTypes.js';
import { HappierScrollArea } from '../layout/Layout.js';
import { HappierHorizontalScrollEdgeMask } from '../layout/HorizontalScrollEdgeMask.js';
import { resolveHorizontalScrollEdgeMaskRamps } from '../layout/scrollEdgeMask.js';
import { useHappierColumnEdgePx, useHappierColumnEdgeRemainder } from '../layout/columnEdge.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import {
  HappierRetainedScrollAnchorContextInternal,
  HappierRetainedScrollContextInternal,
  type HappierRetainedScrollAnchorReaderInternal,
  type HappierRetainedScrollAnchorsInternal,
  type HappierRetainedScrollInternal,
} from '../../presentationHost/scrollActivity.js';
import { HappierScrollHeadContextInternal, type HappierScrollHeadClaim, type HappierScrollHeadInternal } from '../layout/scrollHead.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { hasWebFocusableElement } from '../interaction/webFocusableElements.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierText } from '../text/Text.js';
import { readHappierTypeRoleTabular, resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { resolveHappierToneTextColor, type HappierTone } from '../semantics.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from '../interaction/pressFeedback.js';
import { useHappierTabSelection } from './tabSelection.js';

/** A tab's pointer height (lab `.tabs .tb`); a native touch platform's floor still wins. */
const TAB_STRIP_HEIGHT = 38;
/**
 * How far the strip fades towards an edge that hides more tabs. Longer than the gap between two tabs, so it reaches into
 * the last label even when the edge falls in a gap and no tab is cut (a split pane showing "Findings" whole, the next tab
 * out of sight).
 */
const STRIP_FADE_PX = 48;
const NO_HIDDEN_STRIP_EDGES = Object.freeze({ left: false, right: false });

/** The strip's edge fade: the web mask, or the host's native alpha mask (as `HorizontalScrollEdgeMask` draws it). */
function StripEdgeMask(props: Readonly<{
  ramps: ReturnType<typeof resolveHorizontalScrollEdgeMaskRamps>;
  width: number;
  host: ReturnType<typeof useOptionalPluginUiPresentationHost>;
  children: ReactNode;
}>): ReactElement {
  if (Platform.OS !== 'web' && props.host?.renderHorizontalScrollEdgeMask) {
    return <>{props.host.renderHorizontalScrollEdgeMask({ ramps: props.ramps, width: props.width, children: props.children })}</>;
  }
  return <HappierHorizontalScrollEdgeMask ramps={props.ramps} width={props.width}>{props.children}</HappierHorizontalScrollEdgeMask>;
}

/**
 * Whether leaving a panel keeps its subtree, declared per tab.
 *
 * Omission is `discard`, so no incumbent caller silently acquires retention,
 * and a panel holding revealed provider material declares `discard` explicitly
 * instead of relying on a heuristic that infers sensitivity.
 */
export type HappierTabRetention = 'retain' | 'discard';

export type HappierTabDescriptor = Readonly<{
  value: string;
  title: string;
  icon?: ReactNode;
  badge?: string;
  reserveBadge?: boolean;
  /** The badge's tone; quiet (`secondary`) unless the count is itself a state ("2 failing"). */
  badgeTone?: HappierTone;
  /** A quiet dot whose localized meaning is included in the accessible tab name. */
  marker?: string;
  disabled?: boolean;
  retention?: HappierTabRetention;
  children?: ReactNode;
}>;

/** Shared quiet status dot for tabs and compact layout selectors; the parent announces its meaning. */
export function HappierTabMarker(props: Readonly<{ color: string; testID?: string }>): ReactElement {
  return <View testID={props.testID} accessible={false} aria-hidden={true}
    style={{ width: 6, height: 6, borderRadius: 3, marginLeft: 6, flexShrink: 0, backgroundColor: props.color }} />;
}

/**
 * A panel's current **active interval**, which is not the same fact as being
 * mounted.
 *
 * A retained panel keeps its subtree and its parse work across a tab switch
 * while its interval ends, so live reads, reveals and completion delivery stop
 * without discarding that work. Returning to the panel opens the next interval
 * with a new signal; the previous one stays aborted forever.
 */
export type HappierTabPanelActivity = Readonly<{
  active: boolean;
  activeSignal: AbortSignal;
}>;

const HappierTabPanelActivityContext = createContext<HappierTabPanelActivity | null>(null);

/**
 * Read the enclosing panel's active interval.
 *
 * This throws outside a panel rather than reporting a permanently active
 * interval: a caller that silently received `active: true` would keep
 * publishing after leave, which is the exact failure the signal exists to
 * prevent.
 */
export function useHappierTabPanelActivity(): HappierTabPanelActivity {
  const activity = useContext(HappierTabPanelActivityContext);
  if (activity === null) {
    throw new Error('useTabPanelActivity must be called inside a Tabs panel.');
  }
  return activity;
}

/**
 * Private presentation composition seam. Semantic components that merely need
 * to pause work inside a retained panel may read absence as "not nested";
 * author code keeps using the strict public hook above so an accidental read
 * outside Tabs never fabricates an active interval.
 */
export function useOptionalHappierTabPanelActivityInternal(): HappierTabPanelActivity | null {
  return useContext(HappierTabPanelActivityContext);
}

const hiddenPanelStyle: ViewStyle = { display: 'none' };
const fillStyle: ViewStyle = { flex: 1, minHeight: 0 };

/**
 * How the tabbed region takes space. `content` (the default) sizes to the
 * selected panel, which is right inside a scroll area. `fill` gives the tab
 * root and the active panel the parent's remaining height, for a panel that
 * hosts a bounded view (a live Session, a self-scrolling source panel).
 */
export type HappierTabsLayout = 'content' | 'fill';

type RetainedTabScrollProps = Readonly<{
  active: boolean;
  anchors: HappierRetainedScrollAnchorsInternal | null;
  children: ReactNode;
}>;

type SavedTabScroll = Readonly<{ offset: number; anchor?: () => number | undefined }>;

class RetainedTabScroll extends Component<RetainedTabScrollProps, object, SavedTabScroll | null> {
  private saved: SavedTabScroll | null = null;
  private release: (() => void) | undefined;

  override getSnapshotBeforeUpdate(previous: RetainedTabScrollProps): SavedTabScroll | null {
    const { active, anchors } = previous;
    if (!active || anchors === null || (this.props.active && this.props.anchors === anchors)) return null;

    // Capture the outgoing viewport before hiding it can clamp the shared scroll area.
    const offset = anchors.scroll.readOffset(true);
    for (const read of anchors.readers) {
      const anchor = read(offset);
      if (anchor !== undefined) return { offset, anchor };
    }
    return { offset };
  }

  override componentDidUpdate(previous: RetainedTabScrollProps, _state: object, snapshot: SavedTabScroll | null): void {
    if (snapshot !== null) {
      this.saved = snapshot;
      this.release?.();
      this.release = undefined;
    }

    const { active, anchors } = this.props;
    if (!active || anchors === null || this.saved === null || (previous.active && previous.anchors === anchors)) return;
    const offset = this.saved.anchor?.();
    this.release = anchors.scroll.restoreOffset(offset ?? this.saved.offset, offset !== undefined);
  }

  override componentWillUnmount(): void {
    this.release?.();
  }

  override render(): ReactNode {
    return this.props.children;
  }
}

export function resolveHappierTabPanelAccessibility(props: Readonly<{
  labelledBy?: string;
  accessibilityLabel?: string;
}>) {
  return {
    role: props.labelledBy !== undefined || props.accessibilityLabel !== undefined ? 'tabpanel' as const : undefined,
    accessibilityLabel: props.accessibilityLabel,
    'aria-labelledby': props.labelledBy,
  };
}

/**
 * One panel's mounted subtree and the single owner of its active interval.
 *
 * The interval belongs to the panel rather than to a map in the tablist so that
 * mount, deactivation, reactivation and unmount are one component lifetime with
 * one rule: an active panel holds an unaborted controller. Nothing else may
 * open or end an interval.
 */
function HappierTabPanel(props: Readonly<{
  active: boolean;
  /** Absent when the strip naming this panel lives in another surface. */
  nativeID?: string;
  labelledBy?: string;
  accessibilityLabel?: string;
  /**
   * Whether focus is inside this panel's own subtree.
   *
   * The platform's focus events bubble, so the panel box is the one place that
   * can answer this for every control a source renders inside it without the
   * tablist knowing what those controls are. It is reported to the tablist
   * rather than acted on here: recovery is a collection-level decision about
   * where focus goes next, and the panel is the thing disappearing.
   */
  onFocusWithinChange?: (focused: boolean) => void;
  retainedScroll?: HappierRetainedScrollInternal | null;
  fill?: boolean;
  children?: ReactNode;
}>): ReactElement {
  const ancestorActivity = useOptionalHappierTabPanelActivityInternal();
  const active = props.active && ancestorActivity?.active !== false;
  const { retainedScroll } = props;
  const enclosingAnchors = useContext(HappierRetainedScrollAnchorContextInternal);
  const anchors = useMemo(() => retainedScroll ? {
    scroll: retainedScroll,
    readers: new Set<HappierRetainedScrollAnchorReaderInternal>(),
  } : null, [retainedScroll]);
  const panelRef = useRef<View>(null);
  const panelAccessibility = resolveHappierTabPanelAccessibility(props);
  const named = panelAccessibility.role !== undefined;
  useLayoutEffect(() => {
    const panel: unknown = panelRef.current;
    if (Platform.OS !== 'web' || !active || !named
      || typeof HTMLElement === 'undefined' || !(panel instanceof HTMLElement)) return;
    const updateTabStop = (): void => {
      const tabIndex = hasWebFocusableElement(panel) ? null : '0';
      if (panel.getAttribute('tabindex') === tabIndex) return;
      if (tabIndex === null) panel.removeAttribute('tabindex');
      else panel.setAttribute('tabindex', tabIndex);
    };
    updateTabStop();
    // A mounted source receives controls asynchronously without rerendering
    // this parent. Observe only its active panel; no polling or React state.
    const observer = new MutationObserver(updateTabStop);
    observer.observe(panel, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['tabindex', 'disabled', 'aria-disabled', 'hidden', 'aria-hidden', 'inert', 'href', 'type', 'contenteditable', 'style', 'class'] });
    return () => { observer.disconnect(); panel.removeAttribute('tabindex'); };
  }, [active, named]);
  const [openInterval, setOpenInterval] = useState(() => new AbortController());
  let controller = openInterval;
  if (active && controller.signal.aborted) {
    // Returning to a retained panel opens its next interval. Deriving it during
    // render keeps the panel from ever observing the previous, aborted signal
    // as its current one.
    controller = new AbortController();
    setOpenInterval(controller);
  }

  useEffect(() => {
    if (!active) {
      controller.abort();
      return;
    }
    // StrictMode and HMR probe setup -> cleanup -> setup against the same
    // state, so a replayed setup must reopen the interval its own cleanup just
    // ended instead of leaving an active panel holding an aborted signal.
    if (controller.signal.aborted) {
      setOpenInterval(new AbortController());
      return;
    }
    return () => { controller.abort(); };
  }, [active, controller]);

  const activity = useMemo<HappierTabPanelActivity>(
    () => ({ active, activeSignal: controller.signal }),
    [active, controller],
  );

  return (
    <HappierTabPanelActivityContext.Provider value={activity}>
      <HappierRetainedScrollAnchorContextInternal.Provider value={anchors ?? enclosingAnchors}>
      <RetainedTabScroll active={active} anchors={anchors}>
      <HappierUiAnimationActivityProviderInternal active={props.active}>
      <View
        ref={panelRef}
        {...panelAccessibility}
        nativeID={props.nativeID}
        // A retained panel keeps its subtree but must not occupy layout or be
        // reachable by assistive technology, or the surface would expose
        // several panels for one selected tab.
        aria-hidden={props.active ? undefined : true}
        accessibilityElementsHidden={!props.active}
        importantForAccessibility={props.active ? 'auto' : 'no-hide-descendants'}
        style={props.active ? (props.fill ? fillStyle : undefined) : hiddenPanelStyle}
        onFocus={() => { props.onFocusWithinChange?.(true); }}
        onBlur={() => { props.onFocusWithinChange?.(false); }}
      >
        {props.children}
      </View>
      </HappierUiAnimationActivityProviderInternal>
      </RetainedTabScroll>
      </HappierRetainedScrollAnchorContextInternal.Provider>
    </HappierTabPanelActivityContext.Provider>
  );
}

/**
 * Which labels a tab strip shows. `none` asks for each tab as its glyph alone (a row with little room, so a
 * neighbour keeps its own text); it applies only when every tab has a glyph, because a half-iconic strip reads as
 * broken. Each tab keeps its title as its accessible name either way. One rule for core's segmented bar and the
 * public Tabs.
 */
export type HappierTabLabels = 'all' | 'none';

export function resolveHappierTabGlyphOnly(input: Readonly<{
  labels?: HappierTabLabels;
  tabs: readonly Readonly<{ icon?: unknown }>[];
}>): boolean {
  return input.labels === 'none' && input.tabs.length > 0 && input.tabs.every((tab) => tab.icon != null);
}

/**
 * One equality rule for controlled selection across core and plugin adapters. A `null` value is a value
 * choice nobody has made yet: no option is selected.
 */
export function isHappierTabSelected(value: string | null, candidate: string): boolean {
  return value === candidate;
}

function isHappierTabDisabled(tab: object): boolean {
  return 'disabled' in tab && tab.disabled === true;
}

/** One RTL-aware roving destination rule for core and public tablists. */
export function resolveHappierTabKeySelection<T extends object>(input: Readonly<{
  tabs: readonly T[];
  currentIndex: number;
  key: string;
  rtl: boolean;
  orientation?: 'horizontal' | 'vertical';
}>): number | null {
  if (input.tabs.length === 0) return null;
  if (input.key === 'Home') return input.tabs.findIndex((tab) => !isHappierTabDisabled(tab));
  if (input.key === 'End') {
    for (let index = input.tabs.length - 1; index >= 0; index -= 1) {
      const tab = input.tabs[index];
      if (tab && !isHappierTabDisabled(tab)) return index;
    }
    return null;
  }
  const direction = input.orientation === 'vertical'
    ? input.key === 'ArrowDown' ? 1 : input.key === 'ArrowUp' ? -1 : 0
    : input.key === 'ArrowRight'
    ? (input.rtl ? -1 : 1)
    : input.key === 'ArrowLeft'
      ? (input.rtl ? 1 : -1)
      : 0;
  if (direction === 0) return input.key === ' ' || input.key === 'Spacebar' ? input.currentIndex : null;
  for (let offset = 1; offset <= input.tabs.length; offset += 1) {
    const index = (input.currentIndex + (direction * offset) + input.tabs.length) % input.tabs.length;
    const tab = input.tabs[index];
    if (tab && !isHappierTabDisabled(tab)) return index;
  }
  return null;
}

/** What leads a page above its tabs, handed to the selected panel while the tab row is drawn elsewhere. */
const HappierTabsLeadContext = createContext<ReactNode>(null);

/**
 * Where a panel's story starts: the page's lead (`HappierTabs` `lead`) while its tab row is drawn elsewhere (the host's
 * navigation, or no row), so the lead scrolls away with the story; nothing while the lead stands above the tab row.
 */
export function HappierTabsLead(): ReactElement {
  return <>{useContext(HappierTabsLeadContext)}</>;
}

export function HappierTabs(props: Readonly<{
  value: string;
  onValueChange: (value: string) => void;
  ariaLabel: string;
  children?: ReactNode;
  theme: HappierUiTheme;
  testID?: string;
  /**
   * Who draws the tab strip. `host`: an enclosing frame (an aggregate that
   * mounted this surface for one of its tabs) already shows the strip, so this
   * renders only the selected panel, with the same active interval, and no
   * tablist of its own.
   */
  tabList?: 'shown' | 'host';
  /** Host-resolved trigger order; panel membership and retention remain author-owned. */
  stripValues?: readonly string[];
  /** Hide host-placed chrome without replacing the mounted panel tree. */
  hideStrip?: boolean;
  /**
   * What leads the page above its tabs (an item's title and facts, lab merged-detail-pr phone). Drawn above the tab
   * row while the row is drawn here; while it is drawn elsewhere the selected panel places it with `HappierTabsLead`.
   */
  lead?: ReactNode;
  /**
   * `page`: a destination's page tabs in the host's page-tab presentation (no track, glyph beside label,
   * the chosen tab on the ink selection fill), the same strip built-in detail pages draw. `underline`
   * (default): in-body tabs over one hairline.
   */
  strip?: 'underline' | 'page';
  layout?: HappierTabsLayout;
  sharedPanel?: ReactNode;
  /** `none`: each tab as its glyph alone when every tab has one ({@link resolveHappierTabGlyphOnly}). */
  labels?: HappierTabLabels;
  /**
   * Controls that act on the tab set itself (add a tab, the selected tab's menu), at the strip's
   * trailing edge above its hairline. The strip scrolls beside them; they never scroll away.
   */
  trailing?: ReactNode;
  /**
   * The strip's measured widths: its tabs at their natural width and the room the scroller has. A host
   * that offers a compact form of the same choice (a current-name menu) switches to it when the tabs
   * do not fit, by measurement rather than by device class.
   */
  onStripLayout?: (metrics: Readonly<{ contentWidth: number; viewportWidth: number }>) => void;
  /** Where each tab sits in the strip, for a host that scrolls the strip and keeps the chosen tab in view. */
  onTabLayout?: (value: string, place: Readonly<{ x: number; width: number }>) => void;
}>) {
  const fill = props.layout === 'fill';
  const pageStrip = props.strip === 'page';
  const plain = HAPPIER_SEGMENTED_METRICS.plain;
  const pageTabSelected = useOptionalHappierUiPalette(props.theme)?.pageTabSelected ?? props.theme.colors.control;
  const stripGap = pageStrip ? plain.gapPx : props.theme.spacing.large;
  // An underline strip in a page column that draws only its row gutter (a plugin page: fills 8, text 20) puts its first
  // label on the page text edge with the title and section titles; its hairline still spans the column. A host that
  // draws no column edge (a widget, a pane body that pads itself) keeps the strip on its own edge.
  const columnEdgePx = useHappierColumnEdgePx();
  const pageTextRemainderPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.pageTextInsetPx);
  const stripLeadPx = pageStrip || columnEdgePx === 0 ? 0 : pageTextRemainderPx;
  const stripWidths = useRef<{ content: number | null; viewport: number | null }>({ content: null, viewport: null });
  // A strip narrower than its tabs fades the edge that hides more, so a tab cut by the edge reads as "more this way"
  // rather than a clipped word (DESIGN-ACCEPT-DBW-1213 D-7d: "Finding" cut, Queries out of sight on a phone).
  const [stripEdges, setStripEdges] = useState<Readonly<{ left: boolean; right: boolean }>>(NO_HIDDEN_STRIP_EDGES);
  const updateStripEdges = (): void => {
    const { content, viewport } = stripWidths.current;
    const x = stripScrollX.current;
    const left = content !== null && viewport !== null && x > 0.5;
    const right = content !== null && viewport !== null && x + viewport < content - 0.5;
    setStripEdges((current) => (current.left === left && current.right === right ? current : { left, right }));
  };
  const reportStrip = (part: 'content' | 'viewport', width: number): void => {
    stripWidths.current[part] = width;
    const { content, viewport } = stripWidths.current;
    if (content !== null && viewport !== null) props.onStripLayout?.({ contentWidth: content, viewportWidth: viewport });
    revealShownTab();
    updateStripEdges();
  };
  const localization = useOptionalHappierUiLocalization();
  const typography = useOptionalHappierUiTypography();
  const labelStyle = resolveHappierTypeRoleStyle('label', props.theme, typography);
  const badgeStyle = resolveHappierTypeRoleStyle('micro', props.theme, typography);
  const rtl = localization ? localization.direction === 'rtl' : I18nManager.isRTL;
  const instanceId = useId().replace(/:/gu, '');
  const descriptors = Children.toArray(props.children)
    .filter((child): child is ReactElement<HappierTabDescriptor> => isValidElement(child))
    .map((child) => child.props);
  const admittedTabValues = new Set<string>();
  const duplicateTabValues = new Set<string>();
  const tabs = descriptors.filter(tab => {
    if (admittedTabValues.has(tab.value)) {
      duplicateTabValues.add(tab.value);
      return false;
    }
    admittedTabValues.add(tab.value);
    return true;
  });
  const reportedDuplicates = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // A duplicate is an upstream inventory defect. Report it without taking down
    // the page, and keep one trigger/panel identity while that inventory recovers.
    for (const value of duplicateTabValues) if (!reportedDuplicates.current.has(value)) {
      console.error(`Tabs contains duplicate tab value '${value}'. Keeping the first tab.`);
    }
    reportedDuplicates.current = duplicateTabValues;
  });
  const selected = tabs.find((tab) => tab.value === props.value) ?? tabs.find((tab) => !tab.disabled);
  // The strip answers a press in the next frame; the owner's value still decides the panel, so the chosen panel is
  // built after that frame has painted (`useHappierTabSelection`).
  const [shownValue, select] = useHappierTabSelection(props.value, props.onValueChange);
  const shown = shownValue === props.value ? selected : tabs.find((tab) => tab.value === shownValue) ?? selected;
  const stripTabs = props.stripValues === undefined ? tabs
    : props.stripValues.flatMap(value => { const tab = tabs.find(candidate => candidate.value === value); return tab ? [tab] : []; });
  const glyphOnly = resolveHappierTabGlyphOnly({ labels: props.labels, tabs: stripTabs });
  const tabRefs = useRef(new Map<string, View>());
  // The chosen tab is always whole: a strip narrower than its tabs scrolls just enough to show it, however it was
  // chosen (a press, a key, the owner), with the reveal the spaces strip uses. The first reveal lands without motion.
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const stripScroller = useRef<ScrollView | null>(null);
  const stripList = useRef<View | null>(null);
  const stripScrollX = useRef(0);
  const stripRevealed = useRef(false);
  const shownTabValue = useRef<string | undefined>(undefined);
  shownTabValue.current = shown?.value;
  const revealShownTab = (): void => {
    const value = shownTabValue.current;
    const tab = value === undefined ? undefined : tabRefs.current.get(value);
    const list = stripList.current;
    if (!tab?.measureLayout || !list) return;
    tab.measureLayout(list, (x, _y, width) => {
      const { content, viewport } = stripWidths.current;
      if (content === null || viewport === null || shownTabValue.current !== value) return;
      const target = resolveHappierCollectionSpaceStripRevealX({ x, width }, { x: stripScrollX.current, width: viewport },
        { edgeInsetPx: STRIP_FADE_PX, contentWidth: content });
      if (target !== null) {
        stripScroller.current?.scrollTo({ x: target, animated: stripRevealed.current && !reducedMotion });
        stripScrollX.current = target;
        updateStripEdgesRef.current();
      }
      stripRevealed.current = true;
    }, () => {});
  };
  const revealShownTabRef = useRef(revealShownTab);
  revealShownTabRef.current = revealShownTab;
  useEffect(() => { revealShownTabRef.current(); }, [shown?.value]);
  const updateStripEdgesRef = useRef(updateStripEdges);
  updateStripEdgesRef.current = updateStripEdges;
  const recordStripScroll = useCallback((event: HappierScrollEvent) => {
    const x = (event.nativeEvent as { contentOffset?: { x?: unknown } } | null)?.contentOffset?.x;
    if (typeof x === 'number') {
      stripScrollX.current = x;
      updateStripEdgesRef.current();
    }
  }, []);
  const stripMaskRamps = resolveHorizontalScrollEdgeMaskRamps(
    { top: false, bottom: false, left: stripEdges.left, right: stripEdges.right }, { fadeSize: STRIP_FADE_PX });
  const stripMaskHost = useOptionalPluginUiPresentationHost();
  const [stripViewportWidth, setStripViewportWidth] = useState(0);
  // Which TAB currently holds focus — its trigger or anything inside its panel —
  // published by the part that holds it while that part still exists. A removed
  // node cannot be identified afterwards, which is why this is recorded as the
  // reader moves rather than read back from the tree once the tab is gone.
  const focusedTabValue = useRef<string | null>(null);
  const recordFocusWithin = (value: string, focused: boolean): void => {
    if (focused) focusedTabValue.current = value;
    else if (focusedTabValue.current === value) focusedTabValue.current = null;
  };
  const visitedPanels = useRef(new Set<string>());
  const reportedReconciliation = useRef<Readonly<{ requested: string; resolved: string }> | null>(null);
  const selectedValue = selected?.value;
  // Keep the mismatch as a tuple of the two opaque values. Delimiters are not
  // identity: an author is allowed to use any string, including one that
  // contains a delimiter chosen by the implementation.
  const reconciliationTuple = selectedValue !== undefined && selectedValue !== props.value
    ? { requested: props.value, resolved: selectedValue }
    : null;

  // Rendering a fallback panel while leaving the controlled owner on a removed
  // value makes the visible tab and its data/persistence decisions diverge.
  // Report each exact mismatch once; a parent that intentionally declines the
  // update does not receive an effect-loop callback on every render.
  useEffect(() => {
    if (reconciliationTuple === null) {
      reportedReconciliation.current = null;
      return;
    }
    const reported = reportedReconciliation.current;
    if (reported?.requested === reconciliationTuple.requested && reported.resolved === reconciliationTuple.resolved) return;
    reportedReconciliation.current = reconciliationTuple;
    props.onValueChange(selectedValue!);
  }, [props.onValueChange, reconciliationTuple, selectedValue]);

  // Visiting is monotone, but only committed renders may change the marker.
  // An abandoned concurrent render must not erase a committed retained panel
  // or falsely record a tab that never reached the screen. The render path
  // therefore reads the last committed set and always mounts the selected tab
  // even before the commit effect records its first visit.
  const presentTabValues = useMemo(() => Children.toArray(props.children)
    .filter((child): child is ReactElement<HappierTabDescriptor> => isValidElement(child))
    .map((child) => child.props.value), [props.children]);
  const presentTabValueSet = useMemo(() => new Set(presentTabValues), [presentTabValues]);
  const committedVisitedPanels = visitedPanels.current;
  useLayoutEffect(() => {
    for (const value of visitedPanels.current) {
      if (!presentTabValueSet.has(value)) visitedPanels.current.delete(value);
    }
    if (selectedValue !== undefined) visitedPanels.current.add(selectedValue);
  }, [presentTabValueSet, presentTabValues, selectedValue]);
  const mountedPanels = tabs.flatMap((tab) => (
    tab.value === selectedValue || (tab.retention === 'retain' && committedVisitedPanels.has(tab.value))
      ? [tab.value]
      : []
  ));
  const enclosingScroll = useContext(HappierRetainedScrollContextInternal);

  // The tablist reaches the same roving tab-stop rule every composite
  // collection uses, so a tablist whose controlled value names a disabled tab
  // still offers exactly one Tab-reachable trigger instead of none.
  const tabStopIndex = resolveHappierRovingTabStop({
    entries: stripTabs.map((tab) => ({ disabled: isHappierTabDisabled(tab) })),
    selectedIndex: shown === undefined ? -1 : stripTabs.indexOf(shown),
  });

  // A source withdraws a tab while a reader is standing on its trigger, or on a
  // control inside its panel — a panel whose very existence depends on
  // asynchronous provider evidence is the ordinary case, not the edge one. The
  // browser drops focus to the document body, which loses the tablist entirely,
  // so the collection hands focus to the trigger a reader would return to: its
  // single roving tab stop. Only a reader whose focus was still inside the
  // removed trigger or panel is moved — a reader who had already left keeps
  // their place.
  const fallbackTabValue = tabStopIndex === null ? undefined : stripTabs[tabStopIndex]?.value;
  useEffect(() => {
    const previouslyFocused = focusedTabValue.current;
    if (previouslyFocused === null) return;
    if (tabs.some((tab) => tab.value === previouslyFocused)) return;
    if (fallbackTabValue === undefined) {
      focusedTabValue.current = null;
      return;
    }
    focusedTabValue.current = fallbackTabValue;
    tabRefs.current.get(fallbackTabValue)?.focus?.();
  }, [fallbackTabValue, tabs]);

  const hideStrip = props.tabList === 'host' || props.hideStrip === true;
  const trailingBeforeTabs = props.sharedPanel !== null;
  // Nested Tabs without a lead of their own pass the enclosing page's lead through to their panels.
  const enclosingLead = useContext(HappierTabsLeadContext);
  const panelLead = props.lead === undefined ? enclosingLead : hideStrip ? props.lead : null;
  // With its row drawn here, the lead and the row are offered to the selected panel's primary scroll area so they
  // scroll as one page (the row pinned); drawn above the panel only while no scroll area there claims them.
  const enclosingHead = useContext(HappierScrollHeadContextInternal);
  const [headClaims, setHeadClaims] = useState<readonly HappierScrollHeadClaim[]>([]);
  const claimHead = useCallback((scroll: HappierScrollHeadClaim) => {
    setHeadClaims(claims => [...claims, scroll]);
    return () => { setHeadClaims(claims => claims.filter(claim => claim !== scroll)); };
  }, []);
  const headOffered = !hideStrip && props.lead !== undefined;
  const headClaimed = headOffered && headClaims.length > 0;
  const stripNode = <View style={props.trailing === undefined ? undefined : { flexDirection: trailingBeforeTabs ? 'row-reverse' : 'row', alignItems: 'center', gap: props.theme.spacing.xsmall }}>
      {/* The strip's one hairline across the full width; the selected tab's underline lands on it (lab `.tabs`). */}
      {pageStrip ? null : <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, backgroundColor: props.theme.colors.divider }} />}
      {/* With an owned panel, More precedes the tablist in keyboard order;
          reversing the row preserves its visual placement. Strip-only hosts
          keep their existing order because the destination lives elsewhere. */}
      {trailingBeforeTabs ? props.trailing : null}
      {/* A page strip puts its first tab's label, not its fill, on the content edge (polish-1130 §2): the strip
          stands one tab padding into the leading gutter, the way a plain button's label keeps a text edge. The offset
          is visual only, so the strip's measured room does not change. */}
      <View style={[props.trailing === undefined ? undefined : { flex: 1, minWidth: 0 },
        pageStrip ? { position: 'relative', [rtl ? 'right' : 'left']: -plain.paddingHorizontalPx } : undefined]}>
      <StripEdgeMask ramps={stripMaskRamps} width={stripViewportWidth} host={stripMaskHost}>
      <HappierScrollArea horizontal testID={`${props.testID ?? 'tabs'}:viewport`} scrollerRef={stripScroller}
        onScroll={recordStripScroll} scrollEventThrottle={32}
        onLayout={(event) => {
          setStripViewportWidth(event.nativeEvent.layout.width);
          reportStrip('viewport', event.nativeEvent.layout.width);
        }}>
        <View
          ref={stripList}
          testID={`${props.testID ?? 'tabs'}:strip`}
          onLayout={(event) => { reportStrip('content', event.nativeEvent.layout.width); }}
          role="tablist"
          aria-label={props.ariaLabel}
          accessibilityLabel={props.ariaLabel}
          // The strip scrolls rather than wraps: a wrapped tablist reflows the
          // panel below it every time a source adds or withdraws a tab.
          // The tabs are spaced, not boxed: each underline is its label's own width.
          style={{ flexDirection: 'row', flexWrap: 'nowrap', gap: stripGap, ...(stripLeadPx === 0 ? null : { [rtl ? 'paddingRight' : 'paddingLeft']: stripLeadPx }) }}
        >
          {stripTabs.map((tab, stripIndex) => {
            const tabIndex = tabs.indexOf(tab);
            const isSelected = isHappierTabSelected(shown?.value ?? '', tab.value);
            // Values are opaque product keys and may contain whitespace. Indexes
            // keep ARIA token identities valid without normalizing author data.
            const tabId = `${instanceId}-tab-${tabIndex}`;
            const panelId = `${instanceId}-panel-${tabIndex}`;
            const trigger = (
              <HappierPressable
                key={tab.value}
                accessibilityRole="tab"
                accessibilityLabel={[tab.title, tab.reserveBadge ? tab.badge : undefined, tab.marker].filter(Boolean).join(' ')}
                selected={isSelected}
                disabled={tab.disabled}
                tabIndex={stripIndex === tabStopIndex ? 0 : -1}
                nativeID={tabId}
                controls={panelId}
                controlRef={(node) => {
                  if (node) tabRefs.current.set(tab.value, node as View);
                  else tabRefs.current.delete(tab.value);
                }}
                onKeyDown={(key) => {
                  const nextIndex = resolveHappierTabKeySelection({
                    tabs: stripTabs,
                    currentIndex: stripIndex,
                    key,
                    rtl,
                  });
                  if (nextIndex === null) return false;
                  const next = stripTabs[nextIndex];
                  if (!next) return false;
                  select(next.value);
                  if (nextIndex !== stripIndex) tabRefs.current.get(next.value)?.focus?.();
                  return true;
                }}
                onPress={() => select(tab.value)}
                onFocusChange={(isFocused) => { recordFocusWithin(tab.value, isFocused); }}
                testID={`${props.testID ?? 'tabs'}:${tab.value}`}
                // The strip's scroller clips above and below; sideways each tab reaches half the gap.
                hitReach={{ top: 0, bottom: 0, left: stripGap / 2, right: stripGap / 2 }}
                style={(state) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  // The scroller absorbs the overflow; a flexible trigger would
                  // instead compress until its own label is unreadable.
                  flexShrink: 0,
                  gap: props.theme.spacing.xsmall,
                  ...(pageStrip ? {
                    paddingVertical: plain.paddingVerticalPx,
                    paddingHorizontal: plain.paddingHorizontalPx,
                    borderRadius: plain.radiusPx,
                    backgroundColor: isSelected ? pageTabSelected : 'transparent',
                  } : {
                    minHeight: TAB_STRIP_HEIGHT,
                    borderBottomWidth: 2,
                    borderBottomColor: isSelected ? props.theme.colors.accent : 'transparent',
                  }),
                  // Inset: the strip scrolls, and its scroller clips anything drawn outside a tab.
                  ...happierFocusRingStyle({ visible: state.focused, color: props.theme.colors.focus, placement: 'inset' }),
                  opacity: state.disabled ? 0.4 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
                })}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: pageStrip ? plain.iconGapPx : props.theme.spacing.xsmall }}>
                  {tab.icon}
                  {glyphOnly ? null : (
                    <HappierText style={{ ...labelStyle, color: isSelected ? pageStrip ? props.theme.colors.text : props.theme.colors.accent : props.theme.colors.secondaryText }} tabularNumbers={readHappierTypeRoleTabular('label', typography)}>{tab.title}</HappierText>
                  )}
                  {tab.reserveBadge ? <View>
                    {/* A glyph-width sample uses the same font scaling as the count and stays out of the accessible name. */}
                    <HappierText aria-hidden style={{ ...badgeStyle, opacity: 0 }} tabularNumbers>000000</HappierText>
                    {tab.badge ? <HappierText numberOfLines={1} tabularNumbers
                      style={{ ...badgeStyle, position: 'absolute', left: 0, right: 0,
                        color: resolveHappierToneTextColor(props.theme, tab.badgeTone ?? 'secondary') }}>{tab.badge}</HappierText> : null}
                  </View> : tab.badge ? <HappierText style={{ ...badgeStyle, color: resolveHappierToneTextColor(props.theme, tab.badgeTone ?? 'secondary') }} tabularNumbers>{tab.badge}</HappierText> : null}
                  {tab.marker ? <HappierTabMarker color={props.theme.colors.mutedText}
                    testID={`${props.testID ?? 'tabs'}:${tab.value}:marker`} /> : null}
                </View>
              </HappierPressable>
            );
            if (props.onTabLayout === undefined) return trigger;
            const onTabLayout = props.onTabLayout;
            return <View key={tab.value} style={{ flexShrink: 0 }} onLayout={(event) => { onTabLayout(tab.value, event.nativeEvent.layout); }}>{trigger}</View>;
          })}
        </View>
      </HappierScrollArea>
      </StripEdgeMask>
      </View>
      {trailingBeforeTabs ? null : props.trailing}
      </View>;
  const panelGap = props.theme.spacing.medium;
  const panelHead: HappierScrollHeadInternal | null = headOffered
    ? { lead: props.lead, strip: stripNode, gapPx: panelGap, selection: selectedValue ?? '', claimed: headClaims[0], claim: claimHead } : enclosingHead;
  // A strip drawn over bounded panels is the band their content scrolls beneath: the panels' primary scrollers shade
  // the strip's foot, never the pane header above it (and the actions between). Elsewhere the strip scrolls with its
  // content, or is drawn by the host, and the enclosing scope keeps the shade.
  const bandScroll = useOptionalPluginUiPresentationHost()?.paneHeaderScroll;
  const stripShaded = fill && !hideStrip && !headClaimed;
  const panelName = (tab: HappierTabDescriptor, index: number) => {
    if (hideStrip) return {};
    return stripTabs.includes(tab)
      ? { labelledBy: `${instanceId}-tab-${index}` }
      : { accessibilityLabel: tab.title };
  };
  const body = (
    <View testID={props.testID} style={fill ? { ...fillStyle, gap: panelGap } : { gap: panelGap }}>
      {headOffered && !headClaimed ? props.lead : null}
      {hideStrip || headClaimed ? null : (
        <View style={STRIP_BAND_STYLE}>
          {stripNode}
          {stripShaded && bandScroll?.renderBandShade !== undefined ? (
            // At the panels' top edge, where their content clips.
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: '100%', marginTop: panelGap, height: 0 }}>
              {bandScroll.renderBandShade()}
            </View>
          ) : null}
        </View>
      )}
      {/* `null`: the strip selects something its host draws elsewhere (a page's widget area), so no empty panel or gap follows it. */}
      {props.sharedPanel === null ? null : props.sharedPanel !== undefined && selected !== undefined ? (
        <HappierTabPanel
          active
          nativeID={`${instanceId}-panel-${tabs.indexOf(selected)}`}
          {...panelName(selected, tabs.indexOf(selected))}
          onFocusWithinChange={(focused) => { recordFocusWithin(selected.value, focused); }}
          fill={fill}
        >
          <HappierScrollHeadContextInternal.Provider value={panelHead}>{props.sharedPanel}</HappierScrollHeadContextInternal.Provider>
        </HappierTabPanel>
      ) : tabs.map((tab, tabIndex) => (mountedPanels.includes(tab.value) ? (
        <HappierTabPanel
          key={tab.value}
          active={tab.value === selectedValue}
          nativeID={`${instanceId}-panel-${tabIndex}`}
          {...panelName(tab, tabIndex)}
          onFocusWithinChange={(focused) => { recordFocusWithin(tab.value, focused); }}
          retainedScroll={props.tabList === 'host' && tab.retention === 'retain' ? enclosingScroll : null}
          fill={fill}
        >
          <HappierScrollHeadContextInternal.Provider value={tab.value === selectedValue ? panelHead : null}>
            {tab.children}
          </HappierScrollHeadContextInternal.Provider>
        </HappierTabPanel>
      ) : null))}
    </View>
  );
  return (
    <HappierTabsLeadContext.Provider value={panelLead}>
      {bandScroll?.renderBandScope === undefined ? body : bandScroll.renderBandScope({ passThrough: !stripShaded, children: body })}
    </HappierTabsLeadContext.Provider>
  );
}

/** Above the panels that follow it, so the shade it draws at their top edge paints over their content. */
const STRIP_BAND_STYLE: ViewStyle = { position: 'relative', zIndex: 1 };
