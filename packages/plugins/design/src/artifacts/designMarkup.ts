import { DomHandler, Parser, Tokenizer, parseDocument, type TokenizerCallbacks } from 'htmlparser2';
import { computeSha256HexDigest, isRecord } from '@happier-dev/plugin-sdk';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { z } from 'zod';
import { CanvasDesignIdV1Schema, CanvasLayerElementV1Schema, CanvasLayerTextV1Schema, CanvasLayerTreeV1Schema } from '@happier-dev/plugin-sdk/resources';

export const designId = CanvasDesignIdV1Schema;
export const DESIGN_TARGET_ATTRIBUTE = 'data-design-target';

export function remapDesignFrameLink(attributes: Record<string, string>, frameIds: ReadonlyMap<string, string>) {
    const target = attributes[DESIGN_TARGET_ATTRIBUTE];
    if (target === undefined) return;
    const destination = frameIds.get(target);
    if (destination === undefined) delete attributes[DESIGN_TARGET_ATTRIBUTE];
    else attributes[DESIGN_TARGET_ATTRIBUTE] = destination;
}
export const DESIGN_LAYER_ATTRIBUTE = 'data-sc-layer';
export const DESIGN_BLOCK_BASE_ATTRIBUTE = 'data-design-block-base';
export const designBlockProvenanceAttribute = {
    system: 'data-design-block-system',
    block: 'data-design-block-id',
    revision: 'data-design-block-rev',
    base: DESIGN_BLOCK_BASE_ATTRIBUTE,
} as const;
export const designBlockProvenanceAttributes: ReadonlySet<string> = new Set(Object.values(designBlockProvenanceAttribute));
const isDesignTargetId = (value: string) => /^[\w.-]+$/u.test(value) && designId.safeParse(value).success;
const words = (value: string) => new Set(value.split(' '));

const htmlTags = words('article aside b blockquote br button caption code dd details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img label li main nav ol p pre section small span strong sub summary sup table tbody td th thead tr u ul');
const inlineHtmlTags = words('b button code em i img label small span strong sub sup svg u');
export const designHtmlVoidTags: ReadonlySet<string> = words('br hr img');
// SEC D16: filter primitives are admitted without `feImage`, and no tag admits `href`/`xlink:href`.
const svgTags = words('svg g path circle ellipse line polyline polygon rect text tspan defs symbol use clipPath mask linearGradient radialGradient stop title desc filter feBlend feColorMatrix feComponentTransfer feComposite feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feOffset');
const svgTagNames = new Map([...svgTags].map(tag => [tag.toLowerCase(), tag]));
const commonAttributes = words('id class role title lang dir');
const svgAttributes = words('viewBox width height x y x1 y1 x2 y2 cx cy r rx ry d points fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule opacity transform preserveAspectRatio gradientUnits gradientTransform offset stop-color stop-opacity'
    + ' fill-opacity stroke-opacity stroke-dasharray stroke-dashoffset mask filter clip-path maskUnits maskContentUnits clipPathUnits filterUnits primitiveUnits'
    + ' color-interpolation-filters in in2 result operator k1 k2 k3 k4 mode type values tableValues slope intercept amplitude exponent stdDeviation dx dy flood-color flood-opacity');
const svgAttributeNames = new Map([...svgAttributes].map(name => [name.toLowerCase(), name]));
/** Attributes whose value is a CSS value, checked by `isDesignCssValue` (including its one same-document `url(#id)` rule). */
export const designSvgPresentationAttributes: ReadonlySet<string> = words('fill stroke stop-color flood-color mask filter clip-path');
const cssProperties = words('align-content align-items align-self aspect-ratio background background-color background-image background-position background-repeat background-size border border-bottom border-color border-left border-radius border-right border-style border-top border-width bottom box-shadow box-sizing color column-gap display fill filter flex flex-basis flex-direction flex-grow flex-shrink flex-wrap font font-family font-size font-style font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-row grid-template-columns grid-template-rows height justify-content justify-items justify-self left letter-spacing line-height margin margin-block margin-bottom margin-inline margin-left margin-right margin-top max-height max-width min-height min-width object-fit object-position opacity order outline overflow overflow-x overflow-y padding padding-block padding-bottom padding-inline padding-left padding-right padding-top position right row-gap stroke stroke-width text-align text-decoration text-overflow text-transform top transform transform-origin vertical-align visibility white-space width word-break z-index');
for (const property of [
    'backdrop-filter', 'background-blend-mode', 'border-bottom-left-radius', 'border-bottom-right-radius',
    'border-top-left-radius', 'border-top-right-radius', 'font-feature-settings', 'font-kerning',
    'font-optical-sizing', 'font-stretch', 'font-variation-settings', 'line-clamp', 'mix-blend-mode', 'overflow-wrap', 'place-content',
    'place-items', 'place-self', 'rotate', 'scale', 'stroke-linecap', 'stroke-linejoin', 'text-decoration-color',
    'text-decoration-line', 'text-decoration-style', 'text-decoration-thickness', 'text-indent', 'text-wrap', 'translate', 'word-spacing',
    'mask', 'mask-image', 'mask-mode', 'mask-position', 'mask-repeat', 'mask-size', 'mask-type', '-webkit-mask-image', 'clip-path',
    'text-shadow', '-webkit-text-stroke', 'background-clip', '-webkit-background-clip', 'stroke-dasharray', 'stroke-dashoffset',
]) cssProperties.add(property);
const cssFunctions = words('calc min max clamp var rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeat minmax fit-content translate translatex translatey translate3d rotate scale scalex scaley skew matrix blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia inset circle ellipse polygon');
/** SEC D16: the only admitted URL is a same-document reference such as `url(#fade)` or `url("#fade")`. */
export const DESIGN_REFERENCE_ID_PATTERN = /^[A-Za-z][\w-]*$/u;
export const designCssCustomPropertyPattern = /^--sc-[a-zA-Z0-9_-]+$/u;
const designParameterPropertyPattern = /^--param-[a-zA-Z][a-zA-Z0-9_-]*$/u;
const isCustomProperty = (property: string) => designCssCustomPropertyPattern.test(property) || designParameterPropertyPattern.test(property);

export function isDesignCssProperty(property: string): boolean {
    return cssProperties.has(property) || isCustomProperty(property);
}

export function isDesignCssValue(value: string): boolean {
    // Reject CSS escapes and comments so the token parser and browser see the same function names.
    if (/[\\<>{};@\u0000]/u.test(value) || value.includes('/*')) return false;
    // Without functions or quoted strings, no CSS function allowlist or unclosed token checks can fail.
    if (!value.includes('(') && !value.includes('"') && !value.includes("'")) return true;
    let safe = true;
    valueParser(value).walk(token => {
        if ('unclosed' in token && token.unclosed) safe = false;
        if (token.type === 'function' && token.value.toLowerCase() === 'url') {
            if (designReferenceId(token) === undefined) safe = false;
            return false;
        }
        if (token.type === 'function') {
            if (!cssFunctions.has(token.value.toLowerCase())) safe = false;
            if (token.value.toLowerCase() === 'var') {
                const name = token.nodes.find(node => node.type !== 'space');
                if (!name || name.type !== 'word' || !isCustomProperty(name.value)) safe = false;
            }
        }
        return safe;
    });
    return safe;
}

/** The id a `url()` token references, when it is a same-document fragment (`#id`); otherwise `undefined`. */
export function designReferenceId(token: valueParser.FunctionNode): string | undefined {
    const parts = token.nodes.filter(node => node.type !== 'space');
    const only = parts.length === 1 ? parts[0]! : undefined;
    if (!only || (only.type !== 'word' && only.type !== 'string') || !only.value.startsWith('#')) return undefined;
    const id = only.value.slice(1);
    return DESIGN_REFERENCE_ID_PATTERN.test(id) ? id : undefined;
}

const isDesignCssDeclaration = ([property, value]: [string, string]) =>
    isDesignCssProperty(property) && isDesignCssValue(value);

/** `fontSize` is `font-size`. Agents often write the script form; designs keep the CSS one. */
export const designCssPropertyNames = <Value>(styles: Readonly<Record<string, Value>>): Record<string, Value> =>
    Object.fromEntries(Object.entries(styles).map(([property, value]) => [property.startsWith('--') ? property
        : property.replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`), value]));

export const DesignStylesV1Schema = z.preprocess(
    styles => isRecord(styles) ? designCssPropertyNames(styles) : styles,
    z.record(z.string(), z.string()).refine(styles => Object.entries(styles).every(isDesignCssDeclaration),
        'Use CSS property names such as font-size with a supported value.'));
export type DesignStylesV1 = z.infer<typeof DesignStylesV1Schema>;

export function parseDesignStylesheet(source: string, report?: (line: number, message: string) => void) {
    try { return postcss.parse(source); }
    catch (error) {
        if (!(error instanceof postcss.CssSyntaxError)) throw error;
        report?.(error.line ?? 1, 'Invalid stylesheet.');
        return undefined;
    }
}

const FAST_CSS_DISALLOWED_SYNTAX = /[\u0000\\{}@"'<>]/u;
const FAST_CSS_PROP_PATTERN = /^[a-zA-Z_-][a-zA-Z0-9_-]*$/u;
const FAST_CSS_IMPORTANT_PATTERN = /^(.*?)\s*!\s*important$/iu;

export function designCssValueWithoutPriority(value: string): string {
    return FAST_CSS_IMPORTANT_PATTERN.exec(value.trim())?.[1]?.trim() ?? value;
}

/** The later declaration wins, unless only the earlier one is important. Returns whether a value a browser might use was dropped. */
function setDesignDeclaration(styles: DesignStylesV1, name: string, value: string): boolean {
    const earlier = Object.hasOwn(styles, name) ? styles[name] : undefined;
    if (earlier === undefined) {
        styles[name] = value;
        return false;
    }
    const earlierImportant = FAST_CSS_IMPORTANT_PATTERN.exec(earlier);
    const laterImportant = FAST_CSS_IMPORTANT_PATTERN.exec(value);
    // A browser that cannot use the winning value can still use the alternative.
    const dropped = (earlierImportant?.[1]?.trim() ?? earlier) !== (laterImportant?.[1]?.trim() ?? value);
    if (earlierImportant && !laterImportant) return dropped;
    // A repeat takes its later place, so a shorthand between the two doesn't override it.
    delete styles[name];
    styles[name] = value;
    return dropped;
}

type FastDeclarationsOutcome =
    | Readonly<{ kind: 'parsed'; styles: DesignStylesV1; dropped: boolean; hasImportant: boolean; hasUppercaseProp: boolean }>
    | Readonly<{ kind: 'invalid' }>
    | Readonly<{ kind: 'fallback' }>;

function tryParseDesignCssDeclarationsFast(source: string): FastDeclarationsOutcome {
    const length = source.length;
    if (length === 0) return { kind: 'parsed', styles: {}, dropped: false, hasImportant: false, hasUppercaseProp: false };
    if (source.includes('/*') || FAST_CSS_DISALLOWED_SYNTAX.test(source)) {
        return { kind: 'fallback' };
    }
    const styles: DesignStylesV1 = {};
    let dropped = false;
    let hasImportant = false;
    let hasUppercaseProp = false;
    let cursor = 0;
    while (cursor < length) {
        let semi = source.indexOf(';', cursor);
        if (semi === -1) semi = length;
        const segment = source.slice(cursor, semi).trim();
        cursor = semi + 1;
        if (segment.length === 0) continue;
        const colon = segment.indexOf(':');
        if (colon === -1) return { kind: 'fallback' };
        const rawProp = segment.slice(0, colon).trim();
        if (!FAST_CSS_PROP_PATTERN.test(rawProp)) return { kind: 'fallback' };
        let name: string;
        if (rawProp.startsWith('--')) {
            name = rawProp;
        } else {
            name = rawProp.toLowerCase();
            if (name !== rawProp) hasUppercaseProp = true;
        }
        if (!isDesignCssProperty(name)) return { kind: 'invalid' };
        let rawValue = segment.slice(colon + 1).trim();
        if (rawValue.includes('!')) {
            const importantMatch = FAST_CSS_IMPORTANT_PATTERN.exec(rawValue);
            if (!importantMatch) return { kind: 'fallback' };
            rawValue = `${importantMatch[1]!.trim()} !important`;
            hasImportant = true;
        }
        if (!isDesignCssValue(rawValue)) return { kind: 'invalid' };
        if (setDesignDeclaration(styles, name, rawValue)) dropped = true;
    }
    return { kind: 'parsed', styles, dropped, hasImportant, hasUppercaseProp };
}

export function parseDesignCssDeclarations(source: string, reportDropped?: () => void): DesignStylesV1 | undefined {
    return readDesignCssDeclarations(source, reportDropped);
}

/** With `reportDropped`, keeps what is supported and says once when something written there can't be kept. */
function readDesignCssDeclarations(source: string, reportDropped?: () => void): DesignStylesV1 | undefined {
    const fast = tryParseDesignCssDeclarationsFast(source);
    if (fast.kind === 'parsed') {
        if (fast.dropped) reportDropped?.();
        return fast.styles;
    }
    if (fast.kind === 'invalid' && !reportDropped) return undefined;
    const stylesheet = parseDesignStylesheet(source);
    if (!stylesheet || stylesheet.nodes.some(node => node.type !== 'decl' && node.type !== 'comment')) {
        reportDropped?.();
        return undefined;
    }
    const styles: DesignStylesV1 = {};
    let dropped = stylesheet.nodes.some(node => node.type === 'comment');
    stylesheet.walkDecls(declaration => {
        const name = declaration.prop.startsWith('--') ? declaration.prop : declaration.prop.toLowerCase();
        const value = declaration.value + (declaration.important ? ' !important' : '');
        const { between, important, value: rawValue } = declaration.raws;
        if (reportDropped && (between?.includes('/*') || important?.includes('/*') || rawValue?.raw.includes('/*'))) {
            dropped = true;
        }
        if (reportDropped && !isDesignCssDeclaration([name, value])) dropped = true;
        else if (setDesignDeclaration(styles, name, value)) dropped = true;
    });
    if (dropped) reportDropped?.();
    const parsed = DesignStylesV1Schema.safeParse(styles);
    return parsed.success ? parsed.data : undefined;
}

export function mapDesignSvgPresentationAttributes(
    namespace: string, attributes: Record<string, string>, map: (value: string) => string,
): Record<string, string> {
    if (namespace !== 'svg') return attributes;
    let mapped = attributes;
    for (const [name, value] of Object.entries(attributes)) {
        if (!designSvgPresentationAttributes.has(name)) continue;
        const next = map(value);
        if (next === value) continue;
        if (mapped === attributes) mapped = { ...attributes };
        mapped[name] = next;
    }
    return mapped;
}

/** Renames the custom properties a value reads through `var()`, inside fallbacks too, and keeps everything else as written. */
export function renameDesignCssVariables(source: string, rename: (name: string) => string,
    keepOriginalFallback?: (name: string) => boolean,
): string {
    if (!source.includes('var(')) return source;
    const value = valueParser(source);
    let changed = false;
    value.walk(token => {
        if (token.type !== 'function' || token.value.toLowerCase() !== 'var') return;
        const name = token.nodes.find(node => node.type !== 'space');
        const next = name?.type === 'word' ? rename(name.value) : undefined;
        if (name === undefined || next === undefined || next === name.value) return;
        if (keepOriginalFallback?.(name.value)) {
            const comma = token.nodes.findIndex(node => node.type === 'div' && node.value === ',');
            const tail = comma === -1 ? [] : token.nodes.splice(comma);
            token.nodes.push(...valueParser(`, var(${name.value}${valueParser.stringify(tail)})`).nodes);
        }
        name.value = next;
        changed = true;
    }, true);
    return changed ? value.toString() : source;
}

export function replaceDesignCssValue(source: string, value: string, replacement: string): string {
    const color = /^(?:#[\da-f]{3,8}$|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\()/iu.test(value);
    const needle = color ? value.toLowerCase() : value;
    if (color ? !source.toLowerCase().includes(needle) : !source.includes(needle)) return source;
    const matchesValue = (candidate: string) => color ? candidate.toLowerCase() === needle : candidate === needle;
    if (matchesValue(source.trim())) return replacement;
    const matches: { start: number; end: number }[] = [];
    valueParser(source).walk(token => {
        if ((token.type === 'word' || token.type === 'function' || token.type === 'string') && matchesValue(valueParser.stringify(token))) {
            matches.push({ start: token.sourceIndex, end: token.sourceEndIndex });
            return false;
        }
        if (token.type === 'function' && token.value.toLowerCase() === 'var') return false;
    });
    for (const { start, end } of matches.reverse()) source = source.slice(0, start) + replacement + source.slice(end);
    return source;
}

function sanitizeDesignCss(source: string, report?: (line: number, message: string) => void) {
    const stylesheet = parseDesignStylesheet(source, report);
    if (!stylesheet) return undefined;
    stylesheet.walkAtRules(rule => {
        if (!rule.nodes || !/^(?:media|container)$/iu.test(rule.name) || !/^[a-z0-9_\s():.%<>=,+/-]+$/iu.test(rule.params)) {
            report?.(rule.source?.start?.line ?? 1, `Unsupported CSS rule @${rule.name}.`);
            rule.remove();
        }
    });
    stylesheet.walkComments(comment => {
        report?.(comment.source?.start?.line ?? 1, 'CSS comments cannot be retained in the editable scene.');
        comment.remove();
    });
    stylesheet.walkDecls(declaration => {
        if (!isDesignCssProperty(declaration.prop) || !isDesignCssValue(declaration.value)) {
            report?.(declaration.source?.start?.line ?? 1, `Unsupported CSS declaration ${declaration.prop}.`);
            declaration.remove();
        }
    });
    return stylesheet;
}

export const DesignStylesheetV1Schema = z.string().transform((source, context) => {
    const stylesheet = sanitizeDesignCss(source);
    if (stylesheet) return stylesheet.toString();
    context.addIssue({ code: 'custom', message: 'Invalid Design stylesheet' });
    return z.NEVER;
});

type RepoTextLayoutHints = Readonly<{
    mayPreserveBreaks: boolean;
    mayDisplayInline: boolean;
}>;

export function readDesignRepoStylesheet(source: string, report: (line: number, message: string) => void) {
    const stylesheet = sanitizeDesignCss(source, report);
    return {
        source: stylesheet?.toString() ?? '',
        get textLayout(): RepoTextLayoutHints | undefined {
            let affectsTextLayout = false;
            let mayPreserveBreaks = false;
            let mayDisplayInline = false;
            stylesheet?.walkDecls(/^(?:display|white-space)$/u, declaration => {
                affectsTextLayout = true;
                const mayAffectText = declaration.prop === 'white-space'
                    ? !mayPreserveBreaks && repoPreservesBreaks(declaration.value, false)
                    : !mayDisplayInline && repoDisplayAllowsInline(declaration.value);
                if (!mayAffectText) return;
                for (let ancestor: postcss.Node | undefined = declaration.parent; ancestor; ancestor = ancestor.parent) {
                    if (ancestor.type !== 'atrule') continue;
                    if (declaration.prop === 'white-space') mayPreserveBreaks = true;
                    else mayDisplayInline = true;
                    break;
                }
                if (mayPreserveBreaks && mayDisplayInline) return false;
            });
            return affectsTextLayout ? { mayPreserveBreaks, mayDisplayInline } : undefined;
        },
    };
}

function allowedAttribute(namespace: 'html' | 'svg', name: string, value: string): boolean {
    if (name === DESIGN_TARGET_ATTRIBUTE) return isDesignTargetId(value);
    if (commonAttributes.has(name) || /^(?:aria|data)-[a-z][a-z0-9-]*$/u.test(name)) return true;
    if (namespace === 'svg') {
        return svgAttributes.has(name) && (!designSvgPresentationAttributes.has(name) || isDesignCssValue(value));
    }
    return name === 'alt' || name === 'width' || name === 'height';
}

const LayerElementV1Schema = z.strictObject({
    ...CanvasLayerElementV1Schema.shape, styles: DesignStylesV1Schema,
}).refine(node => (node.namespace === 'html' ? htmlTags : svgTags).has(node.tag)
    && Object.entries(node.attributes).every(([key, value]) => key === DESIGN_TARGET_ATTRIBUTE || allowedAttribute(node.namespace, key, value))
    && (node.assetId === undefined || node.namespace === 'html' && node.tag === 'img'),
    { message: 'Use supported HTML or SVG tags and attributes, and reference an asset only from an HTML image.' })
    .transform(node => {
        // The old generic data-attribute rule could already have stored this name with arbitrary text.
        const target = node.attributes[DESIGN_TARGET_ATTRIBUTE];
        if (target !== undefined && !isDesignTargetId(target)) delete node.attributes[DESIGN_TARGET_ATTRIBUTE];
        return node;
    });
export const DesignLayerV1Schema = z.union([LayerElementV1Schema, CanvasLayerTextV1Schema]);

/** Each node must be reachable exactly once. Repeated visits catch cycles and shared children. */
export function isDesignForest<T>(roots: readonly string[], nodes: Record<string, T>,
    children: (node: T) => readonly string[]): boolean {
    const pending = [...roots];
    const seen = new Set<string>();
    while (pending.length) {
        const id = pending.pop()!;
        if (!Object.hasOwn(nodes, id) || seen.has(id)) return false;
        seen.add(id);
        for (const child of children(nodes[id]!)) pending.push(child);
    }
    return seen.size === Object.keys(nodes).length;
}

export const DesignLayerTreeV1Schema = z.strictObject({ ...CanvasLayerTreeV1Schema.shape, nodes: z.record(designId, DesignLayerV1Schema) })
    .refine(tree => isDesignForest(tree.roots, tree.nodes, node => node.kind === 'element' ? node.children : []),
        { message: 'Each layer must be reachable exactly once from the roots.' });
export type DesignLayerTreeV1 = z.infer<typeof DesignLayerTreeV1Schema>;
export type DesignLayerV1 = z.infer<typeof DesignLayerV1Schema>;

/** Inline declarations are written in this order. A shorthand and a longhand can have a different winner after a reorder. */
export function sameDesignInlineStyles(before: Readonly<Record<string, unknown>>, next: Readonly<Record<string, unknown>>): boolean {
    if (before === next) return true;
    const beforeKeys = Object.keys(before);
    const nextKeys = Object.keys(next);
    return beforeKeys.length === nextKeys.length && nextKeys.every((key, index) =>
        key === beforeKeys[index] && before[key] === next[key]);
}

export function sameDesignLayer(before: DesignLayerV1 | undefined, next: DesignLayerV1 | undefined): boolean {
    return before === next || (pluginJsonValuesEqual(before, next)
        && (before?.kind !== 'element' || next?.kind !== 'element' || sameDesignInlineStyles(before.styles, next.styles)));
}

export function sameDesignLayerTree(before: DesignLayerTreeV1, next: DesignLayerTreeV1 | undefined): boolean {
    if (before === next) return true;
    if (!next || !pluginJsonValuesEqual(before, next)) return false;
    return Object.entries(next.nodes).every(([id, layer]) => {
        const previous = before.nodes[id];
        return layer.kind !== 'element' || previous?.kind !== 'element' || sameDesignInlineStyles(previous.styles, layer.styles);
    });
}

export function designLayerCanContainChildren(layer: DesignLayerV1 | undefined): boolean {
    return layer?.kind === 'element' && (layer.namespace !== 'html' || !designHtmlVoidTags.has(layer.tag));
}

export function hasDesignBlockProvenance(attributes: Readonly<Record<string, string>>): boolean {
    for (const name of designBlockProvenanceAttributes) if (Object.hasOwn(attributes, name)) return true;
    return false;
}

/** Strip private source addresses when a placed block is copied to a public snapshot. */
export function stripDesignTreeBlockProvenance(tree: DesignLayerTreeV1): DesignLayerTreeV1 {
    let nodes: DesignLayerTreeV1['nodes'] | undefined;
    for (const [id, layer] of Object.entries(tree.nodes)) {
        if (layer.kind !== 'element' || !hasDesignBlockProvenance(layer.attributes)) continue;
        const attributes = Object.fromEntries(Object.entries(layer.attributes)
            .filter(([name]) => !designBlockProvenanceAttributes.has(name)));
        nodes ??= { ...tree.nodes };
        nodes[id] = { ...layer, attributes };
    }
    return nodes ? { ...tree, nodes } : tree;
}

export function designTreeHasBlockProvenance(tree: DesignLayerTreeV1): boolean {
    return Object.values(tree.nodes).some(layer => layer.kind === 'element' && hasDesignBlockProvenance(layer.attributes));
}

const repoFrameAttribute = 'data-design-repo-frame';
const repoTextPrefix = 'design-text:';
const layerIdAttribute = 'data-node-id';
const assetBindingAttribute = 'data-design-asset-id';
const packagedAssetId = /^asset-[0-9a-f]{64}$/u;
const layerMetadataAttribute = 'data-design-repo-node';
const repoLayerMetadata = z.strictObject({
    namespace: z.enum(['html', 'svg']).optional(),
    attributes: z.partialRecord(z.enum([layerIdAttribute, assetBindingAttribute, layerMetadataAttribute]), z.string()).optional(),
});

export const designRepoMarkup = { repoFrameAttribute, repoTextPrefix, layerIdAttribute, assetBindingAttribute, layerMetadataAttribute } as const;

type RepoImport = Readonly<{
    issue: (offset: number, message: string) => void;
    frameStyles: (styles: DesignStylesV1) => void;
    automaticLayerIds?: 'fresh';
    authoredText?: (id: string, text: string, source: string) => void;
    compactFrame?: () => void;
    resolveTextLayout?: (tree: DesignLayerTreeV1) => (RepoTextLayoutHints & {
        styles: ReadonlyMap<string, DesignStylesV1>;
    }) | undefined;
}>;

/** The importer names an unmarked layer after its place in the file, so after a change in front of it the name means another layer. */
export const isDesignRepoPlaceId = (id: string) => /^repo-[0-9a-f]{64}(?:-\d+)?$/u.test(id);

/** HTML entity decoding without HTML's implied-close tree repair. */
class DesignRepoTokenizer extends Tokenizer {
    constructor(options: ConstructorParameters<typeof Tokenizer>[0], callbacks: TokenizerCallbacks) {
        super({ ...options, xmlMode: false }, callbacks);
    }
}

// These HTML elements may omit their end tags. Wrapped repository frames use explicit XML structure.
const optionalHtmlEndTags = new Set(['html', 'head', 'body', 'li', 'dt', 'dd', 'p', 'rt', 'rp',
    'optgroup', 'option', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);

class DesignRepoParser extends Parser {
    private closedSourceTag = false;
    private impliedClose: string | undefined;

    constructor(handler: DomHandler, options: ConstructorParameters<typeof Parser>[1],
        private readonly html: string, private readonly issue: RepoImport['issue']) {
        const close = handler.onclosetag.bind(handler);
        super(Object.assign(handler, {
            onclosetag: (name: string, implied: boolean) => {
                if (!implied) this.closedSourceTag = true;
                else if (options?.xmlMode || !optionalHtmlEndTags.has(name)) this.impliedClose ??= name;
                close();
            },
        }), options);
    }

    override onclosetag(start: number, end: number): void {
        this.closedSourceTag = false;
        this.impliedClose = undefined;
        super.onclosetag(start, end);
        if (this.closedSourceTag) {
            if (this.impliedClose) this.issue(this.html.lastIndexOf('</', start), `Missing closing tag </${this.impliedClose}>.`);
            return;
        }
        const name = this.html.slice(start, end).toLowerCase();
        if (!designHtmlVoidTags.has(name)) {
            this.issue(this.html.lastIndexOf('</', start), `Unmatched closing tag ${name}.`);
        }
    }

    override onend(): void {
        this.impliedClose = undefined;
        super.onend();
        // Tokenization can consume the whole file even when the parser closes open layers at EOF.
        if (this.impliedClose) this.issue(this.startIndex, `Missing closing tag </${this.impliedClose}>.`);
        else if (this.startIndex < this.html.length) this.issue(this.startIndex, 'Unsupported tag markup.');
    }
}

class WrappedDesignRepoParser extends DesignRepoParser {
    protected override isVoidElement(name: string): boolean {
        return designHtmlVoidTags.has(name);
    }

    override isInForeignContext(): boolean {
        // Repo layers retain XML children, including SVG <title>, rather than HTML raw-text rules.
        return true;
    }
}

function parseDesignRepoDocument(html: string, wrapped: boolean, issue: RepoImport['issue']) {
    const options = { withStartIndices: true, withEndIndices: true, ...(wrapped ? {
        xmlMode: true, lowerCaseTags: true, lowerCaseAttributeNames: true, Tokenizer: DesignRepoTokenizer,
    } : {}) };
    const handler = new DomHandler(undefined, options);
    const attributes = new Set<string>();
    const parser = new (wrapped ? WrappedDesignRepoParser : DesignRepoParser)(Object.assign(handler, {
        onopentagname() { attributes.clear(); },
        onattribute(name: string) {
            if (attributes.has(name)) issue(parser.startIndex, `Unsupported attribute ${name}.`);
            attributes.add(name);
        },
    }), options, html, issue);
    parser.end(html);
    return handler.root;
}

type MarkupImport = Readonly<{
    rejectUnsafe?: boolean;
    repo?: RepoImport;
    svgIssue?: (offset: number, message: string) => void;
}>;

function repoCssKeyword(value: string): string {
    return designCssValueWithoutPriority(value).toLowerCase();
}

export function repoPreservesBreaks(value: string | undefined, inherited: boolean, pre = false): boolean {
    const whiteSpace = value === undefined ? undefined : repoCssKeyword(value);
    if (whiteSpace === 'inherit' || whiteSpace === 'unset') return inherited;
    if (whiteSpace === undefined || whiteSpace === 'revert' || whiteSpace === 'revert-layer') return pre || inherited;
    return whiteSpace.includes('var(')
        || /(?:^|\s)(?:pre|pre-wrap|pre-line|break-spaces|preserve|preserve-breaks)(?:\s|$)/u.test(whiteSpace);
}

function repoDisplayAllowsInline(value: string): boolean {
    const display = repoCssKeyword(value);
    return display.includes('var(') || /^inline(?:$|[-\t ])/u.test(display);
}

export function importDesignHtml(html: string, options?: MarkupImport): DesignLayerTreeV1 {
    const refuse = () => { throw new Error('Paste or import requires safe HTML or SVG.'); };
    const repo = options?.repo;
    const repoDocument = repo && /^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<div\b[^>]*\bdata-design-repo-frame\s*=\s*(?:""|'')(?=\s|>)/iu.test(html);
    const svgIssue = options?.svgIssue;
    const document = repoDocument ? parseDesignRepoDocument(html, true, repo.issue)
        : svgIssue ? parseDesignSvgDocument(html) : repo ? parseDesignRepoDocument(html, false, repo.issue) : parseDocument(html);
    const tree: DesignLayerTreeV1 = { roots: [], nodes: {} };
    const issue = repo?.issue ?? svgIssue;
    const report = (node: { startIndex: number | null }, message: string) => issue?.(node.startIndex ?? 0, message);
    const reserveId = (node: { startIndex: number | null }, requested?: unknown): string => {
        if (!repo) return globalThis.crypto.randomUUID();
        const valid = z.safeParse(designId, requested);
        if (valid.success && !Object.hasOwn(tree.nodes, valid.data)) return valid.data;
        if (requested !== undefined) report(node, 'Invalid or duplicate layer identity.');
        if (repo.automaticLayerIds === 'fresh') return globalThis.crypto.randomUUID();
        const id = `repo-${computeSha256HexDigest(String(node.startIndex ?? 0))}`;
        let candidate = id;
        for (let suffix = 2; Object.hasOwn(tree.nodes, candidate); suffix++) candidate = `${id}-${suffix}`;
        return candidate;
    };
    const repoSourceText = (node: { startIndex: number | null; endIndex: number | null }) =>
        html.slice(node.startIndex!, node.endIndex! + 1);
    let roots = svgIssue ? [readDesignSvgRoot(document)] : document.children;
    let framePreservesBreaks = false;
    let compactFrame = false;
    if (repoDocument && repo) {
        const ordinaryComment = (node: (typeof roots)[number]) => node.type === 'comment' && !node.data.startsWith(repoTextPrefix);
        const meaningful = roots.filter(node => !ordinaryComment(node) && (node.type !== 'text' || node.data.trim() !== ''));
        const wrapper = meaningful[0];
        if (meaningful.length === 1 && wrapper?.type === 'tag' && wrapper.name === 'div' && wrapper.attribs[repoFrameAttribute] === '') {
            for (const node of roots) if (ordinaryComment(node)) report(node, 'Unsupported comment.');
            for (const name of Object.keys(wrapper.attribs)) {
                if (name !== repoFrameAttribute && name !== 'style') report(wrapper, `Unsupported frame attribute ${name}.`);
            }
            const styles = readDesignCssDeclarations(wrapper.attribs.style ?? '', () => report(wrapper, 'Unsupported frame styles.')) ?? {};
            repo.frameStyles(styles);
            framePreservesBreaks = repoPreservesBreaks(styles['white-space'], false);
            roots = wrapper.children;
            const first = roots[0];
            compactFrame = first !== undefined && !(first.type === 'text' && /^\r?\n[\t ]*$/u.test(repoSourceText(first)));
            if (compactFrame) repo.compactFrame?.();
        }
    }
    const repoLinePrefix = (offset: number | null) => html.slice(html.lastIndexOf('\n', offset! - 1) + 1, offset!);
    const recordAuthoredText = (id: string, text: string, source: string) => {
        if (repo?.authoredText && /[\r\n]/u.test(source)) repo.authoredText(id, text, source);
    };
    type RepoGap = { node: Extract<(typeof roots)[number], { type: 'text' }>; source: string }
        & ({ index: number } | { id: string; layout: number });
    type Group = { siblings: typeof roots; output: string[]; namespace: 'html' | 'svg';
        parentId?: string; depth: number; ancestors?: Group; gaps?: RepoGap[]; preservesBreaks?: boolean;
        writtenBreaks?: boolean };
    const layerIds = repoDocument ? new WeakMap<(typeof roots)[number], string>() : undefined;
    const groups: Group[] = [];
    const pending: Group[] = [{ siblings: roots, output: tree.roots, namespace: 'html', depth: 1 }];
    while (pending.length) {
        const group = pending.pop()!;
        const { siblings, output, namespace } = group;
        if (repoDocument) groups.push(group);
        const remaining = [...siblings].reverse();
        while (remaining.length) {
            const node = remaining.pop()!;
            if (options?.rejectUnsafe && node.type === 'script') refuse();
            if (repoDocument && node.type === 'comment' && node.data.startsWith(repoTextPrefix)) {
                let requested: unknown;
                try { requested = JSON.parse(node.data.slice(repoTextPrefix.length)); }
                catch { report(node, 'Invalid text layer identity.'); }
                const id = reserveId(node, requested);
                const next = remaining.at(-1);
                let text = '';
                if (next?.type === 'text') {
                    const source = repoSourceText(next);
                    // The serializer's marker starts on its own indented line.
                    const layout = /^ +$/u.test(repoLinePrefix(node.startIndex))
                        ? /\r?\n[\t ]*$/u.exec(source)?.[0].length ?? 0 : 0;
                    text = next.data;
                    if (layout) (group.gaps ??= []).push({ node: next, source, id, layout });
                    else recordAuthoredText(id, text, source);
                    remaining.pop();
                }
                tree.nodes[id] = { kind: 'text', text };
                output.push(id);
                continue;
            }
            if (node.type !== 'text' && node.type !== 'tag') {
                report(node, node.type === 'comment' ? 'Unsupported comment.' : `Unsupported ${node.type} markup.`);
                continue;
            }
            if (options?.rejectUnsafe && node.type === 'tag' && (node.name === 'html' || node.name === 'body')) {
                // Clipboard transports may wrap the fragment in a full HTML document.
                for (let index = node.children.length - 1; index >= 0; index--) {
                    const child = node.children[index]!;
                    if (child.type !== 'tag' || child.name !== 'head') remaining.push(child);
                }
                continue;
            }
            if (node.type === 'text') {
                const source = repo ? repoSourceText(node) : '';
                if (repoDocument && /^[\t \r\n\f]+$/u.test(source) && /[\r\n]/u.test(source)) {
                    (group.gaps ??= []).push({ node, source, index: output.length });
                    continue;
                }
                const id = reserveId(node);
                recordAuthoredText(id, node.data, source);
                tree.nodes[id] = { kind: 'text', text: node.data };
                output.push(id);
            } else {
                let metadata: z.infer<typeof repoLayerMetadata> | undefined;
                const rawMetadata = repoDocument ? node.attribs[layerMetadataAttribute] : undefined;
                if (rawMetadata !== undefined) {
                    try { metadata = repoLayerMetadata.parse(JSON.parse(rawMetadata)); }
                    catch { report(node, 'Invalid layer metadata.'); }
                }
                const childNamespace = metadata?.namespace ?? (node.name === 'svg' ? 'svg' : namespace);
                const tag = childNamespace === 'svg' ? svgTagNames.get(node.name.toLowerCase()) : node.name;
                if (!tag || !(childNamespace === 'svg' ? svgTags : htmlTags).has(tag)) {
                    if (options?.rejectUnsafe && (childNamespace === 'svg' || /^(?:iframe|object|embed|form|link|base)$/u.test(node.name))) refuse();
                    report(node, `Unsupported element <${node.name}>.`);
                    continue;
                }
                const id = reserveId(node, repo ? node.attribs[layerIdAttribute] : undefined);
                const attributes: Record<string, string> = { ...metadata?.attributes };
                const styles: DesignStylesV1 = {};
                if (node.attribs.style && repo) {
                    Object.assign(styles, readDesignCssDeclarations(node.attribs.style, () => report(node, 'Unsupported inline styles.')));
                } else if (node.attribs.style) {
                    const fast = tryParseDesignCssDeclarationsFast(node.attribs.style);
                    if (fast.kind === 'parsed' && !fast.hasImportant && !fast.hasUppercaseProp) {
                        Object.assign(styles, fast.styles);
                    } else {
                        if (options?.rejectUnsafe && (fast.kind === 'invalid'
                            || fast.kind === 'fallback' && !parseDesignCssDeclarations(node.attribs.style))) refuse();
                        const rules = sanitizeDesignCss(`x {${node.attribs.style}}`, svgIssue ? (_line, message) => report(node, message) : undefined);
                        rules?.walkDecls(declaration => {
                            if (declaration.parent === rules.first) styles[declaration.prop] = declaration.value;
                        });
                    }
                }
                const image = childNamespace === 'html' && tag === 'img';
                // Models often write a supplied asset id as the image's src, where it could never load.
                const source = repo && image && packagedAssetId.test(node.attribs.src ?? '') ? node.attribs.src : undefined;
                const binding = repo ? node.attribs[assetBindingAttribute] : undefined;
                const explicit = image && z.safeParse(designId, binding).success ? binding : undefined;
                if (binding !== undefined && explicit === undefined) report(node, 'Invalid image asset binding.');
                if (explicit !== undefined && source !== undefined && explicit !== source) {
                    report(node, 'Conflicting image asset bindings.');
                }
                const assetId = explicit ?? source;
                for (const [name, value] of Object.entries(node.attribs)) {
                    const key = childNamespace === 'svg' ? svgAttributeNames.get(name.toLowerCase()) ?? name : name;
                    if (name === 'style' || (repo && name === layerIdAttribute)) continue;
                    if (svgIssue && tag === 'svg' && (name === 'xmlns' || name === 'xmlns:xlink')) continue;
                    if (repoDocument && name === layerMetadataAttribute) continue;
                    if (repo && (name === assetBindingAttribute || (name === 'src' && source !== undefined))) continue;
                    if (!repo && key === DESIGN_BLOCK_BASE_ATTRIBUTE) continue;
                    if (allowedAttribute(childNamespace, key, value)) attributes[key] = value;
                    else if (options?.rejectUnsafe && (/^(?:on|src|href|xlink:href)/iu.test(name)
                        || childNamespace === 'svg' && designSvgPresentationAttributes.has(key))) refuse();
                    else report(node, `Unsupported attribute ${name}.`);
                }
                const children: string[] = [];
                tree.nodes[id] = { kind: 'element', namespace: childNamespace, tag, attributes, styles, children,
                    ...(assetId === undefined ? {} : { assetId }) };
                layerIds?.set(node, id);
                if (node.children.length) pending.push({ siblings: node.children, output: children, namespace: childNamespace,
                    parentId: id, ancestors: group, depth: group.depth + 1 });
                output.push(id);
            }
        }
    }
    if (groups.some(group => group.gaps)) {
        // Conditional rules and CSS variables are resolved by the browser. The checkout must retain
        // authored gaps whenever its static cascade cannot rule out a text layout that needs them.
        const textLayout = repo?.resolveTextLayout?.(tree);
        const element = (id: string | undefined) => {
            const node = id === undefined ? undefined : tree.nodes[id];
            return node?.kind === 'element' ? node : undefined;
        };
        const style = (id: string | undefined, property: string) => id === undefined ? undefined
            : textLayout?.styles.get(id)?.[property] ?? element(id)?.styles[property];
        const isLineIndent = (node: (typeof roots)[number] | undefined): boolean =>
            node?.type === 'text' && /^\r?\n *$/u.test(repoSourceText(node));
        const isInlineNeighbor = (node: (typeof roots)[number] | null): boolean => {
            if (node?.type === 'comment' && node.data.startsWith(repoTextPrefix)) node = node.next;
            if (node?.type === 'text') return /[^\t\n\f\r ]/u.test(node.data);
            if (node?.type !== 'tag') return false;
            const display = style(layerIds?.get(node), 'display');
            return textLayout?.mayDisplayInline === true
                || (display ? repoDisplayAllowsInline(display) : inlineHtmlTags.has(node.name));
        };
        for (const group of groups) {
            const { parentId, ancestors, siblings, namespace, depth, output, gaps } = group;
            group.preservesBreaks = parentId === undefined ? framePreservesBreaks
                : namespace === 'html' && textLayout?.mayPreserveBreaks === true
                || repoPreservesBreaks(style(parentId, 'white-space'), ancestors?.preservesBreaks ?? false,
                    namespace === 'html' && element(parentId)?.tag === 'pre');
            // Studio never indents under white-space written in the markup itself, so those lines are the author's.
            group.writtenBreaks = parentId === undefined ? framePreservesBreaks
                : repoPreservesBreaks(element(parentId)?.styles['white-space'], ancestors?.writtenBreaks ?? false,
                    namespace === 'html' && element(parentId)?.tag === 'pre');
            if (!gaps) continue;
            // A stylesheet edit can change the style of an existing pretty-printed frame. Recognize its
            // named child lines before interpreting indentation as text under the new style.
            // A hand-added text element can share Studio's layout lines. Only accept that mixed
            // layout with evidence of a written child and when line breaks are not preserved.
            const writtenLayout = !compactFrame && !group.preservesBreaks && siblings.some(node =>
                node.type === 'tag' && (isLineIndent(node.children[0])
                    || node.children.length === 0 && repoSourceText(node).endsWith(' />')));
            const formatted = !compactFrame && !group.writtenBreaks && isLineIndent(siblings[0]) && siblings.every(node => {
                if (node.type === 'text') return node.prev?.type === 'comment' && node.prev.data.startsWith(repoTextPrefix)
                    || isLineIndent(node);
                const prefix = repoLinePrefix(node.startIndex);
                if (prefix.length !== depth * 2 || !/^ +$/u.test(prefix)) return false;
                if (node.type !== 'tag') return node.type === 'comment' && node.data.startsWith(repoTextPrefix);
                const first = node.children[0];
                return Object.hasOwn(node.attribs, layerIdAttribute)
                    && (first === undefined || isLineIndent(first)
                        || writtenLayout && node.children.length === 1 && first.type === 'text'
                            && !/[\r\n]/u.test(repoSourceText(node)));
            });
            let cursor = 0;
            const merged: string[] = [];
            for (const gap of gaps) {
                if ('id' in gap) {
                    const trim = !group.preservesBreaks || formatted ? gap.layout : 0;
                    const text = trim ? gap.node.data.slice(0, -trim) : gap.node.data;
                    tree.nodes[gap.id] = { kind: 'text', text };
                    recordAuthoredText(gap.id, text, trim ? gap.source.slice(0, -trim) : gap.source);
                    continue;
                }
                if (formatted || !group.preservesBreaks && (namespace !== 'html'
                    || !isInlineNeighbor(gap.node.prev) || !isInlineNeighbor(gap.node.next))) continue;
                const id = reserveId(gap.node);
                recordAuthoredText(id, gap.node.data, gap.source);
                tree.nodes[id] = { kind: 'text', text: gap.node.data };
                while (cursor < gap.index) merged.push(output[cursor++]!);
                merged.push(id);
            }
            if (merged.length) {
                while (cursor < output.length) merged.push(output[cursor++]!);
                output.length = merged.length;
                for (let index = 0; index < merged.length; index++) output[index] = merged[index]!;
            }
        }
    }
    return tree;
}

function parseDesignSvgDocument(svg: string) {
    return parseDocument(svg, { xmlMode: true, withStartIndices: true });
}

function readDesignSvgRoot(document: ReturnType<typeof parseDocument>) {
    const elements = document.children.filter(node => node.type !== 'comment' && node.type !== 'directive'
        && (node.type !== 'text' || node.data.trim() !== ''));
    const [root] = elements;
    if (elements.length !== 1 || root?.type !== 'tag' || root.name !== 'svg'
        || (root.attribs.xmlns !== undefined && root.attribs.xmlns !== 'http://www.w3.org/2000/svg')) {
        throw new Error('Choose a valid SVG image.');
    }
    return root;
}

export function validateDesignSvgDocument(svg: string): void {
    // Image intake keeps the original bytes. Only resolve a declared SVG namespace for validation;
    // never expand document entities or fetch an external DTD.
    const namespaces = new Set([...svg.matchAll(/<!ENTITY\s+([\w:.-]+)\s+["']http:\/\/www\.w3\.org\/2000\/svg["']\s*>/gu)].map(match => `&${match[1]};`));
    const document = parseDesignSvgDocument(svg.replace(/<!DOCTYPE\s+svg(?:[^>[\]]|\[[\s\S]*?\])*?>/iu, ''));
    const root = document.children.find(node => node.type === 'tag');
    if (root?.type === 'tag' && namespaces.has(root.attribs.xmlns ?? '')) root.attribs.xmlns = 'http://www.w3.org/2000/svg';
    readDesignSvgRoot(document);
}

/** Use the scene allowlist for uploaded SVG, including its script and URL exclusions. */
export function importDesignSvg(svg: string, issue: (offset: number, message: string) => void = () => {}): DesignLayerTreeV1 {
    return importDesignHtml(svg, { svgIssue: issue });
}
