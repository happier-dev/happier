import React from 'react';
import { View, Platform, Image as ReactNativeImage } from 'react-native';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { BotFacesLayoutSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { useUnistyles } from 'react-native-unistyles';
import { RecoveryKeyReminderBanner } from '@/components/account/RecoveryKeyReminderBanner';
import { useIsTablet } from '@/utils/platform/responsive';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SESSION_COLLECTION_ROW_DETAILS, useSessionCollectionRowDetailWriter, useSessionCollectionRowDetails } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    resolveDurableWorkspaceRefForSessionListHeader,
    type SessionFolderWorkspaceRefV1,
} from '@/sync/domains/session/folders';
import { useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';

import {
    useSessionListLayoutChoice,
    useYieldSessionListLayoutIntent,
} from '@/hooks/session/sessionListLayoutIntent';
import type { SessionListLayoutChoice } from '@/sync/domains/session/listing/sessionListLayout';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { cancelSessionListLayoutFlight, captureSessionListLayoutFlight } from './sessionListLayoutFlight';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';

import { SESSION_LIST_COLUMN_METRICS, sessionListStyles } from './sessionListStyles';
import { SESSION_LIST_HEADER_CONTROL } from './sessionListColumnMetrics';
import { resolveProjectGroupHeaderMenuItems } from './resolveProjectGroupHeaderMenuItems';
import { useCustomSessionAppearanceColors } from '@/hooks/session/useSessionAppearance';
import { resolveSessionAppearanceColor, type SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import {
    buildSessionAppearanceColorMenuItem,
    resolveSessionAppearanceColorMenuChoice,
} from '@/components/sessions/organization/sessionAppearanceColorMenu';

const PROJECT_COLOR_MENU_ID = 'workspace-color';
import { resolveNewSessionGroupTarget } from './resolveSessionListHeaderActionHandlers';
import {
    resolveSessionListDensityItems,
    resolveSessionListIdentityItems,
    resolveSessionListViewOptionsPresentation,
    type SessionListViewOptionDescriptor,
} from './sessionListViewOptionsPresentation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { RegisterSessionFolderDropTarget } from './useSessionListViewState';
import { useWorkspaceFavicon } from './useWorkspaceFavicon';
import { resolveWorkspaceRootTreeRowId, treeRowId } from './drop-resolution/treeRowId';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { useHeaderControlMetrics } from '@/components/ui/icons/iconButtonGlyphSize';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { useSessionListViewOptionWriter } from './useSessionListViewOptionWriter';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import type { CollectionGroupRollup } from '@happier-dev/plugin-ui/components';
import { WorkStatusRollup } from '@/components/work/status/WorkStatusRollup';
import { resolveSessionSectionIcon } from '@/components/sessions/organization/sessionSectionIcons';
import { useSessionSectionMenu } from '@/components/sessions/organization/useSessionSectionMenu';
import { useSessionSectionDraftController } from '@/components/sessions/organization/useSessionSectionDraft';
import { resolveSessionSectionDisplayTitle } from '@/sync/domains/session/organization/sections';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE, useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierPressable, resolveHappierCollectionTreeChildIndentPx } from '@happier-dev/plugin-ui/presentation';
import { resolveSessionListTreeLevel } from './sessionListTreeLevel';
import type { SessionListProjectHeaderMachineDetail } from './sessionListProjectHeaderViewModels';


/**
 * A group header's actions are small glyph buttons (`groupHeaderActionButton`) a gap apart, each its own
 * target (siblings, never nested in the label). Their hit areas reach the 24 floor (a finger's target
 * under a touch pointer). The menu is the row's first action: it takes the free space before it and
 * leaves the gap to the "+" with it; the "+" ends at the column edge, where the pane's resize handle
 * takes over, so it reaches no further right.
 */
const GROUP_ACTION_HIT_TARGET = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
function groupActionHitReach(gapPx: number): Readonly<{ menu: { left: number; right: number }; create: { left: number; right: number } }> {
    return { menu: { left: GROUP_ACTION_HIT_TARGET, right: 0 }, create: { left: gapPx, right: 0 } };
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
const SESSION_LIST_ROW_DETAIL_MENU_PREFIX = 'detail:';
const SESSION_LIST_SETTINGS_MENU_ITEM_ID = 'settings';
/** The View menu holds whole placement sentences (lab `clfilter:view`) at the menu's own type size. */
const VIEW_MENU_OVERLAY_STYLE = { minWidth: 300 } as const;

export const SessionListViewOptionsButton = React.memo(function SessionListViewOptionsButton(props: Readonly<{
    placement?: 'top' | 'bottom' | 'left' | 'right';
    onMenuOpenChange?: (open: boolean) => void;
    serverId?: string | null;
    /** Filter… closes the View menu (lab `clfilter:view`): View is layout only, Find narrows. */
    onOpenFilter?: () => void;
}>) {
    const styles = sessionListStyles;
    const router = useRouter();
    const [sessionListIdentityDisplay] = useSettingMutable('sessionListIdentityDisplay');
    const [sessionListDensity] = useSettingMutable('sessionListDensity');
    const rowDetails = useSessionCollectionRowDetails();
    const writeRowDetail = useSessionCollectionRowDetailWriter();
    const [sessionListStatusWords] = useSettingMutable('sessionListStatusWords');
    const botFacesLayout = useSetting('botFacesLayout');
    const { theme } = useUnistyles();
    const [sessionListAttentionPlacementV1] = useSettingMutable('sessionListAttentionPlacementV1');
    const applyViewOption = useSessionListViewOptionWriter();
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
    const identityItems = React.useMemo(() => resolveSessionListIdentityItems(), []);
    const densityItems = React.useMemo(() => resolveSessionListDensityItems(), []);
    const rowsCategory = t('settingsSession.sessionList.rowsTitle');
    const menuItems = React.useMemo<ReadonlyArray<DropdownMenuItem>>(() => {
        const selectedIdentity = identityItems.find((item) => item.id === `identity:${sessionListIdentityDisplay}`) ?? identityItems[0]!;
        const selectedDensity = densityItems.find((item) => item.id === `density:${sessionListDensity}`) ?? densityItems[0]!;
        return [
            ...withSelection(presentation.layoutItems, `layout:${presentation.selectedLayout}`,
                t('settingsSession.sessionList.viewTitle')),
            ...withSelection(presentation.attentionItems, `attention:${presentation.selectedAttentionPlacement}`,
                t('settingsSession.sessionList.attentionPlacementTitle')),
            // Lines 1 · 2 · 3 above Row details: the shared segmented row (lab ideas-1118-shell scene 7, Decision A).
            {
                id: 'menu:lines',
                testID: 'session-list-view-lines',
                title: t('settingsSession.sessionList.densityMenuTitle'),
                // Heads the Row details section: one "Lines" label, not a section title repeating its only row.
                category: rowsCategory,
                segments: {
                    options: densityItems.map((item, index) => ({ id: item.id, label: String(index + 1) })),
                    selectedId: selectedDensity.id,
                },
            },
            {
                id: 'menu:identity',
                testID: 'session-list-view-identity',
                title: t('settingsSession.sessionList.leadingMarkTitle'),
                category: rowsCategory,
                rightElement: <View style={styles.viewMenuValue}><Text style={styles.viewMenuValueText}>{selectedIdentity.title}</Text><Icon name="caret-right" size={14} color={actionIconColor} /></View>,
                submenu: { items: withSelection(identityItems, selectedIdentity.id, ''), placement: 'right' },
            },
            // One switch per detail the row can draw (lab ideas-1118-shell scene 7), from the declaration Settings uses.
            ...SESSION_COLLECTION_ROW_DETAILS.map((detail) => ({
                id: `${SESSION_LIST_ROW_DETAIL_MENU_PREFIX}${detail.id}`,
                testID: `session-list-view-detail-${detail.id}`,
                title: t(detail.labelKey),
                category: rowsCategory,
                checked: rowDetails[detail.id],
                multiSelect: true,
            })),
            {
                id: `statusWords:${sessionListStatusWords === true ? 'false' : 'true'}`,
                testID: 'session-list-view-status-words',
                title: t('settingsSession.sessionList.statusWordsTitle'),
                category: rowsCategory,
                checked: sessionListStatusWords === true,
                multiSelect: true,
            },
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
    }, [actionIconColor, botFacesLayout, densityItems, identityItems, openNewSection, organize.available, presentation, props.onOpenFilter, rowsCategory,
        rowDetails, sessionListDensity, sessionListIdentityDisplay, sessionListStatusWords, styles.viewMenuValue, styles.viewMenuValueText, withSelection]);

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
        if (itemId.startsWith(SESSION_LIST_ROW_DETAIL_MENU_PREFIX)) {
            const detail = SESSION_COLLECTION_ROW_DETAILS.find((entry) => `${SESSION_LIST_ROW_DETAIL_MENU_PREFIX}${entry.id}` === itemId);
            if (detail) writeRowDetail(detail.id, !rowDetails[detail.id]);
            return;
        }
        if (!await applyViewOption(itemId)) return;
        // A Lines segment keeps the menu open, so the change shows behind it.
        if (itemId.startsWith('density:')) return;
        // An explicit layout choice retires the host's opening intent, so the
        // choice applies here and now instead of only after leaving the route.
        if (itemId.startsWith('layout:')) yieldLayoutIntent();
        setMenuOpen(false);
    }, [applyViewOption, openNewSection, organize, props, router, rowDetails, writeRowDetail, yieldLayoutIntent]);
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
            maxWidthCap={320}
            overlayStyle={VIEW_MENU_OVERLAY_STYLE}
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
                    // The View menu rides the header's ⋯ (lab `clfilter:view`); Find and the title menu own filtering.
                    iconName="dots-three"
                    onPress={(event) => {
                        stopPressEventPropagation(event);
                        toggle();
                    }}
                />
            )}
        />
    );
});

/**
 * Projects or Recent (lab `clviews`): the one icon segmented control beside Find and View, bound to the one
 * stored layout (`session.list.layout`) through the same writer the View menu and Settings use. Choosing here
 * retires a route's opening intent, so the choice applies now.
 */
export const SessionListLayoutSegment = React.memo(function SessionListLayoutSegment() {
    const { theme } = useUnistyles();
    const effectiveLayout = useSessionListLayoutChoice();
    const yieldLayoutIntent = useYieldSessionListLayoutIntent();
    const applyViewOption = useSessionListViewOptionWriter();
    const iconColor = theme.colors.text.secondary;
    const reducedMotion = useReducedMotionPreference();
    // One control size with the header's Search and ⋯ (owner 11-10): on a finger the full-height track and their glyph.
    const headerControl = useHeaderControlMetrics(SESSION_LIST_HEADER_CONTROL);
    const touchControl = headerControl !== SESSION_LIST_HEADER_CONTROL;
    // A step under the header's 16 px button glyphs, in the compact 24 px track (owner, 2026-12-01: the toggle read big).
    const glyphPx = touchControl ? headerControl.glyphPx : ICON_SIZE.xs;
    const handleSelect = React.useCallback((next: SessionListLayoutChoice) => {
        if (next === effectiveLayout) return;
        // The rows glide to where the chosen layout puts them (P5 §6); reduced motion switches in place.
        if (Platform.OS === 'web' && !reducedMotion) captureSessionListLayoutFlight(next);
        void applyViewOption(`layout:${next}`).then((applied) => {
            if (applied) yieldLayoutIntent();
            else cancelSessionListLayoutFlight();
        });
    }, [applyViewOption, effectiveLayout, reducedMotion, yieldLayoutIntent]);
    return (
        <View style={sessionListStyles.layoutSegment}>
            <SegmentedTabBar<SessionListLayoutChoice>
                testIDPrefix="session-list-layout"
                accessibilityLabel={t('settingsSession.sessionList.layoutTitle')}
                role="radiogroup"
                compact={!touchControl}
                iconGlyphPx={glyphPx}
                segmentSizing="content"
                tabs={[
                    { id: 'projects', label: t('settingsSession.sessionList.layoutProjectsTitle'), icon: <Icon name="list-bullets" size={glyphPx} color={iconColor} /> },
                    { id: 'recent_activity', label: t('settingsSession.sessionList.layoutRecentActivityTitle'), icon: <Icon name="clock" size={glyphPx} color={iconColor} /> },
                ]}
                activeTabId={effectiveLayout === 'recent_activity' ? 'recent_activity' : 'projects'}
                onSelectTab={handleSelect}
            />
        </View>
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
    /** The column's first group sits closer to the header. */
    first?: boolean;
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
}>) {
    const styles = sessionListStyles;
    const { theme } = useUnistyles();
    const { item, displayTitle, hasCustomLabel, canOpenProject, workspaceFaviconsEnabled = false, newSessionEnabled = true, onOpenProject, onCreateSession, onAddFolder, onRename, onReset, collapsed, onToggleCollapse } = props;
    const [menuOpen, setMenuOpen] = React.useState(false);
    const newSessionTarget = resolveNewSessionGroupTarget(item);
    const projectServerId = newSessionTarget?.serverId ?? item.serverId ?? null;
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
        canOpenProject,
        canAddFolder: sessionFoldersFeatureEnabled && workspace !== null,
        canRename: Boolean(item.projectKey) && item.workspace?.t !== 'managedSessions',
        hasCustomLabel,
        canMoveUp: typeof props.onMoveUp === 'function',
        canMoveDown: typeof props.onMoveDown === 'function',
        actionIconColor,
    });
    const projectColor = props.appearanceColor ?? null;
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
        return [...staticMenuItems.slice(0, at), colorItem, ...staticMenuItems.slice(at)];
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
    return (
        <View ref={dropRegistration.ref} onLayout={dropRegistration.onLayout} collapsable={false}>
            <CollectionListGroupLabel
                testID={headerTestId}
                title={displayTitle}
                level="subgroup"
                {...(props.machineDetail?.name ? { detail: props.machineDetail.name } : {})}
                {...(props.machineDetail?.end ? { detailEnd: props.machineDetail.end } : {})}
                first={props.first}
                rollup={<WorkStatusRollup rollup={props.item.rollup} testID={`${headerTestId}:rollup`} />}
                mark={markWithColor}
                disclosure={{ expanded: !collapsed, onToggle: onToggleCollapse }}
                actions={actions}
                actionsHeld={menuOpen}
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
    hasRowsInView?: boolean;
    collapsed: boolean;
    onToggleCollapse: () => void;
    onNewSession?: () => void;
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
    const sectionIcon = resolveSessionSectionIcon(props.icon);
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
        icon: props.icon, displayLocked, disabled: props.disabled, memberCount: props.memberCount,
        onRename: props.onRename, onChangeIcon: props.onChangeIcon, onRemove: props.onRemove,
        onNewSession: props.onNewSession, onArchiveAll: props.onArchiveAll,
        onMoveUp: props.onMoveUp, onMoveDown: props.onMoveDown,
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
    const sectionKey = props.item.folderId ?? props.title;
    const headerTestId = `session-folder-header-${sectionKey}`;
    const touchPrimary = useHappierTouchPrimaryPointer(Platform.OS);
    // A Project's folder stands one tree step in per level; a person's section stays on the column's text edge.
    const treeIndentPx = resolveSessionListTreeLevel(props.item) * resolveHappierCollectionTreeChildIndentPx();
    return (
        <View ref={dropRegistration.ref} onLayout={dropRegistration.onLayout} collapsable={false}
            style={treeIndentPx > 0 ? { paddingLeft: treeIndentPx } : undefined}>
            <CollectionListGroupLabel
                testID={headerTestId}
                title={displayTitle}
                count={props.memberCount}
                // A folder is one block with its rows; a person's section heads its rows like every section label.
                {...(treeIndentPx > 0 ? { level: 'subgroup' as const } : {})}
                first={props.first}
                rollup={<WorkStatusRollup rollup={props.item.rollup} testID={`${headerTestId}:rollup`} />}
                mark={<Icon name={sectionIcon} size={HAPPIER_COLLECTION_LIST_METRICS.groupLabelMarkGlyph} color={theme.colors.text.tertiary} />}
                disclosure={{
                    expanded: !props.collapsed,
                    onToggle: props.onToggleCollapse,
                    toggleAccessibilityLabel: props.collapsed ? t('common.expand') : t('common.collapse'),
                    accessibilityActions: sectionAccessibilityActions,
                    onAccessibilityAction: sectionAccessibilityActions.length > 0 ? handleSectionAccessibilityAction : undefined,
                    disabled: actionsDisabled,
                }}
                actionsHeld={menuOpen}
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
            {props.memberCount === 0 && !props.collapsed && !displayLocked ? (
                // Under a finger the place is a destination you move to (Organize, the move sheet); the hint
                // is a note, not a control, so it keeps the list row's own height.
                <View style={styles.sectionQuietHint}
                    testID={`${headerTestId}:drop-hint`}>
                    <Text variant="meta" style={styles.sectionDropHintText} numberOfLines={1}>
                        {touchPrimary ? t('sessionsList.sectionDropHintTouch') : t('sessionsList.sectionDropHint')}
                    </Text>
                </View>
            ) : null}
            {(props.memberCount ?? 0) > 0 && props.hasRowsInView === false && !props.collapsed && !displayLocked ? (
                <View style={styles.sectionQuietHint} testID={`${headerTestId}:outside-view`}>
                    <Text variant="meta" style={styles.sectionDropHintText} numberOfLines={1}>
                        {t('sessionsList.sectionMembersOutsideView', { count: props.memberCount ?? 0 })}
                    </Text>
                </View>
            ) : null}
        </View>
    );
});
