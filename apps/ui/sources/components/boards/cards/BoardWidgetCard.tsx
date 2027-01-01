import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { type WorkBoardWidgetIntentV1, type WorkBoardWidgetPlacementV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { resolveWidgetSizeChoicesV1, type WidgetInputBindingsV1, type WidgetSizeV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';

import { useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { useWidgetFrameTitle } from '@/components/widgets/frame/widgetFrameTitle';
import { useWidgetFrameRename } from '@/components/widgets/frame/useWidgetFrameRename';
import { useViewCheckBell } from '@/components/workflows/checks/useViewCheckBell';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { useWidgetFrameSurfaceDefault } from '@/components/widgets/frame/useWidgetFrameStyle';
import { buildWidgetDefinitionActions, buildWidgetFrameStyleActions, buildWidgetInstanceActions, buildWidgetMoveActions, buildWidgetSizeActions, orderWidgetMenu, WIDGET_MENU_MAX_HEIGHT_PX } from '@/components/widgets/frame/widgetFrameMenu';
import { renderWidgetSizeMenuSection, stepWidgetSizeControl, type WidgetSizeControl } from '@/components/widgets/frame/WidgetSizeControl';
import { useWidgetInputsEditor } from '@/components/widgets/surface/useWidgetInputsEditor';
import { widgetGroupSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import { useWidgetDefinitionFlows } from '@/components/widgets/definitions/useWidgetDefinitionFlows';
import { useWidgetSnapshotCaptureAvailable, WidgetSnapshotCaptureContext, type WidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { useWidgetInstanceBindingLabel } from '@/components/widgets/surface/useWidgetInstanceBindingLabel';
import { WidgetSurface } from '@/components/widgets/surface/WidgetSurface';
import { readWidgetSourcePluginName, resolveWidgetInstanceTitle, widgetCandidateHoldsHtml, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

import type { WorkBoardSaveOutcome } from '../model/workBoardSaveQueue';

/** Every edit is one WorkBoard widget intent through the Board's one writer; the target is filled in here. */
type WidgetEdit =
    | Readonly<{ kind: 'widget_inputs'; bindings: WidgetInputBindingsV1 }>
    | Readonly<{ kind: 'widget_rename'; displayName: string | null }>
    | Readonly<{ kind: 'widget_size'; size: WidgetSizeV1 }>
    | Readonly<{ kind: 'widget_frame'; frameStyle: 'card' | 'plain' | null }>
    | Readonly<{ kind: 'widget_move'; toIndex: number }>
    | Readonly<{ kind: 'widget_remove' }>;

const NO_CONTEXT = Object.freeze({});
const EMPTY_COMPACT_ACTION_IDS: readonly string[] = Object.freeze([]);
/** Every action sits in the overflow: the header shows one quiet "⋯". */
const ALWAYS_OVERFLOW = Number.POSITIVE_INFINITY;

export type BoardWidgetCardProps = Readonly<{
    boardId: string;
    placement: WorkBoardWidgetPlacementV1;
    boardContext?: WidgetInputBindingsV1;
    /** Runtime routing from the Board's current binding, never its retained placement label. */
    scope: WidgetSurfaceRefV1 | null;
    admittedViewer?: ServerAccountScope;
    /** The viewer may look, not change: the ⋯ keeps only what changes nothing. */
    readOnly?: boolean;
    /** From the Board's own read: someone besides its owner can see or write it. Unknown counts as shared. */
    othersCanWrite?: boolean;
    audience?: 'personal' | 'shared';
    /** The parent's current header projection, shared with Canvas sizing. */
    descriptor: WidgetCandidate | null;
    size: WidgetSizeV1;
    /** This copy's place among the Board's widgets, for Move earlier / later. */
    index: number;
    count: number;
    /** The Board's widget intent writer (the Account save queue). */
    dispatch: (intent: WorkBoardWidgetIntentV1) => Promise<WorkBoardSaveOutcome>;
    /** The Canvas grip, beside the ⋯ (By status has none: its order is the Board's). */
    grip?: React.ReactNode;
    /** Executable body only while the Board is the focused route and this layout shows. */
    active: boolean;
    viewTitle?: string | null | true;
    /** It arrived while you were looking (an agent put it here): the frame's one-shot ring. */
    fresh?: boolean;
    /** The Board's capture slot for this card, so the Board's digest can read what it shows. */
    snapshotSlot?: WidgetSnapshotCaptureSlot;
    /** Saves what this card shows as a PDF; offered once its body can be read. */
    onDownloadPdf?: (instanceId: string) => Promise<void>;
    /** What making that PDF means for an encrypted Account. */
    pdfNote?: string;
    testID: string;
}>;

/**
 * One configured widget on a WorkBoard (lab `dashboards` L1, dbind E): the shared widget frame and
 * instance body, named by its binding in the source slot, with the widget ⋯ — Edit inputs…, Rename,
 * Size, Move, the frame override and Remove. Each entry writes this copy only,
 * through the Board's one WorkBoard intent owner.
 */
export const BoardWidgetCard = React.memo(function BoardWidgetCard(props: BoardWidgetCardProps) {
    const { placement, boardId, dispatch, admittedViewer, readOnly = false } = props;
    // A Board whose writers are unknown counts as writable by others.
    const othersCanWrite = props.othersCanWrite !== false;
    const { instance } = placement;
    const appRuntime = useAppShellPluginUiProjectionCurrentness();
    const scope = props.scope;
    const mention = useEntityComposerMention();
    const candidate = props.descriptor;
    const size = props.size;
    const widgetPresentation = React.useMemo(() => ({ size, footprint: getWidgetSizeFootprintV1('workBoard', size)! }), [size]);
    const edit = React.useCallback((change: WidgetEdit) => dispatch({ ...change, boardId, ref: placement.ref }), [boardId, dispatch, placement.ref]);
    const setInputs = React.useCallback(async (bindings: WidgetInputBindingsV1) => {
        const outcome = await edit({ kind: 'widget_inputs', bindings });
        if (outcome.status === 'pending') return { ok: true as const, approvalPending: true as const };
        return outcome.status === 'applied' ? { ok: true as const }
            : { ok: false as const, message: resolveActionExecutionErrorMessage(outcome, t('widgetAdd.saveFailed')) };
    }, [edit]);
    const surfaceContext = React.useMemo(() => widgetGroupSurfaceContext(NO_CONTEXT, props.boardContext, undefined, scope?.owner),
        [props.boardContext, scope?.owner]);
    const inputs = useWidgetInputsEditor({
        instance, candidate, scope, admittedViewer, context: surfaceContext, audience: props.audience ?? 'personal', othersCanWrite, setInputs, testID: props.testID,
    });
    const definition = useWidgetDefinitionFlows({ instance, size, scope, admittedViewer, othersCanWrite, anchorRef: inputs.anchorRef,
        editInputs: readOnly ? undefined : inputs.editInputs,
        snapshotSlot: props.snapshotSlot, testID: props.testID });
    const { title: frameTitle, name: title, onDefinitionRead } = useWidgetFrameTitle(instance, candidate, props.viewTitle);
    const rename = useWidgetFrameRename({
        title,
        // An empty name gives the copy back its widget's name.
        onRename: async (next) => {
            if (next === (instance.displayName ?? '')) return;
            const outcome = await edit({ kind: 'widget_rename', displayName: next || null });
            // After the person's own No the copy keeps its name; nothing failed.
            if (outcome.status === 'refused' && outcome.code === 'approval_canceled') return;
            if (outcome.status !== 'applied' && outcome.status !== 'pending') throw new Error('widget_rename_refused');
        },
        testID: props.testID,
    });
    const bindingLabel = useWidgetInstanceBindingLabel(instance, candidate);
    const surfaceDefault = useWidgetFrameSurfaceDefault('board');
    const frameStyle = placement.frameStyle ?? surfaceDefault;

    const choices = React.useMemo(
        () => resolveWidgetSizeChoicesV1('workBoard', candidate?.sizeDeclaration),
        [candidate?.sizeDeclaration],
    );
    const sizeControl: WidgetSizeControl | undefined = React.useMemo(
        () => (candidate && choices.defaultSize && !readOnly ? {
            surface: 'workBoard',
            sizes: choices.sizes,
            size,
            onSet: (nextSize: WidgetSizeV1) => { void edit({ kind: 'widget_size', size: nextSize }); },
        } : undefined),
        [candidate, choices.defaultSize, choices.sizes, edit, readOnly, size],
    );
    const bell = useViewCheckBell(instance, title, scope !== null);
    const menuBell = useHoverCapablePrimaryPointer() ? undefined : bell;
    const capturable = useWidgetSnapshotCaptureAvailable(definition.snapshotSlot);
    const { onDownloadPdf, pdfNote } = props;
    const actions = React.useMemo((): ItemAction[] => {
        const onMention = scope ? () => { void mention({ kind: 'work-board-widget', scope: { serverId: scope.serverId, accountId: scope.accountId }, boardId, instanceId: instance.id }, title); } : undefined;
        const about = [...(onDownloadPdf && capturable ? [{ id: 'downloadPdf', title: t('boards.digest.downloadPdf'), icon: 'download' as const,
            ...(pdfNote ? { subtitle: pdfNote } : {}),
            onPress: () => { void onDownloadPdf(placement.ref.instanceId); } }] : []), ...buildWidgetDefinitionActions({ onAbout: definition.about })];
        if (readOnly) return orderWidgetMenu({ instance: buildWidgetInstanceActions({ bell: menuBell, onMention }), definition: about });
        return orderWidgetMenu({
            instance: buildWidgetInstanceActions({ bell: menuBell, editInputs: inputs.editInputs, onRename: rename.begin, onMention }),
            // The same declaration-filtered variants; the Canvas and grid retain their layout owners.
            size: buildWidgetSizeActions(sizeControl),
            frame: buildWidgetFrameStyleActions({
                placement: 'board', surfaceDefault, override: placement.frameStyle ?? null,
                onSet: (style) => { void edit({ kind: 'widget_frame', frameStyle: style }); },
            }),
            move: buildWidgetMoveActions({
                index: props.index,
                count: props.count,
                labels: { earlier: t('boards.widgets.moveEarlier'), later: t('boards.widgets.moveLater') },
                onMove: (delta) => { void edit({ kind: 'widget_move', toIndex: props.index + delta }); },
            }),
            definition: about,
            remove: [{ id: 'remove', title: t('boards.widgets.remove'), icon: 'trash', destructive: true,
                onPress: () => { void edit({ kind: 'widget_remove' }); } }],
        });
    }, [boardId, capturable, definition.about, edit, inputs.editInputs, instance.id, mention, menuBell, onDownloadPdf, pdfNote, placement.frameStyle, placement.ref.instanceId, scope, sizeControl, props.count, props.index, readOnly, rename.begin, surfaceDefault, title]);

    // Leaving the Board keeps each card's place: the body's last height stays while it holds no reads.
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const onBodyLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = event.nativeEvent.layout.height;
        setBodyHeight((current) => (current === height ? current : height));
    }, []);
    const activeWithScope = props.active && scope !== null;
    const deferredBodyHeight = activeWithScope ? 0 : bodyHeight;
    const recordRevision = React.useMemo(
        () => (activeWithScope ? stableJsonStringify({ instance, context: props.boardContext }) : ''),
        [activeWithScope, instance, props.boardContext],
    );
    const body = React.useMemo(() => ({
        kind: 'content' as const,
        children: activeWithScope && scope ? (
            // The card's capture slot reaches its mounted document, as on a Session board: Send a digest reads what it shows.
            <WidgetSnapshotCaptureContext.Provider value={definition.snapshotSlot}><View onLayout={onBodyLayout}><WidgetSurface
                scope={scope}
                admittedViewer={admittedViewer}
                othersCanWrite={othersCanWrite}
                instance={instance}
                descriptor={candidate}
                providedContext={NO_CONTEXT}
                groupBindings={props.boardContext}
                recordRevision={recordRevision}
                presentation="content"
                size={size}
                appRuntime={appRuntime}
                onDefinitionRead={onDefinitionRead}
                {...(inputs.onRepairInputs && !readOnly ? { onRepairInputs: inputs.onRepairInputs } : {})}
                testID={`${props.testID}.widget`}
            /></View></WidgetSnapshotCaptureContext.Provider>
        ) : <View testID={`${props.testID}.deferred`} style={{ minHeight: deferredBodyHeight }} />,
    }), [activeWithScope, admittedViewer, othersCanWrite, appRuntime, candidate, definition.snapshotSlot, deferredBodyHeight, inputs.onRepairInputs, instance, onBodyLayout, onDefinitionRead, props.testID, readOnly, recordRevision, scope, size, props.boardContext]);

    return (
        <>
            <WidgetFrame
                testID={props.testID}
                frameStyle={frameStyle}
                placement="board"
                widgetPresentation={widgetPresentation}
                mark={candidate?.icon ?? 'squares-four'}
                title={rename.field ?? frameTitle}
                source={bindingLabel ?? readWidgetSourcePluginName(appRuntime.pluginUiProjection, candidate)}
                livePicture={widgetCandidateHoldsHtml(candidate)}
                {...(bell ? { bell } : {})}
                menu={(
                    <View ref={inputs.anchorRef} collapsable={false}>
                        <ItemRowActions
                            title={title}
                            compactThreshold={ALWAYS_OVERFLOW}
                            compactActionIds={EMPTY_COMPACT_ACTION_IDS}
                            overflowTriggerTestID={`${props.testID}.menu`}
                            overflowTriggerAccessibilityLabel={t('boards.widgets.menuA11y', { widget: title })}
                            onOverflowTriggerKeyDown={key => stepWidgetSizeControl(sizeControl, key)}
                            renderOverflowSection={({ id }) => renderWidgetSizeMenuSection(sizeControl, id, `${props.testID}.size`)}
                            overflowMaxHeightCap={WIDGET_MENU_MAX_HEIGHT_PX}
                            actions={actions}
                        />
                    </View>
                )}
                {...(props.grip ? { grip: props.grip } : {})}
                body={body}
                {...(props.fresh ? { fresh: true } : {})}
                accessibilityLabel={`${title}, ${t('boards.widgets.kind')}`}
            />
            {inputs.popover}
            {definition.panel}
        </>
    );
});
