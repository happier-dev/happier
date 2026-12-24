import { z } from 'zod/v4';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64, readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import { openZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/plugin-sdk/http';
import { isDesignCssValue, type DesignLayerTreeV1, type DesignStylesV1 } from '../artifacts/designMarkup.js';
import { DesignSystemV1Schema } from '../artifacts/designSystemV1.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { designWithFrameViewport } from '../ui/editor/designWorkProjection.js';

export const FigmaImportSource = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('figma-rest-json'), text: z.string() }),
    z.strictObject({ kind: z.literal('fig-file'), base64: z.string() }),
]);

const fraction = z.number().min(0).max(1);
const point = z.object({ x: z.number(), y: z.number() });
const bounds = point.extend({ width: z.number().nonnegative(), height: z.number().nonnegative() });
const color = z.object({ r: fraction, g: fraction, b: fraction, a: fraction.optional() });
const paint = z.object({
    type: z.string(), visible: z.boolean().optional(), opacity: fraction.optional(), color: color.optional(), blendMode: z.string().optional(),
    gradientHandlePositions: z.array(point).optional(), gradientStops: z.array(z.object({ color, position: fraction })).optional(),
});
type FigmaPaint = z.infer<typeof paint>;
const effect = z.object({
    type: z.string(), visible: z.boolean().optional(), radius: z.number().nonnegative().optional(),
    color: color.optional(), offset: point.optional(), spread: z.number().optional(), blendMode: z.string().optional(),
});
const typography = z.object({
    fontFamily: z.string().optional(), fontWeight: z.number().optional(), fontSize: z.number().nonnegative().optional(),
    italic: z.boolean().optional(), lineHeightPx: z.number().nonnegative().optional(), letterSpacing: z.number().optional(),
    textAlignHorizontal: z.string().optional(), textAlignVertical: z.string().optional(), textDecoration: z.string().optional(),
    textCase: z.string().optional(), textAutoResize: z.string().optional(), textTruncation: z.string().optional(),
    openTypeFlags: z.record(z.string(), z.unknown()).optional(), hyperlink: z.unknown().optional(), fills: z.array(paint).optional(),
});
const vectorPath = z.object({ path: z.string(), windingRule: z.string() });
const figmaNode = z.object({
    id: z.string().min(1), type: z.string().min(1), name: z.string().optional(), children: z.array(z.unknown()).optional(),
    absoluteBoundingBox: bounds.nullish(), size: point.optional(), visible: z.boolean().optional(), opacity: fraction.optional(),
    clipsContent: z.boolean().optional(), layoutMode: z.string().optional(), layoutPositioning: z.string().optional(),
    layoutWrap: z.string().optional(), primaryAxisAlignItems: z.string().optional(), counterAxisAlignItems: z.string().optional(),
    layoutSizingHorizontal: z.string().optional(), layoutSizingVertical: z.string().optional(), layoutGrow: z.number().optional(),
    layoutAlign: z.string().optional(), itemSpacing: z.number().optional(), counterAxisSpacing: z.number().nullish(),
    paddingTop: z.number().nonnegative().optional(), paddingRight: z.number().nonnegative().optional(),
    paddingBottom: z.number().nonnegative().optional(), paddingLeft: z.number().nonnegative().optional(),
    minWidth: z.number().nonnegative().nullish(), maxWidth: z.number().nonnegative().nullish(),
    minHeight: z.number().nonnegative().nullish(), maxHeight: z.number().nonnegative().nullish(),
    characters: z.string().optional(), style: typography.optional(), characterStyleOverrides: z.array(z.number()).optional(),
    cornerRadius: z.number().nonnegative().optional(), cornerSmoothing: fraction.optional(),
    rectangleCornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    fills: z.array(paint).optional(), strokes: z.array(paint).optional(), strokeWeight: z.number().nonnegative().optional(),
    strokeAlign: z.string().optional(), strokeDashes: z.array(z.number()).optional(), backgroundColor: color.optional(),
    effects: z.array(effect).optional(), styles: z.record(z.string(), z.string()).optional(),
    fillGeometry: z.array(vectorPath).optional(), strokeGeometry: z.array(vectorPath).optional(),
    arcData: z.object({ startingAngle: z.number(), endingAngle: z.number(), innerRadius: fraction }).optional(),
    relativeTransform: z.tuple([z.tuple([z.number(), z.number(), z.number()]), z.tuple([z.number(), z.number(), z.number()])]).optional(),
    isMask: z.boolean().optional(), blendMode: z.string().optional(),
    boundVariables: z.record(z.string(), z.unknown()).optional(),
});
type FigmaBounds = z.infer<typeof bounds>;
type FigmaNode = Omit<z.infer<typeof figmaNode>, 'children'> & { children: FigmaNode[] };
type FigmaDiagnosticCode = 'unsupported_node' | 'external_asset_omitted' | 'paint_approximated' | 'stroke_approximated'
    | 'effect_approximated' | 'layout_approximated' | 'geometry_approximated' | 'text_approximated'
    | 'component_instance_detached' | 'component_definition_detached' | 'variable_binding_unavailable' | 'mask_omitted'
    | 'style_conflict' | 'archive_assets_omitted' | 'archive_cleanup_failed';
type FigmaDiagnostic = { code: FigmaDiagnosticCode; sourceNodeId?: string; feature?: string };
type Diagnostics = (code: FigmaDiagnosticCode, feature?: string) => void;

function invalidDocument(message = 'The file does not contain a valid Figma REST document.'): never {
    throw new PluginError({ code: 'design_figma_invalid_document', message });
}

function unsupportedBinary(): never {
    throw new PluginError({ code: 'design_figma_binary_unsupported',
        message: 'This .fig file is saved in Figma’s own format, which Design can’t read. Export the design from Figma as JSON and import that file instead.' });
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

function decodeText(bytes: Uint8Array): string | undefined {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (error) { if (error instanceof TypeError) return undefined; throw error; }
}

async function importText(source: z.infer<typeof FigmaImportSource>, diagnostics: FigmaDiagnostic[], signal?: AbortSignal): Promise<string> {
    if (source.kind === 'figma-rest-json') return source.text;
    if (readPaddedBase64DecodedLength(source.base64) === null) invalidDocument('The .fig file encoding is invalid.');
    const bytes = decodeBase64(source.base64);
    if (!bytes.length) invalidDocument('The import file is empty.');
    if (!isZip(bytes)) {
        const text = decodeText(bytes);
        if (text !== undefined) {
            const first = text.trimStart()[0];
            if (first === '{' || first === '[') return text;
        }
        return unsupportedBinary();
    }

    let archive: Awaited<ReturnType<typeof openZipEntriesV1>> | undefined;
    try {
        archive = await openZipEntriesV1(bytes, signal);
        // Read a single named document entry in memory. Paths and auxiliary entries never reach the filesystem.
        const documents = archive.entries.filter(entry => !entry.directory && /^(?:document|canvas)\.json$/u.test(entry.path));
        if (documents.length !== 1) {
            if (documents.length > 1) invalidDocument('The .fig archive contains multiple document entries.');
            return unsupportedBinary();
        }
        const document = documents[0]!;
        // The document becomes an inline Artifact write and must fit that operation's owning transport boundary.
        if (document.uncompressedSize <= 0) invalidDocument('The .fig archive document is empty.');
        if (document.uncompressedSize > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) {
            invalidDocument('The .fig document exceeds the inline Artifact upload size. Import a smaller selection as Figma REST JSON.');
        }
        const text = decodeText(await document.read());
        if (text === undefined) invalidDocument('The .fig archive document is not UTF-8 JSON.');
        if (archive.entries.some(entry => !entry.directory && entry !== document)) diagnostics.push({ code: 'archive_assets_omitted' });
        return text;
    } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof PluginError) throw error;
        return invalidDocument('The .fig archive could not be opened safely. Import the file’s Figma REST JSON instead.');
    } finally {
        await archive?.close().catch(() => { diagnostics.push({ code: 'archive_cleanup_failed' }); });
    }
}

function readNodeTree(document: unknown): FigmaNode {
    const roots: FigmaNode[] = [];
    const pending = [{ input: document, output: roots }];
    const seen = new Set<string>();
    while (pending.length) {
        const { input, output } = pending.pop()!;
        const result = figmaNode.safeParse(input);
        if (!result.success || seen.has(result.data.id)) invalidDocument();
        const { children = [], ...node } = result.data;
        const parsed: FigmaNode = { ...node, children: [] };
        output.push(parsed);
        seen.add(node.id);
        for (let index = children.length - 1; index >= 0; index--) pending.push({ input: children[index], output: parsed.children });
    }
    return roots[0]!;
}

function readDocument(text: string) {
    let input: unknown;
    try { input = JSON.parse(text.replace(/^\uFEFF/u, '')); }
    catch (error) { if (error instanceof SyntaxError) invalidDocument(); throw error; }
    const envelope = record(input);
    if (!envelope) invalidDocument();
    const nodeMap = record(envelope.nodes);
    const styles = new Map(Object.entries(record(envelope.styles) ?? {}));
    const roots = envelope.document !== undefined ? [readNodeTree(envelope.document)]
        : envelope.type === 'DOCUMENT' || envelope.type === 'CANVAS' ? [readNodeTree(envelope)]
        : nodeMap ? Object.keys(nodeMap).sort().flatMap(id => {
            const entry = nodeMap[id];
            if (entry === null) return [];
            const row = record(entry);
            if (row?.document === undefined) invalidDocument();
            for (const [styleId, style] of Object.entries(record(row.styles) ?? {})) {
                if (!styles.has(styleId)) styles.set(styleId, style);
            }
            return [readNodeTree(row.document)];
        }) : [];
    if (roots.length === 0) invalidDocument();
    const title = typeof envelope.name === 'string' && envelope.name.trim() ? envelope.name : 'Imported Figma design';
    const revision = typeof envelope.version === 'string' && envelope.version ? envelope.version : computeSha256HexDigest(text);
    return { roots, title, revision, styles };
}

const px = (value: number) => `${value}px`;
const supported = new Set(['FRAME', 'COMPONENT', 'INSTANCE', 'GROUP', 'TEXT', 'RECTANGLE', 'VECTOR', 'ELLIPSE']);
const sceneRoot = new Set(['FRAME', 'COMPONENT', 'INSTANCE']);
const active = <T extends { visible?: boolean }>(items: readonly T[] | undefined) => items?.filter(item => item.visible !== false) ?? [];

function cssColor({ r, g, b, a }: z.infer<typeof color>, opacity = 1): string {
    const channels = [r, g, b].map(value => Math.round(value * 255));
    const alpha = (a ?? 1) * opacity;
    return alpha === 1 ? `#${channels.map(value => value.toString(16).padStart(2, '0')).join('')}`
        : `rgba(${channels.join(', ')}, ${Number(alpha.toFixed(5))})`;
}

function paintValue(paint: FigmaPaint,
    width: number, height: number, note: Diagnostics): string | undefined {
    if (paint.blendMode && paint.blendMode !== 'NORMAL') note('paint_approximated', 'blend_mode');
    if (paint.type === 'SOLID' && paint.color) return cssColor(paint.color, paint.opacity);
    if (['IMAGE', 'VIDEO', 'EMOJI', 'PATTERN'].includes(paint.type)) {
        note('external_asset_omitted', paint.type);
        return undefined;
    }
    const [start, end] = paint.gradientHandlePositions ?? [];
    const stops = paint.gradientStops?.map(stop => `${cssColor(stop.color, paint.opacity)} ${stop.position * 100}%`).join(', ');
    note('paint_approximated', paint.type);
    if (!start || !end || (paint.gradientStops?.length ?? 0) < 2) return undefined;
    const angle = Math.atan2((end.y - start.y) * height, (end.x - start.x) * width) * 180 / Math.PI + 90;
    if (paint.type === 'GRADIENT_LINEAR') return `linear-gradient(${angle}deg, ${stops})`;
    const origin = `${start.x * 100}% ${start.y * 100}%`;
    if (paint.type === 'GRADIENT_RADIAL') return `radial-gradient(at ${origin}, ${stops})`;
    if (paint.type === 'GRADIENT_ANGULAR') return `conic-gradient(from ${angle}deg at ${origin}, ${stops})`;
    return undefined;
}

const normalAlign = new Map([['MIN', 'flex-start'], ['CENTER', 'center'], ['MAX', 'flex-end'], ['SPACE_BETWEEN', 'space-between'], ['BASELINE', 'baseline']]);
const isFlex = (node: FigmaNode | undefined) => node?.layoutMode === 'HORIZONTAL' || node?.layoutMode === 'VERTICAL';
const dimensions = (node: FigmaNode) => ({ width: node.size?.x ?? node.absoluteBoundingBox?.width, height: node.size?.y ?? node.absoluteBoundingBox?.height });

function layoutStyles(node: FigmaNode, parent: FigmaNode | undefined, origin: FigmaBounds | undefined, note: Diagnostics): DesignStylesV1 {
    const styles: DesignStylesV1 = { position: 'relative', 'box-sizing': 'border-box' };
    const horizontal = node.layoutSizingHorizontal;
    const vertical = node.layoutSizingVertical;
    const { width, height } = dimensions(node);
    if (width !== undefined && horizontal !== 'HUG') styles.width = horizontal === 'FILL' && isFlex(parent) ? '100%' : px(width);
    if (height !== undefined && vertical !== 'HUG') styles.height = vertical === 'FILL' && isFlex(parent) ? '100%' : px(height);
    if (isFlex(parent) && node.layoutPositioning !== 'ABSOLUTE') {
        const fillsAxis = parent?.layoutMode === 'HORIZONTAL' ? horizontal === 'FILL' : vertical === 'FILL';
        if (fillsAxis || node.layoutGrow) styles.flex = `${node.layoutGrow || 1} 1 0px`;
        else styles['flex-shrink'] = '0';
        if (node.layoutAlign === 'STRETCH') styles['align-self'] = 'stretch';
    } else if (parent && node.relativeTransform) {
        styles.position = 'absolute';
        styles.left = px(node.relativeTransform[0][2]);
        styles.top = px(node.relativeTransform[1][2]);
    } else if (node.absoluteBoundingBox && origin) {
        styles.position = 'absolute';
        styles.left = px(node.absoluteBoundingBox.x - origin.x);
        styles.top = px(node.absoluteBoundingBox.y - origin.y);
    }
    if (isFlex(node)) {
        styles.display = 'flex';
        styles['flex-direction'] = node.layoutMode === 'VERTICAL' ? 'column' : 'row';
        if (node.layoutWrap === 'WRAP') styles['flex-wrap'] = 'wrap';
        const justify = normalAlign.get(node.primaryAxisAlignItems ?? '');
        const align = normalAlign.get(node.counterAxisAlignItems ?? '');
        if (justify) styles['justify-content'] = justify;
        if (align) styles['align-items'] = align;
        if (node.itemSpacing !== undefined) {
            if (node.itemSpacing >= 0) styles.gap = px(node.itemSpacing);
            else note('layout_approximated', 'negative_item_spacing');
        }
        if (node.counterAxisSpacing != null && node.counterAxisSpacing >= 0 && node.layoutWrap === 'WRAP') {
            styles[node.layoutMode === 'VERTICAL' ? 'column-gap' : 'row-gap'] = px(node.counterAxisSpacing);
        }
    } else if (node.layoutMode && node.layoutMode !== 'NONE') note('layout_approximated', node.layoutMode);
    for (const [property, value] of Object.entries({ 'padding-top': node.paddingTop, 'padding-right': node.paddingRight,
        'padding-bottom': node.paddingBottom, 'padding-left': node.paddingLeft, 'min-width': node.minWidth, 'max-width': node.maxWidth,
        'min-height': node.minHeight, 'max-height': node.maxHeight })) {
        if (value != null) styles[property] = px(value);
    }
    if (node.clipsContent) styles.overflow = 'hidden';
    if (node.visible === false) styles.display = 'none';
    if (node.relativeTransform) {
        const [[scaleX, skewX], [skewY, scaleY]] = node.relativeTransform;
        if (scaleX !== 1 || scaleY !== 1 || skewX !== 0 || skewY !== 0) {
            styles.transform = `matrix(${scaleX}, ${skewY}, ${skewX}, ${scaleY}, 0, 0)`;
            styles['transform-origin'] = '0 0';
            if (!node.size) note('geometry_approximated', 'transform_bounds');
        }
    }
    return styles;
}

function textStyles(node: FigmaNode, styles: DesignStylesV1, note: Diagnostics): void {
    const text = node.style;
    styles['white-space'] = 'pre-wrap';
    if (node.characterStyleOverrides?.some(override => override !== 0)) note('text_approximated', 'character_overrides');
    if (!text) return;
    if (text.fontFamily !== undefined) {
        const family = `"${text.fontFamily}"`;
        if (!/["\u0000-\u001f]/u.test(text.fontFamily) && isDesignCssValue(family)) styles['font-family'] = family;
        else note('text_approximated', 'font_family');
    }
    if (text.fontWeight !== undefined) styles['font-weight'] = String(text.fontWeight);
    if (text.fontSize !== undefined) styles['font-size'] = px(text.fontSize);
    if (text.italic) styles['font-style'] = 'italic';
    if (text.lineHeightPx !== undefined) styles['line-height'] = px(text.lineHeightPx);
    if (text.letterSpacing !== undefined) styles['letter-spacing'] = px(text.letterSpacing);
    const align = text.textAlignHorizontal;
    if (align === 'JUSTIFIED') styles['text-align'] = 'justify';
    else if (align === 'LEFT' || align === 'RIGHT' || align === 'CENTER') styles['text-align'] = align.toLowerCase();
    if (text.textAlignVertical === 'CENTER' || text.textAlignVertical === 'BOTTOM') {
        styles.display ??= 'flex';
        styles['flex-direction'] = 'column';
        styles['justify-content'] = text.textAlignVertical === 'CENTER' ? 'center' : 'flex-end';
    }
    if (text.textDecoration === 'UNDERLINE') styles['text-decoration'] = 'underline';
    if (text.textDecoration === 'STRIKETHROUGH') styles['text-decoration'] = 'line-through';
    if (text.textCase === 'UPPER' || text.textCase === 'LOWER') styles['text-transform'] = `${text.textCase.toLowerCase()}case`;
    if (text.textCase === 'TITLE') styles['text-transform'] = 'capitalize';
    if (text.textAutoResize === 'WIDTH_AND_HEIGHT') delete styles.width;
    if (text.textAutoResize === 'WIDTH_AND_HEIGHT' || text.textAutoResize === 'HEIGHT') delete styles.height;
    if (text.textTruncation === 'ENDING') note('text_approximated', 'text_truncation');
    if (text.hyperlink) note('text_approximated', 'hyperlink');
    if (text.openTypeFlags && Object.keys(text.openTypeFlags).length) note('text_approximated', 'open_type_flags');
}

function appearance(node: FigmaNode, styles: DesignStylesV1, note: Diagnostics) {
    const { width = 1, height = 1 } = dimensions(node);
    const fillValues = active(node.fills ?? node.style?.fills).flatMap(fill => paintValue(fill, width, height, note) ?? []);
    if (node.fills === undefined && node.backgroundColor) fillValues.push(cssColor(node.backgroundColor));
    const strokeValues = active(node.strokes).flatMap(stroke => paintValue(stroke, width, height, note) ?? []);
    const shadows: string[] = [];
    const filters: string[] = [];
    for (const value of active(node.effects)) {
        if ((value.type === 'DROP_SHADOW' || value.type === 'INNER_SHADOW') && value.offset && value.color) {
            shadows.push(`${value.type === 'INNER_SHADOW' ? 'inset ' : ''}${px(value.offset.x)} ${px(value.offset.y)} ${px(value.radius ?? 0)} ${px(value.spread ?? 0)} ${cssColor(value.color)}`);
            if (value.blendMode && value.blendMode !== 'NORMAL') note('effect_approximated', 'blend_mode');
        } else if (value.type === 'LAYER_BLUR' && value.radius !== undefined) filters.push(`blur(${px(value.radius)})`);
        else note('effect_approximated', value.type);
    }
    if (shadows.length) styles['box-shadow'] = shadows.join(', ');
    if (filters.length) styles.filter = filters.join(' ');
    if (node.opacity !== undefined && node.opacity !== 1) styles.opacity = String(node.opacity);
    if (node.type === 'ELLIPSE') styles['border-radius'] = '50%';
    else if (node.rectangleCornerRadii) styles['border-radius'] = node.rectangleCornerRadii.map(px).join(' ');
    else if (node.cornerRadius !== undefined) styles['border-radius'] = px(node.cornerRadius);
    if (node.cornerSmoothing) note('geometry_approximated', 'corner_smoothing');
    if (node.arcData && (node.arcData.innerRadius || Math.abs(node.arcData.endingAngle - node.arcData.startingAngle) < 2 * Math.PI)) {
        note('geometry_approximated', 'ellipse_arc');
    }
    return { fillValues, strokeValues };
}

function solidPaint(value: string) { return value.startsWith('#') || value.startsWith('rgba('); }

function applyBoxPaints(node: FigmaNode, styles: DesignStylesV1, fillValues: string[], strokeValues: string[], note: Diagnostics): void {
    const lastFill = fillValues.at(-1);
    if (node.type === 'TEXT') {
        if (lastFill && solidPaint(lastFill)) styles.color = lastFill;
        if (fillValues.length > 1 || (lastFill && !solidPaint(lastFill))) note('text_approximated', 'text_fills');
    } else if (fillValues.length === 1 && lastFill && solidPaint(lastFill)) styles['background-color'] = lastFill;
    else if (fillValues.length) styles['background-image'] = fillValues.slice().reverse()
        .map(fill => solidPaint(fill) ? `linear-gradient(${fill}, ${fill})` : fill).join(', ');
    if (!strokeValues.length || node.strokeWeight === 0) return;
    const stroke = strokeValues.at(-1)!;
    if (strokeValues.length > 1 || !solidPaint(stroke) || (node.strokeAlign && node.strokeAlign !== 'INSIDE') || node.strokeDashes?.length) {
        note('stroke_approximated', 'box_stroke');
    }
    if (solidPaint(stroke)) {
        styles['border-width'] = px(node.strokeWeight ?? 1);
        styles['border-color'] = stroke;
        styles['border-style'] = node.strokeDashes?.length ? 'dashed' : 'solid';
    }
}

function addVectorPaths(node: FigmaNode, tree: DesignLayerTreeV1, id: string, fillValues: string[], strokeValues: string[], note: Diagnostics) {
    const paths = [
        ...(node.fillGeometry ?? []).map(path => ({ ...path, paint: fillValues.at(-1) })),
        ...(node.strokeGeometry ?? []).map(path => ({ ...path, paint: strokeValues.at(-1) })),
    ];
    if (!paths.length) note('geometry_approximated', 'vector_paths_missing');
    if (fillValues.length > 1 || strokeValues.length > 1) note('paint_approximated', 'vector_fill_layers');
    if (strokeValues.length && !node.strokeGeometry?.length) note('stroke_approximated', 'vector_stroke_paths_missing');
    const children: string[] = [];
    for (const { path, paint, windingRule } of paths) {
        if (!/^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]*$/u.test(path)) {
            note('geometry_approximated', 'vector_path_invalid');
            continue;
        }
        if (paint && !solidPaint(paint)) note('paint_approximated', 'vector_gradient');
        const child = `${id}-path-${children.length + 1}`;
        tree.nodes[child] = { kind: 'element', namespace: 'svg', tag: 'path', children: [], styles: {}, attributes: {
            d: path, fill: paint && solidPaint(paint) ? paint : 'none', 'fill-rule': windingRule === 'EVENODD' ? 'evenodd' : 'nonzero',
        } };
        children.push(child);
    }
    return children;
}

function styleTokenValues(styles: DesignStylesV1, fillValues: string[], strokeValues: string[]) {
    return {
        fill: fillValues.length === 1 ? { '': fillValues[0] } : { '': styles['background-image'] },
        stroke: { '': strokeValues.at(-1), width: styles['border-width'] },
        text: { family: styles['font-family'], size: styles['font-size'], weight: styles['font-weight'],
            'line-height': styles['line-height'], 'letter-spacing': styles['letter-spacing'] },
        effect: { shadow: styles['box-shadow'], filter: styles.filter },
    };
}

function combinedBounds(nodes: readonly FigmaNode[]): FigmaBounds | undefined {
    let combined: FigmaBounds | undefined;
    for (const { absoluteBoundingBox: bounds } of nodes) {
        if (!bounds) continue;
        if (!combined) { combined = bounds; continue; }
        const x = Math.min(combined.x, bounds.x);
        const y = Math.min(combined.y, bounds.y);
        combined = { x, y, width: Math.max(combined.x + combined.width, bounds.x + bounds.width) - x,
            height: Math.max(combined.y + combined.height, bounds.y + bounds.height) - y };
    }
    return combined;
}

function usableViewportDimension(value: number | undefined) {
    if (value === undefined || !Number.isSafeInteger(Math.round(value))) return undefined;
    return Math.max(1, Math.round(value));
}

/** Converts admitted file data locally. It never loads an image, font, component, or variable by reference. */
export async function convertFigmaImport(source: z.infer<typeof FigmaImportSource>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const diagnostics: FigmaDiagnostic[] = [];
    const { roots, title, revision, styles: styleDefinitions } = readDocument(await importText(source, diagnostics, signal));
    const work: DesignWorkV1 = { v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {},
        viewports: [], themeModes: [], assets: [] };
    const tokenCandidates = new Map<string, { name: string; value: string }>();
    let pageCount = 0;
    let frameCount = 0;

    function collectStyleTokens(node: FigmaNode, styles: DesignStylesV1, fillValues: string[], strokeValues: string[], note: Diagnostics) {
        if (!node.styles) return;
        const sources = styleTokenValues(styles, fillValues, strokeValues);
        for (const [type, values] of Object.entries(sources)) {
            const styleId = node.styles[type];
            if (!styleId) continue;
            const definition = record(styleDefinitions.get(styleId));
            const name = typeof definition?.name === 'string' ? definition.name : styleId;
            for (const [suffix, value] of Object.entries(values)) {
                if (!value) continue;
                const key = `${styleId}/${type}/${suffix}`;
                const previous = tokenCandidates.get(key);
                if (previous && previous.value !== value) note('style_conflict', type);
                else if (!previous) tokenCandidates.set(key, { name: suffix ? `${name}-${suffix}` : name, value });
            }
        }
    }

    function addFrame(frameNodes: readonly FigmaNode[], frameTitle: string, parent: string | undefined, viewportBounds?: FigmaBounds, useBoundsOrigin = false) {
        const frameId = `figma-frame-${++frameCount}`;
        const layerTree: DesignLayerTreeV1 = { roots: [], nodes: {} };
        const pending = frameNodes.slice().reverse().map(node => ({ node, parent: undefined as FigmaNode | undefined,
            origin: useBoundsOrigin ? viewportBounds : undefined, output: layerTree.roots }));
        let layerCount = 0;
        while (pending.length) {
            const { node, parent: parentNode, origin, output } = pending.pop()!;
            const emitted = new Set<string>();
            const note: Diagnostics = (code, feature) => {
                const key = `${code}/${feature ?? ''}`;
                if (emitted.has(key)) return;
                emitted.add(key);
                diagnostics.push({ code, sourceNodeId: node.id, ...(feature ? { feature } : {}) });
            };
            if (!supported.has(node.type)) note('unsupported_node', node.type);
            if (node.type === 'INSTANCE') note('component_instance_detached');
            if (node.type === 'COMPONENT') note('component_definition_detached');
            if (node.boundVariables && Object.keys(node.boundVariables).length) note('variable_binding_unavailable');
            if (node.isMask) note('mask_omitted');
            if (node.blendMode && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') note('paint_approximated', 'layer_blend_mode');
            const id = `layer-${++layerCount}`;
            const nodeStyles = layoutStyles(node, parentNode, origin, note);
            if (node.isMask) nodeStyles.display = 'none';
            const { fillValues, strokeValues } = appearance(node, nodeStyles, note);
            const attributes: Record<string, string> = { 'data-figma-node-id': node.id, 'data-figma-node-type': node.type };
            if (node.name) attributes.title = node.name;
            const children: string[] = [];
            if (node.type === 'VECTOR') {
                const { width = 1, height = 1 } = dimensions(node);
                attributes.viewBox = `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`;
                nodeStyles.display ??= 'block';
                children.push(...addVectorPaths(node, layerTree, id, fillValues, strokeValues, note));
            } else {
                applyBoxPaints(node, nodeStyles, fillValues, strokeValues, note);
                if (node.type === 'TEXT') {
                    textStyles(node, nodeStyles, note);
                    const textId = `${id}-text`;
                    layerTree.nodes[textId] = { kind: 'text', text: node.characters ?? '' };
                    children.push(textId);
                }
            }
            collectStyleTokens(node, nodeStyles, fillValues, strokeValues, note);
            layerTree.nodes[id] = node.type === 'VECTOR'
                ? { kind: 'element', namespace: 'svg', tag: 'svg', children, attributes, styles: nodeStyles }
                : { kind: 'element', namespace: 'html', tag: 'div', children, attributes, styles: nodeStyles };
            output.push(id);
            for (let index = node.children.length - 1; index >= 0; index--) {
                pending.push({ node: node.children[index]!, parent: node, origin: node.absoluteBoundingBox ?? origin, output: children });
            }
        }
        const viewport = viewportBounds ?? (frameNodes.length === 1 ? dimensions(frameNodes[0]!) : undefined);
        const width = usableViewportDimension(viewport?.width);
        const height = usableViewportDimension(viewport?.height);
        const viewportId = width !== undefined && height !== undefined ? `${frameId}-viewport` : undefined;
        if (viewportId && width !== undefined && height !== undefined) work.viewports = designWithFrameViewport(work.viewports, { id: viewportId, name: frameTitle, width, height });
        work.nodes[frameId] = { kind: 'frame', title: frameTitle, children: [] };
        work.frames[frameId] = { frameId, frameRevision: 1, layerTree, styles: {}, stylesheet: '', ...(viewportId ? { viewportId } : {}) };
        (parent === undefined ? work.roots : work.nodes[parent]!.children).push(frameId);
    }

    function addCanvas(canvas: FigmaNode) {
        const pageId = `figma-page-${++pageCount}`;
        const canvasTitle = canvas.name || `Page ${pageCount}`;
        work.roots.push(pageId);
        work.nodes[pageId] = { kind: 'screen', title: canvasTitle, children: [] };
        const loose: FigmaNode[] = [];
        for (const node of canvas.children) {
            if (sceneRoot.has(node.type)) addFrame([node], node.name || node.type, pageId, node.absoluteBoundingBox ?? undefined);
            else loose.push(node);
        }
        if (loose.length) addFrame(loose, canvasTitle, pageId, combinedBounds(loose), true);
    }

    for (const root of roots) {
        if (root.type === 'DOCUMENT') {
            for (const child of root.children) {
                if (child.type === 'CANVAS') addCanvas(child);
                else addFrame([child], child.name || child.type, undefined, child.absoluteBoundingBox ?? undefined);
            }
        } else if (root.type === 'CANVAS') addCanvas(root);
        else addFrame([root], root.name || root.type, undefined, root.absoluteBoundingBox ?? undefined);
    }

    const tokens: Record<string, string> = {};
    const tokenNames = new Map<string, { values: Set<string>; nextSuffix: number }>();
    for (const { name, value } of tokenCandidates.values()) {
        const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '') || 'style';
        const base = `--sc-${slug}`;
        let allocation = tokenNames.get(base);
        if (!allocation) {
            allocation = { values: new Set(), nextSuffix: 1 };
            tokenNames.set(base, allocation);
        }
        // Earlier slots stay occupied. Remember their values even when another name claimed the key.
        while (!allocation.values.has(value)) {
            const suffix = allocation.nextSuffix++;
            const key = suffix === 1 ? base : `${base}-${suffix}`;
            if (!Object.hasOwn(tokens, key)) tokens[key] = value;
            allocation.values.add(tokens[key]!);
        }
    }
    const tokenModes = Object.keys(tokens).length ? [{ id: 'figma', name: 'Figma styles', kind: 'custom' as const, tokens }] : [];
    const parsedWork = DesignWorkV1Schema.safeParse({ ...work, themeModes: tokenModes });
    if (!parsedWork.success) invalidDocument('The converted Figma document could not form a valid Design work.');
    const designSystem = DesignSystemV1Schema.parse({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes,
        provenance: [{ source: 'figma', revision, attributes: Object.keys(tokens) }], specimens: [], assets: [] });
    return { title, work: parsedWork.data, designSystem, diagnostics };
}
