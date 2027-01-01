import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useEntityDropDomBinding } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import { SplitCanvasDivider, SPLIT_CANVAS_DIVIDER_SIZE_PX } from './SplitCanvasDivider';
import { SplitCanvasDropOverlay } from './SplitCanvasDropOverlay';
import { SplitCanvasLeafFrame } from './SplitCanvasLeafFrame';
import { useSplitCanvasDnD, splitCanvasEntityTargetId, type SplitCanvasEntityDrop } from '../hooks/useSplitCanvasDnD';
import { SplitCanvasInputModalityProvider } from '../hooks/useSplitCanvasInputModality';
import { useSplitCanvasKeyboard } from '../hooks/useSplitCanvasKeyboard';
import type {
    SplitCanvasAction,
    SplitCanvasAxis,
    SplitCanvasDirection,
    SplitCanvasDropTarget,
    SplitCanvasLeafHostRef,
    SplitCanvasLeafNode,
    SplitCanvasNode,
    SplitCanvasState,
} from '../model/splitCanvasTypes';
import { collectSplitCanvasLeafRects, splitCanvasSubtreeContainsLeaf } from '../model/splitCanvasTree';

function resolveFlexDirection(axis: SplitCanvasAxis): 'row' | 'column' {
    return axis === 'row' ? 'row' : 'column';
}

function roundRatio(value: number): number {
    return Number(value.toFixed(4));
}

type MinimumSize = Readonly<{ width: number; height: number }>;
type LeafEdges = Readonly<{ left: boolean; right: boolean; top: boolean; bottom: boolean }>;
const ALL_EDGES: LeafEdges = { left: true, right: true, top: true, bottom: true };
type LeafRect = Readonly<{ x: number; y: number; width: number; height: number }>;
/** A maximized leaf's layer: the whole host, from its origin. */
const HOST_ORIGIN_RECT: LeafRect = { x: 0, y: 0, width: 0, height: 0 };

/**
 * The absolute frame of a layer over one leaf, offset by `inset` (its measured header). A side on the
 * host's edge is held by the host, not by the rect: the rect comes from the host size measured after
 * paint, so it lags a window resize, and a width drawn from it would keep the previous window's layout
 * (a single phone-width leaf drawn 1060 px wide) until the next measurement lands.
 */
function leafLayerFrame(rect: LeafRect, edges: LeafEdges, inset: Readonly<{ x: number; y: number }> = { x: 0, y: 0 }) {
    return {
        position: 'absolute' as const,
        left: rect.x + inset.x,
        top: rect.y + inset.y,
        ...(edges.right ? { right: 0 } : { width: Math.max(0, rect.width - inset.x) }),
        ...(edges.bottom ? { bottom: 0 } : { height: Math.max(0, rect.height - inset.y) }),
        minWidth: 0,
        minHeight: 0,
    };
}

type DividerSizes = Readonly<Record<SplitCanvasAxis, number>>;
export type SplitCanvasRetainedLeafContentContext = Readonly<{
    leafId: string;
    isFocused: boolean;
    isVisible: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
}>;
export type SplitCanvasRetainedLeafContent = Readonly<{
    id: string;
    leafId: string;
    isActive: boolean;
    /** Content that can't pause while hidden: one that would have to start anew when it is shown again. */
    staysConnected?: boolean;
    render: (context: SplitCanvasRetainedLeafContentContext) => React.ReactNode;
}>;
type RenderLeaf<TLeafPayload> = (input: Readonly<{
    leaf: SplitCanvasLeafNode<TLeafPayload>;
    isFocused: boolean;
    isMaximized: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
    requestSplit: (direction: SplitCanvasDirection) => void;
}>) => React.ReactNode;
type SplitCanvasContentProps<TLeafPayload> =
    | Readonly<{ renderLeaf: RenderLeaf<TLeafPayload>; renderLeafHeader?: undefined; retainedLeafContents?: undefined }>
    | Readonly<{ renderLeaf?: undefined; renderLeafHeader: RenderLeaf<TLeafPayload>; retainedLeafContents: readonly SplitCanvasRetainedLeafContent[] }>;
type SplitMeasurement = Readonly<{ availableSizePx: number; minimumExistingSizePx: number }>;

export type SplitCanvasHostControls = Readonly<{
    readSplitMeasurement: (leafId: string, direction: SplitCanvasDirection) => SplitMeasurement | null;
    resizeSplit: (splitId: string, ratio: number) => boolean;
}>;

function computeSubtreeMinimumSizes<TLeafPayload>(
    root: SplitCanvasNode<TLeafPayload>,
    getLeafMinimumSizePx: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize,
    dividerSizePx: DividerSizes,
): ReadonlyMap<object, MinimumSize> {
    const minimums = new Map<object, MinimumSize>();
    function visit(node: SplitCanvasNode<TLeafPayload>): MinimumSize {
        if (node.kind === 'leaf') {
            const min = getLeafMinimumSizePx(node);
            minimums.set(node, min);
            return min;
        }
        const first = visit(node.first);
        const second = visit(node.second);
        const combined = node.axis === 'row'
            ? { width: first.width + second.width + dividerSizePx.row, height: Math.max(first.height, second.height) }
            : { width: Math.max(first.width, second.width), height: first.height + second.height + dividerSizePx.column };
        minimums.set(node, combined);
        return combined;
    }
    visit(root);
    return minimums;
}

function subtreeMinimumSize<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload>,
    getLeafMinimumSizePx: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize,
    dividerSizePx: DividerSizes,
    subtreeMinimums?: ReadonlyMap<object, MinimumSize> | null,
): MinimumSize {
    const precomputed = subtreeMinimums?.get(node);
    if (precomputed) return precomputed;
    if (node.kind === 'leaf') return getLeafMinimumSizePx(node);
    const first = subtreeMinimumSize(node.first, getLeafMinimumSizePx, dividerSizePx, subtreeMinimums);
    const second = subtreeMinimumSize(node.second, getLeafMinimumSizePx, dividerSizePx, subtreeMinimums);
    return node.axis === 'row'
        ? { width: first.width + second.width + dividerSizePx.row, height: Math.max(first.height, second.height) }
        : { width: Math.max(first.width, second.width), height: first.height + second.height + dividerSizePx.column };
}

function splitNodeSizing<TLeafPayload>(
    node: Extract<SplitCanvasNode<TLeafPayload>, { kind: 'split' }>,
    size: MinimumSize,
    getLeafMinimumSizePx?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize,
    dividerSizePx: DividerSizes = SPLIT_CANVAS_DIVIDER_SIZE_PX,
    subtreeMinimums?: ReadonlyMap<object, MinimumSize> | null,
) {
    const containerAxisSizePx = node.axis === 'row' ? size.width : size.height;
    const availableSizePx = Math.max(0, containerAxisSizePx - dividerSizePx[node.axis]);
    const firstMinimum = getLeafMinimumSizePx ? subtreeMinimumSize(node.first, getLeafMinimumSizePx, dividerSizePx, subtreeMinimums) : null;
    const secondMinimum = getLeafMinimumSizePx ? subtreeMinimumSize(node.second, getLeafMinimumSizePx, dividerSizePx, subtreeMinimums) : null;
    const minimumFirstSizePx = firstMinimum ? (node.axis === 'row' ? firstMinimum.width : firstMinimum.height) : 0;
    const minimumSecondSizePx = secondMinimum ? (node.axis === 'row' ? secondMinimum.width : secondMinimum.height) : 0;
    const hasMeasuredMinimums = firstMinimum !== null && secondMinimum !== null && availableSizePx > 0;
    const minimumsFit = hasMeasuredMinimums && minimumFirstSizePx + minimumSecondSizePx <= availableSizePx;
    return {
        containerAxisSizePx, availableSizePx, minimumFirstSizePx, minimumSecondSizePx, hasMeasuredMinimums, minimumsFit,
        minRatio: minimumsFit ? minimumFirstSizePx / availableSizePx : 0.2,
        maxRatio: minimumsFit ? 1 - minimumSecondSizePx / availableSizePx : 0.8,
    };
}

function resolveSplitRatio(ratio: number, bounds: Readonly<{ minRatio: number; maxRatio: number }>): number {
    return roundRatio(Math.min(bounds.maxRatio, Math.max(bounds.minRatio, ratio)));
}

const LEAF_FLEX_STYLE = Object.freeze({ flex: 1, minWidth: 0, minHeight: 0 });
const NOOP = () => {};

const hostRootStyle = {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    position: 'relative',
} as const;

const leafContentContainerStyle = {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    position: 'relative',
} as const;

function SplitCanvasHostInner<TLeafPayload>(props: Readonly<{
    state: SplitCanvasState<TLeafPayload>;
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
    renderLeafLabel?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => string;
    getLeafMinimumSizePx?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize;
    onRequestSplitLeaf?: (input: Readonly<{
        leafId: string;
        direction: SplitCanvasDirection;
        availableSizePx?: number;
        minimumExistingSizePx?: number;
    }>) => void;
    onFocusedSplitRightMeasurement?: (leafId: string | null, measurement: SplitMeasurement | null) => void;
    entityDrop?: SplitCanvasEntityDrop;
    keyboardEnabled?: boolean;
    controlsRef?: React.MutableRefObject<SplitCanvasHostControls | null>;
    /**
     * `framed` (default): each pane is a card with its own maximize/close controls and a focus ring.
     * `flat`: the panes carry no chrome of their own — the consumer shows focus and pane actions
     * elsewhere (the workspace: the raised tab and the tab menu); only a keyboard focus change still
     * rings the pane.
     */
    chrome?: 'framed' | 'flat';
    /** Inset consumers use the same gutter for rendered dividers, pane rectangles and admission. */
    gutterSizePx?: number;
}> & SplitCanvasContentProps<TLeafPayload>) {
    const dividerSizePx = React.useMemo<DividerSizes>(() => props.gutterSizePx === undefined
        ? SPLIT_CANVAS_DIVIDER_SIZE_PX : { row: props.gutterSizePx, column: props.gutterSizePx }, [props.gutterSizePx]);
    const keyboardEnabled = props.keyboardEnabled ?? true;
    const leavesById = React.useMemo(() => {
        const map = new Map<string, SplitCanvasLeafNode<TLeafPayload>>();
        const visit = (node: SplitCanvasNode<TLeafPayload> | null): void => {
            if (!node) return;
            if (node.kind === 'leaf') {
                map.set(node.id, node);
                return;
            }
            visit(node.first);
            visit(node.second);
        };
        visit(props.state.root);
        return map;
    }, [props.state.root]);
    const leafCount = leavesById.size;
    const hasMultipleLeaves = leafCount > 1;
    const [leafSizesRef] = React.useState<{ current: Map<string, MinimumSize> }>(() => ({ current: new Map() }));
    const hostSizeRef = React.useRef<MinimumSize | null>(null);
    const [hostSize, setHostSize] = React.useState<MinimumSize | null>(null);
    const [contentSlots, setContentSlots] = React.useState<Readonly<Record<string, Readonly<{ x: number; y: number }>>>>({});
    React.useEffect(() => {
        setContentSlots(current => {
            const keys = Object.keys(current);
            if (keys.length === 0) return current;
            const removed = keys.filter(leafId => !leavesById.has(leafId));
            if (removed.length === 0) return current;
            const next = { ...current };
            for (const leafId of removed) delete next[leafId];
            return next;
        });
    }, [leavesById]);
    const handleContentSlotLayout = React.useCallback((leafId: string, { x, y }: Readonly<{ x: number; y: number }>) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        setContentSlots(current => current[leafId]?.x === x && current[leafId]?.y === y ? current : { ...current, [leafId]: { x, y } });
    }, []);
    const renderLeaf = props.retainedLeafContents === undefined ? props.renderLeaf : props.renderLeafHeader;
    // Members hold the newest dispatch through this stable handle, so a parent's new callback does not redraw every retained tab.
    const dispatch = useEventCallback(props.dispatch);
    // A retained member gets its layer once it is first presented and keeps it while it stays listed, so restoring
    // many tabs mounts layers for the visited ones only (a never-presented layer would render nothing anyway).
    // Each stands with its pane, in the order the pane first showed them.
    const [presentedMembers] = React.useState(() => ({ current: new Map<string, string>() }));
    const [liveRatios, setLiveRatios] = React.useState<Readonly<Record<string, number>>>({});
    const publishLiveRatio = React.useCallback((splitId: string, ratio: number | null) => {
        setLiveRatios(current => {
            if (ratio === null) {
                if (!(splitId in current)) return current;
                const next = { ...current };
                delete next[splitId];
                return next;
            }
            return current[splitId] === ratio ? current : { ...current, [splitId]: ratio };
        });
    }, []);
    const [resizeHandlers] = React.useState(() => ({ current: new Map<string, (ratio: number) => boolean>() }));
    const registerResize = React.useCallback((splitId: string, resize: (ratio: number) => boolean) => {
        resizeHandlers.current.set(splitId, resize);
        return () => { if (resizeHandlers.current.get(splitId) === resize) resizeHandlers.current.delete(splitId); };
    }, []);
    const subtreeMinimums = React.useMemo(
        () => (props.state.root && props.getLeafMinimumSizePx
            ? computeSubtreeMinimumSizes(props.state.root, props.getLeafMinimumSizePx, dividerSizePx)
            : null),
        [dividerSizePx, props.getLeafMinimumSizePx, props.state.root],
    );
    const normalLeafRects = React.useMemo(() => {
        if (!props.state.root || !hostSize) return null;
        return collectSplitCanvasLeafRects(props.state.root, { x: 0, y: 0, ...hostSize }, {
            dividerSizePx,
            resolveRatio: (node, nodeSize) => resolveSplitRatio(node.ratio, splitNodeSizing(node, nodeSize, props.getLeafMinimumSizePx, dividerSizePx, subtreeMinimums)),
        });
    }, [dividerSizePx, hostSize, props.getLeafMinimumSizePx, props.state.root, subtreeMinimums]);
    const normalLeafRectsById = React.useMemo(
        () => (normalLeafRects ? new Map(normalLeafRects.map((rect) => [rect.leafId, rect])) : null),
        [normalLeafRects],
    );
    const readSplitMeasurement = React.useCallback((leafId: string, direction: SplitCanvasDirection) => {
        if (!props.getLeafMinimumSizePx) return null;
        let size: MinimumSize | undefined = leafSizesRef.current.get(leafId);
        const liveHostSize = hostSizeRef.current;
        if (liveHostSize) {
            // Admission uses the current normal tree, including immediately after maximize or a split.
            if (normalLeafRectsById && hostSize && liveHostSize.width === hostSize.width && liveHostSize.height === hostSize.height) {
                size = normalLeafRectsById.get(leafId);
            } else {
                size = collectSplitCanvasLeafRects(props.state.root, { x: 0, y: 0, ...liveHostSize }, {
                    dividerSizePx,
                    resolveRatio: (node, nodeSize) => resolveSplitRatio(node.ratio, splitNodeSizing(node, nodeSize, props.getLeafMinimumSizePx, dividerSizePx, subtreeMinimums)),
                }).find((rect) => rect.leafId === leafId);
            }
        } else if (props.state.maximizedLeafId) {
            return null;
        }
        const leaf = leavesById.get(leafId);
        if (!size || !leaf) return null;
        const axis = direction === 'left' || direction === 'right' ? 'row' : 'column';
        const extent = axis === 'row' ? size.width : size.height;
        const minimum = subtreeMinimums?.get(leaf) ?? props.getLeafMinimumSizePx(leaf);
        const minimumExistingSizePx = axis === 'row' ? minimum.width : minimum.height;
        const availableSizePx = extent - dividerSizePx[axis];
        if (!Number.isFinite(availableSizePx) || availableSizePx <= 0
            || !Number.isFinite(minimumExistingSizePx) || minimumExistingSizePx < 0) return null;
        return { availableSizePx, minimumExistingSizePx };
    }, [dividerSizePx, hostSize, leavesById, normalLeafRectsById, props.getLeafMinimumSizePx, props.state.maximizedLeafId, props.state.root, subtreeMinimums]);
    React.useLayoutEffect(() => {
        if (!props.controlsRef) return;
        const controls: SplitCanvasHostControls = {
            readSplitMeasurement,
            resizeSplit: (splitId, ratio) => resizeHandlers.current.get(splitId)?.(ratio) ?? false,
        };
        props.controlsRef.current = controls;
        return () => { if (props.controlsRef?.current === controls) props.controlsRef.current = null; };
    }, [props.controlsRef, readSplitMeasurement]);
    const { focusedLeafId } = props.state;
    const { onFocusedSplitRightMeasurement } = props;
    React.useLayoutEffect(() => {
        onFocusedSplitRightMeasurement?.(focusedLeafId, focusedLeafId ? readSplitMeasurement(focusedLeafId, 'right') : null);
    }, [focusedLeafId, onFocusedSplitRightMeasurement, readSplitMeasurement]);

    const handleSplitRequest = React.useCallback((leafId: string, direction: SplitCanvasDirection) => {
        const measurement = readSplitMeasurement(leafId, direction);
        props.onRequestSplitLeaf?.({ leafId, direction, ...(measurement ?? {}) });
    }, [props.onRequestSplitLeaf, readSplitMeasurement]);

    // An edge is offered only where the pane can really split: the pane keeps its minimum and the
    // new pane gets one too (every pane here sizes by the same leaf minimum). Below that the whole
    // pane is the centre (lab C2s "Too narrow to split").
    const isSplitOffered = React.useCallback((leafId: string, direction: SplitCanvasDirection) => {
        const leaf = leavesById.get(leafId);
        if (!leaf) return false;
        if (!props.getLeafMinimumSizePx) return true;
        const measurement = readSplitMeasurement(leafId, direction);
        if (!measurement) return false;
        const minimum = props.getLeafMinimumSizePx(leaf);
        const minimumNewSizePx = direction === 'left' || direction === 'right' ? minimum.width : minimum.height;
        return measurement.minimumExistingSizePx + minimumNewSizePx <= measurement.availableSizePx;
    }, [leavesById, props.getLeafMinimumSizePx, readSplitMeasurement]);
    const splitCanvasDnD = useSplitCanvasDnD({
        entityDrop: props.entityDrop,
        isLeafCurrent: leafId => leavesById.has(leafId)
            && (!props.state.maximizedLeafId || props.state.maximizedLeafId === leafId),
        readSplitMeasurement,
        isSplitOffered,
    });
    const hostDropRef = useEntityDropDomBinding(props.entityDrop?.runtime);

    const handleLeafLayout = React.useCallback((leafId: string, event: LayoutChangeEvent) => {
        splitCanvasDnD.onLeafLayout(leafId, event);
        const width = event?.nativeEvent?.layout?.width;
        const height = event?.nativeEvent?.layout?.height;
        if (typeof width === 'number' && Number.isFinite(width) && width > 0
            && typeof height === 'number' && Number.isFinite(height) && height > 0) {
            leafSizesRef.current.set(leafId, { width, height });
        } else {
            leafSizesRef.current.delete(leafId);
        }
    }, [splitCanvasDnD.onLeafLayout]);

    const handleHostLayout = React.useCallback((event: LayoutChangeEvent) => {
        splitCanvasDnD.onHostLayout(event);
        const { width, height } = event.nativeEvent.layout;
        hostSizeRef.current = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
            ? { width, height } : null;
        const size = hostSizeRef.current;
        setHostSize(current => current?.width === size?.width && current?.height === size?.height ? current : size);
    }, [splitCanvasDnD.onHostLayout]);

    const registerLeafHost = React.useCallback((leafId: string, host: SplitCanvasLeafHostRef | null) => {
        splitCanvasDnD.registerLeafHost(leafId, host);
        if (!host) leafSizesRef.current.delete(leafId);
    }, [splitCanvasDnD.registerLeafHost]);

    // Edge contact follows the existing split topology, independent of pane size and live ratios.
    const leafEdges = React.useMemo(() => {
        const edges = new Map<string, LeafEdges>();
        function visit(node: SplitCanvasNode<TLeafPayload>, at: LeafEdges): void {
            if (node.kind === 'leaf') {
                edges.set(node.id, at);
                return;
            }
            const stacked = node.axis === 'column';
            visit(node.first, { ...at, right: stacked && at.right, bottom: !stacked && at.bottom });
            visit(node.second, { ...at, left: stacked && at.left, top: !stacked && at.top });
        }
        if (props.state.root) visit(props.state.root, ALL_EDGES);
        return edges;
    }, [props.state.root]);

    const renderLeafNode = React.useCallback((node: SplitCanvasLeafNode<TLeafPayload>): React.ReactNode => {
            const isFocused = props.state.focusedLeafId === node.id;
            const isMaximized = props.state.maximizedLeafId === node.id;
            const edges = leafEdges.get(node.id);
            return (
                <SplitCanvasLeafRenderer
                    key={node.id}
                    leaf={node}
                    isFocused={isFocused}
                    isMaximized={isMaximized}
                    touchesLeftEdge={isMaximized || edges?.left === true}
                    touchesRightEdge={isMaximized || edges?.right === true}
                    hasMultipleLeaves={hasMultipleLeaves}
                    flatChrome={props.chrome === 'flat'}
                    dispatch={dispatch}
                    renderLeaf={renderLeaf}
                    retainedContent={props.retainedLeafContents !== undefined}
                    onContentSlotLayout={handleContentSlotLayout}
                    renderLeafLabel={props.renderLeafLabel}
                    onLeafLayout={handleLeafLayout}
                    registerLeafHost={registerLeafHost}
                    onRequestSplit={handleSplitRequest}
                />
            );
    }, [
        hasMultipleLeaves, leafEdges, props.chrome, dispatch,
        renderLeaf, props.retainedLeafContents, props.renderLeafLabel, props.state.focusedLeafId, props.state.maximizedLeafId,
        handleLeafLayout, registerLeafHost, handleSplitRequest, handleContentSlotLayout,
    ]);

    const renderNode = React.useCallback((node: SplitCanvasNode<TLeafPayload>): React.ReactNode => {
        if (node.kind === 'leaf') return <View style={LEAF_FLEX_STYLE} />;
        return (
            <SplitNodeRenderer
                key={node.id}
                node={node}
                maximizedLeafId={props.state.maximizedLeafId}
                dispatch={dispatch}
                renderNode={renderNode}
                getLeafMinimumSizePx={props.getLeafMinimumSizePx}
                subtreeMinimums={subtreeMinimums}
                registerResize={registerResize}
                publishLiveRatio={publishLiveRatio}
                dividerSizePx={dividerSizePx}
            />
        );
    }, [
        dispatch,
        props.getLeafMinimumSizePx,
        props.state.maximizedLeafId,
        registerResize,
        publishLiveRatio,
        dividerSizePx,
        subtreeMinimums,
    ]);

    const hasLiveRatios = Object.keys(liveRatios).length > 0;
    const leafRects = React.useMemo(() => {
        if (!props.state.root) return [];
        if (!hasLiveRatios && normalLeafRects) return normalLeafRects;
        return collectSplitCanvasLeafRects(props.state.root, { x: 0, y: 0, width: hostSize?.width ?? 0, height: hostSize?.height ?? 0 }, {
            dividerSizePx,
            resolveRatio: (node, size) => resolveSplitRatio(liveRatios[node.id] ?? node.ratio, splitNodeSizing(node, size, props.getLeafMinimumSizePx, dividerSizePx, subtreeMinimums)),
        });
    }, [dividerSizePx, hasLiveRatios, hostSize?.height, hostSize?.width, liveRatios, normalLeafRects, props.getLeafMinimumSizePx, props.state.root, subtreeMinimums]);
    useSplitCanvasKeyboard({
        enabled: keyboardEnabled,
        state: props.state,
        geometry: hostSize ? { rects: leafRects, dividerSizePx } : undefined,
        dispatch: props.dispatch,
        onSplit: props.onRequestSplitLeaf ? handleSplitRequest : undefined,
    });

    const leafRectsById = React.useMemo(() => new Map(leafRects.map((rect) => [rect.leafId, rect])), [leafRects]);

    if (!props.state.root) return null;
    if (props.retainedLeafContents && presentedMembers.current.size > 0) {
        const listed = new Set(props.retainedLeafContents.map(member => member.id));
        for (const id of presentedMembers.current.keys()) if (!listed.has(id)) presentedMembers.current.delete(id);
    }
    const isMemberVisible = (member: SplitCanvasRetainedLeafContent) => Boolean(contentSlots[member.leafId]) && member.isActive
        && (!props.state.maximizedLeafId || props.state.maximizedLeafId === member.leafId);
    for (const member of props.retainedLeafContents ?? []) {
        const paneBefore = presentedMembers.current.get(member.id);
        if (paneBefore === member.leafId || (paneBefore === undefined && !isMemberVisible(member))) continue;
        presentedMembers.current.delete(member.id);
        presentedMembers.current.set(member.id, member.leafId);
    }
    // Pane by pane for the Tab key and screen readers. Inside a pane the tab order stays out of the page: a browser
    // loads a frame again when its element moves, so dragging a tab must not move the layers.
    const paneOrder = [...new Set(props.retainedLeafContents?.map(member => member.leafId))];
    const layerOrder = [...presentedMembers.current.keys()];
    const retainedLayers = props.retainedLeafContents?.filter(member => presentedMembers.current.has(member.id)).sort((left, right) =>
        paneOrder.indexOf(left.leafId) - paneOrder.indexOf(right.leafId) || layerOrder.indexOf(left.id) - layerOrder.indexOf(right.id));

    return (
        <SplitCanvasInputModalityProvider enabled={keyboardEnabled}><View
            ref={hostDropRef}
            testID="split-canvas-host"
            onLayout={handleHostLayout}
            style={hostRootStyle}
        >
            {renderNode(props.state.root)}
            <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
                {leafRects.map(rect => {
                    const leaf = leavesById.get(rect.leafId);
                    if (!leaf) return null;
                    const visible = !props.state.maximizedLeafId || props.state.maximizedLeafId === leaf.id;
                    const maximized = props.state.maximizedLeafId === leaf.id;
                    return <View key={leaf.id} pointerEvents={visible ? 'auto' : 'none'} style={maximized
                        ? leafLayerFrame(HOST_ORIGIN_RECT, ALL_EDGES)
                        : leafLayerFrame(rect, leafEdges.get(leaf.id) ?? ALL_EDGES)}>
                        <RetainedPanelSurface isActive={visible} mode="flow" suspendWhenHidden>{renderLeafNode(leaf)}</RetainedPanelSurface>
                    </View>;
                })}
                {retainedLayers?.map(member => {
                    const rect = leafRectsById.get(member.leafId);
                    if (!rect) return null;
                    const maximized = props.state.maximizedLeafId === member.leafId;
                    const edges = leafEdges.get(member.leafId);
                    const slot = contentSlots[member.leafId];
                    const visible = isMemberVisible(member);
                    // A hidden member's body is `display: none`, so its frame is unobservable: it keeps one
                    // resting frame and redraws only when it becomes visible (and on its own tab's changes).
                    const frameRect = !visible ? HOST_ORIGIN_RECT : maximized ? HOST_ORIGIN_RECT : rect;
                    const frameEdges = !visible || maximized ? ALL_EDGES : edges ?? ALL_EDGES;
                    // The measured slot captures the header inset; the shared frame has no content padding.
                    return <SplitCanvasRetainedMemberLayer key={member.id} member={member}
                        x={frameRect.x} y={frameRect.y} width={frameRect.width} height={frameRect.height}
                        edgeRight={frameEdges.right} edgeBottom={frameEdges.bottom}
                        insetX={visible ? slot?.x ?? 0 : 0} insetY={visible ? slot?.y ?? 0 : 0}
                        visible={visible}
                        isFocused={visible && props.state.focusedLeafId === member.leafId}
                        touchesLeftEdge={maximized || edges?.left === true}
                        touchesRightEdge={maximized || edges?.right === true}
                        dispatch={dispatch} />;
                })}
                {props.entityDrop ? leafRects.map(rect => {
                    if (props.state.maximizedLeafId && props.state.maximizedLeafId !== rect.leafId) return null;
                    const maximized = props.state.maximizedLeafId === rect.leafId;
                    return <View key={`drop:${rect.leafId}`} pointerEvents="none" style={maximized
                        ? leafLayerFrame(HOST_ORIGIN_RECT, ALL_EDGES)
                        : leafLayerFrame(rect, leafEdges.get(rect.leafId) ?? ALL_EDGES)}>
                        <SplitCanvasEntityDropFeedback entityDrop={props.entityDrop!}
                            leafId={rect.leafId} isSplitOffered={isSplitOffered} />
                    </View>;
                }) : null}
            </View>
        </View></SplitCanvasInputModalityProvider>
    );
}

export const SplitCanvasHost = React.memo(SplitCanvasHostInner) as typeof SplitCanvasHostInner;

/**
 * One retained member's frame, memoized on the member object and its measured frame: a write to another tab
 * leaves this member's layer and panel surface untouched (the host's retained list scales with open tabs).
 */
function SplitCanvasRetainedMemberLayerInner<TLeafPayload>(props: Readonly<{
    member: SplitCanvasRetainedLeafContent;
    x: number;
    y: number;
    width: number;
    height: number;
    edgeRight: boolean;
    edgeBottom: boolean;
    insetX: number;
    insetY: number;
    visible: boolean;
    isFocused: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
}>) {
    const { member } = props;
    return <View testID={`split-canvas-retained-content-${member.id}`}
        pointerEvents={props.visible ? 'auto' : 'none'} style={[
            leafLayerFrame({ x: props.x, y: props.y, width: props.width, height: props.height },
                { ...ALL_EDGES, right: props.edgeRight, bottom: props.edgeBottom }, { x: props.insetX, y: props.insetY }),
            { overflow: 'hidden' },
        ]}>
        <RetainedPanelSurface isActive={props.visible} mode="flow" suspendWhenHidden={!member.staysConnected}>
            <SplitCanvasRetainedMemberRenderer id={member.id} leafId={member.leafId}
                isFocused={props.isFocused} isVisible={props.visible}
                touchesLeftEdge={props.touchesLeftEdge} touchesRightEdge={props.touchesRightEdge}
                render={member.render} dispatch={props.dispatch} />
        </RetainedPanelSurface>
    </View>;
}
const SplitCanvasRetainedMemberLayer = React.memo(SplitCanvasRetainedMemberLayerInner) as typeof SplitCanvasRetainedMemberLayerInner;

function SplitCanvasRetainedMemberRendererInner<TLeafPayload>(props: Readonly<{
    id: string;
    leafId: string;
    isFocused: boolean;
    isVisible: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
    render: SplitCanvasRetainedLeafContent['render'];
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
}>) {
    const focus = React.useCallback(() => {
        if (props.isVisible) props.dispatch({ type: 'focusLeaf', leafId: props.leafId });
    }, [props.dispatch, props.isVisible, props.leafId]);
    return <SplitCanvasLeafFrame leafId={`member:${props.id}`} isFocused={props.isFocused} isMaximized={false}
        quietChrome showControls={false} showFocusRing={false} onFocus={focus}
        onClose={NOOP} onToggleMaximize={NOOP}>
        {props.render({ leafId: props.leafId, isFocused: props.isFocused, isVisible: props.isVisible,
            touchesLeftEdge: props.touchesLeftEdge, touchesRightEdge: props.touchesRightEdge })}
    </SplitCanvasLeafFrame>;
}
const SplitCanvasRetainedMemberRenderer = React.memo(SplitCanvasRetainedMemberRendererInner) as typeof SplitCanvasRetainedMemberRendererInner;

function SplitCanvasLeafRendererInner<TLeafPayload>(props: Readonly<{
    leaf: SplitCanvasLeafNode<TLeafPayload>;
    isFocused: boolean;
    isMaximized: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
    hasMultipleLeaves: boolean;
    flatChrome: boolean;
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
    renderLeaf: RenderLeaf<TLeafPayload>;
    renderLeafLabel?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => string;
    retainedContent: boolean;
    onContentSlotLayout: (leafId: string, offset: Readonly<{ x: number; y: number }>) => void;
    onLeafLayout: (leafId: string, event: LayoutChangeEvent) => void;
    registerLeafHost: (leafId: string, host: SplitCanvasLeafHostRef | null) => void;
    onRequestSplit: (leafId: string, direction: SplitCanvasDirection) => void;
}>) {
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        props.onLeafLayout(props.leaf.id, event);
    }, [props.leaf.id, props.onLeafLayout]);

    const contentSlotRef = React.useCallback((slot: unknown) => {
        // A hidden desktop webview can lay out the slot before it delivers onLayout.
        if (typeof HTMLElement === 'undefined' || !(slot instanceof HTMLElement) || !slot.ownerDocument.hidden) return;
        if (slot.offsetParent !== slot.parentElement || slot.offsetWidth === 0 || slot.offsetHeight === 0) return;
        props.onContentSlotLayout(props.leaf.id, { x: slot.offsetLeft, y: slot.offsetTop });
    }, [props.leaf.id, props.onContentSlotLayout]);

    const handleHostRefChange = React.useCallback((host: SplitCanvasLeafHostRef | null) => {
        props.registerLeafHost(props.leaf.id, host);
    }, [props.leaf.id, props.registerLeafHost]);

    const handleFocus = React.useCallback(() => {
        props.dispatch({ type: 'focusLeaf', leafId: props.leaf.id });
    }, [props.dispatch, props.leaf.id]);

    const requestSplit = React.useCallback((direction: SplitCanvasDirection) => {
        props.onRequestSplit(props.leaf.id, direction);
    }, [props.onRequestSplit, props.leaf.id]);

    const handleClose = React.useCallback(() => {
        props.dispatch({ type: 'closeLeaf', leafId: props.leaf.id });
    }, [props.dispatch, props.leaf.id]);

    const handleToggleMaximize = React.useCallback(() => {
        props.dispatch({ type: 'toggleMaximizeLeaf', leafId: props.leaf.id });
    }, [props.dispatch, props.leaf.id]);
    const handleContentSlotLayoutEvent = React.useCallback((event: LayoutChangeEvent) => {
        props.onContentSlotLayout(props.leaf.id, event.nativeEvent.layout);
    }, [props.leaf.id, props.onContentSlotLayout]);
    const content = props.renderLeaf({ leaf: props.leaf, isFocused: props.isFocused, isMaximized: props.isMaximized,
        touchesLeftEdge: props.touchesLeftEdge, touchesRightEdge: props.touchesRightEdge, requestSplit });

    return (
        <SplitCanvasLeafFrame
            leafId={props.leaf.id}
            accessibilityLabel={props.renderLeafLabel?.(props.leaf)}
            isFocused={props.isFocused}
            isMaximized={props.isMaximized}
            quietChrome={props.flatChrome || !props.hasMultipleLeaves}
            showControls={!props.flatChrome && props.hasMultipleLeaves && (props.isFocused || props.isMaximized)}
            showFocusRing={props.hasMultipleLeaves && props.isFocused}
            focusRingKeyboardOnly={props.flatChrome}
            onLayout={handleLayout}
            onHostRefChange={handleHostRefChange}
            onFocus={handleFocus}
            onClose={handleClose}
            onToggleMaximize={handleToggleMaximize}
        >
            <View style={leafContentContainerStyle}>
                {props.retainedContent ? <View style={{ flexShrink: 0 }}>{content}</View> : content}
                {props.retainedContent ? <View ref={contentSlotRef} pointerEvents="none" testID={`split-canvas-content-slot-${props.leaf.id}`}
                    style={{ flex: 1, minWidth: 0, minHeight: 0 }}
                    onLayout={handleContentSlotLayoutEvent} /> : null}
            </View>
        </SplitCanvasLeafFrame>
    );
}

/** One pane's zone: the admitted place under the carry, if any. Refused places light nothing. */
const SplitCanvasEntityDropFeedback = React.memo(function SplitCanvasEntityDropFeedback(props: Readonly<{
    entityDrop: SplitCanvasEntityDrop;
    leafId: string;
    isSplitOffered: (leafId: string, direction: SplitCanvasDirection) => boolean;
}>) {
    const { runtime, id } = props.entityDrop;
    const targetIds = React.useMemo(() => ({
        center: splitCanvasEntityTargetId(id, props.leafId, 'center'),
        left: splitCanvasEntityTargetId(id, props.leafId, 'left'),
        right: splitCanvasEntityTargetId(id, props.leafId, 'right'),
        up: splitCanvasEntityTargetId(id, props.leafId, 'up'),
        down: splitCanvasEntityTargetId(id, props.leafId, 'down'),
    }), [id, props.leafId]);
    // Single primitive subscription per pane (5x fewer runtime listeners than 5 per-zone hooks).
    const readPlacement = React.useCallback((): SplitCanvasDropTarget['placement'] | null => {
        const snapshot = runtime.getSnapshot();
        if (snapshot.admission?.status !== 'allowed' || (snapshot.phase !== 'carrying' && snapshot.phase !== 'pending')) return null;
        const targetId = snapshot.targetId;
        if (targetId === targetIds.center) return 'center';
        if (targetId === targetIds.left) return 'left';
        if (targetId === targetIds.right) return 'right';
        if (targetId === targetIds.up) return 'up';
        if (targetId === targetIds.down) return 'down';
        return null;
    }, [runtime, targetIds]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (runtime.subscribeTarget) {
            const unsubs = [
                runtime.subscribeTarget(targetIds.center, listener),
                runtime.subscribeTarget(targetIds.left, listener),
                runtime.subscribeTarget(targetIds.right, listener),
                runtime.subscribeTarget(targetIds.up, listener),
                runtime.subscribeTarget(targetIds.down, listener),
            ];
            return () => { for (const unsub of unsubs) unsub(); };
        }
        return (runtime.subscribeSnapshot ?? runtime.subscribe)(listener);
    }, [runtime, targetIds]);
    const placement = React.useSyncExternalStore(subscribe, readPlacement, () => null);
    const target = React.useMemo(
        () => (placement ? { leafId: props.leafId, placement } : null),
        [placement, props.leafId],
    );
    // Read when the verdict enters center, not per pointer frame.
    const edgeMarks = React.useMemo(() => (
        placement === 'center'
            ? SPLIT_CANVAS_EDGE_DIRECTIONS.filter(direction => props.isSplitOffered(props.leafId, direction))
            : undefined
    ), [placement, props.isSplitOffered, props.leafId]);
    if (!target) return null;
    return <SplitCanvasDropOverlay target={target} edgeMarks={edgeMarks} />;
});
const SPLIT_CANVAS_EDGE_DIRECTIONS: readonly SplitCanvasDirection[] = ['left', 'right', 'up', 'down'];

const SplitCanvasLeafRenderer = React.memo(
    SplitCanvasLeafRendererInner,
) as typeof SplitCanvasLeafRendererInner;

const SplitCanvasRetainedBranch = React.memo(<TLeafPayload,>(props: Readonly<{
    node: SplitCanvasNode<TLeafPayload>;
    isActive: boolean;
    mode: 'flow';
    testID: string;
    containerStyle: Readonly<{
        flex: number;
        minWidth: 0;
        minHeight: 0;
    }>;
    renderNode: (node: SplitCanvasNode<TLeafPayload>) => React.ReactNode;
}>) => {
    const lastRenderedNodeRef = React.useRef(props.node);
    const lastRendererRef = React.useRef(props.renderNode);
    const renderedSubtreeRef = React.useRef<React.ReactNode>(props.renderNode(props.node));

    if (props.isActive || lastRenderedNodeRef.current !== props.node || lastRendererRef.current !== props.renderNode) {
        renderedSubtreeRef.current = props.renderNode(props.node);
        lastRenderedNodeRef.current = props.node;
        lastRendererRef.current = props.renderNode;
    }

    return (
        <View testID={props.testID} style={props.isActive ? props.containerStyle : [props.containerStyle, { display: 'none' }]}>
            <RetainedPanelSurface isActive={props.isActive} mode={props.mode} suspendWhenHidden>
                {renderedSubtreeRef.current}
            </RetainedPanelSurface>
        </View>
    );
}) as <TLeafPayload>(props: Readonly<{
    node: SplitCanvasNode<TLeafPayload>;
    isActive: boolean;
    mode: 'flow';
    testID: string;
    containerStyle: Readonly<{
        flex: number;
        minWidth: 0;
        minHeight: 0;
    }>;
    renderNode: (node: SplitCanvasNode<TLeafPayload>) => React.ReactNode;
}>) => React.ReactElement;

const SplitNodeRenderer = React.memo(function SplitNodeRendererInner<TLeafPayload>(props: Readonly<{
    node: Extract<SplitCanvasNode<TLeafPayload>, { kind: 'split' }>;
    maximizedLeafId: string | null;
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
    renderNode: (node: SplitCanvasNode<TLeafPayload>) => React.ReactNode;
    getLeafMinimumSizePx?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize;
    subtreeMinimums?: ReadonlyMap<object, MinimumSize> | null;
    registerResize: (splitId: string, resize: (ratio: number) => boolean) => () => void;
    publishLiveRatio: (splitId: string, ratio: number | null) => void;
    dividerSizePx: DividerSizes;
}>) {
    const [containerSize, setContainerSize] = React.useState({ width: 0, height: 0 });
    const [dragRatio, setDragRatio] = React.useState<number | null>(null);
    const firstVisible = !props.maximizedLeafId || splitCanvasSubtreeContainsLeaf(props.node.first, props.maximizedLeafId);
    const secondVisible = !props.maximizedLeafId || splitCanvasSubtreeContainsLeaf(props.node.second, props.maximizedLeafId);
    const {
        containerAxisSizePx, availableSizePx, minimumFirstSizePx, minimumSecondSizePx, hasMeasuredMinimums, minimumsFit, minRatio, maxRatio,
    } = splitNodeSizing(props.node, containerSize, props.getLeafMinimumSizePx, props.dividerSizePx, props.subtreeMinimums);
    const canResize = !hasMeasuredMinimums || minimumsFit;
    const previewRatio = canResize ? dragRatio : null;
    const effectiveRatio = resolveSplitRatio(previewRatio ?? props.node.ratio, { minRatio, maxRatio });
    const inverseRatio = roundRatio(1 - effectiveRatio);
    React.useLayoutEffect(() => {
        props.publishLiveRatio(props.node.id, previewRatio === null ? null : effectiveRatio);
        return () => props.publishLiveRatio(props.node.id, null);
    }, [previewRatio, effectiveRatio, props.node.id, props.publishLiveRatio]);

    const handleLayout = React.useCallback((event: any) => {
        const width = event?.nativeEvent?.layout?.width;
        const height = event?.nativeEvent?.layout?.height;
        const nextWidth = typeof width === 'number' ? width : 0;
        const nextHeight = typeof height === 'number' ? height : 0;
        setContainerSize((current) => {
            if (current.width === nextWidth && current.height === nextHeight) {
                return current;
            }
            return {
                width: nextWidth,
                height: nextHeight,
            };
        });
    }, []);

    const handleDragRatio = React.useCallback((ratio: number | null) => {
        // The shared resize owner already publishes once per animation frame.
        setDragRatio(current => current === ratio ? current : ratio);
    }, []);

    const handleCommitRatio = React.useCallback((ratio: number) => {
        setDragRatio(null);
        if (!canResize) return;
        props.dispatch({
            type: 'setSplitRatio',
            splitId: props.node.id,
            ratio,
            ...(hasMeasuredMinimums ? { availableSizePx, minimumFirstSizePx, minimumSecondSizePx } : {}),
        });
    }, [availableSizePx, canResize, hasMeasuredMinimums, minimumFirstSizePx, minimumSecondSizePx, props.dispatch, props.node.id]);
    React.useLayoutEffect(() => props.registerResize(props.node.id, (ratio) => {
        if (props.maximizedLeafId || !minimumsFit) return false;
        handleCommitRatio(ratio);
        return true;
    }), [handleCommitRatio, minimumsFit, props.maximizedLeafId, props.node.id, props.registerResize]);


    const firstContainerStyle = React.useMemo(() => ({ flex: effectiveRatio, minWidth: 0 as const, minHeight: 0 as const }), [effectiveRatio]);
    const secondContainerStyle = React.useMemo(() => ({ flex: inverseRatio, minWidth: 0 as const, minHeight: 0 as const }), [inverseRatio]);

    return (
        <View
            testID={`split-canvas-split-${props.node.id}`}
            onLayout={handleLayout}
            style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
                flexDirection: resolveFlexDirection(props.node.axis),
            }}
        >
            <SplitCanvasRetainedBranch
                node={props.node.first}
                isActive={firstVisible}
                mode="flow"
                testID={`split-canvas-pane-first-${props.node.id}`}
                containerStyle={firstContainerStyle}
                renderNode={props.renderNode}
            />

            {firstVisible && secondVisible ? (
                <SplitCanvasDivider
                    gutterSizePx={props.dividerSizePx[props.node.axis]}
                    splitId={props.node.id}
                    axis={props.node.axis}
                    containerSizePx={containerAxisSizePx}
                    ratio={effectiveRatio}
                    minRatio={minRatio}
                    maxRatio={maxRatio}
                    onDragRatio={canResize ? handleDragRatio : undefined}
                    onCommitRatio={handleCommitRatio}
                />
            ) : null}

            <SplitCanvasRetainedBranch
                node={props.node.second}
                isActive={secondVisible}
                mode="flow"
                testID={`split-canvas-pane-second-${props.node.id}`}
                containerStyle={secondContainerStyle}
                renderNode={props.renderNode}
            />
        </View>
    );
}) as <TLeafPayload>(props: Readonly<{
    node: Extract<SplitCanvasNode<TLeafPayload>, { kind: 'split' }>;
    maximizedLeafId: string | null;
    dispatch: (action: SplitCanvasAction<TLeafPayload>) => void;
    renderNode: (node: SplitCanvasNode<TLeafPayload>) => React.ReactNode;
    getLeafMinimumSizePx?: (leaf: SplitCanvasLeafNode<TLeafPayload>) => MinimumSize;
    subtreeMinimums?: ReadonlyMap<object, MinimumSize> | null;
    registerResize: (splitId: string, resize: (ratio: number) => boolean) => () => void;
    publishLiveRatio: (splitId: string, ratio: number | null) => void;
    dividerSizePx: DividerSizes;
}>) => React.ReactElement;
