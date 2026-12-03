import { parseDocument } from 'htmlparser2';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { z } from 'zod/v4';
import { CanvasDesignIdV1Schema, CanvasLayerElementV1Schema, CanvasLayerTextV1Schema, CanvasLayerTreeV1Schema } from '@happier-dev/plugin-sdk/resources';

export const designId = CanvasDesignIdV1Schema;
export const DESIGN_TARGET_ATTRIBUTE = 'data-design-target';
const isDesignTargetId = (value: string) => /^[\w.-]+$/u.test(value) && designId.safeParse(value).success;
const words = (value: string) => new Set(value.split(' '));

const htmlTags = words('article aside b blockquote br button caption code dd details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img label li main nav ol p pre section small span strong sub summary sup table tbody td th thead tr u ul');
const svgTags = words('svg g path circle ellipse line polyline polygon rect text tspan defs symbol use clipPath mask linearGradient radialGradient stop title desc');
const svgTagNames = new Map([...svgTags].map(tag => [tag.toLowerCase(), tag]));
const commonAttributes = words('id class role title lang dir');
const svgAttributes = words('viewBox width height x y x1 y1 x2 y2 cx cy r rx ry d points fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule opacity transform preserveAspectRatio gradientUnits gradientTransform offset stop-color stop-opacity');
const svgAttributeNames = new Map([...svgAttributes].map(name => [name.toLowerCase(), name]));
export const designSvgPresentationAttributes: ReadonlySet<string> = words('fill stroke stop-color');
const cssProperties = words('align-content align-items align-self aspect-ratio background background-color background-image background-position background-repeat background-size border border-bottom border-color border-left border-radius border-right border-style border-top border-width bottom box-shadow box-sizing color column-gap display fill filter flex flex-basis flex-direction flex-grow flex-shrink flex-wrap font font-family font-size font-style font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-row grid-template-columns grid-template-rows height justify-content justify-items justify-self left letter-spacing line-height margin margin-block margin-bottom margin-inline margin-left margin-right margin-top max-height max-width min-height min-width object-fit object-position opacity order outline overflow overflow-x overflow-y padding padding-block padding-bottom padding-inline padding-left padding-right padding-top position right row-gap stroke stroke-width text-align text-decoration text-overflow text-transform top transform transform-origin vertical-align visibility white-space width word-break z-index');
for (const property of [
    'backdrop-filter', 'background-blend-mode', 'border-bottom-left-radius', 'border-bottom-right-radius',
    'border-top-left-radius', 'border-top-right-radius', 'font-feature-settings', 'font-kerning',
    'font-optical-sizing', 'font-stretch', 'font-variation-settings', 'mix-blend-mode', 'place-content',
    'place-items', 'place-self', 'rotate', 'scale', 'stroke-linecap', 'stroke-linejoin', 'text-decoration-color',
    'text-decoration-line', 'text-decoration-style', 'text-decoration-thickness', 'text-indent', 'translate', 'word-spacing',
]) cssProperties.add(property);
const cssFunctions = words('calc min max clamp var rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeat minmax fit-content translate translatex translatey translate3d rotate scale scalex scaley skew matrix blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia');
export const designCssCustomPropertyPattern = /^--sc-[a-zA-Z0-9_-]+$/u;

export function isDesignCssProperty(property: string): boolean {
    return cssProperties.has(property) || designCssCustomPropertyPattern.test(property);
}

export function isDesignCssValue(value: string): boolean {
    // Reject CSS escapes and comments so the token parser and browser see the same function names.
    if (/[\\<>{};@\u0000]/u.test(value) || value.includes('/*')) return false;
    let safe = true;
    valueParser(value).walk(token => {
        if ('unclosed' in token && token.unclosed) safe = false;
        if (token.type === 'function') {
            if (!cssFunctions.has(token.value.toLowerCase())) safe = false;
            if (token.value.toLowerCase() === 'var') {
                const name = token.nodes.find(node => node.type !== 'space');
                if (!name || name.type !== 'word' || !designCssCustomPropertyPattern.test(name.value)) safe = false;
            }
        }
        return safe;
    });
    return safe;
}

export const DesignStylesV1Schema = z.record(z.string(), z.string()).refine(styles =>
    Object.entries(styles).every(([property, value]) => isDesignCssProperty(property) && isDesignCssValue(value)));
export type DesignStylesV1 = z.infer<typeof DesignStylesV1Schema>;

export function parseDesignStylesheet(source: string) {
    try { return postcss.parse(source); }
    catch (error) {
        if (error instanceof postcss.CssSyntaxError) return undefined;
        throw error;
    }
}

export function parseDesignCssDeclarations(source: string): DesignStylesV1 | undefined {
    const stylesheet = parseDesignStylesheet(source);
    if (!stylesheet || stylesheet.nodes.some(node => node.type !== 'decl' && node.type !== 'comment')) return undefined;
    const entries: [string, string][] = [];
    stylesheet.walkDecls(declaration => {
        const name = declaration.prop.startsWith('--') ? declaration.prop : declaration.prop.toLowerCase();
        entries.push([name, declaration.value + (declaration.important ? ' !important' : '')]);
    });
    const parsed = DesignStylesV1Schema.safeParse(Object.fromEntries(entries));
    return parsed.success ? parsed.data : undefined;
}

export function replaceDesignCssValue(source: string, value: string, replacement: string): string {
    const color = /^(?:#[\da-f]{3,8}$|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\()/iu.test(value);
    const matchesValue = (candidate: string) => color ? candidate.toLowerCase() === value.toLowerCase() : candidate === value;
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

function sanitizeDesignCss(source: string) {
    const stylesheet = parseDesignStylesheet(source);
    if (!stylesheet) return undefined;
    stylesheet.walkAtRules(rule => {
        if (!rule.nodes || !/^(?:media|container)$/iu.test(rule.name) || !/^[a-z0-9_\s():.%<>=,+/-]+$/iu.test(rule.params)) {
            rule.remove();
        }
    });
    stylesheet.walkComments(comment => { comment.remove(); });
    stylesheet.walkDecls(declaration => {
        if (!isDesignCssProperty(declaration.prop) || !isDesignCssValue(declaration.value)) declaration.remove();
    });
    return stylesheet;
}

export const DesignStylesheetV1Schema = z.string().transform((source, context) => {
    const stylesheet = sanitizeDesignCss(source);
    if (stylesheet) return stylesheet.toString();
    context.addIssue({ code: 'custom', message: 'Invalid Design stylesheet' });
    return z.NEVER;
});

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
    && (node.assetId === undefined || node.namespace === 'html' && node.tag === 'img'))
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
    .refine(tree => isDesignForest(tree.roots, tree.nodes, node => node.kind === 'element' ? node.children : []));
export type DesignLayerTreeV1 = z.infer<typeof DesignLayerTreeV1Schema>;
export type DesignLayerV1 = z.infer<typeof DesignLayerV1Schema>;

export function importDesignHtml(html: string, options?: Readonly<{ rejectUnsafe?: boolean }>): DesignLayerTreeV1 {
    const refuse = () => { throw new Error('Paste or import requires safe HTML or SVG.'); };
    const document = parseDocument(html);
    const tree: DesignLayerTreeV1 = { roots: [], nodes: {} };
    const pending = [{ siblings: document.children, output: tree.roots, namespace: 'html' as 'html' | 'svg' }];
    while (pending.length) {
        const { siblings, output, namespace } = pending.pop()!;
        const remaining = [...siblings].reverse();
        while (remaining.length) {
            const node = remaining.pop()!;
            if (options?.rejectUnsafe && node.type === 'script') refuse();
            if (node.type !== 'text' && node.type !== 'tag') continue;
            if (options?.rejectUnsafe && node.type === 'tag' && (node.name === 'html' || node.name === 'body')) {
                // Clipboard transports may wrap the fragment in a full HTML document.
                for (let index = node.children.length - 1; index >= 0; index--) {
                    const child = node.children[index]!;
                    if (child.type !== 'tag' || child.name !== 'head') remaining.push(child);
                }
                continue;
            }
            const id = globalThis.crypto.randomUUID();
            if (node.type === 'text') {
                tree.nodes[id] = { kind: 'text', text: node.data };
            } else {
                const childNamespace = node.name === 'svg' ? 'svg' : namespace;
                const tag = childNamespace === 'svg' ? svgTagNames.get(node.name) : node.name;
                if (!tag || !(childNamespace === 'svg' ? svgTags : htmlTags).has(tag)) {
                    if (options?.rejectUnsafe && (childNamespace === 'svg' || /^(?:iframe|object|embed|form|link|base)$/u.test(node.name))) refuse();
                    continue;
                }
                const attributes: Record<string, string> = {};
                const styles: DesignStylesV1 = {};
                if (node.attribs.style) {
                    if (options?.rejectUnsafe && !parseDesignCssDeclarations(node.attribs.style)) refuse();
                    const rules = sanitizeDesignCss(`x {${node.attribs.style}}`);
                    rules?.walkDecls(declaration => {
                        if (declaration.parent === rules.first) styles[declaration.prop] = declaration.value;
                    });
                }
                for (const [name, value] of Object.entries(node.attribs)) {
                    const key = childNamespace === 'svg' ? svgAttributeNames.get(name) ?? name : name;
                    if (allowedAttribute(childNamespace, key, value)) attributes[key] = value;
                    else if (options?.rejectUnsafe && (/^(?:on|src|href|xlink:href)/iu.test(name)
                        || childNamespace === 'svg' && designSvgPresentationAttributes.has(key))) refuse();
                }
                const children: string[] = [];
                tree.nodes[id] = { kind: 'element', namespace: childNamespace, tag, attributes, styles, children };
                pending.push({ siblings: node.children, output: children, namespace: childNamespace });
            }
            output.push(id);
        }
    }
    return tree;
}
