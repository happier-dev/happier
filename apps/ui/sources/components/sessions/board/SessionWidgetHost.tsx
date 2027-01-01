import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import * as React from 'react';
import { Platform, Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import type {
    SessionBoardItemWidth,
    SessionSurfaceItemV1,
} from '@happier-dev/protocol/sessions/board';
import { getSessionBoardWidgetFootprintV1, resolveSessionBoardWidgetSizeV1 } from '@happier-dev/protocol/widgets';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { WidgetFrame, type WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { WidgetFrameBodyCaptionContext, WidgetFrameBodyMetaContext } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { focusNativeAccessibilityTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import {
    HostedHtmlSurfaceAdapter,
    type CallerHostedHtmlRuntime,
} from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { Session } from '@/sync/domains/state/storageTypes';
import {
    type SessionBoardItemProjection,
    type SessionBoardMountHost,
} from '@/sync/domains/session/board';

import { SessionBoardDeclarativeContent } from './SessionBoardDeclarativeContent';
import { SessionWalkthroughWidgetContent } from './SessionWalkthroughWidgetContent';
import { UnavailableInstalledWidget, WidgetAboutContext } from '@/components/widgets/InstalledWidgetSurface';
import { WidgetSurface } from '@/components/widgets/surface/WidgetSurface';
import { useViewCheckBell } from '@/components/workflows/checks/useViewCheckBell';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { useSessionWidgetSurface, useWidgetInputsEditor } from '@/components/widgets/surface/useWidgetInputsEditor';
import { readSessionWidgetProvidedContext } from '@/components/widgets/surface/sessionWidgetContext';
import { useWidgetDefinitionFlows, type WidgetDefinitionSessionItem } from '@/components/widgets/definitions/useWidgetDefinitionFlows';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { runWidgetDefinitionCommand } from '@/components/widgets/definitions/widgetDefinitionCommands';
import { HostedHtmlVisualSnapshotCaptureContext, type HostedHtmlVisualSnapshotReader } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { isLivePage, useKeepPageMenu } from './kept/useKeepPageMenu';
import { LivePageFacts } from './LivePageFacts';
import { usePageParts } from './kept/usePageParts';
import { ArrangePagePanel } from './ArrangePagePanel';
import { useSessionPageSnapshotWindow } from './SessionPageSnapshotWindow';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { WidgetSnapshotCaptureContext } from '@/components/widgets/definitions/widgetSnapshotCapture';
import type { WidgetSetupSubmitResult } from '@/components/widgets/add/widgetSetupModel';
import { useWidgetFrameRename } from '@/components/widgets/frame/useWidgetFrameRename';
import { WIDGET_MENU_MAX_HEIGHT_PX } from '@/components/widgets/frame/widgetFrameMenu';
import { useSessionHostWidgetDescriptor } from '@/components/widgets/surface/useSessionHostWidgetDescriptor';
import { resolveWidgetSizeChoicesV1, canPromoteSessionWidgetDefinitionSourceV1, projectWidgetDefinitionPromotionBindingsV1, type WidgetInputBindingsV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';
import { renderWidgetSizeMenuSection, stepWidgetSizeControl, type WidgetSizeControl } from '@/components/widgets/frame/WidgetSizeControl';
import { useWidgetInstanceDescriptor } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useUser } from '@/sync/domains/state/storage';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import { resolveBoardWidgetProvenance } from '@/components/widgets/boardWidgetProvenance';
import type { SessionPluginRuntimeState } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { resolveSessionBoardActionAudience, type SessionBoardHostActionBinding } from './sessionBoardHostActions';
import {
    resolveSessionBoardItemMark,
    resolveSessionBoardItemPresentation,
    resolveSessionBoardItemTitle,
    type SessionBoardItemActionKind,
    type SessionBoardSourceAvailabilityResolver,
} from './sessionBoardItemPresentation';
import {
    resolveSessionBoardItemHeight,
    resolveSessionBoardReplyHeight,
    type SessionBoardHeightBounds,
} from './sessionBoardItemHeight';
import { SessionSurfaceEntityDragHandle, SessionSurfaceEntityTargetFeedback, useSessionSurfaceEntityDrag, type SessionSurfaceEntityBinding } from './SessionSurfaceEntityDrag';
import { buildSessionBoardItemActions, type SessionBoardItemMenuInput } from './sessionBoardItemMenu';
import { SessionVisualCopyPanel } from './SessionVisualCopyPanel';
import { copySessionVisualToSession } from './sessionVisualSessionCopy';
import { resolveSessionBoardFailurePresentation } from './sessionBoardFailurePresentation';
import { useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';
import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import { storage } from '@/sync/domains/state/storage';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { SessionVisualNetworkPanel } from './SessionVisualNetworkPanel';
import { readSessionVisualNetworkChoice, type SessionVisualNetworkChoice } from './sessionBoardVisualNetwork';
import { WidgetFlowShell } from '@/components/widgets/flow/WidgetFlowShell';
import { useSessionVisualPresentationActive } from './useSessionVisualPresentationActive';

/**
 * The ONE durable Board item shell.
 *
 * It owns the item's title, provenance, frame, height and typed states, derives
 * whether this placement is the executable mount, and then hands rendering to the
 * incumbent renderer for the item's source. It never renders surface content
 * itself and never branches per host: Details, focused Details, the compact
 * sidebar, inline transcript references, the mobile Cockpit and the Companion all
 * mount this component through one of the three presentations below.
 *
 * Protocol and persistence say `item`; `widget` is the word people see.
 */

export type SessionWidgetDensity =
    /** The spacious Board grid. */
    | 'full'
    /** The one-column sidebar monitor/navigator. */
    | 'compact'
    /** A compact reference presentation. */
    | 'preview';

export type SessionWidgetHostProps = Readonly<{
    /** The Board is saving a change: this card's own changes wait, in place. */
    changesHeld?: boolean;
    /** The change being saved is this card's. */
    saving?: boolean;
    entityDrag?: SessionSurfaceEntityBinding;
    /** Publishes the title this card shows (null, with the title it held, when it leaves) to the Board's drag descriptions. */
    onDisplayTitle?: (title: string | null, previous?: string) => void;
    sessionId: string;
    serverId?: string | null;
    /** Exact Session projection captured by the route/shell owner. */
    session?: Session;
    item: SessionBoardItemProjection;
    host: SessionBoardMountHost;
    /** Whether this surface consumes the body; transcript repeats select one occurrence. */
    bodyActive?: boolean;
    density: SessionWidgetDensity;
    /** Lane 04 `editSessionRecords`. Actions the person cannot perform are absent, not disabled. */
    canEdit: boolean;
    /** Shared layout width intent, reported to assistive technology; the grid applies it. */
    width?: SessionBoardItemWidth;
    /**
     * The host's own measured height range. A transcript reply (`frame: 'reply'`) has none: the
     * item's declared height policy decides alone there.
     */
    heightBounds?: SessionBoardHeightBounds;
    /**
     * The mounted surface decides, from its own scroll geometry, that this card
     * is far enough outside the viewport that its body is not worth building
     * yet. Card chrome — title, menu, accessibility identity — always renders;
     * only the document, hosted surface or plugin frame waits.
     */
    deferBody?: boolean;
    /** Bounded renderer height report for an `auto` item, when the host measured one. */
    reportedHeight?: number | null;
    onIntrinsicHeightChange?: (height: number) => void;
    /**
     * The canonical expanded route for this item. Card geometry no longer bounds
     * the content, so a long or read-only note is fully readable and selectable
     * instead of being clipped or truncated.
     */
    expanded?: boolean;
    actionBinding?: SessionBoardHostActionBinding | null;
    resolveSourceAvailability?: SessionBoardSourceAvailabilityResolver;
    /** Exact Session-scoped plugin projection/currentness for executable items. */
    pluginRuntime?: SessionPluginRuntimeState;
    /** PEP-owned caller-HTML authority/bridge binding for this exact Session. */
    callerHostedHtmlRuntime?: CallerHostedHtmlRuntime;
    /** Hand this item to the placement that can run it. */
    onOpenHere?: () => void;
    /** Delete the shared record and every placement, through the shared Board Action. */
    onRemove?: () => void;
    onManagePlugin?: () => void;
    onPrepareEncryption?: () => void;
    /** Inline rename; commits on Enter/blur, Escape restores. Full density only. */
    onRename?: (title: string) => void | Promise<void>;
    /**
     * A configured widget's Edit inputs… and in-card repair (lab `dashboards` dbind E): this copy's
     * new bindings, through the Board's item owner. Editors only.
     */
    onSetInputs?: (bindings: WidgetInputBindingsV1) => Promise<WidgetSetupSubmitResult>;
    /** Edit content in place when the mounted Board controller publishes a real editor handler. */
    onEdit?: () => void;
    /** An HTML visual's network access (none, exact sites, any site), through the Board's item update. Editors only. */
    onSetNetwork?: (network: SessionVisualNetworkChoice) => Promise<WidgetSetupSubmitResult>;
    /**
     * The Board facts this card's menu and Network access flow read (Pin, Edit, Network access, Delete), demanded only
     * while one of them is open: a transcript reply has no Board of its own to keep that inventory loaded.
     */
    acquireMenuContent?: () => () => void;
    /** Persist one semantic Board width. Full density only. */
    onResize?: (width: SessionBoardItemWidth) => void;
    /** Persist one anchored move within the current Board view. */
    onMove?: (direction: 'before' | 'after') => void;
    /** There is a sibling to anchor against. At a view's end the direction is omitted. */
    canMoveBefore?: boolean;
    canMoveAfter?: boolean;
    /** Its neighbours stand beside it in the same row. */
    sharesRow?: boolean;
    /** Other shared Board views available to the same semantic move operation. */
    moveDestinations?: readonly Readonly<{ id: string; title: string }>[];
    onMoveToView?: (viewId: string) => void;
    /**
     * Persist one semantic height intent. Height belongs to the item, not the
     * placement, so the same content keeps a coherent vertical intent on every
     * Board view. Never a pixel value.
     */
    onSetHeight?: (height: SessionSurfaceItemV1['height']) => void;
    /** Add this existing shared item to the viewer's local Companion and reveal it. */
    onAddToCompanion?: () => void;
    /** Remove only the viewer-local Companion reference. */
    onRemoveFromCompanion?: () => void;
    /** Open the canonical expanded/full-content route for this item. */
    onReadFull?: () => void;
    /** Drop this view's placement. The shared item record survives. */
    /** Places this same item on the Board (a transcript reply offers it while the Board places it nowhere). */
    onPinToBoard?: () => void;
    /** A reply's Board facts are loading for a viewer who may edit; see `SessionBoardItemMenuInput.boardFactsPending`. */
    boardFactsPending?: boolean;
    onUnpin?: () => void;
    /** Exact one-shot focus handoff after this item replaces its editor. */
    focusHeadingRequestId?: number;
    onHeadingFocusHandled?: (requestId: number) => void;
    /** Host-specific truthful navigation label (for example, Open in Details). */
    openActionLabel?: string;
    /**
     * `section` places the item in the Companion column (lab F1) with the Companion's metrics; the
     * header stays quiet (widgets-polish): no mark says where the record lives.
     * `reply` places it in a transcript reply: borderless on the thread, on the reply's left edge,
     * its body exactly as tall as the item's declared policy says (never a nested scroll).
     */
    frame?: 'card' | 'section' | 'reply';
    /**
     * Card or plain, already resolved by the placement (the item's override, else the surface's
     * Appearance default). Absent: the placement's default (Board card, Companion plain).
     */
    frameStyle?: WidgetFrameStyle;
    /** The item just arrived while the viewer was looking: the frame's one-shot ring. */
    fresh?: boolean;
    /**
     * The Board's shared per-placement frame override and the Board's Appearance default, for the
     * ⋯ menu's Show/Hide frame. Present only where the viewer may edit the Board layout.
     */
    frameOverride?: SessionBoardItemMenuInput['frame'];
    /** A placement's own controls (reorder, its item menu), drawn at the end of the header line. */
    headerAccessory?: React.ReactNode;
    /**
     * A read-only monitor card (the compact sidebar) is itself the way onto the Board: the whole
     * card opens the item where it is edited.
     */
    onPressCard?: () => void;
    testID?: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    ground: {
        paddingHorizontal: theme.space.s14,
        paddingTop: theme.space.s6,
        borderRadius: 14,
        backgroundColor: theme.colors.surface.inset,
    },
    titleWrap: {
        flexShrink: 1,
        minWidth: 0,
    },
    // The frame's title and source steps (the same as every widget frame), drawn here because the
    // Board's title is also a rename field and a drag handle.
    title: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('sectionTitle'),
        color: theme.colors.text.primary,
    },
    // The card's own region, laid over it without drawing or taking input: a real rectangle for Post a snapshot to open from
    // (the popover measurer rejects zero-size anchors).
    cardRegion: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    provenanceStack: { minWidth: 0, flexShrink: 1 },
    provenance: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
    },
    controls: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s2,
    },
    body: {
        minHeight: 0,
    },
    bodyFill: { flexGrow: 1 },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        paddingTop: theme.space.s10,
    },
}));

/**
 * A widget's source line. For an installed surface it names the real plugin and
 * contribution, so two plugin widgets on one Board stay distinguishable while
 * loading, updating and unavailable — see `widgetPresentation`.
 */
function itemProvenance(
    item: SessionBoardItemProjection,
    runtime: SessionPluginRuntimeState | undefined,
    viewerAccountId: string | undefined,
    posterDisplayName: string | null,
): ReturnType<typeof resolveBoardWidgetProvenance> | null {
    if (item.state.kind !== 'ready') return null;
    return resolveBoardWidgetProvenance(
        item.state.item.source,
        runtime?.pluginUiProjection ?? null,
        { snapshot: item.state.item.snapshot, viewerAccountId, posterDisplayName },
    );
}

function actionLabel(kind: SessionBoardItemActionKind): string {
    switch (kind) {
        case 'remove':
            return t('sessionBoard.item.actions.remove');
        case 'openHere':
            return t('sessionBoard.item.actions.openHere');
        case 'managePlugin':
            return t('sessionBoard.item.actions.managePlugin');
        case 'prepareEncryption':
            return t('sessionBoard.item.actions.prepareEncryption');
    }
}

type SessionInstalledWidgetSurfaceProps = Omit<React.ComponentProps<typeof WidgetSurface>, 'appRuntime'>;

/** Isolates AppShell plugin-projection currentness to widget cards so declarative/hostedHtml/walkthrough cards never subscribe. */
const SessionInstalledWidgetSurface = React.memo(function SessionInstalledWidgetSurface(
    props: SessionInstalledWidgetSurfaceProps,
): React.ReactElement {
    const appRuntime = useAppShellPluginUiProjectionCurrentness();
    return <WidgetSurface {...props} appRuntime={appRuntime} />;
});

const SessionWidgetHostMemo = React.memo(function SessionWidgetHostInner(props: SessionWidgetHostProps): React.ReactElement {
    const viewerScope = useActiveServerAccountScope();
    const viewerLifetime = useActiveServerAccountScopeLifetime();
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const testID = props.testID ?? `session-board-item-${props.item.itemId}`;
    const [bodyCaption, setBodyCaption] = React.useState<string | null>(null);
    const [bodyMeta, setBodyMeta] = React.useState<React.ReactNode>(null);
    const [hostedFrameReportedHeight, setHostedFrameReportedHeight] = React.useState<number | null>(props.reportedHeight ?? null);
    const measuredHeightRef = React.useRef<number | null>(null);
    const onReportIntrinsicHeight = React.useCallback((height: number) => {
        if (!Number.isFinite(height) || height <= 0 || measuredHeightRef.current === height) return;
        measuredHeightRef.current = height;
        setHostedFrameReportedHeight(height);
        props.onIntrinsicHeightChange?.(height);
    }, [props.onIntrinsicHeightChange]);
    const onDeclarativeLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        onReportIntrinsicHeight(height);
    }, [onReportIntrinsicHeight]);
    const headingRef = React.useRef<Readonly<{ focus?: () => void }> | null>(null);
    const handledHeadingFocusRequestRef = React.useRef<number | null>(null);
    React.useEffect(() => {
        const requestId = props.focusHeadingRequestId;
        if (requestId === undefined || handledHeadingFocusRequestRef.current === requestId) return;
        const target = headingRef.current;
        if (!target) return;
        handledHeadingFocusRequestRef.current = requestId;
        target.focus?.();
        focusNativeAccessibilityTarget(target as FocusReturnTarget);
        props.onHeadingFocusHandled?.(requestId);
    }, [props.focusHeadingRequestId, props.onHeadingFocusHandled]);
    const state = props.item.state;
    const presented = useSessionVisualPresentationActive();
    const bodyActive = props.bodyActive !== false && presented;
    const mountMode = state.kind !== 'ready' ? 'inert' : bodyActive ? 'executable' : 'preview';
    const canOpenElsewhere = props.onOpenHere !== undefined;
    const embeddedPresentation = props.expanded === true ? 'fill' as const : 'content' as const;
    // This resolver proves renderer presence only. Both executable bodies and
    // inert widget references delegate exact-target admission to WidgetSurface.
    const presentation = resolveSessionBoardItemPresentation({
        state,
        // Density is chrome; this surface's actual presentation controls its body.
        mountMode,
        canEdit: props.canEdit,
        canOpenElsewhere,
        // The one embedded presentation this host will mount, from the live `expanded` fact
        // it owns — so renderer admission and the mount agree on the same presentation.
        embeddedPresentation,
        ...(props.resolveSourceAvailability
            ? { resolveSourceAvailability: props.resolveSourceAvailability }
            : {}),
    });

    // A configured widget's inputs: Edit inputs… in the menu and the card's repair line open the
    // same step, for this copy only. The Board fills "This session" with its own Session.
    const widgetInstance = state.kind === 'ready' && state.item.source.kind === 'widget' ? state.item.source.instance : null;
    const installedDescriptor = useSessionHostWidgetDescriptor({ serverId: props.serverId ?? null, sessionId: props.sessionId, instance: widgetInstance });
    const boardSurface = useSessionWidgetSurface({ owner: 'sessionBoard', serverId: props.serverId, sessionId: props.sessionId, session: props.session ?? null });
    const widgetDescriptor = useWidgetInstanceDescriptor(boardSurface.scope, widgetInstance, installedDescriptor);
    // A widget card is named by the shared widget-name owner (its own name, else its definition's title) so an
    // installed surface never shows its local id; the stored title is the fallback for every other source.
    const title = widgetInstance ? resolveWidgetInstanceTitle(widgetInstance, widgetDescriptor, { fallbackTitle: resolveSessionBoardItemTitle(state) })
        : resolveSessionBoardItemTitle(state);
    // The title this card shows is the one name the Board uses for it: the carried ghost and every drop place that
    // describes it read it from here.
    const onDisplayTitle = React.useRef(props.onDisplayTitle);
    onDisplayTitle.current = props.onDisplayTitle;
    React.useEffect(() => {
        onDisplayTitle.current?.(title);
        return () => onDisplayTitle.current?.(null, title);
    }, [title]);
    const entityDrag = useSessionSurfaceEntityDrag(props.entityDrag ?? null);
    const [hostWidth, setHostWidth] = React.useState(0);
    const narrow = hostWidth > 0 && hostWidth < NARROW_CARD_WIDTH_PX;
    const onHostLayout = React.useCallback((event: LayoutChangeEvent) => {
        setHostWidth(Math.round(event.nativeEvent.layout.width));
        entityDrag.onLayout();
    }, [entityDrag]);
    const sameHome = !!viewerScope && (!props.serverId || areServerProfileIdentifiersEquivalent(viewerScope.serverId, props.serverId));
    const posterId = sameHome && state.kind === 'ready' ? state.item.snapshot?.postedByAccountId : undefined;
    const cachedPoster = useUser(posterId);
    // Shared viewers need not be friends with the author. Reuse the captured-Home people
    // reader used by Discussions, including its unavailable-profile and retirement handling.
    const posterProfiles = useDiscussionParticipantProfiles({
        scope: viewerScope ?? { serverId: '', accountId: '' },
        roster: null,
        accountIds: posterId ? [posterId] : [],
        enabled: props.bodyActive !== false && !!posterId && cachedPoster === undefined && posterId !== viewerScope?.accountId,
        accountLifetime: viewerLifetime,
    });
    const poster = cachedPoster ?? posterProfiles.accounts.get(posterId ?? '')?.profile;
    const provenance = itemProvenance(props.item, props.pluginRuntime, sameHome ? viewerScope?.accountId : undefined,
        poster ? formatAccountDisplayName(poster) : null);
    // One header grammar at every density (F1): mark · title · source · meta · controls.
    const section = props.frame === 'section';
    const reply = props.frame === 'reply';
    // The monitor card opens on the Board from its heading (kind + title). Only the heading presses:
    // the card also holds its own menu and body controls, and a pressable card around them would
    // nest one button inside another.
    const onPressCard = props.onPressCard;
    const TitleFrame = (onPressCard ? Pressable : View) as React.ComponentType<React.ComponentProps<typeof Pressable>>;
    const titleFrameProps = onPressCard ? {
        testID: `${testID}-open`,
        onPress: onPressCard,
        accessibilityRole: 'button' as const,
        accessibilityLabel: provenance ? `${title}, ${provenance.label}` : title,
    } : {};
    const hostedHtmlTarget = React.useMemo(() => ({
        kind: 'session' as const,
        sessionId: props.sessionId,
    }), [props.sessionId]);

    const renameEnabled = props.density === 'full' && props.canEdit && props.onRename !== undefined;
    const onRename = props.onRename;
    const rename = useWidgetFrameRename({
        title,
        testID,
        // An empty or unchanged title keeps the one it had.
        ...(renameEnabled ? { onRename: (next: string) => { if (next.length > 0 && next !== title) return onRename?.(next); } } : {}),
    });
    const beginRename = rename.begin;

    const fromAnotherPerson = state.kind === 'ready' && state.item.fromAnotherPerson === true;
    const sessionOwned = useSessionOwnedByViewer(props.sessionId, boardSurface.scope?.serverId);
    const boardActionContentWrittenByViewer = resolveSessionBoardActionAudience(props.item, sessionOwned) === 'viewer' ? true : undefined;
    const inputs = useWidgetInputsEditor({
        instance: widgetInstance,
        candidate: widgetDescriptor,
        scope: boardSurface.scope,
        context: boardSurface.context,
        audience: 'shared',
        othersCanWrite: fromAnotherPerson,
        ...(props.canEdit && props.onSetInputs ? { setInputs: props.onSetInputs } : {}),
        testID,
    });

    // About this widget, Save as your widget and Post a snapshot (lab dagent G2/G3, dscope VS): one shared owner. They open
    // on this card (`card`); only Edit inputs anchors at the ⋯.
    const readyItem = state.kind === 'ready' ? state.item : null;
    const cardRegionRef = React.useRef<View>(null);
    const card = React.useMemo(() => ({
        anchorRef: cardRegionRef,
        // Web scrolls the card to the top of the pane so a flow opens downward over its own card.
        reveal: () => {
            const node: unknown = cardRegionRef.current;
            if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) node.scrollIntoView({ block: 'start' });
        },
    }), []);
    const [copyFlow, setCopyFlow] = React.useState<'save' | 'share' | null>(null);
    const [networkFlow, setNetworkFlow] = React.useState(false);
    const closeNetworkFlow = React.useCallback(() => setNetworkFlow(false), []);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const menuDemand = menuOpen || networkFlow;
    const acquireMenuContent = props.acquireMenuContent;
    React.useEffect(() => (menuDemand ? acquireMenuContent?.() : undefined), [acquireMenuContent, menuDemand]);
    const onSetNetwork = props.onSetNetwork;
    const editNetwork = React.useMemo(() => props.canEdit && onSetNetwork && readyItem && readSessionVisualNetworkChoice(readyItem) !== null
        ? () => { card.reveal(); setNetworkFlow(true); } : undefined, [card, onSetNetwork, props.canEdit, readyItem]);
    const closeCopyFlow = React.useCallback(() => setCopyFlow(null), []);
    const keepPage = useKeepPageMenu({
        serverId: boardSurface.scope?.serverId ?? null, sessionId: props.sessionId, itemId: props.item.itemId,
        item: readyItem, menuOpen, active: props.bodyActive !== false && props.density !== 'preview',
    });
    const copyAccount = boardSurface.scope && viewerScope?.serverId === boardSurface.scope.serverId ? viewerScope : null;
    const pageParts = usePageParts({
        serverId: copyAccount?.serverId ?? '',
        accountId: copyAccount?.accountId ?? null,
        sessionId: props.sessionId,
        itemId: props.item.itemId,
        revision: props.item.revision,
        enabled: copyAccount !== null && bodyActive && presentation.kind === 'content'
            && readyItem?.source.kind === 'hostedHtml' && props.item.revision !== null && Boolean(props.callerHostedHtmlRuntime),
    });
    const [arrangeOpen, setArrangeOpen] = React.useState(false);
    const closeArrange = React.useCallback(() => setArrangeOpen(false), []);
    // Only a page that names its parts can be put in one's own order.
    const arrangeable = (pageParts.parts?.length ?? 0) > 1;
    const arrangePage = React.useMemo(() => arrangeable ? () => { card.reveal(); setArrangeOpen(true); } : undefined, [arrangeable, card]);
    // The mounted page lends how to copy what it shows; it is asked only when the person posts a snapshot.
    const pageReader = React.useRef<HostedHtmlVisualSnapshotReader | null>(null);
    const lendPageReader = React.useCallback((read: HostedHtmlVisualSnapshotReader) => {
        pageReader.current = read;
        return () => { if (pageReader.current === read) pageReader.current = null; };
    }, []);
    const pageAvailability = {
        readWaitingReason: props.callerHostedHtmlRuntime?.readWaitingReason,
        waitingReason: presentation.kind === 'state' ? presentation.card.waitingReason : undefined,
    };
    const snapshotAvailability = React.useRef(pageAvailability);
    snapshotAvailability.current = pageAvailability;
    const readPage = React.useCallback<HostedHtmlVisualSnapshotReader>((revision, signal) => {
        const { readWaitingReason, waitingReason } = snapshotAvailability.current;
        const unavailable = readWaitingReason?.() ?? waitingReason;
        if (unavailable) return Promise.resolve({ ok: false, code: unavailable });
        return pageReader.current?.(revision, signal) ?? Promise.resolve({ ok: false, code: 'frame_missing' });
    }, []);
    const openPageSnapshot = useSessionPageSnapshotWindow();
    const { revision: pageRevision, itemId: pageItemId } = props.item;
    const pageSnapshot = React.useMemo(() => copyAccount && pageRevision !== null && readyItem && isLivePage(readyItem)
        ? () => openPageSnapshot({ account: copyAccount, sessionId: props.sessionId, itemId: pageItemId, revision: pageRevision, item: readyItem, readPage })
        : undefined, [copyAccount, openPageSnapshot, pageItemId, pageRevision, props.sessionId, readPage, readyItem]);
    const copyable = Boolean(readyItem && canPromoteSessionWidgetDefinitionSourceV1(readyItem.source) && copyAccount);
    const saveHtml = React.useMemo(() => copyable && readyItem?.source.kind === 'hostedHtml' ? () => { card.reveal(); setCopyFlow('save'); } : undefined, [card, copyable, readyItem?.source.kind]);
    const shareVisual = React.useMemo(() => copyable ? () => { card.reveal(); setCopyFlow('share'); } : undefined, [card, copyable]);
    // Copy to another session (V-OP-02): the exact revision on screen, into a Session the viewer may edit,
    // through the same upsert copySource an agent sends. The picker is the incumbent Session picker.
    const sourceRevision = props.item.revision;
    const copyServerId = boardSurface.scope?.serverId ?? null;
    const copyToSession = React.useMemo(() => readyItem && sourceRevision !== null && copyServerId ? () => {
        const source = { sessionId: props.sessionId, itemId: props.item.itemId, revision: sourceRevision };
        void (async () => {
            const picked = await presentSessionAddressSelection(copyServerId, { kind: 'view', ref: card.anchorRef },
                { excludedSessionId: source.sessionId, capability: 'editSessionRecords', title: t('widgetDefinition.visualCopyToSessionTitle') }).result;
            if (!picked || picked.kind !== 'existingSession') return;
            const outcome = await copySessionVisualToSession({ serverId: copyServerId, source, destinationSessionId: picked.sessionId });
            const destination = storage.getState().sessions[picked.sessionId];
            const name = destination ? getSessionName(destination, copyServerId) : t('session.untitled');
            const key = `${source.sessionId}:${source.itemId}:copyToSession`;
            if (outcome.status === 'outcome_unknown') {
                const { message, severity } = resolveSessionBoardFailurePresentation('outcome_unknown');
                publishPresentationNotice({ key, message, severity, code: 'outcome_unknown' });
                return;
            }
            publishPresentationNotice(outcome.status === 'ok'
                ? { key, severity: 'info', message: t('widgetDefinition.visualCopiedToSession', { session: name }), emphasis: name }
                : outcome.status === 'pending_approval' ? { key, severity: 'info', message: t('widgetAdd.areaApprovalPending') }
                : outcome.status === 'refused' && outcome.error.error === 'session_board_revision_conflict'
                    ? { key, severity: 'warning', message: t('widgetDefinition.visualCopySourceChanged') }
                    : { key, severity: 'error', message: t('widgetDefinition.visualCopyFailed') });
        })();
    } : undefined, [card.anchorRef, copyServerId, props.item.itemId, props.sessionId, readyItem, sourceRevision]);
    // The source's own mark (a widget's glyph), the same on the card and in its flows.
    const itemMark = widgetDescriptor?.icon ?? resolveSessionBoardItemMark(state);
    const sessionItem = React.useMemo((): WidgetDefinitionSessionItem | null => {
        if (!readyItem || props.density === 'preview') return null;
        const fields = widgetDescriptor?.inputs?.fields ?? [];
        const bindings = readyItem.source.kind === 'widget' ? readyItem.source.instance.bindings : {};
        const promoted = projectWidgetDefinitionPromotionBindingsV1(widgetDescriptor ?? {}, bindings);
        return {
            itemId: props.item.itemId,
            title,
            savable: canPromoteSessionWidgetDefinitionSourceV1(readyItem.source),
            canEdit: props.canEdit,
            converted: Object.entries(promoted).flatMap(([path, binding]) => (binding.kind === 'value' ? [] : [{
                path, title: fields.find((field) => field.path === path)?.title ?? path, becomes: binding.kind,
            }])),
            sourceLabel: widgetDescriptor?.pluginName ?? title,
            mark: itemMark,
            renderPreview: () => readyItem.source.kind === 'declarative'
                ? <SessionBoardDeclarativeContent testID={`${testID}.save.document`} document={readyItem.source.document}
                    snapshot={readyItem.snapshot !== undefined} actionBinding={null} />
                : null,
        };
    }, [props.canEdit, props.density, props.item.itemId, readyItem, title, widgetDescriptor, testID, itemMark]);
    const nativeWidth = props.width ?? 'medium';
    const nativeHeightSize = state.kind === 'ready' && !section && !reply
        ? state.item.height.mode === 'auto' ? state.item.height.fallback : state.item.height.size : undefined;
    const widgetPresentation = React.useMemo(() => nativeHeightSize ? {
        size: resolveSessionBoardWidgetSizeV1(nativeWidth, { mode: 'fixed', size: nativeHeightSize }),
        footprint: getSessionBoardWidgetFootprintV1(nativeWidth, { mode: 'fixed', size: nativeHeightSize }),
    } : undefined, [nativeWidth, nativeHeightSize]);
    const definitionFlows = useWidgetDefinitionFlows({
        instance: widgetInstance,
        size: widgetPresentation?.size,
        scope: boardSurface.scope,
        anchorRef: inputs.anchorRef,
        card,
        editInputs: inputs.editInputs,
        sessionItem,
        // A copy's preview leaves this Session's Board, so the Session's own ownership goes with it.
        othersCanWrite: fromAnotherPerson || !sessionOwned,
        providedContext: boardSurface.scope ? readSessionWidgetProvidedContext({ serverId: boardSurface.scope.serverId, sessionId: props.sessionId, session: props.session }) : {},
        testID,
    });

    // The menu is the card's published operation set, built the same way the
    // Companion builds its own: one entry per handler that genuinely exists.
    const [sizeBusy, setSizeBusy] = React.useState(false);
    const sizeChoices = resolveWidgetSizeChoicesV1('sessionBoard', widgetDescriptor?.sizeDeclaration);
    const sizeControl: WidgetSizeControl | undefined = props.density === 'full' && props.canEdit && widgetInstance && widgetDescriptor && props.onResize && boardSurface.scope && sizeChoices.defaultSize ? {
        surface: 'sessionBoard', sizes: sizeChoices.sizes,
        size: widgetPresentation?.size,
        disabled: sizeBusy,
        onSet: (size: WidgetSizeV1) => {
            if (sizeBusy || !boardSurface.scope || !widgetInstance) return;
            setSizeBusy(true);
            void runWidgetDefinitionCommand('widgets.item.size.set', {
                ref: { surface: boardSurface.scope, instanceId: widgetInstance.id }, size,
            }, boardSurface.scope).then(outcome => {
                if (outcome.kind === 'refused' && !isActionApprovalDeclinedErrorCode(outcome.errorCode)) publishPresentationNotice({
                    key: `${props.sessionId}:${widgetInstance.id}:size`, severity: 'error', message: t('widgetAdd.saveFailed'),
                });
                if (outcome.kind === 'approvalPending') publishPresentationNotice({
                    key: `${props.sessionId}:${widgetInstance.id}:size`, severity: 'info', message: t('widgetAdd.areaApprovalPending'),
                });
            }).finally(() => setSizeBusy(false));
        },
    } : undefined;
    // A saved View can be read again; a posted snapshot of one can't, and a Companion item has the Companion's own controls.
    const bell = useViewCheckBell(widgetInstance, title, !section && props.density !== 'preview' && sameHome && readyItem?.snapshot === undefined);
    const menuBell = useHoverCapablePrimaryPointer() ? undefined : bell;
    const itemActions = React.useMemo(() => buildSessionBoardItemActions({
        bell: menuBell,
        density: props.density,
        canEdit: props.canEdit,
        changesHeld: props.changesHeld,
        item: state.kind === 'ready' ? state.item : null,
        width: props.width,
        onReadFull: props.onReadFull,
        onEdit: props.onEdit,
        // Pressing the title opens the same editor for a pointer; this is how a
        // keyboard and a screen reader reach rename at all.
        onRename: renameEnabled ? beginRename : undefined,
        editInputs: inputs.editInputs,
        definition: { onAbout: definitionFlows.about, onAddTo: definitionFlows.addTo, onSaveAsYours: definitionFlows.saveAsYours, onPostSnapshot: definitionFlows.postSnapshot },
        onEditNetwork: editNetwork,
        visualCopy: { onSaveArtifact: saveHtml, onShare: shareVisual, onCopyToSession: copyToSession },
        onMove: props.onMove,
        canMoveBefore: props.canMoveBefore,
        canMoveAfter: props.canMoveAfter,
        sharesRow: props.sharesRow,
        moveDestinations: props.moveDestinations,
        onMoveToView: props.onMoveToView,
        onResize: props.onResize,
        sizeControl,
        reportedHeight: props.reportedHeight ?? hostedFrameReportedHeight,
        onSetHeight: props.onSetHeight,
        keep: keepPage,
        onArrangePage: arrangePage,
        onPageSnapshot: pageSnapshot,
        onAddToCompanion: props.onAddToCompanion,
        onRemoveFromCompanion: props.onRemoveFromCompanion,
        onPinToBoard: props.onPinToBoard,
        boardFactsPending: props.boardFactsPending,
        onUnpin: props.onUnpin,
        // Removal belongs with the other card operations, marked destructive and
        // last, rather than as the one control drawn louder than every
        // constructive one beneath every card.
        onRemove: props.onRemove,
        frame: props.frameOverride,
    }), [
        menuBell,
        beginRename,
        props.changesHeld,
        inputs.editInputs,
        definitionFlows.about,
        definitionFlows.addTo,
        definitionFlows.saveAsYours,
        definitionFlows.postSnapshot,
        saveHtml,
        shareVisual,
        copyToSession,
        editNetwork,
        props.canEdit,
        props.canMoveAfter,
        props.canMoveBefore,
        props.sharesRow,
        props.density,
        props.moveDestinations,
        props.onEdit,
        props.onMove,
        props.onMoveToView,
        props.onReadFull,
        props.onRemove,
        props.onResize,
        sizeControl,
        props.reportedHeight,
        hostedFrameReportedHeight,
        props.onSetHeight,
        keepPage,
        arrangePage,
        pageSnapshot,
        props.onAddToCompanion,
        props.onRemoveFromCompanion,
        props.onPinToBoard,
        props.boardFactsPending,
        props.onUnpin,
        props.frameOverride,
        props.width,
        renameEnabled,
        state,
    ]);

    const { onRemove, onOpenHere, onManagePlugin, onPrepareEncryption } = props;
    const runAction = React.useCallback((kind: SessionBoardItemActionKind | 'openHere' | null) => {
        switch (kind) {
            case 'remove':
                onRemove?.();
                return;
            case 'openHere':
                onOpenHere?.();
                return;
            case 'managePlugin':
                onManagePlugin?.();
                return;
            case 'prepareEncryption':
                onPrepareEncryption?.();
                return;
            case null:
                return;
        }
    }, [onManagePlugin, onOpenHere, onPrepareEncryption, onRemove]);

    const stateActions = presentation.kind === 'state'
        ? presentation.card.actionKinds.flatMap((kind) => {
            // Keep destructive removal in the existing menu when that menu is available.
            // Locked/missing records and inert previews retain their state-owned recovery.
            if (kind === 'remove' && itemActions.some((action) => action.id === 'remove')) return [];
            const available = kind === 'remove' ? props.onRemove !== undefined
                : kind === 'managePlugin' ? props.onManagePlugin !== undefined
                    : kind === 'prepareEncryption' ? props.onPrepareEncryption !== undefined
                        : kind === 'openHere' ? props.onOpenHere !== undefined
                            : false;
            return available ? [{
                key: kind,
                label: actionLabel(kind),
                onPress: () => runAction(kind),
            }] : [];
        })
        : [];

    useCurrentUiContextLocalCommands(stateActions.filter(action => action.key !== 'remove').map((action) => ({
        key: action.key,
        title: action.label,
        invoke: action.onPress,
    })), { contextKey: testID, unbound: 'local' });

    // A reply that runs elsewhere keeps no slot for the body it does not draw: the declared height
    // belongs to the live copy, and holding it here left a large empty box around one line.
    const resolvedHeight = state.kind === 'ready' && props.expanded === true && state.item.source.kind === 'hostedHtml'
        // Expanded HTML follows the document without the card's viewport cap;
        // its semantic policy supplies room until the first intrinsic report.
        ? resolveSessionBoardReplyHeight({
            height: { mode: 'auto', fallback: state.item.height.mode === 'fixed' ? state.item.height.size : state.item.height.fallback },
            reportedHeight: props.reportedHeight ?? hostedFrameReportedHeight,
            measuresIntrinsicHeight: true,
        })
        : state.kind === 'ready' && props.expanded !== true
        && !(reply && presentation.kind === 'preview')
        ? props.heightBounds === undefined
            ? resolveSessionBoardReplyHeight({
                height: state.item.height,
                reportedHeight: props.reportedHeight ?? hostedFrameReportedHeight,
                // Only a caller frame reports its own height; native content lays itself out.
                measuresIntrinsicHeight: state.item.source.kind === 'hostedHtml',
            })
            : resolveSessionBoardItemHeight({
                height: state.item.height,
                reportedHeight: props.reportedHeight ?? hostedFrameReportedHeight,
                bounds: props.heightBounds,
            })
        : null;

    const previewAction = presentation.kind === 'preview' ? presentation.actionKind : null;
    const configuredReference = presentation.kind === 'preview' && widgetInstance !== null;
    // This copy is not the one that runs. Saying so keeps the frame truthful; an empty body read as a
    // visual that failed to render. Where the person can bring it here, the same line offers that.
    const runningElsewhere = (
        <SurfaceStateCard
            testID={`${testID}-elsewhere`}
            size="line"
            kind="empty"
            title={t('sessionBoard.item.runningElsewhere.title')}
            detail={t('sessionBoard.item.runningElsewhere.reason')}
            accessibilitySemantics="status"
            {...(previewAction === 'openHere'
                ? {
                    action: {
                        label: props.openActionLabel ?? actionLabel('openHere'),
                        onPress: () => runAction('openHere'),
                        testID: `${testID}-open-here`,
                    },
                }
                : {})}
        />
    );

    const widgetScope = React.useMemo(
        () => viewerScope && viewerScope.serverId === props.serverId
            ? { ...viewerScope, owner: { kind: 'sessionBoard' as const, sessionId: props.sessionId } }
            : null,
        [props.serverId, props.sessionId, viewerScope],
    );
    const widgetProvidedContext = React.useMemo(
        () => widgetScope
            ? readSessionWidgetProvidedContext({ serverId: widgetScope.serverId, sessionId: props.sessionId, session: props.session })
            : undefined,
        [props.session, props.sessionId, widgetScope],
    );
    const widgetRecordRevision = React.useMemo(
        () => {
            if (!widgetInstance) return null;
            const { displayName: _displayName, ...executable } = widgetInstance;
            return stableJsonStringify(executable);
        },
        [widgetInstance],
    );
    // An installed frame stays mounted when only Board chrome or the title changes. Its
    // reporter emits distinct heights, so Fit content must retain that measurement.
    // Native content stays mounted across revisions too, and the platform reports a layout only when
    // its size changes, so its last report stays true for a note saved again with as many lines.
    const measuredBodyRevision = widgetRecordRevision
        ?? (state.kind === 'ready' && state.item.source.kind === 'declarative' ? 'declarative' : props.item.revision);
    React.useLayoutEffect(() => {
        measuredHeightRef.current = null;
        setHostedFrameReportedHeight(props.reportedHeight ?? null);
    }, [props.item.itemId, measuredBodyRevision]);
    const body = presentation.kind === 'state'
        ? (
            <SurfaceStateCard
                testID={`${testID}-state`}
                size={props.expanded ? undefined : 'line'}
                kind={presentation.card.kind}
                title={presentation.card.title}
                reason={props.expanded ? presentation.card.reason : undefined}
                detail={props.expanded ? undefined : presentation.card.reason}
                diagnosticCode={presentation.card.diagnosticCode}
                accessibilitySemantics="status"
                {...(stateActions[0] ? { action: stateActions[0] } : {})}
                {...(stateActions[1] ? { secondaryAction: stateActions[1] } : {})}
            />
        )
        : props.deferBody === true
        ? (
            <View
                testID={`${testID}-deferred`}
                style={{ minHeight: resolvedHeight?.height ?? props.heightBounds?.min ?? 0 }}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
            />
        )
        : presentation.kind === 'content' && state.kind === 'ready' && state.item.source.kind === 'walkthrough'
            ? <SessionWalkthroughWidgetContent sessionId={props.sessionId} serverId={props.serverId ?? null}
                comparisonKind={state.item.source.comparison} interactive={presentation.kind === 'content'} testID={`${testID}-walkthrough`} />
        : presentation.kind === 'content' && state.kind === 'ready' && state.item.source.kind === 'declarative'
            ? (
                // Native content reports what it draws, as a frame or an installed widget does, so an
                // `auto` card fits it instead of standing at its fallback size.
                <View onLayout={state.item.height.mode === 'auto' ? onDeclarativeLayout : undefined}>
                    <SessionBoardDeclarativeContent
                        testID={`${testID}-declarative`}
                        document={state.item.source.document}
                        snapshot={state.item.snapshot !== undefined}
                        session={{ sessionId: props.sessionId, serverId: props.serverId }}
                        declaredHeight={state.item.height.mode === 'auto' && props.heightBounds
                            ? resolveSessionBoardItemHeight({ height: state.item.height, bounds: props.heightBounds }).height : undefined}
                        // A preview is inert: it renders the same native content with no
                        // dispatch path, so a background placement cannot cause effects.
                        actionBinding={presentation.kind === 'content' ? props.actionBinding ?? null : null}
                    />
                </View>
            )
            : (presentation.kind === 'content' || configuredReference)
                && state.kind === 'ready'
                && state.item.source.kind === 'widget'
                && props.item.revision !== null
                ? (
                    // The same admission owner checks the exact bound target for
                    // both modes. A reference replaces the body before execution.
                    widgetScope && widgetProvidedContext && widgetRecordRevision !== null ? <WidgetSnapshotCaptureContext.Provider value={definitionFlows.snapshotSlot}><WidgetAboutContext.Provider value={definitionFlows.about ?? null}><SessionInstalledWidgetSurface
                        testID={testID}
                        scope={widgetScope}
                        providedContext={widgetProvidedContext}
                        instance={state.item.source.instance}
                        descriptor={widgetDescriptor}
                        // Presentation-only native height revisions do not change this configured executable.
                        recordRevision={widgetRecordRevision}
                        othersCanWrite={fromAnotherPerson}
                        boardActionContentWrittenByViewer={state.item.source.instance.definition.kind === 'inline' ? boardActionContentWrittenByViewer : undefined}
                        // The embedded plugin presentation describes the actual
                        // host composition, not persisted outer card chrome.
                        presentation={embeddedPresentation}
                        {...(configuredReference ? { reference: runningElsewhere } : {})}
                        onIntrinsicHeightChange={onReportIntrinsicHeight}
                        {...(props.onManagePlugin ? { onManagePlugin: props.onManagePlugin } : {})}
                        {...(inputs.onRepairInputs ? { onRepairInputs: inputs.onRepairInputs } : {})}
                    /></WidgetAboutContext.Provider></WidgetSnapshotCaptureContext.Provider> : <UnavailableInstalledWidget unresolved={{ state: 'unavailable', reasonCode: 'widget_viewer_scope_mismatch' }} testID={testID} />
                )
                : presentation.kind === 'content'
                    && state.kind === 'ready' && state.item.source.kind === 'hostedHtml'
                    && props.item.revision !== null
                    && props.callerHostedHtmlRuntime
                    ? (
                        <HostedHtmlVisualSnapshotCaptureContext.Provider value={lendPageReader}><HostedHtmlSurfaceAdapter
                            sessionId={props.sessionId}
                            title={state.item.title}
                            recordRevision={props.item.revision}
                            approvalSubject={stableJsonStringify([
                                'session-record',
                                props.callerHostedHtmlRuntime.serverIdentityId,
                                props.sessionId,
                                'surface/item.v1',
                                props.item.itemId,
                            ])}
                            source={state.item.source.source}
                            requestedCapabilities={state.item.source.requestedCapabilities}
                            {...(state.item.input === undefined ? {} : { input: state.item.input })}
                            target={hostedHtmlTarget}
                            contentFromAnotherPerson={fromAnotherPerson}
                            boardActionContentWrittenByViewer={boardActionContentWrittenByViewer}
                            runtime={props.callerHostedHtmlRuntime}
                            pageParts={pageParts.bridge}
                            onIntrinsicHeightChange={onReportIntrinsicHeight}
                            testID={`${testID}-hosted-html`}
                        /></HostedHtmlVisualSnapshotCaptureContext.Provider>
                    )
                : presentation.kind === 'preview'
                        ? runningElsewhere
                    : (
                        // Executable sources reach this branch only when their renderer is
                        // available; the presentation resolver has already refused otherwise.
                        <SurfaceStateCard
                            testID={`${testID}-state`}
                            size={props.expanded ? undefined : 'line'}
                            kind="unavailable"
                            title={t('sessionBoard.item.rendererUnavailable.title')}
                            reason={props.expanded ? t('sessionBoard.item.rendererUnavailable.reason') : undefined}
                            detail={props.expanded ? undefined : t('sessionBoard.item.rendererUnavailable.reason')}
                            diagnosticCode="session_board_renderer_missing"
                            accessibilitySemantics="status"
                        />
                    );

    // Only full-bleed items reach the frame's real edge; the card clips them to its corner.
    // Frameless drops the item's own chrome, never the host's inset, so its text never meets an edge.
    const bodyReachesEdge = state.kind === 'ready' && state.item.frame === 'full_bleed';
    const placement = section ? 'companion' as const : 'board' as const;
    // Counted groups are one picture of what was read (lab story 5 `.fq`): in a reply they stand on their own quiet ground.
    const onGround = reply && readyItem?.source.kind === 'declarative' && readyItem.source.document.root.kind === 'countedGroups';
    const frameStyle = props.frameStyle ?? (section || reply ? 'plain' : 'card');

    const moveHandle = props.entityDrag ? (
        <SessionSurfaceEntityDragHandle drag={entityDrag} title={title} testID={`${testID}-move-handle`} />
    ) : null;

    // A record not read yet has no name to show. "Untitled widget" would be a claim about it;
    // the body's loading state already says what is happening.
    const recordLoading = state.kind === 'loading';
    const heading = (
            <TitleFrame style={styles.titleWrap} {...titleFrameProps}>
                {rename.field ?? (
                    <Text
                        ref={headingRef}
                        testID={`${testID}-title`}
                        style={styles.title}
                        tabIndex={-1}
                        // A narrow card wraps its title to a second line before it clips.
                        numberOfLines={narrow ? 2 : 1}
                        accessibilityRole="header"
                        accessibilityLabel={recordLoading
                            ? t('sessionBoard.item.loading.title')
                            : props.width
                            ? t('sessionBoard.item.a11yLabelWithWidth', {
                                title,
                                width: t(`sessionBoard.width.${props.width}`),
                            })
                            : title}
                        {...(beginRename ? { onPress: beginRename } : {})}
                    >
                        {recordLoading ? '' : title}
                    </Text>
                )}
            </TitleFrame>
    );

    // A posted snapshot says when its numbers are from beside its source ("Snapshot by you · As of 11:08 AM"); it never
    // updates. In a narrow card the time takes its own line under the source, so the clipping source gives way and
    // the time is always read in full.
    const snapshotAsOf = state.kind === 'ready' && state.item.snapshot ? Date.parse(state.item.snapshot.asOf) : null;
    const asOfLabel = snapshotAsOf !== null && Number.isFinite(snapshotAsOf)
        ? t('widgetDefinition.asOf', { time: formatAsOfTime(snapshotAsOf) }) : null;
    // Shown at every density, including an inert preview: the source IS most of what a preview
    // says, and it is the only thing that tells two plugin widgets apart. The visible name may
    // clip (or leave first when the frame narrows); the announced one keeps the exact identity.
    const pageFacts = props.expanded === true && state.kind === 'ready' && !state.item.snapshot && props.item.changedAt !== undefined && isLivePage(state.item) ? (
        <LivePageFacts testID={`${testID}-provenance`} source={state.item.source} changedAt={props.item.changedAt} />
    ) : null;
    // There the marks already say that these are groups; only a snapshot still names who made it and when.
    const source = pageFacts ?? (provenance && !(onGround && !readyItem?.snapshot) ? (
        <View
            testID={`${testID}-provenance`}
            style={styles.provenanceStack}
            accessible
            accessibilityLabel={[provenance.accessibilityLabel, bodyCaption, asOfLabel].filter(Boolean).join(' · ')}
        >
            {asOfLabel && narrow ? (
                <>
                    <Text style={styles.provenance} numberOfLines={1}>{bodyCaption ?? provenance.label}</Text>
                    <Text style={styles.provenance} numberOfLines={1}>{asOfLabel}</Text>
                </>
            ) : (
                <Text style={styles.provenance} numberOfLines={1}>
                    {asOfLabel ? `${bodyCaption ?? provenance.label} · ${asOfLabel}` : bodyCaption ?? provenance.label}
                </Text>
            )}
        </View>
    ) : undefined);

    // A Companion section identifies its shared Board record. Board cards keep their header
    // clear; Companion membership still controls drag admission and the menu's inverse action.
    const boardMark = section ? (
        <View
            testID={`${testID}-on-board-mark`}
            accessibilityRole="image"
            accessibilityLabel={provenance
                ? t('sessionCompanion.picker.onTheBoard', { source: provenance.label })
                : t('sessionBoard.companion.actions.openOnBoard')}
        >
            <Icon name="squares-four" size={13} color={theme.colors.text.tertiary} />
        </View>
    ) : null;
    // A change to this card is on its way to the Home: the header's own quiet activity glyph, never a cover.
    const meta = props.saving || sizeBusy ? (
        <>{boardMark}<ActivitySpinner testID={`${testID}-saving`} size={ICON_SIZE.xs - 2} color={theme.colors.text.tertiary}
            accessibilityLabel={t('files.editing.statusSaving')} /></>
    ) : boardMark;

    // A Companion item has the Companion's own menu, which leads to the Board for everything else.
    const ownMenu = !section && itemActions.length > 0;
    const controls = ownMenu || props.headerAccessory ? (
        // Edit inputs anchors here, at the ⋯.
        <View style={styles.controls} ref={inputs.anchorRef} collapsable={false}>
            {ownMenu ? (
                <ItemRowActions
                    title={title}
                    actions={itemActions}
                    compactThreshold={Number.POSITIVE_INFINITY}
                    overflowTriggerTestID={`${testID}-actions`}
                    onOverflowOpenChange={setMenuOpen}
                    onOverflowTriggerKeyDown={key => stepWidgetSizeControl(sizeControl, key)}
                    renderOverflowSection={({ id }) => renderWidgetSizeMenuSection(sizeControl, id, `${testID}.size`)}
                    overflowMaxHeightCap={WIDGET_MENU_MAX_HEIGHT_PX}
                    iconSize={18}
                    gap={8}
                />
            ) : null}
            {props.headerAccessory}
        </View>
    ) : null;

    return (
        <View ref={entityDrag.ref} onLayout={onHostLayout} collapsable={false}>
            {/* The card's own region: every flow the card opens (Save as your widget, About, Post a snapshot) opens on its own card from here. */}
            <View ref={cardRegionRef} testID={`${testID}-card-region`} pointerEvents="none" style={styles.cardRegion} />
            <SessionSurfaceEntityTargetFeedback drag={entityDrag} testID={testID} />
            {inputs.popover}
            {definitionFlows.panel}
            {networkFlow && readyItem ? <WidgetFlowShell anchorRef={card.anchorRef}
                title={t('sessionBoard.item.network.title')}
                onRequestClose={closeNetworkFlow} testID={`${testID}.networkShell`}>
                <SessionVisualNetworkPanel current={readSessionVisualNetworkChoice(readyItem)} testID={`${testID}.network`} onClose={closeNetworkFlow}
                    onSave={(choice) => onSetNetwork?.(choice) ?? Promise.resolve({ ok: false, message: t('sessionBoard.item.network.failed') })} />
            </WidgetFlowShell> : null}
            {arrangeOpen && readyItem ? <WidgetFlowShell anchorRef={card.anchorRef}
                title={t('keptPages.arrangeTitle')} pageInView onRequestClose={closeArrange} testID={`${testID}.arrangeShell`}>
                <ArrangePagePanel page={pageParts} onClose={closeArrange} testID={`${testID}.arrange`} />
            </WidgetFlowShell> : null}
            {copyFlow && readyItem && copyAccount ? <WidgetFlowShell anchorRef={card.anchorRef}
                title={t('widgetDefinition.visualSaveTitle')}
                onRequestClose={closeCopyFlow} testID={`${testID}.copyShell`}>
                <SessionVisualCopyPanel account={copyAccount} item={readyItem} itemId={props.item.itemId}
                    sessionId={props.sessionId} share={copyFlow === 'share'}
                    onClose={closeCopyFlow} testID={`${testID}.copy`} />
            </WidgetFlowShell> : null}
            {/*
              * No `accessible` wrapper here. Collapsing the card into one element
              * would hide Remove, the action menu, the renderer's own controls and
              * the content itself from assistive technology; the heading
              * supplies the grouping relationship instead.
              */}
            <View style={onGround ? styles.ground : null}>
            <WidgetFrame
                {...(onGround ? { separator: 'space' as const } : {})}
                testID={testID}
                frameStyle={frameStyle}
                placement={placement}
                narrow={narrow}
                mark={itemMark}
                title={heading}
                {...(source ? { source } : {})}
                // A narrow card (the Board in a pane) reads its source whole, on its own line beneath the title; "Snapshot
                // by you · as of 10:42" and a plugin's name are never squeezed out beside a long title. A page's own
                // sentence stands under its name at every width.
                {...(source && (narrow || pageFacts) ? { sourcePlacement: 'below' as const } : {})}
                meta={bodyMeta ? <>{meta}{bodyMeta}</> : meta}
                {...(bell ? { bell } : {})}
                menu={controls}
                livePicture={readyItem?.source.kind === 'hostedHtml'}
                {...(moveHandle ? { grip: moveHandle } : {})}
                fresh={props.fresh === true}
                widgetPresentation={widgetPresentation}
                {...(reply ? { bodyHeight: 'content' as const } : {})}
                viewportHeight={resolvedHeight?.height}
                bodyStyle={bodyReachesEdge ? FULL_BLEED_BODY : undefined}
                body={{
                    kind: 'content',
                    children: (
                        <WidgetFrameBodyCaptionContext.Provider value={setBodyCaption}>
                        <WidgetFrameBodyMetaContext.Provider value={setBodyMeta}>
                            <View
                                testID={`${testID}-body`}
                                style={[styles.body, resolvedHeight ? { height: resolvedHeight.height }
                                    // Opened large, a page that fills its room has only the frame's: take it.
                                    : props.expanded ? styles.bodyFill : null]}
                            >
                                {configuredReference ? (
                                    <SurfaceStateSizeProvider size={props.expanded ? 'pane' : 'line'}>{body}</SurfaceStateSizeProvider>
                                ) : body}
                            </View>
                        </WidgetFrameBodyMetaContext.Provider>
                        </WidgetFrameBodyCaptionContext.Provider>
                    ),
                }}
            />
            </View>
            {/*
              * Removal is NOT drawn here. It is the card's one destructive
              * operation and it lives last in the action menu with every
              * other card operation; as a standing button it was the only
              * always-visible control on a card whose constructive actions
              * all sat behind an overflow, which reads as an invitation to
              * delete.
              */}
        </View>
    );
});

export function SessionWidgetHost(props: SessionWidgetHostProps): React.ReactElement {
    return <SessionWidgetHostMemo {...props} />;
}

/** Below this card width the header's source goes on its own line (a title and a source no longer fit side by side). */
const NARROW_CARD_WIDTH_PX = 520;

const FULL_BLEED_BODY = Object.freeze({ paddingLeft: 0, paddingRight: 0, paddingBottom: 0 });

// The `density` prop already expresses full / compact / inert-preview, so the
// three named wrappers were dead indirection over one shell and are gone. Hosts
// pass their density directly.
