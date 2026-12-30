import { PaneMainHideButton } from '@/components/appShell/panes/mainColumn/PaneMainColumnControls';
import { usePresentedDetailNavigationChrome } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import * as React from 'react';
import {
  Pressable,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_FOCUS_RING_DELEGATED_STYLE,
  HAPPIER_SEGMENTED_METRICS,
  happierFocusRingStyle,
  isHappierFocusVisible,
  useHappierMaterialColorResolver,
} from '@happier-dev/plugin-ui/presentation';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { ContextMenu } from '@/components/ui/forms/dropdown/ContextMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import {
  HEADER_BAND_HORIZONTAL_PADDING_PX,
  HEADER_BAND_TITLE_TEXT,
} from '@/components/ui/layout/headerBand';
import {
  PageHeaderMenu,
  type PageHeaderMenuAction,
} from '@/components/ui/layout/PageHeaderEntityParts';
import {
  SegmentedTabBar,
  type SegmentedTab,
} from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { DeferredAnchoredTooltip } from '@/components/ui/overlays/DeferredAnchoredTooltip';
import { buildNavigationPlacementMenu, buildPlacementReorderBinding, type NavigationPlacementItem } from '@/components/ui/navigation/NavigationPlacementCustomizer';
import { EntityFlatReorderList, EntityFlatReorderRow } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { resolveNavigationPlacements, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useHeaderHeight } from '@/utils/platform/responsive';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { useClaimedStackHeaderActions, useLentHeaderMenuRows, useLentHeaderPrimary } from '@/components/navigation/stackHeaderActions';
import type { PluginRightSidebarLabelledCount } from '@/components/appShell/rightSidebar/rightSidebarPluginCount';

import { usePaneMainBodyPresentation } from '@/components/ui/panels/paneMainComposerAnchor';
import { useAtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { useAtmospherePictureShown } from '@/components/atmosphere/atmosphereStage';
import { checkoutPlaceCategoryTitles } from './projectCheckoutPlace';

/** One page in the header's tabs (D44): the route's page id, its glyph and an optional quiet count. */
export type ProjectShellPage = Readonly<{
  id: string;
  title: string;
  icon: IconName;
  disabledReason: string | null;
  disabledReasonCode?: string;
  count?: string;
  /** Ordered semantic facts for the UI-owned paired-count composition. */
  counts?: readonly PluginRightSidebarLabelledCount[];
}>;

export { projectPageGlyph, projectPageLabel } from '../navigation/projectPageDisplay';

/** The checkout the page is looking at: its machine and branch, and the exact choices behind the chip. */
export type ProjectShellCheckout = Readonly<{
  machineName: string;
  /** The name and the suffix telling same-named machines apart: short of room, the chip drops the suffix first. */
  machineNameParts: Readonly<{ name: string; hint: string | null }>;
  machineIcon: IconName;
  /** Attached remote workspaces (Coder/SSH) keep their provider mark, workspace name and controller hint visible in compact bands. */
  isRemoteWorkspace?: boolean;
  /** The branch the checkout reported; null while it is unread (its machine stands in). */
  branch: string | null;
  /** Every exact checkout of this Project the viewer can open, the current one checked. */
  choices: readonly DropdownMenuItem[];
  onSelect: (choiceId: string) => void;
}>;

/**
 * Below this measured band width the header keeps its identity and tabs readable by dropping the
 * chip's machine name and New session's label (lab `p-overview` FIT, a 1180 window); the tabs then
 * fit themselves by their own measurement. Not a count of tabs or a viewport class: the band's box.
 */
const COMPACT_BAND_WIDTH_PX = 960;
/** The gap between the header's actions: neighbours' finger frames split it. */
const ACTIONS_GAP_PX = 6;

/**
 * Below this measured band width one row cannot hold the identity, the chip, the actions and even the
 * selected page's labelled tab (a 1440 window with a companion open leaves ~600): the page tabs take
 * their own row under the identity instead of collapsing into More alone. The lab's narrowest
 * one-row header (FIT, a 1180 window) is a band of about this width with all six labelled tabs.
 */
const TWO_ROW_BAND_WIDTH_PX = 720;

/**
 * The Project header's Publish / live-address control (Plan 60 P60-R7):
 * before a live Production address exists, a bordered Publish button routes to the existing
 * New app / Create & Deploy flow; once an authoritative Production address is serving,
 * a live-address chip replaces it and keeps Open, Copy address, Deployments, and Deploy an app… in its menu.
 */
export type ProjectShellHeaderLiveAddress = Readonly<{
  url: string;
  displayAddress: string;
  onOpen: () => void;
  onCopy: () => void;
  onOpenDeployments: () => void;
}>;

export type ProjectShellHeaderPublish = Readonly<{
  onPublish: (() => void) | null;
  liveAddress: ProjectShellHeaderLiveAddress | null;
}>;

/** The key a Project's plugin tab lends its actions under and this header claims them by (D11). */
export function projectPageActionsKey(scopeId: string): string {
  return `project-page-actions:${scopeId}`;
}

/**
 * Single canonical ordering owner for Project overflow menus (desktop header and phone head):
 * ordinary actions lead, the personalisation group (`[look?, customize?]`) sits below them,
 * and destructive/retire operations (Forget <workspace>…) always land last behind a visual divider (lab `project-more`).
 */
export function orderProjectHeaderMenuActions(
  actions: readonly PageHeaderMenuAction[],
  personalisation: PageHeaderMenuAction | readonly PageHeaderMenuAction[],
): readonly PageHeaderMenuAction[] {
  const isTrailing = (action: PageHeaderMenuAction) => action.category === 'retire' || action.destructive === true;
  const isPersonalisation = (action: PageHeaderMenuAction) => action.category === 'customize';
  const leading = actions.filter((action) => !isTrailing(action) && !isPersonalisation(action));
  const existingPersonalisation = actions.filter((action) => isPersonalisation(action) && !isTrailing(action));
  const addedPersonalisation = Array.isArray(personalisation) ? personalisation : [personalisation];
  const trailing = actions.filter(isTrailing);
  return [...leading, ...addedPersonalisation, ...existingPersonalisation, ...trailing];
}

/**
 * The Project page header (12s1, lab `p-overview` HOME/FIT): the Project's name, the checkout chip,
 * the six page tabs on one route-owned selection, then New session and the Project's `⋯`. Tabs that
 * no longer fit the measured band move behind More; Context stays reachable there (D44).
 */
export const ProjectShellHeader = React.memo(function ProjectShellHeader(
  props: Readonly<{
    projectName: string;
    checkout: ProjectShellCheckout | null;
    pages: readonly ProjectShellPage[];
    activePage: string;
    onSelectPage: (page: string) => void;
    overflowPages?: readonly ProjectShellPage[];
    orderedPageIds?: readonly string[];
    onCustomizeTabs?: () => void;
    /** The placement owner's catalog and writer; the header only presents its menu and reorder. */
    placement?: Readonly<{
      items: readonly NavigationPlacementItem[];
      preferences: NavigationPlacementPreferences;
      scope: EntityDragScopeV1 | null;
      onChange: (preferences: NavigationPlacementPreferences) => void | Promise<boolean>;
    }>;
    changeCount?: number;
    onNewSession: (() => void) | null;
    publish?: ProjectShellHeaderPublish | null;
    menuActions: readonly PageHeaderMenuAction[];
    /**
     * The key the shown page lends its actions under (`PageActionsLendScope`): a plugin tab's primary becomes this
     * header's + and its ⋯ rows join this header's ⋯, with New session moving there (D11).
     */
    pageActionsKey?: string;
    look?: React.ReactNode;
    /** Opens the Project's Look panel when Look folds into the overflow menu in twoRows (N1). */
    onOpenLook?: (() => void) | null;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const environmentNavigation = usePresentedDetailNavigationChrome()?.pageKind === 'environment';
  const atmosphereBoundary = useAtmosphereBandBoundary();
  // Over atmosphere art (the picture band, or the planet behind the band) the page tabs sit on their
  // segmented track: legible through material, never through a halo or a pocket in the picture, and
  // never printed straight over the planet's dots (atmosphere DIRECTION, reading rules).
  const pictureShown = useAtmospherePictureShown();
  const overArt = atmosphereBoundary != null && (pictureShown || atmosphereBoundary.planet === true);
  // The picture band's room belongs to the band from its first paint (the owner says a picture is chosen),
  // never to the picture's arrival: the page below does not move when it lands.
  const pictureRoom = atmosphereBoundary?.pictureRoom === true;
  const height = useHeaderHeight();
  const maxWidthStyle = useLayoutMaxWidthStyle();
  const [bandWidth, setBandWidth] = React.useState<number | null>(null);
  const compact = bandWidth !== null && bandWidth < COMPACT_BAND_WIDTH_PX;
  const twoRows = bandWidth !== null && bandWidth < TWO_ROW_BAND_WIDTH_PX;
  const onLayout = React.useCallback(
    (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width;
      setBandWidth((current) => (current === width ? current : width));
      atmosphereBoundary?.onLayout(event);
    },
    [atmosphereBoundary],
  );
  const hidden = usePaneMainBodyPresentation().presented === false;
  const onHiddenChange = atmosphereBoundary?.onHiddenChange;
  React.useEffect(() => onHiddenChange?.(hidden), [hidden, onHiddenChange]);
  const renderTab = React.useCallback(
    (page: ProjectShellPage): SegmentedTab<string> => ({
        id: page.id,
        label: page.title,
        icon: (
          <Icon
            name={page.icon}
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
        disabled: page.disabledReason !== null,
        ...(page.disabledReason ? { unavailableReason: page.disabledReasonCode ? page.disabledReason
          : resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: page.disabledReason }).body } : {}),
        ...(page.count ? { count: page.count } : page.id === 'changes' && (props.changeCount ?? 0) > 0
          ? { count: String(props.changeCount) } : {}),
      }),
    [theme.colors.text.secondary, props.changeCount],
  );
  const tabs = React.useMemo(() => props.pages.map(renderTab), [props.pages, renderTab]);
  const overflowTabs = React.useMemo(() => props.overflowPages?.map(renderTab), [props.overflowPages, renderTab]);
  const testID = props.testID ?? 'project-shell-header';
  const pointer = useHoverCapablePrimaryPointer();
  // One + and one ⋯: the shown page's primary takes the +, and New session joins its ⋯ rows here.
  const pageActionsKey = props.pageActionsKey ?? null;
  useClaimedStackHeaderActions({ claimKey: pageActionsKey, drawsMenuRows: true });
  const pageMenuRows = useLentHeaderMenuRows({ claimKey: pageActionsKey });
  const pagePrimary = useLentHeaderPrimary({ claimKey: pageActionsKey });
  const pageOwnsPrimary = pagePrimary !== null;
  const [pagePrimaryMenuOpen, setPagePrimaryMenuOpen] = React.useState(false);
  const onNewSession = props.onNewSession;
  const onOpenLook = props.onOpenLook ?? null;
  const onCustomizeTabs = props.onCustomizeTabs;
  // Identity comes first: in twoRows, tier-3 Look folds into ⋯ before Publish collapses and before the name truncates.
  const foldLookIntoMenu = twoRows && onOpenLook !== null;
  const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => {
    const newSession: readonly PageHeaderMenuAction[] = pageOwnsPrimary && onNewSession
      ? [{ id: 'newSession', title: t('projects.open.newSession'), testID: `${testID}.menu.newSession`, onSelect: onNewSession }] : [];
    const personalisation: PageHeaderMenuAction[] = [];
    if (foldLookIntoMenu && onOpenLook) {
      personalisation.push({
        id: 'look',
        title: t('settingsAppearance.glassControls.look'),
        testID: `${testID}.menu.look`,
        category: 'customize',
        onSelect: onOpenLook,
      });
    }
    if (onCustomizeTabs && !props.menuActions.some((action) => action.id === 'customize-project-tabs')) {
      personalisation.push({
        id: 'customize-project-tabs',
        title: t('navigationPlacement.customize'),
        testID: `${testID}.customize`,
        category: 'customize',
        onSelect: onCustomizeTabs,
      });
    }
    if (pageMenuRows === null && newSession.length === 0 && personalisation.length === 0) return props.menuActions;
    return orderProjectHeaderMenuActions(
      [...(pageMenuRows ?? []), ...newSession, ...props.menuActions],
      personalisation,
    );
  }, [foldLookIntoMenu, onCustomizeTabs, onNewSession, onOpenLook, pageMenuRows, pageOwnsPrimary, props.menuActions, testID]);
  const binding = React.useMemo(() => {
    const placement = props.placement;
    if (!placement) return null;
    const ordered = resolveNavigationPlacements(placement.items, placement.preferences).ordered;
    const tabIds = new Set(props.pages.map(page => page.id));
    // An opened More page joins the bar through SegmentedTabBar's existing selected-tab promotion.
    if (props.overflowPages?.some(page => page.id === props.activePage)) tabIds.add(props.activePage);
    const items = ordered.filter(item => tabIds.has(item.id));
    const ids = items.map(item => item.id);
    return buildPlacementReorderBinding({ scope: placement.scope, dragSurfaceId: 'projectTabBar.header', axis: 'horizontal',
      items, moveIdsOf: () => ids, orderedIds: ordered.map(item => item.id),
      preferences: placement.preferences, address: 'projectTabBar', onChange: placement.onChange });
  }, [props.placement, props.pages, props.overflowPages, props.activePage]);
  const wrapTab = React.useCallback((id: string, tab: React.ReactElement) => (
    <EntityFlatReorderRow id={id}>{() => tab}</EntityFlatReorderRow>
  ), []);
  const menuAnchorRef = React.useRef<unknown>(null);
  // DropdownMenu may deliver its selection after dismissal; retain the chosen tab beside its anchor.
  const menuPageRef = React.useRef<string | null>(null);
  const [menuPageId, setMenuPageId] = React.useState<string | null>(null);
  const openTabMenu = React.useCallback((id: string, anchor: React.ElementRef<typeof Pressable> | null) => {
    menuAnchorRef.current = anchor;
    menuPageRef.current = id;
    setMenuPageId(id);
  }, []);
  const closeTabMenu = React.useCallback((open: boolean) => { if (!open) setMenuPageId(null); }, []);
  const menuPage = props.placement?.items.find(item => item.id === menuPageId);
  const menu = menuPage && props.placement ? buildNavigationPlacementMenu({ item: menuPage,
    preferences: props.placement.preferences, onChange: props.placement.onChange, onCustomize: props.onCustomizeTabs }) : null;
  const selectTabMenu = React.useCallback((id: string) => {
    const placement = props.placement;
    const item = placement?.items.find(item => item.id === menuPageRef.current);
    setMenuPageId(null);
    if (placement && item) return buildNavigationPlacementMenu({ item, preferences: placement.preferences,
      onChange: placement.onChange, onCustomize: props.onCustomizeTabs }).onSelect(id);
  }, [props.placement, props.onCustomizeTabs]);

  const identityNode = (
    <ProjectNameIdentity
      projectName={props.projectName}
      testID={testID}
    />
  );
  const chipNode = props.checkout ? (
    <ProjectCheckoutChip
      checkout={props.checkout}
      compact={compact}
      testID={`${testID}.checkout`}
    />
  ) : null;
  const pageTabBar = (
    <SegmentedTabBar
      presentation={overArt ? 'segmented' : 'plain'}
      glassTrack={overArt}
      // Page tabs keep their names on the track too: a segmented bar whose tabs all carry a glyph
      // would otherwise draw glyphs alone, whatever the room.
      iconPlacement="leading"
      segmentSizing="content"
      overflow={{ label: t('common.more'), testID: `${testID}.pages.more`, items: overflowTabs, orderedIds: props.orderedPageIds,
        actions: props.onCustomizeTabs ? [{ id: 'customize', label: t('navigationPlacement.customizeTabs'),
          icon: <Icon name="sliders-horizontal" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
          testID: `${testID}.pages.more.customize`, onPress: props.onCustomizeTabs }] : undefined }}
      tabs={tabs}
      activeTabId={props.activePage}
      onSelectTab={props.onSelectPage}
      accessibilityLabel={t('projects.pages.label')}
      testIDPrefix={`${testID}.pages`}
      wrapTab={binding && pointer ? wrapTab : undefined}
      onTabContextMenu={props.placement ? openTabMenu : undefined}
    />
  );
  const pageTabs = environmentNavigation || (props.pages.length === 0 && (props.overflowPages?.length ?? 0) === 0) ? null : <>
    {/* Tabs are dragged with a hovering pointer only (`wrapTab`); a touch-first screen reorders through Customize
        tabs, so it gets no reorder list, whose in-strip Organize could move nothing and broke the header's row. */}
    {binding && pointer ? <EntityFlatReorderList binding={binding} axis="horizontal" testID={`${testID}.pages.reorder`}>{pageTabBar}</EntityFlatReorderList> : pageTabBar}
    {menu && menuPage ? <ContextMenu testID={`${testID}.pages.menu`} anchorRef={menuAnchorRef} open={menuPageId !== null}
      onOpenChange={closeTabMenu} items={menu.items} onSelect={selectTabMenu} separateCategories
      popoverAccessibilityLabel={menuPage.menuTitle ?? menuPage.title}
      header={<Text style={{ padding: theme.space.s12, color: theme.colors.text.secondary }}>{menuPage.menuTitle ?? menuPage.title}</Text>} /> : null}
  </>;
  const publishButtonPresent = props.publish?.onPublish != null && props.publish.liveAddress === null;
  // The header's one +: New session, or the shown page's own primary (D11), drawn the same way.
  // While Publish is the lead bordered action, New session yields to the quiet ghost form at full width
  // and icon form in the compact band.
  const renderAdd = (title: string, addTestID: string, onPress: () => void) => compact ? (
    <IconButton
      testID={addTestID}
      iconName="plus"
      variant="plain"
      accessibilityLabel={title}
      tooltip={title}
      interactiveTargetGapPx={ACTIONS_GAP_PX}
      onPress={onPress}
    />
  ) : (
    <RoundButton
      testID={addTestID}
      size="small"
      display={publishButtonPresent ? 'ghost' : 'secondary'}
      title={title}
      leading={<Icon name="plus" size={ICON_SIZE.xs} color={publishButtonPresent ? theme.colors.text.secondary : theme.colors.text.primary} />}
      onPress={onPress}
    />
  );
  const renderPublish = () => {
    const publish = props.publish;
    if (!publish) return null;
    if (publish.liveAddress) {
      return (
        <ProjectLiveAddressChip
          liveAddress={publish.liveAddress}
          onPublish={publish.onPublish}
          compact={compact}
          testID={`${testID}.liveAddress`}
        />
      );
    }
    if (!publish.onPublish) return null;
    const label = t('newApp.publish');
    return twoRows ? (
      <IconButton
        testID={`${testID}.publish`}
        iconName="rocket-launch"
        variant="plain"
        accessibilityLabel={label}
        tooltip={label}
        interactiveTargetGapPx={ACTIONS_GAP_PX}
        onPress={publish.onPublish}
      />
    ) : (
      <RoundButton
        testID={`${testID}.publish`}
        size="small"
        display="secondary"
        title={label}
        leading={<Icon name="rocket-launch" size={ICON_SIZE.xs} color={theme.colors.text.primary} />}
        onPress={publish.onPublish}
      />
    );
  };
  // Over atmosphere art the actions read through the same floating glass as the page tabs' track, never straight over
  // the planet's dots or the picture. The surface stays mounted with no coat while the art is away, and its padding is
  // cancelled by its margin, so nothing moves when the art arrives.
  const actionsNode = (
    <GlassSurface surfaceGroup="floating" noCoat={!overArt} style={[styles.actions, styles.actionsTrack]}>
      {foldLookIntoMenu ? null : props.look}
      {renderPublish()}
      {pagePrimary?.menu !== undefined ? (
        <DropdownMenu
          testID={`${testID}.pagePrimary.menu`}
          open={pagePrimaryMenuOpen}
          onOpenChange={setPagePrimaryMenuOpen}
          allowEmptySelection
          items={pagePrimary.menu.map((row) => ({ id: row.id, title: row.title, testID: row.testID, ...(row.disabled ? { disabled: true } : {}) }))}
          onSelect={(id) => {
            setPagePrimaryMenuOpen(false);
            pagePrimary.menu?.find((row) => row.id === id)?.onSelect();
          }}
          // The header's own menu look, as its ⋯ (PageHeaderMenu): a slim list sized to its rows, not to the +.
          placement="bottom"
          popoverAnchorAlign="end"
          variant="slim"
          matchTriggerWidth={false}
          maxWidthCap={280}
          popoverPortalWebTarget="body"
          trigger={({ toggle }) => renderAdd(pagePrimary.title, `${testID}.pagePrimary`, toggle)}
        />
      ) : pagePrimary !== null ? renderAdd(pagePrimary.title, `${testID}.pagePrimary`, pagePrimary.onPress)
        : props.onNewSession ? renderAdd(t('projects.open.newSession'), `${testID}.newSession`, props.onNewSession) : null}
      {menuActions.length > 0 ? (
        <PageHeaderMenu actions={menuActions} testID={`${testID}.menu`} interactiveTargetGapPx={ACTIONS_GAP_PX} />
      ) : null}
      {/* "Hide project": the main column's own header holds it (lab ade-shell HB). */}
      <PaneMainHideButton testID={`${testID}.hideMain`} interactiveTargetGapPx={ACTIONS_GAP_PX} />
    </GlassSurface>
  );

  return (
    <View
      testID={testID}
      ref={atmosphereBoundary?.ref}
      onLayout={onLayout}
      style={[
        styles.band,
        twoRows ? styles.bandTwoRows : null,
        maxWidthStyle,
        { minHeight: height, borderBottomColor: theme.colors.border.subtle },
        pictureRoom ? styles.bandOverPicture : null,
      ]}
    >
      {twoRows ? (
        <>
          <View style={styles.bandRow}>
            <View style={styles.identityTwoRows}>{identityNode}</View>
            {chipNode}
            <View style={styles.grow} />
            {actionsNode}
          </View>
          {pageTabs ? <View style={styles.pagesRow}>{pageTabs}</View> : null}
        </>
      ) : (
        <>
          {identityNode}
          {chipNode}
          <View style={styles.tabs}>{pageTabs}</View>
          {actionsNode}
        </>
      )}
    </View>
  );
});

/**
 * The Project's identity (folder glyph + level-one name): reveals the full name through the shared anchored
 * tooltip on hover or keyboard focus only when the name is truncated at the header's identity cap (N6).
 */
const ProjectNameIdentity = React.memo(function ProjectNameIdentity(
  props: Readonly<{
    projectName: string;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const anchorRef = React.useRef<View | null>(null);
  const textRef = React.useRef<unknown>(null);
  const [truncated, setTruncated] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [focusVisible, setFocusVisible] = React.useState(false);

  const checkOverflow = React.useCallback((candidate?: unknown): boolean => {
    const nodes = [textRef.current, candidate];
    for (const node of nodes) {
      if (
        node
        && typeof node === 'object'
        && 'scrollWidth' in node
        && 'clientWidth' in node
        && typeof (node as { scrollWidth?: unknown }).scrollWidth === 'number'
        && typeof (node as { clientWidth?: unknown }).clientWidth === 'number'
      ) {
        const { scrollWidth, clientWidth } = node as { scrollWidth: number; clientWidth: number };
        return scrollWidth > clientWidth + 1;
      }
    }
    return false;
  }, []);

  const syncTruncation = React.useCallback((candidate?: unknown) => {
    const next = checkOverflow(candidate);
    setTruncated((current) => (current === next ? current : next));
    return next;
  }, [checkOverflow]);

  const onHoverIn = React.useCallback((event?: { currentTarget?: unknown }) => {
    syncTruncation(event?.currentTarget);
    setHovered(true);
  }, [syncTruncation]);
  const onHoverOut = React.useCallback(() => setHovered(false), []);
  const onFocus = React.useCallback((event?: { currentTarget?: unknown; target?: unknown }) => {
    syncTruncation(event?.currentTarget);
    setFocused(true);
    setFocusVisible(isHappierFocusVisible(event?.target));
  }, [syncTruncation]);
  const onBlur = React.useCallback(() => {
    setFocused(false);
    setFocusVisible(false);
  }, []);

  return (
    <Pressable
      ref={anchorRef}
      testID={`${props.testID}.identity`}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      onFocus={onFocus}
      onBlur={onBlur}
      // Explicitly exclude untruncated names from web Tab order (RNW Pressable otherwise defaults tabIndex to 0).
      tabIndex={truncated ? 0 : -1}
      focusable={truncated}
      style={[
        styles.identity,
        HAPPIER_FOCUS_RING_DELEGATED_STYLE,
        happierFocusRingStyle({
          visible: truncated && focusVisible,
          color: theme.colors.border.focus,
        }),
      ]}
    >
      <Icon
        name="folder"
        size={ICON_SIZE.sm}
        color={theme.colors.text.secondary}
      />
      <Text
        ref={textRef as never}
        onLayout={() => { syncTruncation(); }}
        numberOfLines={1}
        style={[styles.name, { color: theme.colors.text.primary }]}
        // The project's name is its page's level-one heading.
        accessibilityRole="header"
        aria-level={1}
      >
        {props.projectName}
      </Text>
      {truncated && (hovered || focused) ? (
        <DeferredAnchoredTooltip
          anchorRef={anchorRef}
          hovered={hovered}
          focused={focused}
          activationKey={`${hovered}:${focused}:${props.projectName}`}
          label={props.projectName}
          testID={`${props.testID}.name.tooltip`}
        />
      ) : null}
    </Pressable>
  );
});

/**
 * The checkout chip: which machine and branch the whole page follows, and the exact choices behind it.
 * A phone draws it on its head line (`ProjectPhoneHead`).
 */
export const ProjectCheckoutChip = React.memo(function ProjectCheckoutChip(
  props: Readonly<{
    checkout: ProjectShellCheckout;
    compact: boolean;
    /** On a dedicated phone row, let the chip use the row width instead of the desktop 320px cap. */
    fullWidth?: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  // The chip rests on its containing material: over glass it is the glass's field tint (owner 11-11 #11/#12);
  // hover and the open menu only add a step of ink.
  const paintColor = useHappierMaterialColorResolver();
  const [open, setOpen] = React.useState(false);
  const [focusVisible, setFocusVisible] = React.useState(false);
  // Stable for the menu's grouping memo.
  const categoryTitles = React.useMemo(checkoutPlaceCategoryTitles, []);
  const branch = props.checkout.branch;
  const keepRemoteIdentity = props.checkout.isRemoteWorkspace === true;
  const label = branch
    ? t('projects.checkouts.chipLabel', {
        machine: props.checkout.machineName,
        branch,
      })
    : props.checkout.machineName;
  // The same-name suffix: it goes before the name is shortened (the chip must name its Machine).
  const machineHint = props.checkout.machineNameParts.hint;
  const machineTail = machineHint ? `\u00A0· ${machineHint}` : '';
  const hideMachine = props.compact && Boolean(branch) && !keepRemoteIdentity;
  return (
    <DropdownMenu
      testID={`${props.testID}.menu`}
      triggerWrapperStyle={props.fullWidth ? styles.chipFullWidthWrapper : styles.chipWrapper}
      open={open}
      onOpenChange={setOpen}
      items={props.checkout.choices}
      selectedId={
        props.checkout.choices.find((choice) => choice.checked)?.id ?? null
      }
      onSelect={(id) => {
        setOpen(false);
        props.checkout.onSelect(id);
      }}
      placement="bottom"
      matchTriggerWidth={false}
      categoryTitles={categoryTitles}
      trigger={({ toggle }) => (
        <Pressable
          testID={props.testID}
          onPress={toggle}
          onFocus={(event) =>
            setFocusVisible(isHappierFocusVisible(event?.target))
          }
          onBlur={() => setFocusVisible(false)}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ expanded: open }}
          style={({
            pressed,
            hovered,
          }: {
            pressed: boolean;
            hovered?: boolean;
          }) => [
            styles.chip,
            props.compact && !keepRemoteIdentity ? styles.chipCompact : null,
            props.fullWidth ? styles.chipFullWidth : null,
            HAPPIER_FOCUS_RING_DELEGATED_STYLE,
            {
              borderColor: theme.colors.border.default,
              backgroundColor:
                open || hovered || pressed
                  ? theme.colors.surface.selectedFocused
                  : paintColor(theme.colors.surface.base),
            },
            happierFocusRingStyle({
              visible: focusVisible,
              color: theme.colors.border.focus,
            }),
          ]}
        >
          {hideMachine ? null : (
            <>
              <Icon
                name={props.checkout.machineIcon}
                size={ICON_SIZE.xs}
                color={theme.colors.text.secondary}
              />
              {keepRemoteIdentity ? (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.chipText,
                    styles.chipRemoteIdentity,
                    {
                      color: branch
                        ? theme.colors.text.secondary
                        : theme.colors.text.primary,
                    },
                  ]}
                >
                  {`${props.checkout.machineNameParts.name}${machineTail}`}
                </Text>
              ) : (
                /* Name and suffix share one clipped line that wraps: short of room the whole suffix
                   moves to the hidden second line, and only then does the name itself ellipsize. */
                <View style={styles.chipMachine}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.chipText,
                      // Without a branch the machine is the chip's whole name.
                      {
                        color: branch
                          ? theme.colors.text.secondary
                          : theme.colors.text.primary,
                      },
                    ]}
                  >
                    {props.checkout.machineNameParts.name}
                  </Text>
                  {machineTail ? (
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.chipText,
                        styles.chipHint,
                        { color: branch ? theme.colors.text.secondary : theme.colors.text.primary },
                      ]}
                    >
                      {machineTail}
                    </Text>
                  ) : null}
                </View>
              )}
            </>
          )}
          {!branch ? null : (
            <Icon
              name="git-branch"
              size={ICON_SIZE.xs}
              color={theme.colors.text.secondary}
            />
          )}
          {branch ? (
            <Text
              numberOfLines={1}
              style={[
                styles.chipText,
                styles.chipBranch,
                keepRemoteIdentity ? styles.chipBranchRemote : null,
                { color: theme.colors.text.primary },
              ]}
            >
              {branch}
            </Text>
          ) : null}
          <Icon
            name="caret-down"
            size={12}
            color={theme.colors.text.tertiary}
          />
        </Pressable>
      )}
    />
  );
});

/**
 * The authoritative Production live-address chip (Plan 60 P60-R7): replaces Publish once Production is serving
 * and keeps Open, Copy address, Deployments, and Deploy an app… reachable from its menu.
 */
const ProjectLiveAddressChip = React.memo(function ProjectLiveAddressChip(
  props: Readonly<{
    liveAddress: ProjectShellHeaderLiveAddress;
    onPublish: (() => void) | null;
    compact: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const paintColor = useHappierMaterialColorResolver();
  const [open, setOpen] = React.useState(false);
  const [focusVisible, setFocusVisible] = React.useState(false);
  const items = React.useMemo((): DropdownMenuItem[] => {
    const glyph = (name: IconName) => (
      <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    );
    return [
      { id: 'open', title: t('common.open'), testID: `${props.testID}.menu.open`, icon: glyph('arrow-square-out') },
      { id: 'copy', title: t('localServices.pane.copyAddress'), testID: `${props.testID}.menu.copy`, icon: glyph('copy') },
      { id: 'deployments', title: t('projects.pages.deployments'), testID: `${props.testID}.menu.deployments`, icon: glyph('sliders-horizontal') },
      ...(props.onPublish ? [{ id: 'publish', title: t('newApp.menuTitle'), testID: `${props.testID}.menu.publish`, icon: glyph('rocket-launch') }] : []),
    ];
  }, [props.onPublish, props.testID, theme.colors.text.secondary]);
  const onSelect = React.useCallback((id: string) => {
    setOpen(false);
    if (id === 'open') props.liveAddress.onOpen();
    else if (id === 'copy') props.liveAddress.onCopy();
    else if (id === 'deployments') props.liveAddress.onOpenDeployments();
    else if (id === 'publish') props.onPublish?.();
  }, [props.liveAddress, props.onPublish]);

  return (
    <DropdownMenu
      testID={`${props.testID}.menu`}
      open={open}
      onOpenChange={setOpen}
      allowEmptySelection
      items={items}
      onSelect={onSelect}
      placement="bottom"
      popoverAnchorAlign="end"
      variant="slim"
      matchTriggerWidth={false}
      maxWidthCap={280}
      popoverPortalWebTarget="body"
      trigger={({ toggle }) => (
        <Pressable
          testID={props.testID}
          onPress={toggle}
          onFocus={(event) => setFocusVisible(isHappierFocusVisible(event?.target))}
          onBlur={() => setFocusVisible(false)}
          accessibilityRole="button"
          accessibilityLabel={props.liveAddress.displayAddress}
          accessibilityState={{ expanded: open }}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.chip,
            styles.liveAddressChip,
            props.compact ? styles.liveAddressChipCompact : null,
            HAPPIER_FOCUS_RING_DELEGATED_STYLE,
            {
              borderColor: theme.colors.border.default,
              backgroundColor:
                open || hovered || pressed
                  ? theme.colors.surface.selectedFocused
                  : paintColor(theme.colors.surface.base),
            },
            happierFocusRingStyle({
              visible: focusVisible,
              color: theme.colors.border.focus,
            }),
          ]}
        >
          <Icon
            name="globe"
            size={ICON_SIZE.xs}
            color={theme.colors.state.success.foreground ?? theme.colors.text.secondary}
          />
          <Text
            numberOfLines={1}
            style={[styles.chipText, styles.liveAddressText, { color: theme.colors.text.primary }]}
          >
            {props.liveAddress.displayAddress}
          </Text>
          <Icon name="caret-down" size={12} color={theme.colors.text.tertiary} />
        </Pressable>
      )}
    />
  );
});

/** The room a picture band opens above the header (lab `at2-project-pageH`). */
const PICTURE_BAND_TOP_INSET_PX = 128;

const styles = StyleSheet.create(() => ({
  band: {
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: HEADER_BAND_HORIZONTAL_PADDING_PX,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minWidth: 0,
  },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: 220,
    borderRadius: HAPPIER_SEGMENTED_METRICS.plain.radiusPx,
  },
  // Beside a very long name the place still has room to read.
  identityTwoRows: { flexDirection: 'row', flexShrink: 1, minWidth: 0, maxWidth: '40%' },
  name: {
    ...Typography.default('semiBold'),
    fontSize: HEADER_BAND_TITLE_TEXT.fontSize,
    flexShrink: 1,
  },
  tabs: { flex: 1, minWidth: 0, marginLeft: 4 },
  // Over a picture the band keeps the lab's proportion (about 220 px at 1440, lab at2-project-pageH):
  // the picture opens above the header, so the title and tabs sit at the band's foot on its dissolve
  // instead of the picture shrinking to a coloured stripe behind them.
  bandOverPicture: { paddingTop: PICTURE_BAND_TOP_INSET_PX },
  // Two rows: the identity row, then the page tabs on the band's own edges.
  bandTwoRows: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0,
    paddingVertical: 4,
  },
  bandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    minHeight: 44,
  },
  pagesRow: { flexDirection: 'row', minWidth: 0, paddingBottom: 4 },
  grow: { flex: 1 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: ACTIONS_GAP_PX,
    flexShrink: 0,
  },
  actionsTrack: {
    borderRadius: HAPPIER_SEGMENTED_METRICS.trackRadiusPx.default,
    padding: HAPPIER_SEGMENTED_METRICS.trackPaddingPx,
    margin: -HAPPIER_SEGMENTED_METRICS.trackPaddingPx,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height:
      HAPPIER_SEGMENTED_METRICS.plain.paddingVerticalPx * 2 +
      HAPPIER_SEGMENTED_METRICS.plain.labelSlotPx,
    paddingHorizontal: 9,
    borderRadius: HAPPIER_SEGMENTED_METRICS.plain.radiusPx,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: 320,
  },
  // A compact band gives its room to the page tabs first: a long branch ellipsizes before a tab moves
  // behind More (lab `p-overview` FIT keeps five labelled tabs beside a branch-only chip).
  chipCompact: { maxWidth: 180 },
  liveAddressChip: { maxWidth: 220 },
  liveAddressChipCompact: { maxWidth: 140 },
  liveAddressText: { ...Typography.default('semiBold') },
  // The name keeps its room; a long place gives way first.
  chipWrapper: { flexShrink: 1000, minWidth: 0 },
  chipFullWidth: { maxWidth: '100%' },
  chipFullWidthWrapper: {
    maxWidth: '100%',
    flexShrink: 1,
    minWidth: 0,
  },
  chipText: {
    ...Typography.default(),
    fontSize: HAPPIER_SEGMENTED_METRICS.plain.labelFontSizePx,
    flexShrink: 1,
  },
  chipRemoteIdentity: {
    flexShrink: 1,
    minWidth: 0,
  },
  chipBranch: { ...Typography.default('semiBold') },
  chipBranchRemote: {
    flexShrink: 0,
    maxWidth: 112,
  },
  chipHint: { flexShrink: 0 },
  chipMachine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    alignContent: 'flex-start',
    height: HAPPIER_SEGMENTED_METRICS.plain.labelSlotPx,
    overflow: 'hidden',
    flexShrink: 1,
    minWidth: 0,
  },
}));
