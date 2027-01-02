import * as React from 'react';
import { useAtmosphereBackdrop } from '@/components/atmosphere/atmosphereBackdrop';
import { useLaunchCurtainHold, useLaunchCurtainState, useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { Platform, useWindowDimensions, View, type ScrollView } from 'react-native';
import { useGlyphFieldTap } from '@/components/atmosphere/glyph/useHomeGlyphField';

import { HomeWhereLine } from '@/components/homes/journeys/label/HomeWhereLine';
import { useReturningGreeting } from '@/components/onboarding/preAuth/useReturningGreeting';
import { useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { isUsageQueryWidget, readStandaloneUsageWidgetClauses, UsageWidgetBatchProvider } from '@/components/settings/usage/widgets/usageWidgetBatch';
import { useSessionGettingStartedGuidanceBaseModel } from '@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PhonePageBackLine, usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { NavigationLargeTitleProvider } from '@/components/ui/layout/navigationTitleChrome';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { GlassEnvironmentHold } from '@/components/ui/glass/glassRuntimeEnvironment';
import { ItemList } from '@/components/ui/lists/ItemList';
import { HomeHubFrame } from './HomeHubFrame';
import { HomeHubLoading } from './HomeHubLoading';
import { PhoneTabNavRowLine, usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { useWidgetFrameStyle } from '@/components/widgets/frame/useWidgetFrameStyle';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { createNearViewportTracker, createExactWidgetViewportTracker, type NearViewportTracker } from '@/components/widgets/nearViewport';
import { resolveWidgetInstanceTitle, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useWidgetFrameRename } from '@/components/widgets/frame/useWidgetFrameRename';
import { useWidgetFrameValuesEntries } from '@/components/widgets/frame/widgetFrameBodyActions';
import { useWidgetInputsEditor } from '@/components/widgets/surface/useWidgetInputsEditor';
import { useWidgetInstanceNetworkEditor } from '@/components/widgets/surface/useWidgetInstanceNetworkEditor';
import { useWidgetDefinitionFlows } from '@/components/widgets/definitions/useWidgetDefinitionFlows';
import { runWidgetSetupCommand, widgetGroupSurfaceContext, widgetProvidedContext, type WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import { resolveWidgetSizeChoicesV1, type WidgetInputBindingsV1, type WidgetLayoutGroupV1, type WidgetLayoutItemV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { WidgetGroupFrame } from '@/components/widgets/group/WidgetGroupFrame';
import { readWidgetGroupTitle } from '@/components/widgets/group/widgetGroupTitle';
import { WidgetGroupMenuButton } from '@/components/widgets/group/WidgetGroupMenuButton';
import { WidgetGroupBar } from '@/components/widgets/group/WidgetGroupBar';
import { buildWidgetGroupMembershipActions, describeWidgetGroup, resolveWidgetGroupChildSizeLimit, resolveWidgetGroupNamesAmong, WIDGET_GROUP_ICON, type WidgetGroupOperations } from '@/components/widgets/group/widgetGroupMenu';
import { useWidgetCarriedIdentity } from '@/components/widgets/surface/widgetCarriedIdentity';
import { useWidgetGroupHeaderReading, type WidgetGroupHeaderReading } from '@/components/widgets/group/widgetGroupInputs';
import { useWidgetGroupCardSource, type WidgetGroupInputReadings } from '@/components/widgets/group/widgetGroupFollowedInputs';
import { resolveWidgetGroupCells } from '@happier-dev/plugin-ui/components';
import { resolveWidgetGroupColumns } from '@happier-dev/plugin-ui/presentation';
import { resolveWidgetCardPointerDestination, resolveWidgetGroupPointerDestination, widgetGroupDropTarget, widgetLayoutCardDropTarget, widgetLayoutEndDropTarget, widgetLayoutSiblingIds } from '@/components/widgets/group/widgetGroupDropTarget';
import { HomeWidgetAddPopoverEntry } from '@/components/widgets/add/HomeWidgetAddPopoverEntry';
import { useWidgetGroupMenu } from '@/components/widgets/group/useWidgetGroupMenu';
import { WidgetGroupChildInputRepairContext } from '@/components/widgets/group/WidgetGroupChildInputRepairContext';
import { WidgetGroupDropFeedback } from '@/components/widgets/group/WidgetGroupDropFeedback';
import { WidgetGroupMembershipArrivalView, useWidgetGroupMembershipArrivals } from '@/components/widgets/group/widgetGroupMembershipArrival';
import { useHomeWidgetGroupOperations } from './layout/useHomeWidgetGroupOperations';

import { HubCustomizeButton } from './header/HubCustomizeButton';
import { EmptySlot } from '@/components/ui/empty/EmptySlot';
import { VoiceBriefButton } from '@/components/voice/brief/VoiceBriefButton';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useVoiceBriefHomeRequest } from '@/components/voice/brief/useVoiceBriefHomeRequest';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useIsTablet } from '@/utils/platform/responsive';
import { HubStatusLine } from './header/HubStatusLine';
import { useHomeGreeting } from './header/homeGreeting';
import { findHomeHubBuiltinSection } from './homeHubSections';
import { homeChildTitle, homeHubSectionTitle } from './homeHubSectionTitles';
import { HOME_HUB_ATTENTION_SECTION_ID, HOME_HUB_COMPOSER_SECTION_ID, HOME_HUB_SETUP_SECTION_ID, HomeHubReadingColumn, HomeHubSectionList, resolveHomeHubCardPresentation, resolveHomeHubFirstRunLeadId } from './HomeHubSectionList';
import { WidgetMachineAddRecoveryContext } from '@/components/widgets/surface/WidgetMachineNotice';
import type { HubComposerSuggestionsPresentation } from './composer/HubComposerSection';
import { HomeJoiningMachineWatch } from './composer/HomeJoiningMachinePlacement';
import { WidgetRemovalFocusProvider } from '@/components/widgets/widgetRemovalFocus';
import { HubWidgetSection } from './HubWidgetSection';
import { HomeBotFaces } from './HomeBotFaces';
import { readHomeHubCardSizeV1, type HomeHubSection } from './layout/homeHubLayout';
import { HubSectionMenu } from './layout/HubSectionMenu';
import { useHomeHubLayout, type HomeHubLayout } from './layout/useHomeHubLayout';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { WorkspaceLocalChromeContext } from '@/components/appShell/workspace/WorkspaceRouteHostingContext';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useIsFocused, useIsPresented } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { SessionSurfaceEntityDragHandle, SessionSurfaceEntityFeedback, SessionSurfaceEntityTargetFeedback, useSessionSurfaceCarriedStyle, useSessionSurfaceEntityDrag, useSessionSurfaceGeometryRefresh, type SessionSurfaceEntityBinding } from '@/components/sessions/board/SessionSurfaceEntityDrag';
import { useWidgetMovementAdmission } from '@/components/widgets/surface/useWidgetMovementAdmission';
import { widgetEntitySourceRef, widgetMovementRefused } from '@/sync/ops/actions/widgetEntityMovement';
import { t, usePreferredLanguage } from '@/text';
import { useUnistyles } from 'react-native-unistyles';
import { useAtmosphere } from '@/components/atmosphere/useAtmosphere';
import { atmosphereStageStore, useAtmospherePictureShown, useAtmosphereSending, useAtmosphereSendDissolving } from '@/components/atmosphere/atmosphereStage';
import { HomePlanet, homePlanetFootFade, useHomePlanetGeometry } from '@/components/atmosphere/HomePlanet';
import { isHomeArrivalMotionPending, isHomeArrivalSettled, moveHomeArrival, presentReadyHome, retargetHomeArrival, settleHomeMachineArrival, subscribeHomeArrival, useHomeArrivalPhase, useHomeMachineArrival, type HomeMachineArrival, type HomePlanetPlace } from './homeArrival';
import { useHomeGlyphArrival } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { StepMotionLayer } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { usePersonalHomeBootstrapCovered } from '@/components/personalHome/bootstrap/PersonalHomeBootstrapGate';
import { HomeBotMoons } from './HomeBotMoons';
import { homePlanetDrawnHeight, type HomePane } from '@/components/atmosphere/homePlanetPlacement';
import { planetGlyphLayer } from '@happier-dev/brand/glyph-scene';
import { useHomeLoadingMoment, type HomeMomentReport } from '@/components/atmosphere/moments/homeLoadingMoment';
import { useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { AtmosphereTopChips } from '@/components/atmosphere/AtmosphereCreditChip';
import { isAtmosphereMomentOn } from '@/components/atmosphere/atmosphereMoments';
import { HomeIdleResettle } from '@/components/atmosphere/HomeIdleResettle';
import { HomeHero, useHomeHeroFrame } from './HomeHero';
import { HomeCompletedBots } from './HomeCompletedBots';
import { HomeWaitingDates } from './HomeWaitingDates';
import { LookChip, type LookTarget } from '@/components/atmosphere/look/LookChip';
import { subscribeHomeCustomizeRequest } from './header/homeCustomizeRequest';
import { resolveHomeMomentTarget } from './homeMomentTarget';
import { useHomeHubGuidanceKind } from './useHomeHubGuidanceKind';

const HomeCustomizeBar = retryableLazy(async () => ({
    default: (await import('./header/HomeCustomizeBar')).HomeCustomizeBar,
}));

const VoiceBriefBlock = retryableLazy(async () => ({
    default: (await import('@/components/voice/brief/VoiceBrief')).VoiceBriefBlock,
}));

// The Home on the status line: its name, and where it lives while nothing is running (J1).
const renderHomeLine = (detail: 'full' | 'name') => <HomeWhereLine detail={detail} separated />;


/** Look on Home edits the Account's Home atmosphere. */
const HOME_LOOK_TARGET: LookTarget = Object.freeze({ surface: 'home' });

/** Home has no Session of its own: a Session input there is chosen, never borrowed from the page. */
const HOME_CONTEXT: WidgetSurfaceContext = Object.freeze({});
const isWorkspaceInputPending = (workspace: WorkspaceNavigationContextValue | null) => workspace?.inputPending === true;
const isWorkspaceRootHome = (workspace: WorkspaceNavigationContextValue | null) => workspace?.active === true && workspace.launchPathname === '/';

type SlotProps = Readonly<{
    index: number;
    layout: HomeHubLayout;
    topLevelIds: readonly string[];
    onCustomize: () => void;
    placeholder: string;
    composerSuggestions: HubComposerSuggestionsPresentation;
    machineStopped: boolean;
    noSessionsYet: boolean;
    tracker: NearViewportTracker;
    homeSurface: WidgetSurfaceRefV1 | null;
    widgetDrag: Pick<SessionSurfaceEntityBinding, 'scope' | 'isCurrent' | 'admitWidgetMovement'> | null;
    /** Customize is open: a lone grouped widget keeps its half beside an empty slot. */
    customizing: boolean;
    /** Move handles show only while Home is being customized; in view mode a widget's ⋯ is its frame's to show (WidgetFrame). */
    showGrips: boolean;
    groupOperations: WidgetGroupOperations;
    /** Resolved once per visible layout for O(1) child title and group ordinal lookups. */
    childTitle: (instanceId: string) => string;
    groupNames: ReadonlyMap<string, string>;
    /** The carried widget's current placement on its own surface, for a group's width admission. */
    movementSourceItem: WidgetLayoutItemV1 | undefined;
}>;

type HubGroupSection = Extract<HomeHubSection<WidgetCandidate>, { kind: 'group' }>;
type HubWidgetSectionModel = Extract<HomeHubSection<WidgetCandidate>, { kind: 'widget' }>;

/** A widget inside a group: where it sits there, and whether its cell has room for the full follow phrase. */
type HubGroupChildPlacement = Readonly<{ group: HubGroupSection; index: number; wide: boolean; labels: WidgetGroupInputReadings; header: WidgetGroupHeaderReading }>;

/**
 * One home section with its hover-revealed "⋯" menu. Memoized on stable props, so a hub render
 * (the layout arriving, Customize opening) leaves every other section, and each widget, untouched.
 */
const HubSectionSlot = React.memo(function HubSectionSlot(props: SlotProps & Readonly<{
    section: HomeHubSection<WidgetCandidate>;
    ownsRow?: boolean;
    inRowOfThree?: boolean;
    leads?: boolean;
}>) {
    const section = props.section;
    if (section.kind === 'widget') return <HubWidgetSlot {...props} section={section} />;
    if (section.kind === 'group') return <HubGroupSlot {...props} section={section} />;
    return <HubBuiltinSlot {...props} section={section} />;
});

function HubBuiltinSlot(props: SlotProps & Readonly<{
    section: Extract<HomeHubSection<WidgetCandidate>, { kind: 'builtin' }>;
    ownsRow?: boolean;
    inRowOfThree?: boolean;
    leads?: boolean;
}>) {
    const hover = useRowActionHoverHost();
    const definition = findHomeHubBuiltinSection(props.section.id);
    const frameStyle = useWidgetFrameStyle('home', props.section.frameStyle);
    // A built-in card presents at its declared size where it landed, through the rule widgets use (owner 24(2)).
    const size = readHomeHubCardSizeV1(props.section);
    const ownsRow = props.ownsRow === true, inRowOfThree = props.inRowOfThree === true, leads = props.leads === true;
    const widgetPresentation = React.useMemo(() => size
        ? resolveHomeHubCardPresentation(size, { ownsRow, inRowOfThree, leads }) : undefined, [size, ownsRow, inRowOfThree, leads]);
    if (!definition) return null;
    const menu = (
        <HubSectionMenu
            section={props.section}
            index={props.index}
            layout={props.layout}
            hovered={hover.isHovered}
            onCustomize={props.onCustomize}
        />
    );
    return (
        <View testID={`home-hub.section.${props.section.id}`} style={definition.card ? styles.card : undefined} {...hover.hoverProps}>
            {definition.render({ menu, placeholder: props.placeholder, frameStyle, viewport: props.tracker, composerSuggestions: props.composerSuggestions,
                machineStopped: props.machineStopped,
                noSessionsYet: props.noSessionsYet,
                ...(widgetPresentation ? { widgetPresentation } : {}) })}
        </View>
    );
}

function describeContainer(
    items: readonly WidgetLayoutItemV1[],
    groupId: string | undefined,
    childTitle: (instanceId: string) => string,
    groupNames: ReadonlyMap<string, string>,
): string {
    if (!groupId) return t('common.home');
    const resolved = groupNames.get(groupId);
    if (resolved !== undefined) return resolved;
    const group = items.find((item): item is WidgetLayoutGroupV1 => item.kind === 'group' && item.id === groupId);
    return group ? describeWidgetGroup(group, childTitle) : t('common.home');
}

/** A Home card's drop target: the line above or below it, in its group when it is grouped. */
function homeCardTarget(input: Readonly<{ surface: WidgetSurfaceRefV1; items: readonly WidgetLayoutItemV1[]; itemId: string; title: string;
    topLevelIds: readonly string[];
    groupId: string | undefined; sourceItem: WidgetLayoutItemV1 | undefined; childTitle: (instanceId: string) => string;
    groupNames: ReadonlyMap<string, string> }>): Pick<SessionSurfaceEntityBinding, 'target' | 'pointerDestination' | 'getWidgetAreaTarget'> {
    return {
        target: widgetLayoutCardDropTarget({ surface: input.surface, items: input.items, itemId: input.itemId, title: input.title,
            topLevelIds: input.topLevelIds,
            // The chooser heads a card's places with the container they are in: its group, or Home.
            groupId: input.groupId, sourceItem: input.sourceItem,
            groupLabel: describeContainer(input.items, input.groupId, input.childTitle, input.groupNames),
            describeGroup: group => describeWidgetGroup(group, input.childTitle) }),
        pointerDestination: (bounds, pointer) => resolveWidgetCardPointerDestination(input.itemId, input.groupId, bounds, pointer),
        getWidgetAreaTarget: () => ({ surface: input.surface, groupId: input.groupId ?? null, itemId: input.itemId,
            itemIds: widgetLayoutSiblingIds(input.items, input.groupId, input.topLevelIds) }),
    };
}

/**
 * One widget group on Home (lab widget-groups wgpres): the group frame with its widgets packed
 * inside. A titled group carries its ⋯; an untitled one has no header and its options live in
 * Customize. The group is also a drop target: a widget dropped on it goes in, through the shared
 * entity owner's admission (width fit, no nesting).
 */
function HubGroupSlot(props: SlotProps & Readonly<{ section: HubGroupSection }>) {
    const phone = !useIsTablet();
    const { section, layout, childTitle, groupNames } = props;
    const group = section.group;
    const testID = `home-hub.section.${section.id}`;
    const name = groupNames.get(group.id) ?? describeWidgetGroup(group, childTitle);
    const candidates = React.useMemo(() => section.children.map(child => child.widget ?? null), [section.children]);
    const cells = React.useMemo(() => resolveWidgetGroupCells('home', section.children.map(child => ({ id: child.id, size: child.size }))),
        [section.children]);
    const columns = resolveWidgetGroupColumns(group.width, phone);
    const menu = useWidgetGroupMenu({
        group, childTitle, candidates, scope: props.homeSurface, context: HOME_CONTEXT,
        operations: props.groupOperations, showWidth: true, geometry: { phone, columns },
        rename: title => layout.rename(group.id, title),
        setInputs: bindings => runWidgetSetupCommand(() => layout.setGroupInputs(group.id, bindings), t('widgetAdd.saveFailed')), testID,
    });
    const labels = menu.readings;
    // The whole group lifts by its grip (or, with a fine pointer, by its frame) and is a drop target:
    // into it, or beside it at its top or bottom edge (lab wgdnd B).
    const homeSurface = props.homeSurface;
    const carried = useWidgetCarriedIdentity({ kind: 'group', mark: WIDGET_GROUP_ICON, childCount: group.children.length });
    const drop = useSessionSurfaceEntityDrag(props.widgetDrag && homeSurface ? {
        ...props.widgetDrag, title: name, ...carried,
        getItem: () => layout.items.some(item => item.kind === 'group' && item.id === group.id)
            ? { kind: 'widget-layout-group', scope: props.widgetDrag!.scope, ref: { surface: homeSurface, instanceId: group.id } } : null,
        getWidgetAreaTarget: () => ({ surface: homeSurface, groupId: null, itemId: group.id, itemIds: widgetLayoutSiblingIds(layout.items, undefined, props.topLevelIds) }),
        pointerDestination: (bounds, pointer) => resolveWidgetGroupPointerDestination(group.id, bounds, pointer),
        target: widgetGroupDropTarget({ surface: homeSurface, items: layout.items, topLevelIds: props.topLevelIds, group, name, surfaceLabel: t('common.home'), sourceItem: props.movementSourceItem,
            describeGroup: entry => describeWidgetGroup(entry, childTitle) }),
    } : null);
    const carriedStyle = useSessionSurfaceCarriedStyle(drop);
    // "add one" in a group's empty slot opens Add aimed at this group (lab wgvar 6).
    const slotAnchorRef = React.useRef<View | null>(null);
    const [slotAddOpen, setSlotAddOpen] = React.useState(false);
    const openSlotAdd = React.useCallback(() => setSlotAddOpen(true), []);
    const closeSlotAdd = React.useCallback(() => setSlotAddOpen(false), []);
    const grip = props.widgetDrag && props.showGrips ? <SessionSurfaceEntityDragHandle drag={drop} title={name} testID={`${testID}.move`} /> : null;
    const title = props.customizing ? null : menu.renameField ?? readWidgetGroupTitle(group) ?? null;
    const header = useWidgetGroupHeaderReading(title !== null, group.context, labels);
    const renderChild = React.useCallback((instanceId: string, placement: Readonly<{ wide: boolean }>) => {
        const index = section.children.findIndex(child => child.id === instanceId);
        const child = section.children[index];
        if (!child) return null;
        return <HubWidgetSlot {...props} section={child} index={index} parent={{ group: section, index, wide: placement.wide, labels, header }} />;
    }, [header, labels, props, section]);
    return (
        <View style={styles.card}>
            <WidgetGroupChildInputRepairContext.Provider value={menu.childRepair}>
            <WidgetGroupFrame
                testID={testID}
                group={group}
                placement="home"
                cells={cells}
                columns={columns}
                customizing={props.customizing}
                // Customizing: the bar stands in the header's place (grip, name field, width, ⋯), for titled and untitled groups alike.
                {...(props.customizing ? { bar: <WidgetGroupBar input={menu.menuInput} serverId={props.homeSurface?.serverId} onRename={menu.commitName} anchorRef={menu.anchorRef} grip={grip} testID={`${testID}.bar`} /> } : {})}
                onAddToGroup={openSlotAdd}
                addAnchorRef={slotAnchorRef}
                title={title}
                source={header?.source}
                menu={props.customizing ? null : <WidgetGroupMenuButton input={menu.menuInput} anchorRef={menu.anchorRef} testID={`${testID}.menu`} />}
                accessibilityLabel={t('widgetFrame.groupA11y', { name })}
                renderChild={renderChild}
                dropRef={drop.ref}
                carriedStyle={carriedStyle}
                onDropLayout={drop.onLayout}
                dropFeedback={homeSurface ? <WidgetGroupDropFeedback drag={drop} group={group} surface={homeSurface} testID={`${testID}.drop`} /> : null}
            />
            </WidgetGroupChildInputRepairContext.Provider>
            {menu.overlays}
            {slotAddOpen ? <HomeWidgetAddPopoverEntry anchorRef={slotAnchorRef} onRequestClose={closeSlotAdd} group={group} testID={`${testID}.slotAdd`} /> : null}
        </View>
    );
}

function HubWidgetSlot(props: SlotProps & Readonly<{
    section: HubWidgetSectionModel;
    parent?: HubGroupChildPlacement;
    /** Alone in its row: the card presents at its full-row size. */
    ownsRow?: boolean;
    /** In the row of three smalls: the card presents at its column's regular height. */
    inRowOfThree?: boolean;
    /** Leads Home's cards on its own row (no machine yet, 58d AF1). */
    leads?: boolean;
}>) {
    const frameStyle = useWidgetFrameStyle('home', props.section.frameStyle);
    const testID = `home-hub.section.${props.section.id}`;
    const { instance, widget } = props.section;
    const { setInputs, rename, setNetwork } = props.layout;
    const localChrome = React.useContext(WorkspaceLocalChromeContext);
    const account = useActiveServerAccountScope(undefined, localChrome === null && !props.layout.preview);
    const scope = React.useMemo<WidgetSurfaceRefV1 | null>(() => (
        account ? { serverId: account.serverId, accountId: account.accountId, owner: { kind: 'home' } } : null
    ), [account]);
    // Edit inputs… and the card's repair line: this copy only, through the Home layout owner.
    const saveInputs = React.useCallback((bindings: WidgetInputBindingsV1, paths?: string[]) => (
        runWidgetSetupCommand(() => setInputs(instance.id, bindings, paths), t('widgetAdd.saveFailed'))
    ), [instance.id, setInputs]);
    // Inside a group with inputs, following the group is one of this copy's choices.
    const groupContext = props.parent?.group.group.context;
    const groupLabels = props.parent?.labels;
    const context = React.useMemo(() => widgetGroupSurfaceContext(HOME_CONTEXT, groupContext, groupLabels), [groupContext, groupLabels]);
    const edit = useWidgetInputsEditor({ instance, candidate: widget, scope, context, audience: 'personal', setInputs: saveInputs, patchInputs: true, testID });
    const followed = useWidgetGroupCardSource(instance, widget, HOME_CONTEXT, scope?.owner, groupContext, groupLabels, props.parent?.header);
    const { items } = props.layout;
    const { topLevelIds, groupOperations, widgetDrag, homeSurface, movementSourceItem, childTitle, groupNames } = props;
    const { id, size } = props.section;
    // Group destinations walk the whole layout and fit each group: the menu asks for them only when it opens.
    const groupActions = React.useCallback(() => buildWidgetGroupMembershipActions({ instanceId: id, size, items,
        topLevelIds, childTitle, operations: groupOperations }), [id, size, items, topLevelIds, childTitle, groupOperations]);
    const parent = props.parent;
    const group = parent?.group;
    const groupIndex = parent?.index;
    const sizeLimit = React.useMemo(() => group ? resolveWidgetGroupChildSizeLimit({ group: group.group, groupName: homeHubSectionTitle(group),
        surface: 'home', sizes: resolveWidgetSizeChoicesV1('home', widget?.sizeDeclaration).sizes }) : undefined, [group, widget?.sizeDeclaration]);
    const inGroup = React.useMemo(() => group && groupIndex !== undefined ? { index: groupIndex, count: group.children.length,
        onMove: (delta: -1 | 1) => groupOperations.move(id, groupIndex + delta, group.id) } : undefined, [group, groupIndex, groupOperations, id]);
    const followSource = React.useMemo(() => followed
        ? { value: followed.value, wide: parent?.wide ?? true, groupNamesValue: followed.namedInHeader } : undefined, [followed, parent?.wide]);
    const title = resolveWidgetInstanceTitle(instance, widget);
    const groupId = group?.id;
    const entityDrag = React.useMemo<SessionSurfaceEntityBinding | undefined>(() => widgetDrag && homeSurface ? {
        ...widgetDrag,
        ...homeCardTarget({ surface: homeSurface, items, itemId: id, topLevelIds, title, groupId, sourceItem: movementSourceItem, childTitle, groupNames }),
        title,
        getItem: () => items.some(item => item.kind === 'widget' ? item.instance.id === id
            : item.children.some(child => child.instance.id === id)) ? { kind: 'home-section', scope: widgetDrag.scope, sectionId: id } : null,
    } : undefined, [widgetDrag, homeSurface, items, id, topLevelIds, title, groupId, movementSourceItem, childTitle, groupNames]);
    // An HTML copy's guest frame reaches only what its network choice allows (the Board's panel).
    const network = useWidgetInstanceNetworkEditor({ instance, candidate: widget, scope, anchorRef: edit.anchorRef, testID,
        setNetwork: value => runWidgetSetupCommand(() => setNetwork(instance.id, value), t('sessionBoard.item.network.failed')) });
    // About this widget (lab dagent G2) for a copy of one of the Account's own widgets.
    const definition = useWidgetDefinitionFlows({ instance, size: props.section.size, scope, providedContext: widgetProvidedContext(context), anchorRef: edit.anchorRef, editInputs: edit.editInputs, testID });
    // Rename stays optional (lab dbind N1): an empty name, or the widget's own, goes back to it.
    const renaming = useWidgetFrameRename({
        title,
        testID,
        serverId: scope?.serverId,
        onRename: (next) => {
            const displayName = next.length > 0 && next !== widget?.title ? next : undefined;
            if (displayName !== instance.displayName) return rename(instance.id, displayName);
        },
    });
    // A chart's "Show all" is a line of this menu, as on every other widget area, never one inside the card's held height.
    const values = useWidgetFrameValuesEntries();
    // "Open <plugin>" is the card's footer; the menu keeps Edit inputs, Rename, width, hide, move and Customize.
    const menu = React.useMemo(() => (
        <HubSectionMenu
            section={props.section}
            index={props.index}
            layout={props.layout}
            onCustomize={props.onCustomize}
            anchorRef={edit.anchorRef}
            {...(edit.editInputs ? { editInputs: edit.editInputs } : {})}
            {...(renaming.begin ? { onRename: renaming.begin } : {})}
            {...(network.onNetwork ? { onNetwork: network.onNetwork } : {})}
            {...(definition.about ? { onAbout: definition.about } : {})}
            {...(definition.addTo ? { onAddTo: definition.addTo } : {})}
            {...(inGroup ? { inGroup } : {})}
            valuesActions={values.actions}
            groupActions={groupActions}
            {...(sizeLimit ? { sizeLimit } : {})}
        />
    ), [values.actions, props.section, props.index, props.layout, props.onCustomize, edit.anchorRef, edit.editInputs, renaming.begin,
        network.onNetwork, definition.about, definition.addTo, inGroup, groupActions, sizeLimit]);
    return (
        <>
            <HubWidgetSection
                testID={testID}
                widget={props.section.widget}
                instance={props.section.instance}
                size={props.section.size}
                ownsRow={props.ownsRow === true}
                inRowOfThree={props.inRowOfThree === true}
                leads={props.leads === true}
                menu={menu}
                lendValues={values.lend}
                accessory={edit.headerChoice}
                frameStyle={frameStyle}
                tracker={props.tracker}
                titleEditor={renaming.field}
                grouped={parent !== undefined}
                showGrip={props.showGrips}
                preview={props.layout.preview}
                groupBindings={groupContext}
                {...(followSource ? { followSource } : {})}
                {...(edit.onRepairInputs ? { onRepairInputs: edit.onRepairInputs } : {})}
                {...(entityDrag ? { entityDrag } : {})}
            />
            {edit.popover}
            {definition.panel}
            {network.panel}
        </>
    );
}

/** The id the new-row target answers the indicator owner with: it is no card, so the whole slot outlines. */
const NEW_ROW_TARGET_ID = 'home-hub.new-row';
/** The aim at the slot while carrying a card: two touch rows, grown below the drawn slot, never drawn. */
const NEW_ROW_AIM_MIN_HEIGHT_PX = 2 * PAGE_ROW_TOUCH_MIN_HEIGHT_PX;

/**
 * The one "new row" target that ends Home while it is customized (lab wgmenu E): a widget or a whole
 * group dropped here goes to the end of Home, out of any group, through `widgets.item.move`.
 */
function HomeNewRowTarget(props: Readonly<{
    widgetDrag: NonNullable<SlotProps['widgetDrag']>;
    surface: WidgetSurfaceRefV1;
    layout: HomeHubLayout;
    topLevelIds: readonly string[];
    sourceItem: WidgetLayoutItemV1 | undefined;
}>) {
    const { surface, layout } = props;
    const drop = useSessionSurfaceEntityDrag({
        ...props.widgetDrag, title: t('homeIndex.newRow'), getItem: () => null, aimMinHeightPx: NEW_ROW_AIM_MIN_HEIGHT_PX,
        getWidgetAreaTarget: () => ({ surface, groupId: null, itemId: NEW_ROW_TARGET_ID, itemIds: [] }),
        target: widgetLayoutEndDropTarget({ surface, items: layout.items, topLevelIds: props.topLevelIds, sourceItem: props.sourceItem,
            verb: t('homeIndex.newRowVerb'), label: t('homeIndex.newRowVerb'), groupLabel: t('common.home') }),
    });
    return (
        <ItemGroup surface="none">
            <View ref={drop.ref} collapsable={false} onLayout={drop.onLayout}>
                <EmptySlot testID="home-hub.new-row" icon="plus" label={t('homeIndex.newRow')} />
                <SessionSurfaceEntityTargetFeedback drag={drop} testID="home-hub.new-row.drop" />
            </View>
        </ItemGroup>
    );
}

/**
 * The app home (the main pane when no session is open, and the page the phone's logo opens): a
 * greeting with one line about the present and Customize, then the Account's sections in its
 * chosen order. It composes the hub section owners the Settings Overview also uses. With no machine yet, or
 * none running before a first Session, Home stays itself: its cards and Get set up carry the next step (58d AF1).
 */
export const HomeHub = React.memo(function HomeHub({ launchPathname }: Readonly<{ launchPathname?: string }>) {
    const presented = useLayoutPresentationActive();
    const focused = useIsFocused();
    const pending = useHomeMachineArrival();
    const visible = presented && focused;
    const observed = React.useRef<HomeMachineArrival | null>(null);
    React.useEffect(() => {
        if (visible) observed.current = pending;
        else if (observed.current) {
            settleHomeMachineArrival(observed.current);
            observed.current = null;
        }
    }, [pending, visible]);
    // The destination owner already hides parked Home. Suspend its Effects and
    // subscriptions too, retaining the composer, customization and scroll state.
    return <React.Activity mode={presented ? 'visible' : 'hidden'}>
        {visible && pending ? <HomeJoiningMachineWatch pending={pending} /> : null}
        <HomeHubContent launchPathname={launchPathname} joining={visible && pending !== null} />
    </React.Activity>;
});

const HomeHubContent = React.memo(function HomeHubContent({ launchPathname, joining }: Readonly<{ launchPathname?: string; joining: boolean }>) {
    const observedGuidance = useSessionGettingStartedGuidanceBaseModel();
    const homeUnavailable = useActiveHomeUnavailable();
    const columnSaysHome = useAppShellColumn().columnVisible;
    // Coming from Welcome, Home is ready with its own layout: it never waits for Machine facts, and guidance that
    // arrives later fills the page in instead of taking it away again.
    const arriving = useHomeArrivalPhase(phase => phase !== 'none');
    const guidanceKind = useHomeHubGuidanceKind(observedGuidance.kind, homeUnavailable);
    const [aheadOfGuidance, setAheadOfGuidance] = React.useState(arriving);
    if (arriving && !aheadOfGuidance) setAheadOfGuidance(true);
    if (!arriving && aheadOfGuidance && guidanceKind !== 'loading') setAheadOfGuidance(false);
    const hubLeads = (aheadOfGuidance || joining) && guidanceKind === 'loading';
    const guidance = { ...observedGuidance, kind: hubLeads ? 'connect_machine' as const : guidanceKind };
    const greeting = useReturningGreeting();
    const title = useHomeGreeting();
    const localChrome = React.useContext(WorkspaceLocalChromeContext);
    const prepainting = localChrome !== null;
    const layout = useHomeHubLayout(prepainting);
    const [usageClauses] = React.useState(readStandaloneUsageWidgetClauses);
    const usageWidgetIds = React.useMemo(() => layout.sections
        .flatMap(section => section.hidden || section.kind === 'builtin' ? [] : section.kind === 'group' ? section.children : [section])
        .filter(section => !section.hidden && section.widget && section.instance.definition.kind === 'builtin' && isUsageQueryWidget(section.instance.definition.id))
        .map(section => section.instance.id), [layout.sections]);
    // Reading order of the drawn cards' menus: focus follows it when a card is removed.
    const menuOrder = React.useMemo(() => layout.hasSnapshot ? layout.sections.filter(section => !section.hidden)
        .flatMap(section => section.kind === 'group' ? [section.id, ...section.children.map(child => child.id)] : [section.id]) : null, [layout.hasSnapshot, layout.sections]);
    const customizeRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const topLevelIds = layout.order;
    const [customizeOpen, setCustomizeOpen] = React.useState(false);
    // The Look chip stands over the art or in the header, as the background decides; its panel outlives that move.
    const [lookOpen, setLookOpen] = React.useState(false);
    // Brief me (lab voice-moments B0/B1): the greeting turns into the brief, in place, while open.
    const [briefOpen, setBriefOpen] = React.useState(false);
    const phone = !useIsTablet();
    // Home as the phone's Sessions tab on a first run draws the tab shell's line itself.
    const phoneTabShell = usePhoneTabNavRow() !== null;
    // Pushed on a phone (no native bar), Home's way back is on its own head line, as on every page that hides the
    // header: it scrolls away with the head instead of floating over the cards (owner 1111). Null on wider hosts.
    const phoneBack = usePhoneDestinationBack('home-back');
    const listRef = React.useRef<ScrollView>(null);
    const contentRef = React.useRef<View>(null);
    const customizeBarRef = React.useRef<View>(null);
    const [customizeBarDrawn, setCustomizeBarDrawn] = React.useState(false);
    const openCustomize = React.useCallback(() => setCustomizeOpen(true), []);
    // Widget bodies can load declarations and start plugin execution. Their frames keep their
    // place until the measured scroll viewport reaches them. Each card subscribes on its own.
    const initialViewportHeight = useWindowDimensions().height;
    const [tracker] = React.useState(() => createNearViewportTracker({
        quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
        initialViewportHeight,
        readContentNode: () => contentRef.current ?? listRef.current?.getInnerViewNode(),
    }));
    const widgetViewport = React.useMemo(() => createExactWidgetViewportTracker(tracker), [tracker]);
    React.useEffect(() => { tracker.invalidateLayout(); }, [tracker, layout.sections]);
    // Planet and moons use the measured window to pause when they scroll out of view.
    const [visibleWindow] = React.useState(() => createNearViewportTracker({
        quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
        initialViewportHeight,
        overscan: false,
    }));
    const accountScope = useActiveServerAccountScope();
    const focused = useIsFocused();
    const presented = useLayoutPresentationActive();
    const closeCustomize = React.useCallback(() => {
        setCustomizeOpen(false);
        setCustomizeBarDrawn(false);
    }, []);
    const routePresented = useIsPresented();
    const rootHome = useOptionalWorkspaceNavigation(isWorkspaceRootHome);
    const presentingVerifiedLayout = Platform.OS === 'web' && rootHome && layout.hasSnapshot;
    const hasLocalLayout = layout.preview && layout.hasSnapshot;
    const home = useActiveServerSnapshot();
    const accountId = localChrome?.profileId ?? (accountScope?.serverId === home.serverId ? accountScope.accountId : null);
    const frameKey = accountId ? JSON.stringify([home.serverId, home.serverUrl, home.generation, accountId]) : null;
    const paintedWarmFrame = React.useRef<string | null>(null);
    // The verified Artifact can arrive before live Sessions guidance. Keep the
    // already measured Home frame in that interval, with input still pending.
    const guidancePending = guidance.kind === 'loading';
    const retainWarmFrame = layout.hasSnapshot && guidancePending && frameKey !== null && paintedWarmFrame.current === frameKey;
    React.useLayoutEffect(() => {
        if (hasLocalLayout) paintedWarmFrame.current = frameKey;
        else if (!retainWarmFrame) paintedWarmFrame.current = null;
    }, [frameKey, hasLocalLayout, retainWarmFrame]);
    const warmFrame = hasLocalLayout || retainWarmFrame;
    const workspacePending = useOptionalWorkspaceNavigation(isWorkspaceInputPending);
    const layoutPending = workspacePending || prepainting || layout.preview || retainWarmFrame;
    // Settings › Appearance asks Home to open its own Customize.
    React.useEffect(() => layoutPending ? undefined : subscribeHomeCustomizeRequest(openCustomize), [layoutPending, openCustomize]);
    const waitsForGuidance = guidancePending && !warmFrame && !presentingVerifiedLayout;
    const hubShown = !waitsForGuidance;
    useCurrentUiContextLocalCommands(!layoutPending && focused && accountScope && hubShown ? [{
        key: `${accountScope.serverId}:${accountScope.accountId}:home-customize`,
        title: `${t(customizeOpen ? 'common.done' : 'homeIndex.customize')}: ${t('common.home')}`,
        invoke: customizeOpen ? closeCustomize : openCustomize,
    }] : []);
    // Home's atmosphere (plan R-1/R-2): any source but None gives Home its hero on berthd's seam.
    const { theme } = useUnistyles();
    const atmosphere = useAtmosphere('home');
    // While the brief is open the greeting turns into the brief, in place (lab B1): the hero steps back so
    // the greeting heads the brief instead of a full-height stage pushing it, or why it is silent, below the fold.
    const heroActive = atmosphere.source !== 'none' && !briefOpen;
    const backdrop = useAtmosphereBackdrop(atmosphere);
    const heroFrame = useHomeHeroFrame({ active: heroActive, focused, phone, backdrop });
    const fieldHost = heroFrame.paneRef;
    const { tap: fieldTap, onTouchEnd: onFieldTap } = useGlyphFieldTap(fieldHost);
    const sending = useAtmosphereSending() && atmosphere.moments.send !== false;
    const dissolving = useAtmosphereSendDissolving() && atmosphere.moments.send !== false;
    const pictureShown = useAtmospherePictureShown();
    // The planet stays drawn until a picture that replaces it is on screen, then hands over.
    const planetSource = atmosphere.source === 'planet';
    const [planetDrawn, setPlanetDrawn] = React.useState(planetSource);
    if (planetSource && !planetDrawn) setPlanetDrawn(true);
    // Loading hands off to the same planet Home draws on a cold start.
    const homeTheme = theme.dark ? 'dark' as const : 'light' as const;
    const [hubPane, setHubPane] = React.useState<HomePane>({ width: 0, height: 0 });
    const onHubLayout = React.useCallback((event: { nativeEvent: { layout: { width: number; height: number } } }) => {
        const { width, height } = event.nativeEvent.layout;
        setHubPane(current => current.width === width && current.height === height ? current : { width, height });
    }, []);
    const planetLook = { pane: heroFrame.pane, ...atmosphere.planet,
        theme: homeTheme, phone, hero: heroFrame.hero };
    const planetGeometry = useHomePlanetGeometry(planetLook);
    const planetFade = homePlanetFootFade(planetLook);
    const { from: planetFadeFrom, to: planetFadeTo } = planetFade ?? {};
    const { intensity: planetIntensity, digits: planetDigits } = atmosphere.planet;
    const planetPane = React.useMemo(() => ({ width: heroFrame.pane.width,
        height: homePlanetDrawnHeight(heroFrame.pane.height, planetFadeTo !== undefined
            ? { to: planetFadeTo } : undefined) }), [heroFrame.pane.height, heroFrame.pane.width, planetFadeTo]);
    const homeLoading = waitsForGuidance || (!layout.hasSnapshot && layout.status === 'loading');
    const layoutRecovery = !homeLoading && !layout.hasSnapshot;
    const homeCovered = usePersonalHomeBootstrapCovered();
    const [homePlanetDrawn, setHomePlanetDrawn] = React.useState(false);
    const onHomePlanetDrawn = React.useCallback(() => setHomePlanetDrawn(true), []);
    // The still boot mark covers startup. Home draws its live planet once the curtain has finished fading.
    const launchCurtain = useLaunchCurtainState() !== 'gone';
    // Only the acknowledged Account layout can place the composer in the hero.
    // The Customize bar stands under the hero, which fills the first screen: opening Customize brings the bar to the top
    // once it and the hero have their place, so the page says what it turned into.
    const pageTopInset = useChromeSafeAreaInsets().top;
    const customizeTopPx = theme.space.s16 + (phoneTabShell ? 0 : pageTopInset);
    const heroDrawn = !heroActive || heroFrame.hero !== null;
    const revealsCustomizeBar = customizeBarDrawn && heroDrawn;
    const placeCustomizeBar = React.useEffectEvent(() => {
        const content = contentRef.current;
        if (!content) return;
        customizeBarRef.current?.measureLayout(content, (_x, y) => listRef.current?.scrollTo({
            y: heroActive ? Math.max(0, y - customizeTopPx) : 0, animated: !atmosphere.reducedMotion,
        }));
    });
    React.useEffect(() => { if (revealsCustomizeBar) placeCustomizeBar(); }, [revealsCustomizeBar]);
    const heroComposer = heroActive && layout.sections.find(section => !section.hidden)?.id === HOME_HUB_COMPOSER_SECTION_ID;
    // Home's planet in the window: where the one on Welcome is going. The move starts once the hero is measured there.
    const arrivalPlanet = React.useRef<HomePlanetPlace | null>(null);
    const heroRect = heroFrame.rect;
    arrivalPlanet.current = heroActive && planetSource && planetGeometry && heroRect
        ? { geometry: planetGeometry, x: heroRect.x, y: heroRect.y } : null;
    React.useLayoutEffect(() => retargetHomeArrival(arrivalPlanet.current), [heroRect, planetGeometry]);
    const heroPlaced = !heroActive || (heroFrame.hero !== null && (!heroComposer || heroFrame.hero.composerTop !== null)
        && (!planetSource || launchCurtain || homePlanetDrawn));
    const firstArrival = useHomeGlyphArrival();
    const arrivalMotionPending = React.useSyncExternalStore(subscribeHomeArrival, isHomeArrivalMotionPending, isHomeArrivalMotionPending);
    const arrivalPresented = focused && presented && !homeCovered;
    const readyForArrival = !layoutPending && arrivalPresented && !arrivalMotionPending && firstArrival === null && !homeUnavailable && !homeLoading
        && layout.hasSnapshot && (!arriving || heroPlaced);
    // A Home that cannot be reached, or cannot open its layout, says so on its own page with Retry.
    const arrivalStopped = arriving && arrivalPresented && (homeUnavailable || layoutRecovery);
    React.useEffect(() => { if (arrivalStopped) moveHomeArrival(null); }, [arrivalStopped]);
    const present = React.useCallback(() => presentReadyHome(arrivalPlanet.current), []);
    React.useLayoutEffect(() => {
        if (!readyForArrival) return;
        if (Platform.OS !== 'web') return present();
        let withdraw: (() => void) | undefined;
        // The compact tour sheet blurs Home immediately. Let Home paint after
        // the outgoing layer clears, including after the Still crossfade.
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => { withdraw = present(); });
        });
        return () => {
            cancelAnimationFrame(frame);
            withdraw?.();
        };
    }, [present, readyForArrival]);
    const momentTarget = React.useMemo(() => resolveHomeMomentTarget({
        guidanceKind: guidance.kind, heroActive, planetSource, pane: planetPane,
        layer: planetGeometry ? planetGlyphLayer({ geometry: planetGeometry, intensity: planetIntensity, digits: planetDigits, soft: phone,
            fade: planetFadeFrom !== undefined && planetFadeTo !== undefined ? { from: planetFadeFrom, to: planetFadeTo } : undefined }) : null,
    }), [guidance.kind, heroActive, phone, planetDigits, planetFadeFrom, planetFadeTo, planetGeometry, planetIntensity, planetPane, planetSource]);
    // The presented Home releases the curtain when it has a usable frame or a visible Retry.
    const homeArrived = React.useSyncExternalStore(subscribeHomeArrival, isHomeArrivalSettled, isHomeArrivalSettled);
    const belowHeroTop = heroFrame.hero?.nextTop;
    const readBelowHeroVisible = React.useCallback(() => belowHeroTop != null
        && belowHeroTop < (visibleWindow.getVisibleWindow()?.bottom ?? heroFrame.pane.height),
        [belowHeroTop, heroFrame.pane.height, visibleWindow]);
    const belowHeroVisible = React.useSyncExternalStore(visibleWindow.subscribeVisibleWindow, readBelowHeroVisible, readBelowHeroVisible);
    const [belowHeroSectionsAdmitted, setBelowHeroSectionsAdmitted] = React.useState(false);
    // The first frame can see these sections on a tall pane. Once shown, keep their state through
    // layout and focus changes, as for the rest of Home.
    const showBelowHeroSections = belowHeroSectionsAdmitted || Platform.OS !== 'web' || !heroComposer
        || belowHeroVisible || homeArrived || homeUnavailable || customizeOpen || briefOpen;
    React.useLayoutEffect(() => {
        if (hubShown && layout.hasSnapshot && showBelowHeroSections) setBelowHeroSectionsAdmitted(true);
    }, [hubShown, layout.hasSnapshot, showBelowHeroSections]);
    const launchBodyReady = homeUnavailable || layoutRecovery || homeArrived || warmFrame;
    useLaunchCurtainHold(arrivalPresented && !arriving && !launchBodyReady);
    useMarkLaunchDestinationBodyMounted(focused && presented && (homeCovered || arriving || launchBodyReady), launchPathname);
    const homeReport = React.useMemo<HomeMomentReport>(() => ({
        waiting: homeLoading, target: layoutRecovery ? { kind: 'none' } : momentTarget, drawn: homePlanetDrawn,
    }), [homeLoading, homePlanetDrawn, layoutRecovery, momentTarget]);
    const loadingMoment = useHomeLoadingMoment({
        waiting: homeLoading && isAtmosphereMomentOn(atmosphere.moments, 'loading'), start: 'mount', abort: homeUnavailable || layoutRecovery || firstArrival !== null || arriving || launchCurtain, paused: false,
        reducedMotion: atmosphere.reducedMotion, theme: homeTheme, pane: hubPane,
        home: homeReport, cover: <ItemList testID="home-hub.loading-cover">{null}</ItemList>,
    });
    // Home's menus and its Add surface float inside this column, never over the sidebar or the title bar.
    // Parked Home's glass sleeps through the backing of the tabs shown in its place.
    const framed = (content: React.ReactNode) => (
        <GlassEnvironmentHold presented={presented} carriesAtmosphere={heroActive && heroFrame.hero !== null}>
            {/* Web keeps the outgoing step until Home can paint usable content or its Retry. */}
            <StepMotionLayer layerKey="home" active={Platform.OS === 'web'
                ? arrivalPresented && (!homeLoading || homeUnavailable)
                : focused && !homeCovered} retainContent warmOnMount={false} style={styles.pane}>
                <HomeHubFrame focused={focused} style={styles.pane} onLayout={onHubLayout} loadingLayer={loadingMoment.layer}>
                    {content}
                </HomeHubFrame>
            </StepMotionLayer>
        </GlassEnvironmentHold>
    );
    useVoiceBriefHomeRequest({
        available: !layoutPending && focused && hubShown,
        // Keep the greeting and its current Inbox preview visible while the brief loads.
        onOpen: () => {
            // The brief opens under the greeting (lab B1); bring the head of the page into view, as Customize does.
            listRef.current?.scrollTo({ y: 0, animated: false });
            React.startTransition(() => setBriefOpen(true));
        },
    });
    const surface = React.useMemo(() => accountScope && !layoutPending
        ? { ...accountScope, owner: { kind: 'home' as const } } : null, [accountScope, layoutPending]);
    const movement = useWidgetMovementAdmission(focused ? surface : null, layout.sections);
    const groupOperations = useHomeWidgetGroupOperations(layout);
    const arrivals = useWidgetGroupMembershipArrivals(layout.items);
    const admitWidgetMovement = movement.admit;
    const widgetDrag = React.useMemo(() => accountScope && focused && layout.status === 'ready' && !layoutPending && hubShown ? {
            scope: accountScope, admitWidgetMovement,
            isCurrent: () => { const current = getActiveServerAccountScope(); return current?.serverId === accountScope.serverId && current.accountId === accountScope.accountId; },
        } : null, [accountScope, focused, layout.status, layoutPending, hubShown, admitWidgetMovement]);
    const homeDrop = useSessionSurfaceEntityDrag(widgetDrag && surface ? { ...widgetDrag, title: t('common.home'), getItem: () => null,
        target: { acceptedKinds: ['session-board-item', 'companion-item', 'home-section', 'work-board-widget', 'widget-area-instance', 'widget-layout-group'],
            listDestinations: () => [{ destination: { index: 0 }, label: t('widgetFrame.moveIntoGroupNamed', { group: t('common.home') }), group: t('common.home') }],
            resolve: ({ item }) => {
                const ref = widgetEntitySourceRef(item);
                if (!ref) return widgetMovementRefused('unsupported_widget_surface');
                return { status: 'allowed', effect: { actionId: 'widgets.item.move', input: { ref, to: { surface, index: 0 } },
                    preview: { glyph: 'move', verb: t('sessionBoard.item.moveTargetView', { title: t('common.home') }), target: t('common.home') } } };
            },
            execute: async () => ({ status: 'refused', reason: { code: 'invalid_parameters', message: t('entityDragDrop.reasons.generic') } }),
        },
    } : null);
    useSessionSurfaceGeometryRefresh(homeDrop.refresh);
    const homeListRef = React.useCallback((node: ScrollView | null) => { listRef.current = node; homeDrop.ref(node); }, [homeDrop.ref]);
    const language = usePreferredLanguage();
    const childTitle = React.useMemo(() => {
        void language;
        return homeChildTitle(layout.sections);
    }, [layout.sections, language]);
    const groupNames = React.useMemo(() => {
        void language;
        return resolveWidgetGroupNamesAmong(layout.items, childTitle);
    }, [layout.items, childTitle, language]);

    // Hooks stay above every early return below, so a gate that gives way to the full Home keeps one hook order.
    const listSections = React.useMemo(
        () => heroComposer || briefOpen
            ? layout.sections.filter(section => !(heroComposer && section.id === HOME_HUB_COMPOSER_SECTION_ID)
                && !(briefOpen && section.id === HOME_HUB_ATTENTION_SECTION_ID))
            : layout.sections,
        [briefOpen, heroComposer, layout.sections],
    );
    // Under the atmosphere the composer's suggestions step back so it stays the one hero (quiet links over
    // Horizon, glass pills over a Wallpaper and Rise), wherever the composer sits; tiles only on the plain page.
    // With no machine yet, or none running before a first Session, no suggestion could run: the composer stands alone (58d AF1).
    const machineStopped = guidance.kind === 'start_daemon';
    const noSessionsYet = guidance.kind === 'create_session';
    const firstRun = machineStopped || guidance.kind === 'connect_machine';
    const firstRunLeadId = firstRun ? resolveHomeHubFirstRunLeadId(layout.sections) : null;
    const wallpaper = atmosphere.source === 'picture' && atmosphere.picture.layout === 'wallpaper';
    const atmosphereSuggestions = firstRun ? 'none' as const : wallpaper || planetSource ? 'pills' as const : 'links' as const;
    const composerSuggestions = heroActive || firstRun ? atmosphereSuggestions : 'tiles' as const;
    // A hero measurement only reaches the section list when it changes below-hero admission.
    const sectionList = React.useMemo(() => {
        const savedIndices = new Map(layout.sections.map((section, index) => [section.id, index]));
        const slotProps = { layout, topLevelIds, onCustomize: openCustomize, placeholder: greeting.subtitle, composerSuggestions, machineStopped, noSessionsYet, tracker: widgetViewport, widgetDrag,
            customizing: customizeOpen, showGrips: customizeOpen, groupOperations, childTitle, groupNames, movementSourceItem: movement.sourceItem, homeSurface: surface };
        return (
            <HomeHubSectionList
                // Under the atmosphere a composer that leads Home stands in the hero; moved lower, it stays where it was put.
                // While open, the brief replaces Needs your attention (lab B1): one list of those facts, not two.
                sections={listSections}
                // With no machine yet, where agents will run is the one question: Machines leads the cards (58d AF1).
                leadCardId={firstRunLeadId}
                renderSection={(section, index, placement) => {
                    const savedIndex = savedIndices.get(section.id) ?? index;
                    if (section.kind === 'builtin') {
                        if (!showBelowHeroSections && (section.id === HOME_HUB_SETUP_SECTION_ID || section.id === HOME_HUB_ATTENTION_SECTION_ID)) return null;
                        return <HubSectionSlot key={section.id} section={section} index={savedIndex} ownsRow={placement.ownsRow} inRowOfThree={placement.inRowOfThree} leads={placement.leads} {...slotProps} />;
                    }
                    return (
                        // Ungroup fans its widgets out to their own cards; Group with merges cards into one.
                        <WidgetGroupMembershipArrivalView key={section.id} arrival={arrivals.get(section.id)} style={styles.card}>
                            <HubSectionSlot section={section} index={savedIndex} ownsRow={placement.ownsRow} inRowOfThree={placement.inRowOfThree} leads={placement.leads} {...slotProps} />
                        </WidgetGroupMembershipArrivalView>
                    );
                }}
            />
        );
    }, [arrivals, childTitle, composerSuggestions, customizeOpen, firstRunLeadId, greeting.subtitle, groupNames, groupOperations, layout,
        listSections, machineStopped, noSessionsYet, movement.sourceItem, openCustomize, showBelowHeroSections, surface, topLevelIds, widgetDrag, widgetViewport]);

    // Until the model knows, the pane holds Home's own shape (the greeting, the composer, the rows under it), the
    // same placeholder the shell draws while Home's page loads, so the two waits read as one and nothing is blank.
    if (homeLoading) {
        // A Home that does not answer turns this into "Can't reach {Home}" with Retry, not an endless wait.
        return framed(
            <HomeReachabilityGate variant="pane">
                <HomeHubLoading testID="home-hub.loading" />
            </HomeReachabilityGate>
        );
    }
    if (layoutRecovery) {
        return framed(<HomeReachabilityGate variant="pane">
            <ItemList testID="home-hub.layout.unavailable">
                <SurfaceStateCard testID="home-hub.layout.error" kind="error"
                    title={t('surfaceState.couldNotOpen', { name: t('common.home') })}
                    diagnosticCode={layout.errorCode} accessibilitySemantics="alert"
                    action={{ label: t('common.retry'), onPress: layout.retry, testID: 'home-hub.layout.retry' }} />
            </ItemList>
        </HomeReachabilityGate>);
    }

    const homeEmpty = observedGuidance.kind !== 'loading' && observedGuidance.kind !== 'select_session';
    const inboxPresented = briefOpen || layout.sections.some(section => section.id === HOME_HUB_ATTENTION_SECTION_ID && !section.hidden);
    // Desktop Brief me sits on the greeting's line (lab B0): the hero's headline, or the page header's
    // actions; phone gives it the page's width under the Bots' faces (lab B0p). A first run asks for a machine first.
    const briefEntry = phone || firstRun ? null : <VoiceBriefButton open={briefOpen} />;
    // Phone (owner 11-06): the Bots' faces under the greeting, a tap from their conversations (off in Appearance ›
    // Home), then the brief's entry across the page (lab B0p). With the composer in the hero, what finished while
    // you were away follows the hero, so this leads it there; otherwise it leads the sections.
    const phoneLead = phone ? <>
        <HomeBotFaces visible={routePresented && !homeCovered} animate={focused} />
        {!briefOpen && !firstRun ? <ItemGroup surface="none"><VoiceBriefButton open={briefOpen} block /></ItemGroup> : null}
    </> : null;
    const headerActions = (
        <View style={styles.headerActions}>
            {!heroActive ? <LookChip target={HOME_LOOK_TARGET} open={lookOpen} onOpenChange={setLookOpen} /> : null}
            {heroActive ? null : briefEntry}
            {customizeOpen ? null : <View ref={customizeRef} collapsable={false}><HubCustomizeButton onPress={openCustomize} /></View>}
        </View>
    );
    // The widgets' reads wait on the Home: one line says why, and the sections keep their room. A visible
    // column already says it above its own rows.
    const homeNotice = !columnSaysHome ? (
        <HomeReachabilityGate variant="line" wrapNotice={notice => (
            <HomeHubReadingColumn>
                <ItemGroup surface="none">{notice}</ItemGroup>
            </HomeHubReadingColumn>
        )}>{null}</HomeReachabilityGate>
    ) : null;
    // Under a phone's hero the notice is part of the lead the hero's foot keeps above the floating bar.
    const noticeInLead = phone && heroActive;
    const sections = (
        <>
            <React.Suspense fallback={null}>
                {customizeOpen ? (
                    <View ref={customizeBarRef} collapsable={false} testID="home-hub.customizing-place" onLayout={() => setCustomizeBarDrawn(true)}>
                        <HomeCustomizeBar onDone={closeCustomize} interactionBoundaryRef={contentRef} />
                    </View>
                ) : null}
            </React.Suspense>
            {noticeInLead ? null : homeNotice}
            {heroComposer ? null : phoneLead}
            <React.Suspense fallback={null}>
                {briefOpen ? <HomeHubReadingColumn><VoiceBriefBlock onClose={() => setBriefOpen(false)} /></HomeHubReadingColumn> : null}
            </React.Suspense>
            <SessionSurfaceEntityFeedback kind="home-section" scope={accountScope} address={null} testID="home-hub.widget-move" />
            <SessionSurfaceEntityTargetFeedback drag={homeDrop} testID="home-hub.widget-move" />
            <UsageWidgetBatchProvider enabled={!prepainting && !layout.preview} clauses={usageClauses} queryWidgetIds={usageWidgetIds}>
                <WidgetRemovalFocusProvider order={menuOrder} fallbackRef={customizeRef}>{sectionList}</WidgetRemovalFocusProvider>
            </UsageWidgetBatchProvider>
            {customizeOpen && widgetDrag && surface ? (
                <HomeNewRowTarget widgetDrag={widgetDrag} surface={surface} layout={layout} topLevelIds={topLevelIds} sourceItem={movement.sourceItem} />
            ) : null}
        </>
    );

    return framed(
        <WidgetMachineAddRecoveryContext.Provider value={firstRunLeadId !== null}>
            {!prepainting && layout.preview && layout.status === 'error' ? (
                <SurfaceStateCard testID="home-hub.layout.error" kind="error"
                    title={t('surfaceState.couldNotOpen', { name: t('common.home') })}
                    diagnosticCode={layout.errorCode} accessibilitySemantics="alert"
                    action={{ label: t('common.retry'), onPress: layout.retry, testID: 'home-hub.layout.retry' }} />
            ) : null}
            <View ref={heroFrame.paneRef} style={styles.pane} onLayout={heroFrame.measure}
                onTouchEnd={onFieldTap} collapsable={false}
                pointerEvents={layoutPending ? 'none' : 'auto'}
                accessibilityElementsHidden={layoutPending}
                importantForAccessibility={layoutPending ? 'no-hide-descendants' : 'auto'}
                {...(Platform.OS === 'web' && layoutPending ? { inert: true } : {})}>
                <ItemList
                    ref={homeListRef}
                    innerViewRef={contentRef as React.RefObject<View>}
                    testID="home-hub"
                    pageColumn="dashboard"
                    onScroll={event => { tracker.onScroll(event); visibleWindow.onScroll(event); heroFrame.onScroll(event); }}
                    onLayout={event => { tracker.onLayout(event); visibleWindow.onLayout(event); homeDrop.onLayout(event); }}
                    onContentSizeChange={tracker.onContentSizeChange}
                    scrollEventThrottle={16}
                >
                    {!launchCurtain && !layoutPending && (
                        <HomePlanet key="atmosphere" pane={heroFrame.pane.width > 0 ? heroFrame.pane : hubPane}
                            intensity={atmosphere.planet.intensity} digits={atmosphere.planet.digits}
                            theme={homeTheme} phone={phone} hero={heroFrame.hero}
                            planet={heroActive && planetDrawn} fieldAllowed={atmosphere.source !== 'picture'}
                            fieldQuiet={heroFrame.keepOut} fieldHost={fieldHost} fieldTap={fieldTap} fieldScrollY={heroFrame.scrollY}
                            viewport={visibleWindow}
                            hidden={dissolving || (!planetSource && pictureShown) || loadingMoment.hold.held}
                            arrive={loadingMoment.hold.arrive === 'instant' ? 'instant' : 'fade'}
                            writing={heroFrame.isWriting} onDrawn={onHomePlanetDrawn}
                            onHidden={dissolving ? atmosphereStageStore.finishSendDissolve : undefined}
                            leave={dissolving ? 'climb' : 'fade'} reducedMotion={atmosphere.reducedMotion}
                            answerFinishes={planetSource && isAtmosphereMomentOn(atmosphere.moments, 'sessionFinished')} focused={focused} />
                    )}
                    {heroActive ? <React.Fragment key="header">
                    {!layoutPending && planetSource && planetGeometry ? (
                        // Home's Bots as moons round the planet (plan U3): above the planet, under the hero.
                        <HomeBotMoons planet={planetGeometry} width={heroFrame.pane.width}
                            height={homePlanetDrawnHeight(heroFrame.pane.height, planetFade)} phone={phone}
                            keepOut={heroFrame.keepOut} shown={focused && !dissolving && !loadingMoment.hold.held} viewport={visibleWindow} />
                    ) : null}
                    <HomeIdleResettle picture={atmosphere.source === 'picture' ? atmosphere.builtinPicture?.id ?? null : null}
                        focused={focused} writing={heroFrame.isWriting} sending={sending} />
                    {phoneTabShell ? (
                        // The phone tab shell's line over the art, with Home's own chips in it (lab at2 homep).
                        <PhoneTabNavRowLine testID="home-hub-phone-nav-row" controls={(
                            <AtmosphereTopChips picture={atmosphere.source === 'picture' ? atmosphere.builtinPicture : null}
                                lookTarget={HOME_LOOK_TARGET} lookOpen={lookOpen} onLookOpenChange={setLookOpen} inline />
                        )} />
                    ) : (
                        <>
                            <PhonePageBackLine control={phoneBack} />
                            <AtmosphereTopChips picture={atmosphere.source === 'picture' ? atmosphere.builtinPicture : null}
                                lookTarget={HOME_LOOK_TARGET} lookOpen={lookOpen} onLookOpenChange={setLookOpen} />
                        </>
                    )}
                    <HomeHero title={title} titleAccessory={briefEntry} phone={phone} paneHeight={heroFrame.pane.height} frame={heroFrame}
                        rise={planetSource} suggestions={atmosphereSuggestions}
                        showComposer={heroComposer} />
                    {/* The first thing under the hero, whichever it is: Rise's body ends above this. */}
                    <View testID="home-hub.below-hero" ref={heroFrame.nextRef} onLayout={heroFrame.measure}>
                        {/* The present and Customize sit on the column the hero and the composer share, right under the
                            composer: what waits in the Inbox is said at the fold, before what finished while you were away.
                            On a phone this lead stands whole above the floating bar: the hero's foot is measured by it. */}
                        <View testID="home-hub.fold-lead" ref={heroFrame.foldLeadRef} onLayout={heroFrame.measure}>
                            {noticeInLead ? homeNotice : null}
                            <HomeHubReadingColumn>
                                <ItemGroup surface="none">
                                    <View style={styles.statusRow}>
                                        <View style={styles.statusLine}><HubStatusLine home={renderHomeLine} inboxPresented={inboxPresented} empty={homeEmpty} /></View>
                                        {headerActions}
                                    </View>
                                </ItemGroup>
                            </HomeHubReadingColumn>
                            {heroComposer ? phoneLead : null}
                        </View>
                        {heroComposer ? <HomeHubReadingColumn><HomeCompletedBots /><HomeWaitingDates /></HomeHubReadingColumn> : null}
                    </View>
                    </React.Fragment> : (
                        // The greeting heads the reading column it shares with the composer, Needs your
                        // attention and Get set up; the cards below keep the wider dashboard grid.
                        <HomeHubReadingColumn key="header">
                            {phoneTabShell ? <PhoneTabNavRowLine testID="home-hub-phone-nav-row" /> : <PhonePageBackLine control={phoneBack} />}
                            <NavigationLargeTitleProvider largeTitle={phone}>
                                <PageHeader
                                    title={title}
                                    alwaysShowTitle
                                    details={<HubStatusLine home={renderHomeLine} inboxPresented={inboxPresented} empty={homeEmpty} />}
                                    actions={headerActions}
                                />
                            </NavigationLargeTitleProvider>
                        </HomeHubReadingColumn>
                    )}
                    <React.Fragment key="sections">{sections}</React.Fragment>
                </ItemList>
            </View>
        </WidgetMachineAddRecoveryContext.Provider>
    );
});

const styles = {
    card: { flexGrow: 1 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    pane: { flex: 1, minWidth: 0, minHeight: 0 },
    // Lab `at-wsh`: the present on one line, Customize at its end, above the widgets.
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 36 },
    statusLine: { flex: 1, minWidth: 0 },
} as const;
