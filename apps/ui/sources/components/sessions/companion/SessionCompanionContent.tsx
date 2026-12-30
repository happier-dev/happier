import * as React from 'react';
import { applySessionCompanionHumanIntent, showSessionCompanionItem } from './presentation/sessionCompanionHumanAction';
import { buildSessionPresentationNoticeKeyPrefix } from './presentation/sessionCompanionPresentationAdapter';
import { useSessionOverviewDemand } from './overview/useSessionOverviewDemand';
import { SessionOverviewGroups } from './overview/SessionOverviewGroups';
import { Dimensions, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionWidgetHost } from '@/components/sessions/board/SessionWidgetHost';
import { CurrentSessionPresentationActionInputV1Schema } from '@happier-dev/protocol/sessions';
import { SESSION_STATUS_LABEL_KEYS_V1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { EntityDropEffectV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useEntityDragDropRuntime, measureWindowBounds, type WindowBounds, useTreeDropAutoscroll } from '@/components/ui/treeDragDrop';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import { useSharedValue } from 'react-native-reanimated';
import { sessionSurfaceMeasurable, useSessionSurfaceEntityDrag, useSessionSurfaceGeometryRefresh, SessionSurfaceEntityFeedback, type SessionSurfaceEntityBinding } from '@/components/sessions/board/SessionSurfaceEntityDrag';
import { resolveSessionCompanionEntityDrop, sessionSurfaceDropRefused, sessionSurfaceEntityDropDestinationKey } from '@/components/sessions/board/sessionSurfaceEntityDrop';
import { SessionCompanionDestinationSchema } from '@/components/sessions/board/sessionBoardEntityBinding';
import { resolveSessionSurfaceKeyboardDestination } from '@/components/sessions/board/sessionSurfaceKeyboardDestination';
import { useWidgetMovementAdmission } from '@/components/widgets/surface/useWidgetMovementAdmission';
import { executeWidgetEntityMovement } from '@/sync/ops/actions/widgetEntityMovement';
import type { SessionBoardItemRect } from '@/components/sessions/board/sessionBoardMoveStrategy';
import {
    defaultSessionBoardSourceAvailability,
    resolveSessionBoardItemTitle,
    type SessionBoardSourceAvailabilityResolver,
} from '@/components/sessions/board/sessionBoardItemPresentation';
import type { SessionPluginRuntimeState } from '@/components/sessions/plugins/useSessionPluginRuntime';
import type { CallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { SessionBoardBinding } from '@/components/sessions/board/observeSessionBoard';
import { useMountedSessionBoardController } from '@/components/sessions/board/SessionBoardControllerProvider';
import { useSessionBoardHostActionBindings } from '@/components/sessions/board/useSessionBoardHostActionBindings';

import { t } from '@/text';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';

import { useWidgetFrameSurfaceDefault } from '@/components/widgets/frame/useWidgetFrameStyle';
import { WidgetFrame, type WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { resolveWidgetFrameStyle } from '@/components/widgets/frame/widgetFrameStyle';

import {
    isSessionCompanionGlanceItem,
    SessionCompanionGlance,
    SessionCompanionGlancePreview,
    sessionCompanionGlanceLabel,
    type SessionCompanionGlanceItem,
} from './glances/SessionCompanionGlance';
import { SESSION_COMPANION_WIDGET_BODY_MIN_HEIGHT_PX, SessionCompanionItemFrame, type SessionCompanionInstanceControls, type SessionCompanionInstanceView } from './SessionCompanionItemFrame';
import { buildSessionCompanionItemActions } from './sessionCompanionMenu';
import {
    resolveSessionCompanionBoardInventory,
    resolveSessionCompanionContentItems,
    type SessionCompanionBoardInventory,
    type SessionCompanionContentItem,
} from './sessionCompanionContentModel';
import type { SessionCompanionController } from './state/useSessionCompanionController';
import {
    sessionCompanionItemKey,
    type SessionCompanionBuiltinItemId,
} from './state/sessionCompanionPreference';
import {
    resolveSessionSummaryWhatLine,
    SessionSummaryCard,
    SessionSummaryFreshnessLine,
    type SessionSummaryDestinationHandlers,
} from './summary/SessionSummaryCard';
import { resolveSessionSummaryDetailRows } from './summary/sessionSummaryProjection';
import { SessionSummaryStatusTitle } from './summary/SessionSummaryStatusLine';
import { SessionAgentPlanCard, type SessionAgentPlanActivity } from './plan/SessionAgentPlanCard';
import { VoiceCompanionSection } from '@/components/voice/presence/VoiceCompanionSection';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { SessionCompanionAddControl, type SessionCompanionAddBinding } from './picker/SessionCompanionAddControl';
import { useSessionWidgetSurface } from '@/components/widgets/surface/useWidgetInputsEditor';
import type { WidgetSetupSubmitResult } from '@/components/widgets/add/widgetSetupModel';
import type { WidgetInputBindingsV1 } from '@happier-dev/protocol/widgets';
import { SessionCompanionDropSlot } from './drop/SessionCompanionDropSlot';
import { useSessionMachineName } from '@/components/sessions/agents/presentation/useSessionMachineName';
import { useSessionSummaryModel } from './summary/useSessionSummaryModel';
import {
    resolveSessionCompanionOuterRailWidthPx,
    SESSION_COMPANION_CONTENT_HORIZONTAL_PADDING_PX,
} from './layout/resolveSessionCompanionPlacement';
import { HAPPIER_PAGE_METRICS, HAPPIER_WIDGET_FRAME_METRICS } from '@happier-dev/plugin-ui/presentation';

const stylesheet = StyleSheet.create((theme) => ({
    scroll: { flex: 1, minHeight: 0 },
    cardGap: { height: theme.space.s10 },
    content: {
        paddingTop: 2,
        paddingBottom: 12,
        paddingHorizontal: SESSION_COMPANION_CONTENT_HORIZONTAL_PADDING_PX,
    },
    // The full surface is a page: its widgets' text starts on the page text edge, under the pane title (lab
    // surf-COMP, review D309-10). A plain widget insets its own text, so the column gives the rest.
    contentFull: { paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx - HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx },
}));

type PendingWidgetState = Readonly<{
    kind: 'loading' | 'error' | 'warning' | 'unavailable';
    title: string;
    reason: string;
    diagnosticCode?: string;
}>;

function companionItemMeasurementKey(entry: SessionCompanionContentItem): string {
    return sessionCompanionItemKey(entry.ref);
}

function resolvePendingWidgetState(
    inventory: Exclude<SessionCompanionBoardInventory, { kind: 'authoritative' }>,
): PendingWidgetState {
    switch (inventory.kind) {
        case 'loading':
            return {
                kind: 'loading',
                title: t('sessionBoard.item.loading.title'),
                reason: t('sessionBoard.item.loading.reason'),
            };
        case 'locked':
            return {
                kind: 'unavailable',
                title: t('sessionBoard.item.locked.title'),
                reason: t('sessionBoard.item.locked.reason'),
                diagnosticCode: 'session_companion_widget_locked',
            };
        case 'offline':
            return {
                kind: 'warning',
                title: t('sessionBoard.board.unavailable.title'),
                reason: t('sessionBoard.board.offline'),
                diagnosticCode: 'session_companion_widget_offline',
            };
        case 'revoked':
            return {
                kind: 'unavailable',
                title: t('sessionBoard.board.unavailable.title'),
                reason: t('session.follow.accessLost'),
                diagnosticCode: 'session_companion_widget_access_revoked',
            };
        case 'unavailable':
            if (inventory.reason === 'unopenable') {
                return {
                    kind: 'error',
                    title: t('sessionBoard.item.unopenable.title'),
                    reason: t('sessionBoard.item.unopenable.reason'),
                    diagnosticCode: 'session_companion_widget_unopenable',
                };
            }
            if (inventory.reason === 'unsupported' || inventory.reason === 'protocol_unavailable') {
                return {
                    kind: 'unavailable',
                    title: t('sessionBoard.item.unsupported.title'),
                    reason: t('sessionBoard.item.unsupported.reason'),
                    diagnosticCode: 'session_companion_widget_unsupported',
                };
            }
            return {
                kind: 'unavailable',
                title: t('sessionBoard.board.unavailable.title'),
                reason: inventory.reason === 'signed_out'
                    ? t('modals.pleaseSignInFirst')
                    : inventory.reason === 'invalid_address' || inventory.reason === 'unknown_home'
                        ? t('errors.sessionDeletedDescription')
                        : t('sessionBoard.board.unavailable.reason'),
                diagnosticCode: `session_companion_widget_${inventory.reason}`,
            };
    }
}

export type SessionCompanionBoardBinding = SessionBoardBinding & Readonly<{ refresh?: () => void }>;

export type SessionCompanionContentProps = Readonly<{
    /** The exact Session every widget placement mounts against. */
    session: Session;
    serverId?: string | null;
    controller: SessionCompanionController;
    /** Exact Board binding; Summary remains useful while this is unavailable. */
    boardBinding: SessionCompanionBoardBinding | null;
    /** Exact Session-scoped plugin projection/currentness for installed items. */
    pluginRuntime?: SessionPluginRuntimeState;
    /** Canonical exact-Session caller-HTML authority from the mounted Session host. */
    callerHostedHtmlRuntime?: CallerHostedHtmlRuntime;
    /** Canonical exact-Session source decision from the mounted Board owner. */
    resolveSourceAvailability?: SessionBoardSourceAvailabilityResolver;
    summaryDestinations?: SessionSummaryDestinationHandlers;
    onRevealBoardItem?: (itemId: string) => void;
    /** Personal plugin settings recovery; independent from either removal. */
    onManageBoardItemPlugin?: (itemId: string) => void;
    onOpenFullSurface?: () => void;
    /** The one Add to Companion path; absent for a measurement pass or a read-only host. */
    addBinding?: Omit<SessionCompanionAddBinding, 'refs' | 'snapshot' | 'addItem'>;
    /** Hosts that seat Add elsewhere (the phone's navigation bar) hide the column's row. */
    addPlacement?: 'column' | 'external';
    /** The rail is intentionally condensed; the Cockpit/full route is uncapped. */
    presentation?: 'rail' | 'full';
    testID?: string;
    /** Reports the outer rail bounds required by the largest laid-out card. */
    onMeasuredCardBounds?: (bounds: Readonly<{ widthPx: number; heightPx: number }>) => void;
    /**
     * Renders the real card shells for geometry only. Executable sources,
     * navigation, Actions, mutation controls, retry and hosted runtimes are all
     * withheld; the containing Host also removes this tree from interaction and
     * accessibility. This is not a second presentation or data owner. The Summary
     * keeps its live shape (compact rows, destinations, overflow) through inert
     * handlers, because withholding them would measure a different, larger card.
     */
    measurementOnly?: boolean;
}>;

const INERT_SUMMARY_HANDLER = (): void => {};

/** The same destination set, each one a no-op: identical row shape, no effect. */
function inertSessionSummaryDestinations(
    destinations: SessionSummaryDestinationHandlers,
): SessionSummaryDestinationHandlers {
    return Object.freeze(Object.fromEntries(Object.entries(destinations)
        .filter(([, handler]) => handler !== undefined)
        .map(([destination]) => [destination, INERT_SUMMARY_HANDLER]))) as SessionSummaryDestinationHandlers;
}

/**
 * The ordered Companion body, shared by the wide rail and the mobile screen.
 *
 * Every widget renders through the sibling-owned `SessionWidgetHost` with the
 * exact Session id, the canonical Session plugin runtime and local body demand.
 * The Companion contains no renderer switch, Host API bridge,
 * widget repository or capability decision of its own.
 */
export const SessionCompanionContent = React.memo(function SessionCompanionContent(
    props: SessionCompanionContentProps,
) {
    const styles = stylesheet;
    const testID = props.testID ?? 'session-companion-content';
    const [voiceViewportTracker] = React.useState(() => createNearViewportTracker({
        // The tracker publishes leaf eligibility; scrolling never rerenders this content owner.
        quantum: 1,
        initialViewportHeight: 0,
        overscan: false,
    }));
    // Widget bodies build on the same window policy as Home and the Board (a viewport of overscan
    // above and two below), so a body is already built when it scrolls into view and its arrival
    // never moves what the person is looking at. Voice keeps the exact visible window above.
    const [widgetDemandTracker] = React.useState(() => createNearViewportTracker({
        quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
        initialViewportHeight: Dimensions.get('window').height,
    }));
    const scrollRef = React.useRef<ScrollView | null>(null);
    const { binding: dragScope } = useServerCredentialAccountScopeBinding(props.serverId);
    const dragRuntime = useEntityDragDropRuntime();
    const scrollOffsetY = React.useRef(0);
    const scrollWindow = React.useRef<WindowBounds | null>(null);
    const dragAutoscrollActive = useSharedValue(false);
    const dragPointerY = useSharedValue<number | null>(null);
    const viewportTop = useSharedValue(0);
    const viewportHeight = useSharedValue(0);
    const scrollOffset = useSharedValue(0);
    const contentHeight = useSharedValue(0);
    const scrollToOffset = React.useCallback((y: number) => { scrollRef.current?.scrollTo({ y, animated: false }); }, []);
    useTreeDropAutoscroll({ isActive: dragAutoscrollActive, pointerY: dragPointerY, viewportTopY: viewportTop,
        viewportHeight, scrollOffsetY: scrollOffset, contentHeight, scrollToOffset });
    // Voice leads this scroll content. A mounted section reports reveal success only at its scroll owner.
    const revealVoice = React.useCallback(() => {
        if (!scrollRef.current) return false;
        scrollRef.current.scrollTo({ y: 0, animated: false });
        return true;
    }, []);
    const full = props.presentation === 'full';
    const { controller } = props;
    const contentAddress = React.useMemo(() => normalizeSessionAddress(props.serverId ?? null, props.session.id), [props.serverId, props.session.id]);
    const acquireBoardContent = useMountedSessionBoardController(contentAddress)?.acquireContent;
    const readEnabled = useSessionOverviewDemand(contentAddress) && !props.measurementOnly;
    const needsBoardItems = readEnabled && controller.preference.items.some(item => item.kind === 'widget');
    React.useEffect(() => {
        if (!needsBoardItems) return;
        return acquireBoardContent?.();
    }, [acquireBoardContent, needsBoardItems]);
    const inventory = resolveSessionCompanionBoardInventory(props.boardBinding);
    const board = props.boardBinding?.status === 'ready' ? props.boardBinding.snapshot : null;
    const boardItemsById = board?.itemsById;
    const resolveActionBinding = useSessionBoardHostActionBindings({
        serverId: props.serverId ?? null,
        sessionId: props.session.id,
        enabled: board?.reachability === 'reachable',
        readItem: itemId => boardItemsById?.get(itemId),
    });
    const items = React.useMemo(() => resolveSessionCompanionContentItems({
        refs: controller.preference.items,
        boardItemsById: boardItemsById ?? new Map(),
        inventory,
    }), [boardItemsById, controller.preference.items, inventory]);
    const itemMeasurementKeys = React.useMemo(() => items.map(companionItemMeasurementKey), [items]);
    // One subscription to the Companion's Appearance default; each item resolves against it.
    const frameSurfaceDefault = useWidgetFrameSurfaceDefault('companion');
    const frameStyleOf = (entry: SessionCompanionContentItem): WidgetFrameStyle => resolveWidgetFrameStyle({
        placement: 'companion',
        surfaceDefault: frameSurfaceDefault,
        override: entry.ref.frameStyle ?? null,
    });
    // Viewer-local card geometry for the shared pointer-drop resolver. It never
    // reaches persistence: a drop resolves to a semantic target index and the
    // Companion preference stores order, not pixels.
    const [cardRectsRef] = React.useState(() => ({ current: new Map<string, SessionBoardItemRect>() }));
    // Items whose frame laid out at zero height: a glance with nothing to show draws nothing.
    // Move up/down read it at press time to step past what the person cannot see.
    const [undrawnKeysRef] = React.useState(() => ({ current: new Set<string>() }));
    const [measuredCardsRef] = React.useState(() => ({ current: new Map<string, Readonly<{ widthPx: number; heightPx: number }>>() }));
    const reportLargestMeasuredCard = React.useCallback(() => {
        if (!props.onMeasuredCardBounds || measuredCardsRef.current.size === 0) return;
        let widthPx = 0;
        let heightPx = 0;
        for (const bounds of measuredCardsRef.current.values()) {
            widthPx = Math.max(widthPx, bounds.widthPx);
            heightPx = Math.max(heightPx, bounds.heightPx);
        }
        // `onLayout` measures the card inside this owner's horizontal content
        // padding. Placement reserves the outer rail, so publish that unit once
        // here rather than feeding the inner width back as the next constraint.
        props.onMeasuredCardBounds({
            widthPx: resolveSessionCompanionOuterRailWidthPx(widthPx),
            heightPx,
        });
    }, [props.onMeasuredCardBounds]);
    React.useEffect(() => {
        const currentKeys = new Set(itemMeasurementKeys);
        for (const key of measuredCardsRef.current.keys()) {
            if (!currentKeys.has(key)) measuredCardsRef.current.delete(key);
        }
        for (const key of cardRectsRef.current.keys()) {
            if (!currentKeys.has(key)) cardRectsRef.current.delete(key);
        }
        for (const key of undrawnKeysRef.current) {
            if (!currentKeys.has(key)) undrawnKeysRef.current.delete(key);
        }
        reportLargestMeasuredCard();
    }, [itemMeasurementKeys, reportLargestMeasuredCard]);
    const reportCardLayout = React.useCallback((key: string, event: LayoutChangeEvent) => {
        const { width, height, x, y } = event.nativeEvent.layout;
        if (height === 0) undrawnKeysRef.current.add(key); else undrawnKeysRef.current.delete(key);
        if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return;
        if (Number.isFinite(x) && Number.isFinite(y)) {
            cardRectsRef.current.set(key, { x, y, width, height });
        }
        if (!props.onMeasuredCardBounds) return;
        measuredCardsRef.current.set(key, { widthPx: width, heightPx: height });
        reportLargestMeasuredCard();
    }, [props.onMeasuredCardBounds, reportLargestMeasuredCard]);

    // The Companion frames the same items as the Board, so it consumes the exact
    // resolver published by that mounted controller. Rebuilding one here from a
    // plugin projection would omit the controller's Home/Session policy facts and
    // make Companion availability disagree with Board/Details. An isolated host
    // without that owner fails closed rather than inventing a second decision.
    const pluginRuntime = props.pluginRuntime;
    const resolveSourceAvailability = props.resolveSourceAvailability
        ?? defaultSessionBoardSourceAvailability;

    const summary = useSessionSummaryModel({ session: props.session, serverId: props.serverId ?? null, readEnabled });
    const sessionId = props.session.id;
    const summaryExact = summary.scope === 'exact' && summary.availability !== 'locked';
    // The page leads with what happened; the narrow column beside the chat keeps only the person's own items.
    const overview = full && summaryExact && !props.measurementOnly;
    const planActivity: SessionAgentPlanActivity = summary.needsYou
        ? 'held'
        : summary.status?.state === 'thinking' ? 'working' : 'idle';
    // Freshness is not authorization. Last-known Board content remains a valid
    // navigation target while its Home is reachable; CAS owns write concurrency.
    const boardReachable = board?.reachability === 'reachable';
    const mutateCompanion = React.useCallback((intent: Parameters<typeof applySessionCompanionHumanIntent>[0]['intent']) =>
        applySessionCompanionHumanIntent({ address: normalizeSessionAddress(props.serverId ?? null, props.session.id), intent }),
    [props.serverId, props.session.id]);
    // One reorder owner for the menu entries and the pointer/keyboard handle, so
    // direct manipulation and the explicit Move commands can never diverge.
    const moveCompanionItemTo = (entry: SessionCompanionContentItem, toIndex: number) => {
        if (entry.ref.kind === 'instance') {
            if (!dragScope?.isCurrent()) {
                publishPresentationNotice({ key: 'widgets.item.move', severity: 'error', message: t('entityDragDrop.surface.widgetMoveUnavailable') });
                return;
            }
            const surface = { ...dragScope.scope, owner: { kind: 'companion' as const, sessionId: props.session.id } };
            void executeWidgetEntityMovement({ actionId: 'widgets.item.move', input: { ref: { surface, instanceId: entry.ref.instance.id }, to: { surface, index: toIndex } },
                preview: { verb: t('entityDragDrop.organize.title'), target: t('sessionBoard.companion.title') } }, dragScope.scope);
            return;
        }
        // The mounted menu already has its qualified controller and full
        // mixed-item index, so it uses the incumbent native presentation owner.
        void mutateCompanion({ kind: 'companion.item.move', item: entry.ref, toIndex });
    };
    const setCompanionItemFrameStyle = React.useCallback((entry: SessionCompanionContentItem, style: WidgetFrameStyle | null) => {
        mutateCompanion({
            kind: 'companion.item.frameStyle.set',
            item: entry.ref, frameStyle: style,
        });
    }, [mutateCompanion]);
    const removeFromCompanion = React.useCallback((entry: SessionCompanionContentItem) => {
        mutateCompanion({
            kind: 'companion.item.remove',
            item: entry.ref,
        });
    }, [mutateCompanion]);
    const machineName = useSessionMachineName(props.session.id, props.serverId ?? null, readEnabled);
    const [pickerRequest, setPickerRequest] = React.useState(0);
    const addItem = React.useCallback(async (ref: SessionCompanionAddBinding['refs'][number]) => {
        const outcome = await mutateCompanion({
            kind: 'companion.item.add',
            item: ref,
        });
        if (!outcome) throw new Error('session_companion_write_refused');
    }, [mutateCompanion]);
    const addBindingInput = props.addBinding;
    const glanceServerId = props.serverId ?? null;
    // The add popover's Glances tiles show the real glance (Changes from the cached snapshot; Local
    // services as its frame until added, so a closed popover never starts the daemon watch).
    const renderGlancePreview = React.useCallback((id: SessionCompanionBuiltinItemId): React.ReactNode => (
        id === 'session_summary' || id === 'agent_plan'
            ? null
            : <SessionCompanionGlancePreview kind={id} session={props.session} sessionId={sessionId} serverId={glanceServerId} testID={`${testID}-add-preview-${id}`} />
    ), [glanceServerId, props.session, sessionId, testID]);
    // Set up offers "This session" first: this Companion's Session, named for people (lab dbind X).
    const companionSurface = useSessionWidgetSurface({ owner: 'companion', serverId: glanceServerId, sessionId, session: props.session });
    const addContext = companionSurface.context;
    // A direct personal copy's Edit inputs… and Rename change that copy alone, through the
    // Companion's own owner (the same intents `widgets.item.inputs.set`/`.rename` reach).
    const setInstanceInputs = React.useCallback(async (instanceId: string, bindings: WidgetInputBindingsV1): Promise<WidgetSetupSubmitResult> => {
        if (controller.availability !== 'ready') return { ok: false, message: t('widgetAdd.saveFailed') };
        const existing = controller.preference.items.find(item => item.kind === 'instance' && item.instance.id === instanceId);
        if (existing?.kind !== 'instance') return { ok: false, message: t('widgetAdd.saveFailed') };
        const outcome = await mutateCompanion({
            kind: 'companion.instance.inputs.set',
            instanceId, bindings,
        });
        return outcome ? { ok: true } : { ok: false, message: t('widgetAdd.saveFailed') };
    }, [controller.availability, controller.preference.items, mutateCompanion]);
    const renameInstance = React.useCallback(async (instanceId: string, displayName: string | null) => {
        if (controller.availability !== 'ready') throw new Error('session_companion_write_refused');
        const existing = controller.preference.items.find(item => item.kind === 'instance' && item.instance.id === instanceId);
        if (existing?.kind !== 'instance') throw new Error('session_companion_instance_missing');
        const outcome = await mutateCompanion({
            kind: 'companion.instance.rename',
            instanceId, displayName,
        });
        if (!outcome) throw new Error('session_companion_write_refused');
    }, [controller.availability, controller.preference.items, mutateCompanion]);
    const instanceControls = (entry: SessionCompanionContentItem): SessionCompanionInstanceControls | undefined => (
        entry.kind === 'instance' && !props.measurementOnly ? {
            instance: entry.ref.instance,
            scope: companionSurface.scope,
            context: companionSurface.context,
            setInputs: (bindings) => setInstanceInputs(entry.ref.instance.id, bindings),
            rename: (displayName) => renameInstance(entry.ref.instance.id, displayName),
        } : undefined
    );
    const addBinding = React.useMemo<SessionCompanionAddBinding | null>(() => (
        addBindingInput && !props.measurementOnly
            ? { ...addBindingInput, refs: controller.preference.items, snapshot: board, addItem, renderGlancePreview, context: addContext }
            : null
    ), [addBindingInput, addContext, addItem, board, controller.preference.items, props.measurementOnly, renderGlancePreview]);

    // A measurement pass must size the SAME card the live rail shows: compact rows,
    // row destinations and the "More details" overflow all shape its height. It keeps
    // that shape with inert handlers, so nothing it renders can navigate.
    const summaryDestinations = React.useMemo(() => (
        props.measurementOnly && props.summaryDestinations
            ? inertSessionSummaryDestinations(props.summaryDestinations)
            : props.summaryDestinations
    ), [props.measurementOnly, props.summaryDestinations]);
    const summaryOpenFullSurface = props.measurementOnly && props.onOpenFullSurface
        ? INERT_SUMMARY_HANDLER
        : props.onOpenFullSurface;
    const renderBody = (
        entry: SessionCompanionContentItem,
        headerAccessory: React.ReactNode,
        frameStyle: WidgetFrameStyle,
        instanceView?: SessionCompanionInstanceView,
        bodyPresented = true,
    ): React.ReactNode => {
        // The first item opens the column: a plain frame draws no hairline above it.
        const leadsArea = items.length > 0 && companionItemMeasurementKey(entry) === companionItemMeasurementKey(items[0]!);
        if (entry.kind === 'summary') {
            // The status block (lab crows B): the shared widget frame with the status as its title, the
            // sentence as its source line, and the ask and remaining rows as its body.
            // The groups above list what waits and which helpers work; a second heading would only say it again.
            const statusAbove = overview && (summary.needsYou !== null
                || (summary.status?.state === 'background_active' && summary.statusProgress !== undefined));
            const summaryWhat = !summaryExact ? null : statusAbove ? summary.nowLine ?? null : resolveSessionSummaryWhatLine(summary);
            if (statusAbove && !summaryWhat && summary.availability !== 'partial'
                && resolveSessionSummaryDetailRows(summary, { kind: 'full' }).rows.every(row => row.kind === 'approvals')) return null;
            return (
                <WidgetFrame
                    testID={`${testID}-status`}
                    frameStyle={frameStyle}
                    placement="companion"
                    leadsArea={leadsArea}
                    title={summaryExact && !statusAbove ? (
                        <SessionSummaryStatusTitle
                            words={summary.needsYou ? t('sessionCompanion.status.waitingForYou')
                                // A heading names the state (lab RB): the row's typing dots stay with the row.
                                : summary.status?.statusLabelKey === SESSION_STATUS_LABEL_KEYS_V1.thinking ? t('workStatus.buckets.working')
                                : summary.status?.statusText ?? summary.agentLabel ?? t('sessionBoard.companion.summary.title')}
                            agentId={summary.agentId}
                            sinceMs={summary.sinceMs}
                            testID={`${testID}-summary`}
                        />
                    ) : t('sessionBoard.companion.summary.title')}
                    {...(summaryWhat ? { source: summaryWhat, sourcePlacement: 'below' as const } : {})}
                    menu={headerAccessory}
                    body={{ kind: 'content', children: (
                <SessionSummaryCard
                    statusInFrame
                    needsYouAbove={overview}
                    model={summary}
                    session={props.session}
                    serverId={props.serverId}
                    readOnly={props.measurementOnly === true}
                    density={controller.preference.density}
                    testID={`${testID}-summary`}
                    {...(summaryDestinations ? { destinations: summaryDestinations } : {})}
                    {...(summaryOpenFullSurface ? { onOpenFullSurface: summaryOpenFullSurface } : {})}
                    machineName={machineName}
                    headerAccessory={headerAccessory}
                    presentation={full ? 'full' : 'card'}
                />
                    ) }}
                />
            );
        }
        if (isSessionCompanionGlanceItem(entry)) {
            return (
                <SessionCompanionGlance
                    session={props.session}
                    entry={entry}
                    sessionId={props.session.id}
                    serverId={props.serverId ?? null}
                    frameStyle={frameStyle}
                    headerAccessory={headerAccessory}
                    {...(instanceView ? { instanceView } : {})}
                    bodyPresented={bodyPresented && readEnabled}
                    readEnabled={readEnabled}
                    workAbove={overview}
                    measurementOnly={props.measurementOnly === true}
                    testID={`${testID}-glance-${companionItemMeasurementKey(entry)}`}
                />
            );
        }
        if (entry.kind === 'plan') {
            return (
                <SessionAgentPlanCard
                    plan={summary.plan}
                    agentLabel={summary.agentLabel}
                    activity={planActivity}
                    headerAccessory={headerAccessory}
                    frameStyle={frameStyle}
                    testID={`${testID}-plan`}
                />
            );
        }
        // Pending, removed and Board items keep their own typed states, in the same frame.
        return renderWidgetBody(entry, headerAccessory, frameStyle, bodyPresented, leadsArea);
    };
    const renderWidgetBody = (
        entry: Exclude<SessionCompanionContentItem, { kind: 'summary' } | { kind: 'plan' } | SessionCompanionGlanceItem>,
        headerAccessory: React.ReactNode,
        frameStyle: WidgetFrameStyle,
        bodyPresented: boolean,
        leadsArea: boolean,
    ): React.ReactNode => {
        if (entry.kind === 'pending_widget') {
            // Not resolved yet. Uncertainty is never relabelled as a deletion.
            const retry = (entry.inventory.kind === 'offline'
                || (entry.inventory.kind === 'unavailable'
                    && (entry.inventory.reason === 'server_error' || entry.inventory.reason === 'invalid_response')))
                ? props.boardBinding?.refresh
                : undefined;
            const state = resolvePendingWidgetState(entry.inventory);
            return (
                <WidgetFrame
                    testID={`${testID}-pending-${entry.ref.widgetId}`}
                    frameStyle={frameStyle}
                    placement="companion"
                    leadsArea={leadsArea}
                    title={label(entry)}
                    menu={headerAccessory}
                    body={state.kind === 'loading'
                        ? { kind: 'loading', accessibilityLabel: state.title }
                        : { kind: 'error', tone: state.kind, title: state.title, reason: state.reason,
                            ...(state.diagnosticCode ? { diagnosticCode: state.diagnosticCode } : {}),
                            ...(!props.measurementOnly && retry ? { action: { label: t('common.retry'), onPress: retry } } : {}) }}
                />
            );
        }
        if (entry.kind === 'missing_widget') {
            return (
                <WidgetFrame
                    testID={`${testID}-removed-${entry.ref.widgetId}`}
                    frameStyle={frameStyle}
                    placement="companion"
                    leadsArea={leadsArea}
                    title={label(entry)}
                    menu={headerAccessory}
                    // Only an authoritative inventory reaches this state, so dropping the
                    // reference is the one next step; it never touches the Board.
                    body={{ kind: 'error', tone: 'unavailable', title: t('sessionBoard.item.removed.title'), reason: t('sessionBoard.item.removed.reason'),
                        diagnosticCode: 'session_companion_widget_removed',
                        ...(props.measurementOnly ? {} : { action: { label: t('sessionBoard.companion.actions.removeFromCompanion'), onPress: () => { removeFromCompanion(entry); } } }) }}
                />
            );
        }
        return (
            <SessionWidgetHost
                sessionId={props.session.id}
                serverId={props.serverId}
                session={props.session}
                item={entry.item}
                host="companion"
                frame="section"
                frameStyle={frameStyle}
                headerAccessory={headerAccessory}
                bodyActive={readEnabled}
                actionBinding={resolveActionBinding(entry.item.itemId)}
                density={full ? 'full' : 'compact'}
                expanded={full}
                // Editing and deleting the shared record happen on the Board; the
                // Companion keeps a reference and offers only its own actions.
                canEdit={false}
                heightBounds={{ min: SESSION_COMPANION_WIDGET_BODY_MIN_HEIGHT_PX, max: 520 }}
                {...(bodyPresented && (readEnabled || props.measurementOnly) ? {} : { deferBody: true })}
                resolveSourceAvailability={resolveSourceAvailability}
                {...(pluginRuntime ? { pluginRuntime } : {})}
                {...(!props.measurementOnly && props.callerHostedHtmlRuntime
                    ? { callerHostedHtmlRuntime: props.callerHostedHtmlRuntime }
                    : {})}
                testID={`session-companion-widget-${entry.ref.widgetId}`}
            />
        );
    };

    const label = (entry: SessionCompanionContentItem): string => (
        entry.kind === 'summary'
            ? t('sessionBoard.companion.summary.title')
            : entry.kind === 'plan'
            ? t('sessionCompanion.plan.title')
            : entry.kind === 'widget'
                ? resolveSessionBoardItemTitle(entry.item.state)
                : isSessionCompanionGlanceItem(entry)
                    ? sessionCompanionGlanceLabel(entry)
                    : t('sessionBoard.item.untitled')
    );

    // Geometry and preferences are read at resolution/release, never captured at pickup.
    const liveDrop = React.useRef({ controller, board, dragScope });
    liveDrop.current = { controller, board, dragScope };
    const address = dragScope ? normalizeSessionAddress(dragScope.serverId, props.session.id) : null;
    const widgetMovementSurface = React.useMemo(() => dragScope && address ? { ...dragScope.scope, owner: { kind: 'companion' as const, sessionId: address.sessionId } } : null, [dragScope, address]);
    const widgetMovement = useWidgetMovementAdmission(props.measurementOnly ? null : widgetMovementSurface, controller.preference);
    const admitWidgetMovement = widgetMovement.admit;
    const executeDrop = React.useCallback(async (effect: EntityDropEffectV1): Promise<EntityDropOutcomeV1> => {
        const live = liveDrop.current;
        if (!live.dragScope?.isCurrent() || effect.actionId !== 'session.presentation.apply') {
            return { status: 'refused', reason: { code: 'scope-retired', message: t('entityDragDrop.reasons.gone') } };
        }
        const input = CurrentSessionPresentationActionInputV1Schema.safeParse(effect.input);
        const intent = input.success ? input.data.intent : null;
        if (!intent || (intent.kind !== 'companion.item.add' && intent.kind !== 'companion.item.move')) {
            return { status: 'refused', reason: { code: 'invalid-placement', message: t('entityDragDrop.reasons.generic') } };
        }
        let changed = false;
        const admitted = await applySessionCompanionHumanIntent({
            address: normalizeSessionAddress(live.dragScope.serverId, props.session.id), intent,
            onCompanionMutation: () => { changed = true; },
        });
        return changed ? { status: 'applied' }
            : { status: 'refused', reason: { code: admitted ? 'unchanged' : 'unavailable',
                message: t(admitted ? 'entityDragDrop.reasons.noChange' : 'entityDragDrop.reasons.gone') } };
    }, [props.session.id]);
    const target = (key?: string): NonNullable<SessionSurfaceEntityBinding['target']> => ({
        getDestinationKey: (_context, admission) => sessionSurfaceEntityDropDestinationKey(admission),
        acceptedKinds: ['session-board-item', 'companion-item', 'home-section', 'work-board-widget', 'widget-area-instance'],
        listDestinations: item => {
            const source = item.kind === 'session-board-item' ? liveDrop.current.board?.itemsById.get(item.itemId)?.state : null;
            // An item that draws nothing is no place a person can aim at.
            if (key !== undefined && undrawnKeysRef.current.has(key)) return [];
            return key === undefined
                ? [{ destination: { keep: true }, label: source?.kind === 'ready' && source.item.source.kind !== 'widget'
                    ? t('sessionCompanion.drop.keepBesideChat') : t('sessionBoard.item.moveTargetView', { title: t('sessionBoard.companion.title') }), group: t('sessionBoard.companion.title') }]
                : (['before', 'after'] as const).map(side => ({ destination: { side, itemKey: key },
                    label: t(side === 'before' ? 'entityDragDrop.preview.moveAbove' : 'entityDragDrop.preview.moveBelow', { target: label(items.find(entry => companionItemMeasurementKey(entry) === key)!) }), group: t('sessionBoard.companion.title') }));
        },
        resolve: ({ item, destination }) => {
            const live = liveDrop.current;
            if (!address || !dragScope || !live.dragScope?.isCurrent()) return sessionSurfaceDropRefused('scope-mismatch');
            const anchor = SessionCompanionDestinationSchema.safeParse(destination);
            if (key !== undefined && !anchor.success) return sessionSurfaceDropRefused('anchor-gone');
            const sourceState = item.kind === 'session-board-item' ? live.board?.itemsById.get(item.itemId)?.state : null;
            const copying = sourceState?.kind === 'ready' && sourceState.item.source.kind !== 'widget';
            return resolveSessionCompanionEntityDrop({ item, scope: dragScope.scope, address, board: live.board,
                widgetSourceRef: widgetMovement.sourceRef,
                items: live.controller.preference.items, ready: live.controller.availability === 'ready',
                ...(anchor.success ? { anchor: anchor.data } : {}),
                preview: { verb: copying ? t('sessionCompanion.drop.keepBesideChat') : key === undefined ? t('sessionBoard.item.moveTargetView', { title: t('sessionBoard.companion.title') })
                    : t(anchor.success && anchor.data.side === 'before' ? 'entityDragDrop.preview.moveAbove' : 'entityDragDrop.preview.moveBelow', { target: key ? label(items.find(entry => companionItemMeasurementKey(entry) === key)!) : t('sessionBoard.companion.title') }),
                    target: t('sessionBoard.companion.title'),
                    ...(copying ? { consequence: t('entityDragDrop.surface.copyDetail') } : {}) } });
        },
        execute: executeDrop,
        autoscroll: pointer => { dragPointerY.value = pointer.y; dragAutoscrollActive.value = true; },
    });
    const canDrag = !props.measurementOnly && controller.availability === 'ready' && dragScope && address;
    const surfaceDrag = useSessionSurfaceEntityDrag(canDrag ? { scope: dragScope.scope, isCurrent: () => dragScope.isCurrent(),
        admitWidgetMovement,
        title: t('sessionBoard.companion.title'), getItem: () => null, target: target() } : null);
    const scrollViewportBounds = useDragSessionWindowBounds(dragRuntime, scrollRef);
    const readScrollViewportBounds = React.useCallback(
        () => scrollViewportBounds.getBounds() ?? scrollWindow.current,
        [scrollViewportBounds],
    );
    const refreshGeometry = React.useCallback(() => {
        scrollViewportBounds.invalidate();
        surfaceDrag.refresh();
        if (dragRuntime.getSnapshot().phase === 'idle') return;
        void measureWindowBounds(sessionSurfaceMeasurable(scrollRef.current)).then(bounds => { scrollWindow.current = bounds; viewportTop.value = bounds?.y ?? 0; });
    }, [dragRuntime, scrollViewportBounds, surfaceDrag.refresh, viewportTop]);
    useSessionSurfaceGeometryRefresh(refreshGeometry);
    React.useEffect(() => {
        const update = () => {
            // The selected target's autoscroll callback re-arms this owner. A
            // changed selection/phase stops the previously selected rail.
            dragAutoscrollActive.value = false;
            dragPointerY.value = null;
        };
        update(); return (dragRuntime.subscribeSnapshot ?? dragRuntime.subscribe)(update);
    }, [dragRuntime, dragScope, dragAutoscrollActive, dragPointerY]);

    return <View style={styles.scroll}>
        <>

        <ScrollView ref={node => { scrollRef.current = node; scrollViewportBounds.invalidate(); surfaceDrag.ref(node); }} style={styles.scroll} contentContainerStyle={full ? [styles.content, styles.contentFull] : styles.content} testID={testID}
            onScroll={event => { scrollOffsetY.current = event.nativeEvent.contentOffset.y; scrollOffset.value = scrollOffsetY.current;
                voiceViewportTracker.onScroll(event); widgetDemandTracker.onScroll(event);
                if (dragRuntime.getSnapshot().phase === 'carrying') dragRuntime.refresh();
                }}
            onContentSizeChange={(_width, height) => { contentHeight.value = height; if (dragRuntime.getSnapshot().phase === 'carrying') dragRuntime.refresh(); }}
            onLayout={event => { voiceViewportTracker.onLayout(event); widgetDemandTracker.onLayout(event); viewportHeight.value = event.nativeEvent.layout.height; refreshGeometry(); }} scrollEventThrottle={16}>
            {/* While a Voice conversation runs, its section leads the Companion (lab voice-presence A). */}
            {props.measurementOnly ? null : <VoiceCompanionSection tracker={voiceViewportTracker} testID={`${testID}-voice`} onReveal={revealVoice} />}
            {/* Last-known facts: one quiet line for the whole Companion, under its title (lab crows B). */}
            {summaryExact && summary.stale ? (
                <SessionSummaryFreshnessLine model={summary} session={props.session} serverId={props.serverId ?? null}
                    machineName={machineName} presentation="chip" testID={`${testID}-freshness`} />
            ) : null}
            {overview && contentAddress ? (
                <SessionOverviewGroups address={contentAddress} session={props.session} summary={summary}
                    {...(summaryDestinations ? { summaryDestinations } : {})} demanded={readEnabled} testID={`${testID}-overview`} />
            ) : null}
            {items.length === 0 ? (
                <SurfaceStateCard
                    testID={`${testID}-empty`}
                    kind="empty"
                    title={t('sessionBoard.companion.empty.title')}
                    reason={t('sessionBoard.companion.empty.reason')}
                    note={t('sessionBoard.companion.empty.note')}
                    accessibilitySemantics="status"
                    {...(!addBinding ? {} : {
                        secondaryAction: {
                            label: t('sessionCompanion.picker.chooseWidget'),
                            onPress: () => { setPickerRequest((request) => request + 1); },
                        },
                    })}
                    {...(props.measurementOnly ? {} : {
                        action: {
                            label: t('sessionBoard.companion.actions.addSummary'),
                            // One atomic local mutation seeds the summary and reveals
                            // the Companion together, never as two observable steps.
                            onPress: () => { void showSessionCompanionItem({
                                address: contentAddress, companion: controller, publishNotice: publishPresentationNotice,
                                noticeKeyPrefix: buildSessionPresentationNoticeKeyPrefix(contentAddress, sessionId),
                                item: { kind: 'builtin', id: 'session_summary' },
                                revealAfterMutation: () => {},
                            }); },
                        },
                    })}
                />
            ) : items.map((entry, index) => {
                const key = companionItemMeasurementKey(entry);
                const frameStyle = frameStyleOf(entry);
                return (
                    <React.Fragment key={key}>
                    {/* A card set apart from what is above it: the list's gap, as between Board cards. */}
                    {frameStyle === 'card' && index > 0 ? <View style={styles.cardGap} /> : null}
                    <SessionCompanionItemFrame
                        testID={`${testID}-item-${key}`}
                        label={label(entry)}
                        {...(props.measurementOnly ? {} : { viewport: widgetDemandTracker })}
                        onLayout={props.measurementOnly && !props.onMeasuredCardBounds ? undefined : (event) => reportCardLayout(key, event)}
                        {...(canDrag ? {
                            entityDrag: {
                                scope: dragScope.scope, title: label(entry),
                                admitWidgetMovement,
                                isCurrent: () => dragScope.isCurrent() && liveDrop.current.controller.preference.items.some(ref => sessionCompanionItemKey(ref) === key),
                                getItem: () => ({ kind: 'companion-item' as const, scope: dragScope.scope, address, item: entry.ref }),
                                target: { ...target(key), parentId: surfaceDrag.targetId,
                                    containsPointer: pointer => {
                                        const viewport = readScrollViewportBounds();
                                        return !!viewport && pointer.y >= viewport.y && pointer.y <= viewport.y + viewport.height && pointer.x >= viewport.x && pointer.x <= viewport.x + viewport.width;
                                    },
                                },
                                pointerDestination: (bounds: WindowBounds, pointer: Readonly<{ x: number; y: number }>) => ({ side: pointer.y < bounds.y + bounds.height / 2 ? 'before' : 'after', itemKey: key }),
                                getCompanionTarget: () => ({ itemKey: key, items: liveDrop.current.controller.preference.items }),
                                keyboardDestination: (intent, selected, destinations) => intent === 'previous' || intent === 'next'
                                    ? resolveSessionSurfaceKeyboardDestination({ itemKey: key, orderedKeys: liveDrop.current.controller.preference.items.map(sessionCompanionItemKey).filter(other => other === key || !undrawnKeysRef.current.has(other)), selected, destinations, direction: intent,
                                        readAnchor: destination => { const parsed = SessionCompanionDestinationSchema.safeParse(destination.destination); return parsed.success ? { side: parsed.data.side, itemId: parsed.data.itemKey } : null; } }) : null,
                                getNativeBounds: () => {
                                    const viewport = readScrollViewportBounds();
                                    const rect = cardRectsRef.current.get(key);
                                    return viewport && rect ? { ...rect, x: viewport.x + rect.x, y: viewport.y + rect.y - scrollOffsetY.current } : null;
                                },
                            },
                        } : {})}
                        actions={props.measurementOnly ? [] : buildSessionCompanionItemActions({
                            index,
                            count: items.length,
                            isPresented: (at) => !undrawnKeysRef.current.has(itemMeasurementKeys[at] ?? ''),
                            moveTo: (toIndex) => { moveCompanionItemTo(entry, toIndex); },
                            remove: () => { removeFromCompanion(entry); },
                            ...(entry.ref.kind === 'widget' && boardReachable && props.onRevealBoardItem
                                ? { openOnBoard: () => props.onRevealBoardItem?.(entry.ref.kind === 'widget' ? entry.ref.widgetId : '') }
                                : {}),
                            ...(entry.kind === 'widget' && props.onManageBoardItemPlugin
                                && entry.item.state.kind === 'ready'
                                && entry.item.state.item.source.kind === 'widget'
                                && entry.item.state.item.source.instance.definition.kind === 'installed'
                                ? { managePlugin: () => props.onManageBoardItemPlugin?.(entry.ref.widgetId) }
                                : {}),
                            frame: {
                                surfaceDefault: frameSurfaceDefault,
                                override: entry.ref.frameStyle ?? null,
                                onSet: (style: WidgetFrameStyle | null) => setCompanionItemFrameStyle(entry, style),
                            },
                        })}
                        instanceControls={instanceControls(entry)}
                    >
                        {(accessory, instanceView, bodyPresented) => renderBody(entry, accessory, frameStyle, instanceView, bodyPresented)}
                    </SessionCompanionItemFrame>
                    </React.Fragment>
                );
            })}
            {!full && !props.measurementOnly ? (
                <SessionCompanionDropSlot scope={dragScope?.scope ?? null} address={address} targetId={surfaceDrag.targetId} testID={`${testID}-drop`} />
            ) : null}
            {addBinding ? (
                // Rendered while empty too, so "Choose a widget…" has its anchor; the
                // phone seats the visible control in its navigation bar instead.
                <SessionCompanionAddControl
                    binding={addBinding}
                    variant={props.addPlacement === 'external' || items.length === 0 ? 'anchor' : 'row'}
                    openRequest={pickerRequest}
                    testID={`${testID}-add`}
                />
            ) : null}
        </ScrollView>

        <SessionSurfaceEntityFeedback kind="companion-item" scope={dragScope?.scope ?? null} address={address} testID={`${testID}-move`} />
        </>
    </View>;
});
