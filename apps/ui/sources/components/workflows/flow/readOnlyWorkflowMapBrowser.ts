/// <reference lib="dom" />

import { createElement, useMemo, useSyncExternalStore } from 'react';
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

type BrowserMapNode = HappierWorkMapNodeDeclaration & Readonly<{ kind: string }>;
const MAP_LABELS = { or: () => 'or', allLanesFinish: (count: number) => `All ${count} lanes finish`, afterTheRun: () => 'After the run' };

function presentNode(node: HappierWorkMapPlaced<BrowserMapNode>) {
    return resolveHappierWorkflowMapNodePresentation(node, MAP_LABELS);
}

function ReadOnlyWorkflowMap(props: Readonly<{
    nodes: readonly BrowserMapNode[];
    root: HTMLElement;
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
    return createElement(HappierWorkMapView<HappierWorkMapPlaced<BrowserMapNode>>, {
        map, theme, testIDPrefix: 'workflow-preview', selectedNodeId: null, mode: 'view',
        layout: narrow ? 'list' : 'map', rootLayout: 'sequence', presentNode,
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
