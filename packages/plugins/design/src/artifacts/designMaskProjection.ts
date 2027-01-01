import type { DesignLayerTreeV1, DesignLayerV1, DesignStylesV1 } from './designMarkup.js';
import { designFocalCell } from './designImageFocalPoint.js';
import { designGradientRadius, parseDesignGradient, type DesignGradient } from '../render/designGradients.js';

/**
 * SVG masks paint native SVG geometry. An HTML element inside a foreignObject does not paint as
 * mask content in Chromium. Keep editable source layers in the Work and project their SVG paint here.
 */
export const DESIGN_MASK_BOX_ATTRIBUTE = 'data-design-mask-box';

const GEOMETRY_STYLES = new Set(['transform', 'translate', 'rotate', 'scale', 'transform-origin', 'clip-path']);

export function projectDesignMaskLayers(
    tree: DesignLayerTreeV1,
    stylesOf?: (id: string) => DesignStylesV1 | undefined,
): DesignLayerTreeV1 {
    let nodes: DesignLayerTreeV1['nodes'] | undefined;
    for (const [maskLayerId, mask] of Object.entries(tree.nodes)) {
        if (mask.kind !== 'element' || mask.tag !== 'mask' || !mask.attributes[DESIGN_MASK_BOX_ATTRIBUTE]) continue;
        const [x = Number.NaN, y = Number.NaN, width = Number.NaN, height = Number.NaN, ...rest] = mask.attributes[DESIGN_MASK_BOX_ATTRIBUTE]!.trim().split(/\s+/u).map(Number);
        if (rest.length || [x, y, width, height].some(value => !Number.isFinite(value))) continue;
        const id = mask.children[0];
        const source = id ? tree.nodes[id] : undefined;
        if (!id || source?.kind !== 'element') continue;
        const { position: _position, left: _left, top: _top, right: _right, bottom: _bottom,
            width: _width, height: _height, ...styles } = (source.namespace === 'html' ? stylesOf?.(id) : undefined) ?? source.styles;
        const box = { x: String(x), y: String(y), width: String(width), height: String(height) };
        const attrs = { ...source.attributes, ...box };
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
        const corners = roundedMaskPath(styles['border-radius'], x, y, width, height);
        const radius = styles['border-radius']?.split(/\s+/u)[0];
        const shape: Pick<Extract<DesignLayerV1, { kind: 'element' }>, 'tag' | 'attributes'> = corners
            ? { tag: 'path', attributes: { d: corners } }
            : { tag: 'rect', attributes: { ...box, ...(radius === undefined ? {} : { rx: radius }) } };
        const cornerClip = (path: string) => {
            const clipLayerId = uniqueId('mask-corners');
            const clipId = `clip-${clipLayerId.replace(/[^\w-]/gu, '_')}`;
            const pathId = uniqueId('mask-corners-path');
            nodes![pathId] = { ...asSvg, tag: 'path', attributes: { d: path }, styles: {}, children: [] };
            nodes![clipLayerId] = { ...asSvg, tag: 'clipPath', attributes: { id: clipId }, styles: {}, children: [pathId] };
            nodes![maskLayerId] = { ...mask, children: [...mask.children, clipLayerId] };
            return `url(#${clipId})`;
        };
        let projected: Extract<DesignLayerV1, { kind: 'element' }>;
        if (source.tag === 'img') {
            const fit = styles['object-fit']?.replace(/\s*!important\s*$/iu, '').trim();
            const focal = designFocalCell(styles['object-position']);
            const alignment = ['Min', 'Mid', 'Max'] as const;
            const alignmentMode = `x${alignment[focal.x]}Y${alignment[focal.y]}`;
            if (corners) cleanAttrs['clip-path'] = cornerClip(corners);
            projected = {
                ...asSvg, tag: 'image', attributes: {
                    ...cleanAttrs, preserveAspectRatio: fit === 'cover' ? `${alignmentMode} slice`
                        : fit === 'contain' ? `${alignmentMode} meet` : 'none',
                },
                ...(source.assetId === undefined ? {} : { assetId: source.assetId }), children: [],
            };
        } else if (glyphs.length && !background && !gradient) {
            projected = {
                ...asSvg, tag: 'text', styles: { ...paint, fill: styles.color ?? 'currentColor' },
                attributes: { ...cleanAttrs, 'dominant-baseline': 'hanging' }, children: glyphs,
            };
        } else if (!gradient && !glyphs.length) {
            projected = {
                ...asSvg, tag: shape.tag, styles: { ...paint, fill: background && !background.includes('gradient(') ? background : 'transparent' },
                attributes: { ...cleanAttrs, ...shape.attributes }, children: [],
            };
        } else {
            const children: string[] = [];
            let textFill = styles.color ?? 'currentColor';
            const addShape = (fill: string) => {
                const key = uniqueId('mask-shape');
                nodes![key] = { ...asSvg, ...shape, styles: { fill }, children: [] };
                children.push(key);
            };
            if (gradient && gradient.kind !== 'conic') {
                if (!clipText && styles['background-color']) addShape(styles['background-color']);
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
                else addShape(`url(#${gradientId})`);
            } else if (gradient?.kind === 'conic') {
                if (styles['background-color']) addShape(styles['background-color']);
                const key = uniqueId('mask-conic');
                const wedges = conicWedges(gradient, width, height).map(({ points, color }) => {
                    const wedgeId = uniqueId('mask-wedge');
                    nodes![wedgeId] = { ...asSvg, tag: 'polygon', attributes: { points, 'shape-rendering': 'crispEdges' }, styles: { fill: color }, children: [] };
                    return wedgeId;
                });
                // A nested viewport clips the sectors to the shape's box.
                nodes[key] = { ...asSvg, tag: 'svg', attributes: box, styles: { overflow: 'hidden' }, children: wedges };
                if (corners) {
                    const clipped = uniqueId('mask-conic-clip');
                    nodes[clipped] = { ...asSvg, tag: 'g', attributes: { 'clip-path': cornerClip(corners) }, styles: {}, children: [key] };
                    children.push(clipped);
                } else children.push(key);
            } else if (background && !background.includes('gradient(') && !clipText) addShape(background);
            if (glyphs.length) {
                const key = uniqueId('mask-text');
                const clipConic = clipText && gradient?.kind === 'conic';
                nodes[key] = { ...asSvg, tag: 'text', styles: clipConic ? {} : { fill: textFill },
                    attributes: { ...box, 'dominant-baseline': 'hanging' }, children: glyphs };
                if (clipConic) {
                    const clip = uniqueId('mask-glyphs');
                    const clipId = `mask-clip-${clip.replace(/[^\w-]/gu, '_')}`;
                    nodes[clip] = { ...asSvg, tag: 'clipPath', attributes: { id: clipId }, styles: {}, children: [key] };
                    const clipped = uniqueId('mask-clipped-paint');
                    nodes[clipped] = { ...asSvg, tag: 'g', attributes: { 'clip-path': `url(#${clipId})` }, styles: {}, children: [...children] };
                    children.splice(0, children.length, clip, clipped);
                } else children.push(key);
            }
            projected = { ...asSvg, tag: 'g', attributes: source.attributes, children };
        }
        const geometry = Object.fromEntries(Object.entries(styles).filter(([name]) => GEOMETRY_STYLES.has(name)));
        const clip = geometry['clip-path'];
        const basicShape = clip && /^((?:inset|circle|ellipse|polygon|path|rect|xywh|shape)\([\s\S]*\))(\s*!important)?$/iu.exec(clip.trim());
        if (basicShape) geometry['clip-path'] = `${basicShape[1]} view-box${basicShape[2] ?? ''}`;
        if (Object.keys(geometry).length) {
            // Use the source's measured layout box for percentages and the transform origin, even when its paint
            // only fills part of that box. Keep defs and every painted child beneath the authored transform and clip.
            const viewportId = uniqueId('mask-viewport');
            nodes[viewportId] = {
                ...asSvg, tag: 'svg', attributes: { ...box, viewBox: `${x} ${y} ${width} ${height}` },
                styles: { overflow: 'visible' }, children: [id],
            };
            const svgMask = nodes[maskLayerId]?.kind === 'element' ? nodes[maskLayerId] : mask;
            nodes[maskLayerId] = { ...svgMask, children: svgMask.children.map(childId => childId === id ? viewportId : childId) };
            projected.styles = { ...projected.styles, 'transform-box': 'view-box', 'transform-origin': '50% 50%', ...geometry };
        }
        nodes[id] = projected;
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

/** Resolve the Design corner shorthand against the mask's existing box for a portable SVG clip. */
function roundedMaskPath(radius: string | undefined, x: number, y: number, width: number, height: number): string | undefined {
    if (!radius || width <= 0 || height <= 0) return;
    const [horizontal, vertical = horizontal, ...extra] = radius.replace(/\s*!important\s*$/iu, '').split('/');
    if (extra.length) return;
    function corners(shorthand: string | undefined, size: number): [number, number, number, number] | undefined {
        const parts = shorthand?.trim().split(/\s+/u) ?? [];
        if (!parts.length || parts.length > 4) return;
        const values = parts.map(part => {
            const match = /^(\d+(?:\.\d*)?|\.\d+)(px|%)?$/iu.exec(part);
            if (!match) return NaN;
            const value = Number(match[1]);
            return match[2] === '%' ? value * size / 100 : match[2] || value === 0 ? value : NaN;
        });
        if (values.some(value => !Number.isFinite(value))) return;
        const [tl = 0, tr = tl, br = tl, bl = tr] = values;
        return [tl, tr, br, bl];
    }
    const rx = corners(horizontal, width);
    const ry = corners(vertical, height);
    if (!rx || !ry || !rx.some((radius, i) => radius > 0 && ry[i]! > 0)) return;
    // CSS reduces every radius by the same factor when adjacent corners overlap.
    const scale = Math.min(1, width / (rx[0] + rx[1]), width / (rx[3] + rx[2]),
        height / (ry[0] + ry[3]), height / (ry[1] + ry[2]));
    const [leftTop, rightTop, rightBottom, leftBottom] = rx.map(radius => radius * scale) as typeof rx;
    const [topLeft, topRight, bottomRight, bottomLeft] = ry.map(radius => radius * scale) as typeof ry;
    const right = x + width;
    const bottom = y + height;
    return [
        `M${x + leftTop} ${y}`,
        `H${right - rightTop} A${rightTop} ${topRight} 0 0 1 ${right} ${y + topRight}`,
        `V${bottom - bottomRight} A${rightBottom} ${bottomRight} 0 0 1 ${right - rightBottom} ${bottom}`,
        `H${x + leftBottom} A${leftBottom} ${bottomLeft} 0 0 1 ${x} ${bottom - bottomLeft}`,
        `V${y + topLeft} A${leftTop} ${topLeft} 0 0 1 ${x + leftTop} ${y} Z`,
    ].join(' ');
}

function textPaint(styles: DesignStylesV1): DesignStylesV1 {
    return Object.fromEntries(Object.entries(styles).filter(([name]) =>
        name === 'opacity' || name === 'filter' || name === 'visibility' || name === 'color'
        || name.startsWith('font-') || name === 'letter-spacing' || name === 'white-space'));
}
