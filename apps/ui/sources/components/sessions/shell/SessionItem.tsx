import type { SessionTagLabelMode } from '@/sync/ops/sessionOrganization/setSessionTagLabels';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import type { SessionRowCustomLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { readSessionRowLines } from '@/components/ui/lists/collection/collectionDisplaySettings';
import { projectSessionRowStatus, SessionRowLayoutBody } from './row/SessionRowLayoutBody';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveSessionRowPaint } from './row/sessionRowPaint';
import { useSessionManagedWakeStatus } from '@/components/sessions/pending/useSessionManagedWakeStatus';
import { useSessionArchivePending } from '@/hooks/session/useSessionArchivePending';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_COLLECTION_ROW_METRICS, HAPPIER_META_COLUMN_STYLE, HappierMaterialRoleProvider, resolveHappierCollectionTreeChildIndentPx, resolveVerticalScrollEdgeMaskStyle, useContainingHappierMaterialRole, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';
import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { readSessionLiveManagedSessionCountV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import React from 'react';
import { useSessionListAttentionActivity } from './useSessionListAttentionInteraction';
import {
    Platform,
    Pressable,
    View,
    type BlurEvent,
    type PointerEvent,
    type GestureResponderEvent,
    type LayoutChangeEvent,
} from 'react-native';
import {
    GestureDetector,
    type GestureType,
} from 'react-native-gesture-handler';
import { RowSwipeable, type RowSwipeableMethods } from '@/components/ui/lists/RowSwipeable';
import {
    StyleSheet,
    useUnistyles,
} from 'react-native-unistyles';

import {
    Text,
    Text as RNText,
} from '@/components/ui/text/Text';
import { SessionRowActivityTime } from './row/SessionRowActivityTime';
import {
    getAgentCore,
    } from '@/agents/catalog/catalog';
import { Typography } from '@/constants/Typography';
import { isWorkStatusNeedsYou, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { CollectionRowNeedsYouLeading } from '@/components/ui/lists/collection/CollectionRowNeedsYouHighlight';
import { sessionWorkStatusFactsFromStatus } from '@/components/work/status/sessionWorkStatusFacts';
import { createCollectionSessionRequestRef } from '@/components/ui/lists/collection/collectionRequestRef';
import { CollectionRequestPeek } from '@/components/ui/lists/collection/CollectionRequestPeek';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { deriveSessionCoordinatorV1 } from '@happier-dev/protocol/sessions/follow/sessionCoordinatorV1';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useWorkspaceOpenActions } from '@/components/appShell/workspace/useWorkspaceOpenActions';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { SessionBotRowHoverCard, type SessionBotRowHoverFacts } from '@/components/sessions/bots/SessionBotRowHoverCard';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { t } from '@/text';
import {
    hasSessionListUnreadAttention,
    resolveSessionListBackgroundWorkAttention,
} from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';
import { Session } from '@/sync/domains/state/storageTypes';
import { isSessionContentUnsettled } from '@/sync/domains/session/encryptedContentAvailability';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { getSessionStatus, isUntitledSessionName, presentSessionAwarenessNowLineV1, readSessionNameOnceRead, type SessionStatus } from '@/utils/sessions/sessionUtils';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import type { HappierCollectionRowContentProps } from '@happier-dev/plugin-ui/presentation';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { PinIcon, PinSlashIcon } from './sessionPinIcons';
import { TagIcon } from './sessionTagIcons';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ContextMenu } from '@/components/ui/forms/dropdown/ContextMenu';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { useSessionMachineAccessRemoved } from '@/components/sessions/access/sessionMachineAccessRemoved';
import {
    resolveSessionRowPresentation,
} from './row/resolveSessionRowPresentation';
import {
    normalizeSessionListActiveColorMode,
    resolveSessionRowTitleColorRole,
    sessionRowTitleInk,
    type SessionListActiveColorModeV1,
} from './row/sessionRowTitleColorRole';
import { RetryStatusText } from '../presentation/RetryStatusText';
import { WorkStatusRowMark, WorkStatusRowWord } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { SessionRowAgentsChip, SessionRowProgressChip, SessionRowReportsDisclosure, describeSessionRowProgress, hasSessionRowProgressChip } from './row/SessionRowReportsChip';
import { SessionRowLineText } from './row/SessionRowLineText';
import { countHeadlineLiveAgents } from '@/sync/domains/session/agentActivity/deriveAgentActivityCounts';
import { readSessionRuntimeLostSinceMs } from '@/sync/domains/session/attention/runtimePresentation';
import { readSessionAgentActivityHeadlineFromMetadata } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import { SessionRowChangesStat, SessionRowPullRequestChip, describeSessionRowScm } from './row/SessionRowScmDetails';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';
import { CollectionRowBadge, CollectionRowBadges, CollectionRowLine, CollectionRowTitle, useTouchCompactRow } from '@/components/ui/lists/collection/CollectionRowContent';
import { WorkflowRunItemBody, type WorkflowRunItemProps } from './row/WorkflowRunItemBody';
import { useWorkflowSessionOccurrence } from './row/useWorkflowSessionOccurrence';
import { resolveWorkflowInvocationWorkStatus } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import {
    SESSION_LIST_ROW_SELECTION_RADIUS,
    resolveCollectionRowDensity,
    resolveSessionListRowIdentityMetrics,
    SESSION_LIST_ROW_IDENTITY_METRICS,
} from './resolveSessionListDensityViewState';
import { resolveSessionRowInteractionPolicy } from './row/resolveSessionRowInteractionPolicy';
import { SESSION_LIST_SHEET_INSET_PX } from './sessionListStyles';
import { resolveSessionItemTagCollections } from './sessionTagUtils';
import { planSessionTagDisplay } from './sessionTagPlacement';
import { EntityDragGrip } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { GlassSurface, useContainingGlassSurfaceGroup } from '@/components/ui/glass/GlassSurface';
import { useGlassMaterialColorResolver } from '@/components/ui/glass/useGlassSurfaceColor';
import { useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import type { SessionListRowViewModel } from './sessionListRowViewModels';
import { useSessionRowAppearanceMenu, type SetSessionAppearance } from './row/actionMenu/useSessionRowAppearanceMenu';
import { resolveSessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import type { SessionListGuardState } from '@/sync/domains/session/listing/sessionListRenderable';
import { GuardCountdown } from '@/components/machines/guard/GuardCountdown';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { useSessionStopComputer } from '@/components/sessions/actions/useSessionStopComputer';
import { useAccountSessionFollowEditorHost } from '@/components/sessions/follow/useAccountSessionFollowEditorHost';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_PIN_ID,
    SESSION_ACTION_TALK_ID,
    SESSION_ACTION_UNPIN_ID,
} from '@/components/sessions/actions/sessionActionIds';
import { listVisibleSessionActionIds } from '@/components/sessions/actions/sessionActionAvailability';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { SessionListSelectionCheckbox } from './selection/SessionListSelectionCheckbox';
import { useOptionalSessionListJumpActive, useOptionalSessionListSelectionRow } from './selection/SessionListSelectionContext';
import { resolveSessionListSelectionPointerAction } from './selection/sessionListSelectionPointer';
import { useSessionRowActionMenu } from './row/actionMenu/useSessionRowActionMenu';
import type { SessionRowGoToProject, SessionRowSectionMove, SessionRowSpaceMembership } from './useSessionListRowMoveActionHandlers';
import { formatSessionAttentionReminderDateTime } from '@/components/reminders/laterMenu/sessionAttentionReminderAction';
import {
    buildSessionDebugInformationForSession,
} from '@/components/sessions/debug/sessionDebugInformation';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { copySessionDebugInformationToClipboard, isSessionCopyActionId } from '@/components/sessions/debug/sessionDebugClipboard';
import {
    createSessionCopyMenuItem,
} from '@/components/sessions/debug/sessionDebugMenuItem';
import {
    storage, useStorage,
    useActiveServerAccountScope,
    useLocalSetting,
    useSetting,
} from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import type { SessionActionExecutionOperations } from '@/components/sessions/actions/sessionActionTypes';
import { readSessionListDisplayModelId } from './sessionListRowViewModels';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { ExternalSessionIdentityPresentation } from '../presentation/externalSessionIdentityPresentation';
import {
    normalizeSessionListIdentityDisplay,
    SessionListIdentity,
    type SessionListIdentityDisplay,
} from './SessionListIdentity';
import { classifyBotActivity, type BotActivity } from '@/components/sessions/bots/botActivity';
import { Icon } from '@/components/ui/icons/Icon';
import { IconsBesideLabel } from '@/components/ui/icons/IconsBesideLabel';
import { RowSwipeAction } from '@/components/ui/lists/RowSwipeAction';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useWorkspaceFavicon } from './useWorkspaceFavicon';
import { Modal } from '@/modal';
import { HappyError } from '@/utils/errors/errors';
import { canForkConversation } from '@/sync/domains/sessionFork/forkUiSupport';
import { useSessionForksByRecap } from '@/components/sessions/fork/useSessionForksByRecap';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { useCurrentProjectedAgentCapabilities } from '@/agents/hooks/useCurrentProjectedAgentCapabilities';
import type { CurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { resolveMachineTargetForSessionFromState } from '@/sync/ops/sessionMachineTarget';
import { selectSessionViewShellSessionForRouteState } from './sessionViewStableSession';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useSessionListRowDraftPreview, type SessionListRowDraftPreviewSource } from './useSessionListRowExistingDraft';
import type { SessionForkReplaySettingsSource } from '@/sync/domains/sessionFork/resolveSessionForkReplayOptions';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

const SESSION_ROW_ORGANIZE_LIST_MENU_ITEM_ID = 'session.organizeList';

const CONTEXT_MENU_LONG_PRESS_DELAY_MS = 350;
const CONTEXT_MENU_PRESS_SUPPRESSION_TIMEOUT_MS = 600;
const SESSION_DELETE_DRAFT_MENU_ITEM_ID = 'session-draft.delete';

let sessionForkStrategyFlowModulePromise:
    Promise<typeof import('@/components/sessions/fork/openSessionForkStrategyFlow')> | null = null;

function loadSessionForkStrategyFlowModule() {
    if (!sessionForkStrategyFlowModulePromise) {
        sessionForkStrategyFlowModulePromise = import(
            '@/components/sessions/fork/openSessionForkStrategyFlow'
        ).catch((error: unknown) => {
            sessionForkStrategyFlowModulePromise = null;
            throw error;
        });
    }
    return sessionForkStrategyFlowModulePromise;
}

function preloadSessionForkStrategyFlowModule(): void {
    void loadSessionForkStrategyFlowModule().catch(() => undefined);
}

/**
 * `storage.sessions` is the hydrated entity owner for the focused Home only. A
 * row addressed to another Home shares its Session ID space, so it must not
 * borrow the focused Home's same-ID entity for Fork or debug metadata. The
 * canonical route-state selector already fails closed on that mismatch; an
 * unqualified row keeps its current unscoped behavior.
 */
function readHydratedSessionForRow(sessionId: string, serverId: string | null | undefined): Session | null {
    return selectSessionViewShellSessionForRouteState(storage.getState(), sessionId, serverId ?? null);
}

export type SessionItemBaseProps = Readonly<{
    embedded?: boolean;
    session: Session | SessionListRenderableSession;
    serverId?: string;
    serverName?: string;
    currentUserId?: string | null;
    showServerBadge?: boolean;
    pinned?: boolean;
    onTogglePinned?: (() => void) | null;
    tags?: string[];
    allKnownTags?: string[];
    onSetTags?: ((tags: readonly string[], mode: SessionTagLabelMode) => void) | null;
    tagsEnabled?: boolean;
    /** The list's canonical session-colour writer; absent hides the row's colour action. */
    onSetSessionAppearance?: SetSessionAppearance | null;
    selectionKey?: string | null;
    /** Canonical rendered occurrence; selectionKey remains the Session entity. */
    occurrenceId?: string;
    /** The signed Home deadline, formatted by the Leaving view for this list row. */
    leavingLabel?: string | null;
    /** The row is the Needs you shelf's mirror: its heading already says so, so the opt-in highlight stays off. */
    inAttentionShelf?: boolean;
    selected?: boolean;
    compact?: boolean;
    compactMinimal?: boolean;
    /** Level under a lead in the `manager` tree (ORC §3.8); 0 or absent draws the row at its own level. */
    reportsDepth?: number;
    /** First / last report of its lead (the list model's facts): the guide line fades in / out at these ends only. */
    reportsFirst?: boolean;
    reportsLast?: boolean;
    /** Tree steps from the list's folders (`resolveSessionListTreeLevel`): a Project group's row stands one step in. */
    treeLevel?: number;
    /** A lead whose reports are nested under it in this list: their fold state (lab `b-launch N`). */
    reportsDisclosure?: 'collapsed' | 'expanded';
    /** Writes the explicit local fold choice for the lead's list node. */
    onSetReportsCollapsed?: (nodeId: string, collapsed: boolean) => void;
    onMoveToFolder?: () => void;
    /** Move to section as the row menu's submenu (lab `clsections:menu`). */
    sectionMove?: SessionRowSectionMove;
    spaceMembership?: SessionRowSpaceMembership;
    goToProject?: SessionRowGoToProject;
    onMoveToWorkspaceRoot?: () => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    onDeleteDraft?: () => void | Promise<void>;
    /** Where the row's draft preview text is read; absent for rows drawn without a listed draft. */
    draftPreview?: SessionListRowDraftPreviewSource;
    /** Phone Organize mode: the grip's drag gesture (K1). Desktop rows carry the whole row instead. */
    dragGripGesture?: GestureType;
    isBeingDragged?: boolean;
    /** The row can be carried at all (the list's organization and order rules allow it). */
    dragEnabled?: boolean;
    /** The phone list is in its Organize mode, so the row shows its grip instead of swipe/long-press. */
    organizeMode?: boolean;
    nativeContextMenuOpen?: boolean;
    onNativeContextMenuOpenChange?: (next: boolean) => void;
    rowAttentionAnimationEnabled?: boolean;
    agentSwitchingEnabled?: boolean;
    /**
     * The Bots roster's rows: Talk sits beside More on hover/focus (the shared `ui.session.talk`
     * action), in place of the list's tag and pin affordances.
     */
    showTalkAction?: boolean;
    /** The Bots roster's compact More menu (lab `b-rail M`) instead of the list's. */
    rowLayout?: SessionRowCustomLayout;
    sidebarRow?: boolean;
    statusWords?: boolean;
    actionMenuSurface?: 'rowMenu' | 'botsRoster';
    /** A Bot row's `botActivity` from the roster's own reading; its face shows it in the mouth. */
    botActivity?: BotActivity;
    /** Runs after the row opened its Session (a popover that hosts the row closes). */
    onOpened?: () => void;
    forkActionContext?: Readonly<{
        settings: SessionForkReplaySettingsSource | null;
        replayEnabled: boolean;
        executionRunsEnabled: boolean;
    }>;
}>;

export type SessionItemProps = SessionItemBaseProps & Readonly<{
    rowViewModel: SessionListRowViewModel;
    hideInactiveSessions?: boolean;
}>;

type SessionItemFollowTarget = Parameters<NonNullable<SessionActionExecutionOperations['openFollowEditor']>>[0];

type SessionItemContentProps = SessionItemBaseProps & Readonly<{
    sessionStatus: SessionStatus;
    externalSessionIdentity: ExternalSessionIdentityPresentation | null;
    externalAgent: NonNullable<SessionListRowViewModel['externalSessionRuntime']>['externalAgent'] | null;
    sessionNameResolved: string;
    isSessionIdentityLoading: boolean;
    /** Last meaningful activity, rendered by the age leaf on the shared clock. */
    activityAt: number | null;
    /** Whether that leaf follows the clock (false while the surface is frozen). */
    /** The guard's word replaces the activity time: "Stops in 4:52" (amber, a decision is open) or a quiet "Stopped". */
    guardState?: SessionListGuardState | null;
    hasUnreadMessages: boolean;
    /**
     * The row is in Needs attention only because the user asked for it. It says
     * why the row is still there and must not colour the title or the badge the
     * way an unread session does.
     */
    attentionStanding?: boolean;
    /**
     * The STORED standing bit, not the placement outcome above. The row action
     * menu must offer Remove for a session the user kept even while it is
     * currently placed for a stronger reason, so the action target reads this
     * and never `attentionStanding`.
     */
    isAttentionStanding?: boolean;
    /** Whether the Keep / Remove action means anything at all (attention band on). */
    attentionStandingEnabled?: boolean;
    rowAttentionAnimationEnabled: boolean;
    sessionListIdentityDisplay: SessionListIdentityDisplay;
    sessionListActiveColorMode: SessionListActiveColorModeV1;
    hideInactiveSessions: boolean;
    draft: SessionListRowViewModel['draft'];
    reminder: SessionListRowViewModel['reminder'];
    /** Effective colour (session override, else its project's). */
    appearanceColor: SessionListRowViewModel['appearanceColor'];
    /** P5 row context (lab `clctx`); absent for rows drawn outside the Sessions list. */
    rowContext?: SessionListRowViewModel['rowContext'];
    latestMessage?: string | null;
}>;

function hasPendingUserActionRequests(session: Session | SessionListRenderableSession): boolean {
    return 'hasPendingUserActionRequests' in session && session.hasPendingUserActionRequests === true;
}

function hasPendingPermissionRequests(session: Session | SessionListRenderableSession): boolean {
    return 'hasPendingPermissionRequests' in session && session.hasPendingPermissionRequests === true;
}

function normalizeFiniteCount(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.trunc(value))
        : null;
}

function mergePendingBlockedCount<T extends Session | SessionListRenderableSession>(
    session: T,
    pendingBlockedCount: number | null,
): T {
    if (pendingBlockedCount === null) return session;
    if (normalizeFiniteCount(session.pendingBlockedCount) === pendingBlockedCount) return session;
    return {
        ...session,
        pendingBlockedCount,
    };
}

function resolveSessionItemEffectiveSession(input: Readonly<{
    rowSession: SessionListRenderableSession;
    providedSession: Session | SessionListRenderableSession;
}>): Session | SessionListRenderableSession {
    if (input.providedSession.id !== input.rowSession.id) {
        return input.rowSession;
    }
    const providedBlockedCount = normalizeFiniteCount(input.providedSession.pendingBlockedCount);
    const rowBlockedCount = normalizeFiniteCount(input.rowSession.pendingBlockedCount);
    const pendingBlockedCount = providedBlockedCount ?? rowBlockedCount;
    if (
        hasPendingUserActionRequests(input.providedSession)
        && !hasPendingUserActionRequests(input.rowSession)
    ) {
        return mergePendingBlockedCount(input.providedSession, pendingBlockedCount);
    }
    if (
        hasPendingPermissionRequests(input.providedSession)
        && !hasPendingPermissionRequests(input.rowSession)
    ) {
        return mergePendingBlockedCount(input.providedSession, pendingBlockedCount);
    }
    return mergePendingBlockedCount(input.rowSession, pendingBlockedCount);
}

/** Further than any row's vertical inset reaches; the row's container clips the rail to the row's own box. */
const REPORTS_RAIL_OVERREACH_PX = 64;
/** The guide's fade at the first report's top and the last report's bottom. */
const REPORTS_RAIL_FADE_PX = 16;

const styles = StyleSheet.create((theme) => ({
    // An inner pill at the row's leading edge, outside navigation; it never fights the selected chip or
    // hover fill. Insets scale with the row height; the ink hairline keeps pale customs visible.
    appearanceStripe: {
        position: 'absolute',
        left: theme.space.s2,
        top: '28%',
        bottom: '28%',
        // Account for both inside edges so the sidebar keeps a 2px coloured fill.
        width: 2 + 2 * StyleSheet.hairlineWidth,
        borderRadius: 2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
    },
    // Rows lie flat on the column's plane (lab `clflat`): a group is its label and its rows, apart from
    // the next group by space alone. The row draws no sheet, border or shadow; its fill is its own.
    sessionItemContainer: {
        // The column's gutter (the shared column frame), where every navigation row's fill starts.
        marginHorizontal: SESSION_LIST_SHEET_INSET_PX,
        borderRadius: SESSION_LIST_ROW_SELECTION_RADIUS,
        overflow: 'hidden',
    },
    sessionItemContainerEmbedded: {
        marginHorizontal: 0,
        marginBottom: 0,
        overflow: 'hidden',
    },
    avatarLoadingMinimal: {
        width: SESSION_LIST_ROW_IDENTITY_METRICS.minimal.slotSize,
        height: SESSION_LIST_ROW_IDENTITY_METRICS.minimal.slotSize,
        borderRadius: 999,
        backgroundColor: theme.colors.surface.skeleton,
    },
    avatarLoadingMinimalNativePhone: {
        width: SESSION_LIST_ROW_IDENTITY_METRICS.minimalNativePhone.slotSize,
        height: SESSION_LIST_ROW_IDENTITY_METRICS.minimalNativePhone.slotSize,
        borderRadius: 999,
        backgroundColor: theme.colors.surface.skeleton,
    },
    reminderIndicator: {
        width: 20,
        height: 20,
        alignItems: 'center',
        justifyContent: 'center',
    },
    reminderIndicatorCompact: {
        width: 18,
        height: 18,
    },
    sessionTitleLoadingMinimal: {
        width: '56%',
        height: 12,
        borderRadius: 6,
        backgroundColor: theme.colors.surface.elevated,
    },
    // The `manager` tree: a report sits one step in, on its lead's quiet rail, one hairline down the reports with no
    // elbow (lab session-orchestration `list-L1`: `--faint`, which the lab lifts to `--line2` on dark).
    // The rail runs the report row's whole height, past the row's own top and bottom insets, so the reports read as one
    // continuous line rather than a dash per row; the row's container (`sessionItemContainer`) clips it to the row.
    reportsGutter: {
        alignSelf: 'stretch',
    },
    reportsConnector: {
        position: 'absolute',
        top: -REPORTS_RAIL_OVERREACH_PX,
        bottom: -REPORTS_RAIL_OVERREACH_PX,
        width: 10,
        borderLeftWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.subtle,
    },
    trailingMetaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s2,
    },
    rowActionsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: HAPPIER_COLLECTION_ROW_METRICS.actionGap,
    },
    rowActionIcon: {
        color: theme.colors.text.secondary,
    },
    tagsRow: {
        flexDirection: 'row',
        flexWrap: 'nowrap',
        overflow: 'hidden',
        gap: theme.space.s4,
        marginTop: 3,
    },
    tagsRowMinimal: {
        marginTop: 0,
    },
    tagsInlineRow: {
        alignItems: 'center',
        marginTop: 0,
        marginRight: theme.space.s4,
        maxWidth: 82,
    },
    tagChip: {
        borderRadius: 999,
        paddingHorizontal: theme.space.s6,
        paddingVertical: theme.space.s2,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        // Ink, not a plane colour: the chip reads on the navigation canvas and on a selected row alike.
        backgroundColor: theme.colors.surface.selected,
        maxWidth: 120,
    },
    tagChipMinimal: {
        paddingHorizontal: theme.space.s6,
        paddingVertical: 1,
        maxWidth: 96,
    },
    tagChipInline: {
        maxWidth: 74,
    },
    tagChipText: {
        ...Typography.variant('micro', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    tagChipInlineText: {
        borderRadius: 999,
        paddingHorizontal: theme.space.s6,
        paddingVertical: theme.space.s2,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        // Ink, not a plane colour: the chip reads on the navigation canvas and on a selected row alike.
        backgroundColor: theme.colors.surface.selected,
        color: theme.colors.text.secondary,
        fontSize: 13,
        lineHeight: 18,
        marginLeft: theme.space.s8,
        overflow: 'hidden',
    },
    statusTextQuiet: {
        color: theme.colors.text.secondary,
    },
    // The row's meta: the shared right-aligned tabular column, so times scan down the list.
    activityTime: {
        ...Typography.variant('micro'),
        color: resolveSessionRowPaint(theme, 'meta').foreground.color,
        ...HAPPIER_META_COLUMN_STYLE,
    },
    trailingStatusGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        flexShrink: 1,
        minWidth: 0,
    },
    // A status word stands clear of the title it follows; a lone mark sits at the trailing gap (owner 2026-11-11).
    trailingStatusGroupWithWord: {
        marginLeft: theme.space.s6,
    },
    // Too long for the row's status slot, it ends in an ellipsis; it never runs over the title.
    trailingStatusWord: {
        flexShrink: 1,
        minWidth: 0,
    },
    // A detail line's text (the draft being written): the lines' meta role, yielding to the line's count.
    detailLineText: {
        ...Typography.variant('meta'),
        flexShrink: 1,
        minWidth: 0,
    },
    // A line's compact details (lab scene 7 `.st-rt`): the count, the pull request, the changes, a plugin's mark.
    detailLineEnd: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    pluginMark: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 1,
        minWidth: 0,
    },
}));

const SessionItemContent = React.memo(
    ({
        embedded,
        session,
        serverId,
        serverName,
        currentUserId,
        showServerBadge,
        pinned,
        onTogglePinned,
        tags,
        allKnownTags,
        onSetTags,
        onSetSessionAppearance,
        tagsEnabled,
        selectionKey,
        occurrenceId,
        leavingLabel,
        inAttentionShelf,
        selected,
        compact,
        compactMinimal,
        reportsDepth,
        reportsFirst,
        reportsLast,
        treeLevel,
        reportsDisclosure,
        onSetReportsCollapsed,
        onMoveToFolder,
        sectionMove,
        spaceMembership,
        goToProject,
        onMoveToWorkspaceRoot,
        onMoveUp,
        onMoveDown,
        onDeleteDraft,
        draftPreview,
        dragGripGesture,
        isBeingDragged,
        dragEnabled = false,
        organizeMode = false,
        nativeContextMenuOpen,
        onNativeContextMenuOpenChange,
        agentSwitchingEnabled = false,
        showTalkAction = false,
        rowLayout, sidebarRow = true, statusWords,
        actionMenuSurface = 'rowMenu',
        botActivity,
        onOpened,
        forkActionContext,
        sessionStatus,
        externalSessionIdentity,
        externalAgent,
        sessionNameResolved: savedSessionName,
        isSessionIdentityLoading,
        activityAt,
        guardState,
        hasUnreadMessages,
        attentionStanding,
        isAttentionStanding,
        attentionStandingEnabled,
        rowAttentionAnimationEnabled,
        sessionListIdentityDisplay,
        sessionListActiveColorMode,
        hideInactiveSessions,
        draft,
        reminder,
        rowContext,
        latestMessage,
        appearanceColor,
    }: SessionItemContentProps) => {
        const router = useDestinationRouter();
        const commandBridge = useCurrentUiContextCommandBridge();
        const { theme } = useUnistyles();
        // A Project-led mark observes the Project's one shared favicon result (P5 U5): the visible Project
        // header owns the demand, so a row never resolves, retries or holds the request (`demand: false`).
        const rowFaviconSource = rowContext?.leadingMarkShowsProject
            ? rowContext.projectFaviconSource : null;
        const rowProjectFavicon = useWorkspaceFavicon({
            enabled: rowFaviconSource !== null,
            serverId: rowFaviconSource?.serverId ?? null,
            machineId: rowFaviconSource?.machineId ?? null,
            workspacePath: rowFaviconSource?.workspacePath ?? null,
            demand: false,
        });
        const workflowOccurrence = useWorkflowSessionOccurrence({
            sessionId: session.id, origin: session.origin, serverId,
            enabled: (reportsDepth ?? 0) > 0 && rowAttentionAnimationEnabled !== false
                && isSessionAwarenessContentReadableV1(sessionStatus.awareness.encryption),
        });
        // Until a Session has its own title, its tab, its header and this row name it alike: by the title owner's fallback.
        const sessionNameResolved = workflowOccurrence?.title
            ?? (isUntitledSessionName(savedSessionName) ? sessionDisplayTitle(session, serverId) : savedSessionName);
        const metadataUnavailable = 'metadataUnavailable' in session && session.metadataUnavailable === true;
        // An untitled Session's title is still coming only while its own turn runs; in any other state (waiting on its
        // person, finished, stopped, offline, only a background Run at work) it is settled and says its name.
        const titleLoading = workflowOccurrence?.title == null && (isSessionIdentityLoading
            || (!metadataUnavailable && ((isUntitledSessionName(savedSessionName) && sessionStatus.state === 'thinking')
                || (isSessionContentUnsettled(session) && savedSessionName === readSessionNameOnceRead(session)))));
        const mention = useEntityComposerMention();
        const mentionScope = useActiveServerAccountScope();
        const materialColor = useHappierMaterialColorResolver();
        const containingGroup = useContainingGlassSurfaceGroup();
        const mutedPaint = { backgroundColor: materialColor(theme.colors.surface.elevated) };
        const insetPaint = { backgroundColor: materialColor(theme.colors.surface.inset) };
        const uiFontScale = useLocalSetting('uiFontScale');
        const resolvedSession = session;
        const sessionId = String(resolvedSession?.id ?? '').trim();
        const resolvedSessionMetadata = React.useMemo(
            () => 'agentState' in resolvedSession
                ? readSessionOwnerMetadataView(resolvedSession)
                : resolvedSession.metadata,
            [resolvedSession],
        );
        // Null means the row's Agent is genuinely unknown. The avatar and logo
        // both degrade to their neutral mark; painting the default Agent's brand
        // on someone else's Session is a lie, not a fallback.
        const agentId = React.useMemo(
            () => readSessionRowPresentationAgentId(resolvedSession),
            [resolvedSession],
        );
        // The Session view's typed access-loss fact, read from the same owner,
        // so the row never says "Ready" beside a body that says access was removed.
        const machineAccessRemoved = useSessionMachineAccessRemoved(resolvedSession, serverId);
        const resolvedSelectionKey = selectionKey ?? '';
        const occurrenceTestId = occurrenceId ?? resolvedSession.id;
        const resolvedSelectionOccurrenceKey = occurrenceId ?? resolvedSelectionKey;
        const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
        const rowSelection = useOptionalSessionListSelectionRow(resolvedSelectionOccurrenceKey);
        const activePaint = useOptionalSessionListJumpActive(resolvedSelectionOccurrenceKey, selected === true);
        const rowSurfaceState = activePaint || rowSelection.isSelected ? 'selected' : 'default';
        // Metadata can remain unopened until this row is demanded. Its reserved
        // identity slots must stay quiet rather than running a presentation clock.
        const navigateToSession = useNavigateToSession();
        // Open in a kept tab or beside the focused pane, through the workspace owner (workspace lab O).
        const workspaceOpen = useWorkspaceOpenActions(buildScopedSessionRouteHref({
            sessionId: resolvedSession.id,
            serverId: serverId ?? null,
        }));
        const swipeableRef = React.useRef<RowSwipeableMethods | null>(null);
        const contextMenuAnchorRef = React.useRef<View>(null);
        // The row's picture: an accepted Pin to rail travels from here (lab `b-rail` signature move).
        const identityRef = React.useRef<View>(null);
        const followTriggerRef = React.useRef<React.ComponentRef<typeof Pressable>>(null);
        const [followEnabled, setFollowEnabled] = React.useState(false);
        const [followRequest, setFollowRequest] = React.useState<SessionItemFollowTarget | null>(null);
        const handleOpenFollowEditor = React.useCallback<NonNullable<SessionActionExecutionOperations['openFollowEditor']>>(
            async (target) => setFollowRequest(target),
            [],
        );
        const railPinSessionKey = serverId
            ? buildSessionOrganizationSessionKey(serverId, resolvedSession.id)
            : null;
        const railPinScope = React.useMemo<StorageSubscriptionScope | undefined>(
            () => railPinSessionKey ? { sessionOrganizationPinsBySessionKey: [railPinSessionKey] } : undefined,
            [railPinSessionKey],
        );
        const selectIsRailPinned = React.useCallback(
            (state: StorageState) => railPinSessionKey
                ? state.sessionOrganizationPinsBySessionKey[railPinSessionKey]?.railPinned === true
                : false,
            [railPinSessionKey],
        );
        const isRailPinned = useStorage(selectIsRailPinned, railPinScope);
        const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
        const [uncontrolledContextMenuOpen, setUncontrolledContextMenuOpen] = React.useState(false);
        const contextMenuOpen = nativeContextMenuOpen ?? uncontrolledContextMenuOpen;
        const setContextMenuOpen = onNativeContextMenuOpenChange ?? setUncontrolledContextMenuOpen;
        const hasTemporaryComputerAccess = useSessionStopComputer(resolvedSession, serverId, moreMenuOpen || contextMenuOpen);
        const sessionActionTarget = React.useMemo(() => createSessionActionTarget({
            session: resolvedSession,
            serverId: serverId ?? null,
            isConnected: sessionStatus.isConnected,
            hasTemporaryComputerAccess,
            currentUserId: currentUserId ?? null,
            isPinned: Boolean(pinned),
            isRailPinned,
            attentionStandingEnabled: attentionStandingEnabled === true,
            followEnabled,
            attentionStanding: isAttentionStanding === true,
        }), [
            attentionStandingEnabled,
            followEnabled,
            currentUserId,
            hasTemporaryComputerAccess,
            isAttentionStanding,
            isRailPinned,
            pinned,
            resolvedSession,
            serverId,
            sessionStatus.isConnected,
        ]);
        const isActiveSession = sessionActionTarget.isActive;
        // All layouts start with the shared title row. The additional lanes fit the facts they have.
        const rowLines = rowLayout ? readSessionRowLines(rowLayout) : compact ? compactMinimal ? 1 : 2 : 3;
        const canStopSession = sessionActionTarget.canStop;
        const canArchiveSession = sessionActionTarget.canArchive;
        const [isRowHovered, setIsRowHovered] = React.useState(false);
        const [isActionsHovered, setIsActionsHovered] = React.useState(false);
        const [keyboardFocusWithin, setKeyboardFocusWithin] = React.useState(false);
        const [tagMenuAnchor, setTagMenuAnchor] = React.useState<'action' | 'row' | null>(null);
        const tagMenuOpen = tagMenuAnchor !== null;
        const [snoozeOpen, setSnoozeOpen] = React.useState(false);
        const copyFeedback = useHappierCopyFeedback();
        const [rowWidth, setRowWidth] = React.useState<number | null>(null);
        const isWeb = Platform.OS === 'web';
        const touchPrimaryPointer = useHappierTouchPrimaryPointer(Platform.OS);
        const touchCompactRow = useTouchCompactRow(true);
        // A carried row is a quiet ghost of its place (lab E1 `.dd-src`): its actions can't be used mid-carry.
        // A touch screen has no hover to reveal a Bot roster row's Talk and More, so they stay beside it (lab b-rail Ap).
        // While choosing sessions a row is a choice: no actions over its title (lab list-sel).
        const touchRosterActions = showTalkAction && touchPrimaryPointer && !rowSelection.isSelectionMode;
        // Engaged: the pointer on the row or its actions, keyboard focus inside it, or one of its menus open. The
        // actions take the row's end or sit beside its request. A touch roster shows its actions at rest.
        const hoverEngaged = isWeb && isBeingDragged !== true && !touchRosterActions && !rowSelection.isSelectionMode
            && (isRowHovered || isActionsHovered || keyboardFocusWithin || tagMenuOpen || moreMenuOpen);
        const showRowActions = isBeingDragged !== true && (touchRosterActions || hoverEngaged);
        const rowActionIconColor = theme.colors.text.secondary;
        // Each action is the shared icon button at its drawn 24 px. Its hit area reaches half the real gap
        // to the neighbour beside it and stays inside the action band, never into the rows above and below.
        const rowActionButtonProps = {
            size: HAPPIER_COLLECTION_ROW_METRICS.actionPx,
            variant: 'plain',
            interactiveTargetEdgesPx: { leading: theme.space.s2 / 2, trailing: theme.space.s2 / 2, top: 0, bottom: 0 },
        } as const;
        const resolveSessionDebugInformation = React.useCallback(() => {
            const fullSession = readHydratedSessionForRow(resolvedSession.id, serverId);
            return buildSessionDebugInformationForSession(fullSession ?? resolvedSession);
        }, [resolvedSession, serverId]);
        const supportsPin = typeof onTogglePinned === 'function';
        const supportsTag = tagsEnabled === true && typeof onSetTags === 'function';
        const handleTogglePinnedAction = React.useCallback(() => {
            if (!onTogglePinned) return;
            void executeSessionAction({
                actionId: pinned ? SESSION_ACTION_UNPIN_ID : SESSION_ACTION_PIN_ID,
                target: sessionActionTarget,
                context: {
                    operations: {
                        setPinned: () => {
                            onTogglePinned();
                        },
                    },
                },
            });
        }, [onTogglePinned, pinned, sessionActionTarget]);
        const showTagAction = supportsTag && showRowActions;
        const talkActionVisible = showTalkAction && listVisibleSessionActionIds({ target: sessionActionTarget, surface: actionMenuSurface })
            .includes(SESSION_ACTION_TALK_ID);
        const handleTalkAction = React.useCallback(() => {
            fireAndForget(executeSessionAction({ actionId: SESSION_ACTION_TALK_ID, target: sessionActionTarget })
                .catch((error: unknown) => {
                    Modal.alert(t('common.error'), error instanceof HappyError ? error.message : t('errors.unknownError'));
                }), { tag: 'SessionItem.talk' });
        }, [sessionActionTarget]);
        const { activeTags, knownTags } = React.useMemo(() => resolveSessionItemTagCollections({
            tags,
            allKnownTags,
        }), [allKnownTags, tags]);
        const closeRowMenus = React.useCallback(() => {
            setMoreMenuOpen(false);
            setContextMenuOpen(false);
            setSnoozeOpen(false);
        }, [setContextMenuOpen]);
        const writeClipboard = useClipboardWrite(serverId ?? null, { enabled: contextMenuOpen || moreMenuOpen });
        const setAttentionMenuHeld = useSessionListAttentionActivity();
        const isSessionRow = !embedded && !draft;
        React.useLayoutEffect(() => {
            setAttentionMenuHeld(tagMenuOpen || moreMenuOpen || contextMenuOpen || snoozeOpen);
            if (isSessionRow) syncPerformanceTelemetry.recordAppPhase('rows-committed');
        }, [contextMenuOpen, isSessionRow, moreMenuOpen, setAttentionMenuHeld, snoozeOpen, tagMenuOpen]);
        const suppressNextPressRef = React.useRef(false);
        const contextMenuWasOpenRef = React.useRef(false);
        const clearSuppressionTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
        const contextMenuPressInTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
        const isBeingDraggedRef = React.useRef<boolean>(false);
        const suppressNextPressForPointerGesture = React.useCallback(() => {
            suppressNextPressRef.current = true;
            if (clearSuppressionTimeoutRef.current) {
                clearTimeout(clearSuppressionTimeoutRef.current);
            }
            clearSuppressionTimeoutRef.current = setTimeout(() => {
                suppressNextPressRef.current = false;
                clearSuppressionTimeoutRef.current = null;
            }, CONTEXT_MENU_PRESS_SUPPRESSION_TIMEOUT_MS);
        }, []);
        React.useEffect(() => () => {
            if (clearSuppressionTimeoutRef.current) {
                clearTimeout(clearSuppressionTimeoutRef.current);
                clearSuppressionTimeoutRef.current = null;
            }
        }, []);
        const clearContextMenuPressInTimer = React.useCallback(() => {
            if (!contextMenuPressInTimerRef.current) return;
            clearTimeout(contextMenuPressInTimerRef.current);
            contextMenuPressInTimerRef.current = null;
        }, []);
        React.useEffect(() => clearContextMenuPressInTimer, [clearContextMenuPressInTimer]);
        React.useEffect(() => {
            const wasBeingDragged = isBeingDraggedRef.current;
            const isReorderDragActive = isBeingDragged === true;
            isBeingDraggedRef.current = isReorderDragActive;
            // The whole desktop row is the drag source: the press that ends a carry must not also open it.
            if (Platform.OS === 'web' && dragEnabled && (isReorderDragActive || wasBeingDragged)) {
                suppressNextPressForPointerGesture();
            }
        }, [dragEnabled, isBeingDragged, suppressNextPressForPointerGesture]);
        const forkMenuOpen = forkActionContext != null && (moreMenuOpen || contextMenuOpen);
        const forkMenuTarget = React.useMemo(() => {
            if (!forkMenuOpen) return null;
            const currentSession = readHydratedSessionForRow(resolvedSession.id, serverId) ?? resolvedSession;
            const metadata = 'ownerMetadataView' in currentSession
                ? readSessionOwnerMetadataView(currentSession)
                : currentSession.metadata;
            const reachableMachine = resolveMachineTargetForSessionFromState(
                storage.getState(),
                serverId ? { serverId, sessionId: resolvedSession.id } : resolvedSession.id,
            );
            return {
                session: currentSession,
                serverId: serverId ?? null,
                machineId: readExternalSessionLink(metadata)?.machineId ?? reachableMachine?.machineId ?? metadata?.machineId ?? null,
                agentId: resolveAgentIdFromSessionMetadata(metadata),
            };
        }, [forkMenuOpen, resolvedSession, serverId]);
        const [forkMenuProjection, setForkMenuProjection] = React.useState<SessionItemForkProjection | null>(null);
        const currentAgentCapabilities = forkMenuProjection && forkMenuProjection.target === forkMenuTarget
            ? forkMenuProjection.capabilities
            : null;
        const forkByRecap = useSessionForksByRecap(forkMenuTarget?.session, forkMenuTarget?.serverId, forkMenuTarget?.machineId);
        const showForkAction = forkActionContext != null && canForkConversation({
            session: forkMenuTarget?.session ?? resolvedSession,
            byRecap: forkByRecap,
            replayEnabled: forkActionContext.replayEnabled,
            agentSwitchingEnabled,
            currentAgentCapabilities,
        });
        const handleRowPointerEnter = React.useCallback(() => {
            if (showForkAction) {
                preloadSessionForkStrategyFlowModule();
            }
            setIsRowHovered(true);
        }, [showForkAction]);

        const handleRowPointerLeave = React.useCallback(() => {
            setIsRowHovered(false);
            setIsActionsHovered(false);
        }, []);

        // The browser reports no "leave" when the row moves away under the pointer (unpin, reorder), nor when one of
        // its menus, drawn elsewhere in the page, closes under it. The next place the pointer is over tells.
        const hoveredRowRef = React.useRef<Element | null>(null);
        const handleRowPointerOver = React.useCallback((event: PointerEvent) => {
            const row: unknown = event.currentTarget;
            const target: unknown = event.target;
            if (!(row instanceof Element) || !(target instanceof Node) || !row.contains(target)) return;
            hoveredRowRef.current = row;
            setIsRowHovered(true);
        }, []);
        React.useEffect(() => {
            const page = hoveredRowRef.current?.ownerDocument;
            if (!page || !isRowHovered) return;
            const handleDocumentPointerOver = (event: globalThis.PointerEvent) => {
                if (event.target instanceof Node && hoveredRowRef.current?.contains(event.target) === false) handleRowPointerLeave();
            };
            page.addEventListener('pointerover', handleDocumentPointerOver);
            return () => page.removeEventListener('pointerover', handleDocumentPointerOver);
        }, [handleRowPointerLeave, isRowHovered]);

        // Keyboard focus inside the row engages it as hover does; a pointer click's focus (not :focus-visible) does not,
        // so a clicked row leaves no actions behind. Moving focus onto the row's own actions keeps it engaged.
        const handleRowFocus = React.useCallback((event: { nativeEvent?: { target?: unknown } }) => {
            const target = event.nativeEvent?.target as { matches?: (selector: string) => boolean } | undefined;
            if (target?.matches?.(':focus-visible') === true) setKeyboardFocusWithin(true);
        }, []);
        const handleRowBlur = React.useCallback((event: BlurEvent) => {
            // Web only: RNW forwards the DOM FocusEvent, whose `relatedTarget` RN's event type does not declare.
            const nativeEvent: object | undefined = event.nativeEvent;
            const next = nativeEvent && 'relatedTarget' in nativeEvent ? nativeEvent.relatedTarget : undefined;
            const root: object | null | undefined = event.currentTarget;
            if (next && root && 'contains' in root && typeof root.contains === 'function' && root.contains(next) === true) return;
            setKeyboardFocusWithin(false);
        }, []);

        const handleActionsHoverIn = React.useCallback(() => {
            setIsActionsHovered(true);
        }, []);

        const handleActionsHoverOut = React.useCallback(() => {
            setIsActionsHovered(false);
        }, []);

        const handleRowLayout = React.useCallback((event: LayoutChangeEvent) => {
            const nextWidth = event.nativeEvent.layout.width;
            setRowWidth((previousWidth) => {
                if (previousWidth !== null && Math.abs(previousWidth - nextWidth) < 1) {
                    return previousWidth;
                }
                return nextWidth;
            });
        }, []);

        const stopRowPressPropagation = React.useCallback((event: unknown) => {
            const e = event as any;
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            if (e && typeof e.preventDefault === 'function') e.preventDefault();
        }, []);

        const copyMenuItems = React.useMemo((): DropdownMenuItem[] => {
            if (!contextMenuOpen && !moreMenuOpen) return [];
            return [createSessionCopyMenuItem({ iconColor: rowActionIconColor, information: resolveSessionDebugInformation() })];
        }, [contextMenuOpen, moreMenuOpen, resolveSessionDebugInformation, rowActionIconColor]);
        const deleteDraft = React.useCallback(async () => {
            if (!draft || !onDeleteDraft) return;
            try {
                await onDeleteDraft();
            } catch {
                Modal.alert(t('common.error'), t('errors.unknownError'));
            }
        }, [draft, onDeleteDraft]);
        const draftMenuItems = React.useMemo((): DropdownMenuItem[] => {
            if (!draft || !onDeleteDraft) return [];
            return [{
                id: SESSION_DELETE_DRAFT_MENU_ITEM_ID,
                testID: `session-draft-delete:existing-session:${occurrenceTestId}`,
                title: t('sessionDrafts.delete.action'),
                icon: <Icon name="trash" size={16} color={rowActionIconColor} />,
            }];
        }, [draft, onDeleteDraft, occurrenceTestId, rowActionIconColor]);
        const openForkFlow = React.useCallback(() => {
            if (!forkMenuTarget) return;
            fireAndForget((async () => {
                const { openSessionForkStrategyFlow } = await loadSessionForkStrategyFlowModule();
                openSessionForkStrategyFlow({
                    commandBridge,
                    navigation: router,
                    sessionId: resolvedSession.id,
                    forkSupportSource: forkMenuTarget.session,
                    serverId: serverId ?? null,
                    machineId: forkMenuTarget.machineId,
                    forkPoint: { type: 'latest' },
                    settings: forkActionContext?.settings ?? null,
                    replayEnabled: forkActionContext?.replayEnabled === true,
                    executionRunsEnabled: forkActionContext?.executionRunsEnabled === true,
                    agentSwitchingEnabled,
                    currentAgentCapabilities,
                    navigateToSession: (childSessionId, options) => {
                        void navigateToSession(childSessionId, {
                            serverId: options?.serverId ?? serverId ?? undefined,
                        });
                    },
                    navigateToNewSession: (route) => {
                        router.push(route as never);
                    },
                });
            })(), { tag: 'SessionItem.openSessionForkStrategyFlow' });
        }, [
            agentSwitchingEnabled,
            commandBridge,
            currentAgentCapabilities,
            forkActionContext,
            forkMenuTarget,
            navigateToSession,
            router,
            resolvedSession.id,
            serverId,
        ]);
        const forkMenuItems = React.useMemo((): DropdownMenuItem[] => {
            if (!showForkAction) return [];
            return [{
                id: 'session.fork',
                title: t('sessionInfo.forkSession'),
                subtitle: undefined,
                icon: <Icon name="git-branch" size={16} color={rowActionIconColor} />,
            }];
        }, [rowActionIconColor, showForkAction]);
        // K1: on a phone the long-press menu is how a list enters Organize mode; it never lifts the row.
        const organize = useSessionListOrganizeMode();
        const organizeMenuItems = React.useMemo((): DropdownMenuItem[] => {
            if (!organize.available || organize.active || !dragEnabled) return [];
            return [{
                id: SESSION_ROW_ORGANIZE_LIST_MENU_ITEM_ID,
                title: t('entityDragDrop.organize.enter'),
                icon: <Icon name="dots-six-vertical" size={16} color={rowActionIconColor} />,
            }];
        }, [dragEnabled, organize.active, organize.available, rowActionIconColor]);
        const leadingMenuItems = React.useMemo(
            () => [...workspaceOpen.items, ...(mentionScope && mentionScope.serverId === serverId ? [{ id: 'entity.mentionInComposer', title: t('entityDragDrop.composer.mentionInComposer'),
                icon: <Icon name="at" size={16} color={rowActionIconColor} /> }] : []), ...draftMenuItems, ...forkMenuItems, ...organizeMenuItems],
            [draftMenuItems, forkMenuItems, organizeMenuItems, workspaceOpen.items, mentionScope, serverId, rowActionIconColor],
        );

        const handleSelectLeadingMenuItem = React.useCallback(async (itemId: string): Promise<boolean> => {
            if (workspaceOpen.select(itemId)) return true;
            if (itemId === 'entity.mentionInComposer' && mentionScope && mentionScope.serverId === serverId) {
                await mention({ kind: 'session', scope: mentionScope, address: { serverId, sessionId: resolvedSession.id } }, sessionNameResolved);
                return true;
            }
            if (itemId === SESSION_ROW_ORGANIZE_LIST_MENU_ITEM_ID) {
                organize.enter();
                return true;
            }
            if (itemId === SESSION_DELETE_DRAFT_MENU_ITEM_ID) {
                await deleteDraft();
                return true;
            }
            if (isSessionCopyActionId(itemId)) {
                const copy = copySessionDebugInformationToClipboard(resolveSessionDebugInformation(), itemId, writeClipboard);
                closeRowMenus();
                const copied = await copy;
                if (copied) {
                    copyFeedback.markCopied(resolvedSession.id);
                }
                return true;
            }
            if (itemId === 'session.fork') {
                openForkFlow();
                return true;
            }
            return false;
        }, [closeRowMenus, copyFeedback, deleteDraft, mention, mentionScope, openForkFlow, organize, resolvedSession.id, resolveSessionDebugInformation, writeClipboard, serverId, sessionNameResolved, workspaceOpen]);

        const handleEnterSelectionMode = React.useCallback(() => {
            if (!resolvedSelectionKey) return;
            rowSelection.replace();
        }, [resolvedSelectionKey, rowSelection]);

        const handleRowPress = React.useCallback((event?: GestureResponderEvent) => {
            if (suppressNextPressRef.current) {
                suppressNextPressRef.current = false;
                return;
            }

            const rawEvent = event as unknown as Record<string, unknown> | undefined;
            const nativeEvent = event?.nativeEvent as Record<string, unknown> | undefined;
            const shiftKey = rawEvent?.shiftKey === true || nativeEvent?.shiftKey === true;
            const ctrlKey = rawEvent?.ctrlKey === true || nativeEvent?.ctrlKey === true;
            const metaKey = rawEvent?.metaKey === true || nativeEvent?.metaKey === true;
            const selectionAction = resolvedSelectionKey
                ? Platform.OS === 'web'
                    ? resolveSessionListSelectionPointerAction({
                        isSelectionMode: rowSelection.isSelectionMode,
                        platform: resolveKeyboardPlatform(),
                        shiftKey,
                        ctrlKey,
                        metaKey,
                    })
                    : rowSelection.isSelectionMode
                        ? 'toggle'
                        : 'open'
                : 'open';

            if (selectionAction !== 'open') {
                stopRowPressPropagation(event);
                if (contextMenuOpen) {
                    setContextMenuOpen(false);
                }
                switch (selectionAction) {
                    case 'toggle':
                        rowSelection.toggle();
                        return;
                    case 'selectRange':
                        rowSelection.selectRange();
                        return;
                }
            }

            if (contextMenuOpen) {
                setContextMenuOpen(false);
            }
            navigateToSession(resolvedSession.id, serverId ? { serverId } : undefined);
            onOpened?.();
        }, [
            contextMenuOpen,
            navigateToSession,
            onOpened,
            resolvedSelectionKey,
            resolvedSession.id,
            rowSelection,
            serverId,
            setContextMenuOpen,
            stopRowPressPropagation,
        ]);

        const handleOpenFromMenu = React.useCallback(() => {
            navigateToSession(resolvedSession.id, serverId ? { serverId } : undefined);
            onOpened?.();
        }, [navigateToSession, onOpened, resolvedSession.id, serverId]);

        const appearanceMenu = useSessionRowAppearanceMenu({
            enabled: moreMenuOpen || contextMenuOpen,
            serverId: serverId ?? null,
            sessionId: resolvedSession.id,
            theme,
            effectiveColor: appearanceColor,
            onSetSessionAppearance,
        });
        const appearanceStripeColor = resolveSessionAppearanceColor(appearanceColor, theme);
        const {
            settle, reminderMenu, canRemind,
            tagMenuItems,
            handleTagMenuSelect,
            handleTagMenuCreate,
            moreMenuItems,
            handleMoreMenuSelect,
            contextMenuItems,
            handleContextMenuSelect,
            mutatingSession,
        } = useSessionRowActionMenu({
            appearance: appearanceMenu,
            closeMenus: closeRowMenus,
            target: sessionActionTarget,
            showTriageShortcuts: rowLayout !== undefined,
            onOpenFollowEditor: handleOpenFollowEditor,
            sessionName: sessionNameResolved,
            hideInactiveSessions: Boolean(hideInactiveSessions),
            iconColor: rowActionIconColor,
            activeTags,
            knownTags,
            tagsEnabled: tagsEnabled === true,
            onSetTags,
            onTogglePinned,
            leadingMenuItems,
            trailingMenuItems: copyMenuItems,
            onSelectLeadingMenuItem: handleSelectLeadingMenuItem,
            surface: actionMenuSurface,
            flightOriginRef: identityRef,
            onOpen: handleOpenFromMenu,
            onOpenedInSideChat: onOpened,
            onMoveToFolder,
            sectionMove,
            spaceMembership,
            goToProject,
            menuOpen: moreMenuOpen || contextMenuOpen || snoozeOpen,
            selectionModeAvailable: Boolean(resolvedSelectionKey),
            selectionModeActive: rowSelection.isSelectionMode,
            onEnterSelectionMode: handleEnterSelectionMode,
            touchPrimaryPointer,
            setContextMenuOpen,
            openTagsMenuFromContext: () => setTagMenuAnchor('row'),
            reminder,
        });

        const handleSwipeAction = React.useCallback(async () => {
            swipeableRef.current?.close();
            await handleMoreMenuSelect(SESSION_ACTION_ARCHIVE_ID);
        }, [handleMoreMenuSelect]);

        const rowAccessibilityActions = React.useMemo(() => {
            const actions: Array<{ name: string; label: string }> = [];
            if (typeof onMoveUp === 'function') {
                actions.push({ name: 'moveUp', label: t('common.moveUp') });
            }
            if (typeof onMoveDown === 'function') {
                actions.push({ name: 'moveDown', label: t('common.moveDown') });
            }
            if (typeof onMoveToFolder === 'function') {
                actions.push({ name: 'moveToFolder', label: t('sessionsList.moveToFolder') });
            }
            if (typeof onMoveToWorkspaceRoot === 'function') {
                actions.push({ name: 'moveToWorkspaceRoot', label: t('sessionsList.moveToWorkspaceRoot') });
            }
            if (draft && typeof onDeleteDraft === 'function') {
                actions.push({ name: 'deleteDraft', label: t('sessionDrafts.delete.action') });
            }
            return actions;
        }, [draft, onDeleteDraft, onMoveDown, onMoveToFolder, onMoveToWorkspaceRoot, onMoveUp]);

        const handleRowAccessibilityAction = React.useCallback((event: { nativeEvent?: { actionName?: string } }) => {
            switch (event.nativeEvent?.actionName) {
                case 'moveUp':
                    onMoveUp?.();
                    break;
                case 'moveDown':
                    onMoveDown?.();
                    break;
                case 'moveToFolder':
                    onMoveToFolder?.();
                    break;
                case 'moveToWorkspaceRoot':
                    onMoveToWorkspaceRoot?.();
                    break;
                case 'deleteDraft':
                    void deleteDraft();
                    break;
                default:
                    break;
            }
        }, [deleteDraft, onMoveDown, onMoveToFolder, onMoveToWorkspaceRoot, onMoveUp]);

        const canSettle = Boolean(rowLayout && settle);
        const canSnooze = Boolean(rowLayout && canRemind);
        const {
            swipeEnabled,
            showDragGrip,
            enableLongPressContextMenu,
            suppressNextPressOnNativeContextMenuOpen,
        } = React.useMemo(() => resolveSessionRowInteractionPolicy({
            platformOs: Platform.OS,
            touchPrimaryPointer,
            isActiveSession,
            canStopSession,
            canArchiveSession,
            hasLeadingActions: canSettle || canSnooze,
            contextMenuItemCount: contextMenuItems.length,
            contextMenuOpen,
            contextMenuWasOpen: contextMenuWasOpenRef.current,
            dragEnabled,
            organizeMode,
        }), [
            canArchiveSession,
            canSettle,
            canSnooze,
            canStopSession,
            contextMenuItems.length,
            contextMenuOpen,
            dragEnabled,
            isActiveSession,
            organizeMode,
            touchPrimaryPointer,
        ]);

        React.useEffect(() => {
            // When a context menu is opened by an external gesture (e.g. session list long-press),
            // Pressable may still fire `onPress` on touch-up. Suppress that navigation *once*,
            // but don't keep suppressing while the menu stays open (that would require extra taps).
            contextMenuWasOpenRef.current = contextMenuOpen;

            if (!suppressNextPressOnNativeContextMenuOpen) {
                return;
            }

            suppressNextPressRef.current = true;
            if (clearSuppressionTimeoutRef.current) {
                clearTimeout(clearSuppressionTimeoutRef.current);
            }
            clearSuppressionTimeoutRef.current = setTimeout(() => {
                suppressNextPressRef.current = false;
                clearSuppressionTimeoutRef.current = null;
            }, CONTEXT_MENU_PRESS_SUPPRESSION_TIMEOUT_MS);

            return () => {
                if (clearSuppressionTimeoutRef.current) {
                    clearTimeout(clearSuppressionTimeoutRef.current);
                    clearSuppressionTimeoutRef.current = null;
                }
            };
        }, [contextMenuOpen, suppressNextPressOnNativeContextMenuOpen]);

        const openContextMenuFromLongPress = React.useCallback(() => {
            clearContextMenuPressInTimer();
            if (!enableLongPressContextMenu || isBeingDraggedRef.current) return;
            suppressNextPressRef.current = true;
            setContextMenuOpen(true);
        }, [clearContextMenuPressInTimer, enableLongPressContextMenu, setContextMenuOpen]);

        const rowHasBackgroundWork = sessionStatus.state === 'background_active';
        const rowHasUnreadAttention = hasUnreadMessages || (rowHasBackgroundWork && hasSessionListUnreadAttention({
            hasUnreadMessages,
            personalAttentionReason: resolvedSession.viewer?.attention.primary,
        }));
        const pendingBlockedCount = resolvedSession.pendingBlockedCount ?? 0;
        const sourceTagChips = React.useMemo(() => {
            if (!tagsEnabled || activeTags.length === 0) return [];
            return activeTags.map((tag, index) => ({ key: `${tag}:${index}`, label: tag }));
        }, [activeTags, tagsEnabled]);
        const collectionRowDensity = resolveCollectionRowDensity('minimal');
        const workFacts = sessionWorkStatusFactsFromStatus(resolvedSession, sessionStatus);
        // A Bot's row in the Sessions list previews the Bot on hover (lab session-orchestration list-L1 hover); its
        // facts are the row's own (awareness, the request its status selected), read by the card only while it shows.
        const botHoverEnabled = isWeb && !touchPrimaryPointer && Boolean(resolvedSessionMetadata?.bot)
            && !workflowOccurrence && actionMenuSurface !== 'botsRoster';
        const botHoverFacts = React.useMemo<SessionBotRowHoverFacts | null>(() => botHoverEnabled ? {
            session: resolvedSession, serverId: serverId ?? null, name: sessionNameResolved,
            awareness: sessionStatus.awareness, request: workFacts.currentRequest,
        } : null, [botHoverEnabled, resolvedSession, serverId, sessionNameResolved, sessionStatus.awareness, workFacts.currentRequest]);
        // An ended Session's reason takes precedence over observations from its former writer.
        const endReasonKey = !session.active && session.lifecycleStateReason === MACHINE_DELETED_SESSION_LIFECYCLE_REASON ? 'session.machineDeleted'
            : machineAccessRemoved ? 'session.accessWithdrawn' : null;
        const sessionWorkStatus = workflowOccurrence?.lifecycle
            ? resolveWorkflowInvocationWorkStatus(workflowOccurrence.lifecycle, workflowOccurrence)
            : resolveWorkStatusTone({
                kind: 'session',
                facts: workFacts,
            });
        const workStatus = !endReasonKey && sessionWorkStatus.state === 'disconnected'
            && !isWorkStatusNeedsYou(sessionWorkStatus) && externalAgent && externalAgent.state !== 'unknown'
            ? resolveWorkStatusTone({ kind: 'external_agent', facts: { externalAgent, word: t(externalAgent.labelKey) } })
            : sessionWorkStatus;
        // The row's now line and count, as the awareness owner projected them (note > active task > goal; explicit count >
        // task list > managed Sessions; a completed count only while unread, D1; a note's own age only when it
        // predates the latest turn end, D4). A workflow step's row speaks its run instead.
        // Row details (View › Row details) choose whether these draw; rows outside the Sessions list keep both.
        const isCoordinator = deriveSessionCoordinatorV1(resolvedSession) === true;
        const asksTopic = isCoordinator ? sessionStatus.awareness.asksTopic : undefined;
        const nowLine = workflowOccurrence || rowContext?.currentWork === false ? undefined
            : asksTopic ? t('sessionWork.list.asksTopic', { topic: asksTopic })
            : presentSessionAwarenessNowLineV1(sessionStatus.awareness);
        const nowLineIsNote = !asksTopic && sessionStatus.awareness.nowLineKind === 'note';
        // A paused Bot starts nothing new until resumed (lab session-orchestration list-L1); its line says so before any other.
        const botPausedLine = resolvedSession.botPausedAt != null && Boolean(resolvedSessionMetadata?.bot)
            ? t('sessionWork.list.botPaused') : null;
        const noteSetAt = nowLine && nowLineIsNote ? sessionStatus.awareness.statusReasonSetAt ?? null : null;
        const rowProgress = workflowOccurrence || rowContext?.progress === false ? null : sessionStatus.awareness.progress ?? null;
        const runningWorkCount = workflowOccurrence ? undefined : sessionStatus.awareness.runningWorkCount;
        // The working Agents are counted only where the layout places them, from the headline the list already holds.
        const workingAgentCount = !rowLayout || rowLayout.hidden.includes('agents') || workflowOccurrence ? 0
            : countHeadlineLiveAgents('agentState' in resolvedSession
                ? readSessionAgentActivityHeadlineFromMetadata(resolvedSessionMetadata) : resolvedSession.agentActivityHeadline,
            () => readSessionRuntimeLostSinceMs(resolvedSession, Date.now()));
        const rowPresentation = resolveSessionRowPresentation({
            status: workStatus,
            endReason: endReasonKey ? t(endReasonKey) : null,
            requestRef: serverId && workFacts.currentRequestRef
                ? createCollectionSessionRequestRef({ serverId, sessionId: resolvedSession.id }, workFacts.currentRequestRef)
                : null,
        });
        const backgroundWorkAttentionMode = useSetting('sessionListBackgroundWorkAttentionModeV1');
        const backgroundWorkAttention = actionMenuSurface === 'rowMenu' && workStatus.state === 'background_active'
            ? resolveSessionListBackgroundWorkAttention({
                backgroundActive: rowHasBackgroundWork,
                hasUnreadMessages: rowHasUnreadAttention,
                mode: backgroundWorkAttentionMode,
            })
            : null;
        const showBackgroundUnreadStatus = backgroundWorkAttention?.attentionState === 'unread';
        const rowAttentionState = workStatus.state;
        const attentionIndicatorAnimationEnabled = rowAttentionAnimationEnabled && sessionStatus.isPulsing === true;
        const standingExplanation = attentionStanding === true && workStatus.state === 'waiting' && !workStatus.quietManualStanding
            ? t('status.keptInAttention') : '';
        const workStatusWord = workStatusWordStyle(workStatus.tone);
        // Title weight carries viewer news visually, including while another status owns the slot.
        const unreadLabel = rowHasUnreadAttention
            ? t(resolvedSession.viewer?.attention.reasons.includes('mentioned') ? 'status.mentioned' : 'status.unread')
            : undefined;
        const rowAttentionAccessibilityLabel = [rowPresentation.accessibilityStatusText,
            unreadLabel !== rowPresentation.accessibilityStatusText ? unreadLabel : undefined, standingExplanation]
            .filter(Boolean).join(', ');
        const rowIsWorking = workStatus.bucket === 'working';
        const normalizedReportsDepth = Math.min(Math.max(Math.trunc(reportsDepth ?? 0), 0), 3);
        // The folder steps and the report steps are one gutter: a report under a lead in a Project stands one step past it.
        const treeIndentSteps = Math.max(Math.trunc(treeLevel ?? 0), 0) + normalizedReportsDepth;
        const treeIndentPx = treeIndentSteps * resolveHappierCollectionTreeChildIndentPx();
        const reportsCollapsed = reportsDisclosure === 'collapsed';
        // The guide stands under the lead's icon column: the lead sits one step before this row, so its glyph centre is
        // (steps - 1) tree steps plus half a glyph box in. The first / last report's segment fades at its open end
        // (the overreach that bridges row insets is dropped there, so the mask ramps over the row's own edge); a middle
        // segment is solid so the reports read as one line. Native keeps the solid line (no CSS mask).
        const reportsConnectorPlacement = {
            left: (treeIndentSteps - 1) * resolveHappierCollectionTreeChildIndentPx() + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox / 2,
            ...(reportsFirst ? { top: 0 } : null),
            ...(reportsLast ? { bottom: 0 } : null),
            ...(Platform.OS === 'web'
                ? resolveVerticalScrollEdgeMaskStyle({ top: reportsFirst === true, bottom: reportsLast === true, left: false, right: false },
                    { fadeSize: REPORTS_RAIL_FADE_PX })
                : null),
        };
        const liveReportCount = readSessionLiveManagedSessionCountV1(resolvedSession.managedSessions);
        // One count for any Session (the lead's reports chip drawing): after the title on one-line rows, at the end of
        // line 2 from Lines 2 up, so it never moves between lines.
        const progressChip = hasSessionRowProgressChip(rowProgress, resolvedSession.managedSessions) ? (
            <SessionRowProgressChip sessionId={resolvedSession.id} occurrenceId={occurrenceId}
                progress={rowProgress} runningWorkCount={runningWorkCount} reports={resolvedSession.managedSessions} />
        ) : null;
        const reportsDisclosureControl = reportsDisclosure && onSetReportsCollapsed ? (
            <SessionRowReportsDisclosure
                sessionId={resolvedSession.id}
                occurrenceId={occurrenceId}
                nodeId={occurrenceId ?? buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: resolvedSession.id })}
                name={sessionNameResolved}
                count={liveReportCount}
                collapsed={reportsCollapsed}
                onSetCollapsed={onSetReportsCollapsed}
            />
        ) : null;
        // The one derivation the Only-coordinators filter uses; the row reads it, never a stored flag.
        const reportsAccessibilityLabel = [
            normalizedReportsDepth > 0 ? t('sessionWork.list.level', { level: normalizedReportsDepth + 1 }) : null,
            isCoordinator ? t('sessionWork.list.coordinator') : null,
            liveReportCount > 0
                ? t('sessionWork.list.subSessions', { count: liveReportCount })
                : null,
        ].filter(Boolean).join('. ');
        const noteDate = noteSetAt === null ? null : new Date(noteSetAt);
        const noteTimeLabel = noteDate && Number.isFinite(noteDate.getTime())
            ? t('status.updatedAtTime', { time: formatWithCachedDateTimeFormatter(noteDate, undefined, {
                year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            }) }) : null;
        const homeQualifier = showServerBadge ? serverName : undefined;
        const rowAccessibilityLabel = [sessionNameResolved, leavingLabel, homeQualifier, rowContext?.accessibleLabel, reportsAccessibilityLabel, rowAttentionAccessibilityLabel,
            draft?.hasPreview ? t('sessionDrafts.badge') : null,
            botPausedLine,
            nowLine ? [nowLine, noteTimeLabel].filter(Boolean).join(', ') : null,
            (rowLayout ? !rowLayout.hidden.includes('latestMessage') : rowLines > 1) ? latestMessage : null,
            !progressChip && runningWorkCount ? t('sessionWork.strip.stillWorking', { count: runningWorkCount }) : null,
            workingAgentCount > 0 ? `${t('sessionRowLayout.slotAgents')}: ${workingAgentCount}` : null,
            rowProgress ? describeSessionRowProgress(rowProgress) : null,
            isSessionIdentityLoading ? null : describeSessionRowScm(rowContext?.pullRequest ?? null, rowContext?.changes ?? null),
            isSessionIdentityLoading ? null : rowContext?.pluginContext ?? null,
            isSessionIdentityLoading ? null : rowContext?.pluginMark ?? null]
            .filter((value): value is string => Boolean(value?.trim()))
            .join('. ');
        const hasRequestControl = rowPresentation.requestRef !== null;
        const rowMarkPlacement = React.useMemo(() => ({ unreadInTitle: rowHasUnreadAttention }), [rowHasUnreadAttention]);
        const rowStatusMark = resolveWorkStatusRowMark(workStatus, rowMarkPlacement);
        // The opt-in needs-you highlight (owner ruling 2026-11-01): only a row that needs the person, outside the
        // Needs you shelf; its motion stops once the row is opened (its news read) and runs only while on screen.
        const needsYouHighlighted = isWorkStatusNeedsYou(workStatus) && inAttentionShelf !== true;
        const needsYouHighlight = React.useMemo(() => needsYouHighlighted
            ? { unopened: rowHasUnreadAttention, visible: rowAttentionAnimationEnabled !== false } : null,
        [needsYouHighlighted, rowAttentionAnimationEnabled, rowHasUnreadAttention]);
        // With status words enabled, a state with a word of its own says it,
        // in its tone, before its mark; a calm row then shows its word instead of its age.
        const openSnooze = () => {
            swipeableRef.current?.close();
            setSnoozeOpen(true);
        };
        const actionableStatus = hasRequestControl || isWorkStatusNeedsYou(workStatus);
        const { visible: statusVisible, showWord: statusHasWord, showMark: showTrailingMark } =
            projectSessionRowStatus(rowLayout, workStatus,
                showBackgroundUnreadStatus || (statusWords ?? rowContext?.statusWords) === true, actionableStatus);
        // A detached Session's word is only when it was last seen, which the row's own age says short.
        const detachedStatus = !workflowOccurrence && workStatus === sessionWorkStatus && workStatus.state === 'disconnected';
        const ageAvailable = statusVisible && rowLayout?.statusForm !== 'hideAge' && activityAt !== null;
        const showTrailingStatusWord = statusHasWord && !(detachedStatus && ageAvailable);
        // "Permission required" and "Action required" never fit the slot; a short word does. The accessible name keeps the sentence.
        const requestLabelKey = !workflowOccurrence?.lifecycle && workStatus === sessionWorkStatus ? workFacts.statusLabelKey : undefined;
        const shortRequestWord = requestLabelKey === 'status.permissionRequired' ? t('newSession.startAs.permission')
            : requestLabelKey === 'status.actionRequired' ? t('inbox.needsYou') : null;
        const showTrailingAttentionIndicator = (showTrailingMark && rowStatusMark !== 'none')
            || ((statusVisible || actionableStatus) && showTrailingStatusWord);
        // One status slot (calm ruling 2026-11-01): the row's mark, or its age when the row is calm. A row that needs
        // the person says both, the amber dot before how long it waits (lab first-open-1118, 12 December).
        const trailingAttentionReplacesTime = showTrailingAttentionIndicator
            && (rowStatusMark !== 'attention' || showTrailingStatusWord);
        const trailingStatusWord = showTrailingStatusWord ? (
            <WorkStatusRowWord status={workStatus} seed={resolvedSession.id}>{(word) => (
                <Text {...{ dataSet: themeSurfaceDataSet('session-row', 'status', rowSurfaceState) }}
                    testID={`session-list-status-word-${occurrenceTestId}`} variant="meta" numberOfLines={1}
                    style={[styles.trailingStatusWord, workStatusWord ?? styles.statusTextQuiet,
                        themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'session-row', part: 'status', state: rowSurfaceState } : undefined)]}>
                    {showBackgroundUnreadStatus ? t('status.unread') : detachedStatus ? t('status.offline') : shortRequestWord !== null ? shortRequestWord : workflowOccurrence || endReasonKey || sessionStatus.nextRetryAtMs === undefined ? word : (
                        <RetryStatusText nextRetryAtMs={sessionStatus.nextRetryAtMs} fallback={word} timeOnly />
                    )}
                </Text>
            )}</WorkStatusRowWord>
        ) : null;
        const trailingStatusGlyph = showTrailingAttentionIndicator ? (
            <View style={[styles.trailingStatusGroup, trailingStatusWord ? styles.trailingStatusGroupWithWord : null]}>
                {trailingStatusWord}
                {showTrailingMark ? <WorkStatusRowMark
                    status={workStatus}
                    testIDSuffix={`${occurrenceTestId}-trailing`}
                    animationEnabled={attentionIndicatorAnimationEnabled}
                    needsYouHighlight={needsYouHighlight}
                    placement={rowMarkPlacement}
                /> : null}
            </View>
        ) : null;
        // An amber slot answers (lab `clstatus`): it opens the request itself, beside the row's navigation.
        const trailingStatusSlot = trailingStatusGlyph && rowPresentation.requestRef ? (
            <CollectionRequestPeek
                request={rowPresentation.requestRef}
                description={sessionNameResolved}
                testID={`session-row-request-peek-${occurrenceTestId}`}
            >
                {trailingStatusGlyph}
            </CollectionRequestPeek>
        ) : trailingStatusGlyph;
        // Hovering swaps the trailing children (time for row actions) in the same parent; the key keeps this
        // one slot mounted across that swap, so its hover rest, open peek and mark animation survive it.
        const trailingStatusKeyedSlot = <React.Fragment key="trailing-status">{trailingStatusSlot}</React.Fragment>;
        const showTrailingGuardWord = Boolean(guardState) && !trailingAttentionReplacesTime;
        // A one-line row has no line for its end reason, so the reason takes the age's place (fix 7, 138).
        const showTrailingEndReason = rowLines === 1 && rowPresentation.endReason !== null && !trailingAttentionReplacesTime
            && !showTrailingGuardWord;
        const showTrailingActivityTime = ageAvailable && !trailingAttentionReplacesTime && !showTrailingGuardWord
            && !showTrailingEndReason;
        const hasTrailingMeta = showTrailingAttentionIndicator || showTrailingActivityTime || showTrailingGuardWord
            || showTrailingEndReason;
        // Auto and every Agent- or Project-led choice lead with the Agent's mark (lab `clctx:marks`) until the
        // row's Project favicon reaches it; an explicit Avatar or None stays as chosen.
        // The list's row context resolves the person's full choice per row (P5); other hosts keep their own.
        const storedIdentityDisplay: string = rowContext ? rowContext.leadingMark : sessionListIdentityDisplay;
        const resolvedSessionListIdentityDisplay: 'avatar' | 'agentLogo' | 'project' | 'projectWithAgent' | 'none' =
            storedIdentityDisplay === 'none' || storedIdentityDisplay === 'avatar'
                || storedIdentityDisplay === 'project' || storedIdentityDisplay === 'projectWithAgent'
                ? storedIdentityDisplay : 'agentLogo';
        const shouldRenderSessionListIdentity = resolvedSessionListIdentityDisplay !== 'none';
        const shouldRenderSelectionCheckbox = Boolean(resolvedSelectionKey)
            && (rowSelection.isSelectionMode || rowSelection.isSelected);
        const shouldRenderSessionListAvatar = resolvedSessionListIdentityDisplay === 'avatar';
        const tagDisplayPlan = React.useMemo(() => (
            planSessionTagDisplay({
                density: 'minimal',
                tags: sourceTagChips,
                rowWidth,
                hasTrailingMeta,
                hasRowActions: touchRosterActions,
                hasLeadingIdentity: shouldRenderSessionListIdentity || shouldRenderSelectionCheckbox,
            })
        ), [hasTrailingMeta, rowWidth, shouldRenderSelectionCheckbox, shouldRenderSessionListIdentity, touchRosterActions, sourceTagChips]);
        const tagChips = tagDisplayPlan.chips;
        const showTagChips = tagChips.length > 0;
        const showInlineTagChips = showTagChips && tagDisplayPlan.placement === 'inline';
        const showBelowTagChips = showTagChips && tagDisplayPlan.placement === 'below';
        const identityMetrics = resolveSessionListRowIdentityMetrics({
            density: 'minimal',
            readableNativePhoneMinimal: touchCompactRow,
        });
        const avatarSize = identityMetrics.slotSize;
        const agentLogoSize = identityMetrics.agentLogoSize;
        const sessionTitleColorRole = resolveSessionRowTitleColorRole({
            mode: normalizeSessionListActiveColorMode(sessionListActiveColorMode),
            selected: activePaint || rowSelection.isSelected,
            isSessionActive: resolvedSession.active === true,
            status: workStatus,
            titleTone: rowPresentation.titleTone,
            roster: actionMenuSurface === 'botsRoster',
            unread: rowHasUnreadAttention,
            hovered: isWeb && isRowHovered,
        });
        const sessionTitleColor = sessionRowTitleInk(theme.colors, sessionTitleColorRole);
        const renderTagChipRow = (placement: 'below' | 'inline') => (
            <View
                testID={`session-item-tags-${placement}-${occurrenceTestId}`}
                style={[
                    styles.tagsRow,
                    placement === 'inline' ? styles.tagsInlineRow : null,
                    styles.tagsRowMinimal,
                ]}
            >
                {tagChips.map((tag) => (
                    <View
                        key={tag.key}
                        style={[
                            styles.tagChip,
                            styles.tagChipMinimal,
                            placement === 'inline' ? styles.tagChipInline : null,
                        ]}
                    >
                        <Text style={styles.tagChipText} numberOfLines={1}>
                            {tag.label}
                        </Text>
                    </View>
                ))}
            </View>
        );
        // A touch roster shows its actions beside the status. On the web they appear over the title's end,
        // replacing passive status or sitting beside Review request.
        const rowActionButtons = showRowActions ? (<>
            {showTagAction ? (
                <DropdownMenu
                    open={tagMenuAnchor === 'action'}
                    onOpenChange={(open) => setTagMenuAnchor(open ? 'action' : null)}
                    items={tagMenuItems}
                    onSelect={handleTagMenuSelect}
                    onCreateItem={handleTagMenuCreate}
                    createItemDisplay={(query) => ({
                        title: `${t('dropdown.createItem.prefix')} ${query}`,
                        leftGap: 8,
                        rowContainerStyle: { paddingVertical: theme.space.s6 },
                        titleStyle: { fontSize: 14, lineHeight: 20 },
                        titleNode: (
                            <>
                                {t('dropdown.createItem.prefix')}
                                <RNText style={styles.tagChipInlineText} numberOfLines={1}>
                                    {query}
                                </RNText>
                            </>
                        ),
                        icon: <Icon name="plus" size={16} color={rowActionIconColor} />,
                    })}
                    placement="bottom"
                    popoverAnchorAlign="end"
                    variant="slim"
                    search={true}
                    searchPlaceholder={t('sessionTags.searchOrAddPlaceholder')}
                    emptyLabel={null}
                    showCategoryTitles={false}
                    matchTriggerWidth={false}
                    maxWidthCap={220}
                    popoverPortalWebTarget="body"
                    trigger={({ toggle }) => (
                        <IconButton
                            testID="session-item-tag-action"
                            {...rowActionButtonProps}
                            onPress={(e) => {
                                stopRowPressPropagation(e);
                                toggle();
                            }}
                            accessibilityLabel={t('sessionTags.editTagsLabel')}
                            icon={<TagIcon size={14} color={rowActionIconColor} />}
                        />
                    )}
                />
            ) : null}
            {talkActionVisible ? (
                <IconButton
                    testID="session-item-talk-action"
                    {...rowActionButtonProps}
                    onPress={(e) => {
                        stopRowPressPropagation(e);
                        handleTalkAction();
                    }}
                    accessibilityLabel={t('bots.talk', { name: sessionNameResolved })}
                    icon={<Icon name="microphone" size={14} color={rowActionIconColor} />}
                />
            ) : null}
            {supportsPin ? (
                <IconButton
                    testID="session-item-pin-action"
                    {...rowActionButtonProps}
                    onPress={(e) => {
                        stopRowPressPropagation(e);
                        handleTogglePinnedAction();
                    }}
                    accessibilityLabel={pinned ? t('sessionInfo.unpinSession') : t('sessionInfo.pinSession')}
                    icon={pinned ? (
                        <PinSlashIcon size={14} color={rowActionIconColor} />
                    ) : (
                        <PinIcon size={14} color={rowActionIconColor} />
                    )}
                />
            ) : null}
            {moreMenuItems.length > 0 ? (
                <DropdownMenu
                    open={moreMenuOpen}
                    onOpenChange={setMoreMenuOpen}
                    items={moreMenuItems}
                    onSelect={handleMoreMenuSelect}
                    placement="bottom"
                    popoverAnchorAlign="end"
                    variant="slim"
                    matchTriggerWidth={false}
                    showCategoryTitles={false}
                    popoverPortalWebTarget="body"
                    trigger={({ toggle }) => (
                        <IconButton
                            testID="session-item-more-menu"
                            {...rowActionButtonProps}
                            onPress={(e) => {
                                stopRowPressPropagation(e);
                                toggle();
                            }}
                            accessibilityLabel={t('common.moreActions')}
                            icon={<Icon name="dots-three" size={14} color={rowActionIconColor} />}
                        />
                    )}
                />
            ) : null}
        </>) : null;
        const triageButtons = rowLayout ? <>
            {canSettle ? <IconButton {...rowActionButtonProps} testID="session-row-settle"
                accessibilityLabel={t('inbox.work.rows.settle')} icon={<Icon name="check-circle" size={14} color={rowActionIconColor} />}
                onPress={event => { stopRowPressPropagation(event); void settle?.(); }} /> : null}
            {canSnooze ? <IconButton {...rowActionButtonProps} testID="session-row-snooze"
                accessibilityLabel={t('sessionsList.reminders.title')} icon={<Icon name="clock" size={14} color={rowActionIconColor} />}
                onPress={event => { stopRowPressPropagation(event); openSnooze(); }} /> : null}
        </> : null;
        const rowActionCount = Number(canSettle) + Number(canSnooze) + (showTagAction ? 1 : 0) + (talkActionVisible ? 1 : 0) + (supportsPin ? 1 : 0)
            + (moreMenuItems.length > 0 ? 1 : 0);
        // Where it runs, beyond what its group and leading mark already say (lab `clctx`; owner 11-19: a mark that
        // shows the Project is not repeated in words).
        const contextProjectLabel = !isSessionIdentityLoading && rowContext?.project
            && !(rowContext.project.yieldsToFavicon && rowProjectFavicon) ? rowContext.project.label : null;
        const contextCheckout = !isSessionIdentityLoading ? rowContext?.checkout ?? null : null;
        const lineTextScale = typeof uiFontScale === 'number' ? uiFontScale : undefined;
        // Line text: the draft being written, else the now line (or an external Session's own line), else the branch.
        const endReason = rowPresentation.endReason;
        const workText = endReason ? (
            <SessionRowLineText tone="secondary">{endReason}</SessionRowLineText>
        ) : botPausedLine ? (
            <SessionRowLineText testID={`session-list-bot-paused-${occurrenceTestId}`} tone="secondary">{botPausedLine}</SessionRowLineText>
        ) : draft && draftPreview && draft.hasPreview ? (
            <SessionRowDraftPreviewLine source={draftPreview} rowTestID={`session-list-draft-preview:${occurrenceTestId}`}
                density={collectionRowDensity} textScale={lineTextScale} style={styles.detailLineText} />
        ) : nowLine ? (
            <SessionRowLineText testID={`session-list-now-line-${occurrenceTestId}`}
                tone={nowLineIsNote && !rowIsWorking && !isWorkStatusNeedsYou(workStatus) ? 'quiet' : 'secondary'}
                ageAt={noteSetAt}>{nowLine}</SessionRowLineText>
        ) : externalSessionIdentity?.rowMetadataLabel ? (
            <SessionRowLineText tone="secondary">{externalSessionIdentity.rowMetadataLabel}</SessionRowLineText>
        ) : null;
        // Where it runs, as one text detail: the checkout, the Machine when it differs from the group, a plugin's context.
        const contextMachine = !isSessionIdentityLoading ? rowContext?.machine ?? null : null;
        const contextPlugin = !isSessionIdentityLoading ? rowContext?.pluginContext ?? null : null;
        const branchSlot = contextCheckout ? (
            <SessionRowLineText testID={`session-list-row-context-checkout-${occurrenceTestId}`} tone="quiet"
                icon={contextCheckout.kind === 'branch' ? 'git-branch' : 'folder'}>{contextCheckout.label}</SessionRowLineText>
        ) : null;
        const machineSlot = contextMachine ? (
            <SessionRowLineText testID={`session-list-row-context-machine-${occurrenceTestId}`} tone="quiet" icon="laptop"
                afterDot={!rowLayout && contextCheckout !== null}>{contextMachine}</SessionRowLineText>
        ) : null;
        const checkoutText = branchSlot || machineSlot || contextPlugin ? (
            <>
                {branchSlot}
                {machineSlot}
                {contextPlugin ? (
                    <SessionRowLineText testID={`session-list-row-plugin-context-${occurrenceTestId}`} tone="quiet"
                        afterDot={contextCheckout !== null || contextMachine !== null}>{contextPlugin}</SessionRowLineText>
                ) : null}
            </>
        ) : null;
        // Compact details: the pull request and changes only from an SCM value the list already holds for this checkout
        // (a cold row draws nothing for them), then a plugin's mark.
        const pullRequestChip = !isSessionIdentityLoading && rowContext?.pullRequest ? (
            <SessionRowPullRequestChip testID={`session-list-row-pull-request-${occurrenceTestId}`} pullRequest={rowContext.pullRequest} />
        ) : null;
        const changesStat = !isSessionIdentityLoading && rowContext?.changes ? (
            <SessionRowChangesStat testID={`session-list-row-changes-${occurrenceTestId}`} changes={rowContext.changes} />
        ) : null;
        const pluginMarkText = !isSessionIdentityLoading && rowContext?.pluginMark ? (
            <Text testID={`session-list-row-plugin-mark-${occurrenceTestId}`} numberOfLines={1} style={styles.pluginMark}>
                {rowContext.pluginMark}
            </Text>
        ) : null;
        const latestMessageText = latestMessage
            ? <SessionRowLineText testID={`session-list-latest-message-${occurrenceTestId}`} tone="secondary">{latestMessage}</SessionRowLineText>
            : null;
        const lineTwoText = rowLines === 2 && workText && latestMessage ? <>
            {workText}
            <SessionRowLineText tone="secondary" afterDot>{latestMessage}</SessionRowLineText>
        </> : workText ?? latestMessageText ?? checkoutText;
        const projectSlot = contextProjectLabel ? (
            <SessionRowLineText testID={`session-list-row-context-project-${occurrenceTestId}`} tone="quiet"
                separated={!rowLayout && lineTwoText !== null}>{contextProjectLabel}</SessionRowLineText>
        ) : null;
        // Lines 2: line 2 is one text and the count. Lines 3: the count still ends line 2, and line 3 takes the branch
        // when the work took line 2. A row with nothing to say stays one line (D3: rows grow and shrink).
        // Lines 2 and 3 always pass their list (empty when the row has nothing to say), so a line coming or going keeps
        // the row mounted; Lines 1 draws the plain one-line row.
        // Lines 2 ends with one compact detail (the count, else the pull request, else a plugin's mark); changes wait
        // for line 3. Lines 3 keeps the count on line 2 and draws the pull request, changes and plugin mark on line 3.
        let detailLines: HappierCollectionRowContentProps['lines'] = undefined;
        if (!rowLayout && rowLines !== 1) {
            const lineTwoStart = projectSlot || lineTwoText ? <>{projectSlot}{lineTwoText}</> : null;
            const lineTwoEnd = rowLines === 3 ? progressChip : progressChip ?? pullRequestChip ?? pluginMarkText;
            const lineThreeStart = rowLines === 3
                ? (workText ? latestMessageText ?? checkoutText : latestMessageText ? checkoutText : null)
                : null;
            const lineThreeEnd = rowLines === 3 && (pullRequestChip || changesStat || pluginMarkText) ? (
                <View style={styles.detailLineEnd}>{pullRequestChip}{changesStat}{pluginMarkText}</View>
            ) : null;
            detailLines = [
                ...(lineTwoStart || lineTwoEnd ? [{ key: 'line-2', start: lineTwoStart, end: lineTwoEnd }] : []),
                ...(lineThreeStart || lineThreeEnd ? [{ key: 'line-3', start: lineThreeStart, end: lineThreeEnd }] : []),
            ];
        }
        // One of these at a time, or the amber dot with its age; the row's trailing slot lays it out.
        const statusSlot = showTrailingAttentionIndicator || showTrailingActivityTime || showTrailingGuardWord || showTrailingEndReason ? (
            <>
                {showTrailingAttentionIndicator ? trailingStatusKeyedSlot : null}
                {showTrailingEndReason ? (
                    <Text testID={`session-list-end-reason-${occurrenceTestId}`} variant="meta" numberOfLines={1}
                        style={[styles.trailingStatusWord, styles.statusTextQuiet]}>{rowPresentation.endReason}</Text>
                ) : null}
                {showTrailingActivityTime || showTrailingGuardWord ? (
                    <WordCrossFade bareFirstWord wordKey={showTrailingGuardWord && guardState ? guardState.kind : 'time'}>
                        {showTrailingGuardWord && guardState ? <SessionRowGuardWord guardState={guardState} bot={Boolean(resolvedSessionMetadata?.bot)} />
                            : activityAt !== null ? <SessionRowActivityTime activityAt={activityAt}
                                selected={rowSurfaceState === 'selected'} style={styles.activityTime} /> : null}
                    </WordCrossFade>
                ) : null}
            </>
        ) : null;
        const engineVisible = rowLayout?.hidden.includes('engine') === false;
        const modelId = engineVisible && 'agentTargetKey' in resolvedSession
            ? readSessionListDisplayModelId(resolvedSession) : null;
        const itemContent = (
            <SessionRowLayoutBody
                layout={rowLayout}
                status={rowPresentation.requestRef ? null : statusSlot}
                parts={rowLayout ? {
                    currentWork: workText ?? (contextPlugin ? <SessionRowLineText tone="quiet">{contextPlugin}</SessionRowLineText> : null),
                    progress: progressChip,
                    project: projectSlot,
                    branch: branchSlot,
                    machine: machineSlot,
                    engine: modelId ? <SessionRowLineText tone="quiet">{modelId}</SessionRowLineText> : null,
                    agents: workingAgentCount > 0 ? <SessionRowAgentsChip testID={`session-list-agents-${occurrenceTestId}`} count={workingAgentCount} /> : null,
                    pullRequest: pullRequestChip,
                    changes: changesStat,
                    latestMessage: latestMessageText,
                    tags: showTagChips ? renderTagChipRow('inline') : null,
                } : undefined}
                detailEnd={pluginMarkText}
                density={collectionRowDensity}
                touchCompact={touchCompactRow}
                // The session list's rows are the sidebar's own rows (owner, 2026-12-01: 28, grouping by proximity).
                sidebar={sidebarRow}
                textScale={typeof uiFontScale === 'number' ? uiFontScale : undefined}
                selected={activePaint || rowSelection.isSelected}
                hovered={isWeb && isRowHovered && isBeingDragged !== true}
                onLayout={sourceTagChips.length > 0 ? handleRowLayout : undefined}
                // The folder steps are the row's own inset; only a report's step draws a gutter, for its rail.
                style={treeIndentSteps > 0 && normalizedReportsDepth === 0
                    ? { paddingLeft: HAPPIER_COLLECTION_ROW_METRICS.padding[collectionRowDensity] + treeIndentPx } : undefined}
                leading={<>
                    {needsYouHighlight ? (
                        <CollectionRowNeedsYouLeading {...needsYouHighlight} testID={`session-row-needs-you-highlight-${occurrenceTestId}`} />
                    ) : null}
                    {appearanceStripeColor ? (
                        <View
                            testID={`session-item-appearance-stripe:${resolvedSession.id}`}
                            pointerEvents="none"
                            accessible={false}
                            importantForAccessibility="no-hide-descendants"
                            style={[
                                styles.appearanceStripe,
                                { backgroundColor: appearanceStripeColor },
                            ]}
                        />
                    ) : null}
                    {normalizedReportsDepth > 0 ? (
                        <View
                            testID={`session-list-item-reports-gutter-${occurrenceTestId}`}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            style={[styles.reportsGutter, { width: treeIndentPx }]}
                        >
                            <View
                                testID={`session-list-item-reports-connector-${occurrenceTestId}`}
                                style={[styles.reportsConnector, reportsConnectorPlacement]}
                            />
                        </View>
                    ) : null}
                    {reportsDisclosureControl}
                </>}
                renderContainer={(content, rowStyle) => (
                    // When the list carries this row itself, that is its one drag (it reaches panes too) and the press
                    // target takes the destination gestures. Otherwise a wrapper carries them; it takes the press
                    // target's flex slot, so a long title truncates and the meta stays in view.
                    <WorkspaceDestinationRow existingMenu onOpenExistingMenu={() => setMoreMenuOpen(true)} dragSource={!dragEnabled} pressTargetRef={dragEnabled ? followTriggerRef : undefined} style={DRAG_SOURCE_FRAME_STYLE} href={buildScopedSessionRouteHref({
                        sessionId: resolvedSession.id, serverId: serverId ?? null,
                    })}>
                    <Pressable
                        ref={followTriggerRef}
                        {...{ dataSet: {
                            ...themeSurfaceDataSet('session-row', 'root', rowSurfaceState),
                            sessionListSelectionRow: isWeb && rowSelection.isSelectionMode && isBeingDragged !== true
                                ? 'true' : undefined,
                        } }}
                        testID={`session-list-item-${occurrenceTestId}`}
                        accessibilityRole="button"
                        accessibilityLabel={rowAccessibilityLabel}
                        accessibilityState={{
                            selected: Boolean(selected || rowSelection.isSelected),
                            busy: rowIsWorking,
                        }}
                        aria-pressed={Platform.OS === 'web' ? Boolean(selected || rowSelection.isSelected) : undefined}
                        aria-busy={Platform.OS === 'web' ? rowIsWorking : undefined}
                        accessibilityActions={rowAccessibilityActions}
                        onAccessibilityAction={rowAccessibilityActions.length > 0 ? handleRowAccessibilityAction : undefined}
                        android_ripple={Platform.OS === 'android' ? {
                            color: theme.colors.surface.ripple,
                            borderless: false,
                            foreground: true,
                        } : undefined}
                        style={[rowStyle, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'session-row', part: 'root', state: rowSurfaceState } : undefined)]}
                        onPress={handleRowPress}
                        onFocus={Platform.OS === 'web' ? rowSelection.setFocused : undefined}
                        delayLongPress={enableLongPressContextMenu ? CONTEXT_MENU_LONG_PRESS_DELAY_MS : undefined}
                        onPressIn={isWeb && enableLongPressContextMenu ? (event) => {
                            // The web responder handles pointer holds. RNW keyboard holds use this fallback.
                            if (!('key' in event.nativeEvent)) return;
                            clearContextMenuPressInTimer();
                            contextMenuPressInTimerRef.current = setTimeout(() => {
                                contextMenuPressInTimerRef.current = null;
                                openContextMenuFromLongPress();
                            }, CONTEXT_MENU_LONG_PRESS_DELAY_MS);
                        } : undefined}
                        onPressOut={isWeb && enableLongPressContextMenu ? clearContextMenuPressInTimer : undefined}
                        onLongPress={enableLongPressContextMenu ? openContextMenuFromLongPress : undefined}
                    >
                        {content}
                    </Pressable>
                    </WorkspaceDestinationRow>
                )}
                identity={shouldRenderSessionListIdentity || shouldRenderSelectionCheckbox ? (
                    <>
                        {shouldRenderSelectionCheckbox ? (
                            <SessionListSelectionCheckbox
                                sessionId={resolvedSession.id}
                                occurrenceId={occurrenceId}
                                selectionKey={resolvedSelectionOccurrenceKey}
                                selected={rowSelection.isSelected}
                                onPress={rowSelection.toggle}
                                style={{ width: avatarSize, height: avatarSize }}
                            />
                        ) : isSessionIdentityLoading ? (
                            <View
                                testID={`session-list-avatar-loading-${occurrenceTestId}`}
                                style={[
                                    touchCompactRow ? styles.avatarLoadingMinimalNativePhone : styles.avatarLoadingMinimal,
                                    mutedPaint,
                                ]}
                            />
                        ) : (
                            <View ref={identityRef} collapsable={false}>
                                <SessionListIdentity
                                    session={resolvedSession}
                                    display={resolvedSessionListIdentityDisplay}
                                    projectFavicon={rowProjectFavicon}
                                    serverId={serverId ?? null}
                                    color={sessionTitleColor}
                                    avatarSize={avatarSize}
                                    agentLogoSize={agentLogoSize}
                                    connected={sessionStatus.isConnected}
                                    roster={actionMenuSurface === 'botsRoster'}
                                    botActivity={botActivity ?? (resolvedSessionMetadata?.bot ? classifyBotActivity(workStatus) : undefined)}
                                    coordinator={isCoordinator}
                                    testID={`session-list-agent-logo-${occurrenceTestId}`}
                                />
                            </View>
                        )}
                    </>
                ) : null}
                title={<>
                        {titleLoading ? (
                            <View
                                testID={`session-list-title-loading-${occurrenceTestId}`}
                                style={[
                                    styles.sessionTitleLoadingMinimal,
                                    mutedPaint,
                                ]}
                            />
                        ) : (
                            <CollectionRowTitle
                                {...{ dataSet: themeSurfaceDataSet('session-row', 'title', rowSurfaceState) }}
                                style={themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'session-row', part: 'title', state: rowSurfaceState } : undefined)}
                                density={collectionRowDensity}
                                touchCompact={touchCompactRow}
                                textScale={typeof uiFontScale === 'number' ? uiFontScale : undefined}
                                emphasis={rowHasUnreadAttention ? 'semiBold' : undefined}
                                color={sessionTitleColor}
                            >
                                {sessionNameResolved}
                            </CollectionRowTitle>
                        )}
                        {leavingLabel ? (
                            <SessionRowLineText tone="secondary">{leavingLabel}</SessionRowLineText>
                        ) : null}
                        {reminder ? (
                            <View
                                testID={`session-list-reminder-indicator:${occurrenceTestId}`}
                                accessibilityRole="text"
                                accessibilityLabel={`${t(reminder.state === 'due' ? 'sessionsList.reminders.due' : 'sessionsList.reminders.title')}, ${formatSessionAttentionReminderDateTime(reminder.remindAt, Date.now())}`}
                                style={[styles.reminderIndicator, styles.reminderIndicatorCompact]}
                            >
                                <Icon
                                    name="clock"
                                    size={11}
                                    color={reminder.state === 'due' ? theme.colors.accent.orange : theme.colors.text.secondary}
                                />
                            </View>
                        ) : null}
                        {/* One line (lab ideas-1118-shell scene 7, Lines 1): the title, then its one count; the Project's name
                            only where the leading mark cannot show the Project (owner 11-19). */}
                        {!rowLayout && rowLines === 1 && progressChip ? (lineTextScale ?? 1) > 1.1
                            ? <CollectionRowBadges>{progressChip}</CollectionRowBadges> : progressChip : null}
                        {homeQualifier || (!rowLayout && rowLines === 1 && contextProjectLabel) ? (
                            <CollectionRowBadges>
                                {homeQualifier ? <CollectionRowBadge
                                    testID={`session-list-row-home-${occurrenceTestId}`} label={homeQualifier} /> : null}
                                {!rowLayout && rowLines === 1 && contextProjectLabel ? <CollectionRowBadge
                                    testID={`session-list-row-context-project-${occurrenceTestId}`} label={contextProjectLabel} /> : null}
                            </CollectionRowBadges>
                        ) : null}
                </>}
                children={!rowLayout && showBelowTagChips ? renderTagChipRow('below') : null}
                fallbackLines={detailLines}
                engagedTrailing={hoverEngaged && rowActionCount > 0 ? {
                    node: <>{triageButtons}{rowActionButtons}</>,
                    actionCount: rowActionCount,
                    keepRestingControl: showTrailingAttentionIndicator && hasRequestControl,
                } : null}
                trailingProps={{
                    testID: 'session-item-right-area',
                    onPointerEnter: isWeb ? handleActionsHoverIn : undefined,
                    onPointerLeave: isWeb ? handleActionsHoverOut : undefined,
                }}
                trailing={<>
                    {!rowLayout && showInlineTagChips ? renderTagChipRow('inline') : null}
                    {copyFeedback.isCopied(resolvedSession.id) ? (
                        <CopiedPill
                            visible
                            testID={`session-item-copy-debug-feedback:${occurrenceTestId}`}
                        />
                    ) : null}
                    {touchRosterActions && showRowActions ? (
                        <View style={styles.rowActionsRow}>
                            {triageButtons}
                            {rowActionButtons}
                            {!rowLayout && showTrailingAttentionIndicator && workStatus.tone !== 'neutral' ? trailingStatusKeyedSlot : null}
                        </View>
                    ) : !rowLayout || !statusVisible || rowPresentation.requestRef ? statusSlot : null}
                    {showDragGrip && dragGripGesture ? (
                        <GestureDetector gesture={dragGripGesture}>
                            <EntityDragGrip
                                density="touch"
                                active={isBeingDragged === true}
                                accessibilityLabel={t('entityDragDrop.organize.grip', { item: sessionNameResolved })}
                                testID={`session-item-drag-grip-${occurrenceTestId}`}
                            />
                        </GestureDetector>
                    ) : null}
                </>}
            />
        );

        // Sections are flat Account filing (P5): their rows keep the column's row edge, like every group's.
        const containerStyles = [
            embedded ? styles.sessionItemContainerEmbedded : styles.sessionItemContainer,
        ];

        // Closed menus mount nothing per row: ContextMenu draws only while open (it has no closing
        // animation), so a list of rows pays for a menu only when someone opens it.
        const touchMenus = touchPrimaryPointer ? (
            <>
                {contextMenuOpen && contextMenuItems.length > 0 ? (
                    <ContextMenu
                        open={contextMenuOpen}
                        onOpenChange={setContextMenuOpen}
                        anchorRef={contextMenuAnchorRef}
                        items={contextMenuItems}
                        onSelect={handleContextMenuSelect}
                        placement="auto"
                        variant="slim"
                        showCategoryTitles={false}
                    />
                ) : null}
                {supportsTag && tagMenuAnchor === 'row' ? (
                    <ContextMenu
                        open
                        onOpenChange={(open) => setTagMenuAnchor(open ? 'row' : null)}
                        anchorRef={contextMenuAnchorRef}
                        items={tagMenuItems}
                        onSelect={handleTagMenuSelect}
                        onCreateItem={handleTagMenuCreate}
                        createItemDisplay={(query) => ({
                            title: `${t('dropdown.createItem.prefix')} ${query}`,
                            leftGap: 8,
                            rowContainerStyle: { paddingVertical: theme.space.s6 },
                            titleStyle: { fontSize: 14, lineHeight: 20 },
                            titleNode: (
                                <>
                                    {t('dropdown.createItem.prefix')}
                                    <RNText style={styles.tagChipInlineText} numberOfLines={1}>
                                        {query}
                                    </RNText>
                                </>
                            ),
                            icon: <Icon name="plus" size={16} color={rowActionIconColor} />,
                        })}
                        placement="auto"
                        variant="slim"
                        search={true}
                        searchPlaceholder={t('sessionTags.searchOrAddPlaceholder')}
                        emptyLabel={null}
                        showCategoryTitles={false}
                        matchTriggerWidth={false}
                        maxWidthCap={260}
                    />
                ) : null}
            </>
        ) : null;

        const menuNodes = <>
            {forkMenuTarget?.agentId && forkMenuTarget.machineId ? (
                <SessionItemForkProjectionReader target={forkMenuTarget} onRead={setForkMenuProjection} />
            ) : null}
            {touchMenus}
            {snoozeOpen && reminderMenu?.submenu ? (
                <ContextMenu open={snoozeOpen} onOpenChange={setSnoozeOpen}
                    anchorRef={contextMenuAnchorRef} items={reminderMenu.submenu.items}
                    onSelect={(id, selection) => { setSnoozeOpen(false); void handleMoreMenuSelect(id, selection); }}
                    placement="auto" variant="slim" showCategoryTitles={false} maxWidthCap={260} />
            ) : null}
        </>;

        const mountFollowEditorHost = moreMenuOpen || contextMenuOpen || snoozeOpen || followRequest !== null;
        const followEditorNode = mountFollowEditorHost ? (
            <SessionItemFollowEditorHost
                serverId={serverId ?? null}
                sessionId={resolvedSession.id}
                anchorRef={contextMenuAnchorRef}
                triggerRef={followTriggerRef}
                request={followRequest}
                setFollowRequest={setFollowRequest}
                onEnabledChange={setFollowEnabled}
            />
        ) : null;

        if (!swipeEnabled) {
            return (
                <GlassSurface
                    ref={contextMenuAnchorRef}
                    collapsable={false}
                    surfaceGroup={embedded ? containingGroup ?? 'card' : 'card'}
                    nested
                    enabled={embedded === true && containingGroup !== null}
                    solidColor="transparent"
                    finishRole={null}
                    style={containerStyles}
                    onPointerEnter={isWeb ? handleRowPointerEnter : undefined}
                    onPointerLeave={isWeb ? handleRowPointerLeave : undefined}
                    onPointerOver={isWeb ? handleRowPointerOver : undefined}
                    onFocus={isWeb ? handleRowFocus : undefined}
                    onBlur={isWeb ? handleRowBlur : undefined}
                >
                    {botHoverFacts ? (
                        <SessionBotRowHoverCard facts={botHoverFacts} onOpen={handleRowPress}
                            testID={`session-bot-hover-${occurrenceTestId}`}>
                            {itemContent}
                        </SessionBotRowHoverCard>
                    ) : itemContent}
                    {menuNodes}
                    {followEditorNode}
                </GlassSurface>
            );
        }

        const renderLeftActions = () => (
            <View style={styles.rowActionsRow}>
                {canSettle ? <RowSwipeAction icon="check-circle" label={t('inbox.work.rows.settle')}
                    onPress={() => { swipeableRef.current?.close(); void settle?.(); }} disabled={mutatingSession} /> : null}
                {canSnooze ? <RowSwipeAction icon="clock" label={t('sessionsList.reminders.title')}
                    onPress={openSnooze} disabled={mutatingSession} /> : null}
            </View>
        );
        const renderRightActions = () => (
            <RowSwipeAction icon="archive" label={t('sessionInfo.archive')} onPress={handleSwipeAction} disabled={mutatingSession} />
        );

        return (
            <GlassSurface
                ref={contextMenuAnchorRef}
                collapsable={false}
                surfaceGroup={embedded ? containingGroup ?? 'card' : 'card'}
                nested
                enabled={embedded === true && containingGroup !== null}
                solidColor="transparent"
                finishRole={null}
                style={containerStyles}
                onPointerEnter={isWeb ? handleRowPointerEnter : undefined}
                onPointerLeave={isWeb ? handleRowPointerLeave : undefined}
                onPointerOver={isWeb ? handleRowPointerOver : undefined}
                onFocus={isWeb ? handleRowFocus : undefined}
                onBlur={isWeb ? handleRowBlur : undefined}
            >
                <RowSwipeable
                    ref={swipeableRef}
                    renderLeftActions={canSettle || canSnooze ? renderLeftActions : undefined}
                    renderRightActions={canArchiveSession ? renderRightActions : undefined}
                    overshootLeft={false}
                    overshootRight={false}
                    enabled={!mutatingSession && !organizeMode && !isBeingDragged}
                >
                    {itemContent}
                </RowSwipeable>
                {menuNodes}
                {followEditorNode}
            </GlassSurface>
        );
    },
);

/** The frame around a row that is its own drag source: the press target's flex slot, laid out by the target itself. */
const DRAG_SOURCE_FRAME_STYLE = { flex: 1, minWidth: 0, alignSelf: 'stretch', flexDirection: 'row' } as const;

type SessionItemForkProjection = Readonly<{
    target: Parameters<typeof useCurrentProjectedAgentCapabilities>[0];
    capabilities: CurrentProjectedAgentCapabilities | null;
}>;

/** Limit daemon projection reads to the row whose action menu is open. */
function SessionItemForkProjectionReader({ target, onRead }: Readonly<{
    target: SessionItemForkProjection['target'];
    onRead: (projection: SessionItemForkProjection) => void;
}>) {
    const capabilities = useCurrentProjectedAgentCapabilities(target);
    React.useLayoutEffect(() => onRead({ target, capabilities }), [capabilities, onRead, target]);
    return null;
}

/** Mounts the Follow hooks while a row menu is open or a Follow request is pending. */
const SessionItemFollowEditorHost = React.memo(function SessionItemFollowEditorHost(props: Readonly<{
    serverId: string | null;
    sessionId: string;
    anchorRef: React.RefObject<View | null>;
    triggerRef: React.RefObject<React.ComponentRef<typeof Pressable> | null>;
    request: SessionItemFollowTarget | null;
    setFollowRequest: React.Dispatch<React.SetStateAction<SessionItemFollowTarget | null>>;
    onEnabledChange: (enabled: boolean) => void;
}>) {
    const { request, setFollowRequest } = props;
    const followEditor = useAccountSessionFollowEditorHost({
        serverId: props.serverId,
        sessionId: props.sessionId,
        anchorRef: props.anchorRef,
    });
    followEditor.triggerRef.current = props.triggerRef.current;
    const openEditor = React.useEffectEvent(followEditor.openEditor);
    React.useLayoutEffect(() => {
        props.onEnabledChange(followEditor.enabled);
    }, [followEditor.enabled, props.onEnabledChange]);
    React.useEffect(() => {
        if (!request) return;
        let active = true;
        const finish = () => {
            if (active) setFollowRequest(current => current === request ? null : current);
        };
        // A mount effect replay must not dispatch the same request twice.
        void Promise.resolve().then(() => {
            if (active) return openEditor(request);
        }).then(finish, finish);
        return () => { active = false; };
    }, [request, setFollowRequest]);
    return followEditor.editor;
});

/** The row's guard word (lab `rg` G3-2): amber "Stops in 4:52" while Keep running is still possible; a quiet moon after, which is how a Bot sleeps until its next message. */
function SessionRowGuardWord(props: Readonly<{ guardState: SessionListGuardState; bot: boolean }>) {
    const { theme } = useUnistyles();
    if (props.guardState.kind === 'stopping') {
        return (
            <GuardCountdown stopAt={props.guardState.stopAt} testID="session-row-guard-stops"
                style={[styles.activityTime, { color: theme.colors.state.attention.textForeground }]}
                format={duration => t('machineGuard.session.stopsIn', { duration })} />
        );
    }
    return (
        <View testID="session-row-guard-stopped" style={styles.trailingMetaRow}>
            <IconsBesideLabel><Icon name="moon" size={11} color={theme.colors.text.tertiary} /></IconsBesideLabel>
            <Text style={styles.activityTime} numberOfLines={1}>{t(props.bot ? 'machineGuard.session.asleep' : 'machineGuard.session.stopped')}</Text>
        </View>
    );
}

/** Typing changes only this leaf of a row: the row's structure follows `draft`, never its text. */
function SessionRowDraftPreviewLine(props: Readonly<{
    source: SessionListRowDraftPreviewSource;
    rowTestID: string;
} & Omit<React.ComponentProps<typeof CollectionRowLine>, 'children' | 'testID'>>) {
    const { source, rowTestID, ...lineProps } = props;
    const preview = useSessionListRowDraftPreview(source);
    // The row's detail line is one line tall at every text size; a second line would run into the title.
    return <CollectionRowLine {...lineProps} numberOfLines={1} testID={rowTestID}>{`${t('sessionDrafts.badge')} · ${preview}`}</CollectionRowLine>;
}

function SessionItemFromRowViewModel(props: SessionItemProps) {
    const { theme } = useUnistyles();
    const { rowViewModel, ...itemProps } = props;
    const rowSession = rowViewModel.session;
    const managedWakeFacts = useSessionManagedWakeStatus(rowSession, itemProps.serverId);
    const rowStatus = rowViewModel.sessionStatus;
    const archivePending = useSessionArchivePending(normalizeSessionAddress(itemProps.serverId, rowSession?.id));
    if (!rowSession || !rowStatus) {
        return null;
    }
    const session = resolveSessionItemEffectiveSession({
        rowSession,
        providedSession: itemProps.session,
    });
    const sessionStatus = managedWakeFacts || archivePending || rowStatus.state === 'archiving' || session !== rowSession
        ? getSessionStatus(session, Date.now(), {
            archiving: archivePending,
            // The effective Session is the one this row presents: a fresher provided Session replaces the
            // row's stale pending, presence and access facts, so the status source follows it.
            presentationSource: createSessionListPresentationSource(session, {
                baseSession: itemProps.session && 'agentState' in itemProps.session ? itemProps.session : undefined,
                serverId: itemProps.serverId,
            }),
            statusColors: theme.colors.status,
            ...managedWakeFacts,
        }) : rowStatus;
    const contentUnavailable = !isSessionAwarenessContentReadableV1(sessionStatus.awareness.encryption);
    // Encryption pending is not a reason to forget a name this device already holds:
    // the owner keeps a safe cached title and falls back only when none exists, so the
    // list row and the detail header call the same Session the same thing. Handing it
    // an empty string discarded that title and made every locked row anonymous.
    const sessionNameResolved = sessionDisplayTitle(session, itemProps.serverId, { fallbackToWorkspace: false });

    return (
        <SessionItemContent
            {...itemProps}
            session={session}
            serverId={itemProps.serverId}
            serverName={itemProps.serverName}
            showServerBadge={rowViewModel.showServerBadge}
            pinned={rowViewModel.pinned}
            tags={rowViewModel.tags}
            tagsEnabled={itemProps.tagsEnabled}
            selected={rowViewModel.selected}
            activityAt={rowViewModel.activityAt}
            guardState={rowViewModel.guardState}
            sessionStatus={sessionStatus}
            botActivity={managedWakeFacts ? undefined : itemProps.botActivity}
            externalSessionIdentity={rowViewModel.externalSessionIdentity}
            externalAgent={rowViewModel.externalSessionRuntime?.externalAgent ?? null}
            sessionNameResolved={sessionNameResolved}
            isSessionIdentityLoading={rowViewModel.isIdentityLoading}
            hasUnreadMessages={rowViewModel.hasUnreadMessages}
            attentionStanding={rowViewModel.attentionStanding}
            isAttentionStanding={rowViewModel.isAttentionStanding}
            attentionStandingEnabled={rowViewModel.attentionStandingEnabled}
            rowAttentionAnimationEnabled={itemProps.rowAttentionAnimationEnabled !== false}
            sessionListIdentityDisplay={normalizeSessionListIdentityDisplay(rowViewModel.identityDisplay)}
            sessionListActiveColorMode={normalizeSessionListActiveColorMode(rowViewModel.activeColorMode)}
            hideInactiveSessions={itemProps.hideInactiveSessions ?? rowViewModel.hideInactiveSessions}
            draft={rowViewModel.draft}
            reminder={rowViewModel.reminder}
            appearanceColor={rowViewModel.appearanceColor}
            rowContext={rowViewModel.rowContext}
            latestMessage={rowViewModel.latestMessage}
        />
    );
}

export const SessionItem = React.memo(function SessionItem(props: SessionItemProps | WorkflowRunItemProps) {
    const resolveMaterialColor = useGlassMaterialColorResolver('card');
    const containingRole = useContainingHappierMaterialRole();
    if ('kind' in props && props.kind === 'workflow_run') return <HappierMaterialRoleProvider role="card" resolveMaterialColor={resolveMaterialColor}><WorkflowRunItemBody {...props} /></HappierMaterialRoleProvider>;
    if (!('rowViewModel' in props)) return null;
    if (!props.rowViewModel) return null;
    // Publish the sheet role before the body derives chip/skeleton paint; embedded rows
    // keep their containing plane. GlassSurface still owns the actual coat and backdrop.
    return <HappierMaterialRoleProvider role={props.embedded ? containingRole : 'card'} resolveMaterialColor={props.embedded ? undefined : resolveMaterialColor}><SessionItemFromRowViewModel {...props} /></HappierMaterialRoleProvider>;
});
