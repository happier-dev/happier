import React from 'react';
import { View, Platform, Image as ReactNativeImage } from 'react-native';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { BotFacesLayoutSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { useSetting } from '@/sync/domains/state/storage';
import { useUnistyles } from 'react-native-unistyles';
import { RecoveryKeyReminderBanner } from '@/components/account/RecoveryKeyReminderBanner';
import { useIsTablet } from '@/utils/platform/responsive';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { SessionRowLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    resolveDurableWorkspaceRefForSessionListHeader,
    type SessionFolderWorkspaceRefV1,
} from '@/sync/domains/session/folders';
import { useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';
import { useSessionListHeaderDragGrip } from './organize/sessionListHeaderDragGrip';

import {
    useSessionListLayoutChoice,
    useYieldSessionListLayoutIntent,
} from '@/hooks/session/sessionListLayoutIntent';
import type { SessionListLayoutChoice } from '@/sync/domains/session/listing/sessionListLayout';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { cancelSessionListLayoutFlight, captureSessionListLayoutFlight } from './sessionListLayoutFlight';

import { GROUP_HEADER_ACTION_WIDTH_PX, SESSION_LIST_COLUMN_METRICS, sessionListStyles } from './sessionListStyles';
import { SESSION_LIST_HEADER_CONTROL } from './sessionListColumnMetrics';
import { resolveProjectGroupHeaderMenuItems } from './resolveProjectGroupHeaderMenuItems';
import { useCustomSessionAppearanceColors } from '@/hooks/session/useSessionAppearance';
import { resolveSessionAppearanceColor, type SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import {
    buildSessionAppearanceColorMenuItem,
    resolveSessionAppearanceColorMenuChoice,
} from '@/components/sessions/organization/sessionAppearanceColorMenu';

const PROJECT_COLOR_MENU_ID = 'workspace-color';
import { resolveNewSessionGroupTarget, type NewSessionGroupTarget } from './resolveSessionListHeaderActionHandlers';
import {
    resolveSessionListDensityItems,
    resolveSessionListViewOptionsPresentation,
    type SessionListViewOptionDescriptor,
} from './sessionListViewOptionsPresentation';
import { useWorkspaceFocusedRouteSelector, type WorkspaceFocusedRoute } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { buildSessionFolderWorkHref, SESSION_FOLDER_WORK_DESTINATION_ID } from '@/components/sessions/work/sessionFolderWorkRoute';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { RegisterSessionFolderDropTarget } from './useSessionListViewState';
import { useWorkspaceFavicon } from './useWorkspaceFavicon';
import { resolveWorkspaceRootTreeRowId, treeRowId } from './drop-resolution/treeRowId';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useHeaderControlMetrics } from '@/components/ui/icons/iconButtonGlyphSize';
import { CollectionListGroupLabel, CollectionShellColumnSurfaceContext } from '@/components/ui/lists/collection/CollectionList';
import { useSessionListViewOptionWriter } from './useSessionListViewOptionWriter';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import type { CollectionGroupRollup } from '@happier-dev/plugin-ui/components';
import { WorkStatusRollup } from '@/components/work/status/WorkStatusRollup';
import { resolveSessionSectionIcon } from '@/components/sessions/organization/sessionSectionIcons';
import { useSessionSectionMenu } from '@/components/sessions/organization/useSessionSectionMenu';
import { useSessionSectionDraftController } from '@/components/sessions/organization/useSessionSectionDraft';
import { resolveSessionSectionDisplayTitle } from '@/sync/domains/session/organization/sections';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE, resolveHappierHitInsets, useHappierTouchPrimaryPointer, useHappierTouchTargetSize } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierPressable, resolveHappierCollectionTreeChildIndentPx } from '@happier-dev/plugin-ui/presentation';
import { resolveSessionListTreeLevel } from './sessionListTreeLevel';
import type { SessionListProjectHeaderMachineDetail } from './sessionListProjectHeaderViewModels';
import { JumpAttentionRing } from '@/components/sessions/transcript/navigation/TranscriptJumpHighlightOverlay';
import { useSessionListHeaderHighlightToken, type SessionListHeaderHighlight } from './sessionListHeaderHighlight';


/**
 * A group header's actions are small glyph buttons (`groupHeaderActionButton`) a gap apart, each its own
 * target (siblings, never nested in the label). Their hit areas reach the 24 floor (a finger's target
 * under a touch pointer). The menu is the row's first action: it takes the free space before it and
 * leaves the gap to the "+" with it; the "+" ends at the column edge, where the pane's resize handle
 * takes over, so it reaches no further right.
 */
const GROUP_ACTION_HIT_TARGET = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
function groupActionHitReach(actionMarginPx: number): Readonly<{ menu: { left: number; right: number }; create: { left: number; right: number } }> {
    return {
        menu: { left: GROUP_ACTION_HIT_TARGET, right: 0 },
        create: { left: actionMarginPx + HAPPIER_COLLECTION_LIST_METRICS.groupLabelActionGap, right: 0 },
    };
}

export function stopPressEventPropagation(event: unknown): void {
    if (!event || typeof event !== 'object' || !('stopPropagation' in event)) {
        return;
    }
    const stopPropagation = (event as { stopPropagation?: () => void }).stopPropagation;
    if (typeof stopPropagation === 'function') {
        (event as { stopPropagation: () => void }).stopPropagation();
    }
}


type MeasuredSessionFolderDropTarget = Readonly<
    | {
        type: 'folder';
        folderId: string;
        workspace: SessionFolderWorkspaceRefV1;
        serverId: string | null;
    }
    | {
        type: 'workspace-root';
        workspace: SessionFolderWorkspaceRefV1;
        serverId: string | null;
    }
>;

function useMeasuredDropTargetRegistration(params: Readonly<{
    id: string | null;
    target: MeasuredSessionFolderDropTarget | null;
    onRegister?: RegisterSessionFolderDropTarget;
}>) {
    const ref = React.useRef<View>(null);
    const cleanupRef = React.useRef<(() => void) | null>(null);
    const clearRegistration = React.useCallback(() => {
        cleanupRef.current?.();
        cleanupRef.current = null;
    }, []);
    React.useEffect(() => clearRegistration, [clearRegistration]);
    const onLayout = React.useCallback((event?: { nativeEvent?: { layout?: { x: number; y: number; width: number; height: number } } }) => {
        clearRegistration();
        if (!params.id || !params.target || !params.onRegister) return;
        const node = ref.current as unknown as {
            measureInWindow?: (callback: (x: number, y: number, width: number, height: number) => void) => void;
        } | null;
        const targetId = params.id;
        const target = params.target;
        const register = (x: number, y: number, width: number, height: number) => {
            if (!targetId || !target) return;
            cleanupRef.current = params.onRegister?.(target.type === 'folder' ? {
                type: 'folder',
                folderId: target.folderId,
                workspace: target.workspace,
                serverId: target.serverId,
                id: targetId,
                bounds: { x, y, width, height },
            } : {
                type: 'workspace-root',
                workspace: target.workspace,
                serverId: target.serverId,
                id: targetId,
                bounds: { x, y, width, height },
            }) ?? null;
        };
        if (typeof node?.measureInWindow === 'function') {
            node.measureInWindow(register);
            return;
        }
        const fallback = event?.nativeEvent?.layout;
        if (fallback) {
            register(fallback.x, fallback.y, fallback.width, fallback.height);
        }
    }, [clearRegistration, params.id, params.onRegister, params.target]);
    return { ref, onLayout };
}

const SESSION_LIST_ORGANIZE_MENU_ITEM_ID = 'organize';
const SESSION_LIST_NEW_SECTION_MENU_ITEM_ID = 'newSection';
const SESSION_LIST_FILTER_MENU_ITEM_ID = 'filter';
const SESSION_LIST_SETTINGS_MENU_ITEM_ID = 'settings';
export const SessionListViewOptionsButton = React.memo(function SessionListViewOptionsButton(props: Readonly<{
    rowLayout: SessionRowLayout;
    placement?: 'top' | 'bottom' | 'left' | 'right';
    onMenuOpenChange?: (open: boolean) => void;
    serverId?: string | null;
    /** Filter… closes the View menu (lab `clfilter:view`): View is layout only, Find narrows. */
    onOpenFilter?: () => void;
}>) {
    const styles = sessionListStyles;
    const router = useRouter();
    const { rowLayout } = props;
    const botFacesLayout = useSetting('botFacesLayout');
    const { theme } = useUnistyles();
    const sessionListAttentionPlacementV1 = useSetting('sessionListAttentionPlacementV1');
    const applyViewOption = useSessionListViewOptionWriter(rowLayout.custom);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const organize = useSessionListOrganizeMode();
    const sectionDraft = useSessionSectionDraftController();
    const openNewSection = sectionDraft?.openNew;
    const actionIconColor = theme.colors.text.secondary;
    // The rendered arrangement is the one this menu describes, so the checkmark
    // and the dependent controls read the effective-layout owner, not the raw
    // settings a visit intent may currently be overriding.
    const effectiveLayout = useSessionListLayoutChoice();
    const yieldLayoutIntent = useYieldSessionListLayoutIntent();
    const presentation = resolveSessionListViewOptionsPresentation({ sessionListAttentionPlacementV1 }, effectiveLayout);
    const withSelection = React.useCallback((
        items: ReadonlyArray<SessionListViewOptionDescriptor>,
        selectedId: string,
        category: string,
    ): ReadonlyArray<DropdownMenuItem> => items.map((item) => ({
        ...item,
        category,
        // The menu draws the check of a checked row.
        checked: item.id === selectedId,
    })), []);
    // Lab `clfilter:view`: what the list shows (Projects or Recent), where Needs you and Working sit, what
    // each row shows; then Filter… and the settings page. Every item is the Settings → Sessions setting.
    const densityItems = resolveSessionListDensityItems(rowLayout.custom !== undefined);
    const rowsCategory = t('settingsSession.sessionList.rowsTitle');
    const menuItems = React.useMemo<ReadonlyArray<DropdownMenuItem>>(() => {
        return [
            ...withSelection(presentation.layoutItems, `layout:${presentation.selectedLayout}`,
                t('settingsSession.sessionList.viewTitle')),
            ...withSelection(presentation.attentionItems, `attention:${presentation.selectedAttentionPlacement}`,
                t('settingsSession.sessionList.attentionPlacementTitle')),
            {
                id: 'menu:lines',
                testID: 'session-list-view-lines',
                title: t('sessionRowLayout.preset'),
                category: rowsCategory,
                segments: {
                    options: densityItems.map(item => ({ id: item.id, label: item.title })),
                    selectedId: `preset:${rowLayout.preset}`,
                },
            },
            { id: 'customize-rows', title: t('sessionRowLayout.title'), category: rowsCategory },
            ...withSelection(BotFacesLayoutSchema.options.map(layout => ({
                id: `botsRail:${layout}`,
                title: t(`settingsAppearance.botFacesLayoutOptions.${layout}`),
            })), `botsRail:${botFacesLayout}`, t('bots.title')),
            // A new section is named in place, where it lands (lab `clsections:custom`).
            ...(openNewSection ? [{
                id: SESSION_LIST_NEW_SECTION_MENU_ITEM_ID,
                testID: 'session-list-view-new-section',
                title: t('sessionsList.newSection'),
                category: t('entityDragDrop.organize.title'),
                icon: <Icon name="plus" size={16} color={actionIconColor} />,
            } satisfies DropdownMenuItem] : []),
            // Phones drag only in an intentional Organize mode (lab K1); desktop rows carry themselves.
            ...(organize.available ? [{
                id: SESSION_LIST_ORGANIZE_MENU_ITEM_ID,
                title: t('entityDragDrop.organize.enter'),
                category: t('entityDragDrop.organize.title'),
                icon: <Icon name="dots-six-vertical" size={16} color={actionIconColor} />,
            } satisfies DropdownMenuItem] : []),
            ...(props.onOpenFilter ? [{
                id: SESSION_LIST_FILTER_MENU_ITEM_ID,
                testID: 'session-list-view-filter',
                title: t('sessionsList.spacesFilter'),
                icon: <Icon name="funnel-simple" size={16} color={actionIconColor} />,
            } satisfies DropdownMenuItem] : []),
            {
                id: SESSION_LIST_SETTINGS_MENU_ITEM_ID,
                testID: 'session-list-view-settings',
                title: t('sessionsList.spacesSessionListSettings'),
                icon: <Icon name="gear" size={16} color={actionIconColor} />,
            },
        ];
    }, [actionIconColor, botFacesLayout, densityItems, openNewSection, organize.available, presentation, props.onOpenFilter, rowsCategory,
        rowLayout.preset, withSelection]);

    const handleMenuSelect = React.useCallback(async (itemId: string) => {
        if (itemId === SESSION_LIST_ORGANIZE_MENU_ITEM_ID) {
            setMenuOpen(false);
            organize.enter();
            return;
        }
        if (itemId === SESSION_LIST_NEW_SECTION_MENU_ITEM_ID) {
            setMenuOpen(false);
            openNewSection?.();
            return;
        }
        if (itemId === SESSION_LIST_FILTER_MENU_ITEM_ID) {
            setMenuOpen(false);
            props.onOpenFilter?.();
            return;
        }
        if (itemId === SESSION_LIST_SETTINGS_MENU_ITEM_ID) {
            setMenuOpen(false);
            router.push(SETTINGS_ROUTES.session as never);
            return;
        }
        if (itemId.startsWith('menu:')) return;
        if (itemId === 'customize-rows') {
            setMenuOpen(false);
            const { showSessionRowLayoutEditor } = await import('./row/SessionRowLayoutEditor');
            showSessionRowLayoutEditor();
            return;
        }
        // The choice shows at once, so the menu closes now: a slow save must not close it after it was reopened.
        // A Lines segment keeps the menu open, so the change shows behind it.
        if (!itemId.startsWith('preset:')) setMenuOpen(false);
        // The rows glide to the chosen layout (P5 §6), as they did from the title row's segment; reduced motion switches in place.
        const layoutChoice = itemId.startsWith('layout:') ? itemId.slice('layout:'.length) as SessionListLayoutChoice : null;
        const glide = layoutChoice !== null && layoutChoice !== effectiveLayout && Platform.OS === 'web' && !readReducedMotionPreference();
        if (glide) captureSessionListLayoutFlight(layoutChoice);
        if (!await applyViewOption(itemId)) {
            if (glide) cancelSessionListLayoutFlight();
            return;
        }
        // An explicit layout choice retires the host's opening intent, so the
        // choice applies here and now instead of only after leaving the route.
        if (itemId.startsWith('layout:')) yieldLayoutIntent();
    }, [applyViewOption, effectiveLayout, openNewSection, organize, props, router, yieldLayoutIntent]);
    const headerControl = useHeaderControlMetrics(SESSION_LIST_HEADER_CONTROL);

    return (
        <DropdownMenu
            open={menuOpen}
            onOpenChange={(open) => {
                setMenuOpen(open);
                props.onMenuOpenChange?.(open);
            }}
            items={menuItems}
            onSelect={handleMenuSelect}
            variant="slim"
            search={false}
            showCategoryTitles={true}
            separateCategories
            matchTriggerWidth={false}
            popoverPortalWebTarget="body"
            placement={props.placement ?? 'bottom'}
            popoverAnchorAlign="end"
            trigger={({ toggle }) => (
                <IconButton
                    testID="session-list-view-options-trigger"
                    accessibilityLabel={t('sessionsList.viewOptions')}
                    tooltip={t('sessionsList.viewOptions')}
                    tooltipHidden={menuOpen}
                    variant="plain"
                    size={headerControl.sizePx}
                    iconSize={headerControl.glyphPx}
                    interactiveTargetGapPx={SESSION_LIST_COLUMN_METRICS.iconButtonGapPx}
                    expanded={menuOpen}
                    hasPopup="menu"
                    // Every column's one View options popover wears the sliders (owner 2026-12-10); "⋯" stays overflow.
                    iconName="sliders-horizontal"
                    onPress={(event) => {
                        stopPressEventPropagation(event);
                        toggle();
                    }}
                />
            )}
        />
    );
});

export const SessionsListHeader = React.memo(function SessionsListHeader() {
    const styles = sessionListStyles;
    // Wide layouts show the home hub beside this list, and its "Get set up" section owns the
    // recovery-key step; a second card here would repeat it. A phone's Home is a pushed page, so a
    // person who stays on Sessions would never see it: it stays here, one line above the list.
    const wideLayout = useIsTablet();
    if (wideLayout) return null;

    return (
        <View style={styles.listHeaderSection}>
            <RecoveryKeyReminderBanner header="none" style={styles.listHeaderCard} />
        </View>
    );
});



export const ProjectGroupHeader = React.memo(function ProjectGroupHeader(props: Readonly<{
    item: Extract<SessionListIndexItem, { type: 'header' }>;
    machineDetail?: SessionListProjectHeaderMachineDetail;
    displayTitle: string;
    hasCustomLabel: boolean;
    canOpenProject: boolean;
    workspaceFaviconsEnabled?: boolean;
    newSessionEnabled?: boolean;
    /** The header's resolved start place; only a header drawn without a view state falls back to the item's own scope. */
    newSessionTarget?: NewSessionGroupTarget | null;
    onOpenProject: () => void;
    onCreateSession: () => void;
    onAddFolder: () => void;
    onRename: () => void;
    onReset: () => void;
    collapsed: boolean;
    onToggleCollapse: () => void;
    onRegisterDropTarget?: RegisterSessionFolderDropTarget;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    /** This Project opens the list, before any section group. */
    first?: boolean;
    /** This Project follows its section's label directly. */
    firstInSection?: boolean;
    /**
     * The header VM's accepted baseline (P5): `null` means no baseline, so no favicon is asked for.
     * Only a header drawn without a VM falls back to the item's own scope.
     */
    faviconSource?: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
    /** The held baseline Machine's canonical reachability; false keeps the folder mark. */
    faviconSourceReachable?: boolean;
    /** The project's own colour (sessions inherit it); drawn as a dot on the mark. */
    appearanceColor?: SessionAppearanceColor | null;
    appearanceServerId?: string | null;
    /** The canonical writer for this project's colour; absent hides Set color. */
    onSetColor?: (color: SessionAppearanceColor | null) => void;
    /** Marks this heading for a moment when Go to project arrives at it. */
    highlight?: SessionListHeaderHighlight;
}>) {
    const inShellColumn = React.useContext(CollectionShellColumnSurfaceContext) === 'plane';
    const styles = sessionListStyles;
    const { theme } = useUnistyles();
    const { item, displayTitle, hasCustomLabel, canOpenProject, workspaceFaviconsEnabled = false, newSessionEnabled = true, onOpenProject, onCreateSession, onAddFolder, onRename, onReset, collapsed, onToggleCollapse } = props;
    const [menuOpen, setMenuOpen] = React.useState(false);
    const newSessionTarget = props.newSessionTarget !== undefined ? props.newSessionTarget : resolveNewSessionGroupTarget(item);
    const projectServerId = newSessionTarget?.serverId ?? item.serverId ?? item.projectKey?.serverId ?? null;
    const sessionFoldersFeatureEnabled = useFeatureEnabled('sessions.folders', projectServerId
        ? { scopeKind: 'spawn', serverId: projectServerId }
        : { scopeKind: 'main_selection' });
    const actionIconColor = theme.colors.text.secondary;
    const canCreateSession = newSessionEnabled && newSessionTarget !== null;
    const actionReach = groupActionHitReach(theme.space.s4);
    const faviconSource = props.faviconSource !== undefined ? props.faviconSource : item.workspaceScopeHint ?? null;
    const favicon = useWorkspaceFavicon({
        enabled: workspaceFaviconsEnabled,
        serverId: faviconSource?.serverId ?? item.serverId ?? null,
        machineId: faviconSource?.machineId ?? null,
        workspacePath: faviconSource?.rootPath ?? null,
        reachable: props.faviconSourceReachable,
    });
    const workspace = React.useMemo(() => resolveDurableWorkspaceRefForSessionListHeader(item), [item]);
    const dropTarget = React.useMemo(() => {
        if (!workspace) return null;
        return {
            type: 'workspace-root' as const,
            workspace,
            serverId: item.serverId ?? workspace.serverId ?? null,
        };
    }, [item.serverId, workspace]);
    const workspaceRootRowId = resolveWorkspaceRootTreeRowId(item, displayTitle);
    const headerTestId = `session-list-project-header:${item.groupKey ?? item.title}`;
    const dropRegistration = useMeasuredDropTargetRegistration({
        id: dropTarget ? workspaceRootRowId : null,
        target: dropTarget,
        onRegister: props.onRegisterDropTarget,
    });

    const staticMenuItems = resolveProjectGroupHeaderMenuItems({
        canCreateSession,
        canOpenProject,
        canAddFolder: sessionFoldersFeatureEnabled && workspace !== null,
        canRename: Boolean(item.projectKey) && item.workspace?.t !== 'managedSessions',
        hasCustomLabel,
        canMoveUp: typeof props.onMoveUp === 'function',
        canMoveDown: typeof props.onMoveDown === 'function',
        actionIconColor,
    });
    const projectColor = props.appearanceColor ?? null;
    const dragGrip = useSessionListHeaderDragGrip();
    const canSetColor = typeof props.onSetColor === 'function';
    // Colours in use are detail data: read only while this header's menu is open.
    const customColors = useCustomSessionAppearanceColors(props.appearanceServerId ?? null, { enabled: menuOpen && canSetColor });
    const [customColorPickerLoading, setCustomColorPickerLoading] = React.useState(false);
    const menuItems = React.useMemo((): ReadonlyArray<DropdownMenuItem> => {
        if (!canSetColor) return staticMenuItems;
        const colorItem = buildSessionAppearanceColorMenuItem({
            menuId: PROJECT_COLOR_MENU_ID,
            iconColor: actionIconColor,
            current: projectColor,
            customColors,
            theme,
            customPickerLoading: customColorPickerLoading,
        });
        // Beside Rename: both are the project's identity.
        const renameIndex = staticMenuItems.findIndex((entry) => entry.id === 'rename');
        const at = renameIndex >= 0 ? renameIndex + 1 : staticMenuItems.length;
        return [...staticMenuItems.slice(0, at), { ...colorItem, category: 'edit' }, ...staticMenuItems.slice(at)];
    }, [actionIconColor, canSetColor, customColorPickerLoading, customColors, projectColor, staticMenuItems, theme]);
    const menuEnabled = menuItems.length > 0;
    const colorDotPaint = resolveSessionAppearanceColor(projectColor, theme);

    const mark = favicon ? (
        <View testID="session-list-workspace-favicon" style={styles.groupHeaderFaviconFrame}>
            <ReactNativeImage
                source={{ uri: favicon.uri }}
                style={styles.groupHeaderFavicon}
                resizeMode="cover"
                accessibilityIgnoresInvertColors
            />
        </View>
    ) : <Icon name="folder" size={HAPPIER_COLLECTION_LIST_METRICS.groupLabelMarkGlyph} color={theme.colors.text.tertiary} />;
    const markWithColor = colorDotPaint ? (
        <View style={styles.groupHeaderMarkFrame}>
            {mark}
            <View
                testID={`session-workspace-color:${item.groupKey ?? item.title}`}
                accessible={false}
                importantForAccessibility="no-hide-descendants"
                style={[styles.groupHeaderColorDot, { backgroundColor: colorDotPaint }]}
            />
        </View>
    ) : mark;
    // The group's own operations ride with the pointer (lab `.ls-h .act`): ⋯ then New session here.
    const actions = (
        <>
            {menuEnabled ? (
                <DropdownMenu
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    items={menuItems}
                    onSelect={(itemId) => {
                        if (canSetColor && itemId.startsWith(`${PROJECT_COLOR_MENU_ID}:`)) {
                            void resolveSessionAppearanceColorMenuChoice({
                                menuId: PROJECT_COLOR_MENU_ID,
                                itemId,
                                current: projectColor,
                                serverId: props.appearanceServerId ?? null,
                                onPickerLoading: setCustomColorPickerLoading,
                                closeMenus: () => setMenuOpen(false),
                            }).then((color) => {
                                if (color !== undefined) props.onSetColor?.(color);
                            }, () => {
                                Modal.alert(t('common.error'), t('errors.unknownError'));
                            });
                        } else if (itemId === 'newSession') {
                            onCreateSession();
                        } else if (itemId === 'moveUp') {
                            props.onMoveUp?.();
                        } else if (itemId === 'moveDown') {
                            props.onMoveDown?.();
                        } else if (itemId === 'openProject') {
                            onOpenProject();
                        } else if (itemId === 'addFolder') {
                            onAddFolder();
                        } else if (itemId === 'rename') {
                            onRename();
                        } else if (itemId === 'reset') {
                            onReset();
                        }
                    }}
                    placement="bottom"
                    popoverAnchorAlign="end"
                    variant="slim"
                    matchTriggerWidth={false}
                    maxWidthCap={220}
                    showCategoryTitles={false}
                    separateCategories
                    popoverPortalWebTarget="body"
                    trigger={({ toggle }) => (
                        <HappierPressable
                            style={styles.groupHeaderActionButton}
                            hitTarget={GROUP_ACTION_HIT_TARGET}
                            hitReach={actionReach.menu}
                            onPress={(event) => {
                                stopPressEventPropagation(event);
                                toggle();
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={t('common.moreActions')}
                        >
                            <Icon name="dots-three" size={14} color={actionIconColor} />
                        </HappierPressable>
                    )}
                />
            ) : null}
            {canCreateSession ? (
                <HappierPressable
                    style={styles.groupHeaderActionButton}
                    hitTarget={GROUP_ACTION_HIT_TARGET}
                    hitReach={actionReach.create}
                    onPress={(event) => {
                        stopPressEventPropagation(event);
                        onCreateSession();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={newSessionTarget && 'kind' in newSessionTarget && newSessionTarget.kind === 'managed'
                        ? t('newSession.title')
                        : t('machine.launchNewSessionInDirectory')}
                >
                    <Icon name="plus" size={14} color={actionIconColor} />
                </HappierPressable>
            ) : null}
        </>
    );
    const highlightToken = useSessionListHeaderHighlightToken(props.highlight, item.groupKey);
    const opensColumn = inShellColumn && props.first === true;
    const tight = props.first || props.firstInSection;
    // The label's own gap above its line stays outside the ring.
    const ringTop = opensColumn ? HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop
        : tight ? 0 : HAPPIER_COLLECTION_LIST_METRICS.subgroupLabelPaddingTop;
    return (
        <View ref={dropRegistration.ref} onLayout={dropRegistration.onLayout} collapsable={false}>
            {highlightToken !== null && props.highlight ? (
                <JumpAttentionRing
                    key={highlightToken}
                    token={highlightToken}
                    style={[styles.groupHeaderHighlight, { top: ringTop }]}
                    testID={`${headerTestId}:highlight`}
                    onPainted={props.highlight.markPainted}
                />
            ) : null}
            <CollectionListGroupLabel
                testID={headerTestId}
                title={displayTitle}
                level={opensColumn ? undefined : 'subgroup'}
                {...(props.machineDetail?.name ? { detail: props.machineDetail.name } : {})}
                {...(props.machineDetail?.end ? { detailEnd: props.machineDetail.end } : {})}
                first={tight}
                rollup={<WorkStatusRollup rollup={props.item.rollup} testID={`${headerTestId}:rollup`} />}
                mark={markWithColor}
                disclosure={{ expanded: !collapsed, onToggle: onToggleCollapse }}
                actions={actions}
                actionsHeld={menuOpen}
                trailing={dragGrip}
            />
        </View>
    );
});

/** The glyph a column's own groups lead with (lab `clgroups`): amber only where the person is needed. */
/**
 * A column group's label that folds its rows (Needs you, Working, Pinned, a date or Home): the shared list
 * label on the plane — sentence-case title on the content edge, quiet count and the chevron after it, as
 * Scheduled and Drafts read; no kind glyph leads any group (owner 2026-11-11) — 24 apart from the group above
 * it and tight to its own first row.
 */
export const CollapsibleSectionHeader = React.memo(function CollapsibleSectionHeader(props: Readonly<{
    /** Admitted facts from the membership owner before local disclosure hides rows. */
    rollup?: CollectionGroupRollup;
    title: string;
    collapsed: boolean;
    onPress: () => void;
    /** Opens what the group stands for (Needs you → Inbox); the chevron then folds it on its own. */
    onOpen?: () => void;
    /** How many the group holds now; omitted while unknown. */
    count?: number;
    /** A quiet fact after the title (Needs you "from everywhere"). */
    detail?: string;
    /** The column's first group sits closer to the header. */
    first?: boolean;
    testID?: string;
}>) {
    return (
        <CollectionListGroupLabel
            title={props.title}
            count={props.count}
            first={props.first}
            {...(props.detail ? { detail: props.detail } : {})}
            testID={props.testID}
            rollup={props.testID ? <WorkStatusRollup rollup={props.rollup} testID={`${props.testID}:rollup`} /> : undefined}
            disclosure={{
                expanded: !props.collapsed,
                onToggle: props.onPress,
                ...(props.onOpen ? {
                    onOpen: props.onOpen,
                    openAccessibilityLabel: t('sessionsList.openNeedsYouInInbox'),
                    toggleAccessibilityLabel: props.collapsed ? t('common.expand') : t('common.collapse'),
                } : {}),
            }}
        />
    );
});

/**
 * A section's label (lab `clsections:custom`): its own icon, sentence-case name and complete membership
 * count, folding from the label; New session here and ⋯ ride with the pointer. Sections are flat Account
 * filing, so the label sits on the column's text edge whatever a legacy definition's parents were.
 */
export const SessionSectionHeader = React.memo(function SessionSectionHeader(props: Readonly<{
    title: string;
    /** The section's chosen icon; unknown names keep the default lines. */
    icon: string | null;
    /** Complete assignment membership; omitted while it is not proven (unknown is not zero). */
    memberCount?: number;
    /** Whether this view draws any of its members; a counted section with none says where they are. */
    outsideViewCount?: number | null;
    /** A Run in this subtree makes the Session-only badge incomplete for the current view. */
    hasVisibleRun?: boolean;
    /** It holds folders, so its emptiness is not a place to drag into: no "Drag sessions here" under it. */
    hasFolders?: boolean;
    collapsed: boolean;
    onToggleCollapse: () => void;
    onNewSession?: () => void;
    onNewFolder?: () => void;
    onRename: () => void | Promise<void>;
    onChangeIcon: (icon: IconName) => void | Promise<void>;
    onRemove: () => void | Promise<void>;
    /** Archives the section's exact membership; omitted where the list cannot archive. */
    onArchiveAll?: () => void | Promise<void>;
    onMove?: () => void;
    onMoveToWorkspaceRoot?: () => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    item: Extract<SessionListIndexItem, { type: 'header' }>;
    onRegisterDropTarget?: RegisterSessionFolderDropTarget;
    disabled?: boolean;
    /** The column's first group sits closer to the header. */
    first?: boolean;
}>) {
    const styles = sessionListStyles;
    const { theme } = useUnistyles();
    const [menuOpen, setMenuOpen] = React.useState(false);
    const displayLocked = props.item.displayState?.status === 'locked';
    const displayTitle = props.item.displayState?.status === 'locked'
        ? resolveSessionSectionDisplayTitle(props.item.displayState) : props.title;
    const actionsDisabled = props.disabled || displayLocked;
    const actionReach = groupActionHitReach(theme.space.s4);
    const touchTarget = useHappierTouchTargetSize();
    const menuLeftInset = resolveHappierHitInsets({ width: GROUP_HEADER_ACTION_WIDTH_PX, target: touchTarget, reach: actionReach.menu })?.left ?? 0;
    // A Project's folder stands one tree step in per level; a person's section stays on the column's text edge.
    const treeLevel = resolveSessionListTreeLevel(props.item);
    // A folder is any level below the Section edge: it draws the folder glyph and takes the folder's menu (lab fFolders).
    const isFolder = treeLevel > 0;
    const router = useRouter();
    const folderServerId = props.item.serverId ?? props.item.workspace?.serverId;
    const folderId = props.item.folderId;
    const openWork = isFolder && folderServerId && folderId && !actionsDisabled
        ? () => router.push(buildSessionFolderWorkHref(folderServerId, folderId)) : undefined;
    const workOpen = useWorkspaceFocusedRouteSelector(React.useCallback((route: WorkspaceFocusedRoute | null) => isFolder && folderId !== undefined
        && route?.target.kind === SESSION_FOLDER_WORK_DESTINATION_ID && route.target.params.folderId === folderId, [folderId, isFolder]));
    const sectionIcon = resolveSessionSectionIcon(props.icon, { folder: isFolder });
    const dropTarget = React.useMemo(() => {
        if (!props.item.workspace || !props.item.folderId) return null;
        return {
            type: 'folder' as const,
            folderId: props.item.folderId,
            workspace: props.item.workspace,
            serverId: props.item.serverId ?? props.item.workspace.serverId ?? null,
        };
    }, [props.item.folderId, props.item.serverId, props.item.workspace]);
    const dropRegistration = useMeasuredDropTargetRegistration({
        id: dropTarget && dropTarget.serverId
            ? treeRowId.folder(dropTarget.serverId, dropTarget.folderId)
            : null,
        target: dropTarget,
        onRegister: props.onRegisterDropTarget,
    });
    const { items: menuItems, onSelect: handleMenuSelect } = useSessionSectionMenu({
        kind: isFolder ? 'folder' : 'section',
        onOpenWork: openWork,
        icon: props.icon, displayLocked, disabled: props.disabled, memberCount: props.memberCount,
        onRename: props.onRename, onChangeIcon: props.onChangeIcon, onRemove: props.onRemove,
        onNewSession: props.onNewSession, onNewFolder: props.onNewFolder, onArchiveAll: props.onArchiveAll,
        onMove: props.onMove, onMoveUp: props.onMoveUp, onMoveDown: props.onMoveDown,
    });
    const sectionAccessibilityActions = React.useMemo(() => {
        const actions: Array<{ name: string; label: string }> = [];
        if (typeof props.onMoveUp === 'function') {
            actions.push({ name: 'moveUp', label: t('common.moveUp') });
        }
        if (typeof props.onMoveDown === 'function') {
            actions.push({ name: 'moveDown', label: t('common.moveDown') });
        }
        return actions;
    }, [props.onMoveDown, props.onMoveUp]);
    const handleSectionAccessibilityAction = React.useCallback((event: { nativeEvent?: { actionName?: string } }) => {
        if (actionsDisabled) return;
        switch (event.nativeEvent?.actionName) {
            case 'moveUp':
                props.onMoveUp?.();
                break;
            case 'moveDown':
                props.onMoveDown?.();
                break;
            default:
                break;
        }
    }, [actionsDisabled, props]);
    const dragGrip = useSessionListHeaderDragGrip();
    const sectionKey = props.item.folderId ?? props.title;
    const headerTestId = `session-folder-header-${sectionKey}`;
    const touchPrimary = useHappierTouchPrimaryPointer(Platform.OS);
    const treeIndentPx = treeLevel * resolveHappierCollectionTreeChildIndentPx();
    const hintIndent = treeIndentPx > 0 ? { marginLeft: treeIndentPx } : null;
    return (
        <View ref={dropRegistration.ref} onLayout={dropRegistration.onLayout} collapsable={false}>
            <CollectionListGroupLabel
                testID={headerTestId}
                indentPx={treeIndentPx}
                open={workOpen}
                title={displayTitle}
                count={props.hasVisibleRun || props.memberCount === 0 ? undefined : props.memberCount}
                // A folder is one block with its rows; a person's section heads its rows like every section label.
                {...(treeIndentPx > 0 ? { level: 'subgroup' as const } : {})}
                first={props.first}
                rollup={isFolder && props.item.rollup?.status?.bucket === 'offline' ? undefined : (
                    <WorkStatusRollup rollup={props.item.rollup} testID={`${headerTestId}:rollup`} />
                )}
                mark={<Icon name={sectionIcon} size={HAPPIER_COLLECTION_LIST_METRICS.groupLabelMarkGlyph} color={theme.colors.text.tertiary} />}
                disclosure={{
                    expanded: !props.collapsed,
                    onToggle: props.onToggleCollapse,
                    alwaysShowChevron: isFolder,
                    onOpen: openWork,
                    trailingActionHitReach: Math.max(0, menuLeftInset - theme.space.s4),
                    toggleAccessibilityLabel: openWork ? t(props.collapsed ? 'common.expand' : 'common.collapse') : undefined,
                    accessibilityActions: sectionAccessibilityActions,
                    onAccessibilityAction: sectionAccessibilityActions.length > 0 ? handleSectionAccessibilityAction : undefined,
                    disabled: actionsDisabled,
                }}
                actionsHeld={menuOpen}
                trailing={dragGrip}
                actions={(
                    <>
                        <DropdownMenu
                            open={menuOpen}
                            onOpenChange={setMenuOpen}
                            items={menuItems}
                            onSelect={handleMenuSelect}
                            placement="bottom"
                            popoverAnchorAlign="end"
                            variant="slim"
                            matchTriggerWidth={false}
                            maxWidthCap={240}
                            showCategoryTitles={false}
                            separateCategories
                            popoverPortalWebTarget="body"
                            trigger={({ toggle }) => (
                                <HappierPressable
                                    testID={`session-folder-menu-trigger-${sectionKey}`}
                                    style={styles.groupHeaderActionButton}
                                    hitTarget={GROUP_ACTION_HIT_TARGET}
                                    hitReach={actionReach.menu}
                                    onPress={(event) => {
                                        stopPressEventPropagation(event);
                                        toggle();
                                    }}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('common.moreActions')}
                                >
                                    <Icon name="dots-three" size={14} color={theme.colors.text.secondary} />
                                </HappierPressable>
                            )}
                        />
                        {props.onNewSession && !actionsDisabled ? (
                            <HappierPressable
                                testID={`session-folder-new-session-${sectionKey}`}
                                style={styles.groupHeaderActionButton}
                                hitTarget={GROUP_ACTION_HIT_TARGET}
                                hitReach={actionReach.create}
                                onPress={(event) => {
                                    stopPressEventPropagation(event);
                                    props.onNewSession?.();
                                }}
                                accessibilityRole="button"
                                accessibilityLabel={t('sessionsList.sectionNewSessionHere')}
                            >
                                <Icon name="plus" size={14} color={theme.colors.text.secondary} />
                            </HappierPressable>
                        ) : null}
                    </>
                )}
            />
            {props.memberCount === 0 && props.hasVisibleRun !== true && props.hasFolders !== true
                && !props.collapsed && !displayLocked ? (
                // Under a finger the place is a destination you move to (Organize, the move sheet); the hint
                // is a note, not a control, so it keeps the list row's own height.
                <View style={[styles.sectionQuietHint, hintIndent]}
                    testID={`${headerTestId}:drop-hint`}>
                    <Text variant="meta" style={styles.sectionDropHintText} numberOfLines={1}>
                        {touchPrimary ? t('sessionsList.sectionDropHintTouch') : t('sessionsList.sectionDropHint')}
                    </Text>
                </View>
            ) : null}
            {props.outsideViewCount != null && !props.collapsed && !displayLocked ? (
                <View style={[styles.sectionQuietHint, hintIndent]} testID={`${headerTestId}:outside-view`}>
                    <Text variant="meta" style={styles.sectionDropHintText} numberOfLines={1}>
                        {t('sessionsList.sectionMembersOutsideView', { count: props.outsideViewCount })}
                    </Text>
                </View>
            ) : null}
        </View>
    );
});
