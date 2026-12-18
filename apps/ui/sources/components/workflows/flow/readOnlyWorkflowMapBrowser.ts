/// <reference lib="dom" />

import { createElement, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
    buildHappierWorkMap,
    formatHappierWorkMapNodeName,
    HAPPIER_VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX,
    HappierWorkMapView,
    resolveHappierWorkflowMapNodePresentation,
    resolveHappierWorkMapNodePosition,
    resolveHappierWorkTheme,
    type HappierWorkMapNodeDeclaration,
    type HappierWorkMapPlaced,
} from '@happier-dev/plugin-ui/presentation';

import { readPublicViewerTheme } from '../../artifacts/publicViewerTheme';

export type BrowserMapNode = HappierWorkMapNodeDeclaration & Readonly<{ kind: string }>;
type PlacedMapNode<TNode extends BrowserMapNode> = HappierWorkMapPlaced<TNode>;
const MAP_LABELS = { or: () => 'or', allLanesFinish: (count: number) => `All ${count} lanes finish`, afterTheRun: () => 'After the run' };

function presentNode(node: HappierWorkMapPlaced<BrowserMapNode>) {
    return resolveHappierWorkflowMapNodePresentation(node, MAP_LABELS);
}

/** The read-only map. A reader that opens steps supplies the selection, what opening means and what a card carries. */
export function ReadOnlyWorkflowMap<TNode extends BrowserMapNode>(props: Readonly<{
    nodes: readonly TNode[];
    root: HTMLElement;
    /** Omitted, the map follows the page: lanes side by side, or a list on a phone. */
    layout?: 'map' | 'list';
    selectedNodeId?: string | null;
    onOpen?: (node: PlacedMapNode<TNode>) => void;
    renderLeading?: (node: PlacedMapNode<TNode>) => ReactNode;
    renderSubtitle?: (node: PlacedMapNode<TNode>) => ReactNode;
    renderDetail?: (node: PlacedMapNode<TNode>) => ReactNode;
}>) {
    const map = useMemo(() => buildHappierWorkMap({ relationships: 'authored', nodes: props.nodes }), [props.nodes]);
    const theme = useMemo(() => resolveHappierWorkTheme(readPublicViewerTheme(props.root)), [props.root]);
    const phone = useMemo(() => {
        const browser = props.root.ownerDocument.defaultView;
        const query = browser?.matchMedia?.(`(width < ${HAPPIER_VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin}px)`);
        return {
            subscribe(listener: () => void) {
                query?.addEventListener('change', listener);
                return () => query?.removeEventListener('change', listener);
            },
            getSnapshot: () => query?.matches ?? false,
        };
    }, [props.root]);
    const narrow = useSyncExternalStore(phone.subscribe, phone.getSnapshot);
    return createElement(HappierWorkMapView<PlacedMapNode<TNode>>, {
        map, theme, testIDPrefix: 'workflow-preview', selectedNodeId: props.selectedNodeId ?? null, mode: 'view',
        layout: props.layout ?? (narrow ? 'list' : 'map'), rootLayout: 'sequence', presentNode,
        ...(props.onOpen === undefined ? {} : { onOpen: props.onOpen }),
        ...(props.renderLeading === undefined ? {} : { renderLeading: props.renderLeading }),
        ...(props.renderSubtitle === undefined ? {} : { renderSubtitle: props.renderSubtitle }),
        ...(props.renderDetail === undefined ? {} : { renderDetail: props.renderDetail }),
        accessibilityLabelForNode: (node) => {
            const { parent, position, total } = resolveHappierWorkMapNodePosition(map, node);
            const step = `${formatHappierWorkMapNodeName(node)}, ${position} of ${total}`;
            return parent === null ? step : `${formatHappierWorkMapNodeName(parent)}, ${step}`;
        },
    });
}

/** The same read-only map for the isolated share shell and the website island. */
export function mountReadOnlyWorkflowMap(root: HTMLElement, nodes: readonly BrowserMapNode[]): () => void {
    const renderer = createRoot(root);
    renderer.render(createElement(ReadOnlyWorkflowMap, { nodes, root }));
    return () => renderer.unmount();
}
