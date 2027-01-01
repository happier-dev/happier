import * as React from 'react';
import { View } from 'react-native';

import { t } from '@/text';
import {
    getPermissionModeTitleForAgentType,
} from '@/sync/domains/permissions/permissionModeOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { EffectivePermissionModeDescription } from '@/sync/domains/permissions/describeEffectivePermissionMode';
import { AgentInputContentPopover, type AgentInputContentPopoverConfig } from './AgentInputContentPopover';
import { AgentInputActionMenuPopoverContent } from './AgentInputActionMenuPopoverContent';
import { AgentInputChipPickerPopover } from './AgentInputChipPickerPopover';
import { AgentInputSelectionListPopover } from './AgentInputSelectionListPopover';
import { ApprovalInvolvementSection, type ApprovalInvolvementControl } from './ApprovalInvolvementSection';
import { PermissionModePicker, type PermissionModePickerOption } from './PermissionModePicker';
import type { PermissionModePickerStyles } from './permissionModePickerStyles';
import type { AgentInputExtraActionChip, AgentInputPopoverAnchor } from '../agentInputContracts';
import { agentInputChipPickerHasDetailPane, type AgentInputChipPickerOption } from './AgentInputChipPickerTypes';
import { findStaticSelectionListOption, type SelectionListStep } from '@/components/ui/selectionList';
import { DROPDOWN_MENU_MAX_WIDTH_PX } from '@/components/ui/forms/dropdown/DropdownMenu';
import { AgentInputActionMenuSubmenuContext } from '../selection/agentInputActionMenuSubmenu';
import { useAgentInputActionMenuSubmenu } from './useAgentInputActionMenuSubmenu';
import type { AgentInputActionMenuAction } from '../actionMenuActions';

type SimpleOption = Readonly<{
    id: string;
    label: string;
    description?: string;
    bullets?: readonly string[];
    badgeLabel?: string | null;
    detail?: React.ReactNode;
    rightAdornment?: React.ReactNode;
}>;

type SharedContentPopoverLike = Readonly<{
    renderContent: AgentInputContentPopoverConfig['renderContent'];
    header?: AgentInputContentPopoverConfig['header'];
    phonePresentation?: AgentInputContentPopoverConfig['phonePresentation'];
    phoneSheetHeightFraction?: AgentInputContentPopoverConfig['phoneSheetHeightFraction'];
    onRequestClose?: AgentInputContentPopoverConfig['onRequestClose'];
    boundaryRef?: AgentInputContentPopoverConfig['boundaryRef'];
    maxHeightCap?: AgentInputContentPopoverConfig['maxHeightCap'];
    maxWidthCap?: AgentInputContentPopoverConfig['maxWidthCap'];
    scrollEnabled?: AgentInputContentPopoverConfig['scrollEnabled'];
    keyboardShouldPersistTaps?: AgentInputContentPopoverConfig['keyboardShouldPersistTaps'];
    edgeFades?: AgentInputContentPopoverConfig['edgeFades'];
    edgeIndicators?: AgentInputContentPopoverConfig['edgeIndicators'];
    initialVisibility?: AgentInputContentPopoverConfig['initialVisibility'];
}>;

type AgentInputContentPopoverEntry = Readonly<{
    key: string;
    open: boolean;
    anchorRef: React.RefObject<View | null>;
    /** Opened from a + menu row: rendered as that row's submenu. */
    submenu?: boolean;
    boundaryRef?: React.RefObject<View | null> | null;
    content: AgentInputContentPopoverConfig['renderContent'];
    header?: AgentInputContentPopoverConfig['header'];
    phonePresentation?: AgentInputContentPopoverConfig['phonePresentation'];
    phoneSheetHeightFraction?: AgentInputContentPopoverConfig['phoneSheetHeightFraction'];
    onRequestClose: () => void;
    maxHeightCap?: AgentInputContentPopoverConfig['maxHeightCap'] | null;
    /** See `AgentInputContentPopover`'s `fit`. */
    fit?: 'shift';
    maxWidthCap?: AgentInputContentPopoverConfig['maxWidthCap'];
    scrollEnabled?: AgentInputContentPopoverConfig['scrollEnabled'];
    keyboardShouldPersistTaps?: AgentInputContentPopoverConfig['keyboardShouldPersistTaps'];
    edgeFades?: AgentInputContentPopoverConfig['edgeFades'];
    edgeIndicators?: AgentInputContentPopoverConfig['edgeIndicators'];
    initialVisibility?: AgentInputContentPopoverConfig['initialVisibility'];
    /** See `AgentInputContentPopover`'s `autoFocusOnOpen`. */
    autoFocusOnOpen?: boolean;
}>;

type AgentInputMenuAnchorRefs = Readonly<{
    actionMenu: React.RefObject<View | null>;
    actionMenuRow: React.RefObject<View | null>;
}>;

/** The one place a composer picker's anchor kind becomes the view it hangs from. */
function resolvePopoverAnchorRef(
    anchor: AgentInputPopoverAnchor,
    chipAnchorRef: React.RefObject<View | null> | undefined,
    menuAnchors: AgentInputMenuAnchorRefs,
): React.RefObject<View | null> {
    if (anchor === 'actionMenuRow') return menuAnchors.actionMenuRow;
    return anchor === 'chip' && chipAnchorRef ? chipAnchorRef : menuAnchors.actionMenu;
}

/** Places a picker: a + menu row's picker goes inside that menu (returning null here), any other stays. */
type PlaceAgentInputPicker = (anchor: AgentInputPopoverAnchor, node: React.ReactNode) => React.ReactNode;

function renderContentPopover(entry: AgentInputContentPopoverEntry, place: PlaceAgentInputPicker): React.ReactNode {
    if (!entry.open) return null;
    return place(entry.submenu ? 'actionMenuRow' : 'chip',
        <AgentInputContentPopover
            key={entry.key}
            open={entry.open}
            anchorRef={entry.anchorRef}
            boundaryRef={entry.boundaryRef}
            content={entry.content}
            header={entry.header}
            {...(entry.phonePresentation && !entry.submenu ? { phonePresentation: entry.phonePresentation, phoneSheetHeightFraction: entry.phoneSheetHeightFraction } : {})}
            onRequestClose={entry.onRequestClose}
            maxHeightCap={entry.maxHeightCap}
            {...(entry.fit ? { fit: entry.fit } : {})}
            maxWidthCap={entry.maxWidthCap}
            scrollEnabled={entry.scrollEnabled}
            keyboardShouldPersistTaps={entry.keyboardShouldPersistTaps}
            edgeFades={entry.edgeFades}
            edgeIndicators={entry.edgeIndicators}
            initialVisibility={entry.initialVisibility}
            autoFocusOnOpen={entry.autoFocusOnOpen}
        />,
    );
}

function resolveSharedContentPopoverOptions(
    popover: SharedContentPopoverLike,
): Pick<
    AgentInputContentPopoverEntry,
    | 'boundaryRef'
    | 'maxHeightCap'
    | 'maxWidthCap'
    | 'scrollEnabled'
    | 'keyboardShouldPersistTaps'
    | 'edgeFades'
    | 'edgeIndicators'
    | 'initialVisibility'
    | 'header'
    | 'phonePresentation'
    | 'phoneSheetHeightFraction'
> {
    return {
        // A phone sheet is named by its header; a composer picker otherwise leads with its own first control.
        ...(popover.phonePresentation === 'sheet' ? {
            phonePresentation: 'sheet' as const,
            phoneSheetHeightFraction: popover.phoneSheetHeightFraction,
            header: popover.header,
        } : {}),
        boundaryRef: popover.boundaryRef as React.RefObject<View | null> | null | undefined,
        maxHeightCap: popover.maxHeightCap,
        maxWidthCap: popover.maxWidthCap,
        scrollEnabled: popover.scrollEnabled,
        keyboardShouldPersistTaps: popover.keyboardShouldPersistTaps,
        edgeFades: popover.edgeFades,
        edgeIndicators: popover.edgeIndicators,
        initialVisibility: popover.initialVisibility,
    };
}

export const AgentInputOverlayLayer = React.memo(function AgentInputOverlayLayer(props: Readonly<{
    overlayAnchorRef: React.RefObject<View | null>;

    showPermissionPopover: boolean;
    permissionPopoverAnchor: AgentInputPopoverAnchor;
    permissionChipAnchorRef: React.RefObject<View | null>;
    onPermissionPopoverRequestClose: () => void;
    onPermissionSelect: (mode: PermissionMode) => void;
    /** How much agents ask, under the Agent's own mode. Absent where the host has no level. */
    approvalInvolvement?: ApprovalInvolvementControl;
    onApprovalInvolvementSelect?: ApprovalInvolvementControl['onChange'];
    /** New Session's composer stands mid-window: beside the Agent's mode instead of under it, so neither list scrolls. */
    approvalInvolvementBeside?: boolean;
    agentId: string;
    permissionModeDisabled?: boolean;
    permissionModeOptions: readonly PermissionModePickerOption[];
    /** Null: the targets differ and nothing is chosen yet, so no row is selected. */
    permissionModeSelection: PermissionMode | null;
    effectivePermissionLabel: string;
    effectivePermissionPolicy: EffectivePermissionModeDescription;
    // FR4-16: typed style contract forwarded to `PermissionModePicker`.
    // The parent `AgentInput.tsx` passes a Unistyles-produced styles object;
    // because Unistyles' inferred output type may not structurally match this
    // narrow contract, the call site uses a documented boundary cast
    // (`as unknown as PermissionModePickerStyles`). This is the only place in
    // the overlay routing where styles are forwarded, so the contract narrows
    // an otherwise opaque object to exactly the fields the picker reads.
    styles: PermissionModePickerStyles;

    showActionMenu: boolean;
    hasActionMenuPopoverSections: boolean;
    actionMenuAnchorRef: React.RefObject<View | null>;
    /** The + menu row a picker opened from it hangs from (`actionMenuRow`). */
    actionMenuRowAnchorRef: React.RefObject<View | null>;
    /** A picker opened from a + menu row is open beside the menu. */
    actionMenuSubmenuOpen: boolean;
    /** Close the picker open beside the + menu and keep the menu open. */
    onActionMenuSubmenuReturn: () => void;
    onActionMenuRequestClose: () => void;
    actionMenuActions: ReadonlyArray<AgentInputActionMenuAction>;
    onCustomizeComposer?: () => void;
    maxWidthCap: number;

    showAgentPicker: boolean;
    hasAgentPickerOptions: boolean;
    agentPickerAnchor: AgentInputPopoverAnchor;
    agentChipAnchorRef: React.RefObject<View | null>;
    agentPickerTitle: string;
    agentPickerOptions: ReadonlyArray<AgentInputChipPickerOption>;
    effectiveAgentPickerSelectedOptionId?: string | null;
    onAgentPickerSelect?: (selectedId: string) => void;
    onAgentPickerRequestClose: () => void;
    agentPickerApplyLabel?: string;
    agentPickerFooter?: (closePicker: () => void) => React.ReactNode;
    agentPickerDetailPaneHeaderAccessory?: React.ReactNode;

    showSessionModePicker: boolean;
    shouldRenderSessionModeChip: boolean;
    sessionModePickerAnchor: AgentInputPopoverAnchor;
    sessionModeChipAnchorRef: React.RefObject<View | null>;
    sessionModePickerOptions: ReadonlyArray<Readonly<{ id: string; label: string; subtitle?: string }>>;
    sessionModeSelectedOptionId?: string | null;
    onSessionModeSelect?: (selectedId: string) => void;
    onSessionModeRequestClose: () => void;

    activeExtraCollapsedPopoverChip: AgentInputExtraActionChip | null;
    activeExtraCollapsedPopoverAnchor: AgentInputPopoverAnchor;
    /** A request from outside the composer (the Goal row in the Work tab) hangs the popover from its own view. */
    activeExtraCollapsedPopoverExternalAnchorRef?: React.RefObject<View | null> | null;
    activeExtraCollapsedPopoverOptionId?: string;
    extraChipAnchorRefsByKey: Readonly<Record<string, React.RefObject<View | null>>>;
    onActiveExtraCollapsedPopoverChipClose: () => void;

    showMachinePopover: boolean;
    machinePopoverAnchor: AgentInputPopoverAnchor;
    machineChipAnchorRef: React.RefObject<View | null>;
    machinePopover?: SharedContentPopoverLike;
    onMachinePopoverRequestClose: () => void;

    showProfilePopover: boolean;
    profilePopoverAnchor: AgentInputPopoverAnchor;
    profileChipAnchorRef: React.RefObject<View | null>;
    profilePopover?: SharedContentPopoverLike;
    onProfilePopoverRequestClose: () => void;

    showPathPopover: boolean;
    pathPopoverAnchor: AgentInputPopoverAnchor;
    pathChipAnchorRef: React.RefObject<View | null>;
    pathPopover?: SharedContentPopoverLike;
    onPathPopoverRequestClose: () => void;

    showResumePopover: boolean;
    resumePopoverAnchor: AgentInputPopoverAnchor;
    resumeChipAnchorRef: React.RefObject<View | null>;
    resumePopover?: SharedContentPopoverLike;
    onResumePopoverRequestClose: () => void;

    showEnvVarsPopover: boolean;
    envVarsPopoverAnchor: AgentInputPopoverAnchor;
    envVarsChipAnchorRef: React.RefObject<View | null>;
    envVarsPopover?: SharedContentPopoverLike;
    onEnvVarsPopoverRequestClose: () => void;
}>): React.ReactNode {
    const actionMenuSubmenu = useAgentInputActionMenuSubmenu({
        actions: props.actionMenuActions,
        menuOpen: props.showActionMenu,
        submenuOpen: props.actionMenuSubmenuOpen,
        rowAnchorRef: props.actionMenuRowAnchorRef,
        returnToMenu: props.onActionMenuSubmenuReturn,
    });
    const hasOpenActionMenu = props.showActionMenu && props.hasActionMenuPopoverSections;
    const hasOpenAgentPicker = props.showAgentPicker && props.hasAgentPickerOptions;
    const hasOpenSessionModePicker = props.showSessionModePicker && props.shouldRenderSessionModeChip;
    const hasOpenMachinePopover = props.showMachinePopover && Boolean(props.machinePopover);
    const hasOpenProfilePopover = props.showProfilePopover && Boolean(props.profilePopover);
    const hasOpenPathPopover = props.showPathPopover && Boolean(props.pathPopover);
    const hasOpenResumePopover = props.showResumePopover && Boolean(props.resumePopover);
    const hasOpenEnvVarsPopover = props.showEnvVarsPopover && Boolean(props.envVarsPopover);
    const hasOpenCollapsedExtra = Boolean(props.activeExtraCollapsedPopoverChip);
    if (
        !props.showPermissionPopover
        && !hasOpenActionMenu
        && !hasOpenAgentPicker
        && !hasOpenSessionModePicker
        && !hasOpenMachinePopover
        && !hasOpenProfilePopover
        && !hasOpenPathPopover
        && !hasOpenResumePopover
        && !hasOpenEnvVarsPopover
        && !hasOpenCollapsedExtra
    ) {
        return null;
    }

    const menuAnchors: AgentInputMenuAnchorRefs = { actionMenu: props.actionMenuAnchorRef, actionMenuRow: props.actionMenuRowAnchorRef };
    const submenu = actionMenuSubmenu.submenu;
    // A picker a + menu row opened is that row's submenu, rendered inside the menu: the shared Popover then
    // hangs it beside its row, or pushes it inside the menu on a phone. The menu's content reads
    // this list when it renders, after every picker below has been placed.
    const rowPickers: React.ReactNode[] = [];
    const place: PlaceAgentInputPicker = (anchor, node) => {
        if (anchor !== 'actionMenuRow' || node === null || node === undefined) return node;
        rowPickers.push(
            <AgentInputActionMenuSubmenuContext.Provider key={`row-picker-${rowPickers.length}`} value={submenu}>
                {node}
            </AgentInputActionMenuSubmenuContext.Provider>,
        );
        return null;
    };
    const sharedContentPopovers: AgentInputContentPopoverEntry[] = [];
    if (props.showPermissionPopover) {
        const involvementBeside = Boolean(props.approvalInvolvement && props.approvalInvolvementBeside && props.permissionPopoverAnchor !== 'actionMenuRow');
        sharedContentPopovers.push({
            key: 'permission',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.permissionPopoverAnchor, props.permissionChipAnchorRef, menuAnchors),
            submenu: props.permissionPopoverAnchor === 'actionMenuRow',
            content: <View style={involvementBeside ? { flexDirection: 'row', alignItems: 'stretch' } : undefined}>
                <View style={involvementBeside ? { flex: 1 } : undefined}><PermissionModePicker
                    title={getPermissionModeTitleForAgentType(props.agentId)}
                    options={props.permissionModeOptions}
                    disabled={props.permissionModeDisabled}
                    selected={props.permissionModeSelection}
                    onSelect={props.onPermissionSelect}
                    styles={props.styles}
                    effectivePermissionLabel={props.effectivePermissionLabel}
                    effectivePermissionPolicy={props.effectivePermissionPolicy}
                /></View>
                {props.approvalInvolvement && props.onApprovalInvolvementSelect ? <ApprovalInvolvementSection control={props.approvalInvolvement}
                    onSelect={props.onApprovalInvolvementSelect} styles={props.styles} beside={involvementBeside} /> : null}
            </View>,
            onRequestClose: props.onPermissionPopoverRequestClose,
            // The keyboard goes into the lists, as into the + menu; without this Tab would leave the chip and close them.
            autoFocusOnOpen: true,
            // Both lists are seen whole where the window has the room.
            maxHeightCap: props.approvalInvolvement ? 640 : 420,
            maxWidthCap: involvementBeside ? 620 : 420,
        });
    }
    if (hasOpenActionMenu) {
        sharedContentPopovers.push({
            key: 'actionMenu',
            open: true,
            anchorRef: props.actionMenuAnchorRef,
            // A menu that pushes its row pickers (a phone panel or sheet) opens them by press only, as the shared
            // dropdown does. With hover intent, the menu hidden under a pushed picker read the mouse as leaving and
            // closed it (PATTERNS-1110; the sheet-only gate was lost when phone menus became panels).
            content: ({ presentation, pushesSubmenus }) => {
                const pushes = pushesSubmenus === true || presentation === 'sheet';
                return <AgentInputActionMenuPopoverContent
                    actionMenuActions={pushes ? actionMenuSubmenu.pressActions : actionMenuSubmenu.actions}
                    onCustomizeComposer={props.onCustomizeComposer}
                    onPointerLeave={pushes ? undefined : actionMenuSubmenu.onMenuPointerLeave}
                >
                    {rowPickers}
                </AgentInputActionMenuPopoverContent>;
            },
            onRequestClose: props.onActionMenuRequestClose,
            autoFocusOnOpen: true,
            // No height cap and `shift`: the menu keeps its whole height (Customize composer… included). It opens on the
            // side of the + that holds it and, on Home where the composer sits mid-window and neither side does, slides
            // within the window over its trigger instead of hiding rows behind a scroll (PC-DESIGN-ACCEPT N1).
            maxHeightCap: null,
            fit: 'shift',
            // The + menu is a menu (lab C2plus), never as wide as the composer it opens from.
            maxWidthCap: Math.min(DROPDOWN_MENU_MAX_WIDTH_PX, props.maxWidthCap),
            scrollEnabled: true,
            keyboardShouldPersistTaps: 'always',
            edgeFades: { top: true, bottom: true, size: 28 },
            edgeIndicators: true,
            initialVisibility: { bottom: true },
        });
    }

    if (
        props.activeExtraCollapsedPopoverChip?.collapsedContentPopover
        && !props.activeExtraCollapsedPopoverChip.renderCollapsedPopover
    ) {
        sharedContentPopovers.push({
            key: `collapsedExtra:${props.activeExtraCollapsedPopoverChip.key}`,
            open: true,
            anchorRef: props.activeExtraCollapsedPopoverExternalAnchorRef ?? resolvePopoverAnchorRef(props.activeExtraCollapsedPopoverAnchor,
                props.extraChipAnchorRefsByKey[props.activeExtraCollapsedPopoverChip.key], menuAnchors),
            submenu: props.activeExtraCollapsedPopoverAnchor === 'actionMenuRow',
            content: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.renderContent,
            header: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.header,
            onRequestClose: props.onActiveExtraCollapsedPopoverChipClose,
            boundaryRef: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.boundaryRef as React.RefObject<View | null> | null | undefined,
            maxHeightCap: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.maxHeightCap,
            maxWidthCap: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.maxWidthCap,
            scrollEnabled: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.scrollEnabled,
            keyboardShouldPersistTaps: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.keyboardShouldPersistTaps,
            edgeFades: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.edgeFades,
            edgeIndicators: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.edgeIndicators,
            initialVisibility: props.activeExtraCollapsedPopoverChip.collapsedContentPopover.initialVisibility,
        });
    }

    if (hasOpenMachinePopover && props.machinePopover) {
        sharedContentPopovers.push({
            key: 'machine',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.machinePopoverAnchor, props.machineChipAnchorRef, menuAnchors),
            submenu: props.machinePopoverAnchor === 'actionMenuRow',
            content: props.machinePopover.renderContent,
            onRequestClose: props.onMachinePopoverRequestClose,
            ...resolveSharedContentPopoverOptions(props.machinePopover),
        });
    }

    if (hasOpenProfilePopover && props.profilePopover) {
        sharedContentPopovers.push({
            key: 'profile',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.profilePopoverAnchor, props.profileChipAnchorRef, menuAnchors),
            submenu: props.profilePopoverAnchor === 'actionMenuRow',
            content: props.profilePopover.renderContent,
            onRequestClose: props.onProfilePopoverRequestClose,
            ...resolveSharedContentPopoverOptions(props.profilePopover),
        });
    }

    if (hasOpenPathPopover && props.pathPopover) {
        sharedContentPopovers.push({
            key: 'path',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.pathPopoverAnchor, props.pathChipAnchorRef, menuAnchors),
            submenu: props.pathPopoverAnchor === 'actionMenuRow',
            content: props.pathPopover.renderContent,
            onRequestClose: props.onPathPopoverRequestClose,
            ...resolveSharedContentPopoverOptions(props.pathPopover),
        });
    }

    if (hasOpenResumePopover && props.resumePopover) {
        sharedContentPopovers.push({
            key: 'resume',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.resumePopoverAnchor, props.resumeChipAnchorRef, menuAnchors),
            submenu: props.resumePopoverAnchor === 'actionMenuRow',
            content: props.resumePopover.renderContent,
            onRequestClose: props.onResumePopoverRequestClose,
            ...resolveSharedContentPopoverOptions(props.resumePopover),
        });
    }

    if (hasOpenEnvVarsPopover && props.envVarsPopover) {
        sharedContentPopovers.push({
            key: 'envVars',
            open: true,
            anchorRef: resolvePopoverAnchorRef(props.envVarsPopoverAnchor, props.envVarsChipAnchorRef, menuAnchors),
            submenu: props.envVarsPopoverAnchor === 'actionMenuRow',
            content: props.envVarsPopover.renderContent,
            onRequestClose: props.onEnvVarsPopoverRequestClose,
            ...resolveSharedContentPopoverOptions(props.envVarsPopover),
        });
    }

    return (
        <>
            {sharedContentPopovers.map((entry) => (
                <React.Fragment key={entry.key}>{renderContentPopover(entry, place)}</React.Fragment>
            ))}

            {props.showAgentPicker && props.hasAgentPickerOptions ? place(props.agentPickerAnchor,
                <AgentInputChipPickerPopover
                    open={props.showAgentPicker}
                    anchorRef={resolvePopoverAnchorRef(props.agentPickerAnchor, props.agentChipAnchorRef, menuAnchors)}
                    title={props.agentPickerTitle}
                    options={props.agentPickerOptions}
                    selectedOptionId={props.effectiveAgentPickerSelectedOptionId}
                    onSelect={(selectedId) => {
                        props.onAgentPickerSelect?.(selectedId);
                    }}
                    onRequestClose={props.onAgentPickerRequestClose}
                    applyLabel={props.agentPickerApplyLabel}
                    detailPaneHeaderAccessory={props.agentPickerDetailPaneHeaderAccessory}
                    footer={props.agentPickerFooter?.(props.onAgentPickerRequestClose)}
                    detailContentOwnsScroll
                    // A picker without a detail pane never has a rail, so it stays narrower; one with a detail pane
                    // takes the composer's cap, and the panel stacks itself when its host gives it less room.
                    maxWidthCap={agentInputChipPickerHasDetailPane(props.agentPickerOptions) ? props.maxWidthCap : 570}
                    // The lab's engine popover height (MP3); like every chip picker it hangs from its
                    // chip on the roomier side (owner 2026-10-12).
                    maxHeightCap={640}
                />,
            ) : null}

            {props.showSessionModePicker && props.shouldRenderSessionModeChip ? (() => {
                const sessionModeRootStep: SelectionListStep = {
                    id: 'session-mode-root',
                    title: t('agentInput.mode.sectionTitle'),
                    sections: [
                        {
                            kind: 'static',
                            id: 'session-mode',
                            // Each mode says what it does: the one-line consequence beside its name.
                            options: props.sessionModePickerOptions.map((option) => ({
                                id: option.id,
                                label: option.label,
                                subtitle: option.subtitle,
                            })),
                        },
                    ],
                };
                return place(props.sessionModePickerAnchor,
                    <AgentInputSelectionListPopover
                        open={props.showSessionModePicker}
                        anchorRef={resolvePopoverAnchorRef(props.sessionModePickerAnchor, props.sessionModeChipAnchorRef, menuAnchors)}
                        rootStep={sessionModeRootStep}
                        selectedOptionId={props.sessionModeSelectedOptionId ?? null}
                        onSelect={(selectedId) => {
                            props.onSessionModeSelect?.(selectedId);
                        }}
                        onRequestClose={props.onSessionModeRequestClose}
                        maxHeightCap={360}
                    />,
                );
            })() : null}

            {props.activeExtraCollapsedPopoverChip?.renderCollapsedPopover ? (() => {
                const chip = props.activeExtraCollapsedPopoverChip;
                const renderCollapsedPopover = chip.renderCollapsedPopover;
                if (!renderCollapsedPopover) return null;
                const anchorRef = props.activeExtraCollapsedPopoverExternalAnchorRef ?? resolvePopoverAnchorRef(props.activeExtraCollapsedPopoverAnchor,
                    props.extraChipAnchorRefsByKey[chip.key], menuAnchors);
                return place(props.activeExtraCollapsedPopoverAnchor, renderCollapsedPopover({
                    anchorRef,
                    onRequestClose: props.onActiveExtraCollapsedPopoverChipClose,
                }));
            })() : null}

            {!props.activeExtraCollapsedPopoverChip?.renderCollapsedPopover
                && props.activeExtraCollapsedPopoverChip?.collapsedOptionsPopover ? (() => {
                const popover = props.activeExtraCollapsedPopoverChip.collapsedOptionsPopover;
                const anchorRef = props.activeExtraCollapsedPopoverExternalAnchorRef ?? resolvePopoverAnchorRef(props.activeExtraCollapsedPopoverAnchor,
                    props.extraChipAnchorRefsByKey[props.activeExtraCollapsedPopoverChip.key], menuAnchors);

                if (popover.presentation === 'list') {
                    const rootStep = popover.buildRootStep?.() ?? popover.rootStep;
                    // R5's discriminated union enforces `rootStep` is present
                    // when `presentation === 'list'`, but R16d (Fix 4) adds a
                    // dev-only runtime guard so dynamic plugins / generic
                    // settings that erase the type at the boundary cannot
                    // crash the routing site by passing a structurally invalid
                    // descriptor. Returning null defensively (no UI) is better
                    // than rendering an empty/broken popover.
                    if (!rootStep) {
                        if (typeof __DEV__ !== 'undefined' && __DEV__) {
                            // eslint-disable-next-line no-console
                            console.warn(
                                "[AgentInputOverlayLayer] collapsedOptionsPopover with presentation: 'list' is missing required `rootStep`; rendering nothing. This indicates a dynamic descriptor bypassed the discriminated union at the type boundary.",
                            );
                        }
                        return null;
                    }
                    // FR4-W1-CHIP: `AgentInputSelectionListPopover` is the
                    // SINGLE close-after-select owner. It calls per-row
                    // `SelectionListOption.onSelect` synchronously (the
                    // canonical action source for list-mode chips), then
                    // defers `onRequestClose` on web through
                    // `deferAgentInputPopoverClose` internally. The action-
                    // menu list branch therefore:
                    //   - passes a NO-OP `onSelect` (per-option callbacks
                    //     inside the SelectionList carry the action; the
                    //     descriptor-level `onSelect` is intentionally a
                    //     no-op for list-mode chips, see e.g.
                    //     `useNewSessionCheckoutActionChip.tsx`),
                    //   - passes `onRequestClose` directly so the wrapper's
                    //     deferred close path is the ONE close path.
                    // Calling `deferAgentInputPopoverClose(...)` here as well
                    // would schedule a duplicate close on top of the
                    // wrapper's own deferred close.
                    const optionId = props.activeExtraCollapsedPopoverOptionId;
                    const requestedStep = optionId ? findStaticSelectionListOption(rootStep, optionId)?.openStep : undefined;
                    return place(props.activeExtraCollapsedPopoverAnchor,
                        <AgentInputSelectionListPopover
                            open
                            onOpen={popover.onOpen}
                            anchorRef={anchorRef}
                            rootStep={rootStep}
                            openAt={requestedStep ?? popover.openAt}
                            selectedOptionId={popover.selectedOptionId ?? null}
                            {...(popover.selection ? { selection: popover.selection } : {})}
                            onSelect={() => {
                                // Documented no-op: the wrapper handles
                                // close-after-select via `onRequestClose`
                                // (deferred internally on web). Per-row
                                // mutations live on
                                // `SelectionListOption.onSelect`.
                            }}
                            onRequestClose={props.onActiveExtraCollapsedPopoverChipClose}
                            maxHeightCap={popover.maxHeightCap}
                            maxWidthCap={popover.maxWidthCap}
                            heightBehavior={popover.heightBehavior}
                        />,
                    );
                }

                // R16d (Fix 4): defensive runtime guard for the 'picker'
                // branch — same rationale as the 'list' branch above.
                if (!popover.options) {
                    if (typeof __DEV__ !== 'undefined' && __DEV__) {
                        // eslint-disable-next-line no-console
                        console.warn(
                            "[AgentInputOverlayLayer] collapsedOptionsPopover with presentation: 'picker' is missing required `options`; rendering nothing. This indicates a dynamic descriptor bypassed the discriminated union at the type boundary.",
                        );
                    }
                    return null;
                }

                return place(props.activeExtraCollapsedPopoverAnchor,
                    <AgentInputChipPickerPopover
                        open
                        anchorRef={anchorRef}
                        title={popover.title}
                        options={popover.options}
                        selectedOptionId={popover.selectedOptionId ?? null}
                        applyLabel={popover.applyLabel}
                        railWidth={popover.railWidth}
                        railMaxWidth={popover.railMaxWidth}
                        onSelect={selectedId => popover.onSelect(selectedId)}
                        onRequestClose={props.onActiveExtraCollapsedPopoverChipClose}
                        maxHeightCap={popover.maxHeightCap ?? 420}
                        maxWidthCap={popover.maxWidthCap ?? 360}
                    />,
                );
            })() : null}

        </>
    );
});
