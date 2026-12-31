import * as React from 'react';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { createWorkBoardV1, buildWorkBoardItemKeyV1, buildWorkBoardWidgetKeyV1, type BoardItemRefV1, type WorkBoardIntentV1, type WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { isAnalyticsViewWidgetV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { canDeleteArtifactV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { normalizeWidgetSizeForSurfaceV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { HappierSurfaceStateFrame } from '@happier-dev/plugin-ui/presentation';

import { useOptionalUniversalSearchRuntime } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { useVisibleModalId } from '@/modal/ModalProvider';
import { BOARD_PALETTE_COMMAND_IDS } from './boardPaletteCommandIds';
import { useCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { DetailsPaneHost, type DetailsPaneContent } from '@/components/appShell/panes/details/DetailsPaneHost';
import { ITEM_DETAILS_PREFERRED_WIDTH_PX } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { InboxItemDetail } from '@/components/inbox/detail/InboxItemDetail';
import { useAppShellPluginUiProjection, useAppShellPluginUiProjectionModel, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useSideChat } from '@/components/sessions/sideChat/SideChatProvider';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readWidgetViewTitle, useWidgetViewTitles, widgetDescriptorWithViewTitle } from '@/components/widgets/frame/widgetFrameTitle';
import { readWidgetDescriptor, resolveWidgetInstanceTitle, widgetCandidateBodyKind } from '@/components/widgets/widgetCatalog';
import { createWidgetSnapshotCaptureSlot, type WidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { useWidgetInstanceDescriptors } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { createInboxItemRoute, type InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { useEntityDropDomBinding, type WindowBounds } from '@/components/ui/treeDragDrop';
import { entityDragKindV1 } from '@happier-dev/protocol/plugins/ui';
import { measureWindowBounds, readWindowBounds, toTreeDropMeasurableRef } from '@/components/ui/treeDragDrop/registry/measureWindowBounds';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { refreshWorkflowRunById } from '@/sync/engine/workflows/refreshWorkflowRun';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { useArtifactOperations } from '@/components/artifacts/useArtifactOperations';
import { useStorage } from '@/sync/domains/state/storage';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { useDeviceType } from '@/utils/platform/responsive';

import { BoardByStatus } from './byStatus/BoardByStatus';
import { BoardCanvas, type BoardCanvasLayoutSnapshot, type BoardCanvasWidget, type BoardCanvasWidgetRender } from './canvas/BoardCanvas';
import { BoardWidgetCard } from './cards/BoardWidgetCard';
import { readBoardDigestWidgetReach } from './digest/boardDigestRecord';
import { showBoardDigestSheet } from './digest/BoardDigestSheet';
import { useBoardReportPdf } from './digest/useBoardReportPdf';
import { AddToBoardButton, AddToBoardPopover } from './header/AddToBoardPopover';
import { BoardSettingsButton } from './header/BoardSettingsPopover';
import { BoardWidgetFilters } from './header/BoardWidgetFilters';
import { countBoardCardsNeedingYou, describeBoardItemCount, describeBoardNeedYouCount, hasWorkBoardContent, type BoardCard } from './model/boardCards';
import { describeBoardSources } from './model/boardSourcePresentation';
import { readBoardCountQualifier, resolveBoardPruneMembership, type BoardUndeterminedMembership } from './model/boardMembership';
import { resolveWorkBoardAdd, resolveWorkBoardEntityDrop } from './model/workBoardEntityDrop';
import { useWorkBoardEntityBinding } from './model/workBoardEntityBinding';
import { widgetMovementRefused } from '@/sync/ops/actions/widgetEntityMovement';
import { useBoardLiveCards } from './model/useBoardContent';
import { useBoardWidgetArrivals } from './model/useBoardWidgetArrivals';
import { readBoardCardDetailFocus, resolveBoardCardOpenTarget, type BoardCardAction } from './model/boardCardOpenTarget';
import { resolveBoardSaveFailure } from './model/boardSaveFailure';
import { useDispatchWorkBoardIntent, useWorkBoard, useWorkBoardReadState, useWorkBoardSaveQueue, useWorkBoardSaveState, useWorkBoardOthersCanWrite, useWorkBoardSummaries, useWorkBoardWidgetAudience } from './model/useWorkBoards';
import { BoardReadState, useBoardIndexSaidByColumn, useBoardReadRetryCommand } from './BoardReadState';
import { BoardUndeterminedLine } from './BoardUndeterminedLine';
import { BoardsInboxBoundary } from './BoardsInboxBoundary';
import { BOARDS_ROUTE } from './boardsRoutes';
import { BoardSaveFailureLine, describeBoardSaveFailure } from './BoardSaveFailureLine';
import { canRetryWorkBoardSaveFailure } from './model/workBoardSaveQueue';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { PopoverScope } from '@/components/ui/popover';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { openWorkflowToRun } from '@/components/workflows/run/workflowRunPress';
import { useWorkflowPressedStart } from '@/components/workflows/run/useWorkflowPressedStart';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { BoardTaskRefreshContext } from './model/useBoardTaskItems';

/**
 * One board (lab `boards-B1`…`B5`): the header — title, the source line, Canvas | By status, Add to
 * board and ⋯ — then the board in its layout. A phone shows By status only; Canvas positions stay saved.
 */
export const BoardScreen = React.memo(function BoardScreen(props: Readonly<{ boardId: string }>) {
    const board = useWorkBoard(props.boardId);
    const read = useWorkBoardReadState(props.boardId);
    if (!board && read.status === 'loading') return <BoardOpening boardId={props.boardId} />;
    if (!board && read.status !== 'ready') return <BoardReadState boardId={props.boardId} />;
    if (!board) return <MissingBoard boardId={props.boardId} />;
    // The Needs you section reads the Inbox's own model, mounted once for the open board.
    return <BoardsInboxBoundary boards={[board]}><BoardBody board={board} /></BoardsInboxBoundary>;
});

/**
 * A board being read: its page already stands where it will (the header with the name the column shows, the
 * body saying quietly that it is checking what belongs there, as the read board says until its sources answer,
 * unless the column beside it is already saying the index is being read), so nothing moves when it lands.
 */
const BoardOpening = React.memo(function BoardOpening(props: Readonly<{ boardId: string }>) {
    const phone = useDeviceType() === 'phone';
    const name = useWorkBoardSummaries().find(board => board.id === props.boardId)?.name ?? t('boards.title');
    const saidByColumn = useBoardIndexSaidByColumn();
    return (
        <View style={styles.root} testID="board-opening">
            <PageHeader testID="board-header" title={name} alwaysShowTitle columnWidth="pane" />
            <View style={styles.body}>
                {saidByColumn ? null : <SurfaceStateCard testID="board-pending" size={phone ? 'phone' : 'page'} kind="loading" title={t('boards.empty.pendingTitle')} />}
            </View>
        </View>
    );
});

/** The same Board read projection over a URL filter, with no Artifact or edit binding. */
export const FilteredBoardScreen = React.memo(function FilteredBoardScreen(props: Readonly<{ filter: SessionListFilterV1 }>) {
    const routeFocused = useIsFocused();
    const phone = useDeviceType() === 'phone';
    const board = React.useMemo(() => ({ ...createWorkBoardV1({ id: 'filtered-view', name: t('boards.title') }),
        mode: 'by_status' as const, source: { picked: [], filter: props.filter } }), [props.filter]);
    const { cards, membership, presented } = useBoardLiveCards(board);
    const opener = useOpenBoardCard();
    const onOpen = opener.open;
    useLoadPickedRuns(cards, presented);
    // A Board of everything under one Session (a coordinator's "Open as Board") is about that Session: it opens
    // with its name, and says what the Board holds; any other filter keeps the generic title.
    const { underSessionId, homeServerIds } = props.filter;
    const underAddress = React.useMemo(() => underSessionId
        ? [{ sessionId: underSessionId, serverId: homeServerIds[0] ?? null }] : [], [underSessionId, homeServerIds]);
    const underTitle = useSessionDisplayTitles(underAddress)[0] ?? null;
    return <BoardCardDetailsHost opener={opener}><BoardTaskRefreshContext.Provider value={membership.refreshTaskItems}><View style={styles.root} testID="board-filter-view">
        <PageHeader title={underTitle ?? board.name} alwaysShowTitle columnWidth="pane"
            description={underSessionId ? t('sessionCoordinator.menu.openAsBoardSubtitle') : undefined} />
        {presented ? <View style={styles.lines}>
            <BoardUndeterminedLine undetermined={membership.undetermined} runRead={membership.filterRunRead} />
        </View> : null}
        <BoardByStatus cards={cards} onOpen={onOpen} onAction={onOpen} stacked={phone} active={routeFocused} />
    </View></BoardTaskRefreshContext.Provider></BoardCardDetailsHost>;
});

/**
 * A board that is not in this Home's boards: gone, or never made because its create was refused —
 * then the page says why and offers Retry, rather than "This board is gone".
 */
const MissingBoard = React.memo(function MissingBoard(props: Readonly<{ boardId: string }>) {
    const saveQueue = useWorkBoardSaveQueue();
    const failure = resolveBoardSaveFailure(useWorkBoardSaveState(), props.boardId, 'create');
    const summary = useWorkBoardSummaries().find(board => board.id === props.boardId);
    const read = useWorkBoardReadState(props.boardId);
    const retryRead = useBoardReadRetryCommand(!failure && summary ? read.retry : undefined, props.boardId, summary?.name);
    if (failure) {
        return (
            <EmptyState
                testID="board-create-failed"
                layout="page"
                iconName="squares-four"
                title={t('boards.saveFailed.createTitle')}
                subtitle={describeBoardSaveFailure(failure.reason)}
                primaryAction={canRetryWorkBoardSaveFailure(failure) ? { label: t('boards.saveFailed.retry'), onPress: () => { void saveQueue.retry(failure); } } : undefined}
            />
        );
    }
    if (summary) {
        return <SurfaceStateCard replacesContent testID="board-unreadable" kind="error"
            title={t('surfaceState.couldNotOpen', { name: summary.name })}
            action={{ label: t('surfaceState.tryAgain'), onPress: retryRead }} accessibilitySemantics="alert" />;
    }
    return (
        <EmptyState
            testID="board-not-found"
            layout="page"
            iconName="squares-four"
            title={t('boards.notFound.title')}
            subtitle={t('boards.notFound.body')}
        />
    );
});

type BoardCardOpener = Readonly<{
    open: (card: BoardCard, action?: BoardCardAction, anchorRef?: React.RefObject<View | null>) => void | Promise<void>;
    /** Run now's sheet, at the pressed card. */
    startSheet: React.ReactNode;
    details: DetailsPaneContent | null;
    close: () => void;
}>;

/**
 * The one way a card opens, for every kind and the task card's Session button. Where a pane can stand
 * beside the page, a card with a detail opens over the board and the route does not change; on a phone,
 * or for a kind with no detail, it goes to the item's own page.
 */
function useOpenBoardCard(): BoardCardOpener {
    const router = useRouter();
    const destinations = useCompactAppDestinations();
    const inboxAvailable = destinations.some((destination) => destination.id === 'inbox');
    const inPlace = useDetailsPaneAvailable();
    const [opened, setOpened] = React.useState<Readonly<{ focus: InboxItemFocus; inboxWork: boolean }> | null>(null);
    const close = React.useCallback(() => setOpened(null), []);
    const { start, startSheet } = useWorkflowPressedStart();
    const open = React.useCallback<BoardCardOpener['open']>((card, action, anchorRef) => {
        const target = resolveBoardCardOpenTarget(card, { inboxAvailable, action });
        if (!target) return;
        const focus = inPlace ? readBoardCardDetailFocus(target) : null;
        if (focus) {
            setOpened({ focus, inboxWork: target.kind === 'inbox' });
            return;
        }
        setOpened(null);
        if (target.kind === 'inbox') {
            // The Inbox owns needs-you work; the board never answers it. It opens on this card's item.
            router.push(createInboxItemRoute(target.item) as never);
            return;
        }
        const { serverId, id } = target.ref.qualifiedId;
        switch (target.ref.kind) {
            case 'task': {
                if (card.body.kind !== 'task' || !card.body.item.page) return;
                const page = card.body.item.page;
                router.push(buildPluginAppPageRoutePath({ pluginId: target.ref.pluginId, localId: page.pageId,
                    ...(page.subPath === undefined ? {} : { subPath: page.subPath }) }) as never);
                return;
            }
            case 'session':
                router.push(buildScopedSessionRouteHref({ sessionId: id, serverId }) as never);
                return;
            case 'workflow_run':
                router.push(createWorkflowRunRoute(id, serverId) as never);
                return;
            case 'workflow':
                // A built-in, plugin or repository Workflow is read by its own page, so that page starts it.
                if (target.intent === 'run' && parseWorkflowDefinitionRefV1(id)?.kind === 'artifact') {
                    return start({ workflow: { kind: 'saved', definitionId: id }, serverId, anchorRef });
                }
                if (target.intent === 'run') openWorkflowToRun(router, id, { serverId });
                else router.push({ pathname: '/workflows/[id]', params: { id, serverId } } as never);
                return;
            case 'machine':
                // Qualified: the machine's own Home, never the focused Home's same-id machine. Outside
                // Settings, a machine opens through the rail door (plan machine-resources 10 MPG-2).
                router.push(machinePageHref({ door: 'rail', target: { machineId: id, serverId } }) as never);
                return;
        }
    }, [inPlace, inboxAvailable, router, start]);
    const details = React.useMemo<DetailsPaneContent | null>(() => opened === null ? null : {
        overPage: true,
        accessibilityLabel: t('ui.modalPane.details'),
        content: <InboxItemDetail focus={opened.focus} resolvedReceipt={opened.inboxWork} onClose={close} />,
    }, [close, opened]);
    return React.useMemo(() => ({ open, details, close, startSheet }), [close, details, open, startSheet]);
}

/**
 * The board and the card opened over it. Nothing dims the board: the next card is one press away and swaps
 * the detail in place. The shared overlay closes on a press on the board itself.
 */
const BoardCardDetailsHost = React.memo(function BoardCardDetailsHost(props: Readonly<{ opener: BoardCardOpener; children: React.ReactNode }>) {
    const { details, close } = props.opener;
    return <>
        <DetailsPaneHost testID="board-card-details" details={details} onCloseDetails={close}
            detailsPreferredWidthPx={ITEM_DETAILS_PREFERRED_WIDTH_PX}
            main={props.children} />
        {props.opener.startSheet}
    </>;
});

const selectAccountLifetime = (value: AppShellPluginUiProjectionValue) => value.accountLifetime;

/** Picked runs that no window has loaded are read once each, by the exact-run owner. */
function useLoadPickedRuns(cards: readonly BoardCard[], presented: boolean): void {
    const requested = React.useRef(new Set<string>());
    const missing = presented ? cards
        .filter((card) => card.ref.kind === 'workflow_run' && card.picked && card.availability === 'not_loaded')
        .map((card) => card.ref.qualifiedId.id)
        .join('\n') : '';
    React.useEffect(() => {
        for (const runId of missing ? missing.split('\n') : []) {
            if (requested.current.has(runId)) continue;
            requested.current.add(runId);
            void refreshWorkflowRunById(runId).catch(() => {});
        }
    }, [missing]);
}


const BoardBody = React.memo(function BoardBody(props: Readonly<{ board: WorkBoardV1 }>) {
    const { board } = props;
    const router = useRouter();
    const { theme } = useUnistyles();
    const routeFocused = useIsFocused();
    const { homes, membership, cards, widgets, presented } = useBoardLiveCards(board);
    // The Board is an Artifact: what this person may do with it is the Artifact owner's answer, not the Board's.
    const boardArtifactScope = React.useMemo(() => ({ artifacts: [board.id] as const }), [board.id]);
    const boardArtifact = useStorage(state => state.artifacts[board.id] ?? null, boardArtifactScope);
    const { canEdit } = readArtifactAccessCapabilities(boardArtifact);
    const { canShare, share } = useArtifactOperations(boardArtifact);
    const canDelete = boardArtifact !== null && canDeleteArtifactV1(boardArtifact);
    const dispatchIntent = useDispatchWorkBoardIntent({ board, membership, isHomeMounted: homes.isHomeMounted });
    const dispatch = React.useCallback((intent: WorkBoardIntentV1) => { void dispatchIntent(intent); }, [dispatchIntent]);
    const saveState = useWorkBoardSaveState();
    const phone = useDeviceType() === 'phone';
    const mode = phone ? 'by_status' : board.mode;
    const binding = useWorkBoardEntityBinding({ board, membership, isHomeMounted: homes.isHomeMounted }, routeFocused, boardArtifact?.ownerAccountId ?? null);
    const sideChat = useSideChat();
    const recordRef = React.useMemo(() => ({ kind: 'workBoard', id: board.id }), [board.id]);
    const boardContext = React.useMemo(() => routeFocused && binding ? {
        recordRef,
        recordScope: binding.scope,
        entity: { kind: recordRef.kind, label: board.name, reference: { boardId: board.id } },
    } : null, [binding, board.id, board.name, recordRef, routeFocused]);
    usePublishCurrentUiContext(boardContext);
    const askAgent = React.useCallback(() => {
        if (binding?.isCurrent()) sideChat?.openDraft(binding.scope, { params: {}, recordRef });
    }, [binding, recordRef, sideChat]);
    const canvasLayout = React.useMemo<React.RefObject<BoardCanvasLayoutSnapshot | null>>(
        () => ({ current: null }), [board.id, binding?.scope]);
    const [addOpen, setAddOpen] = React.useState(false);
    const [settingsOpen, setSettingsOpen] = React.useState(false);
    const addAnchorRef = React.useRef<View>(null);
    /** The card just added with ⌘↵ "Add and place": focused on Canvas so arrows or a drag place it. */
    const [placingKey, setPlacingKey] = React.useState<string | null>(null);
    const clearPlacing = React.useCallback(() => setPlacingKey(null), []);
    const opener = useOpenBoardCard();
    const onOpen = opener.open;
    useLoadPickedRuns(cards, presented);

    const onBoardKeys = React.useMemo(() => new Set(membership.members.map((member) => member.key)), [membership.members]);
    const pickedCards = React.useMemo(() => cards.filter((card) => card.picked), [cards]);
    const needYou = countBoardCardsNeedingYou(cards);

    const onAdd = React.useCallback((ref: BoardItemRefV1, options: Readonly<{ place: boolean }>) => {
        if (!binding?.isCurrent()) return;
        const admission = resolveWorkBoardAdd(ref, binding.getContext());
        if (admission.status !== 'allowed') return;
        void binding.execute(admission.effect).then(outcome => {
            if (outcome.status === 'applied' && binding.isCurrent() && options.place && mode === 'canvas') setPlacingKey(buildWorkBoardItemKeyV1(ref));
        });
    }, [binding, mode]);

    const root = React.useRef<View | null>(null);
    const nativeBounds = React.useRef<WindowBounds | null>(null);
    const targetId = `work-board-add:${React.useId()}`;
    const getBounds = React.useCallback(() => readWindowBounds(toTreeDropMeasurableRef(root.current)) ?? nativeBounds.current, []);
    const dropDom = useEntityDropDomBinding(binding?.runtime);
    const rootRef = React.useCallback((node: View | null) => { root.current = node; dropDom(node); }, [dropDom]);
    React.useEffect(() => {
        if (!binding || !canEdit) return;
        return binding.runtime.registerTarget({ id: targetId, scope: binding.scope, isCurrent: binding.isCurrent, getBounds,
            get acceptedKinds() {
                const item = binding.runtime.getSnapshot().item;
                return item ? [entityDragKindV1(item)] : ['session', 'work-board-item'] as const;
            },
            listDestinations: item => (item.kind === 'work-board-item' || item.kind === 'work-board-widget') && item.boardId === binding.getContext().board.id ? []
                : [{ destination: { kind: 'add' }, label: binding.getContext().board.name, group: binding.getContext().board.name }],
            resolve: ({ item }) => {
                const admission = resolveWorkBoardEntityDrop({ item, context: binding.getContext(), destination: null, canvasAvailable: false });
                return admission.status === 'allowed' && admission.effect.actionId === 'widgets.item.move'
                    ? binding.admitWidgetMovement?.(admission.effect) ?? widgetMovementRefused('widget_admission_unavailable', admission.effect.preview)
                    : admission;
            },
            execute: binding.execute,
        });
    }, [binding, canEdit, targetId, getBounds]);

    // ---- configured widgets (lab `dashboards` L1, G1): one writer, the Board's widget intents ----
    const admittedViewer = binding?.scope;
    // Unknown until the Board's read settles; widgets arrive with that read, so unknown counts as shared.
    const boardOthersCanWrite = useWorkBoardOthersCanWrite(board.id) !== false;
    const widgetAudience = useWorkBoardWidgetAudience(board.id);
    const widgetSurface = binding?.widgetSurface ?? null;
    const widgetInstances = React.useMemo(() => widgets.map(placement => placement.instance), [widgets]);
    /** Copies this device added: their arrival is no news, and only someone else's arrival offers Undo. */
    const ownAdds = React.useRef(new Set<string>());
    const addWidgetInstance = React.useCallback(async (instance: WidgetInstanceV1, options: Readonly<{ place: boolean; size?: import('@happier-dev/protocol/widgets').WidgetSizeV1 }>) => {
        if (!widgetSurface) throw new Error('board_scope_unavailable');
        const ref = { surface: widgetSurface, instanceId: instance.id };
        ownAdds.current.add(instance.id);
        const outcome = await dispatchIntent({ kind: 'widget_add', boardId: board.id, ref, instance, ...(options.size ? { size: options.size } : {}) });
        if (outcome.status === 'pending') return { ok: true as const, approvalPending: true as const };
        if (outcome.status !== 'applied') throw Object.assign(new Error(outcome.code), {
            code: outcome.status === 'unknown' ? 'outcome_unknown' : outcome.code,
            ...('details' in outcome ? { details: outcome.details } : {}),
        });
        if (options.place && mode === 'canvas') setPlacingKey(buildWorkBoardWidgetKeyV1(ref));
        return { ok: true as const };
    }, [board.id, dispatchIntent, mode, widgetSurface]);
    const addWidgets = React.useMemo(() => ({ scope: widgetSurface, audience: widgetAudience, instances: widgetInstances, addInstance: addWidgetInstance }),
        [widgetAudience, addWidgetInstance, widgetInstances, widgetSurface]);
    const pluginUi = useAppShellPluginUiProjectionModel();
    const localizeWidgetText = usePluginLocalizedTextResolver({ projection: pluginUi });
    const installedCandidates = React.useMemo(() => widgetInstances.flatMap(instance => {
        const descriptor = readWidgetDescriptor(pluginUi, instance.definition, localizeWidgetText);
        return descriptor ? [descriptor] : [];
    }), [pluginUi, widgetInstances, localizeWidgetText]);
    const widgetDescriptors = useWidgetInstanceDescriptors(widgetSurface, widgetInstances, installedCandidates);
    const accountLifetime = useAppShellPluginUiProjection(selectAccountLifetime);
    const viewTitles = useWidgetViewTitles(widgetInstances, accountLifetime?.scope ?? null, accountLifetime ?? undefined);
    const widgetTitles = React.useMemo(() => widgetInstances.map((instance, index) =>
        resolveWidgetInstanceTitle(instance, widgetDescriptorWithViewTitle(widgetDescriptors[index], readWidgetViewTitle(instance, viewTitles)))),
    [widgetInstances, widgetDescriptors, viewTitles]);
    const canvasWidgets = React.useMemo((): readonly BoardCanvasWidget[] => widgets.map((placement, index) => ({
        key: buildWorkBoardWidgetKeyV1(placement.ref),
        title: widgetTitles[index]!,
        size: normalizeWidgetSizeForSurfaceV1('workBoard', placement.size, widgetDescriptors[index]?.sizeDeclaration),
        placement,
    })), [widgetDescriptors, widgetTitles, widgets]);
    // Each card's capture slot lives with the Board, so Send a digest reads what every mounted card shows.
    const [captureSlots] = React.useState(() => new Map<string, WidgetSnapshotCaptureSlot>());
    const captureSlotFor = React.useCallback((instanceId: string) => {
        let slot = captureSlots.get(instanceId);
        if (!slot) captureSlots.set(instanceId, slot = createWidgetSnapshotCaptureSlot());
        return slot;
    }, [captureSlots]);
    const reachOf = React.useCallback((placement: typeof widgets[number], index: number, capture: WidgetSnapshotCaptureSlot | undefined) =>
        readBoardDigestWidgetReach({ instance: placement.instance, bodyKind: widgetCandidateBodyKind(widgetDescriptors[index]),
            drawnByCode: widgetDescriptors[index]?.drawnByCode, capture }), [widgetDescriptors]);
    const sendDigest = () => {
        if (!binding?.isCurrent()) return;
        showBoardDigestSheet({ boardId: board.id, boardName: board.name, widgets: widgets.map((placement, index) => {
            const descriptor = widgetDescriptors[index];
            const definition = placement.instance.definition;
            const installed = definition.kind === 'installed' ? definition : descriptor?.sourceDefinition;
            return {
                id: placement.ref.instanceId,
                title: widgetTitles[index]!,
                canEstimate: installed !== undefined && isAnalyticsViewWidgetV1(installed.surface),
                reach: reachOf(placement, index, captureSlots.get(placement.ref.instanceId)),
            };
        }) });
    };
    const { download: saveReportPdf, waitingFor: pdfWaitingFor, giveUp: giveUpPdf } = useBoardReportPdf();
    React.useEffect(() => { if (!settingsOpen) giveUpPdf(); }, [giveUpPdf, settingsOpen]);
    // The press is the yes, so the entry itself says that an encrypted Account's Home reads the report. Unknown counts as encrypted.
    const accountMode = useAccountEncryptionMode({ enabled: widgets.length > 0 });
    const pdfNote = accountMode === 'plain' ? undefined : t('boards.digest.pdfDisclosure');
    const downloadPdf = React.useCallback((instanceId?: string) => {
        const chosen = widgets.flatMap((placement, index) => instanceId === undefined || placement.ref.instanceId === instanceId ? [{
            ref: placement.ref,
            title: widgetTitles[index]!,
            capture: reachOf(placement, index, undefined) === 'unsendable' ? undefined : captureSlots.get(placement.ref.instanceId),
        }] : []);
        return saveReportPdf({ boardId: board.id, wait: instanceId === undefined, name: instanceId === undefined ? board.name : chosen[0]?.title ?? board.name, widgets: chosen,
            revision: { headerVersion: boardArtifact?.headerVersion ?? 0, bodyVersion: boardArtifact?.bodyVersion ?? 0 } });
    }, [board.id, board.name, boardArtifact?.bodyVersion, boardArtifact?.headerVersion, captureSlots, reachOf, saveReportPdf, widgetTitles, widgets]);
    // A Board of widgets no report can hold offers no PDF.
    const pdfHolds = widgets.some((placement, index) => reachOf(placement, index, undefined) !== 'unsendable');
    const arrivals = useBoardWidgetArrivals(board.id, ownAdds.current, dispatchIntent);
    const hasArrivals = arrivals.pending.length > 0;
    const askAgentControl = sideChat && boardContext ? askAgent : undefined;
    const showSettings = canEdit || settingsOpen;
    const scheduleDigestControl = canEdit && boardContext ? sendDigest : undefined;
    const search = useOptionalUniversalSearchRuntime();
    const modalId = useVisibleModalId();
    const paletteModalId = modalId && search?.ownsOpenModal?.(modalId) ? modalId : undefined;
    useCurrentUiContextLocalCommands([
        ...(hasArrivals ? [{
            key: 'board.arrivals.dismiss', title: t('boards.widgets.dismiss'), invoke: arrivals.dismiss,
        }] : []),
    ], { contextKey: board.id });
    useCurrentUiContextLocalCommands([
        ...(askAgentControl ? [{
            key: BOARD_PALETTE_COMMAND_IDS.askAgent, title: t('sideChat.new'), invoke: askAgentControl,
        }] : []),
        ...(scheduleDigestControl ? [{
            key: BOARD_PALETTE_COMMAND_IDS.scheduleDigest, title: t('boards.digest.menu'), invoke: scheduleDigestControl,
        }] : []),
    ], { contextKey: board.id, foregroundModalId: paletteModalId });
    const cardViewTitles = React.useMemo(() => widgetInstances.map(instance => {
        const name = readWidgetViewTitle(instance, viewTitles);
        return name === undefined ? true as const : name;
    }), [widgetInstances, viewTitles]);
    const renderWidget = React.useCallback<BoardCanvasWidgetRender>((widget, state) => (
        <BoardWidgetCard
            boardId={board.id}
            placement={widget.placement}
            boardContext={board.context}
            scope={widgetSurface}
            admittedViewer={admittedViewer}
            othersCanWrite={boardOthersCanWrite}
            audience={widgetAudience}
            readOnly={!canEdit}
            descriptor={widgetDescriptors[widgets.indexOf(widget.placement)] ?? null}
            viewTitle={cardViewTitles[widgets.indexOf(widget.placement)]}
            size={widget.size!}
            index={widgets.indexOf(widget.placement)}
            count={widgets.length}
            dispatch={dispatchIntent}
            grip={state.grip}
            // Send a digest and Download PDF, both in the Board's ⋯, read every widget: while it is open none waits to be scrolled to.
            active={presented && (state.active || settingsOpen)}
            fresh={arrivals.arrived.has(widget.placement.instance.id)}
            snapshotSlot={captureSlotFor(widget.placement.ref.instanceId)}
            onDownloadPdf={downloadPdf}
            pdfNote={pdfNote}
            testID={`board-widget:${widget.placement.instance.id}`}
        />
    ), [admittedViewer, arrivals.arrived, board.id, board.context, boardOthersCanWrite, canEdit, captureSlotFor, cardViewTitles, dispatchIntent, downloadPdf, widgetAudience, widgetDescriptors, widgetSurface, widgets, pdfNote, presented, settingsOpen]);

    const onRemoveItem = React.useCallback((ref: BoardItemRefV1) => {
        dispatch({
            kind: 'remove_item',
            boardId: board.id,
            ref,
            membership: resolveBoardPruneMembership(board, membership, homes.isHomeMounted),
        });
    }, [board, dispatch, homes.isHomeMounted, membership]);

    const hasSource = hasWorkBoardContent(board);
    const countQualifier = readBoardCountQualifier(membership);
    // A board with nothing on it: no source at all, or a source that matches nothing (now: what arrives later replaces this).
    const empty = membership.settled && cards.length === 0 && widgets.length === 0;
    const pending = !membership.settled && membership.filterRunRead?.status !== 'failed' && cards.length === 0 && widgets.length === 0;
    // Only this board's refused save shows here; another board's failure belongs on that board.
    const failure = resolveBoardSaveFailure(saveState, board.id);

    return (
        <BoardCardDetailsHost opener={opener}>
        <BoardTaskRefreshContext.Provider value={membership.refreshTaskItems}>
        <View ref={rootRef} collapsable={false} testID={`board:${board.id}`} style={styles.root} onLayout={() => {
            void measureWindowBounds(toTreeDropMeasurableRef(root.current)).then(bounds => { nativeBounds.current = bounds; binding?.runtime.refresh(); });
        }}>
            {/* The Board's menus and its Add surface float inside this page column, never over the sidebar. */}
            <PopoverScope boundaryRef={root}>
            <PageHeader
                testID="board-header"
                title={board.name}
                alwaysShowTitle
                columnWidth="pane"
                details={(
                    <BoardSourceLine
                        board={board}
                        itemCount={membership.settled ? cards.length + widgets.length : null}
                        needYou={membership.settled ? needYou : null}
                        undetermined={membership.settled ? countQualifier : undefined}
                        onPress={canEdit ? () => setSettingsOpen(true) : undefined}
                    />
                )}
                actions={(
                    <View style={styles.actions}>
                        {phone || !canEdit ? null : (
                            <SegmentedTabBar
                                testIDPrefix="board-header.layout"
                                accessibilityLabel={t('boards.header.layoutA11y')}
                                segmentSizing="content"
                                tabs={[
                                    { id: 'canvas' as const, label: t('boards.header.canvas') },
                                    { id: 'by_status' as const, label: t('boards.header.byStatus') },
                                ]}
                                activeTabId={board.mode}
                                onSelectTab={(next) => dispatch({ kind: 'update', boardId: board.id, patch: { mode: next } })}
                            />
                        )}
                        {canEdit ? <AddToBoardButton
                            anchorRef={addAnchorRef}
                            open={addOpen}
                            onOpenChange={setAddOpen}
                        /> : null}
                        {askAgentControl ? (
                            <RoundButton testID="board-header.ask-agent" title={t('sideChat.new')}
                                display="secondary" onPress={askAgentControl} />
                        ) : null}
                        {showSettings ? <BoardSettingsButton
                            board={board}
                            readOnly={!canEdit}
                            homes={homes}
                            pickedCards={pickedCards}
                            canvasAvailable={!phone}
                            dispatch={dispatchIntent}
                            onRemoveItem={onRemoveItem}
                            open={settingsOpen}
                            onOpenChange={setSettingsOpen}
                            onAddByHand={() => setAddOpen(true)}
                            onScheduleDigest={scheduleDigestControl}
                            onDownloadPdf={pdfHolds ? downloadPdf : undefined}
                            pdfNote={pdfNote}
                            pdfWaitingFor={pdfWaitingFor}
                            onShare={canShare ? share : undefined}
                            hasOpenPublicLink={boardArtifact?.publicAudience === 'retained'}
                            onDeleted={canDelete ? () => router.replace(BOARDS_ROUTE as never) : undefined}
                        /> : null}
                    </View>
                )}
            />
            {canEdit ? <AddToBoardPopover
                anchorRef={addAnchorRef}
                homes={homes}
                onBoardKeys={onBoardKeys}
                onAdd={onAdd}
                widgets={addWidgets}
                open={addOpen}
                onOpenChange={setAddOpen}
            /> : null}
            <BoardWidgetFilters board={board} readOnly={!canEdit} scope={widgetSurface} audience={widgetAudience} candidates={widgetDescriptors} dispatch={dispatchIntent} />
            {/* The Board's state lines stand on the cards' edge, one inset for all of them (F9). */}
            <View style={styles.lines}>
                <BoardReadState boardId={board.id} retained />
                {membership.settled || membership.filterRunRead?.status === 'failed' ? <BoardUndeterminedLine undetermined={membership.undetermined} runRead={membership.filterRunRead}
                    taskItemsComplete={membership.taskItemsComplete} onRetryTasks={membership.refreshTaskItems} /> : null}
                {failure ? (
                    <View style={styles.failure}>
                        <BoardSaveFailureLine testID="board-save-failed" failure={failure} context={{ board, membership, isHomeMounted: homes.isHomeMounted }} />
                    </View>
                ) : null}
            </View>
            {hasArrivals ? (
                <View style={styles.line}>
                    <SurfaceStateCard
                        testID="board-widgets-arrived"
                        kind="success"
                        size="line"
                        title={t('boards.widgets.arrived', { count: arrivals.pending.length })}
                        {...(canEdit ? { action: { label: t('boards.widgets.undo'), testID: 'board-widgets-arrived.undo', onPress: arrivals.undo } } : {})}
                        secondaryAction={{ label: t('boards.widgets.dismiss'), onPress: arrivals.dismiss }}
                    />
                </View>
            ) : null}
            {empty ? (
                <HappierSurfaceStateFrame size={phone ? 'phone' : 'page'}>
                    <EmptyState
                        testID="board-empty"
                        layout="centered"
                        size={phone ? 'phone' : 'page'}
                        scene="emptyBoard"
                        title={t(!hasSource ? canEdit ? 'boards.empty.title' : 'boards.settings.addedByHandNone' : countQualifier.count > 0 || membership.taskItemsComplete === false ? 'boards.empty.uncheckedTitle' : 'boards.empty.sourcedTitle')}
                        subtitle={!canEdit ? undefined : t(hasSource ? 'boards.empty.sourcedBody' : 'boards.empty.body')}
                        action={!canEdit ? undefined : <RoundButton testID="board-empty.add" size="normal" title={t('boards.empty.action')}
                            leading={<Icon name="plus" color={theme.colors.button.primary.tint} />}
                            onPress={() => setAddOpen(true)} />}
                    />
                </HappierSurfaceStateFrame>
            ) : <View style={styles.body}>
            {mode === 'canvas' && binding ? (
                <BoardCanvas
                    retainedLayout={canvasLayout}
                    cards={cards}
                    widgets={canvasWidgets}
                    renderWidget={renderWidget}
                    order={board.itemOrder}
                    positionsByItemRef={board.positionsByItemRef}
                    snap={board.snap}
                    placingKey={placingKey}
                    onPlaced={clearPlacing}
                    onOpen={onOpen}
                    onAction={onOpen}
                    binding={binding}
                    readOnly={!canEdit}
                />
            ) : null}
                <BoardByStatus cards={cards} widgets={canvasWidgets} renderWidget={renderWidget} onOpen={onOpen} onAction={onOpen} stacked={phone}
                    visible={mode === 'by_status'} active={routeFocused && mode === 'by_status'} />
            {pending ? (
                // A source that has not answered yet: the reserved canvas stays and says so quietly; it is
                // never an empty board, and it leaves once the first card (or the settled answer) arrives.
                <View style={styles.pending} pointerEvents="none">
                    <SurfaceStateCard testID="board-pending" size={phone ? 'phone' : 'page'} kind="loading" title={t('boards.empty.pendingTitle')} />
                </View>
            ) : null}
            </View>}
            </PopoverScope>
        </View>
        </BoardTaskRefreshContext.Provider>
        </BoardCardDetailsHost>
    );
});

/** The header's one meta line: the source chip (opens Board settings), the item count when there is one, and who needs you. */
const BoardSourceLine = React.memo(function BoardSourceLine(props: Readonly<{
    board: WorkBoardV1;
    itemCount: number | null;
    needYou: number | null;
    /** Unresolved candidates make the counts floors. */
    undetermined?: BoardUndeterminedMembership;
    /** Opens Board settings; absent for somebody who may only look. */
    onPress: (() => void) | undefined;
}>) {
    const { theme } = useUnistyles();
    const { board } = props;
    const source = describeBoardSources({ sections: [...board.source.sections ?? []], hasFilter: board.source.filter !== undefined, pickedCount: board.source.picked.length });
    return (
        <View style={styles.sourceLine}>
            {props.onPress ? <Pressable
                testID="board-header.source"
                accessibilityRole="button"
                accessibilityLabel={`${source}, ${t('boards.header.settings')}`}
                onPress={props.onPress}
                style={styles.sourceChip}
            >
                <Icon name="funnel-simple" size={14} color={theme.colors.text.secondary} />
                <Text numberOfLines={1} style={styles.meta}>{source}</Text>
                <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
            </Pressable> : <Text testID="board-header.view-only" numberOfLines={1} style={styles.meta}>{t('session.sharing.viewOnly')}</Text>}
            {/* An empty board's empty state already says so; the meta line only counts what is there. */}
            {/* The chip's own gap parts it from the count; "·" only joins the facts after it (F9). */}
            {props.itemCount === null || props.itemCount === 0 ? null : <Text style={styles.meta}>{describeBoardItemCount(props.itemCount, props.undetermined)}</Text>}
            {props.needYou !== null && props.needYou > 0 ? (
                <Text testID="board-header.need-you" style={[styles.meta, workStatusWordStyle('attention')]}>
                    {props.itemCount === null || props.itemCount === 0 ? '' : '· '}{describeBoardNeedYouCount(props.needYou, props.undetermined)}
                </Text>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
    },
    body: {
        flex: 1,
        minHeight: 0,
    },
    pending: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
    actions: {
        flexDirection: 'row',
        // A pane too narrow for one line of controls (a side list open beside it) gives them a second one.
        flexWrap: 'wrap',
        maxWidth: '100%',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    lines: {
        paddingHorizontal: theme.space.s24,
    },
    failure: {
        paddingBottom: theme.space.s8,
    },
    line: {
        paddingHorizontal: theme.space.s24,
        paddingBottom: theme.space.s8,
    },
    sourceLine: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    sourceChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        minWidth: 0,
        flexShrink: 1,
    },
    meta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));
