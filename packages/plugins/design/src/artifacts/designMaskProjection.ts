import type { DesignLayerTreeV1, DesignStylesV1 } from './designMarkup.js';
import { designFocalCell } from './designImageFocalPoint.js';

/**
 * SVG masks paint native SVG geometry. An HTML element inside a foreignObject does not paint as
 * mask content in Chromium. Keep editable source layers in the Work and project their SVG paint here.
 */
export const DESIGN_MASK_BOX_ATTRIBUTE = 'data-design-mask-box';

export function projectDesignMaskLayers(
    tree: DesignLayerTreeV1,
    stylesOf?: (id: string) => DesignStylesV1 | undefined,
): DesignLayerTreeV1 {
    let nodes: DesignLayerTreeV1['nodes'] | undefined;
    for (const mask of Object.values(tree.nodes)) {
        if (mask.kind !== 'element' || mask.tag !== 'mask' || !mask.attributes[DESIGN_MASK_BOX_ATTRIBUTE]) continue;
        const [x, y, width, height, ...rest] = mask.attributes[DESIGN_MASK_BOX_ATTRIBUTE]!.trim().split(/\s+/u).map(Number);
        if (rest.length || [x, y, width, height].some(value => !Number.isFinite(value))) continue;
        const id = mask.children[0];
        const source = id ? tree.nodes[id] : undefined;
        if (!id || source?.kind !== 'element') continue;
        const { position: _position, left: _left, top: _top, right: _right, bottom: _bottom,
            width: _width, height: _height, ...styles } = (source.namespace === 'html' ? stylesOf?.(id) : undefined) ?? source.styles;
        const attrs = { ...source.attributes, x: String(x), y: String(y), width: String(width), height: String(height) };
        nodes ??= { ...tree.nodes };
        if (source.namespace === 'svg') {
            nodes[id] = { ...source, attributes: attrs, styles };
            continue;
        }
        const textChildren = source.children.filter(child => tree.nodes[child]?.kind === 'text');
        const background = styles['background-color'] ?? styles.background;
        const paint = Object.fromEntries(Object.entries(styles).filter(([name]) =>
            name === 'opacity' || name === 'filter' || name === 'visibility' || name === 'color'
            || name.startsWith('font-') || name === 'letter-spacing' || name === 'white-space'));
        const cleanAttrs: Record<string, string> = { ...attrs };
        delete cleanAttrs.alt;
        const asSvg = { kind: 'element' as const, namespace: 'svg' as const, styles: paint };
        if (source.tag === 'img') {
            const fit = styles['object-fit']?.replace(/\s*!important\s*$/iu, '').trim();
            const { x, y } = designFocalCell(styles['object-position']);
            const alignment = ['Min', 'Mid', 'Max'] as const;
            const alignmentMode = `x${alignment[x]}Y${alignment[y]}`;
            nodes[id] = {
                ...asSvg, tag: 'image', attributes: {
                    ...cleanAttrs, preserveAspectRatio: fit === 'cover' ? `${alignmentMode} slice`
                        : fit === 'contain' ? `${alignmentMode} meet` : 'none',
                },
                ...(source.assetId === undefined ? {} : { assetId: source.assetId }), children: [],
            };
        } else if (textChildren.length && !background) {
            nodes[id] = {
                ...asSvg, tag: 'text', styles: { ...paint, fill: styles.color ?? 'currentColor' },
                attributes: { ...cleanAttrs, 'dominant-baseline': 'hanging' }, children: textChildren,
            };
        } else {
            const radius = styles['border-radius']?.split(/\s+/u)[0];
            nodes[id] = {
                ...asSvg, tag: 'rect', styles: { ...paint, fill: background ?? 'transparent' },
                attributes: { ...cleanAttrs, ...(radius === undefined ? {} : { rx: radius }) }, children: [],
            };
        }
    }
    return nodes ? { roots: tree.roots, nodes } : tree;
}
