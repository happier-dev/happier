/// <reference lib="dom" />

import { createElement, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import {
    buildHappierWorkMap,
    formatHappierWorkMapNodeName,
    HappierWorkMapView,
    resolveHappierWorkflowMapNodePresentation,
    resolveHappierWorkMapNodePosition,
    resolveHappierWorkTheme,
    type HappierWorkMapNodeDeclaration,
    type HappierWorkMapPlaced,
} from '@happier-dev/plugin-ui/presentation';

import { readPublicViewerTheme } from '../../artifacts/publicViewerTheme';

type BrowserMapNode = HappierWorkMapNodeDeclaration & Readonly<{ kind: string }>;
const MAP_LABELS = { or: () => 'or', allLanesFinish: (count: number) => `All ${count} lanes finish` };

function presentNode(node: HappierWorkMapPlaced<BrowserMapNode>) {
    return resolveHappierWorkflowMapNodePresentation(node, MAP_LABELS);
}

function ReadOnlyWorkflowMap(props: Readonly<{
    nodes: readonly BrowserMapNode[];
    root: HTMLElement;
}>) {
    const map = useMemo(() => buildHappierWorkMap({ relationships: 'authored', nodes: props.nodes }), [props.nodes]);
    const theme = useMemo(() => resolveHappierWorkTheme(readPublicViewerTheme(props.root)), [props.root]);
    return createElement(HappierWorkMapView<HappierWorkMapPlaced<BrowserMapNode>>, {
        map, theme, testIDPrefix: 'workflow-preview', selectedNodeId: null, rootLayout: 'sequence', presentNode,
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
