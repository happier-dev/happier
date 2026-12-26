import type { DesignLayerTreeV1, DesignStylesV1 } from './designMarkup.js';
import { designFocalCell } from './designImageFocalPoint.js';
import { designGradientRadius, parseDesignGradient, type DesignGradient } from '../render/designGradients.js';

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
        const [x = Number.NaN, y = Number.NaN, width = Number.NaN, height = Number.NaN, ...rest] = mask.attributes[DESIGN_MASK_BOX_ATTRIBUTE]!.trim().split(/\s+/u).map(Number);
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
        const background = styles['background-color'] ?? styles.background;
        const gradient = parseDesignGradient((styles['background-image'] ?? styles.background)?.replace(/\s*!important\s*$/iu, ''), { width, height });
        const uniqueId = (suffix: string) => {
            let key = `${id}-${suffix}`;
            for (let n = 2; Object.hasOwn(nodes!, key); n++) key = `${id}-${suffix}-${n}`;
            return key;
        };
        const clipText = (styles['background-clip'] ?? styles['-webkit-background-clip'])?.replace(/\s*!important\s*$/iu, '').trim() === 'text';
        // Text inside inline HTML elements remains editable HTML in the Work. Its SVG paint uses
        // tspans, preserving text order and inline font/colour without foreignObject mask content.
        const textChildren = (children: readonly string[]): string[] => children.flatMap(childId => {
            const child = tree.nodes[childId];
            if (child?.kind === 'text') return [childId];
            if (child?.kind !== 'element' || child.namespace !== 'html') return [];
            const descendants = textChildren(child.children);
            if (!descendants.length) return [];
            const childStyles = stylesOf?.(childId) ?? child.styles;
            nodes![childId] = { ...child, namespace: 'svg', tag: 'tspan',
                styles: { ...textPaint(childStyles), ...(!clipText && childStyles.color ? { fill: childStyles.color } : {}) }, children: descendants };
            return [childId];
        });
        const glyphs = textChildren(source.children);
        const paint = textPaint(styles);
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
        } else if (glyphs.length && !background && !gradient) {
            nodes[id] = {
                ...asSvg, tag: 'text', styles: { ...paint, fill: styles.color ?? 'currentColor' },
                attributes: { ...cleanAttrs, 'dominant-baseline': 'hanging' }, children: glyphs,
            };
        } else {
            const radius = styles['border-radius']?.split(/\s+/u)[0];
            const rectAttrs = { ...cleanAttrs, ...(radius === undefined ? {} : { rx: radius }) };
            const children: string[] = [];
            let textFill = styles.color ?? 'currentColor';
            const addRect = (fill: string) => {
                const key = uniqueId('mask-rect');
                nodes![key] = { ...asSvg, tag: 'rect', attributes: rectAttrs, styles: { fill }, children: [] };
                children.push(key);
            };
            if (gradient && gradient.kind !== 'conic') {
                if (!clipText && styles['background-color']) addRect(styles['background-color']);
                const key = uniqueId('mask-gradient');
                const gradientId = `mask-paint-${key.replace(/[^\w-]/gu, '_')}`;
                const attributes: Record<string, string> = { id: gradientId, gradientUnits: 'userSpaceOnUse' };
                if (gradient.kind === 'linear') {
                    Object.assign(attributes, { x1: String(x + gradient.start.x * width), y1: String(y + gradient.start.y * height),
                        x2: String(x + gradient.end.x * width), y2: String(y + gradient.end.y * height) });
                } else {
                    Object.assign(attributes, { cx: String(x + gradient.center.x * width), cy: String(y + gradient.center.y * height),
                        r: String(designGradientRadius(gradient, { width, height })) });
                    if (gradient.shape === 'ellipse') {
                        const ry = Math.max(gradient.center.y * height, (1 - gradient.center.y) * height) * Math.SQRT2;
                        const rx = designGradientRadius(gradient, { width, height });
                        Object.assign(attributes, { cx: '0', cy: '0', r: '1',
                            gradientTransform: `translate(${x + gradient.center.x * width} ${y + gradient.center.y * height}) scale(${rx} ${ry})` });
                    }
                }
                const stops = gradient.stops.map(stop => {
                    const stopId = uniqueId('mask-stop');
                    nodes![stopId] = { ...asSvg, tag: 'stop', attributes: { offset: `${stop.at}%` },
                        styles: { 'stop-color': stop.color }, children: [] };
                    return stopId;
                });
                nodes[key] = { ...asSvg, tag: gradient.kind === 'linear' ? 'linearGradient' : 'radialGradient',
                    attributes, styles: {}, children: stops };
                children.push(key);
                if (clipText) textFill = `url(#${gradientId})`;
                else addRect(`url(#${gradientId})`);
            } else if (gradient?.kind === 'conic') {
                if (styles['background-color']) addRect(styles['background-color']);
                const key = uniqueId('mask-conic');
                const wedges = conicWedges(gradient, width, height).map(({ points, color }) => {
                    const wedgeId = uniqueId('mask-wedge');
                    nodes![wedgeId] = { ...asSvg, tag: 'polygon', attributes: { points, 'shape-rendering': 'crispEdges' }, styles: { fill: color }, children: [] };
                    return wedgeId;
                });
                // A nested viewport clips the sectors to the shape's box.
                nodes[key] = { ...asSvg, tag: 'svg', attributes: { x: String(x), y: String(y), width: String(width), height: String(height) },
                    styles: { overflow: 'hidden' }, children: wedges };
                children.push(key);
            } else if (!glyphs.length) {
                nodes[id] = { ...asSvg, tag: 'rect', styles: { ...paint, fill: background && !background.includes('gradient(') ? background : 'transparent' },
                    attributes: rectAttrs, children: [] };
                continue;
            } else if (background && !background.includes('gradient(') && !clipText) addRect(background);
            if (glyphs.length) {
                const key = uniqueId('mask-text');
                const clipConic = clipText && gradient?.kind === 'conic';
                nodes[key] = { ...asSvg, tag: 'text', styles: clipConic ? {} : { fill: textFill },
                    attributes: { ...cleanAttrs, 'dominant-baseline': 'hanging' }, children: glyphs };
                if (clipConic) {
                    const clip = uniqueId('mask-glyphs');
                    const clipId = `mask-clip-${clip.replace(/[^\w-]/gu, '_')}`;
                    nodes[clip] = { ...asSvg, tag: 'clipPath', attributes: { id: clipId }, styles: {}, children: [key] };
                    const clipped = uniqueId('mask-clipped-paint');
                    nodes[clipped] = { ...asSvg, tag: 'g', attributes: { 'clip-path': `url(#${clipId})` }, styles: {}, children: [...children] };
                    children.splice(0, children.length, clip, clipped);
                } else children.push(key);
            }
            nodes[id] = { ...asSvg, tag: 'g', attributes: source.attributes, children };
        }
    }
    return nodes ? { roots: tree.roots, nodes } : tree;
}

/** SVG has no conic paint server: sectors of at most 3° stand in for it, wider where the colour doesn't change. */
function conicWedges(gradient: Extract<DesignGradient, { kind: 'conic' }>, width: number, height: number) {
    const center = { x: gradient.center.x * width, y: gradient.center.y * height };
    const reach = 2 * (width + height + Math.hypot(center.x, center.y));
    const point = (at: number) => {
        const radians = ((gradient.angle + at * 3.6) * Math.PI) / 180;
        return `${(center.x + Math.sin(radians) * reach).toFixed(2)},${(center.y - Math.cos(radians) * reach).toFixed(2)}`;
    };
    const first = gradient.stops[0]!;
    const last = gradient.stops.at(-1)!;
    const stops = [{ color: first.color, at: Math.min(0, first.at) }, ...gradient.stops, { color: last.color, at: Math.max(100, last.at) }];
    return stops.slice(1).flatMap((next, index) => {
        const previous = stops[index]!;
        const span = next.at - previous.at;
        const steps = Math.ceil(span / (previous.color === next.color ? 25 : 3 / 3.6) - 1e-6);
        return Array.from({ length: Math.max(0, steps) }, (_, step) => {
            const share = `${Number((((step + 0.5) / steps) * 100).toFixed(2))}%`;
            return {
                points: `${center.x},${center.y} ${point(previous.at + (span * step) / steps)} ${point(previous.at + (span * (step + 1)) / steps)}`,
                color: previous.color === next.color ? previous.color : `color-mix(in srgb, ${previous.color}, ${next.color} ${share})`,
            };
        });
    });
}

function textPaint(styles: DesignStylesV1): DesignStylesV1 {
    return Object.fromEntries(Object.entries(styles).filter(([name]) =>
        name === 'opacity' || name === 'filter' || name === 'visibility' || name === 'color'
        || name.startsWith('font-') || name === 'letter-spacing' || name === 'white-space'));
}
