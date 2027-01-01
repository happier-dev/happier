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
    type HappierWorkMap,
    type HappierWorkMapNodeDeclaration,
    type HappierWorkMapPlaced,
} from '@happier-dev/plugin-ui/presentation';

import { readPublicViewerTheme } from '../../artifacts/publicViewerTheme';

export type BrowserMapNode = HappierWorkMapNodeDeclaration & Readonly<{ kind: string }>;
const MAP_LABELS = { or: () => 'or', allLanesFinish: (count: number) => `All ${count} lanes finish`, afterTheRun: () => 'After the run' };

function presentNode(node: HappierWorkMapPlaced<BrowserMapNode>) {
    return resolveHappierWorkflowMapNodePresentation(node, MAP_LABELS);
}

/** The read-only map. A reader that opens steps supplies the selection, what opening means and what a card carries. */
export function ReadOnlyWorkflowMap<TNode extends HappierWorkMapPlaced<BrowserMapNode>>(props: Readonly<{
    map: HappierWorkMap<TNode>;
    root: HTMLElement;
    /** Omitted, the map follows the page: lanes side by side, or a list on a phone. */
    layout?: 'map' | 'list';
    selectedNodeId?: string | null;
    onOpen?: (node: TNode) => void;
    renderLeading?: (node: TNode) => ReactNode;
    renderSubtitle?: (node: TNode) => ReactNode;
    renderDetail?: (node: TNode) => ReactNode;
}>) {
    const { map } = props;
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
    return createElement(HappierWorkMapView<TNode>, {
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
    const map = buildHappierWorkMap({ relationships: 'authored', nodes });
    renderer.render(createElement(ReadOnlyWorkflowMap, { map, root }));
    return () => renderer.unmount();
}
